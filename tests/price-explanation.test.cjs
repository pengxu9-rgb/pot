"use strict";
// "Why this price" lines (product owner, 2026-11-22): the price facts Pot already reads, and an ask's place among the
// other current asks of its own comparable group. Synthetic listings only; these are not observed market prices.
const test=require("node:test"),assert=require("node:assert/strict");
const {priceTags,askPosition,askPositions}=require("../src/lib/pokemon/priceExplanation.cjs");
const {groupComparableOffers,comparableAskStats}=require("../src/lib/pokemon/offerEvidence.cjs");
const {cardId,clock,listing,candidate}=require("./comparisonQualitySamples.cjs");
const {exactListing}=require("./listingEvidenceSamples.cjs");
const board=require("./helpers/comparisonBoardHarness.cjs");

const texts=(offer,options)=>priceTags(offer,{clock,targetCardId:cardId,...options}).map(t=>t.text);
const group=offers=>{const g=groupComparableOffers(offers,cardId,clock);assert.equal(g.length,1,"one comparable group");return g[0];};
const priced=(id,price_minor,changes={})=>listing(id,{price_minor,...changes});
const rows=html=>Object.fromEntries(html.split("<article").slice(1).map(a=>[(a.match(/listing ([\w-]+),/)||[])[1],a]));

// A SNKRDUNK listing with exact listing proof whose product page names another set (the backend emits this shape when
// the product reference and the catalog disagree).
function coordinateConflict(){
  const url="https://snkrdunk.com/apparels/123/used/456",o=exactListing({...listing("456"),source:"snkrdunk",native_id:"456",url},cardId);
  o.identity_evidence.listing_url=url;
  o.platform_product_reference={schema:"pokemon.platform-product-reference.v1",source:"snkrdunk",source_product_id:"123",listing_url:url,
    observed_at:o.observed_at,evidence_ref:"synthetic:pp",basis:"path_bound_product_fields",status:"reported",set_code:"SV2A",
    collector_number:"349/190",catalog_match_verified:false,physical_copy_verified:false};
  o.catalog_coordinate_match={schema:"pokemon.catalog-coordinate-match.v1",target_card_id:cardId,source_product_id:"123",status:"conflict",
    matched_fields:["collector_number"],conflicting_fields:["set_code"],missing_fields:["language","finish","edition"],
    source_evidence_ref:"synthetic:pp",catalog_evidence_ref:"synthetic:catalog",printing_verified:false,physical_copy_verified:false};
  return o;
}

test("an exact PSA 10 listing names its printing with language, the grade claim, photos and what the price covers",()=>{
  const t=priceTags(priced("a",10000),{clock,targetCardId:cardId});
  assert.deepEqual(t.map(x=>x.kind),["printing","grade","photos","basis"]);
  assert.deepEqual(t.map(x=>x.text),["Printing confirmed · Japanese · Holo","PSA 10 · seller's claim, not checked","No photos of this copy",
    "Item price only · shipping, fees and duties not included"]);
  assert.equal(t[0].tone,"good");
});

test("lookalike finishes and editions are named; an unconfirmed printing says lookalikes can price differently",()=>{
  const o=priced("mb",10000);for(const r of [o.identity_evidence.target,o.identity_evidence.claims])r.finish="reverse_masterball";
  assert.equal(texts(o,{targetCardId:null})[0],"Printing recorded · Japanese · Master Ball mirror","no requested card: recorded, never confirmed");
  const c=candidate("cand");assert.equal(texts(c)[0],"Printing not confirmed · lookalike printings can sell for very different prices");
  assert.equal(priceTags(c,{clock,targetCardId:cardId})[0].tone,"warning");
});

test("the printing tag never contradicts a conflict or a different card on the same row",()=>{
  const conflict=texts(coordinateConflict());
  assert.equal(conflict[0],"Printing details conflict · check which card this is");
  assert.ok(conflict.some(t=>/^Needs checking · .+ \(\+1 more\)$/.test(t)),"each review reason is counted, not hidden");
  assert.equal(texts(exactListing(listing("foreign"),"en:SV4A:349/190:holo"))[0],"A different printing from the card you asked for");
  const reused=listing("reused");for(const r of [reused.identity_evidence.target,reused.identity_evidence.claims])r.collector_number="348/190";
  assert.equal(texts(reused)[0],"A different printing from the card you asked for");
  // A listing for another card is never "confirmed" against the requested card.
  assert.equal(texts(exactListing(listing("other"),"ja:SV4A:350/190:holo"))[0],"A different printing from the card you asked for");
});

