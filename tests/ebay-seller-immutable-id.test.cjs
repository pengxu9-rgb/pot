'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateSeller,sellerIdentityTuple,sellerView}=require('../src/lib/pokemon/sellerEvidence.cjs');
const {validateOffer}=require('../src/lib/pokemon/commerceContract.cjs');
const {selectionMatches}=require('../src/lib/pokemon/bnsChatState.cjs');
const samples=require('./commerceSamples.cjs');
const STAMP='2026-10-22T01:00:00Z',clock=Date.parse('2026-10-22T01:00:02Z');
const seller=()=>({id:'fixture-username',display_name:'Current seller name',url:'https://www.ebay.com/usr/fixture-username',userId:'synthetic-immutable-user',evidence_ref:'fixture:verified-item-detail',observed_at:STAMP,reputation:null});
const offer=()=>({...samples.offer(),source:'ebay_us',native_id:'v1|123456789012|0',url:'https://www.ebay.com/itm/123456789012',currency:'USD',seller:seller()});
test('eBay immutable userId remains separately typed while legacy username/profile labels survive',()=>{
 const o=offer();assert.equal(validateOffer(o),o);assert.equal(validateSeller(o.seller,'ebay',STAMP),o.seller);
 assert.equal(o.seller.id,'fixture-username');assert.equal(sellerView(o).label,'Current seller name');
 assert.deepEqual(sellerIdentityTuple(o),['fixture-username','Current seller name','https://www.ebay.com/usr/fixture-username','synthetic-immutable-user']);
 const legacy=structuredClone(o);delete legacy.seller.userId;assert.equal(validateOffer(legacy),legacy);
 assert.equal(sellerIdentityTuple(legacy).length,3);
});
test('immutable ID changes or disappears require reselection even when username is reused',()=>{
 const o=offer(),selected={...samples.selection(),offer:structuredClone(o)};
 assert.equal(selectionMatches(selected,o,clock),true);
 assert.equal(selectionMatches(selected,{...o,seller:{...o.seller,userId:'different-immutable-user'}},clock),false);
 const missing=structuredClone(o);delete missing.seller.userId;assert.equal(selectionMatches(selected,missing,clock),false);
 assert.equal(selectionMatches(selected,{...o,seller:{...o.seller,id:'renamed-seller',display_name:'Renamed seller',url:'https://www.ebay.com/usr/renamed-seller'}},clock),false);
});
test('optional userId cannot label another platform or accept malformed/unknown values',()=>{
 for(const source of ['mercari','snkrdunk','shopify'])assert.throws(()=>validateSeller({...seller(),url:null},source,STAMP),{code:'invalid_commerce_response'});
 for(const userId of [undefined,null,'',' whitespace ','line\nbreak','x'.repeat(2049),123])
  assert.throws(()=>validateSeller({...seller(),userId},'ebay_us',STAMP),{code:'invalid_commerce_response'});
 assert.doesNotThrow(()=>validateSeller({...seller(),userId:'x'.repeat(2048)},'ebay_us',STAMP));
});
