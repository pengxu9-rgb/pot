"use strict";
// Manually authored, labeled synthetic acceptance cases. These are NOT observed
// merchant listings and their pass rate is not a live-market accuracy estimate.
const {exactListing} = require("./listingEvidenceSamples.cjs");
const cardId = "ja:SV4A:349/190:holo", clock = Date.parse("2026-11-03T00:00:00Z");
function listing(id, changes = {}) {
  return exactListing({offer_id:id, source:"mercari", native_id:id, url:"https://jp.mercari.com/item/"+id,
    title:"SYNTHETIC Japanese Charizard ex SV4a 349/190 PSA 10", scope:"listing", price_minor:10000, currency:"JPY",
    availability:"available", listing_status:"on_sale", observed_at:"2026-11-02T23:59:55Z", fresh_until:"2026-11-03T00:01:00Z",
    grade:{kind:"slab", company:"PSA", value:"10", certificate_verified:false}, listing_quantity:1,
    certificate:{number_claim:null, status:"number_missing", physical_authenticity:"not_verified"},
    seller:{id:"seller-"+id, display_name:"Synthetic "+id, url:null, evidence_ref:"synthetic:seller", observed_at:"2026-11-02T23:59:55Z", reputation:null},
    ...changes}, cardId);
}
function conflicting(field, value) {
  const o = listing("conflict-"+field), e = o.identity_evidence;
  o.identity_status="identity_conflict";e.status="conflict";e.claims[field]=value;
  e.matched_fields=e.matched_fields.filter(f=>f!==field);e.conflicting_fields=[field];
  return o;
}
const candidate = id => {const o=listing(id);delete o.identity_evidence;o.identity_status="unverified_candidate";return o;};
function vintage(id, suffix, edition) {
  const o=listing(id), key="en:BASE1:4/102:holo"+suffix;
  o.card_id=key;o.identity_evidence.target_card_id=key;
  for(const record of [o.identity_evidence.target,o.identity_evidence.claims])Object.assign(record,{language:"en",set_code:"BASE1",collector_number:"4/102",finish:"holo",edition});
  return o;
}
const cases = [
  {id:"matching-single", expected:"available", offer:listing("matching-single")},
  {id:"another-seller-same-platform", expected:"available", offer:listing("another-seller", {price_minor:9500})},
  {id:"missing-cert-is-still-a-claim", expected:"available", offer:listing("missing-cert")},
  {id:"no-photos-does-not-invent-copy-proof", expected:"available", offer:listing("no-photos")},
  {id:"seller-identity-not-reported", expected:"available", offer:listing("anonymous", {seller:null})},
  {id:"wrong-language", expected:"excluded", offer:conflicting("language","en")},
  {id:"wrong-set", expected:"excluded", offer:conflicting("set_code","SV2A")},
  {id:"wrong-card-number", expected:"excluded", offer:conflicting("collector_number","348/190")},
  {id:"wrong-finish", expected:"excluded", offer:conflicting("finish","reverse")},
  {id:"wrong-edition", expected:"excluded", offer:conflicting("edition","first_edition")},
  {id:"foreign-catalog-id", expected:"excluded", offer:exactListing(listing("foreign"),"en:SV4A:349/190:holo")},
  {id:"reused-id-wrong-printing-proof", expected:"excluded", offer:(()=>{const o=listing("reused-id");o.identity_evidence.target.collector_number="348/190";o.identity_evidence.claims.collector_number="348/190";return o;})()},
  {id:"PSA9-not-10", expected:"excluded", offer:listing("psa9", {grade:{kind:"slab",company:"PSA",value:"9"}})},
  {id:"BGS10-not-PSA10", expected:"excluded", offer:listing("bgs10", {grade:{kind:"slab",company:"BGS",value:"10"}})},
  {id:"raw-not-PSA10", expected:"excluded", offer:listing("raw", {grade:{kind:"raw",company:null,value:null},seller_condition:"Near mint"})},
  {id:"three-card-lot", expected:"excluded", offer:listing("lot3", {listing_quantity:3,price_minor:1200000})},
  {id:"mixed-card-lot", expected:"excluded", offer:listing("mixed-lot", {listing_quantity:2,title:"SYNTHETIC Charizard and Pikachu pair"})},
  {id:"query-and-card-id-not-proof", expected:"review", offer:candidate("query-hit")},
  {id:"forged-exact-flag", expected:"excluded", offer:{...candidate("forged"),identity_status:"exact_match"}},
  {id:"unknown-quantity", expected:"review", offer:{...listing("quantity"),listing_quantity:null}},
  {id:"contradictory-quantity", expected:"review", offer:{...listing("quantity-conflict"),lot_quantity:3}},
  {id:"unknown-grade", expected:"review", offer:listing("grade",{grade:{kind:"unknown",company:null,value:null}})},
  {id:"ambiguous-grade-title", expected:"review", offer:listing("grade-ambiguous",{grade:{kind:"slab",company:"PSA",value:"10",review_required:true,review_reasons:["ambiguous_grade_claim"]}})},
  {id:"unsupported-grade-value", expected:"review", grade:"", offer:listing("grade11",{grade:{kind:"slab",company:"PSA",value:"11"}})},
  {id:"unsupported-grader", expected:"review", grade:"", offer:listing("grader",{grade:{kind:"slab",company:"UNKNOWN",value:"10"}})},
  {id:"price-unavailable", expected:"review", offer:listing("price",{price_minor:null})},
  {id:"currency-unavailable", expected:"review", offer:listing("currency",{currency:null})},
  {id:"stock-unknown", expected:"review", offer:listing("stock",{availability:"unknown",listing_status:"unknown"})},
  {id:"sold-cheapest", expected:"sold", offer:listing("sold",{availability:"sold_out",listing_status:"sold_out",price_minor:1})},
  {id:"withdrawn", expected:"sold", offer:listing("withdrawn",{availability:"withdrawn",listing_status:undefined})},
  {id:"stale-availability", expected:"review", offer:listing("stale",{fresh_until:"2026-11-02T23:59:59Z"})},
  {id:"future-observation", expected:"review", offer:listing("future",{observed_at:"2026-11-03T00:00:01Z"})},
  {id:"raw-with-condition", expected:"available", grade:"", offer:listing("raw-NM",{grade:{kind:"raw",company:null,value:null},seller_condition:"Near mint"})},
  {id:"raw-missing-condition", expected:"review", grade:"", offer:listing("raw-unknown",{grade:{kind:"raw",company:null,value:null}})},
  {id:"no-bound-target", expected:"review", target:null, offer:listing("no-target")},
  {id:"first-edition-positive", expected:"available", target:"en:BASE1:4/102:holo_1st_edition", offer:vintage("first", "_1st_edition", "first_edition")},
  {id:"unlimited-positive", expected:"available", target:"en:BASE1:4/102:holo_unlimited", offer:vintage("unlimited", "_unlimited", "unlimited")},
  {id:"shadowless-positive", expected:"available", target:"en:BASE1:4/102:holo_shadowless", offer:vintage("shadowless", "_shadowless", "shadowless")},
  {id:"first-edition-anchor-unlimited-proof", expected:"excluded", target:"en:BASE1:4/102:holo_1st_edition", offer:vintage("bad-first", "_1st_edition", "unlimited")},
  {id:"unlimited-anchor-first-edition-proof", expected:"excluded", target:"en:BASE1:4/102:holo_unlimited", offer:vintage("bad-unlimited", "_unlimited", "first_edition")},
  {id:"shadowless-anchor-unlimited-proof", expected:"excluded", target:"en:BASE1:4/102:holo_shadowless", offer:vintage("bad-shadowless", "_shadowless", "unlimited")},
  {id:"undecodable-catalog-variant", expected:"review", target:"en:BASE1:4/102:holo_mystery", offer:vintage("mystery", "_mystery", "unlimited")},
  {id:"invalid-grade-filter", expected:"review", grade:"PSA ten", offer:listing("bad-filter")},
];
module.exports={cardId,clock,listing,candidate,cases};