test("a grade stays the seller's claim unless a certificate record matched; partial and failed checks say so",()=>{
  const o=priced("g",10000);
  assert.equal(texts(o,{certificate:{matched:true,blocked:false}})[1],"PSA 10 · certificate record matches");
  assert.equal(texts(o,{certificate:{matched:false,blocked:true}})[1],"PSA 10 · certificate record does not match");
  assert.equal(texts(o,{certificate:{matched:false,gradeMatched:true,recordFound:true}})[1],"PSA 10 · record grade matches, card not checked");
  assert.equal(texts(o,{certificate:{matched:false,recordFound:true}})[1],"PSA 10 · record found, not compared");
  assert.equal(texts(o,{certificate:{matched:false,blocked:false}})[1],"PSA 10 · seller's claim, not checked");
  const raw=priced("r",3000,{grade:{kind:"raw",company:null,value:null,certificate_verified:false}});
  assert.equal(texts(raw)[1],"Ungraded · condition not reported");
  assert.equal(texts({...raw,seller_condition:"Near mint"})[1],"Ungraded · seller's condition: Near mint");
  assert.equal(texts(priced("u",3000,{grade:{}}))[1],"Grade not stated");
});

test("lots, unknown or conflicting quantities, zero prices, stale checks and hidden photos are each stated",()=>{
  assert.ok(texts(priced("lot",30000,{listing_quantity:3})).includes("Lot of 3 cards · the price is for all of them"));
  const unknown=priced("q",30000);delete unknown.listing_quantity;
  assert.ok(texts(unknown).includes("Number of cards not stated"));
  const mixed=texts(priced("mix",30000,{listing_quantity:1,lot_quantity:3}));
  assert.ok(mixed.includes("Number of cards differs between listing fields"));
  assert.ok(!mixed.some(t=>t.startsWith("Needs checking")),"the quantity conflict is not repeated as a review line");
  assert.ok(texts(priced("zero",0)).includes("Price shown as 0 · check the listing"));
  assert.ok(texts(priced("old",10000,{fresh_until:"2026-11-02T23:59:59Z"})).includes("Not rechecked recently · the ask may have changed"));
  assert.equal(texts(priced("p",10000),{photos:{shown:2,hidden:false}})[2],"2 listing photos");
  assert.equal(texts(priced("h",10000),{photos:{shown:0,hidden:true}})[2],"Listing photos not shown here");
  assert.equal(texts(priced("s",10000,{source:"shopify"}),{photos:{shown:1,hidden:false}})[2],"Store images · may not show this copy");
  assert.equal(texts(priced("sh",10000,{source:"shopify"}),{photos:{shown:0,hidden:true}})[2],"Store images not shown here");
});

test("an ask is placed only among the current asks of its own group, against their middle",()=>{
  const a=priced("a",10000),b=priced("b",12000),c=priced("c",30000),g=group([a,b,c]);
  assert.deepEqual(askPosition(a,g,{clock}),{kind:"lowest",tone:"good",text:"Lowest in this sample · 3 current asks"});
  assert.deepEqual(askPosition(b,g,{clock}),{kind:"middle",tone:"neutral",text:"At the middle of 3 current asks"});
  assert.deepEqual(askPosition(c,g,{clock}),{kind:"far_above",tone:"warning",text:"Far above the middle of 3 current asks · check what's different"});
  const cheap=priced("d",4000),g2=group([cheap,priced("e",10000),priced("f",12000)]);
  assert.deepEqual(askPosition(cheap,g2,{clock}),{kind:"far_below",tone:"caution",text:"Far below the middle of 3 current asks · check it's genuine and the same card"});
  const four=group([priced("p",10000),priced("q",11000),priced("r",13000),priced("s",15000)]);
  assert.equal(askPosition(four.offers[1],four,{clock}).text,"8% below the middle of 4 current asks");
  assert.equal(askPosition(four.offers[2],four,{clock}).text,"8% above the middle of 4 current asks");
  const map=askPositions(four,{clock});assert.equal(map.size,4);assert.equal(map.get(four.offers[0]).kind,"lowest");
});

test("two asks are never called suspicious, ties stay lowest and equal asks say so",()=>{
  const two=group([priced("m",100),priced("n",400)]);
  assert.equal(askPosition(two.offers[0],two,{clock}).text,"Lowest in this sample · 2 current asks");
  assert.equal(askPosition(two.offers[1],two,{clock}).text,"Highest in this sample · 2 current asks");
  const tie=group([priced("t1",100),priced("t2",100),priced("t3",150)]);
  assert.equal(askPosition(tie.offers[0],tie,{clock}).kind,"lowest");assert.equal(askPosition(tie.offers[1],tie,{clock}).kind,"lowest");
  const same=group([priced("x",10000),priced("y",10000)]);
  assert.equal(askPosition(same.offers[0],same,{clock}).text,"Same as the other ask · 2 current asks");
  assert.ok(texts(priced("rc",10000,{grade:{kind:"slab",company:"PSA",value:"10",certificate_verified:false,review_required:true,review_reasons:["ambiguous_grade_claim"]}})).includes("Needs checking · ambiguous grade claim"));
});

