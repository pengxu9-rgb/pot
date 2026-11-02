'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey,uuid,identityRecord}=require('./helpers/ebay-memory.cjs');
const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {createStateEraser,withDeletionGuard,tombstone,replayTombstones,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {createPersonalService}=require('../src/lib/pokemon/personalRecords.cjs');
const {independentPersonal}=require('../src/lib/pokemon/ebayDeletionScope.cjs');
const NOW=1900000000000,OTHER_KEY='different-synthetic-hmac-key-only-000000',SAFE='00000000-0000-4000-8000-000000000002';
const job=identityRecord([identityHash('target-seller',KEY)]);
async function setup(){const queue=memory(),state=memory();await gate(queue,'open');return {queue,state,erase:createStateEraser({queue,state,hashKey:KEY})};}
test('wrong producer/app/worker or restored HMAC binding fails closed before data mutation',async()=>{
 const {queue,state}=await setup();await state.write(stateKey(),{offers:[{source:'ebay',seller:{userId:'target-seller'}}]},'0');
 const before=structuredClone([...state.map]);const bad=withDeletionGuard(state,{queue,hashKey:OTHER_KEY});
 await assert.rejects(bad.read(stateKey()),{code:'state_unavailable'});
 await assert.rejects(createStateEraser({queue,state,hashKey:OTHER_KEY})(job),{code:'state_unavailable'});
 assert.deepEqual([...state.map],before);
 await tombstone(queue,identityRecord([identityHash('target-seller',OTHER_KEY)],'wrong-producer',OTHER_KEY));
 await assert.rejects(withDeletionGuard(state,{queue,hashKey:KEY}).read(stateKey()),{code:'state_unavailable',reason:'deletion_tombstone_invalid'});
});
test('legacy schema-less tombstones and unsafe IDs cannot silently become current typed suppression',async()=>{
 const {queue}=await setup();await assert.rejects(tombstone(queue,{id:'old',identities:job.identities}),{code:'state_unavailable'});
 await assert.rejects(tombstone(queue,{...job,id:'../control/escape'}),{code:'state_unavailable'});
 assert.equal(queue.map.size,2,'only the synthetic restore gate and notification fence exist');
});
test('real-shape opaque eBay derivatives are persistently quarantined, with unrelated business state preserved',async()=>{
 const {queue,state,erase}=await setup();const value={version:2,title:'Research',messages:[{text:'Review this result',commerce:{platforms:[{source:'ebay_us',status:'ok'}]}}],commerceAnchor:{offer_hashes:[{evidence_hash:'opaque'}]},otherPlatform:{cart:'keep'},notes:'keep'};
 await state.write(stateKey(),value,'0');const r=await erase(job),got=(await state.read(stateKey())).value;
 assert.equal(r.removed,0);assert.ok(r.unresolved>0);assert.equal(r.reviewRequired,true);
 assert.deepEqual(got,{...value,version:3,ebayDeletionReviewRequired:true});
 await assert.rejects(withDeletionGuard(state,{queue,hashKey:KEY}).read(stateKey()),{code:'state_unavailable',reason:'deletion_scope_review_required'});
});
test('explicit eBay free text is quarantined without deleting the message, even when raw seller fields are absent',async()=>{
 const {state,erase,queue}=await setup();const original={version:0,messages:[{text:'eBay seller reference is unstructured'}],unrelated:{quantity:9}};
 await state.write(stateKey(),original,'0');await erase(job);const got=(await state.read(stateKey())).value;
 assert.deepEqual(got.messages,original.messages);assert.deepEqual(got.unrelated,original.unrelated);assert.equal(got.ebayDeletionReviewRequired,true);
 await assert.rejects(withDeletionGuard(state,{queue,hashKey:KEY}).read(stateKey()),{code:'state_unavailable'});
});
async function personalHarness({maintenance=()=>false}={}){
 const queue=memory(),state=memory(),guarded=withDeletionGuard(state,{queue,hashKey:KEY,maintenance});
 const durable=createDurableState({backend:guarded,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 const session=await durable.createSession(),who=durable.ownerFor(session),ctx={demoSession:session};
 const service=createPersonalService({store:durable.conversationStore,now:()=>NOW,authenticate:async()=>({id:'owner-local-demo:'+session}),getCard:async card_id=>({card:{card_id}})});
 const call=(method,payload)=>durable.run(who,null,()=>service[method](ctx,payload));
 return {queue,state,guarded,durable,who,call};
}
const condition={kind:'unspecified',description:null,grade_company:null,grade:null},card_id='ja:SV2A:173/165:holo';
test('actual user-reported empty-notes holdings and paused alerts support CRUD through missing/unreadable deletion gate',async()=>{
 for(const mode of ['missing','unreadable']){
  const h=await personalHarness();if(mode==='unreadable')h.queue.read=async()=>{throw Error('synthetic outage');};
  const a=await h.call('collectionAdd',{id:uuid,card_id,condition,quantity:1,notes:'',ownership_attested:true});assert.equal(independentPersonal(a,'collection_items'),true);
  assert.equal((await h.call('collectionList',{})).length,1);
  const updated=await h.call('collectionUpdate',{id:uuid,version:0,condition,quantity:2,notes:'',ownership_attested:true});assert.equal(updated.quantity,2);
  await h.call('collectionRemove',{id:uuid,version:1});assert.equal((await h.call('collectionList',{})).length,0);
  const b=await h.call('alertAdd',{id:SAFE,card_id,condition,market:'JP',currency:'JPY',threshold_minor:500,monitoring_consent:true});assert.equal(independentPersonal(b,'price_alerts'),true);
  assert.equal((await h.call('alertList',{})).length,1);
  await h.call('alertUpdate',{id:SAFE,version:0,condition,market:'JP',currency:'JPY',threshold_minor:700,monitoring_consent:true});
  await h.call('alertRemove',{id:SAFE,version:1});assert.equal((await h.call('alertList',{})).length,0);
 }
});
test('notes, unknown fields, sensitive-to-pure replacement and stale generations never qualify for independent access',async()=>{
 const h=await personalHarness();const pure=await h.call('collectionAdd',{id:uuid,card_id,condition,quantity:1,notes:'',ownership_attested:true});
 assert.equal(independentPersonal({...pure,notes:'seller provenance unknown'},'collection_items'),false);
 assert.equal(independentPersonal({...pure,offers:[]},'collection_items'),false);
 const key=stateKey('collection_items',h.who),old=await h.state.read(key);await h.state.write(key,{...pure,offers:[{source:'ebay',seller:{userId:'target-seller'}}]},old.generation);
 const latest=await h.state.read(key);await assert.rejects(h.guarded.write(key,pure,latest.generation),{code:'state_unavailable'});
 await assert.rejects(h.guarded.write(key,pure,old.generation),{code:'state_version_conflict'});
 assert.deepEqual(await h.state.read(key),latest);
});
test('concurrent sensitive insertion into a formerly pure record wins CAS and cannot be erased by a stale pure write',async()=>{
 const h=await personalHarness(),value=await h.call('collectionAdd',{id:uuid,card_id,condition,quantity:1,notes:'',ownership_attested:true});
 const key=stateKey('collection_items',h.who),old=await h.state.read(key),write=h.state.write;let first=true;
 h.state.write=async(name,v,g,d)=>{if(name===key&&first){first=false;await write(name,{...value,offers:[{source:'ebay',seller:{userId:'other'}}]},g,d);}return write(name,v,g,d);};
 await assert.rejects(h.guarded.write(key,value,old.generation),{code:'state_version_conflict'});assert.ok((await h.state.read(key)).value.offers);
});
test('explicit service maintenance and readable restore closure block independent state; mid-read transitions return no body',async()=>{
 let maintenance=false;const h=await personalHarness({maintenance:()=>maintenance});await h.call('collectionAdd',{id:uuid,card_id,condition,quantity:1,notes:'',ownership_attested:true});const key=stateKey('collection_items',h.who),before=await h.state.read(key);
 maintenance=true;await assert.rejects(h.guarded.read(key),{code:'state_unavailable',reason:'state_maintenance'});maintenance=false;
 await gate(h.queue,'closed');await assert.rejects(h.guarded.read(key),{code:'state_unavailable',reason:'deletion_restore_blocked'});
 await gate(h.queue,'open');const read=h.state.read;h.state.read=async(...args)=>{const row=await read(...args);if(args[0]===key)maintenance=true;return row;};
 await assert.rejects(h.guarded.read(key),{code:'state_unavailable',reason:'state_maintenance'});assert.deepEqual(await read(key),before);
});
test('restore replay requires explicit maintenance confirmation and matching key; it never auto-opens or certifies completion',async()=>{
 const {queue,state,erase}=await setup();await gate(queue,'replay');await tombstone(queue,job);
 await assert.rejects(replayTombstones({queue,erase,hashKey:KEY}),{code:'state_unavailable',reason:'deletion_restore_maintenance_required'});
 await assert.rejects(replayTombstones({queue,erase,hashKey:OTHER_KEY,maintenanceConfirmed:true}),{code:'state_unavailable'});
 const r=await replayTombstones({queue,erase,hashKey:KEY,maintenanceConfirmed:true});assert.equal(r.complete,false);assert.equal(r.reviewRequired,true);assert.equal((await queue.read(GATE)).value.mode,'replay');assert.equal(state.map.size,0);
});
test('gate closure during tombstone enumeration denies full reads and absent-old sensitive writes before mutation',async()=>{
 for(const mode of ['read','write']){
  const {queue,state}=await setup();await tombstone(queue,job);const value={offers:[{source:'ebay',seller:{userId:'unrelated'}}]};
  if(mode==='read')await state.write(stateKey(),value,'0');const before=structuredClone([...state.map]),read=queue.read;let closed=false;
  queue.read=async(name,...args)=>{const row=await read(name,...args);if(name.includes('/tombstones/')&&!closed){closed=true;await gate(queue,'closed');}return row;};
  const guarded=withDeletionGuard(state,{queue,hashKey:KEY});
  await assert.rejects(mode==='read'?guarded.read(stateKey()):guarded.write(stateKey(),value,'0'),{code:'state_unavailable'});
  assert.deepEqual([...state.map],before);assert.equal(closed,true);
 }
});
test('personal outage exception does not bypass legacy owner recovery debt',async()=>{
 const h=await personalHarness();await h.state.write(stateKey('chats',h.who),{id:uuid,version:1,messages:[],commerceAnchor:{opaque:'legacy'}},'0');
 const key='beta-v1/owners/'+h.who+'/lease.json';await h.state.write(key,{id:SAFE,expiresAt:NOW-1,phase:'working',cancelled:false},'0');
 await assert.rejects(h.call('collectionAdd',{id:uuid,card_id,condition,quantity:1,notes:'',ownership_attested:true}),{code:'state_unavailable'});
 assert.equal((await h.state.read(key)).value.phase,'working');assert.equal(await h.state.read(stateKey('collection_items',h.who)),null);
});
test('explicit eBay listings without usable typed seller lineage are quarantined rather than returned or erased',async()=>{
 for(const seller of [undefined,null,{}, {name:'unknown'}, {userId:['malformed']}]){
  const {queue,state,erase}=await setup();const listing={source:'ebay_us',native_id:'synthetic-listing',url:'https://www.ebay.com/itm/synthetic',...(seller===undefined?{}:{seller})};
  await state.write(stateKey(),{offers:[listing]},'0');const result=await erase(job);assert.equal(result.removed,0);assert.ok(result.unresolved>0);
  assert.deepEqual((await state.read(stateKey())).value.offers,[listing]);await assert.rejects(withDeletionGuard(state,{queue,hashKey:KEY}).read(stateKey()),{code:'state_unavailable',reason:'deletion_scope_review_required'});
 }
});
test('maintenance starting during the final repair gate read prevents any repair write',async()=>{
 const {queue,state}=await setup();await state.write(stateKey(),{id:uuid,version:1,messages:[],requiresReconfirmation:false},'0');
 const before=await state.read(stateKey()),read=queue.read;let active=false,count=0;
 queue.read=async(name,...args)=>{const row=await read(name,...args);if(name===GATE&&++count===4)active=true;return row;};
 const guarded=withDeletionGuard(state,{queue,hashKey:KEY,maintenance:()=>active});
 await assert.rejects(guarded.withdrawAuthority(stateKey()),{code:'state_unavailable',reason:'state_maintenance'});
 assert.equal(count,4);assert.deepEqual(await state.read(stateKey()),before);
});
test('Unicode explicit references and noncanonical eBay source labels remain quarantined without guessed deletion',async()=>{
 for(const value of [{messages:[{text:'ｅＢａｙ seller account reference'}]}, {offers:[{source:'ｅＢａｙ',seller:{userId:'target-seller'}}]}]){
  const {queue,state,erase}=await setup();await state.write(stateKey(),value,'0');const result=await erase(job);assert.equal(result.removed,0);assert.ok(result.unresolved>0);
  const got=(await state.read(stateKey())).value;assert.equal(got.ebayDeletionReviewRequired,true);delete got.ebayDeletionReviewRequired;assert.deepEqual(got,value);
  await assert.rejects(withDeletionGuard(state,{queue,hashKey:KEY}).read(stateKey()),{code:'state_unavailable'});
 }
});
