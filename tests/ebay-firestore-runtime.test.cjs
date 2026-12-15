'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {firestoreMemory}=require('./helpers/ebay-firestore-memory.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {KEY,gate,stateKey}=require('./helpers/ebay-memory.cjs');
const {notification}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {withDeletionGuard}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {createController,MAX_OBJECTS_PER_PASS,MAX_PASSES_PER_CLAIM}=require('../cloud/ebay-deletion/firestore-service.cjs');
const {JOBS,CONTROL}=require('../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const {sealNonEbayState}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const NOW=1900000000000;
const normalized=(id='synthetic-runtime',userId='synthetic-target')=>notification(Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:id,eventDate:'2026-11-04T00:00:00Z',publishDate:'2026-11-04T00:00:01Z',publishAttemptCount:1,data:{userId,username:'old-name'}}})),KEY,{includeIdentityHashes:true});
const offer=(source,userId,id)=>({source,seller:{userId,id},title:'Synthetic listing'});
const mixed=()=>({version:1,offers:[offer('ebay_us','synthetic-target','renamed'),offer('ebay_us','different-user','old-name'),offer('mercari','synthetic-target','old-name')]});
async function harness(firestoreOptions={},controllerOptions={}){
 let clock=NOW;const h=firestoreMemory({now:()=>clock,...firestoreOptions}),q=brandedMemory('synthetic-aux-queue'),s=brandedMemory('synthetic-state');await gate(q,'open');const events=[];
 const c=createController({ledger:h.ledger,queue:q.backend,state:s.backend,hashKey:KEY,now:()=>clock,emit:e=>events.push(e),...controllerOptions});
 const guarded=withDeletionGuard(s.backend,{queue:q.backend,indexed:h.ledger,hashKey:KEY,now:()=>clock});
 return {...h,q,s,c,guarded,events,tick:n=>clock+=n,clock:()=>clock};
}
test('Firestore-backed worker discovers durable task after full auxiliary queue rollback and removes only matching immutable account',async()=>{
 const h=await harness(),n=normalized();await h.ledger.accept(n);await h.s.write(stateKey(),mixed(),'0');
 h.q.map.clear();await gate(h.q,'open');assert.equal(h.q.map.has('ebay-deletion/v1/tasks/'+n.id+'.json'),false);
 const r=await h.c.worker();assert.equal(r.processed,1);assert.equal(r.complete,false);assert.deepEqual((await h.s.read(stateKey())).value.offers,mixed().offers.slice(1));
 assert.equal(h.map.get(JOBS+n.id).value.status,'awaiting_review');assert.equal(await h.c.health(),true);
 assert.ok(h.events.some(e=>e.event==='ebay_deletion_review_required'&&e.severity==='WARNING'));
});
test('indexed guard uses candidate lookups without GCS history lists and fences a new notification before a stale mutation',async()=>{
 const h=await harness();await h.s.write(stateKey(),mixed(),'0');await h.ledger.accept(normalized());h.q.operations.length=0;
 const read=await h.guarded.read(stateKey());assert.deepEqual(read.value.offers,mixed().offers.slice(1));assert.equal(h.q.operations.some(([op])=>op==='listPage'),false);
 const old=await h.s.read(stateKey()),get=h.q.read;let reads=0;
 h.q.read=async(...args)=>{const r=await get(...args);if(++reads===3)await h.ledger.accept(normalized('new-notification','different-user'));return r;};
 await assert.rejects(h.guarded.write(stateKey(),mixed(),old.generation),{code:'state_unavailable'});assert.deepEqual(await h.s.read(stateKey()),old);
});
test('restored shared GCS state-progress cannot skip the protected resumable deletion scan',async()=>{
 const h=await harness(),n=normalized();await h.ledger.accept(n);
 for(let i=1;i<=51;i++)await h.s.write(stateKey('chats','a'.repeat(64),'00000000-0000-4000-8000-'+String(i).padStart(12,'0')),mixed(),'0');
 // The first run must stop partway: each owner read takes 4 s, so the run runs out of time before the 51st.
 const read=h.s.read;h.s.read=async key=>{if(key.startsWith('beta-v1/owners/'))h.tick(4000);return read(key);};
 await h.c.worker();h.s.read=read;assert.equal(h.map.get(JOBS+n.id).value.status,'pending');
 const progress=[...h.map.values()].find(r=>r.value.logicalName?.includes('/scoped/'));assert.ok(progress);
 assert.ok(progress.value.value.scanned>0&&progress.value.value.scanned<51,'a partial scan was saved');
 await h.q.write(progress.value.logicalName,{...progress.value.value,completed:true,index:0,loaded:false,cursor:null,names:[],nextCursor:null},'0');
 h.tick(10000);await h.c.worker();assert.equal(h.map.get(JOBS+n.id).value.status,'awaiting_review');
 for(const [key,row] of h.s.map)if(key.includes('/chats/'))assert.equal(row.value.offers.some(o=>o.source==='ebay_us'&&o.seller.userId==='synthetic-target'),false);
});
test('independent maintenance blocks sensitive and proven non-eBay records and replay never reopens or claims complete',async()=>{
 const h=await harness(),n=normalized();await h.ledger.accept(n);await h.s.write(stateKey(),mixed(),'0');await h.c.worker();
 let p=await h.ledger.healthProof();await h.ledger.setMode({expectedProof:p,mode:'replay',maintenanceConfirmed:true});await gate(h.q,'replay');
 const old=await h.s.read(stateKey());await h.s.write(stateKey(),mixed(),old.generation);
 await assert.rejects(h.c.replay(),{reason:'firestore_maintenance_required'});await assert.rejects(h.guarded.read(stateKey()),{code:'state_unavailable'});
 const r=await h.c.replay({maintenanceConfirmed:true});assert.equal(r.complete,false);assert.equal(r.quiescenceVerified,false);assert.equal((await h.ledger.healthProof()).mode,'replay');
 assert.deepEqual((await h.s.read(stateKey())).value.offers,mixed().offers.slice(1));assert.equal(await h.c.health(),false);
});
test('missing authority leaves proven non-eBay access available but unknown/legacy eBay records fail closed',async()=>{
 const h=await harness(),id='00000000-0000-4000-8000-000000000002',name=stateKey('chats','a'.repeat(64),id),value=sealNonEbayState(name,{id,version:0,title:'New chat',createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true},KEY,{origin:'catalog',sources:['catalog']},null);
 assert.ok(value);await h.s.write(name,value,'0');await h.s.write(stateKey(),mixed(),'0');h.map.delete(CONTROL);
 assert.deepEqual((await h.guarded.read(name)).value,value);await assert.rejects(h.guarded.read(stateKey()),{code:'state_unavailable'});
});

