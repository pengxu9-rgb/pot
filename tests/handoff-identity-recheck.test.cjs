"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const history=require("../src/lib/pokemon/commerceHistory.cjs");
const {finalRecheckMatches,handoffMatches}=require("../src/lib/pokemon/bnsChatState.cjs");
const {validateOffer,validateCommerceResponse}=require("../src/lib/pokemon/commerceContract.cjs");
const {exactListing,photo}=require("./listingEvidenceSamples.cjs"),v=require("./commerceSamples.cjs");
const now=Date.parse("2026-10-22T01:00:02Z"),stamp=new Date(now).toISOString(),card=v.research().card_id;
const request=()=>({selection_id:v.selection().selection_id,forwarder:"buyship",destination:{country:"HK"}});
function original(){const o=exactListing({...v.offer(),seller:{id:"fixture-seller-one",display_name:"Fixture seller",url:"https://jp.mercari.com/user/profile/fixture_one",evidence_ref:"fixture:seller",observed_at:v.offer().observed_at,reputation:null}});o.listing_photos=[photo(o)];return o;}
function begin(doc,operation,req){return history.begin(doc,{version:doc.version,request_id:randomUUID(),operation,request:req},now);}
function finish(doc,operation,req,response){const held=begin(doc,operation,req);return history.finish(held,{event_id:held.commercePending.id,operation,request:req,response},now);}
function selected(o){let doc=finish({id:randomUUID(),version:0,title:"Offline handoff binding",updatedAt:now,messages:[]},"research",{card_id:card,query:"Pikachu",platforms:["mercari"]},{...v.research(),offers:[o]});return finish(doc,"select",{card_id:card,offer_id:o.offer_id,expected_observed_at:o.observed_at,expected_price_minor:o.price_minor,currency:o.currency},{...v.selection(),offer:structuredClone(o)});}
function handoff(o){return {...v.handoff(),product_url:o.url,offer:structuredClone(o)};}
function preview(o){const r=v.preview();r.product_url=o.url;r.offer=structuredClone(o);r.quote.buyship.canonical_url=o.url;r.quote.buyship.merchant_domain=new URL(o.url).hostname;r.quote.listing.grade=structuredClone(o.grade);for(const field of ["source","native_id","url","title","seller_condition","source_status_text","listing_status","evidence_ref","certificate_number_claim","certificate","listing_quantity","lot_quantity"])if(Object.hasOwn(o,field))r.quote.listing[field]=structuredClone(o[field]);return r;}
function reviewed(o){return finish(selected(o),"handoff",request(),preview(o));}
function recheck(o){return {...v.handoff(),product_url:o.url,mode:"synthetic_fixture",status:"handoff_rechecked",checked_at:stamp,offer:{...structuredClone(o),observed_at:stamp}};}
const changes=[
  ["seller id",o=>{o.seller.id="fixture-seller-two";}],
  ["seller profile",o=>{o.seller.url="https://jp.mercari.com/user/profile/fixture_two";}],
  ["seller display name",o=>{o.seller.display_name="Different seller";}],
  ["lost seller identity",o=>{delete o.seller;}],
  ["different catalog printing",o=>Object.assign(o,exactListing(o,"ja:SV2A:172/165:holo"))],
  ["lost exact printing proof",o=>{delete o.card_id;delete o.identity_evidence;o.identity_status="unverified_candidate";}],
  ["different attached photo",o=>{o.listing_photos=[photo(o,{url:"https://static.mercdn.net/item/detail/orig/photos/m1_2.jpg"})];}],
  ["lost attached photo",o=>{o.listing_photos=[];}],
];

test("history handoff rejects seller, printing and photo changes even when the URL, price and grade match",()=>{
  const o=original();for(const [label,mutate] of changes){const changed=structuredClone(o);mutate(changed);validateOffer(changed);validateCommerceResponse("handoff",handoff(changed));assert.throws(()=>finish(selected(o),"handoff",request(),handoff(changed)),/invalid_commerce_response/,label);}
});

test("the final synthetic recheck applies the same seller and physical-copy bindings on client and server",()=>{
  const o=original();for(const [label,mutate] of changes){const changed=structuredClone(o);mutate(changed);const response=recheck(changed);validateCommerceResponse("recheck-handoff",response);assert.equal(finalRecheckMatches(response,o,v.selection().expires_at,now),false,label);assert.throws(()=>finish(reviewed(o),"recheck-handoff",{...request(),review_id:v.preview().review_id},response),/invalid_commerce_response/,label);}
});

test("fresh capture metadata does not replace unchanged semantic identity or expand the frozen quote DTO",()=>{
  const o=original(),fresh=structuredClone(o);fresh.observed_at=stamp;fresh.evidence_ref="fixture:new-capture";fresh.seller.observed_at=stamp;fresh.seller.evidence_ref="fixture:new-seller-capture";fresh.identity_evidence.observed_at=stamp;fresh.identity_evidence.evidence_ref="fixture:new-identity-capture";fresh.listing_photos[0].observed_at=stamp;fresh.listing_photos[0].evidence_ref="fixture:new-photo-capture";
  const response=preview(fresh);response.quote.listing.observed_at=stamp;response.quote.buyship.quoted_at=stamp;
  validateCommerceResponse("handoff",response);assert.equal(Object.hasOwn(response.quote.listing,"seller"),false);
  assert.equal(finish(selected(o),"handoff",request(),response).messages.at(-1).status,"accepted");
  const check=recheck(fresh);assert.equal(finalRecheckMatches(check,o,v.selection().expires_at,now),true);assert.equal(finish(reviewed(o),"recheck-handoff",{...request(),review_id:v.preview().review_id},check).messages.at(-1).status,"accepted");
});

