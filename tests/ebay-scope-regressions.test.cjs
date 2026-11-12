'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey,owner,uuid,offer,identityRecord}=require('./helpers/ebay-memory.cjs');
const {identityHash,createWorker,redactDocument,WORKER_HEALTH_KEY,recordWorkerHeartbeat,workerHealth}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {createStateEraser,withDeletionGuard,replayTombstones,tombstone,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {createBetaQuota}=require('../src/lib/pokemon/betaQuota.cjs');
const ids=[identityHash('target-seller',KEY)],job=identityRecord(ids);
async function setup(now=Date.now){const queue=memory(),state=memory();await gate(queue,'open');return {queue,state,erase:createStateEraser({queue,state,hashKey:KEY,now})};}
test('worker leaves non-eBay-only documents, other sellers and owners byte-identical without writes/deletes',async()=>{
 const {state,erase}=await setup();const docs=[{offers:[offer('mercari','target-seller'),offer('shopify','target-seller')]},{offers:[offer('ebay_us','other-seller')]},{collectionNote:'user collection',offers:[offer('snkrdunk','target-seller')]}];
 const keys=[stateKey(),stateKey('chats','b'.repeat(64)),stateKey('collection_items')];for(let i=0;i<docs.length;i++)await state.write(keys[i],docs[i],'0');const before=structuredClone([...state.map]);state.operations.length=0;
 const r=await erase(job);assert.equal(r.removed,0);assert.equal(r.changed,0);assert.deepEqual([...state.map],before);assert.equal(state.operations.filter(([op])=>op!=='read').length,0);assert.equal(r.reviewRequired,true);
});
test('mixed file removes only matching listing leaves, preserves every unrelated subtree and never removes root',async()=>{
 const {state,erase}=await setup();const other=offer('ebay_us','other-seller',{price_minor:600}),mercari=offer('mercari','target-seller');const value={version:3,title:'User title',notes:'non-eBay note',collection:{count:5},offers:[offer('ebay_us','target-seller'),other,mercari],messages:[{text:'Unrelated message'}]};
 await state.write(stateKey(),value,'0');const r=await erase(job),got=(await state.read(stateKey())).value;assert.equal(r.removed,1);assert.deepEqual(got,{...value,version:4,offers:[other,mercari],ebayDeletionReviewRequired:true});assert.ok(!state.operations.some(([op])=>op==='remove'));const again=await erase(job);assert.equal(again.changed,0);
});
test('opaque non-eBay selection is preserved and document is quarantined rather than silently clearing it',async()=>{
 const {state,queue,erase}=await setup();const anchor={source:'mercari',selection_hash:'opaque-other-platform'},pending={operation:'select',platform:'mercari'};
 await state.write(stateKey(),{version:1,commerceAnchor:anchor,commercePending:pending,offers:[offer('ebay','target-seller'),offer('mercari','target-seller')]},'0');await erase(job);const r=(await state.read(stateKey())).value;
 assert.deepEqual(r.commerceAnchor,anchor);assert.deepEqual(r.commercePending,pending);assert.equal(r.ebayDeletionReviewRequired,true);assert.equal(r.offers.length,1);await assert.rejects(withDeletionGuard(state,{queue,hashKey:KEY}).read(stateKey()),{code:'state_unavailable',reason:'deletion_scope_review_required'});
});
test('matched root/wrapper, unknown business fields and conflicting identity never erase unrelated business data',()=>{
 for(const value of [
  {source:'ebay',seller:{id:'target-seller'},userNote:'keep',offers:[offer('mercari','target-seller')]},
  {offers:[offer('ebay','target-seller',{userNote:'keep this note',otherBusiness:{balance:7}})]},
  {offers:[offer('ebay','target-seller',{grade:{company:'PSA',otherBusiness:{balance:900}}})]},
  {offers:[{source:'ebay',seller:{userId:'target-seller',id:'other-seller'},title:'keep'}]},
  {offers:[offer('ebay','target-seller',{children:[offer('mercari','target-seller')]})]},
  {offers:[offer('ebay','target-seller',{platform:'mercari'})]},
  {offers:[{source:'ebay',seller:{userId:'other-immutable-id',username:'target-seller'},title:'keep'}]},
 ]){const r=redactDocument(value,[...ids,identityHash('target-seller',KEY,'username')],KEY);assert.equal(r.removed,0);assert.equal(r.value.ebayDeletionReviewRequired,true);const got={...r.value};delete got.ebayDeletionReviewRequired;assert.deepEqual(got,value);}
});
test('scan rejects unexpected namespace, owner, kind and malformed UUID before any object read or write',async()=>{
 const {state,erase}=await setup(),bad=['other/owners/'+owner+'/chats/'+uuid+'.json',stateKey('sessions'),stateKey('chats','not-a-valid-owner'),stateKey('chats',owner,'------------------------------------'),'catalog/shared.json'];for(const name of bad)await state.write(name,{offers:[offer('ebay','target-seller')]},'0');const before=structuredClone([...state.map]);state.operations.length=0;state.listPage=async()=>({names:bad,cursor:null});await erase(job);assert.deepEqual([...state.map],before);assert.deepEqual(state.operations,[]);
});
test('concurrent update/CAS conflict retains other platform additions; retry re-reads latest generation',async()=>{
 let now=0;const {state,queue,erase}=await setup(()=>now);const initial={version:1,offers:[offer('ebay','target-seller'),offer('mercari','target-seller')],notes:'before'};await state.write(stateKey(),initial,'0');const original=state.write;let race=true;
 state.write=async(key,value,expected)=>{if(key===stateKey()&&race){race=false;const latest=await state.read(key);await original(key,{...latest.value,version:9,notes:'concurrently saved',offers:[...latest.value.offers,offer('shopify','other',{price_minor:900})]},latest.generation);}return original(key,value,expected);};
 const task='ebay-deletion/v1/tasks/race.json';await queue.write(task,{...job,status:'pending',nextAt:0,attempts:0,createdAt:0},'0');const worker=createWorker({hashKey:KEY,backend:queue,erase,now:()=>now});await worker.run();assert.equal((await queue.read(task)).value.status,'pending');let got=(await state.read(stateKey())).value;assert.equal(got.notes,'concurrently saved');assert.equal(got.offers.length,3);assert.equal(got.version,9);
 now=3000;await worker.run();got=(await state.read(stateKey())).value;assert.equal(got.version,10);assert.equal(got.notes,'concurrently saved');assert.deepEqual(got.offers,[initial.offers[1],offer('shopify','other',{price_minor:900})]);assert.equal((await queue.read(task)).value.status,'awaiting_review');assert.ok(!state.operations.some(([op])=>op==='remove'));
});
test('another process deleting target first is not undone or overwritten by stale eraser',async()=>{
 const {state,erase}=await setup();await state.write(stateKey(),{version:1,offers:[offer('ebay','target-seller'),offer('mercari','other')]},'0');const original=state.write;let race=true;
 state.write=async(key,value,gen)=>{if(race){race=false;const row=await state.read(key);await original(key,{version:2,offers:[offer('mercari','other')],note:'newer'},row.generation);}return original(key,value,gen);};
 await assert.rejects(erase(job),{code:'state_version_conflict'});const before=await state.read(stateKey());await erase(job);assert.deepEqual(await state.read(stateKey()),before);
});
test('gate closing between read and mutation aborts before overwriting restored state',async()=>{
 const {state,queue,erase}=await setup();await state.write(stateKey(),{offers:[offer('ebay','target-seller'),offer('mercari','other')]},'0');const read=state.read;state.read=async(key,...a)=>{const row=await read(key,...a);await gate(queue,'closed');return row;};const before=structuredClone([...state.map]);await assert.rejects(erase(job),{code:'state_unavailable'});assert.deepEqual([...state.map],before);
});
test('restore replay consumes tombstones arriving mid-pass on the next sweep, never opens gate or certifies deletion complete',async()=>{
 const {state,queue,erase}=await setup();await gate(queue,'replay');const first=identityRecord(ids,'one'),second=identityRecord([identityHash('second-seller',KEY)],'two');await tombstone(queue,first);await state.write(stateKey(),{offers:[offer('ebay','target-seller'),offer('ebay','second-seller'),offer('mercari','target-seller')]},'0');let firstPass=true;
 const replay=()=>replayTombstones({queue,hashKey:KEY,maintenanceConfirmed:true,erase:async(...args)=>{const r=await erase(...args);if(firstPass){firstPass=false;await tombstone(queue,second);}return r;}});
 const initial=await replay();assert.equal(initial.complete,false);assert.equal(initial.quiescenceVerified,false);assert.equal(initial.reviewRequired,true);
 let done=false;for(let i=0;i<6;i++){const result=await replay();assert.equal(result.complete,false);assert.equal(result.reviewRequired,true);if((await state.read(stateKey())).value.offers.length===1){done=true;break;}}
 assert.equal(done,true);assert.deepEqual((await state.read(stateKey())).value.offers,[offer('mercari','target-seller')]);assert.equal((await queue.read(GATE)).value.mode,'replay');
});
test('restore rejects disappearing tombstones and never claims quiescence under continuing arrivals',async()=>{
 const h=await setup();await gate(h.queue,'replay');await tombstone(h.queue,job);
 await assert.rejects(replayTombstones({queue:h.queue,hashKey:KEY,maintenanceConfirmed:true,maxPasses:3,erase:async()=>{const name='ebay-deletion/v1/tombstones/'+job.id+'.json',row=await h.queue.read(name);if(row)await h.queue.remove(name,row.generation);return {};}}),{code:'state_unavailable',reason:'deletion_tombstone_disappeared'});
 assert.equal((await h.queue.read(GATE)).value.mode,'replay');
 const {queue}=await setup();await gate(queue,'replay');await tombstone(queue,job);let n=0;
 for(let i=0;i<3;i++){const result=await replayTombstones({queue,hashKey:KEY,maintenanceConfirmed:true,maxPasses:3,erase:async()=>{await tombstone(queue,identityRecord(ids,'new-'+(++n)));return {};}});assert.equal(result.complete,false);assert.equal(result.quiescenceVerified,false);assert.equal(result.reviewRequired,true);}
 assert.ok(n>=3);assert.equal((await queue.read(GATE)).value.mode,'replay');
});
test('missing, unreadable, closed or replay gate blocks all legacy unknown fixtures in five managed kinds',async()=>{
 for(const mode of ['missing','unreadable','closed','replay']){const queue=memory(),state=memory();if(mode!=='missing')await gate(queue,mode==='unreadable'?'open':mode);if(mode==='unreadable')queue.read=async()=>{throw Error('provider internals');};const guarded=withDeletionGuard(state,{queue,hashKey:KEY});
  for(const kind of ['chats','workspaces','bookmarks','collection_items','price_alerts']){const key=stateKey(kind),value={id:uuid,notes:'non-eBay only',offers:[offer('mercari','other')]};await state.write(key,value,'0');const row=await state.read(key);await assert.rejects(guarded.read(key),{code:'state_unavailable'});await assert.rejects(guarded.write(key,{...value,notes:'new'},row.generation),{code:'state_unavailable'});await assert.rejects(guarded.remove(key,row.generation),{code:'state_unavailable'});assert.deepEqual(await state.read(key),row);}
 }
});
test('actual durable-state session and lease operations survive gate outage, business operations fail and release lease',async()=>{
 const queue=memory(),state=memory(),guarded=withDeletionGuard(state,{queue,hashKey:KEY}),durable=createDurableState({backend:guarded,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:Date.now()+86400000}});
 const session=await durable.createSession();assert.equal(await durable.validSession(session),true);const who=durable.ownerFor(session);
 assert.equal(await durable.run(who,uuid,async()=>42),42);
 assert.equal(await durable.run(who,uuid,()=>durable.workspaceStore.get(who,uuid)),null);await state.write(stateKey('workspaces',who),{id:uuid,version:0,notes:'legacy unknown'},'0');await assert.rejects(durable.run(who,uuid,()=>durable.workspaceStore.get(who,uuid)),{code:'state_unavailable'});
 assert.ok(![...state.map.keys()].some(k=>k.endsWith('/lease.json')));assert.equal(await durable.validSession(session),true);
 await gate(queue,'open');await durable.run(who,uuid,()=>durable.workspaceStore.put(who,uuid,{id:uuid,version:1,notes:'non-eBay'}));assert.equal((await durable.run(who,uuid,()=>durable.workspaceStore.get(who,uuid))).notes,'non-eBay');
});
test('owner writer drain blocks lease and Shopify mutations while preserving sessions and catalog admission', async () => {
 const queue = memory(), state = memory();
 await gate(queue, 'closed');
 let maintenance = true;
 const config = {scope: 'beta', bucket: 'synthetic-state', namespace: 'beta-v1', expiresAt: Date.now() + 86400000};
 const backend = withDeletionGuard(state, {queue, hashKey: KEY, maintenance: () => maintenance});
 const durable = createDurableState({backend, config});
 const quota = createBetaQuota({backend, config});
 const session = await durable.createSession();
 assert.equal(await durable.validSession(session), true);
 const who = durable.ownerFor(session);
 await quota.admit(who);
 assert.ok(state.operations.some(([op, name]) => op === 'write' && name === 'beta-v1/rate/global.json'));

 const ownerRoot = `beta-v1/owners/${who}/`;
 const lease = ownerRoot + 'lease.json';
 const choice = stateKey('shopify_choices', who);
 const unknown = ownerRoot + 'future-kind/opaque.json';
 const chat = stateKey('chats', who);
 const blocked = {code: 'state_unavailable', reason: 'state_maintenance'};
 state.operations.length = 0;
 await assert.rejects(durable.run(who, uuid, () => assert.fail('owner operation started during drain')), blocked);
 assert.deepEqual(state.operations, [['read', lease]]);

 await state.write(lease, {id: uuid, conversationId: uuid, phase: 'working', expiresAt: Date.now() + 10000}, '0');
 for (const name of [choice, unknown, chat]) await state.write(name, {id: uuid}, '0');
 const ownerState = [...state.map].filter(([name]) => name.startsWith(ownerRoot));
 state.operations.length = 0;
 await assert.rejects(durable.cancel(session, uuid), blocked);
 for (const [name, row] of ownerState) {
  await assert.rejects(backend.write(name, {id: uuid, changed: true}, row.generation), blocked);
  await assert.rejects(backend.remove(name, row.generation), blocked);
 }
 await assert.rejects(backend.read(chat), blocked);
 assert.deepEqual(state.operations, [['read', lease]]);
 assert.deepEqual([...state.map].filter(([name]) => name.startsWith(ownerRoot)), ownerState);

 maintenance = false;
 await assert.rejects(backend.read(chat), {code: 'state_unavailable', reason: 'deletion_restore_blocked'});
 await gate(queue, 'open');
 assert.equal((await backend.read(chat)).value.id, uuid);
 assert.deepEqual(await durable.cancel(session, uuid), {cancellation_requested: true});
});
test('heartbeat detection handles worker never started, fresh, stale, future and storage failure; scan ignores reserved health record',async()=>{
 const b=memory();let now=1000000;assert.equal(await workerHealth(b,()=>now),false);await recordWorkerHeartbeat(b,()=>now);assert.equal(await workerHealth(b,()=>now),true);now+=900000;assert.equal(await workerHealth(b,()=>now),false);now=0;assert.equal(await workerHealth(b,()=>now),false);
 let deletes=0;await createWorker({hashKey:KEY,backend:b,erase:async()=>{deletes++;}}).run();assert.equal(deletes,0);assert.ok(await b.read(WORKER_HEALTH_KEY));assert.equal(await workerHealth({read:async()=>{throw Error('offline');}}),false);
});
test('raw recovery list remains fail-closed for a quarantined mixed chat; other direct chat data stays intact',async()=>{
 const queue=memory(),state=memory();await gate(queue,'open');const durable=createDurableState({backend:withDeletionGuard(state,{queue,hashKey:KEY}),config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:Date.now()+86400000}}),session=await durable.createSession(),who=durable.ownerFor(session),safeId='00000000-0000-4000-8000-000000000002';
 await state.write(stateKey('chats',who),{id:uuid,ebayDeletionReviewRequired:true,messages:[]},'0');const safe={id:safeId,messages:[{text:'non-eBay conversation'}]};await state.write(stateKey('chats',who,safeId),safe,'0');
 await assert.rejects(durable.run(who,null,()=>durable.conversationStore.list(who,'chats')),{code:'state_unavailable',reason:'deletion_scope_review_required'});
 assert.deepEqual(await durable.run(who,safeId,()=>durable.conversationStore.get(who,'chats',safeId)),safe);assert.equal(await durable.validSession(session),true);
});
test('100 deterministic mixed datasets preserve every non-target record and unrelated root field',async()=>{
 let seed=9173;const next=()=>{seed=(seed*1664525+1013904223)>>>0;return seed;};const sources=['ebay','ebay_us','mercari','shopify','snkrdunk'];
 for(let run=0;run<100;run++){const {state,erase}=await setup(),offers=[];for(let i=0,n=1+next()%40;i<n;i++){const source=sources[next()%sources.length],seller=next()%3===0?'target-seller':'seller-'+next();offers.push(offer(source,seller,{title:'unique-'+run+'-'+i}));}const keep=offers.filter(o=>!(['ebay','ebay_us'].includes(o.source)&&o.seller.userId==='target-seller'));const value={version:1,offers,personal:{note:'preserve '+run,otherPlatformCart:['x','y']}};await state.write(stateKey(),value,'0');await erase(job);const got=(await state.read(stateKey())).value;assert.deepEqual(got.offers,keep);assert.deepEqual(got.personal,value.personal);assert.ok(!state.operations.some(([op])=>op==='remove'));}
});
test('corrupt restore gate or empty/malformed tombstones fail closed instead of silently losing suppression',async()=>{
 const state=memory();await state.write(stateKey(),{offers:[offer('ebay','target-seller')]},'0');
 for(const bad of [null,{}, {identities:[]},{identities:['not-a-hash']},{identities:[ids[0],ids[0]]}]){const queue=memory();await gate(queue,'open');await queue.write('ebay-deletion/v1/tombstones/corrupt.json',bad,'0');const guard=withDeletionGuard(state,{queue,hashKey:KEY});await assert.rejects(guard.read(stateKey()),{code:'state_unavailable'});}
 const queue=memory();await queue.write(GATE,null,'0');await assert.rejects(withDeletionGuard(state,{queue,hashKey:KEY}).read(stateKey()),{code:'state_unavailable'});assert.equal((await state.read(stateKey())).value.offers.length,1);
});