const ownerKeys=count=>Array.from({length:count},(_,i)=>stateKey('chats','a'.repeat(64),'00000000-0000-4000-8000-'+String(i).padStart(12,'0')));
test('a pass covers up to 200 owner objects, the most the eraser allows',()=>assert.equal(MAX_OBJECTS_PER_PASS,200));
test('one claim makes at most ten passes, even with time left, so a listing that never ends cannot hold the run',async()=>{
 const h=await harness({},{maxObjectsPerRun:1}),n=normalized(),keys=ownerKeys(12);await h.ledger.accept(n);
 for(const key of keys)await h.s.write(key,mixed(),'0');
 const read=h.s.read;let reads=0;h.s.read=async key=>{if(key.startsWith('beta-v1/owners/'))reads++;return read(key);};
 await h.c.worker();
 assert.equal(MAX_PASSES_PER_CLAIM,10);assert.equal(reads,10,'ten passes of one object');
 assert.equal(h.map.get(JOBS+n.id).value.status,'pending');
 h.tick(1001);await h.c.worker();assert.equal(reads,12);assert.equal(h.map.get(JOBS+n.id).value.status,'awaiting_review');
});
test('one backlog error per run, judged over every pending notice and not only those the run reaches',async()=>{
 const h=await harness(),old=normalized('synthetic-old'),fresh=normalized('synthetic-new'),next=normalized('synthetic-next');
 await h.ledger.accept(old);h.tick(3600001);await h.ledger.accept(fresh);h.tick(1);await h.ledger.accept(next);h.tick(1);
 // The old notice was continued just now, so it waits behind both new ones (as a 'continue' re-queues). The run spends
 // its time on the first and stops at the second, so it never reaches the old one.
 h.map.get(JOBS+old.id).value.runnableAt=h.clock();
 await h.s.write(stateKey(),mixed(),'0');
 const read=h.s.read;h.s.read=async key=>{if(key.startsWith('beta-v1/owners/'))h.tick(170000);return read(key);};
 await h.c.worker();h.s.read=read;
 assert.equal(h.map.get(JOBS+fresh.id).value.status,'awaiting_review');
 assert.equal(h.map.get(JOBS+next.id).value.status,'pending');
 assert.equal(h.map.get(JOBS+old.id).value.status,'pending','the run ran out of time before the old notice');
 assert.deepEqual(h.events.filter(e=>e.event==='ebay_deletion_backlog'&&e.severity==='ERROR'),[{event:'ebay_deletion_backlog',severity:'ERROR'}]);
});
test('one notice is erased across many owner objects in a single run while the run has time',async()=>{
 // Every pass starts with a restore-control check (as does every state write): count them through the ledger.
 const run=async options=>{
  const h=await harness(),n=normalized(),keys=ownerKeys(5);await h.ledger.accept(n);
  for(const key of keys)await h.s.write(key,mixed(),'0');
  // The ledger is frozen, so the counting view delegates to it rather than wrapping it.
  let checks=0;const ledger=new Proxy({},{get(_,key){const value=h.ledger[key];
   if(key==='healthProof')return (...args)=>{checks++;return value.apply(h.ledger,args);};return typeof value==='function'?value.bind(h.ledger):value;}});
  const r=await createController({ledger,queue:h.q.backend,state:h.s.backend,hashKey:KEY,now:()=>NOW,emit:()=>{},...options}).worker();
  assert.equal(r.processed,1);assert.equal(h.map.get(JOBS+n.id).value.status,'awaiting_review','done in this one run');
  for(const key of keys)assert.deepEqual((await h.s.read(key)).value.offers,mixed().offers.slice(1));
  return checks;
 };
 assert.equal(await run({maxObjectsPerRun:2})-await run({}),2,'five objects at two a pass: three passes, where 200 a pass takes one');
});
// Each pass takes the progress lease under a new owner id: distinct owners are passes.
const passCounter=()=>{const owners=new Set();return {owners,hook:async({phase,map})=>{if(phase!=='afterCommit')return;
 for(const row of map.values()){const owner=row.value?.logicalName?.includes('/scoped/')&&row.value.value?.owner;if(typeof owner==='string')owners.add(owner);}}};};
