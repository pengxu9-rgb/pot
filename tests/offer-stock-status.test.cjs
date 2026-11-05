"use strict";
// Explicit offline source observations, never current marketplace inventory.
const test=require("node:test"),assert=require("node:assert/strict");
const {offerEvidence,canSelectForTarget,groupComparableOffers}=require("../src/lib/pokemon/offerEvidence.cjs");
const sample=require("./commerceSamples.cjs"),{exactListing}=require("./listingEvidenceSamples.cjs");
const now=Date.parse("2026-10-22T01:05:00Z"),card="ja:SV2A:173/165:holo";
const offer=changes=>exactListing({...sample.offer(),listing_status:"on_sale",listing_quantity:1,...changes},card);

test("a current available listing remains an observation, never a stock reservation",()=>{
  const value=offerEvidence(offer(),now);
  assert.equal(value.canSelect,true);assert.equal(value.priceComparable,true);
  assert.match(value.availabilityLabel,/when checked.*not reserved/);
  assert.match(value.freshnessLabel,/stock can change/);
});

test("explicit sold, gone and trading statuses defeat a contradictory available flag",()=>{
  for(const listing_status of ["sold_out","gone","trading"]){
    const row=offer({listing_status}),value=offerEvidence(row,now);
    assert.equal(value.canSelect,false,listing_status);assert.equal(value.priceComparable,false,listing_status);
    assert.equal(value.availability,"sold_out");assert.match(value.availabilityLabel,/Sold out/);
    assert.equal(canSelectForTarget(row,card,now),false);
    assert.ok(value.reviewReasons.includes("Source stock observations disagree"));
  }
});

test("explicit unknown or malformed status never authorizes a positive stock claim",()=>{
  for(const listing_status of ["unknown","",false,1,{},[],"not_a_source_status"," on_sale ","ｏｎ＿ｓａｌｅ"]){
    const row=offer({listing_status}),value=offerEvidence(row,now);
    assert.equal(value.availability,"unknown",JSON.stringify(listing_status));
    assert.equal(value.canSelect,false);assert.equal(value.priceComparable,false);assert.equal(value.reviewRequired,true);
  }
});

test("on-sale status cannot upgrade a negative or unknown availability observation",()=>{
  for(const availability of ["sold_out","withdrawn","unavailable","unknown"]){
    const value=offerEvidence(offer({availability}),now);
    assert.equal(value.canSelect,false);assert.equal(value.priceComparable,false);assert.equal(value.availability,availability);
  }
});

test("absent and null optional legacy status do not invent a stock conflict",()=>{
  const absent=offer();delete absent.listing_status;
  for(const row of [absent,offer({listing_status:null}),offer({listing_status:undefined})]){
    const value=offerEvidence(row,now);assert.equal(value.canSelect,true);assert.equal(value.reviewRequired,false);
  }
});

test("a contradictory sold observation cannot enter a comparable-price group",()=>{
  const rows=[offer({offer_id:"available-a",native_id:"m11111111111",url:"https://jp.mercari.com/item/m11111111111",price_minor:2500}),
    offer({offer_id:"sold-cheapest",native_id:"m22222222222",url:"https://jp.mercari.com/item/m22222222222",price_minor:1,listing_status:"sold_out"})];
  const groups=groupComparableOffers(rows,card,now);
  for(const group of groups.filter(group=>group.priceComparable))assert.ok(group.offers.every(row=>row.offer_id!=="sold-cheapest"));
  assert.equal(groups.flatMap(group=>group.offers).length,2,"Retain the sold evidence for inspection");
});

test("actual comparison rows retain the shared non-reservation availability label",()=>{
  const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),ts=require("typescript"),React=require("react"),{renderToStaticMarkup}=require("react-dom/server");
  const filename=path.resolve(__dirname,"../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx"),mod={exports:{}};
  const code=ts.transpileModule(fs.readFileSync(filename,"utf8"),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(code,{module:mod,exports:mod.exports,Date,Intl,Set,Map,require(id){
    if(id.endsWith(".module.css"))return {__esModule:true,default:new Proxy({},{get:(_,key)=>String(key)})};
    if(id.startsWith("@/lib/"))return require(path.resolve(__dirname,"../src/lib",id.slice(6)));
    return require(id);
  }});
  const rows=[offer()],research={...sample.research(),offers:rows};
  const html=renderToStaticMarkup(React.createElement(mod.exports.default,{research,offers:rows,cardId:card,clock:now}));
  assert.match(html,/In stock when checked/);assert.match(html,/Available when checked · not reserved/);assert.match(html,/Checked /);
  assert.doesNotMatch(html,/Seller reports available/);
});
