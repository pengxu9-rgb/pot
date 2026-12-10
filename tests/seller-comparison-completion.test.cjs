"use strict";
// Offline acceptance of the user-facing comparison and its recorded evidence.
// These are deliberately structured fixture claims, not live seller inventory.
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const React=require("react"),{renderToStaticMarkup}=require("react-dom/server"),ts=require("typescript");
const {validateOffer,validatePsaVerification}=require("../src/lib/pokemon/commerceContract.cjs");
const {offerEvidence,groupComparableOffers,comparableAskStats,listingCoverage}=require("../src/lib/pokemon/offerEvidence.cjs");
const {exactListing,photo}=require("./listingEvidenceSamples.cjs"),{readiness}=require("./sourceReadinessSamples.cjs"),sample=require("./commerceSamples.cjs");
const now=Date.parse("2026-10-22T01:05:00Z"),cardId="ja:SV2A:173/165:holo",clone=structuredClone;
function offer(id,changes={}){
  const value={...sample.offer(),offer_id:`offline-${id}`,native_id:id,url:`https://jp.mercari.com/item/${id}`,listing_quantity:1,
    seller:{id:`seller-${id}`,display_name:`Seller ${id}`,url:null,evidence_ref:"fixture:exact-listing-seller",observed_at:sample.offer().observed_at,reputation:null},...changes};
  return exactListing(value,value.card_id||cardId);
}
function otherPrinting(value,field,claim){const o=clone(value);o.identity_evidence.target[field]=claim;o.identity_evidence.claims[field]=claim;return o;}
function loadBoard(){const filename=path.resolve(__dirname,"../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx"),mod={exports:{}};
  const code=ts.transpileModule(fs.readFileSync(filename,"utf8"),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(code,{module:mod,exports:mod.exports,Date,Intl,Set,Map,require(id){if(id.endsWith(".module.css"))return {__esModule:true,default:new Proxy({},{get:(_,key)=>String(key)})};if(id.startsWith("@/lib/"))return require(path.resolve(__dirname,"../src/lib",id.slice(6)));return require(id);}});
  return mod.exports.default;
}
const Board=loadBoard();
function render(offers,props={}){return renderToStaticMarkup(React.createElement(Board,{initialSection:"all",offers,cardId,clock:now,onSelect(){},research:{...sample.research(),offers,source_readiness:readiness()},...props}));}
const choiceButtons=html=>html.match(/<button\b[^>]*class="choose"[^>]*>[\s\S]*?<\/button>/g)||[];

test("validated printing facts partition a reused catalog handle before prices can be ranked",()=>{
  for(const [field,claim] of Object.entries({language:"en",set_code:"S8B",collector_number:"174/165",finish:"reverse",edition:"first_edition"})){
    const a=offer("original"),b=otherPrinting(offer("different",{price_minor:1}),field,claim);
    assert.doesNotThrow(()=>validateOffer(a));assert.doesNotThrow(()=>validateOffer(b));
    const groups=groupComparableOffers([a,b],cardId,now);
    assert.equal(groups.length,2,field+" differs despite reused opaque card_id");
    assert.ok(groups.every(g=>g.offers.length===1));assert.ok(groups.every(g=>comparableAskStats(g,now)===null));
    // A preassembled group cannot bypass the helper's final cohort recheck.
    assert.equal(comparableAskStats({...groups[0],offers:[a,b]},now),null,field+" cannot be smuggled into an existing group");
  }
  const invalid=otherPrinting(offer("invalid"),"language","en");invalid.identity_evidence.target.language="ja";
  assert.throws(()=>validateOffer(invalid),/invalid_commerce_response/);
  const e=offerEvidence(invalid,now);assert.equal(e.canSelect,false);assert.equal(e.priceComparable,false);assert.equal(e.identityEvidence,null);
});

test("two sellers on each platform retain individual listings within the same recorded cohort",()=>{
  const rows=[offer("jp-high",{price_minor:4000}),offer("jp-low",{price_minor:3000}),
    offer("123456789012",{source:"ebay_us",url:"https://www.ebay.com/itm/123456789012",currency:"USD",price_minor:15999}),
    offer("123456789013",{source:"ebay_us",url:"https://www.ebay.com/itm/123456789013",currency:"USD",price_minor:14999})];
  rows.forEach(row=>validateOffer(row));
  const groups=groupComparableOffers(rows,cardId,now);assert.equal(groups.length,2,"native currencies are not one cheapest-offer table");
  assert.deepEqual(groups[0].offers.map(o=>o.native_id),["jp-low","jp-high"]);assert.deepEqual(groups[1].offers.map(o=>o.native_id),["123456789013","123456789012"]);
  const stats=comparableAskStats(groups[0],now);assert.equal(stats.listingCount,2);assert.equal(stats.sellerCount,2);assert.equal(stats.minimum_minor,3000);assert.equal(stats.currency,"JPY");
  assert.equal(comparableAskStats(groups[1],now).currency,"USD");
  const sameCurrency=rows.map(row=>({...row,currency:"JPY"}));assert.equal(groupComparableOffers(sameCurrency,cardId,now).length,1,"different platforms alone do not change the recorded-printing cohort");
  const c=listingCoverage(rows);assert.equal(c.listings,4);assert.equal(c.reportedSellerIdentities,4);assert.equal(c.platforms,2);
  const html=render(rows);assert.equal((html.match(/<article /g)||[]).length,4);assert.match(html,/4 listings · 4 reported sellers · 2 platforms/);
  assert.match(html,/eBay listings/);assert.match(html,/Other marketplace listings/);
  for(const row of rows)assert.ok(html.includes("Seller "+row.native_id));
  assert.match(html,/<strong>Item prices<\/strong>/);assert.match(html,/JPY · item price/);assert.match(html,/USD · item price/);assert.match(html,/Shipping, taxes and fees are separate/);
  assert.match(html,/Quotes after you choose/);assert.doesNotMatch(html,/Provider-reported quote total|Delivered total|Free shipping/);
});

test("grade, label, language, currency and quantity boundaries survive a mixed seller board",()=>{
  const a=offer("same-a",{price_minor:4000}),b=offer("same-b",{price_minor:3000});
  const raw={company:null,value:null,kind:"raw",certificate_verified:false},unknown={...raw,kind:"unknown"};
  const others=[offer("psa9",{grade:{...a.grade,value:"9"}}),offer("bgs10",{grade:{...a.grade,company:"BGS"}}),
    offer("black",{grade:{...a.grade,company:"BGS",special_label:"black_label"}}),offer("gold",{grade:{...a.grade,company:"BGS",special_label:"gold_label"}}),
    offer("raw",{grade:raw,seller_condition:"Near mint"}),offer("unknown",{grade:unknown}),offer("en",{card_id:"en:SV2A:173/165:holo"}),
    offer("usd",{currency:"USD"}),offer("lot2",{listing_quantity:2}),{...offer("lot-unknown"),listing_quantity:null}];
  const groups=groupComparableOffers([a,b,...others],cardId,now),main=groups.find(g=>g.offers.some(o=>o.offer_id===a.offer_id));
  assert.equal(main.offers.length,2);assert.deepEqual(main.offers.map(o=>o.native_id),["same-b","same-a"]);assert.equal(groups.length,others.length+1);
  assert.equal(groups.find(g=>g.offers[0].native_id==="lot-unknown").priceComparable,false);
  assert.equal(groups.find(g=>g.offers[0].native_id==="unknown").priceComparable,false);
  assert.equal(groups.find(g=>g.offers[0].native_id==="en").priceComparable,false,"foreign catalog target never enters the requested-card price cohort");
  const html=render([a,b,...others]);assert.match(html,/Catalog version Japanese · SV2A · 173\/165 · holo · standard/);
  assert.match(html,/Catalog version English · SV2A · 173\/165 · holo · standard/);assert.match(html,/This listing refers to a different catalog card/);
  assert.match(html,/PSA 10 · seller claim/);assert.match(html,/Certificate number missing/);assert.match(html,/Authenticity not verified/);
});

test("printing, source-photo and certificate evidence stay separately qualified on the real board",t=>{
  const o=otherPrinting(offer("photo"),"edition","first_edition");o.listing_photos=[photo(o)];
  const board=require("./helpers/comparisonBoardHarness.cjs")({initialSection:"all",offers:[o],cardId,clock:now,research:{...sample.research(),offers:[o],source_readiness:readiness()}});
  t.after(()=>board.dispose());
  assert.doesNotMatch(board.html,/<img\b/);
  board.expandListingPhotos();
  const html=board.html;assert.match(html,/Catalog version Japanese · SV2A · 173\/165 · holo · first edition/);
  assert.match(html,/physical-copy connection unverified/);assert.match(html,/Photo source: fixture:exact-listing-photo · https:\/\/jp\.mercari\.com\/item\/photo/);
  const row=html.match(/<article\b[\s\S]*?<\/article>/)[0], [summary,details]=row.split(/<details\b[^>]*class="details"[^>]*>/);
  assert.match(summary,/Certificate number missing/);assert.match(summary,/PSA 10 · seller claim/);
  assert.doesNotMatch(summary,/Catalog version|Photo source:|Record matching and photos/);
  assert.match(details,/Record matching and photos do not authenticate/);
  const record={schema:"pokemon.psa-cert.v1",provider:"psa",status:"found",certificate_number:"12345678",checked_at:"2026-10-22T01:00:00Z",expires_at:"2026-10-22T01:15:00Z",cached:false,record_found:true,
    certificate_verified:false,authenticity_verified:false,physical_authenticity_verified:false,reason:null,message:"Record fields matched; offered physical copy remains unverified.",
    record:{certificate_number:"12345678",subject:"Pikachu",card_number:"173/165",year:null,brand:null,variety:null,grade:"10",grade_description:null,item_status:null},
    comparison:{status:"matched",matched_fields:["grade"],mismatched_fields:[],missing_fields:[]}};
  assert.equal(validatePsaVerification(record),record);
  const matched=render([o],{certificateResults:{[o.offer_id]:record}});assert.match(matched,/Record fields matched/);assert.match(matched,/Authenticity not verified/);
  const matchedSummary=matched.match(/<article\b[\s\S]*?<\/article>/)[0].split('<details class="details">')[0];
  assert.match(matchedSummary,/PSA 10 · seller claim/);assert.match(matchedSummary,/PSA record found · listing link unconfirmed/);
  assert.doesNotMatch(matched,/Authenticity verified|Physical card verified|Verified seller grade/);
  const unrelated={...o,listing_photos:[photo(o,{listing_url:"https://jp.mercari.com/item/another-copy"})]};
  assert.throws(()=>validateOffer(unrelated),/invalid_commerce_response/);assert.doesNotMatch(render([unrelated]),/<img\b/);
  const catalog={...offer("catalog"),image_url:"https://catalog.example/art.jpg"};assert.doesNotMatch(render([catalog]),/catalog\.example|<img\b/);
});

test("sold, stale and changed-price observations never win the comparable asking-price summary",()=>{
  const good=offer("good",{price_minor:5000}),sold=offer("sold",{price_minor:1,availability:"sold_out"}),stale=offer("stale",{price_minor:2,fresh_until:"2026-10-22T01:04:00Z"});
  const first=offer("changed",{price_minor:3}),second={...clone(first),offer_id:"offline-changed-after",price_minor:4};
  const rows=[good,sold,stale,first,second],groups=groupComparableOffers(rows,cardId,now);
  assert.ok(groups.every(g=>comparableAskStats(g,now)===null));
  const html=render(rows);assert.equal((html.match(/<article /g)||[]).length,5);
  assert.match(html,/Sold or unavailable/);assert.match(html,/Price check expired/);assert.match(html,/1 listing has conflicting details/);
  assert.doesNotMatch(html,/Lowest in this sample|class="stats"/);
  const buttons=choiceButtons(html);assert.equal(buttons.length,5);assert.equal(buttons.filter(v=>!v.includes('disabled=""')).length,1);
});
