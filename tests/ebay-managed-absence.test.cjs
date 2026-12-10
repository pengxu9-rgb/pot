'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createController}=require('../cloud/ebay-deletion/firestore-service.cjs');
const {runAdmin,requestSha256,REQUEST_SCHEMA,DATABASE,PROJECT}=require('../cloud/ebay-deletion/admin.cjs');
const {sealNonEbayState}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const {notification}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {JOBS,REVIEW_DECISIONS}=require('../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {firestoreMemory}=require('./helpers/ebay-firestore-memory.cjs');
const {gate,stateKey,uuid,KEY,offer}=require('./helpers/ebay-memory.cjs');
const QUEUE='pivota-prod-pot-ebay-deletion-388293626878',STATE='pivota-prod-pot-beta-state-388293626878';
const endpoint='https://storage.googleapis.com',key=stateKey(),now=Date.now;
async function setup(stateBucket=STATE,hook){
 const q=brandedMemory(QUEUE,{endpoint}),s=brandedMemory(stateBucket,{endpoint}),fs=firestoreMemory({now,hook});
 await gate(q,'open');
 const controller=createController({ledger:fs.ledger,queue:q.backend,state:s.backend,hashKey:KEY,now,emit:()=>{}});
 return {q,s,fs,controller,inspect:()=>controller.inspectCurrentScope()};
}
const notice=()=>notification(Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},
 notification:{notificationId:'synthetic-sticky-test',eventDate:'2026-11-04T00:00:00Z',publishDate:'2026-11-04T00:00:01Z',
  publishAttemptCount:1,data:{userId:'synthetic-target'}}})),KEY,{includeIdentityHashes:true});
function certified(){
 const at=now();
 const value=sealNonEbayState(key,{id:uuid,version:0,title:'New chat',
  createdAt:at,updatedAt:at,expiresAt:at+86400000,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true},
 KEY,{origin:'catalog',sources:['catalog']},null);
 assert.ok(value);
 return value;
}
test('proof requires a complete roster and a positive path-bound source seal; never changes state or disposes a job',async()=>{
 const h=await setup();
 await h.s.write(key,certified(),'0');
 const first=await h.inspect(),second=await h.inspect();
 assert.deepEqual(first,second);
 assert.equal(first.status,'observed_no_match_in_current_scope');
 assert.equal(first.counts.verifiedNonEbay,1);
 assert.equal(first.complete,false);
 assert.equal(first.externalQuiescenceVerified,false);
 assert.match(first.evidenceSha256,/^[a-f0-9]{64}$/);
 assert.ok(!JSON.stringify(first).includes(key));
 assert.equal(h.s.operations.filter(([op])=>op==='write').length,1);
 assert.equal(h.fs.calls.some(call=>call.action==='commit'),false);
});

test('unsigned, forged, marked, and actual eBay data each block an absence observation',async t=>{
 const sealed=certified();
 const cases={unsigned:{version:3},tampered:{...sealed,title:'Tampered'},
  alreadyMarked:{version:3,ebayDeletionReviewRequired:true},typedEbay:{offers:[offer('ebay_us','other-seller')]},
  unknownPath:sealed};
 for(const [name,value] of Object.entries(cases))await t.test(name,async()=>{
  const h=await setup(),path=name==='unknownPath'?'beta-v1/owners/unknown.json':key;
  await h.s.write(path,value,'0');
  const result=await h.inspect();
  assert.equal(result.status,'review_required');
  assert.equal(result.reason,'scope_provenance_unverified');
  assert.equal(result.counts.unverified,1);
  assert.equal(result.evidenceSha256,undefined);
  assert.deepEqual((await h.s.read(path)).value,value);
 });
});

