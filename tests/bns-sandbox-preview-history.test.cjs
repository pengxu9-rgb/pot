"use strict";
// Server-side chat history for the private-beta Buy&Ship sandbox preview (product owner, 2026-11-21). Each test file runs in its
// own process, so this file sets the beta environment that commerceHistory's betaScope() reads.
const scope=require("../src/lib/pokemon/betaScope.cjs");
Object.assign(process.env,{K_SERVICE:scope.SERVICE,GOOGLE_CLOUD_PROJECT:scope.PROJECT,POKEMON_CREATOR_BETA_MODE:"true",POKEMON_CREATOR_GOOGLE_ONLY:"true",
  POKEMON_CREATOR_STATE_DRIVER:"gcs",POKEMON_CREATOR_STATE_BUCKET:scope.STATE_BUCKET,POKEMON_CREATOR_STATE_NAMESPACE:"beta-v1",POKEMON_CREATOR_IMAGE_DRIVER:"gcs",
  POKEMON_CREATOR_IMAGE_BUCKET:scope.IMAGE_BUCKET,POKEMON_CREATOR_IMAGE_NAMESPACE:"ui-20261013-full-ea57651c",POKEMON_CREATOR_CATALOG_URL:scope.CATALOG_URL,
  POKEMON_CREATOR_CATALOG_AUDIENCE:scope.CATALOG_AUDIENCE,POKEMON_COMMERCE_MANAGED_SIDECAR:"true",POKEMON_COMMERCE_CRAWL_ENABLED:"true",
  POKEMON_COMMERCE_BETA_CRAWL:"bns_sandbox_preview_v1"});
for(const k of ["POKEMON_CREATOR_TEST_MODE","POKEMON_CREATOR_SYNTHETIC_DEMO","POKEMON_CREATOR_MANUAL_RESEARCH","POKEMON_PHYSICAL_FIXTURE_ENABLED",
  "POKEMON_COMMERCE_FIXTURE","POKEMON_COMMERCE_BNS_ENABLED","POKEMON_COMMERCE_PSA_ENABLED","POKEMON_COMMERCE_BNS_URL_PREVIEW"])process.env[k]="false";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const history=require("../src/lib/pokemon/commerceHistory.cjs"),v=require("./commerceSamples.cjs");
const now=Date.parse("2026-10-22T01:00:02Z"),card=v.research().card_id;
const req=(destination={country:"HK"})=>({selection_id:v.selection().selection_id,forwarder:"buyship",destination});
function begin(doc,operation,request){return history.begin(doc,{version:doc.version,request_id:randomUUID(),operation,request},now);}
function finish(doc,operation,request,response){const held=begin(doc,operation,request);return history.finish(held,{event_id:held.commercePending.id,operation,request,response},now);}
function researched(o,forwarders){return finish({id:randomUUID(),version:0,title:"Offline sandbox",updatedAt:now,messages:[]},"research",
  {card_id:card,query:"Pikachu",platforms:["mercari"]},{...v.research(),offers:[o],...(forwarders?{forwarders}:{})});}
function selected(o,forwarders){return finish(researched(o,forwarders),"select",{card_id:card,offer_id:o.offer_id,expected_observed_at:o.observed_at,
  expected_price_minor:o.price_minor,currency:o.currency},{...v.selection(),offer:structuredClone(o)});}
function preview(o,destination={country:"HK"}){const r=v.preview();r.product_url=o.url;r.offer=structuredClone(o);r.selection_id=v.selection().selection_id;
  r.destination=destination;r.quote.buyship.canonical_url=o.url;r.quote.buyship.merchant_domain=new URL(o.url).hostname;r.quote.buyship.destination=destination;
  r.quote.listing.grade=structuredClone(o.grade);return r;}
function manual(o,extra={}){return {...v.handoff(),status:"manual_handoff_required",provider_result:undefined,product_url:o.url,offer:structuredClone(o),
  selection_id:v.selection().selection_id,destination:{country:"HK"},quote:null,...extra};}
function slabClaim(){return {...v.offer(),grade:{company:"PSA",value:"10",certificate_verified:false,kind:"slab",evidence:"seller_title_claim",
  review_required:true,review_reasons:["source_review_required"],special_label:null}};}
const last=doc=>doc.messages.at(-1).status;

test("the scope under test is the sandbox mode",()=>{assert.equal(scope.betaScope().bnsSandboxPreview,true);});

