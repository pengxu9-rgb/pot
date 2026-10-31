'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {offerEvidence,groupComparableOffers} = require('../src/lib/pokemon/offerEvidence.cjs');
const now=Date.parse('2026-10-28T00:00:00Z');
// Availability-only fixtures do not claim a printing match without its evidence.
const offer=(id,fields={})=>({offer_id:id,source:'mercari',native_id:id,scope:'listing',availability:'available',listing_status:'on_sale',observed_at:'2026-10-27T23:59:00Z',fresh_until:'2026-10-28T00:01:00Z',price_minor:100,currency:'JPY',identity_status:'unverified_candidate',card_id:'ja:card',listing_quantity:1,grade:{kind:'slab',company:'PSA',value:'10'},...fields});
test('recent availability is explicitly an observation, not a reservation',()=>{let x=offerEvidence(offer('one'),now);assert.equal(x.canSelect,true);assert.match(x.availabilityLabel,/when checked.*not reserved/);assert.match(x.freshnessLabel,/can change/)});
test('sold, stale, unknown and contradictory evidence never becomes selectable',()=>{for(const x of [{availability:'sold_out',listing_status:'sold_out'},{fresh_until:'2026-10-27T23:59:59Z'},{observed_at:'bad'}, {availability:'unknown',listing_status:'unknown'},{availability:'available',listing_status:'sold_out'}, {availability:'available',listing_status:'unknown'}])assert.equal(offerEvidence(offer('one',x),now).canSelect,false,JSON.stringify(x));});
test('optional legacy source-status absence is not an invented stock conflict',()=>{for(const listing_status of [null,undefined])assert.equal(offerEvidence(offer('one',{listing_status}),now).canSelect,true);});
test('same marketplace listings remain separate and each keeps its observation',()=>{const rows=[offer('seller-a'),offer('seller-b',{observed_at:'2026-10-27T23:58:00Z'})];const g=groupComparableOffers(rows,'ja:card',now);assert.equal(g.flatMap(x=>x.offers).length,2);assert.deepEqual(g.flatMap(x=>x.offers.map(y=>y.native_id)),['seller-a','seller-b']);});
