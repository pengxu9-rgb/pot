"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const f=require("../src/lib/pokemon/shopperOfferFilters.cjs");

test("seller-grade filters preserve half grades, special labels and ambiguous evidence",()=>{
  const grade=(company,value,special_label,additional={})=>f.gradeForOffer({grade:{company,value,special_label,...additional}});
  assert.equal(grade("psa","10.0"),"PSA:10");
  assert.equal(grade("PSA","8.5"),"PSA:8.5");
  assert.equal(grade("BGS","9.5"),"BGS:9.5");
  assert.equal(grade("CGC","9.5"),"CGC:9.5");
  assert.equal(grade("BGS","10","Black Label",{kind:"slab",review_required:true,review_reasons:["special_grade_label_requires_review"]}),"BGS:black_label");
  assert.equal(grade("BGS","10","Pristine"),"BGS:10");
  assert.equal(grade("BGS","9.5","Black Label"),"unknown");
  assert.equal(grade("CGC","10"),"CGC:10");
  assert.equal(grade("CGC","10","Pristine"),"CGC:pristine");
  assert.equal(grade("CGC","10","Black Label"),"unknown");
  assert.equal(grade("CGC","10","Perfect"),"CGC:perfect");
  assert.equal(grade("ARS","10"),"other");
  assert.equal(grade("PSA","9","",{review_reasons:["conflicting_grade_claims"]}),"unknown");
  assert.equal(grade("BGS","10","Black Label",{review_required:true,review_reasons:["ambiguous_grade_claim","special_grade_label_requires_review"]}),"unknown");
  assert.equal(grade(null,null,null,{kind:"raw"}),"raw");
  assert.equal(grade("PSA","8",null,{kind:"raw"}),"unknown");
  assert.equal(grade("PSA","10",null,{kind:"unknown"}),"unknown");
  assert.equal(grade(null,null),"unknown");
  assert.equal(f.gradeForOffer({title:"PSA 10 Black Label"}),"unknown");
});

test("requested sellers and grades intersect independently with actual marketplace capabilities",()=>{
  const sources=["snkrdunk","ebay","fanatics_collect","alt"],all=f.defaultOfferFilters();
  const offer={source:"snkrdunk",grade:{kind:"slab",company:"BGS",value:"9.5"}};
  assert.deepEqual(f.availableMarketIds(sources),["ebay_us","snkrdunk"]);
  assert.equal(f.matchesOfferFilters(offer,all,sources),true);
  assert.equal(f.matchesOfferFilters(offer,{...all,markets:[]},sources),false);
  assert.equal(f.matchesOfferFilters(offer,{...all,grades:[]},sources),false);
  assert.equal(f.matchesOfferFilters(offer,{...all,markets:["snkrdunk"],grades:["BGS:9"]},sources),false);
  assert.equal(f.matchesOfferFilters(offer,{...all,markets:["snkrdunk"],grades:["PSA:10","BGS:9.5"]},sources),true);
  assert.equal(f.matchesOfferFilters({...offer,source:"mercari"},{...all,markets:["mercari"]},sources),false);
  assert.equal(f.matchesOfferFilters({...offer,source:"fanatics_collect"},all,sources),false);
  assert.equal(f.matchesOfferFilters({...offer,source:"unverified-market"},all,sources),false);
  assert.deepEqual(f.toggleSelection(null,"snkrdunk",["ebay_us","snkrdunk"]),["ebay_us"]);
  assert.equal(f.toggleSelection(["ebay_us"],"snkrdunk",["ebay_us","snkrdunk"]),null);
});

test("the optional SNKRDUNK comparison estimate uses precise native minor units and preserves the item price",()=>{
  for (const [currency,originalMinor,feeMinor] of [["JPY",19900,697],["USD",1999,70],["HKD",100,4],["KWD",999,35],["JPY",0,0]]){
    const offer=Object.freeze({source:"snkrdunk",currency,price_minor:originalMinor});
    assert.deepEqual(f.snkrdunkReferenceEstimate(offer,true),{currency,originalMinor,feeMinor,estimatedMinor:originalMinor+feeMinor});
    assert.equal(f.snkrdunkReferenceEstimate(offer,false),null);
    assert.equal(f.snkrdunkReferenceEstimate({...offer,source:"mercari"},true),null);
  }
  for(const price_minor of [null,undefined,-1,Infinity,0.5,Number.MAX_SAFE_INTEGER]){
    assert.equal(f.snkrdunkReferenceEstimate({source:"snkrdunk",price_minor,currency:"JPY"},true),null);
  }
});

test("8 or less selects only that grader's scores up to and including 8",()=>{
  const low=f.lowerGradeIds(f.groups.find(g=>g.name==="BGS"));
  assert.ok(low.includes("BGS:8")&&low.includes("BGS:7.5"));
  assert.ok(!low.includes("BGS:8.5")&&!low.includes("PSA:8")&&!low.includes("BGS:black_label"));
  const added=f.toggleGradeGroup(["BGS:8.5"],low);
  assert.equal(added.length,low.length+1);
  assert.deepEqual(f.toggleGradeGroup(added,low),["BGS:8.5"]);
});
