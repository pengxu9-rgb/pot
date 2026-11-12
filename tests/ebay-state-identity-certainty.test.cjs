'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey}=require('./helpers/ebay-memory.cjs');
const {notification,redactDocument}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {withDeletionGuard,createStateEraser,tombstone}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const immutable='synthetic-immutable-account-A';
const alias='synthetic-account-A-alias';
const leaf=seller=>({source:'ebay_us',seller,title:'synthetic seller listing'});
function acceptedJob(data={userId:immutable}){
 return notification(Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},
  notification:{notificationId:'synthetic-certainty-notification',eventDate:'2026-11-02T00:00:00Z',publishDate:'2026-11-02T00:00:01Z',publishAttemptCount:1,data}})),KEY);
}
async function setup(data){
 const queue=memory(),state=memory();await gate(queue,'open');const job=acceptedJob(data);await tombstone(queue,job);
 return {queue,state,job,guard:withDeletionGuard(state,{queue,hashKey:KEY}),erase:createStateEraser({queue,state,hashKey:KEY})};
}
test('userId-only notification withholds unmatched username/EIAS leaves without deleting mixed seller or platform data',async()=>{
 for(const kind of ['username','eiasToken']){
  const h=await setup(),key=stateKey();
  const uncertain=leaf({[kind]:alias}),other=leaf({userId:'synthetic-other-account'}),mercari={source:'mercari',seller:{id:alias},title:'unrelated seller listing'};
  const original={version:7,notes:'keep user bookkeeping',offers:[uncertain,other,mercari]};
  await h.state.write(key,original,'0');const before=await h.state.read(key);
  await assert.rejects(h.guard.read(key),{code:'state_unavailable',reason:'deletion_scope_review_required'});
  assert.deepEqual(await h.state.read(key),before,'read admission does not mutate uncertain or unrelated data');
  const result=await h.erase(h.job),row=await h.state.read(key);
  assert.equal(result.removed,0);assert.ok(result.unresolved>0);assert.equal(result.reviewRequired,true);
  assert.deepEqual(row.value,{...original,version:8,ebayDeletionReviewRequired:true});
  assert.equal(h.state.operations.some(([op])=>op==='remove'),false);
  await assert.rejects(h.guard.read(key),{code:'state_unavailable',reason:'deletion_scope_review_required'});
  const again=await h.erase(h.job);assert.equal(again.changed,0);assert.deepEqual(await h.state.read(key),row,'quarantine is idempotent');
 }
});
test('nonmatching old aliases remain uncertain even when notification includes a newer optional alias',()=>{
 const job=acceptedJob({userId:immutable,username:'synthetic-current-alias',eiasToken:'synthetic-current-eias'});
 for(const kind of ['username','eiasToken']){
  const original={offers:[leaf({[kind]:'synthetic-old-alias'})]},r=redactDocument(original,job.identities,KEY);
  assert.equal(r.removed,0);assert.equal(r.unresolved,1);assert.deepEqual(r.value,{...original,ebayDeletionReviewRequired:true});
 }
});
test('guard rejects reintroducing an unresolved alias-only record after a userId-only tombstone',async()=>{
 for(const kind of ['username','eiasToken']){
  const h=await setup(),key=stateKey(),value={offers:[leaf({[kind]:alias})]};
  await assert.rejects(h.guard.write(key,value,'0'),{code:'state_unavailable',reason:'deletion_scope_review_required'});
  assert.equal(await h.state.read(key),null,'no new alias data is persisted after rejected admission');
 }
});
test('a different immutable userId remains readable and byte-identical without global withholding',async()=>{
 const h=await setup(),key=stateKey(),original={version:4,offers:[leaf({userId:'synthetic-other-account',username:'synthetic-other-alias',eiasToken:'synthetic-other-eias'})]};
 await h.state.write(key,original,'0');const before=await h.state.read(key);h.state.operations.length=0;
 assert.deepEqual((await h.guard.read(key)).value,original);
 const result=await h.erase(h.job);assert.equal(result.changed,0);assert.equal(result.removed,0);assert.equal(result.unresolved,0);
 assert.deepEqual(await h.state.read(key),before);assert.equal(h.state.operations.some(([op])=>op!=='read'),false);
});
test('no tombstones leaves alias-only records readable without a new global data dependency',async()=>{
 const queue=memory(),state=memory();await gate(queue,'open');const key=stateKey(),original={offers:[leaf({username:alias}),leaf({eiasToken:alias})]};
 await state.write(key,original,'0');assert.deepEqual(redactDocument(original,[],KEY).value,original);
 assert.deepEqual((await withDeletionGuard(state,{queue,hashKey:KEY}).read(key)).value,original);
});
test('exact typed target matches retain existing scoped deletion while conflicting aliases stay quarantined',()=>{
 const job=acceptedJob({userId:immutable,username:alias,eiasToken:'synthetic-eias-A'});
 for(const seller of [{userId:immutable},{username:alias},{eiasToken:'synthetic-eias-A'},{userId:immutable,username:alias,eiasToken:'synthetic-eias-A'}]){
  const other={source:'snkrdunk',seller:{userId:immutable},title:'keep other platform'},r=redactDocument({offers:[leaf(seller),other]},job.identities,KEY);
  assert.equal(r.removed,1);assert.equal(r.unresolved,0);assert.deepEqual(r.value,{offers:[other]});
 }
 for(const seller of [{userId:immutable,username:'contradictory-alias'},{userId:'synthetic-other-account',username:alias},{userId:immutable,eiasToken:'contradictory-eias'}]){
  const original={offers:[leaf(seller)]},r=redactDocument(original,job.identities,KEY);
  assert.equal(r.removed,0);assert.equal(r.unresolved,1);assert.deepEqual(r.value,{...original,ebayDeletionReviewRequired:true});
 }
});
test('CAS conflict during quarantine cannot overwrite another seller/platform update',async()=>{
 const h=await setup(),key=stateKey(),original={version:1,offers:[leaf({username:alias})],notes:'initial'};
 await h.state.write(key,original,'0');const write=h.state.write;let race=true;
 const updated={...original,version:9,offers:[...original.offers,{source:'shopify',seller:{id:'synthetic-merchant'},title:'new unrelated listing'}],notes:'concurrently updated'};
 h.state.write=async(name,value,generation,...args)=>{
  if(name===key&&race){race=false;await write(name,updated,generation,...args);}
  return write(name,value,generation,...args);
 };
 await assert.rejects(h.erase(h.job),{code:'state_version_conflict'});assert.deepEqual((await h.state.read(key)).value,updated);
 const result=await h.erase(h.job);assert.equal(result.removed,0);assert.ok(result.unresolved>0);
 assert.deepEqual((await h.state.read(key)).value,{...updated,version:10,ebayDeletionReviewRequired:true});
});
