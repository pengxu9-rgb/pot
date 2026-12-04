'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {score} = require('../scripts/marketplace-card-identity.cjs');
const cohort = require('../docs/review/marketplace-card-identity/cohort.json');
const evidence = require('../docs/review/marketplace-card-identity/observations.json');

test('the 100-target benchmark reports dated observations and never fills gaps with synthetic listings', () => {
  const result = score(cohort,evidence);
  assert.equal(result.cohort_size,100);
  assert.equal(result.catalog_status.absent,5);
  assert.equal(result.observed_searches.ebay_us.retrieved,2);
  assert.equal(result.observed_searches.ebay_us.identity_assessment.coordinates_only,12);
  assert.equal(result.observed_searches.mercari.not_retrievable,3);
  assert.equal(result.observed_searches.mercari.retrieved,1);
  assert.equal(result.buyship_test_quotes.same_selected_listing,4);
  assert.deepEqual(result.equivalent_offers.available_equivalent_offers,[]);
});

test('paired search, single-card grade tier and exact quote identity are separate requirements', () => {
  const card_id=cohort.cards[0].card_id;
  const source=['ebay_us','snkrdunk'];
  const base={card_id,date:'2026-12-04T01:31:00Z',batch:'paired-control',kind:'observed',stage:'search',
    result:'retrieved',returned:1,ref:'test fixture',detail:'Deterministic scorer control'};
  const listing={id:'test-listing',scope:'single',identity:'exact',grade_kind:'slab',availability:'available',grader:'PSA',grade:'10'};
  const attempts=source.map(source=>({...base,source,listings:[{...listing}]}));
  const quote={card_id,date:base.date,source:source[1],provider:'buyship_uat',ref:base.ref,detail:base.detail,
    listing_id:listing.id,returned_listing_id:listing.id,quantity:1,returned_quantity:1,destination:'HK',total_minor:1377,currency:'USD'};
  const run=(quotes=[quote])=>score(cohort,{...evidence,attempts,quotes});
  assert.deepEqual(run().equivalent_offers.available_equivalent_offers,[{card_id,cohorts:['slab:PSA:10:']}]);
  assert.equal(run().buyship_test_quotes.same_selected_listing,1);
  assert.equal(run([{...quote,returned_quantity:2}]).buyship_test_quotes.mismatch,1);
  assert.equal(run([{...quote,returned_listing_id:'different'}]).buyship_test_quotes.mismatch,1);
  attempts[1].listings[0].grade='9';
  assert.deepEqual(run().equivalent_offers.available_equivalent_offers,[]);
  attempts[1].listings[0]={...listing,scope:'bundle'};
  assert.deepEqual(run().equivalent_offers.available_equivalent_offers,[]);
  attempts[1].listings=[listing];
  attempts[1].batch='different window';
  assert.deepEqual(run().equivalent_offers.paired_same_window_searches,[]);
  attempts[1]={...attempts[1],kind:'control'};
  assert.equal(run().recorded_controls,1);
  assert.equal(run().observed_searches.snkrdunk.unmeasured,100);
});

test('historical pairing admits Mercari and survives a later out-of-window failed read', () => {
  const card_id=cohort.cards[0].card_id;
  const base={card_id,date:'2026-12-04T01:31:00Z',batch:'old',kind:'observed',stage:'search',
    result:'retrieved',returned:1,ref:'test fixture',detail:'Deterministic scorer control'};
  const listing={id:'test-listing',scope:'single',identity:'exact',grade_kind:'raw',availability:'available',condition:'Near Mint'};
  const attempts=[
    {...base,source:'ebay_us',listings:[listing]},
    {...base,source:'mercari',listings:[listing]},
    {...base,source:'mercari',date:'2026-12-04T01:35:00Z',batch:'later',result:'not_retrievable',returned:0},
  ];
  const result=score(cohort,{...evidence,attempts,quotes:[]});
  assert.equal(result.observed_searches.mercari.not_retrievable,1);
  assert.deepEqual(result.equivalent_offers.paired_windows,[{card_id,batch:'old',sources:['ebay_us','mercari'],cohorts:['raw:near mint']}]);
  assert.deepEqual(result.equivalent_offers.available_equivalent_offers,[{card_id,cohorts:['raw:near mint']}]);
});