test('a run short of time leaves the rest of a notice to the next run instead of starting a pass it cannot finish',async()=>{
 const passes=passCounter(),h=await harness({hook:passes.hook}),n=normalized(),keys=ownerKeys(7);await h.ledger.accept(n);
 for(const key of keys)await h.s.write(key,mixed(),'0');
 // The run has 210 s and each owner read takes 32 s. Pass one reads three (96 s). Pass two, held to the run's deadline,
 // stops before a read would reach its last minute: two more (160 s). A third pass would read nothing (the eraser keeps
 // the same minute) and, with the clock still, never end: stop a runaway here.
 let checks=0;const ledger=new Proxy({},{get(_,key){const value=h.ledger[key];
  if(key==='healthProof')return (...args)=>{if(++checks>200)throw Error('runaway passes');return value.apply(h.ledger,args);};
  return typeof value==='function'?value.bind(h.ledger):value;}});
 const read=h.s.read;let reads=0;
 h.s.read=async key=>{if(key.startsWith('beta-v1/owners/')){reads++;h.tick(32000);}return read(key);};
 await createController({ledger,queue:h.q.backend,state:h.s.backend,hashKey:KEY,now:()=>h.clock(),emit:()=>{},maxObjectsPerRun:3}).worker();
 assert.equal(reads,5,'three, then two before the last minute');
 assert.equal(passes.owners.size,2,'no pass starts inside the last minute');
 assert.equal(h.map.get(JOBS+n.id).value.status,'pending');
 h.s.read=read;h.tick(1001);await h.c.worker();
 assert.equal(h.map.get(JOBS+n.id).value.status,'awaiting_review','the next run resumes at the sixth object');
 for(const key of keys)assert.deepEqual((await h.s.read(key)).value.offers,mixed().offers.slice(1));
});
test('old pending work alerts as an error and unresolved review remains a warning',async()=>{
 const h=await harness();await h.ledger.accept(normalized());h.tick(3600001);await h.c.worker();
 assert.ok(h.events.some(e=>e.event==='ebay_deletion_backlog'&&e.severity==='ERROR'));
 h.events.length=0;await h.c.worker();assert.ok(h.events.some(e=>e.event==='ebay_deletion_backlog'&&e.status==='awaiting_review'&&e.severity==='WARNING'));
});
test('historical replay cursor advances while new notifications arrive and then catches the delta',async()=>{
 const h=await harness();for(let i=1;i<=30;i++)await h.ledger.accept(normalized('replay-'+i,'synthetic-user-'+i));
 await h.ledger.setMode({expectedProof:await h.ledger.healthProof(),mode:'replay',maintenanceConfirmed:true});await gate(h.q,'replay');
 const first=await h.c.replay({maintenanceConfirmed:true});assert.equal(first.replayed,20);assert.equal(first.sweepCompleted,false);
 await h.ledger.accept(normalized('arrived-during-replay','synthetic-extra-user'));
 const second=await h.c.replay({maintenanceConfirmed:true});assert.equal(second.replayed,10);assert.equal(second.sweepCompleted,false);
 const third=await h.c.replay({maintenanceConfirmed:true});assert.equal(third.replayed,1);assert.equal(third.sweepCompleted,true);assert.equal(third.complete,false);
});
test('maintenance change during final GCS gate read invalidates health without depending on ordinary notification epoch',async()=>{
 const h=await harness();await h.c.worker();assert.equal(await h.c.health(),true);
 const read=h.q.read;let calls=0;
 h.q.read=async(...args)=>{const r=await read(...args);if(++calls===2)await h.ledger.setMode({expectedProof:await h.ledger.healthProof(),mode:'closed',maintenanceConfirmed:true});return r;};
 assert.equal(await h.c.health(),false);
});

