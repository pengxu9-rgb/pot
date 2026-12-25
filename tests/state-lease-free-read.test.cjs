'use strict';
// L5 (2026-11-12): a read waited on two paced writes of the owner's lease object. Reads now try a lease-free snapshot: the lease
// is absent before and after, and every listing and object generation the read saw is unchanged. Anything else, including a
// write attempt, takes the ordinary locked path.
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey,owner,uuid}=require('./helpers/ebay-memory.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {createGoogleObjectBackend}=require('../src/lib/pokemon/googleObjectBackend.cjs');
const {withLegacyOwnerHold,manifestForPaths}=require('../src/lib/pokemon/legacyOwnerHold.cjs');
const {withDeletionGuard}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {STATE_BUCKET}=require('../src/lib/pokemon/betaScope.cjs');
const NOW=1900000000000,leaseKey='beta-v1/owners/'+owner+'/lease.json';
const SECOND='00000000-0000-4000-8000-000000000002';
const config={scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000};

// The in-memory backend plus the metadata-only generation read the GCS backend now offers.
function versioned(){const state=memory();state.generation=async key=>{state.operations.push(['generation',key]);return state.map.get(key)?.generation||null;};return state;}
const mutations=state=>state.operations.filter(([op])=>op==='write'||op==='remove');
const leaseWrites=state=>state.operations.filter(([op,key])=>key===leaseKey&&(op==='write'||op==='remove')).length;
async function seeded(state=versioned()){
 await state.write(stateKey('bookmarks'),{id:uuid,version:1},'0');
 await state.write(stateKey('bookmarks',owner,SECOND),{id:SECOND,version:1},'0');
 state.operations.length=0;return state;
}
const durableFor=backend=>createDurableState({backend,now:()=>NOW,config});
const versions=values=>values.map(v=>v.id+'@'+v.version).sort();

test('a read with no lease returns its snapshot without writing anything',async()=>{
 const state=await seeded(),durable=durableFor(state);
 const value=await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'));
 assert.deepEqual(versions(value),[uuid+'@1',SECOND+'@1']);
 assert.deepEqual(mutations(state),[]);
 // Lease checked before, after, and again after the object checks; each object it read checked again by generation.
 assert.equal(state.operations.filter(([op,key])=>op==='generation'&&key===leaseKey).length,3);
 assert.deepEqual(state.operations.filter(([op,key])=>op==='generation'&&key!==leaseKey).map(([,key])=>key).sort(),
  [stateKey('bookmarks'),stateKey('bookmarks',owner,SECOND)].sort());
});

test('a write between the read and the check takes the locked path and returns the newer value',async()=>{
 const state=await seeded(),durable=durableFor(state);let once=true;
 const read=state.read;state.read=async(key,...args)=>{const value=await read(key,...args);
  if(once&&key===stateKey('bookmarks',owner,SECOND)){once=false;const row=state.map.get(stateKey('bookmarks'));await state.write(stateKey('bookmarks'),{id:uuid,version:2},row.generation);}
  return value;};
 const value=await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'));
 assert.deepEqual(versions(value),[uuid+'@2',SECOND+'@1']);
 assert.equal(leaseWrites(state),2,'the retry took and released the lease');
});

test('a record added to a listed prefix before the check takes the locked path',async()=>{
 const state=await seeded(),durable=durableFor(state);let once=true;
 const generation=state.generation;state.generation=async key=>{
  if(once&&key===leaseKey&&state.operations.some(([op])=>op==='read')){once=false;await state.write(stateKey('bookmarks',owner,'00000000-0000-4000-8000-000000000003'),{id:'00000000-0000-4000-8000-000000000003',version:1},'0');}
  return generation(key);};
 const value=await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'));
 assert.equal(value.length,3);assert.equal(leaseWrites(state),2);
});

test('a turn whose lease appears before the check is not overlooked',async()=>{
 const state=await seeded(),durable=durableFor(state);let calls=0;
 const generation=state.generation;state.generation=async key=>{
  if(key===leaseKey&&++calls===2)await state.write(leaseKey,{id:SECOND,conversationId:null,phase:'working',expiresAt:NOW+60000,cancelled:false,cancellable:true},'0');
  return generation(key);};
 await assert.rejects(durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks')),{code:'logical_turn_in_progress'});
});

test('a live lease takes the locked path, which reports the turn in progress as before',async()=>{
 const state=await seeded(),durable=durableFor(state);
 await state.write(leaseKey,{id:SECOND,conversationId:null,phase:'working',expiresAt:NOW+60000,cancelled:false,cancellable:true},'0');
 let ran=0;
 await assert.rejects(durable.runRead(owner,null,async()=>{ran++;}),{code:'logical_turn_in_progress'});
 assert.equal(ran,0);
});

test('a leftover expired lease takes the locked path, which repairs it before reading',async()=>{
 const state=await seeded(),durable=durableFor(state);
 await state.write(leaseKey,{id:SECOND,conversationId:null,phase:'working',expiresAt:NOW-1,cancelled:false,cancellable:true},'0');
 const value=await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'));
 assert.equal(value.length,2);assert.equal(await state.read(leaseKey),null);
});

test('an operation that writes is rerun under the lease, and its write lands once',async()=>{
 const state=await seeded(),durable=durableFor(state);let runs=0;
 await durable.runRead(owner,null,async()=>{runs++;const row=await durable.conversationStore.get(owner,'bookmarks',uuid);
  await durable.conversationStore.put(owner,'bookmarks',uuid,{...row,version:row.version+1});});
 assert.equal(runs,2);assert.equal((await state.read(stateKey('bookmarks'))).value.version,2);
 assert.deepEqual(mutations(state).filter(([,key])=>key!==leaseKey).map(([op,key])=>op+' '+key),['write '+stateKey('bookmarks')]);
});

test('a backend without generation reads take the lease as before',async()=>{
 const state=await seeded(memory()),durable=durableFor(state);
 const value=await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'));
 assert.equal(value.length,2);assert.equal(leaseWrites(state),2);
});

test('a cancelled request does not fall back to taking the lease',async()=>{
 const state=await seeded(),durable=durableFor(state),controller=new AbortController();
 await assert.rejects(durable.runRead(owner,null,async()=>{controller.abort();return 1;},controller.signal),{code:'catalog_cancelled'});
 assert.equal(leaseWrites(state),0);
});

test('chat navigation through the deletion guard reads lease-free and notices a changed chat',async()=>{
 const queue=memory();await gate(queue,'open');
 const state=versioned(),guarded=withDeletionGuard(state,{queue,hashKey:KEY});
 assert.equal(await guarded.generation(leaseKey),null,'the guard offers generation');
 const chat=(id,title)=>({id,version:1,title,createdAt:NOW,updatedAt:NOW,expiresAt:NOW+3600000,messages:[{id:uuid,role:'user',text:'synthetic'}]});
 await state.write(stateKey('chats'),chat(uuid,'first'),'0');await state.write(stateKey('chats',owner,SECOND),chat(SECOND,'second'),'0');
 const durable=durableFor(guarded);state.operations.length=0;
 const first=await durable.runRead(owner,null,()=>durable.conversationStore.listChatNavigation(owner));
 assert.equal(first.length,2);assert.equal(leaseWrites(state),0);
 // The first chat is renamed right after its navigation read returns. Its generation was taken before that read,
 // so the check sees the rename; taken after it, the stale title would pass.
 let once=true;const read=state.read;state.read=async(key,...args)=>{const value=await read(key,...args);
  if(once&&key===stateKey('chats')){once=false;const row=state.map.get(stateKey('chats'));await state.write(stateKey('chats'),{...row.value,title:'renamed'},row.generation);}
  return value;};
 state.operations.length=0;
 const second=await durable.runRead(owner,null,()=>durable.conversationStore.listChatNavigation(owner));
 assert.equal(second.find(s=>s.id===uuid)?.title,'renamed');assert.equal(leaseWrites(state),2);
});

test('the GCS backend reads a generation from metadata only, and the legacy hold hides held names',async()=>{
 const requests=[],objects=new Map([['beta-v1/owners/'+owner+'/chats/'+uuid+'.json','17'],['beta-v1/owners/'+owner+'/chats/'+SECOND+'.json','18']]);
 const backend=createGoogleObjectBackend({bucket:STATE_BUCKET,getToken:async()=>null,fetchImpl:async url=>{
  const u=new URL(url);requests.push(u.pathname+u.search);const name=decodeURIComponent(u.pathname.split('/o/')[1]||'');
  return objects.has(name)?new Response(JSON.stringify({generation:objects.get(name)}),{status:200}):new Response('{}',{status:404});}});
 assert.equal(await backend.generation('beta-v1/owners/'+owner+'/chats/'+uuid+'.json'),'17');
 assert.equal(await backend.generation('beta-v1/owners/'+owner+'/lease.json'),null);
 assert.ok(requests.every(r=>r.endsWith('?fields=generation')),'no body is fetched');
 const held=stateKey('chats',owner,SECOND),manifest=manifestForPaths([held],0);
 const hold=withLegacyOwnerHold(backend,manifest.json,manifest.sha256,{project:'pivota-prod',bucket:STATE_BUCKET,namespace:'beta-v1'});
 assert.equal(await hold.backend.generation(held),null);
 assert.equal(await hold.backend.generation(stateKey('chats')),'17');
});

test('a locked operation on this instance during the attempt makes the read try again once it ends',async()=>{
 const state=await seeded(),durable=durableFor(state);let runs=0,inner;
 // A cancel or Shopify-choice transaction can change in-memory state (conversation locks) without touching storage.
 const value=await durable.runRead(owner,null,async()=>{runs++;
  if(runs===1)inner=await durable.run(owner,null,async()=>'other',undefined,Infinity,false);
  return durable.conversationStore.list(owner,'bookmarks');});
 assert.equal(inner,'other');assert.equal(runs,2);assert.equal(value.length,2);
 // The attempt that overlapped the inner run is discarded; the retry starts after it ended and needs no lease.
 assert.equal(leaseWrites(state),2,'only the inner run took and released the lease');
});

test('a locked operation still running when the read retries sends the read to the locked path',async()=>{
 const state=await seeded(),durable=durableFor(state);let runs=0,release,inner;
 const value=durable.runRead(owner,null,async()=>{runs++;
  if(runs===1)inner=durable.run(owner,null,()=>new Promise(resolve=>{release=resolve;}),undefined,Infinity,false);
  return durable.conversationStore.list(owner,'bookmarks');});
 await assert.rejects(value,{code:'logical_turn_in_progress'});
 release('other');assert.equal(await inner,'other');
});

test('maintenance stops a lease-free read of an empty list, as it stops the locked path',async()=>{
 const queue=memory();await gate(queue,'open');let maintenance=false;
 const state=versioned(),guarded=withDeletionGuard(state,{queue,hashKey:KEY,maintenance:()=>maintenance});
 const durable=durableFor(guarded);
 assert.deepEqual(await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks')),[]);
 maintenance=true;
 await assert.rejects(durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks')),{reason:'state_maintenance'});
});

test('two reads of one record that disagree are not returned as one snapshot',async()=>{
 const state=await seeded(),durable=durableFor(state);let runs=0;
 const value=await durable.runRead(owner,null,async()=>{runs++;
  const a=await durable.conversationStore.get(owner,'bookmarks',uuid);
  // The record changes between the two reads. The later read's generation is current, so the check alone would pass.
  if(runs===1){const row=state.map.get(stateKey('bookmarks'));await state.write(stateKey('bookmarks'),{id:uuid,version:2},row.generation);}
  const b=await durable.conversationStore.get(owner,'bookmarks',uuid);
  return [a.version,b.version];});
 assert.equal(runs,2);assert.deepEqual(value,[2,2]);
});

test('an error reading the lease first sends the read to the locked path',async()=>{
 const state=await seeded(),durable=durableFor(state);let once=true;
 const generation=state.generation;state.generation=async key=>{if(once){once=false;throw Object.assign(Error('state_unavailable'),{code:'state_unavailable'});}return generation(key);};
 assert.equal((await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'))).length,2);
 assert.equal(leaseWrites(state),2);
});

test('a slow attempt stops at half the budget and the locked path gets the rest',{timeout:5000},async()=>{
 const state=await seeded(),durable=durableFor(state);let runs=0;
 const value=await durable.runRead(owner,null,async signal=>{runs++;
  if(runs===1)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  return durable.conversationStore.list(owner,'bookmarks');},undefined,NOW+60);
 assert.equal(runs,2);assert.equal(value.length,2);
});

test('wrap() sends chat list, get and bookmarkList lease-free and every other operation under the lease',async()=>{
 const state=await seeded(),durable=durableFor(state);
 const session='00000000-0000-4000-8000-0000000000aa';
 const service=durable.wrap(Object.fromEntries(['list','get','bookmarkList','send','bookmarkAdd'].map(name=>[name,async()=>name])));
 // validSession reads the session record; give the test one.
 await state.write('beta-v1/sessions/'+require('node:crypto').createHash('sha256').update(session).digest('hex')+'.json',{expiresAt:NOW+3600000},'0');
 const who=durable.ownerFor(session),leases=()=>state.operations.filter(([op,key])=>key===('beta-v1/owners/'+who+'/lease.json')&&op==='write').length;
 for(const name of ['list','get','bookmarkList'])assert.equal(await service[name]({demoSession:session},name==='get'?{id:uuid}:{}),name);
 assert.equal(leases(),0);
 assert.equal(await service.send({demoSession:session},{id:uuid}),'send');assert.equal(await service.bookmarkAdd({demoSession:session},{}),'bookmarkAdd');
 // send is cancellable on a conversation (working + committed); bookmarkAdd has no conversation (working only).
 assert.equal(leases(),3);
});

test('a lease that appears after the object checks is not overlooked (the absent-object gap)',async()=>{
 const state=await seeded(),durable=durableFor(state);let calls=0;
 const generation=state.generation;state.generation=async key=>{
  if(key===leaseKey&&++calls===3)await state.write(leaseKey,{id:SECOND,conversationId:null,phase:'working',expiresAt:NOW+60000,cancelled:false,cancellable:true},'0');
  return generation(key);};
 await assert.rejects(durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks')),{code:'logical_turn_in_progress'});
});

// Walkthrough 4 (2026-12-09): a Watch took 2.5 s on the server. Saving or removing a card names a conversation, but it
// is not part of a chat turn: it runs not cancellable, writes the lease once (no committed mark), and cancel() of that
// conversation cannot reach it.
test('wrap() runs bookmarkAdd and bookmarkRemove not cancellable, with one lease write, out of cancel()\'s reach',async()=>{
 const state=await seeded(),durable=durableFor(state);
 const session='00000000-0000-4000-8000-0000000000aa';
 await state.write('beta-v1/sessions/'+require('node:crypto').createHash('sha256').update(session).digest('hex')+'.json',{expiresAt:NOW+3600000},'0');
 const who=durable.ownerFor(session),key='beta-v1/owners/'+who+'/lease.json';
 let release;const gate=new Promise(r=>{release=r;});
 const service=durable.wrap({bookmarkAdd:async()=>{await gate;return 'added';},bookmarkRemove:async()=>'removed'});
 const adding=service.bookmarkAdd({demoSession:session},{conversation_id:uuid,message_id:SECOND,card_id:'ja:SV2A:205/165:holo'});
 for(let i=0;i<20&&!(await state.read(key));i++)await new Promise(r=>setImmediate(r));
 assert.equal((await state.read(key)).value.cancellable,false);
 assert.deepEqual(await durable.cancel(session,uuid),{cancellation_requested:false});
 release();assert.equal(await adding,'added');
 const before=state.operations.filter(([op,k])=>k===key&&op==='write').length;
 assert.equal(await service.bookmarkRemove({demoSession:session},{id:SECOND}),'removed');
 assert.equal(state.operations.filter(([op,k])=>k===key&&op==='write').length-before,1,'remove: one lease write');
 assert.equal(before,1,'add: one lease write');
});

// Live 2026-12-24: every request looked the shopper's session up three to six times, one after another, about 35 ms each.
test('a session is looked up once a minute, never remembered when it is unknown, and never past its end',async()=>{
 const state=versioned(),at={now:NOW},durable=createDurableState({backend:state,now:()=>at.now,config:{...config,expiresAt:Infinity}});
 const session=await durable.createSession(),lookups=()=>state.operations.filter(([op,key])=>op==='read'&&/\/sessions\//.test(key)).length,before=lookups();
 for(let i=0;i<4;i++)assert.equal(await durable.validSession(session),true);assert.equal(lookups()-before,1);
 at.now+=60001;assert.equal(await durable.validSession(session),true);assert.equal(lookups()-before,2);
 for(let i=0;i<2;i++)assert.equal(await durable.validSession(SECOND),false);assert.equal(lookups()-before,4);
 const ends=[...state.map].find(([key])=>/\/sessions\//.test(key))[1].value.expiresAt;at.now=ends-10;assert.equal(await durable.validSession(session),true);
 at.now=ends;assert.equal(await durable.validSession(session),false);
});
