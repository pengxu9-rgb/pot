'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {memory,gate,KEY,stateKey,uuid,identityRecord}=require('./helpers/ebay-memory.cjs');
const {withDeletionGuard,tombstone}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {verifyNonEbaySeal}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createBetaQuota}=require('../src/lib/pokemon/betaQuota.cjs');
const samples=require('./commerceSamples.cjs');
const NOW=Date.parse('2026-10-22T01:00:01Z'),CARD='ja:SV2A:173/165:holo';
async function harness(){
 const queue=memory(),state=memory();await gate(queue,'open');
 const durable=createDurableState({backend:withDeletionGuard(state,{queue,hashKey:KEY,now:()=>NOW}),now:()=>NOW,
  config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 const session=await durable.createSession(),who=durable.ownerFor(session),ctx={demoSession:session};
 // Catalog workspace is a synthetic dependency. No collector/provider is called.
 const catalog={id:uuid,version:1,result:null,saved_decision:null,needs_reconfirmation:true,next_step:{prompt:'Restate the catalog question'}};
 const workspace={start:async()=>structuredClone(catalog),get:async()=>structuredClone(catalog)};
 const make=()=>durable.wrap(createConversationService({store:durable.conversationStore,workspace,now:()=>NOW,
  authenticate:async c=>(await durable.validSession(c?.demoSession))?{id:'owner-local-demo:'+c.demoSession}:null}));
 return {queue,state,durable,ctx,who,make};
}
async function research(h){
 const chats=h.make(),created=await chats.create(h.ctx,{}),request={card_id:CARD,query:'Pikachu SV2A 173/165 PSA 9',platforms:['mercari']};
 const begun=await chats.beginCommerce(h.ctx,{id:created.id,version:created.version,request_id:randomUUID(),operation:'research',request});
 assert.equal((await h.make().get(h.ctx,{id:created.id})).research_resume,undefined,'pending context cannot restore');
 await chats.finishCommerce(h.ctx,{id:created.id,event_id:begun.event_id,operation:'research',request,response:samples.research()});
 return {id:created.id,eventId:begun.event_id};
}
test('D1 research context survives the guarded durable service and navigation; a new catalog turn clears it',async()=>{
 const h=await harness(),r=await research(h),chats=h.make();
 const restored=await chats.get(h.ctx,{id:r.id});assert.deepEqual(restored.research_resume,{event_id:r.eventId,card_id:CARD,grade_filter:'9'});
 assert.equal(restored.target,null);assert.equal(restored.messages[0].commerce.schema,'pokemon.chat-commerce-summary.v1');
 assert.equal(Object.hasOwn(restored.messages[0].commerce,'grade_filter'),false,'old v1 summary shape is preserved');
 const summaries=await chats.list(h.ctx,{});assert.equal(summaries[0].id,r.id);assert.equal(Object.hasOwn(summaries[0],'research_resume'),false);
 assert.deepEqual((await h.make().get(h.ctx,{id:r.id})).research_resume,restored.research_resume);
 const next=await chats.send(h.ctx,{id:r.id,version:restored.version,text:'Find a different catalog printing'});
 assert.equal(next.research_resume,undefined);assert.equal((await h.state.read(stateKey('chats',h.who,r.id))).value.researchResume,null);
});
// Review of pot#147: with one unrelated eBay deletion on record, only a chat signed as free of eBay data may be used, and a
// chat is signed only from the moment it is empty. With no deletion on record none of this shows.
test('with a deletion on record, a chat made by its first check, question or note is signed and stays usable',async()=>{
 const request={card_id:CARD,query:'Pikachu SV2A 173/165 PSA 9',platforms:['mercari']},words=text=>[{id:randomUUID(),text}],make=()=>({id:randomUUID(),version:0,create:true});
 const signed=async(h,id)=>{const key=stateKey('chats',h.who,id);assert.equal(verifyNonEbaySeal(key,(await h.state.read(key)).value,KEY),true,'signed');};
 const check=async(h,chats,at,lookups)=>{const begun=await chats.beginCommerce(h.ctx,{...at,request_id:randomUUID(),operation:'research',request,...(lookups?{lookups}:{})});
  await chats.finishCommerce(h.ctx,{id:at.id,event_id:begun.event_id,operation:'research',request,response:samples.research()});await signed(h,at.id);return chats.get(h.ctx,{id:at.id});};
 const h=await harness(),chats=h.make();await tombstone(h.queue,identityRecord([identityHash('unrelated-user',KEY)],'unrelated-user-deletion'));
 // Made by a check that carries a question; checked again with another; then a question of its own.
 let chat=await check(h,chats,make(),words('Pikachu 173/165 PSA 9 under $50'));assert.deepEqual(chat.research_resume.card_id,CARD);assert.equal(chat.shopper_request.budget.minor,5000);assert.equal(chat.lookups_read.length,1);
 chat=await check(h,chats,{id:chat.id,version:chat.version},words('Pikachu 173/165 under $70'));assert.equal(chat.shopper_request.budget.minor,7000);assert.equal(chat.lookups_read.length,2);
 await chats.send(h.ctx,{id:chat.id,version:chat.version,text:'Find a different catalog printing',lookups:words('Pikachu 173/165 under $80')}).catch(()=>{});await signed(h,chat.id);
 chat=await chats.get(h.ctx,{id:chat.id});await check(h,chats,{id:chat.id,version:chat.version});
 // Made by a question, and by a note, each then checked.
 const asked=make();await chats.send(h.ctx,{...asked,text:'Find a different catalog printing',lookups:words('Pikachu 173/165 PSA 10')}).catch(()=>{});await signed(h,asked.id);
 let next=await chats.get(h.ctx,{id:asked.id});assert.equal(next.messages[0].text,'Find a different catalog printing');assert.equal(next.shopper_request.grade,'10');assert.equal(next.messages[0].lookups,undefined,'the record stays on the server');await check(h,chats,{id:next.id,version:next.version},words('Pikachu under $90'));
 const noted=make();next=await chats.action(h.ctx,{...noted,action:{type:'note',kind:'lookup',text:'Pikachu under $50'}});await signed(h,noted.id);await check(h,chats,{id:next.id,version:next.version},words('Pikachu PSA 9'));
 assert.equal((await chats.list(h.ctx,{})).filter(row=>row.unavailable).length,0);assert.equal((await chats.list(h.ctx,{})).length,3);
});
test('D1 private resume intent cannot escape through navigation or full get when its chat is quarantined',async()=>{
 const h=await harness(),r=await research(h),key=stateKey('chats',h.who,r.id),row=await h.state.read(key);
 await h.state.write(key,{...row.value,ebayDeletionReviewRequired:true},row.generation);
 assert.deepEqual(await h.make().list(h.ctx,{}),[{id:r.id,title:'Temporarily unavailable',updatedAt:0,expiresAt:0,unavailable:true}]);
 await assert.rejects(h.make().get(h.ctx,{id:r.id}),{code:'state_unavailable',reason:'deletion_scope_review_required'});
 assert.deepEqual((await h.state.read(key)).value.researchResume,row.value.researchResume,'navigation does not erase or overwrite unrelated intent');
});
test('D3 complete read/CAS quota reservations do not depend on an unreadable deletion gate',async()=>{
 const state=memory(),queue=memory();let queueReads=0;
 queue.read=async()=>{queueReads++;throw Error('synthetic deletion queue outage');};
 const backend=withDeletionGuard(state,{queue,hashKey:KEY,now:()=>NOW});
 const q=createBetaQuota({config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1'},backend,now:()=>600000});
 const principal='a'.repeat(64),results=await Promise.allSettled(Array.from({length:8},()=>q.admit(principal)));
 assert.ok(results.every(r=>r.status==='fulfilled'));assert.equal(queueReads,0);
 assert.equal((await state.read('beta-v1/rate/account-'+principal+'.json')).value.dayCount,8);
 assert.equal((await state.read('beta-v1/rate/global.json')).value.dayCount,8);
});
test('proven non-eBay D1 commerce survives unrelated tombstones; unsigned legacy intent remains gated',async()=>{
 const h=await harness(),r=await research(h),key=stateKey('chats',h.who,r.id),before=await h.state.read(key);
 await tombstone(h.queue,identityRecord([identityHash('unrelated-user',KEY)],'unrelated-user-deletion'));
 const restored=await h.make().get(h.ctx,{id:r.id});assert.deepEqual(restored.research_resume,{event_id:r.eventId,card_id:CARD,grade_filter:'9'});
 assert.equal(Object.hasOwn(restored,'ebayStateProvenance'),false);assert.deepEqual(await h.state.read(key),before);
 const legacy=require('../src/lib/pokemon/ebayStateProvenance.cjs').stripSeal(before.value);await h.state.write(key,legacy,before.generation);
 const original=await h.state.read(key);
 await assert.rejects(h.make().get(h.ctx,{id:r.id}),{code:'state_unavailable',reason:'deletion_scope_review_required'});
 assert.deepEqual(await h.state.read(key),original,'unknown source lineage is not permission to erase non-eBay data');
});
