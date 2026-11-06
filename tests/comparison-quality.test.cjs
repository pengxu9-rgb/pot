"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {comparisonAssessment,comparisonQuality,qualityOffers}=require("../src/lib/pokemon/comparisonQuality.cjs");
const {groupComparableOffers,comparableAskStats}=require("../src/lib/pokemon/offerEvidence.cjs");
const {normalizeCatalog}=require("../src/lib/pokemon/shopifyCatalog.cjs");
const {product,card}=require("./shopifyCatalogSamples.cjs");
const {readiness}=require("./sourceReadinessSamples.cjs");
const {cardId,clock,listing,candidate,cases}=require("./comparisonQualitySamples.cjs");
const board=require("./helpers/comparisonBoardHarness.cjs");

test("manually labeled synthetic validity set: wrong printings, grades, lots and unsupported evidence never qualify",()=>{
  let falseAccepts=0,falseRejects=0;
  for(const c of cases){const before=JSON.stringify(c.offer),a=comparisonAssessment(c.offer,Object.hasOwn(c,"target")?c.target:cardId,clock,undefined,c.grade??"10");
    if(a.section==="available"&&c.expected!=="available")falseAccepts++;
    if(a.section!=="available"&&c.expected==="available")falseRejects++;
    assert.equal(a.section,c.expected,c.id);assert.equal(JSON.stringify(c.offer),before,"assessment must not edit evidence");
    if(c.expected!=="available")assert.ok(a.labels.length,c.id+" needs an explanation");
  }
  assert.equal(cases.length,43);assert.equal(falseAccepts,0);assert.equal(falseRejects,0);
});

