'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey,uuid,identityRecord}=require('./helpers/ebay-memory.cjs');
const {withDeletionGuard,tombstone,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const NOW=1900000000000,SAFE='00000000-0000-4000-8000-000000000002';
const doc=(id,extra={})=>({id,version:1,title:'Catalog conversation',createdAt:NOW-2000,updatedAt:NOW-1000,expiresAt:NOW+86400000,
 messages:[{id:SAFE,role:'user',status:'submitted',text:'Find a catalog printing',createdAt:NOW-2000}],workspaceId:null,pending:null,requiresReconfirmation:true,...extra});
async function harness(){
 const queue=memory(),state=memory();await gate(queue,'open');
 const guarded=withDeletionGuard(state,{queue,hashKey:KEY});
 const durable=createDurableState({backend:guarded,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 const session=await durable.createSession(),who=durable.ownerFor(session),ctx={demoSession:session};
 const chats=durable.wrap(createConversationService({store:durable.conversationStore,workspace:{},now:()=>NOW,
   authenticate:async c=>(await durable.validSession(c?.demoSession))?{id:'owner-local-demo:'+c.demoSession}:null}));
 return {queue,state,guarded,durable,who,ctx,chats};
}
async function seed(h,id,value){await h.state.write(stateKey('chats',h.who,id),value,'0');}
const unavailable={id:uuid,title:'Temporarily unavailable',updatedAt:0,expiresAt:0,unavailable:true};
test('actual wrapped chat service isolates a quarantined chat; safe get/list/create still work without leaking private content',async()=>{
 const h=await harness();const poisoned=doc(uuid,{title:'private seller title',ebayDeletionReviewRequired:true,commerceAnchor:{secretSelection:'private opaque value'}});
 await seed(h,uuid,poisoned);await seed(h,SAFE,doc(SAFE));await h.state.write(stateKey('chats','b'.repeat(64)),doc(uuid,{title:'other owner'}),'0');
 const original=await h.state.read(stateKey('chats',h.who));h.state.operations.length=0;
 assert.deepEqual(await h.chats.list(h.ctx,{}),[{id:SAFE,title:'Catalog conversation',updatedAt:NOW-1000,expiresAt:NOW+86400000},unavailable]);
 assert.equal((await h.chats.get(h.ctx,{id:SAFE})).title,'Catalog conversation');
 await assert.rejects(h.chats.get(h.ctx,{id:uuid}),{code:'state_unavailable',reason:'deletion_scope_review_required'});
 const created=await h.chats.create(h.ctx,{});assert.equal(created.title,'New chat');assert.deepEqual(created.messages,[]);
 assert.deepEqual(await h.state.read(stateKey('chats',h.who)),original);
 assert.ok(!h.state.operations.some(([op,key])=>op!=='read'&&key===stateKey('chats',h.who)));
 assert.equal(await h.durable.validSession(h.ctx.demoSession),true);
});
test('expired quarantined records count toward retention and are never expired/deleted by navigation or create',async()=>{
 const h=await harness();await seed(h,uuid,doc(uuid,{expiresAt:NOW-1,ebayDeletionReviewRequired:true}));
 const before=await h.state.read(stateKey('chats',h.who));assert.deepEqual(await h.chats.list(h.ctx,{}),[unavailable]);
 await h.chats.create(h.ctx,{});assert.deepEqual(await h.state.read(stateKey('chats',h.who)),before);
 assert.ok(!h.state.operations.some(([op,key])=>op==='remove'&&key===stateKey('chats',h.who)));
});
test('quarantined placeholders cannot bypass the owner chat retention limit',async()=>{
 const h=await harness();for(let i=0;i<50;i++){const id='00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0');await seed(h,id,doc(id,{ebayDeletionReviewRequired:true,expiresAt:NOW-1}));}
 h.state.operations.length=0;assert.equal((await h.chats.list(h.ctx,{})).length,50);
 await assert.rejects(h.chats.create(h.ctx,{}),{code:'workspace_retention_limit'});
 assert.ok(!h.state.operations.some(([op,key])=>op!=='read'&&key.includes('/chats/')));
});
test('gate failure never exposes legacy bodies; proven fresh creation proceeds only outside explicit restore closure',async()=>{
 for(const mode of ['missing','unreadable','closed','replay','corrupt']){
  const h=await harness();await seed(h,uuid,doc(uuid,{title:'private non-eBay title'}));
  if(mode==='missing'){const r=await h.queue.read(GATE);await h.queue.remove(GATE,r.generation);}
  else if(mode==='unreadable')h.queue.read=async()=>{throw Error('synthetic queue outage');};
  else if(mode==='corrupt'){const r=await h.queue.read(GATE);await h.queue.write(GATE,{},r.generation);}
  else await gate(h.queue,mode);
  h.state.operations.length=0;assert.deepEqual(await h.chats.list(h.ctx,{}),[unavailable]);
  assert.ok(h.state.operations.some(([op,key])=>op==='read'&&key.includes('/chats/')),'raw state is read only to classify scope; response still contains no body');
  await assert.rejects(h.chats.get(h.ctx,{id:uuid}),{code:'state_unavailable'});
  if(['closed','replay'].includes(mode))await assert.rejects(h.chats.create(h.ctx,{}),{code:'state_unavailable'});
  else{const fresh=await h.chats.create(h.ctx,{});assert.deepEqual(fresh.messages,[]);assert.equal(fresh.title,'New chat');
   const stored=await h.state.read(stateKey('chats',h.who,fresh.id));assert.equal(require('../src/lib/pokemon/ebayStateProvenance.cjs').verifyNonEbaySeal(stateKey('chats',h.who,fresh.id),stored.value,KEY),true);}
  assert.equal(await h.durable.validSession(h.ctx.demoSession),true);
  assert.equal((await h.state.read(stateKey('chats',h.who))).value.title,'private non-eBay title');
 }
});
test('a corrupt or vanished tombstone hides content in navigation and continues to reject full document access',async()=>{
 for(const mode of ['invalid','vanished']){
  const h=await harness(),name='ebay-deletion/v1/tombstones/corrupt.json';await seed(h,uuid,doc(uuid));
  if(mode==='invalid')await h.queue.write(name,{identities:['bad']},'0');
  else{h.queue.listPage=async()=>({names:[name],cursor:null});}
  assert.deepEqual(await h.chats.list(h.ctx,{}),[unavailable]);await assert.rejects(h.chats.get(h.ctx,{id:uuid}),{code:'state_unavailable'});
 }
});
test('state I/O errors and malformed documents are not silently turned into quarantine placeholders',async()=>{
 const h=await harness();await seed(h,uuid,doc(uuid));const read=h.state.read;
 h.state.read=async(key,...args)=>{if(key.includes('/chats/'))throw Error('synthetic state I/O failure');return read(key,...args);};
 await assert.rejects(h.chats.list(h.ctx,{}),/synthetic state I\/O failure/);
 h.state.read=read;const row=await h.state.read(stateKey('chats',h.who));await h.state.write(stateKey('chats',h.who),{...doc(uuid),id:SAFE},row.generation);
 await assert.rejects(h.chats.list(h.ctx,{}),{code:'state_unavailable'});
});
test('navigation is scoped by held owner and exact chat paths; it cannot enumerate or project other state kinds',async()=>{
 const h=await harness();await assert.rejects(h.durable.conversationStore.listChatNavigation(h.who),{code:'state_lease_lost'});
 await assert.rejects(h.durable.run(h.who,null,()=>h.durable.conversationStore.listChatNavigation('b'.repeat(64))),{code:'state_lease_lost'});
 await assert.rejects(h.guarded.readChatNavigation(stateKey('workspaces',h.who)),{code:'state_unavailable',reason:'invalid_chat_navigation_scope'});
 h.guarded.list=async()=>[stateKey('chats','b'.repeat(64))];await assert.rejects(h.chats.list(h.ctx,{}),{code:'state_unavailable'});
});
test('navigation never supplies a write generation or recovery document; a subsequent guarded mutation still fails',async()=>{
 const h=await harness();await seed(h,uuid,doc(uuid,{ebayDeletionReviewRequired:true}));const before=await h.state.read(stateKey('chats',h.who));
 await assert.rejects(h.durable.run(h.who,null,async()=>{
  const summaries=await h.durable.conversationStore.listChatNavigation(h.who);assert.deepEqual(summaries,[unavailable]);
  await h.durable.conversationStore.put(h.who,'chats',uuid,{...summaries[0],title:'must not persist'});
 }),{code:'state_unavailable',reason:'deletion_scope_review_required'});
 assert.deepEqual(await h.state.read(stateKey('chats',h.who)),before);
});
test('expired-owner lease recovery quarantines isolated bodies while healthy navigation and new chat remain usable',async()=>{
 const h=await harness(),poisoned=doc(uuid,{ebayDeletionReviewRequired:true,commerceAnchor:{platform:'mercari',opaque:'preserve other business'}});
 await seed(h,uuid,poisoned);await seed(h,SAFE,doc(SAFE));
 const key='beta-v1/owners/'+h.who+'/lease.json';await h.state.write(key,{id:SAFE,expiresAt:NOW-1,phase:'working',cancelled:false},'0');
 assert.deepEqual(await h.chats.list(h.ctx,{}),[{id:SAFE,title:'Catalog conversation',updatedAt:NOW-1000,expiresAt:NOW+86400000},unavailable]);
 const repaired=(await h.state.read(stateKey('chats',h.who))).value;
 assert.deepEqual(repaired,{...poisoned,version:poisoned.version+1,confirmationInvalidatedByFailure:true});
 assert.deepEqual(repaired.commerceAnchor,poisoned.commerceAnchor);assert.deepEqual(repaired.messages,poisoned.messages);
 await assert.rejects(h.chats.get(h.ctx,{id:uuid}),{code:'state_unavailable',reason:'deletion_scope_review_required'});
 assert.equal((await h.chats.get(h.ctx,{id:SAFE})).title,'Catalog conversation');assert.equal((await h.chats.create(h.ctx,{})).title,'New chat');
 assert.equal(await h.state.read(key),null);
});
test('actual workspace, bookmark, collection and alert services stop on missing/unreadable gate for legacy unknown non-eBay fixtures',async()=>{
 const {createPrivateCollectorWorkspace}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
 const {createPersonalService}=require('../src/lib/pokemon/personalRecords.cjs');
 for(const mode of ['missing','unreadable']){
  const h=await harness();
  const authenticate=async c=>(await h.durable.validSession(c?.demoSession))?{id:'owner-local-demo:'+c.demoSession}:null;
  const workspace=createPrivateCollectorWorkspace({client:{advance:()=>{throw Error('unexpected collector call');}},authenticate,store:h.durable.workspaceStore,now:()=>NOW});
  const personal=createPersonalService({authenticate,store:h.durable.conversationStore,now:()=>NOW,getCard:()=>{throw Error('unexpected catalog call');}});
  for(const kind of ['workspaces','bookmarks','collection_items','price_alerts'])await h.state.write(stateKey(kind,h.who),doc(uuid),'0');
  if(mode==='missing'){const row=await h.queue.read(GATE);await h.queue.remove(GATE,row.generation);}
  else h.queue.read=async()=>{throw Error('synthetic queue outage');};
  const before=structuredClone([...h.state.map]);
  await assert.rejects(h.durable.run(h.who,uuid,()=>workspace.get(h.ctx,uuid)),{code:'state_unavailable'});
  await assert.rejects(h.chats.bookmarkList(h.ctx,{}),{code:'state_unavailable'});
  await assert.rejects(h.durable.run(h.who,null,()=>personal.collectionList(h.ctx,{})),{code:'state_unavailable'});
  await assert.rejects(h.durable.run(h.who,null,()=>personal.alertList(h.ctx,{})),{code:'state_unavailable'});
  assert.deepEqual([...h.state.map],before);assert.equal(await h.durable.validSession(h.ctx.demoSession),true);
 }
});
test('navigation and an unrelated new chat never reintroduce an already tombstoned listing',async()=>{
 const h=await harness();const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
 await tombstone(h.queue,identityRecord([identityHash('seller-to-delete',KEY)],'synthetic'));
 await seed(h,uuid,doc(uuid,{offers:[{source:'ebay',seller:{userId:'seller-to-delete'},title:'synthetic listing'}]}));
 const summaries=await h.chats.list(h.ctx,{});assert.equal(summaries.length,1);assert.equal(summaries[0].unavailable,undefined);
 const read=await h.durable.run(h.who,uuid,()=>h.durable.conversationStore.get(h.who,'chats',uuid));assert.deepEqual(read.offers,[]);
 await h.chats.create(h.ctx,{});assert.deepEqual((await h.durable.run(h.who,uuid,()=>h.durable.conversationStore.get(h.who,'chats',uuid))).offers,[]);
});
