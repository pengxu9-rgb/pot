'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {identityHash,notification,redactDocument}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {KEY}=require('./helpers/ebay-memory.cjs');
const options={hasHistory:true,trustImmutableUserId:true};
const offer=(userId,id)=>({source:'ebay_us',seller:{userId,id,display_name:id,url:null,evidence_ref:'synthetic',observed_at:'2026-11-04T00:00:00Z',reputation:null},title:'Synthetic card'});
test('typed hash map is explicit for transactional receiver and does not change legacy receipt schema',()=>{
 const raw=Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:'synthetic-map',eventDate:'2026-11-04T00:00:00Z',publishDate:'2026-11-04T00:00:00Z',publishAttemptCount:1,data:{userId:'synthetic-stable',username:'synthetic-alias'}}}));
 const legacy=notification(raw,KEY),indexed=notification(raw,KEY,{includeIdentityHashes:true});
 assert.equal(legacy.identityHashes,undefined);assert.deepEqual(indexed.identities,Object.values(indexed.identityHashes).sort());
 assert.equal(indexed.identityHashes.userId,identityHash('synthetic-stable',KEY,'userId'));
});
test('immutable ID deletes renamed target listing while preserving other account and same-name other platform',()=>{
 const wanted=[identityHash('target',KEY,'userId'),identityHash('old-name',KEY,'username')];
 const doc={version:1,offers:[offer('target','new-name'),offer('different-user','old-name'),{...offer('target','old-name'),source:'mercari'}]};
 const result=redactDocument(doc,wanted,KEY,options);
 assert.equal(result.removed,1);assert.equal(result.unresolved,0);assert.deepEqual(result.value.offers,doc.offers.slice(1));
});
test('indexed absence cannot admit legacy alias-only or generic seller identifiers after deletion history exists',()=>{
 for(const seller of [{username:'new-name'},{id:'generic-id'}]){
  const result=redactDocument({offers:[{source:'ebay_us',seller,title:'Synthetic card'}]},[],KEY,options);
  assert.equal(result.removed,0);assert.ok(result.unresolved>0);assert.equal(result.value.ebayDeletionReviewRequired,true);
 }
 const strong=redactDocument({offers:[offer('different-user','old-name')]},[],KEY,options);assert.equal(strong.unresolved,0);
});
test('immutable-target match preserves and quarantines root, mixed wrapper and unknown fields',()=>{
 const wanted=[identityHash('target',KEY,'userId')];
 for(const doc of [offer('target','new-name'),{offers:[{...offer('target','new-name'),extraDerived:'unknown'}]}]){
  const result=redactDocument(doc,wanted,KEY,options);assert.equal(result.removed,0);assert.ok(result.unresolved>0);
 }
});

test('conflicting source markers cannot make an indexed negative lookup admit ambiguous eBay data',()=>{
 const row={...offer('target','renamed'),source:'mercari',platform:'ebay_us'};
 for(const ids of [[],[identityHash('target',KEY,'userId')]]){
  const r=redactDocument({offers:[row]},ids,KEY,options);assert.equal(r.removed,0);assert.ok(r.unresolved>0);assert.equal(r.value.ebayDeletionReviewRequired,true);
 }
});