test("a Buy&Ship sandbox quote to Hong Kong or a US state is recorded",()=>{
  const o=v.offer();
  assert.equal(last(finish(selected(o),"handoff",req(),preview(o))),"accepted");
  const us={country:"US",state:"CA"};
  assert.equal(last(finish(selected(o),"handoff",req(us),preview(o,us))),"accepted");
});

test("other destinations, forwarders and capabilities are refused before anything is sent",()=>{
  const o=v.offer(),doc=selected(o);
  for(const destination of [{country:"JP"},{country:"US"},{country:"US",state:"ca"},{country:"US",state:"CAL"},{country:"HK",state:"KL"}])
    assert.throws(()=>begin(doc,"handoff",req(destination)),/read_only_scope|commerce_reselection_required|invalid_commerce_request/,JSON.stringify(destination));
  // The manual Mercari capability (quote unavailable) is not the sandbox capability: even the selection is refused.
  assert.throws(()=>selected(o,[{id:"buyship",label:"Buy & Ship",quote_available:false,manual_handoff_available:true}]),/invalid_commerce_response/);
});

test("a recorded answer must name the same selection and an allowed destination",()=>{
  const o=v.offer();
  assert.throws(()=>finish(selected(o),"handoff",req(),{...preview(o),selection_id:"another-selection"}),/invalid_commerce_response/);
  assert.throws(()=>finish(selected(o),"handoff",req(),{...preview(o),destination:{country:"JP"}}),/invalid_commerce_response/);
});

test("an unverified Mercari slab claim can be selected and recorded with the manual Buy&Ship URL only",()=>{
  const o=slabClaim();
  const doc=selected(o);assert.equal(last(doc),"accepted");
  assert.equal(last(finish(doc,"handoff",req(),manual(o,{quote_status:"grade_review_required"}))),"accepted");
  // Without the grade-review marker, the same unverified listing cannot be recorded as handed off.
  assert.throws(()=>finish(selected(o),"handoff",req(),manual(o)),/invalid_commerce_response/);
  // And it can never come back with a quote.
  assert.throws(()=>finish(selected(o),"handoff",req(),preview(o)),/invalid_commerce_response/);
});

test("a Mercari listing with unknown stock, as the backend quotes it, is recorded",()=>{
  // commerce-backend/tests/test_bns_url_preview.py quotes a Mercari listing whose availability is "unknown".
  const o={...v.offer(),availability:"unknown"};
  assert.equal(last(finish(selected(o),"handoff",req(),preview(o))),"accepted");
});

test("listings from other sources are not recorded in the sandbox mode",()=>{
  const o={...v.offer(),source:"ebay_us",native_id:"123456789012",url:"https://www.ebay.com/itm/123456789012",currency:"USD"};
  assert.throws(()=>selected(o));
});

test("the signed quote binds to the accepted private handoff and remains readable only under that chat's current budget",async()=>{
  const {createConversationService}=require("../src/lib/pokemon/conversations.cjs");
  const {reviewBinding}=require("../src/lib/pokemon/shopperOrderBudget.cjs");
  const review="review."+"r".repeat(43), offer=v.offer(), prepared=preview(offer);
  prepared.quote.buyship.quote_id=randomUUID();
  let doc={...selected(offer),expiresAt:now+60000,workspaceId:randomUUID()},budget=20000;
  const service=createConversationService({now:()=>now,authenticate:async()=>({id:"signed-in-buyer"}),
    store:{get:async()=>structuredClone(doc),put:async(_owner,_type,_id,next)=>{doc=next;}},
    workspace:{get:async()=>({result:{preferences:{budget_minor:budget,currency:"HKD"}}})}});
  const buyer={demoSession:"signed-in-session"},action={id:doc.id,operation:"handoff",request:req()};
  const reservation=await service.beginCommerce(buyer,{...action,version:doc.version,request_id:randomUUID()});
  await service.finishCommerce(buyer,{...action,event_id:reservation.event_id,response:prepared,
    budgetBinding:reviewBinding({...prepared,sandbox_order_review:review})});
  assert.equal(doc.messages.at(-1).status,"accepted");
  assert.equal(doc.messages.at(-1).commerceInternal.orderBudget.amount,13000);
  assert.doesNotMatch(JSON.stringify(doc),new RegExp(review.replace(".","\\.")));
  assert.ok(!Object.hasOwn(history.publicMessages(doc.messages).at(-1),"commerceInternal"));
  await service.checkOrderBudget(buyer,{id:doc.id,review});
  budget=12000;
  await assert.rejects(service.checkOrderBudget(buyer,{id:doc.id,review}),/order_budget_exceeded/);
});
