"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {cardId, clock, listing, candidate, cases} = require("./comparisonQualitySamples.cjs");
const {shopperOfferDecision} = require("../src/lib/pokemon/shopperOfferDecision.cjs");
const decide = (offers, more = {}) => shopperOfferDecision({offers, cardId, clock, ...more});
function item(source, id, price, extra = {}) {
  const url = source === "snkrdunk" ? "https://snkrdunk.com/apparels/420/used/" + id : "https://jp.mercari.com/item/" + id;
  return listing(id, {source, url, price_minor: price, ...extra});
}
const mercari = item("mercari", "111", 10000), snkr = item("snkrdunk", "222", 7900);
test("compares one current ask per platform for the same printing and grade, before delivery", () => {
  const result = decide([item("mercari","112",18000), mercari, snkr, {...snkr}]);
  assert.equal(result.kind, "recommendation");
  assert.equal(result.recommendedOfferId, "222");
  assert.deepEqual(result.rows.map(row => [row.source,row.currency,row.offerId]), [["SNKRDUNK","JPY","222"],["Mercari","JPY","111"]]);
  assert.match(result.reason, /¥2,100 less than Mercari.*PSA 10.*before shipping/);
});
test("works in minor units for USD and handles price ties without picking a winner", () => {
  const usd = offer => ({...offer, currency: "USD"});
  assert.match(decide([usd(mercari), usd(snkr)]).reason, /\$21\.00/);
  const tie = decide([mercari, {...snkr, price_minor: 10000}]);
  assert.equal(tie.title, "Same item price");
  assert.equal(tie.recommendedOfferId, undefined);
});
test("separates currencies, raw condition, slab grade, special label and quantity", () => {
  for (const change of [{currency:"USD"}, {grade:{...snkr.grade,value:"9"}},
    {grade:{...snkr.grade,special_label:"black_label"}}, {grade:{kind:"raw"},seller_condition:"Poor"}]) {
    const result=decide([mercari,{...snkr,...change}]);
    assert.equal(result.kind,"comparison");
    assert.equal(result.recommendedOfferId,undefined);
    assert.equal(result.rows.length,2);
  }
  assert.match(decide([mercari,{...snkr,currency:"USD"}]).reason,/different currencies/);
  assert.deepEqual(decide([mercari,{...snkr,listing_quantity:3}]).rows.map(r=>r.offerId),["111"]);
});
test("single-source asks never earn a cross-market price recommendation", () => {
  const result=decide([mercari,item("mercari","112",22000),mercari]);
  assert.equal(result.kind,"single");
  assert.equal(result.rows.length,1);
  assert.doesNotMatch(result.reason,/less than|lowest|cheapest/i);
});
test("a stronger traceable match can be inspected first without ranking the other price", () => {
  const weaker={...candidate("111"),price_minor:20};
  const result=decide([weaker,snkr]);
  assert.equal(result.kind,"comparison");
  assert.equal(result.recommendedOfferId,snkr.offer_id);
  assert.match(result.title,/Inspect SNKRDUNK first/);
  assert.match(result.reason,/printing and grade/);
  assert.doesNotMatch(result.reason,/less than|cheapest|best/i);
});
test("expired, sold, foreign, ambiguous, replica and conflicting listings cannot win or appear as current asks", () => {
  for (const bad of [{...snkr,fresh_until:new Date(clock).toISOString()}, {...snkr,availability:"sold_out",listing_status:"gone"},
    {...snkr,card_id:"en:BASE1:4:holo"}, {...snkr,price_minor:0}, {...snkr,scope:"product"}, {...snkr,title:"PSA 10 proxy"},
    {...snkr,grade:{...snkr.grade,review_required:true}}, cases.find(row=>row.id==="wrong-edition").offer]) {
    assert.equal(decide([bad]),null);
  }
  assert.equal(decide([snkr,{...snkr,price_minor:1}]),null);
  assert.equal(decide([mercari],{requestedPsaGrade:"8"}),null);
  assert.equal(decide([mercari],{research:{card_id:"different"}}),null);
  assert.equal(decide([mercari],{research:{card_id:cardId,source_readiness:[]}}),null);
});
test("the independent eBay panel owns its prices and candidate labels", () => {
  assert.equal(decide([item("ebay_us","333",50)]),null);
  assert.equal(decide([snkr,item("ebay","444",25)]).rows.length,1);
});
test("including the purchase fee shows the estimate and removes the misleading item-only winner", () => {
  const result=decide([mercari,{...snkr,price_minor:9900}],{showSnkrdunkFeeEstimate:true});
  assert.equal(result.kind,"comparison");
  assert.equal(result.recommendedOfferId,undefined);
  const row=result.rows.find(r=>r.source==="SNKRDUNK");
  assert.equal(row.price,"¥10,247");
  assert.match(row.label,/¥9,900 \+ est\. ¥347 fee/);
  assert.match(result.reason,/Other sellers show item prices/);
});
test("unsupported seller grades never earn an inspection recommendation", () => {
  assert.equal(decide([cases.find(row=>row.id==="unsupported-grade-value").offer]),null);
});
test("last-seen Shopify ask stays visible next to current platforms without joining the price comparison", () => {
  const old=item("shopify","999",1,{fresh_until:new Date(clock).toISOString()});
  const result=decide([old,mercari,snkr]);
  assert.equal(result.recommendedOfferId,snkr.offer_id);
  assert.match(result.reason,/Mercari/);
  assert.match(result.rows.at(-1).label,/Last seen/);
  assert.equal(result.rows.at(-1).price,"¥1");
  assert.equal(decide([old]).recommendedOfferId,undefined);
  assert.equal(decide([old]).title,"Last seen on Shopify");
  assert.equal(decide([old],{requestedPsaGrade:"8"}),null);
});