test("all title matches remain discovery candidates even after exact merchant/variant normalization",()=>{
  const r=normalizeCatalog({products:[product(),product({id:"2",shop:"2"})]},card,{now:clock});
  const q=comparisonQuality(r.offers,card.card_id,clock,{},"10");assert.deepEqual(q.counts,{available:0,review:2,excluded:0,sold:0});
  assert.equal(q.gaps.printing_unverified,2);assert.equal(q.gaps.quantity_unknown,2);assert.deepEqual(qualityOffers(q,{},card.card_id,clock),[]);
  const h=board({offers:r.offers,research:r,cardId:card.card_id,clock,requestedPsaGrade:"10",onShopifyDetail(){}});
  assert.match(h.html,/No comparable prices yet/);assert.equal(h.find(n=>n.type==="article").length,2);assert.match(h.html,/Check listing/);
  h.filter("Offer status filter","available");assert.doesNotMatch(h.html,/<article|<img|Check listing/);
  h.click("Show listings that need checking");assert.equal(h.find(n=>n.type==="article").length,2);
  assert.doesNotMatch(h.html,/Pin to compare|Lowest in this sample/);assert.match(h.html,/Listings that need checking are shown without a price rank/);
  h.update({offers:[],research:undefined,shopifyReleased:{count:2,reason:"expired"}});
  assert.doesNotMatch(h.html,/Synthetic seller|cdn\.shopify|<article|<img|gid:\/\//);h.dispose();
});

test("the actual board separates returned observations while its explicit comparable filter admits only exact single cards",()=>{
  const rows=[listing("high",{price_minor:11000}),listing("low",{price_minor:10000}),candidate("unknown"),listing("three-card-lot",{listing_quantity:3,price_minor:1}),listing("psa9",{grade:{kind:"slab",company:"PSA",value:"9"}})];
  const h=board({offers:rows,cardId,clock,requestedPsaGrade:"10",onSelect(){},research:{...require("./commerceSamples.cjs").research(),source_readiness:readiness()}});
  assert.equal(h.find(n=>n.type==="article").length,5);assert.match(h.html,/2 comparable<\/strong> · 1 to check · 2 excluded/);assert.match(h.html,/Price range/);
  h.filter("Offer status filter","available");assert.equal(h.find(n=>n.type==="article").length,2);
  assert.doesNotMatch(h.html,/#three-card-lot|#unknown|#psa9/);
  h.click("Show excluded listings");assert.equal(h.find(n=>n.type==="article").length,2);assert.match(h.html,/Multi-card listing excluded/);assert.match(h.html,/differs from the requested PSA grade/);
  assert.doesNotMatch(h.html,/Lowest in this sample|Price range|Pin to compare/);assert.ok(h.find(n=>n.type==="button"&&n.props.className==="choose").every(n=>n.props.disabled));
  h.click("Show comparable listings");assert.equal(h.find(n=>n.type==="article").length,2);h.dispose();
});

test("pin comparison permits only the same qualified printing, grade, label and currency and withdraws stale pins",()=>{
  const a=listing("a"),b=listing("b"),other=listing("other",{currency:"USD"});
  const h=board({offers:[a,b,other],cardId,clock});
  let buttons=h.find(n=>n.type==="button"&&n.props.children==="Pin to compare");buttons[0].props.onClick();h.update({});
  buttons=h.find(n=>n.type==="button"&&n.props.children==="Pin to compare");assert.equal(buttons[0].props.disabled,false);assert.equal(buttons[1].props.disabled,true,"USD cannot join pinned JPY");
  buttons[1].props.onClick();h.update({});assert.match(h.html,/Compare 1\/2 offers/);
  buttons[0].props.onClick();h.update({});assert.match(h.html,/Compare 2\/2 offers/);assert.match(h.html,/Same recorded printing/);
  h.update({offers:[a,{...b,grade:{...b.grade,value:"9"}},other]});assert.match(h.html,/Compare 1\/2 offers/,"a changed grade withdraws the second pin");
  h.update({clock:clock+120000});assert.doesNotMatch(h.html,/Pinned offer comparison|Pin to compare/);h.dispose();
});

test("changed-price conflicts and certificate failures cannot enter ranking; missing certificates never mean verified",()=>{
  const a=listing("same"),changed={...a,price_minor:1},good=listing("good");
  let q=comparisonQuality([a,changed,good],cardId,clock,{},"10");assert.deepEqual(q.counts,{available:1,review:2,excluded:0,sold:0});
  assert.deepEqual(qualityOffers(q,{},cardId,clock).map(o=>o.offer_id),["good"]);
  q=comparisonQuality([good],cardId,clock,{good:{status:"not_found"}},"10");assert.equal(q.counts.excluded,1);
  const h=board({offers:[a,good],cardId,clock});assert.match(h.html,/Number not reported/);assert.doesNotMatch(h.html,/verified authentic|Certificate verified/);h.dispose();
});

test("same-platform sellers remain distinct, while grade, label, raw condition and currency never share a price group",()=>{
  const a=listing("a"),b=listing("b",{price_minor:9000});
  const variants=[listing("psa9",{grade:{...a.grade,value:"9"}}),listing("bgs",{grade:{...a.grade,company:"BGS"}}),listing("black",{grade:{...a.grade,company:"BGS",special_label:"black_label"}}),listing("usd",{currency:"USD"}),listing("rawNM",{grade:{kind:"raw"},seller_condition:"Near mint"}),listing("rawDamaged",{grade:{kind:"raw"},seller_condition:"Damaged"})];
  const q=comparisonQuality([a,b,...variants],cardId,clock),groups=groupComparableOffers(qualityOffers(q,{},cardId,clock),cardId,clock);
  assert.equal(groups.length,7);assert.equal(groups[0].offers.length,2);assert.equal(comparableAskStats(groups[0],clock).sellerCount,2);
  assert.ok(groups.slice(1).every(g=>comparableAskStats(g,clock)===null));
});

test("changing the catalog target resets view filters and pins; unknown status filters fail closed",()=>{
  const a=listing("a"),h=board({offers:[a,candidate("pending")],cardId,clock});h.filter("Offer status filter","review");assert.match(h.html,/#pending/);
  h.update({cardId:"en:SV4A:349/190:holo"});assert.equal(h.find(n=>n.type==="article").length,2);assert.doesNotMatch(h.html,/Pinned offer comparison/);assert.match(h.html,/No comparable prices yet/);assert.equal(h.find(n=>n.type==="select"&&n.props["aria-label"]==="Offer status filter")[0].props.value,"all");h.dispose();
  const q=comparisonQuality([a,candidate("pending")],cardId,clock);assert.deepEqual(qualityOffers(q,{section:"typo"},cardId,clock).map(o=>o.offer_id),["a"]);
});