test("unknown sellers stay compatible, but a newly reported seller requires a fresh explicit selection",()=>{
  const o=v.offer();assert.equal(finish(selected(o),"handoff",request(),preview(o)).messages.at(-1).status,"accepted");
  assert.equal(finalRecheckMatches(recheck(o),o,v.selection().expires_at,now),true);
  const discovered={...o,seller:original().seller};validateOffer(discovered);assert.throws(()=>finish(selected(o),"handoff",request(),handoff(discovered)),/invalid_commerce_response/);assert.equal(finalRecheckMatches(recheck(discovered),o,v.selection().expires_at,now),false);
});

test("legacy stored anchors cannot start a handoff or final recheck without the stronger binding",()=>{
  const o=original();for(const operation of ["handoff","recheck-handoff"]){const doc=operation==="handoff"?selected(o):reviewed(o);delete doc.commerceAnchor.selection_binding_hash;const req=operation==="handoff"?request():{...request(),review_id:v.preview().review_id};assert.throws(()=>begin(doc,operation,req),/commerce_reselection_required/);}
});

test("the additional persisted binding contains hashes only, with no seller or photo payload",()=>{
  const o=original(),doc=selected(o),anchor=JSON.stringify(doc.commerceAnchor);assert.match(doc.commerceAnchor.selection_binding_hash,/^[a-f0-9]{64}$/);for(const privateValue of [o.seller.id,o.seller.display_name,o.seller.url,o.listing_photos[0].url,o.identity_evidence.evidence_ref])assert.equal(anchor.includes(privateValue),false);
});

test("handoff validates the complete refreshed offer before its semantic fields are compared",()=>{
  const o=original();for(const mutate of [x=>{x.seller.role="trusted";},x=>{x.grade.certificate_verified=true;},x=>{x.identity_evidence.authenticity_verified=true;},x=>{x.synthetic=true;}]){
    const response=handoff(o);mutate(response.offer);assert.throws(()=>validateCommerceResponse("handoff",response),/invalid_commerce_response/);assert.throws(()=>finish(selected(o),"handoff",request(),response),/invalid_commerce_response/);assert.equal(handoffMatches(response,o,card,"buyship",{country:"HK"},undefined,v.selection().expires_at,now),false);
  }
  for(const mutate of [r=>{r.offer=null;},r=>{r.checked_at="invalid";},r=>{r.product_url="https://jp.mercari.com/item/m99999999999";}]){const response=handoff(o);mutate(response);assert.throws(()=>validateCommerceResponse("handoff",response),/invalid_commerce_response/);}
});

test("platform product coordinates remain discovery evidence but cannot change during a bound handoff",()=>{
  // Synthetic payloads for the public SNKR DTO shape, not new source claims.
  const url="https://snkrdunk.com/apparels/162095/used/51736994",o={...v.offer(),source:"snkrdunk",native_id:"51736994",url,
    platform_product_reference:{schema:"pokemon.platform-product-reference.v1",source:"snkrdunk",source_product_id:"162095",listing_url:url,observed_at:v.offer().observed_at,evidence_ref:"fixture:platform-product",basis:"path_bound_product_fields",status:"reported",set_code:"SV4A",collector_number:"349/190",catalog_match_verified:false,physical_copy_verified:false}};
  validateOffer(o);const fresh=structuredClone(o);fresh.platform_product_reference.observed_at=stamp;fresh.platform_product_reference.evidence_ref="fixture:fresh-platform-capture";fresh.observed_at=stamp;
  const positive=handoff(fresh);positive.checked_at=stamp;
  assert.equal(finish(selected(o),"handoff",request(),positive).messages.at(-1).status,"accepted");
  assert.equal(handoffMatches(positive,o,card,"buyship",{country:"HK"},undefined,v.selection().expires_at,now),true);
  assert.equal(finalRecheckMatches(recheck(fresh),o,v.selection().expires_at,now),true);
  for(const mutate of [x=>{x.platform_product_reference.set_code="SV2A";x.platform_product_reference.collector_number="173/165";},x=>{delete x.platform_product_reference;},x=>{Object.assign(x.platform_product_reference,{status:"unavailable",set_code:null,collector_number:null});}]){
    const changed=structuredClone(o);mutate(changed);validateOffer(changed);
    assert.throws(()=>finish(selected(o),"handoff",request(),handoff(changed)),/invalid_commerce_response/);
    assert.equal(handoffMatches(handoff(changed),o,card,"buyship",{country:"HK"},undefined,v.selection().expires_at,now),false);
    assert.equal(finalRecheckMatches(recheck(changed),o,v.selection().expires_at,now),false);
    assert.throws(()=>finish(reviewed(o),"recheck-handoff",{...request(),review_id:v.preview().review_id},recheck(changed)),/invalid_commerce_response/);
  }
});