test('partial listings, concurrent insertion, content CAS drift, and a restore transition cannot certify absence',async t=>{
 for(const race of ['partial','insert','replace','gate'])await t.test(race,async()=>{
  const h=await setup();
  const value=certified();
  await h.s.write(key,value,'0');
  const list=h.s.listPage.bind(h.s);let listings=0;
  h.s.listPage=async(...args)=>{
   listings++;
   if(race==='insert'&&listings===2)await h.s.write(stateKey('chats','b'.repeat(64)),{version:0},'0');
   if(race==='replace'&&listings===2)await h.s.write(key,value,'1');
   if(race==='gate'&&listings===2)await gate(h.q,'closed');
   return {...await list(...args),...(race==='partial'?{cursor:'synthetic-next-page'}:{})};
  };
  const result=await h.inspect();
  assert.equal(result.status,'review_required');
  assert.equal(result.evidenceSha256,undefined);
  assert.equal(result.reason,race==='partial'?'scope_inventory_incomplete':race==='gate'?'scope_observation_unavailable':'scope_roster_changed');
 });
});

test('quarantine persists as an unresolved result without modifying the shared owner object',async()=>{
 const h=await setup();
 const body={version:3,commerceAnchor:{opaque:'synthetic'},ebayDeletionReviewRequired:true};
 const generation=await h.s.write(key,body,'0');
 const n=notice();
 await h.fs.ledger.accept(n);
 await h.controller.worker();
 const job=h.fs.map.get(JOBS+n.id).value;
 assert.equal(job.status,'awaiting_review');
 assert.deepEqual(job.result,{scanned:1,changed:0,removed:0,unresolved:1});
 assert.deepEqual(await h.s.read(key),{generation,value:body});
});

test('the observation rejects a different storage bucket even when it is empty',async()=>{
 const h=await setup('synthetic-other-bucket');
 assert.equal((await h.inspect()).reason,'scope_backend_unverified');
});

test('operator resolution uses fresh evidence before and after its exact audited queue transition',async t=>{
 for(const drift of ['none','before','after'])await t.test(drift,async()=>{
  let h;
  h=await setup(STATE,async({phase,action,body})=>{
   if(drift==='after'&&phase==='afterCommit'&&action==='commit'&&
     body.writes.some(w=>w.update.name.includes('/'+REVIEW_DECISIONS))){
    const newPath=stateKey('chats','b'.repeat(64));
    if(!h.s.map.has(newPath))await h.s.write(newPath,{version:0},'0');
   }
  });
  const n=notice();
  await h.s.write(key,certified(),'0');
  await h.fs.ledger.accept(n);await h.controller.worker();
  const observed=await h.inspect(),review=await h.fs.ledger.inspectReview(n.id);
  const base={schema:REQUEST_SCHEMA,projectId:PROJECT,database:DATABASE,queueBucket:QUEUE};
  const request={...base,action:'resolve_proven_current_scope',identityKeyId:review.proof.identityKeyId,
   maintenanceConfirmed:true,externalQuiescenceConfirmed:true,jobId:n.id,expectedProof:review.proof,
   expectedGateGeneration:observed.gateGeneration,expectedJobUpdateTime:review.jobUpdateTime,
   expectedReceiptUpdateTime:review.receiptUpdateTime,evidenceSha256:observed.evidenceSha256,
   targetAbsentFromCurrentManagedScopeConfirmed:true};
  const env={EBAY_DELETION_AUTHORITY_DRIVER:'firestore',EBAY_DELETION_FIRESTORE_DATABASE:DATABASE,
   EBAY_DELETION_QUEUE_BUCKET:QUEUE,EBAY_DELETION_STATE_BUCKET:STATE,EBAY_DELETION_HASH_KEY:KEY,
   POKEMON_CREATOR_STATE_MAINTENANCE:'true'};
  if(drift==='before')await h.s.write(key,{version:1},'1');
  const result=await runAdmin({request,approvedRequestSha256:requestSha256(request),env,ledger:h.fs.ledger,queue:h.q.backend,state:h.s.backend});
  const current=await h.fs.ledger.inspectReview(n.id);
  const decisions=[...h.fs.map.keys()].filter(name=>name.startsWith(REVIEW_DECISIONS));
  assert.equal(result.deletionComplete,false);
  assert.equal(result.externalQuiescenceVerified,false);
  assert.equal(result.ok,drift==='none');
  assert.equal(current.status,drift==='none'?'processed_current_scope':'awaiting_review');
  assert.equal(decisions.length,drift==='none'?1:drift==='before'?0:2);
  if(drift==='before')assert.equal(result.code,'admin_current_scope_evidence_unverified');
  if(drift==='after')assert.equal(result.reviewCompensation,'reopened');
 });
});
