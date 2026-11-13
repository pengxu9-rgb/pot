'use strict';
// Live persona test (2026-11-13): every owned-card and price-alert save said "The change was not confirmed" although
// the record was saved. The form compared JSON text in its own key order; records read through the deletion guard come
// back canonical (keys sorted). This saves through the real guarded store and checks the form's confirmation on what
// the list returns.
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {memory,gate,KEY}=require('./helpers/ebay-memory.cjs');
const {withDeletionGuard,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {createPersonalService}=require('../src/lib/pokemon/personalRecords.cjs');
const {changePersonal,recordMatches}=require('../src/lib/pokemon/personalChange.cjs');
const NOW=Date.parse('2026-11-13T12:00:00Z'),CARD='ja:SV2A:173/165:holo';

async function harness(){
 const state=memory(),queue=memory();if(!await queue.read(GATE))await gate(queue,'open');
 const guarded=withDeletionGuard(state,{queue,hashKey:KEY,now:()=>NOW});
 const durable=createDurableState({backend:guarded,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 const session=await durable.createSession(),who=durable.ownerFor(session),ctx={demoSession:session};
 const authenticate=async c=>(await durable.validSession(c?.demoSession))?{id:'owner-local-demo:'+c.demoSession}:null;
 const personal=createPersonalService({authenticate,store:durable.conversationStore,now:()=>NOW,
  getCard:async id=>({card:{card_id:id,name:'Synthetic Pikachu',language:'ja',set_code:'SV2A',collector_number:'173/165'}})});
 // The page's api(): operation names as the route maps them.
 const names={'collection-add':'collectionAdd','collection-list':'collectionList','alert-add':'alertAdd','alert-list':'alertList'};
 const api=(operation,payload)=>durable.run(who,null,()=>personal[names[operation]](ctx,payload));
 return {api};
}
// The form's condition objects, in the form's own key order (PersonalRecords.tsx ConditionFields).
const raw={kind:'raw',description:'unknown',grade_company:null,grade:null};
const graded={kind:'graded',description:null,grade_company:'PSA',grade:'10'};

test('a saved price alert is confirmed although the stored condition comes back with sorted keys',async()=>{
 const {api}=await harness(),id=randomUUID();
 const expected={kind:'alert',id,card_id:CARD,condition:raw,market:'JP',currency:'JPY',threshold_minor:10000};
 const result=await changePersonal({api,operation:'alert-add',listOperation:'alert-list',
  payload:{id,card_id:CARD,condition:raw,market:'JP',currency:'JPY',threshold_minor:10000,monitoring_consent:true},
  confirmed:records=>records.some(r=>recordMatches(r,expected))});
 assert.equal(result.error,null);assert.equal(result.confirmed,true);
 const stored=result.records.find(r=>r.id===id);
 assert.notEqual(JSON.stringify(stored.condition),JSON.stringify(raw),'storage really did reorder the keys');
});

test('a saved owned card is confirmed, and a record that differs in any compared field is not',async()=>{
 const {api}=await harness(),id=randomUUID();
 const expected={kind:'collection',id,card_id:CARD,condition:graded,quantity:1,notes:'pulled 2023'};
 const result=await changePersonal({api,operation:'collection-add',listOperation:'collection-list',
  payload:{id,card_id:CARD,condition:graded,quantity:1,notes:'pulled 2023',ownership_attested:true},
  confirmed:records=>records.some(r=>recordMatches(r,expected))});
 assert.equal(result.confirmed,true);
 const stored=result.records.find(r=>r.id===id);
 for(const change of [{id:randomUUID()},{card_id:'ja:SV2A:025/165:normal'},{quantity:2},{notes:'other'},
  {condition:{...graded,grade:'9'}},{condition:{...graded,grade_company:'BGS'}},{condition:raw},{condition:{...graded,kind:'raw'}}])
  assert.equal(recordMatches(stored,{...expected,...change}),false,JSON.stringify(change));
 assert.equal(recordMatches(stored,{...expected,kind:'alert',market:'JP',currency:'JPY',threshold_minor:1}),false);
});
