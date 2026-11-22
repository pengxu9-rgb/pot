"use strict";
// "Why this price" lines (product owner, 2026-11-22): the price facts Pot already reads, and an ask's place among the
// other current asks of its own comparable group. Synthetic listings only; these are not observed market prices.
const test=require("node:test"),assert=require("node:assert/strict");
const {priceTags,askPosition}=require("../src/lib/pokemon/priceExplanation.cjs");
const {groupComparableOffers}=require("../src/lib/pokemon/offerEvidence.cjs");
const {cardId,clock,listing,candidate}=require("./comparisonQualitySamples.cjs");
const board=require("./helpers/comparisonBoardHarness.cjs");

const texts=(offer,options)=>priceTags(offer,{clock,...options}).map(t=>t.text);
const group=offers=>{const g=groupComparableOffers(offers,cardId,clock);assert.equal(g.length,1,"one comparable group");return g[0];};
const priced=(id,price_minor,changes={})=>listing(id,{price_minor,...changes});

test("an exact PSA 10 listing names its printing, the grade claim, photos and what the price covers",()=>{
  const t=priceTags(priced("a",10000),{clock});
  assert.deepEqual(t.map(x=>x.kind),["printing","grade","photos","basis"]);
  assert.deepEqual(t.map(x=>x.text),["Printing confirmed · Holo","PSA 10 · seller's claim, not checked","No photos of this copy",
    "Item price only · shipping, fees and duties not included"]);
  assert.equal(t[0].tone,"good");
});

test("lookalike finishes and editions are named; an unconfirmed printing says lookalikes can price differently",()=>{
  const o=priced("mb",10000);for(const r of [o.identity_evidence.target,o.identity_evidence.claims])r.finish="reverse_masterball";
  assert.equal(texts(o)[0],"Printing confirmed · Master Ball mirror");
  const first=priced("fe",10000);for(const r of [first.identity_evidence.target,first.identity_evidence.claims])r.edition="first_edition";
  assert.equal(texts(first)[0],"Printing confirmed · Holo · 1st edition");
  const c=candidate("cand");assert.match(texts(c)[0],/^Printing not confirmed · lookalike printings can sell for very different prices$/);
  assert.equal(priceTags(c,{clock})[0].tone,"warning");
});

test("a grade stays the seller's claim unless the certificate record matched; a mismatch is called out",()=>{
  const o=priced("g",10000);
  assert.equal(texts(o,{certificate:{matched:true,blocked:false}})[1],"PSA 10 · certificate record matches");
  assert.equal(texts(o,{certificate:{matched:false,blocked:true}})[1],"PSA 10 · certificate record does not match");
  assert.equal(texts(o,{certificate:{matched:false,blocked:false}})[1],"PSA 10 · seller's claim, not checked");
  const raw=priced("r",3000,{grade:{kind:"raw",company:null,value:null,certificate_verified:false}});
  assert.equal(texts(raw)[1],"Ungraded · condition not reported");
  assert.equal(texts({...raw,seller_condition:"Near mint"})[1],"Ungraded · condition: Near mint");
  assert.equal(texts(priced("u",3000,{grade:{}}))[1],"Grade not stated");
});

test("lots, unknown quantities, stale checks and photos the board hides are each stated",()=>{
  assert.ok(texts(priced("lot",30000,{listing_quantity:3})).includes("Lot of 3 cards · the price is for all of them"));
  const unknown=priced("q",30000);delete unknown.listing_quantity;
  assert.ok(texts(unknown).includes("Number of cards not stated"));
  assert.ok(texts(priced("old",10000,{fresh_until:"2026-11-02T23:59:59Z"})).includes("Not rechecked recently · the ask may have changed"));
  assert.equal(texts(priced("p",10000),{photos:{shown:2,hidden:false}})[2],"2 listing photos");
  assert.equal(texts(priced("h",10000),{photos:{shown:0,hidden:true}})[2],"Listing photos not shown here");
  assert.equal(texts(priced("s",10000,{source:"shopify"}),{photos:{shown:1,hidden:false}})[2],"Store images · may not show this copy");
});

test("an ask is placed only among the other current asks of the same group",()=>{
  const a=priced("a",10000),b=priced("b",12000),c=priced("c",30000),g=group([a,b,c]);
  assert.deepEqual(askPosition(a,g,{clock}),{kind:"lowest",tone:"good",text:"Lowest in this sample · 3 current asks"});
  assert.deepEqual(askPosition(b,g,{clock}),{kind:"middle",tone:"neutral",text:"At the middle of 3 current asks"});
  assert.deepEqual(askPosition(c,g,{clock}),{kind:"far_above",tone:"warning",text:"Far above the middle of 3 current asks · check what's different"});
  const cheap=priced("d",4000),g2=group([cheap,priced("e",10000),priced("f",12000)]);
  assert.deepEqual(askPosition(cheap,g2,{clock}),{kind:"far_below",tone:"caution",text:"Far below the middle of 3 current asks · check it's genuine and the same card"});
  const four=group([priced("p",10000),priced("q",11000),priced("r",13000),priced("s",15000)]);
  assert.equal(askPosition(four.offers[1],four,{clock}).text,"8% below the middle of 4 current asks");
  assert.equal(askPosition(four.offers[2],four,{clock}).text,"8% above the middle of 4 current asks");
  const same=group([priced("x",10000),priced("y",10000)]);
  assert.equal(askPosition(same.offers[0],same,{clock}).text,"At the middle of 2 current asks");
  const two=group([priced("m",10000),priced("n",12000)]);
  assert.equal(askPosition(two.offers[1],two,{clock}).text,"Highest in this sample · 2 current asks");
});

test("no position for a lone listing, an unranked group, a stale ask or a listing outside the group",()=>{
  const a=priced("a",10000);
  assert.equal(askPosition(a,group([a]),{clock}),null);
  const c1=candidate("c1"),c2={...candidate("c2"),price_minor:20000},cg=groupComparableOffers([c1,c2],cardId,clock)[0];
  assert.equal(cg.priceComparable,false);assert.equal(askPosition(c1,cg,{clock}),null);
  const stale=priced("s",5000,{fresh_until:"2026-11-02T23:59:59Z"}),g=group([priced("b",10000),priced("c",12000)]);
  assert.equal(askPosition(stale,g,{clock}),null);
  assert.equal(askPosition(priced("z",10000),g,{clock}),null,"a listing that is not in the group is never placed");
  assert.equal(askPosition(a,null,{clock}),null);
});

test("the board shows the price facts on every listing and places asks without calling them a value",()=>{
  const offers=[priced("a",10000),priced("b",12000),priced("c",4000)];
  const h=board({offers,cardId,clock,requestedPsaGrade:"10"}),html=h.html;
  assert.equal((html.match(/aria-label="Why this price"/g)||[]).length,3);
  assert.match(html,/Printing confirmed · Holo/);assert.match(html,/Item price only · shipping, fees and duties not included/);
  assert.match(html,/Far below the middle of 3 current asks · check it&#x27;s genuine and the same card/);
  assert.match(html,/asking prices, not sales/);
  for(const word of [/\bvalue\b/i,/\bworth\b/i,/\bbargain\b/i,/\bgood deal\b/i,/\binvest/i])
    assert.doesNotMatch(html.replace(/value="[^"]*"/g,""),word);
});
