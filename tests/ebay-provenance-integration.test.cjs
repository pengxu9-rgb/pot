'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {memory,gate,KEY,stateKey,identityRecord,offer}=require('./helpers/ebay-memory.cjs');
const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {withDeletionGuard,createStateEraser,tombstone,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {SEAL_FIELD,verifyNonEbaySeal}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {createPersonalService}=require('../src/lib/pokemon/personalRecords.cjs');
const samples=require('./commerceSamples.cjs');
const NOW=Date.parse('2026-10-22T01:00:01Z'),CARD=samples.research().card_id,REVISION='a'.repeat(64);
const card={card_id:CARD,name:'Synthetic Pikachu',language:'ja',set_code:'SV2A',collector_number:'173/165'};
const condition={kind:'unspecified',description:null,grade_company:null,grade:null};
const managed=name=>/^beta-v1\/owners\/[a-f0-9]{64}\/(chats|workspaces|bookmarks|collection_items|price_alerts)\//.test(name);
function noSeal(value){
 if(value===null||typeof value!=='object')return;
 assert.equal(Object.hasOwn(value,SEAL_FIELD),false,'storage MAC must not enter business/public DTOs');
 for(const child of Object.values(value))noSeal(child);
}
async function harness({mode='open',state=memory(),queue=memory()}={}){
 let time=NOW,outage=false;
 if(!await queue.read(GATE))await gate(queue,'open');
 const readQueue=queue.read;queue.read=async(...args)=>{if(outage)throw Error('synthetic deletion-gate outage');return readQueue(...args);};
 const guarded=withDeletionGuard(state,{queue,hashKey:KEY,now:()=>time}),durable=createDurableState({backend:guarded,now:()=>time,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 const session=await durable.createSession(),who=durable.ownerFor(session),ctx={demoSession:session};
 const authenticate=async c=>(await durable.validSession(c?.demoSession))?{id:'owner-local-demo:'+c.demoSession}:null;
 const client={advance:async({session,action,limit})=>{
  const turns=[...(session?.turns||[]),structuredClone(action)];
  return {status:'accepted',session:{schema:'pokemon.pivota-collector-session.v1',turns,limit,expected_revision:REVISION},result:{status:'catalog_candidates',catalog_revision:REVISION,turn_count:turns.length,candidate_cards:[structuredClone(card)],preferences:{},card_selection_blockers:{},selection_allowed:false},next_step:{field:'catalog_question',prompt:'Choose a catalog printing'}};
 }};
 const workspace=createPrivateCollectorWorkspace({client,authenticate,store:durable.workspaceStore,now:()=>time,admitPresentation:async()=>{}});
 const chats=durable.wrap(createConversationService({workspace,authenticate,store:durable.conversationStore,now:()=>time,admitPresentation:async()=>{}}));
 const personal=createPersonalService({authenticate,store:durable.conversationStore,now:()=>time,getCard:async id=>({card:{...card,card_id:id}})});
 const wcall=(name,...args)=>durable.run(who,null,()=>workspace[name](ctx,...args));
 const pcall=(name,payload)=>durable.run(who,null,()=>personal[name](ctx,payload));
 async function setMode(value){outage=false;if(value==='missing'){const row=await readQueue(GATE);if(row)await queue.remove(GATE,row.generation);}else if(value==='unreadable')outage=true;else await gate(queue,value);}
 await setMode(mode);
 return {state,queue,guarded,durable,session,who,ctx,chats,wcall,pcall,setMode,now:()=>time,setTime:n=>{time=n;},key:(kind,id)=>stateKey(kind,who,id)};
}
async function catalogChat(h){const chat=await h.chats.create(h.ctx,{});return h.chats.send(h.ctx,{id:chat.id,version:chat.version,text:'Find a catalog printing'});}
const request=patch=>({card_id:CARD,query:'Pikachu SV2A 173/165 PSA 9',platforms:['mercari'],...patch});
async function research(h,{patch,response=samples.research()}={}){
 const chat=await h.chats.create(h.ctx,{}),req=request(patch),started=await h.chats.beginCommerce(h.ctx,{id:chat.id,version:chat.version,request_id:randomUUID(),operation:'research',request:req});
 await h.chats.finishCommerce(h.ctx,{id:chat.id,event_id:started.event_id,operation:'research',request:req,response});
 return {id:chat.id,eventId:started.event_id};
}
async function seedPersonal(h){
 const collection=await h.pcall('collectionAdd',{id:randomUUID(),card_id:CARD,condition,quantity:1,notes:'Kept in the blue binder',ownership_attested:true});
 const alert=await h.pcall('alertAdd',{id:randomUUID(),card_id:CARD,condition,market:'JP',currency:'JPY',threshold_minor:500,monitoring_consent:true});
 return {collection,alert};
}
function ownerRows(h){return [...h.state.map].filter(([key])=>key.startsWith('beta-v1/owners/'+h.who+'/')&&managed(key));}
function allSealed(h){for(const [key,row] of ownerRows(h))assert.equal(verifyNonEbaySeal(key,row.value,KEY),true,key);}
test('all five actual services/stores support new proven non-eBay CRUD under missing/unreadable gate, including harmless notes',async()=>{
 for(const mode of ['missing','unreadable']){
  const h=await harness({mode}),chat=await catalogChat(h);noSeal(chat);assert.ok(chat.workspace?.id);
  assert.equal((await h.chats.list(h.ctx,{}))[0].id,chat.id);noSeal(await h.durable.run(h.who,null,()=>h.durable.conversationStore.get(h.who,'chats',chat.id)));
  const message=chat.messages.find(m=>m.role==='assistant'&&m.cards?.length),bookmark=await h.chats.bookmarkAdd(h.ctx,{conversation_id:chat.id,message_id:message.id,card_id:CARD});noSeal(bookmark);
  assert.equal((await h.chats.bookmarkList(h.ctx,{})).length,1);noSeal(await h.chats.bookmarkList(h.ctx,{}));
  const extra=await h.wcall('start',{question:'Find another catalog printing',limit:5});noSeal(extra);
  const advanced=await h.wcall('advance',{id:extra.id,version:extra.version,action:{type:'ask',question:'Use a different catalog printing'}});assert.ok(advanced.version>extra.version);noSeal(advanced);assert.equal((await h.wcall('list')).length,2);
  const personal=await seedPersonal(h);noSeal(personal);assert.equal(personal.collection.notes,'Kept in the blue binder');
  const updated=await h.pcall('collectionUpdate',{id:personal.collection.id,version:0,condition,quantity:2,notes:'Kept in the green binder',ownership_attested:true});assert.equal(updated.notes,'Kept in the green binder');noSeal(updated);
  const alert=await h.pcall('alertUpdate',{id:personal.alert.id,version:0,condition,market:'JP',currency:'JPY',threshold_minor:700,monitoring_consent:true});assert.equal(alert.threshold_minor,700);assert.equal(alert.evaluation_status,'paused_requires_verified_feed_and_unit');noSeal(alert);
  assert.equal((await h.pcall('collectionList',{})).length,1);assert.equal((await h.pcall('alertList',{})).length,1);allSealed(h);
  await h.durable.run(h.who,null,async()=>{for(const kind of ['chats','workspaces','bookmarks','collection_items','price_alerts']){const rows=kind==='workspaces'?await h.durable.workspaceStore.list(h.who):await h.durable.conversationStore.list(h.who,kind);noSeal(rows);}});
  await h.chats.bookmarkRemove(h.ctx,{id:bookmark.id});await h.pcall('collectionRemove',{id:updated.id,version:updated.version});await h.pcall('alertRemove',{id:alert.id,version:alert.version});await h.wcall('delete',extra.id);await h.chats.delete(h.ctx,{id:chat.id});
  assert.deepEqual(await h.chats.list(h.ctx,{}),[]);assert.deepEqual(await h.chats.bookmarkList(h.ctx,{}),[]);assert.deepEqual(await h.wcall('list'),[]);assert.deepEqual(await h.pcall('collectionList',{}),[]);assert.deepEqual(await h.pcall('alertList',{}),[]);assert.equal(ownerRows(h).length,0);assert.equal(await h.durable.validSession(h.session),true);
 }
});
test('safe Mercari D1 and other-owner signed data survive unrelated tombstones and eraser without state writes',async()=>{
 const h=await harness(),r=await research(h),other=await harness({state:h.state,queue:h.queue});await catalogChat(other);await seedPersonal(other);allSealed(h);allSealed(other);
 const before=structuredClone([...h.state.map]),job=identityRecord([identityHash('unrelated-eBay-user',KEY)],'unrelated-synthetic');await tombstone(h.queue,job);h.state.operations.length=0;
 const result=await createStateEraser({queue:h.queue,state:h.state,hashKey:KEY,now:h.now})(job);assert.equal(result.changed,0);assert.equal(result.removed,0);assert.equal(result.reviewRequired,true);assert.deepEqual([...h.state.map],before);assert.ok(!h.state.operations.some(([op])=>op==='write'||op==='remove'));
 const restored=await h.chats.get(h.ctx,{id:r.id});assert.deepEqual(restored.research_resume,{event_id:r.eventId,card_id:CARD,grade_filter:'9'});noSeal(restored);
 await h.setMode('unreadable');assert.equal((await h.chats.get(h.ctx,{id:r.id})).research_resume.card_id,CARD);noSeal(await h.chats.get(h.ctx,{id:r.id}));
 const fresh=await research(h);assert.equal((await h.chats.get(h.ctx,{id:fresh.id})).research_resume.card_id,CARD);allSealed(h);
});
test('expired owner lease with only proven chats/workspaces repairs through gate outage without exposing storage proof',async()=>{
 for(const mode of ['missing','unreadable']){
  const h=await harness(),chat=await catalogChat(h),r=await research(h),before=await seedPersonal(h);allSealed(h);
  const lease='beta-v1/owners/'+h.who+'/lease.json';await h.state.write(lease,{id:randomUUID(),conversationId:chat.id,expiresAt:h.now()-1,phase:'working',cancelled:false},'0');await h.setMode(mode);
  const rows=await h.chats.list(h.ctx,{});assert.equal(rows.length,2);noSeal(rows);assert.equal(await h.state.read(lease),null);
  const restored=await h.chats.get(h.ctx,{id:r.id});assert.equal(restored.requiresRestart,false);assert.equal(restored.target,null);assert.equal(restored.busy,false);noSeal(restored);allSealed(h);
  const catalog=await h.chats.get(h.ctx,{id:chat.id});const resumed=await h.chats.send(h.ctx,{id:chat.id,version:catalog.version,text:'Find another catalog printing after repair'});assert.equal(resumed.busy,false);noSeal(resumed);
  assert.equal((await h.pcall('collectionList',{}))[0].notes,before.collection.notes);assert.equal((await h.pcall('alertList',{}))[0].threshold_minor,before.alert.threshold_minor);
 }
});
test('unsigned mixed legacy owner debt stays blocked and its original data is not overwritten by proven repairs',async()=>{
 const h=await harness();await catalogChat(h);const id=randomUUID(),key=h.key('chats',id),legacy={id,version:7,title:'Legacy mixed',createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,messages:[{text:'Retained history'}],workspaceId:null,pending:null,requiresReconfirmation:false,commerceAnchor:{platform:'mercari',selection:'opaque-old'},offers:[offer('ebay','target'),offer('mercari','target')]};
 await h.state.write(key,legacy,'0');const before=await h.state.read(key),lease='beta-v1/owners/'+h.who+'/lease.json';await h.state.write(lease,{id:randomUUID(),expiresAt:NOW-1,phase:'working',cancelled:false},'0');await h.setMode('missing');
 await assert.rejects(h.chats.list(h.ctx,{}),{code:'state_unavailable'});assert.deepEqual(await h.state.read(key),before);assert.equal((await h.state.read(lease)).value.phase,'working');assert.equal(await h.durable.validSession(h.session),true);
});
test('unknown/default/eBay origin downgrades and cannot be promoted by a later catalog turn',async()=>{
 for(const patch of [{platforms:undefined},{platforms:[]},{platforms:['ebay_us']}]){
  const h=await harness(),response=samples.research();if(patch.platforms?.includes('ebay_us')){response.offers[0].source='ebay_us';response.offers[0].url='https://www.ebay.com/itm/123';response.platforms[0].source='ebay_us';}
  const r=await research(h,{patch,response}),key=h.key('chats',r.id);assert.equal(Object.hasOwn((await h.state.read(key)).value,SEAL_FIELD),false);
  const current=await h.chats.get(h.ctx,{id:r.id});await h.chats.send(h.ctx,{id:r.id,version:current.version,text:'Find a new catalog printing'});assert.equal(Object.hasOwn((await h.state.read(key)).value,SEAL_FIELD),false);
  await h.setMode('unreadable');await assert.rejects(h.chats.get(h.ctx,{id:r.id}),{code:'state_unavailable'});
 }
});
test('a source-conflicting backend response is not certified even after an explicitly safe request',async()=>{
 const h=await harness(),response=samples.research();response.offers[0].url='https://www.ebay.com/itm/123';const r=await research(h,{response}),key=h.key('chats',r.id);assert.equal(Object.hasOwn((await h.state.read(key)).value,SEAL_FIELD),false);
 const job=identityRecord([identityHash('unrelated-user',KEY)],'conflict-tombstone');await tombstone(h.queue,job);await assert.rejects(h.chats.get(h.ctx,{id:r.id}),{code:'state_unavailable',reason:'deletion_scope_review_required'});
});
test('eraser mutates only the matching eBay target while signed rows for two owners stay byte-identical',async()=>{
 const h=await harness(),other=await harness({state:h.state,queue:h.queue});await catalogChat(h);await seedPersonal(h);await research(other);await seedPersonal(other);
 const id=randomUUID(),target=h.key('chats',id),value={version:1,notes:'Preserve unrelated collection',offers:[offer('ebay','target-user'),offer('ebay','other-user'),offer('mercari','target-user')]};await h.state.write(target,value,'0');
 const signed=[...h.state.map].filter(([name,row])=>managed(name)&&row.value[SEAL_FIELD]).map(([name,row])=>[name,structuredClone(row)]),job=identityRecord([identityHash('target-user',KEY)],'target-deletion');h.state.operations.length=0;
 const result=await createStateEraser({queue:h.queue,state:h.state,hashKey:KEY,now:h.now})(job);assert.equal(result.removed,1);assert.equal(result.changed,1);assert.equal(result.reviewRequired,true);
 const remaining=(await h.state.read(target)).value;assert.deepEqual(remaining.offers,value.offers.slice(1));assert.equal(remaining.notes,value.notes);
 for(const [name,row] of signed)assert.deepEqual(h.state.map.get(name),row,name);assert.deepEqual(h.state.operations.filter(([op])=>op==='write').map(([,name])=>name),[target]);assert.ok(!h.state.operations.some(([op])=>op==='remove'));
});
test('uppercase, encoded and scheme-relative foreign URLs cannot obtain a non-eBay pending receipt',async()=>{
 for(const query of ['Pikachu HTTPS://www.e%62ay.com/itm/123','Pikachu //www.e%62ay.com/itm/123','Pikachu ＨＴＴＰＳ：／／ｗｗｗ．ｅ％６２ａｙ．ｃｏｍ／ｉｔｍ／１２３']){
  const h=await harness(),chat=await h.chats.create(h.ctx,{});
  await h.chats.beginCommerce(h.ctx,{id:chat.id,version:chat.version,request_id:randomUUID(),operation:'research',request:request({query})});
  const name=h.key('chats',chat.id),row=await h.state.read(name);assert.equal(verifyNonEbaySeal(name,row.value,KEY),false);
  assert.equal(Object.hasOwn(row.value,SEAL_FIELD),false,'foreign source intent must downgrade rather than receive a proof');
 }
});
test('proof overhead above the workspace limit rejects before write and never silently downgrades a proven record',async()=>{
 const {stripSeal,sealNonEbayState}=require('../src/lib/pokemon/ebayStateProvenance.cjs'),hint={origin:'catalog',sources:['catalog']};
 for(const mode of ['open','missing']){
  const h=await harness({mode}),workspace=await h.wcall('start',{question:'Find a catalog printing',limit:5}),name=h.key('workspaces',workspace.id),old=await h.state.read(name);
  const base={...stripSeal(old.value),version:old.value.version+1,result:{note:''}},small=sealNonEbayState(name,base,KEY,hint,old.value);
  const length=1048576-Buffer.byteLength(JSON.stringify(small))+1,draft={...base,result:{note:'x'.repeat(length)}};assert.ok(Buffer.byteLength(JSON.stringify(draft))<1048576);
  h.state.operations.length=0;await assert.rejects(h.guarded.write(name,draft,old.generation,undefined,hint),{code:'state_storage_limit'});
  assert.deepEqual(await h.state.read(name),old);assert.equal(h.state.operations.filter(([op])=>op==='write').length,0);
 }
});