test("a placeholder zero stays visible for review and cannot change a range, median, rank or sample count",t=>{
  const zero=priced("zero",0),low=priced("low",10000),high=priced("high",14000);
  const h=board({offers:[zero,low,high],cardId,clock});
  t.after(()=>h.dispose());
  assert.match(h.html,/2 comparable<\/strong> · 1 to check/);
  assert.match(h.html,/¥10,000–¥14,000<\/strong> · median ¥12,000 · 2 listings/);
  assert.match(rows(h.html).zero,/Price shown as 0/);
  assert.match(rows(h.html).low,/Lowest in this sample · 2 current asks/);
  const [g]=groupComparableOffers([low,high],cardId,clock);
  const mixed={...g,offers:[zero,low,high]};
  assert.deepEqual(comparableAskStats(mixed,clock),comparableAskStats(g,clock));
  assert.equal(askPosition(zero,mixed,{clock}),null);
  h.update({offers:[zero,low]});
  assert.doesNotMatch(h.html,/Price range|Lowest in this sample/);
  h.filter("Offer status filter","review");
  assert.match(h.html,/Price shown as 0/);
  assert.equal(h.find(node=>node.type==="article").length,1);
});

test("no position for a lone listing, an unranked group, a stale ask or a listing outside the group",()=>{
  const a=priced("a",10000);
  assert.equal(askPosition(a,group([a]),{clock}),null);
  const c1=candidate("c1"),c2={...candidate("c2"),price_minor:20000},cg=groupComparableOffers([c1,c2],cardId,clock)[0];
  assert.equal(cg.priceComparable,false);assert.equal(askPosition(c1,cg,{clock}),null);
  const g=group([priced("b",10000),priced("c",12000)]),stale=priced("s",5000,{fresh_until:"2026-11-02T23:59:59Z"});
  const withStale={...g,offers:[...g.offers,stale]};
  assert.equal(askPosition(stale,withStale,{clock}),null,"a stale ask placed in the group by hand is still not ranked");
  assert.equal(askPositions(withStale,{clock}).size,2);
  assert.equal(askPosition(priced("z",10000),g,{clock}),null,"a listing that is not in the group is never placed");
  assert.equal(askPosition(a,null,{clock}),null);
});

test("the board shows the price facts on every listing and places asks without calling them a value",()=>{
  const offers=[priced("a",10000),priced("b",12000),priced("c",4000)];
  const h=board({offers,cardId,clock,requestedPsaGrade:"10"}),html=h.html;
  assert.equal((html.match(/role="list" aria-label="Why this price"/g)||[]).length,3);
  assert.match(html,/Printing confirmed · Japanese · Holo/);assert.match(html,/Item price only · shipping, fees and duties not included/);
  assert.match(rows(html).c,/role="note">Far below the middle of 3 current asks · check it&#x27;s genuine and the same card/);
  assert.match(html,/asking prices, not sales/);
  assert.match(html,/Recent completed sales, when available, appear separately/);
  for(const word of [/\bvalue\b/i,/\bworth\b/i,/\bbargain\b/i,/\bgood deal\b/i,/\binvest/i])
    assert.doesNotMatch(html.replace(/value="[^"]*"/g,""),word);
});

test("on the board, conflicting and different-card rows never say the printing is confirmed, and get no position",()=>{
  const conflict=coordinateConflict(),foreign=exactListing(listing("foreign"),"en:SV4A:349/190:holo");
  const h=board({offers:[conflict,foreign,priced("a",10000),priced("b",12000)],cardId,clock,requestedPsaGrade:"10"}),r=rows(h.html);
  assert.match(r["456"],/Printing or language evidence conflicts/);assert.match(r["456"],/Printing details conflict · check which card this is/);
  assert.match(r.foreign,/This listing refers to a different catalog card/);assert.match(r.foreign,/A different printing from the card you asked for/);
  for(const id of ["456","foreign"]){
    assert.doesNotMatch(r[id],/Printing confirmed/,id);
    assert.doesNotMatch(r[id],/in this sample|middle of|Far (below|above)/,id);
  }
  assert.match(r.a,/Lowest in this sample · 2 current asks/);
});
