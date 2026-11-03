'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {memory,gate,KEY,stateKey}=require('./helpers/ebay-memory.cjs');
const {withDeletionGuard,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {stripSeal,sealNonEbayState,verifyNonEbaySeal,SEAL_FIELD}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const {createGoogleObjectBackend}=require('../src/lib/pokemon/googleObjectBackend.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const CATALOG={origin:'catalog',sources:['catalog']},CHAT_LIMIT=2097152;

async function harness(){
 const now=Date.now,state=memory(),queue=memory();await gate(queue,'open');let maintenance=false;
 const guarded=withDeletionGuard(state,{queue,hashKey:KEY,now,maintenance:()=>maintenance});
 const durable=createDurableState({backend:guarded,now,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:now()+86400000}});
 const session=await durable.createSession(),owner=durable.ownerFor(session),context={demoSession:session};
 const chats=durable.wrap(createConversationService({store:durable.conversationStore,workspace:{},now,
  authenticate:async c=>(await durable.validSession(c?.demoSession))?{id:'owner-local-demo:'+c.demoSession}:null}));
 return {state,queue,guarded,durable,chats,owner,context,now,setMaintenance:value=>{maintenance=value;},key:id=>stateKey('chats',owner,id)};
}
function signedChat(h,{id=randomUUID(),version=1,pending=null,exactLimit=false}={}){
 const time=h.now(),name=h.key(id),empty={id,version:0,title:'New chat',createdAt:time,updatedAt:time,expiresAt:time+86400000,
  messages:[],workspaceId:null,pending:null,requiresReconfirmation:true};
 const old=sealNonEbayState(name,empty,KEY,CATALOG,null);assert.ok(old);
 const draft={...stripSeal(old),version,pending,messages:[{id:randomUUID(),role:'user',status:'submitted',text:'',createdAt:time}]};
 const small=sealNonEbayState(name,draft,KEY,CATALOG,old);assert.ok(small);
 draft.messages[0].text=exactLimit?'x'.repeat(CHAT_LIMIT-Buffer.byteLength(JSON.stringify(small))):'Find a catalog printing';
 const value=sealNonEbayState(name,draft,KEY,CATALOG,old);assert.ok(value);assert.equal(verifyNonEbaySeal(name,value,KEY),true);
 if(exactLimit)assert.equal(Buffer.byteLength(JSON.stringify(value)),CHAT_LIMIT);
 return {id,name,value};
}
function hangingGoogleQueue(){
 const attempts=[];
 const backend=createGoogleObjectBackend({bucket:'synthetic-queue',ioMs:8000,getToken:async()=>null,
  fetchImpl:async(_url,{signal})=>{
   let aborted;const done=new Promise(resolve=>{aborted=resolve;});
   const attempt={signal,done,aborted:false};attempts.push(attempt);
   return new Promise((_resolve,reject)=>{
    const abort=()=>{attempt.aborted=true;aborted();reject(signal.reason);};
    if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
   });
  }});
 return {backend,attempts};
}

test('an actual five-chat request shares one bounded gate probe and aborts the 8000ms queue fetch', {timeout:5000},async()=>{
 const h=await harness(),seeded=[];for(let i=0;i<5;i++){const row=signedChat(h);seeded.push(row);await h.state.write(row.name,row.value,'0');}
 const slow=hangingGoogleQueue(),probes=[];
 h.queue.read=async(name,deadline)=>{probes.push({name,deadline,started:h.now()});return slow.backend.read(name,deadline);};
 const rows=await h.chats.list(h.context,{});
 assert.deepEqual(rows.map(row=>row.id).sort(),seeded.map(row=>row.id).sort());
 assert.ok(rows.every(row=>!row.unavailable));assert.equal(probes.length,1,'all five documents share the request probe');
 assert.equal(probes[0].name,GATE);assert.ok(probes[0].deadline<=probes[0].started+250,'the gate read receives the independent 250ms budget');
 assert.equal(slow.attempts.length,1);await slow.attempts[0].done;assert.equal(slow.attempts[0].aborted,true);
 // A later request must probe again; the failed probe is never a process-wide cache.
 await h.chats.list(h.context,{});assert.equal(probes.length,2);assert.equal(slow.attempts.length,2);await slow.attempts[1].done;
});

test('sensitive reads do not reuse a proven-only failed probe or shorten their supplied gate deadline', {timeout:5000},async()=>{
 const h=await harness(),safe=signedChat(h),legacy={id:randomUUID(),offers:[{source:'ebay',seller:{userId:'synthetic-sensitive-seller'}}]};
 await h.state.write(safe.name,safe.value,'0');const legacyName=h.key(legacy.id);await h.state.write(legacyName,legacy,'0');
 const slow=hangingGoogleQueue(),probes=[];
 h.queue.read=async(name,deadline)=>{probes.push({name,deadline});return slow.backend.read(name,deadline);};
 await h.guarded.withDeletionAccessScope(async()=>{
  assert.deepEqual((await h.guarded.read(safe.name,h.now()+30000)).value,safe.value);
  const deadline=h.now()+50;
  await assert.rejects(h.guarded.read(legacyName,deadline),{code:'state_unavailable',reason:'deletion_restore_gate_unavailable'});
  assert.equal(probes[1].deadline,deadline,'sensitive requireGate uses its own exact deadline');
 });
 assert.equal(probes.length,2);assert.equal(slow.attempts.length,2);await Promise.all(slow.attempts.map(attempt=>attempt.done));
 assert.ok(slow.attempts.every(attempt=>attempt.aborted));assert.deepEqual((await h.state.read(legacyName)).value,legacy);
});

test('explicit maintenance rejects proven reads, writes and private repair before managed-state or queue IO',async()=>{
 const h=await harness(),row=signedChat(h);await h.state.write(row.name,row.value,'0');const before=await h.state.read(row.name);
 h.state.operations.length=0;h.queue.operations.length=0;h.setMaintenance(true);
 await assert.rejects(h.guarded.read(row.name,h.now()+30000),{code:'state_unavailable',reason:'state_maintenance'});
 await assert.rejects(h.guarded.write(row.name,stripSeal(row.value),before.generation,h.now()+30000,CATALOG),{code:'state_unavailable',reason:'state_maintenance'});
 await assert.rejects(h.guarded.withdrawAuthority(row.name,h.now()+30000),{code:'state_unavailable',reason:'state_maintenance'});
 assert.deepEqual(h.state.operations,[]);assert.deepEqual(h.queue.operations,[]);
});

test('expired-owner repair CAS-fences an already withdrawn exact-2MiB chat without changing its body or proof',async()=>{
 for(const mode of ['open','missing']){
  const h=await harness(),row=signedChat(h,{exactLimit:true});await h.state.write(row.name,row.value,'0');
  const before=await h.state.read(row.name),lease='beta-v1/owners/'+h.owner+'/lease.json';
  await h.state.write(lease,{id:randomUUID(),conversationId:row.id,expiresAt:h.now()-1,phase:'working',cancelled:false},'0');
  if(mode==='missing'){const gateRow=await h.queue.read(GATE);await h.queue.remove(GATE,gateRow.generation);}
  h.state.operations.length=0;
  const read=await h.durable.run(h.owner,row.id,()=>h.durable.conversationStore.get(h.owner,'chats',row.id));
  assert.deepEqual(read,stripSeal(before.value));assert.equal(Object.hasOwn(read,SEAL_FIELD),false);
  const after=await h.state.read(row.name);
  assert.deepEqual(after.value,before.value,'body and full proof are byte-equivalent');assert.notEqual(after.generation,before.generation,'same-value CAS rewrite fences earlier in-flight writes');
  assert.equal(Object.hasOwn(after.value,'commerceAnchor'),false);assert.equal(after.value.version,before.value.version);
  assert.equal(Buffer.byteLength(JSON.stringify(after.value)),CHAT_LIMIT);assert.equal(verifyNonEbaySeal(row.name,after.value,KEY),true);
  assert.equal(await h.state.read(lease),null);assert.equal(h.state.operations.filter(([op,name])=>op==='write'&&name===row.name).length,1);
  await assert.rejects(h.state.write(row.name,{...before.value,title:'late stale write'},before.generation),{code:'state_version_conflict'});
  assert.deepEqual(await h.state.read(row.name),after);
  assert.equal(await h.durable.run(h.owner,null,async()=>42),42,'the owner can execute the next operation');assert.equal(await h.state.read(lease),null);
 }
});

test('unavoidable private-repair proof overflow is a storage-limit error and preserves the original exact-cap row',async()=>{
 const h=await harness(),row=signedChat(h,{version:9,pending:true,exactLimit:true});await h.state.write(row.name,row.value,'0');
 const before=await h.state.read(row.name);h.state.operations.length=0;
 await assert.rejects(h.guarded.withdrawAuthority(row.name,h.now()+30000),{code:'state_storage_limit'});
 assert.equal(h.state.operations.filter(([op])=>op==='write'||op==='remove').length,0);assert.deepEqual(await h.state.read(row.name),before);
});