test('authority or gate outage preserves proven non-eBay reads, writes and removals while sensitive records fail closed',async()=>{
 for(const outage of ['missing','unreadable']){
  const h=await harness(),id='00000000-0000-4000-8000-000000000003',name=stateKey('chats','a'.repeat(64),id);
  const hint={origin:'catalog',sources:['catalog']};
  const raw={id,version:0,title:'New chat',createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true};
  const value=sealNonEbayState(name,raw,KEY,hint,null);assert.ok(value);await h.s.write(name,value,'0');await h.s.write(stateKey(),mixed(),'0');
  if(outage==='missing'){h.map.delete(CONTROL);h.q.map.clear();}
  else{h.put(CONTROL,{unreadable:true});h.q.read=async()=>{throw Error('synthetic transport unavailable');};}
  const row=await h.guarded.read(name);assert.deepEqual(row.value,value);
  const generation=await h.guarded.write(name,{...raw,title:'Updated catalog chat',version:1},row.generation,undefined,hint);
  assert.equal((await h.guarded.read(name)).value.title,'Updated catalog chat');
  const sensitive=await h.s.read(stateKey());
  await assert.rejects(h.guarded.read(stateKey()),{code:'state_unavailable'});
  await assert.rejects(h.guarded.write(stateKey(),mixed(),sensitive.generation),{code:'state_unavailable'});
  await assert.rejects(h.guarded.remove(stateKey(),sensitive.generation),{code:'state_unavailable'});
  assert.deepEqual(await h.s.read(stateKey()),sensitive);
  await h.guarded.remove(name,generation);assert.equal(await h.s.read(name),null);
 }
});
test('explicit independent maintenance or either closed gate blocks proven non-eBay reads and writes without changing stored data',async()=>{
 for(const closed of ['firestore','gcs','service']){
  const h=await harness(),id='00000000-0000-4000-8000-000000000004',name=stateKey('chats','a'.repeat(64),id),hint={origin:'catalog',sources:['catalog']};
  const raw={id,version:0,title:'New chat',createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true};
  const value=sealNonEbayState(name,raw,KEY,hint,null);assert.ok(value);await h.s.write(name,value,'0');
  if(closed==='firestore')await h.ledger.setMode({expectedProof:await h.ledger.healthProof(),mode:'closed',maintenanceConfirmed:true});
  if(closed==='gcs')await gate(h.q,'closed');
  const guarded=withDeletionGuard(h.s.backend,{queue:h.q.backend,indexed:h.ledger,hashKey:KEY,now:()=>NOW,maintenance:()=>closed==='service'}),before=await h.s.read(name);
  await assert.rejects(guarded.read(name),{code:'state_unavailable'});
  await assert.rejects(guarded.write(name,{...raw,version:1},before.generation,undefined,hint),{code:'state_unavailable'});
  await assert.rejects(guarded.remove(name,before.generation),{code:'state_unavailable'});
  assert.deepEqual(await h.s.read(name),before);
 }
});

