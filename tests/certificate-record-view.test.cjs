'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {certificateRecordView:view}=require('../src/lib/pokemon/certificateRecordView.cjs');
const {offer:sample}=require('./commerceSamples.cjs');
const clock=Date.parse('2026-10-31T02:01:00Z');
const offer=()=>({...sample(),certificate_number_claim:'12345678',certificate:{number_claim:'12345678',status:'not_checked',physical_authenticity:'not_verified'}});
const result=()=>({schema:'pokemon.psa-cert.v1',provider:'psa',status:'found',certificate_number:'12345678',checked_at:'2026-10-31T02:00:00Z',expires_at:'2026-10-31T02:05:00Z',cached:false,record_found:true,record:{certificate_number:'12345678',subject:'Pikachu',card_number:'173',year:'2023',brand:'Pokemon',variety:null,grade:'GEM MT 10',grade_description:null,item_status:null},comparison:{status:'matched',matched_fields:['grade'],mismatched_fields:[],missing_fields:[]},certificate_verified:false,authenticity_verified:false,physical_authenticity_verified:false,reason:null,message:'OFFLINE PSA record fixture; physical copy unverified'});
test('a grade-only match is never a full card identity or authenticity badge',()=>{
 const v=view(offer(),result(),clock);assert.equal(v.gradeMatched,true);assert.equal(v.identityMatched,false);assert.equal(v.matched,false);assert.equal(v.blocked,false);assert.match(v.label,/grade field matched · card identity unchecked/);
});
test('manual lookup, another certificate and another grader cannot verify this listing',()=>{
 assert.match(view(sample(),result(),clock).label,/listing link unconfirmed/);
 const o=offer();o.certificate_number_claim=o.certificate.number_claim='87654321';assert.equal(view(o,result(),clock).blocked,true);
 o.grade.company='BGS';assert.equal(view(o,result(),clock).matched,false);assert.match(view(o,result(),clock).label,/does not verify this grader/);
});
test('expired, future, undated and malformed records cannot gain a matched badge',()=>{
 for(const edit of [{expires_at:'2026-10-31T02:00:30Z'},{checked_at:'2026-10-31T03:00:00Z'},{expires_at:null},{certificate_verified:true},{record_found:false}]){
  const v=view(offer(),{...result(),...edit},clock);assert.equal(v.matched,false);assert.equal(v.gradeMatched,false);
 }
});
test('even complete record-field matching explicitly leaves the physical copy unchecked',()=>{
 const r=result();r.record.variety='Illustration Rare';r.comparison.matched_fields=['grade','subject','card_number','year','brand','variety'];
 const v=view(offer(),r,clock);assert.equal(v.matched,true);assert.match(v.label,/physical copy unchecked/);
});
test('negative record findings stay distinct from a temporary lookup failure',()=>{
 for(const status of ['invalid','not_found','unavailable']){const r={...result(),status,record:null,record_found:false,expires_at:null,comparison:{status:'not_compared',matched_fields:[],mismatched_fields:[],missing_fields:[]}};const v=view(offer(),r,clock);assert.equal(v.blocked,status!=='unavailable');assert.equal(v.matched,false);}
});
test('a certificate for another listing stays outside comparable price statistics and selection',()=>{
 const {exactListing}=require('./listingEvidenceSamples.cjs'),{canSelectForTarget,offerSection}=require('../src/lib/pokemon/offerEvidence.cjs');
 const o=exactListing({...offer(),observed_at:'2026-10-31T02:00:00Z',fresh_until:'2026-10-31T02:05:00Z'}),r=result();
 r.certificate_number=r.record.certificate_number='87654321';
 assert.equal(canSelectForTarget(o,o.card_id,clock,r),false);assert.equal(offerSection(o,clock,r,o.card_id),'review');
 assert.equal(canSelectForTarget(o,o.card_id,clock,result()),true,'a matched grade adds no new purchase authority');
});
test('a producer matched flag cannot hide a different grade or missing identity fields',()=>{
 const r=result();r.record.grade='MINT 9';assert.equal(view(offer(),r,clock).blocked,true);assert.equal(view(offer(),r,clock).matched,false);
 const partial=result();partial.comparison.matched_fields=['grade','subject','card_number','year','brand','variety'];
 assert.equal(view(offer(),partial,clock).identityMatched,false);assert.equal(view(offer(),partial,clock).matched,false);
});