test('either restore control blocks proven non-eBay operations when the other control stalls', async t => {
 const cases = [['firestore', 'closed'], ['firestore', 'replay'], ['gcs', 'closed'], ['gcs', 'replay']];
 for (const [control, mode] of cases) {
  await t.test(`${control} ${mode}`, async subtest => {
   let release;
   const stalled = new Promise(resolve => { release = resolve; });
   subtest.after(() => release());
   const h = await harness({
    hook: ({action}) => control === 'gcs' && action === 'beginTransaction' ? stalled : undefined,
   });
   const id = '00000000-0000-4000-8000-000000000005';
   const name = stateKey('chats', 'a'.repeat(64), id);
   const hint = {origin: 'catalog', sources: ['catalog']};
   const raw = {
    id, version: 0, title: 'New chat', createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86400000,
    messages: [], workspaceId: null, pending: null, requiresReconfirmation: true,
   };
   const value = sealNonEbayState(name, raw, KEY, hint, null);
   assert.ok(value);
   await h.s.write(name, value, '0');
   if (control === 'gcs') {
    await gate(h.q, mode);
   } else {
    const expectedProof = await h.ledger.healthProof();
    await h.ledger.setMode({expectedProof, mode, maintenanceConfirmed: true});
    const read = h.q.read;
    h.q.read = async (...args) => {
     await stalled;
     return read(...args);
    };
   }
   const guarded = withDeletionGuard(h.s.backend, {
    queue: h.q.backend, indexed: h.ledger, hashKey: KEY, now: () => NOW, independentProbeMs: 100,
   });
   const before = await h.s.read(name);
   const blocked = {code: 'state_unavailable', reason: 'deletion_restore_blocked'};
   await assert.rejects(guarded.read(name), blocked);
   await assert.rejects(guarded.write(name, {...raw, version: 1}, before.generation, undefined, hint), blocked);
   await assert.rejects(guarded.remove(name, before.generation), blocked);
   assert.deepEqual(await h.s.read(name), before);
  });
 }
});
