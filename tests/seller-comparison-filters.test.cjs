"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const board=require("./helpers/comparisonBoardHarness.cjs");
const {offer,research}=require("./commerceSamples.cjs");
const {readiness}=require("./sourceReadinessSamples.cjs");
const {exactListing}=require("./listingEvidenceSamples.cjs");
const cardId=research().card_id,clock=Date.parse("2026-10-22T01:05:00Z");
const snkr=exactListing({...offer(),source:"snkrdunk",native_id:"53389859",offer_id:"snkr-listing",
  url:"https://snkrdunk.com/apparels/12345/used/53389859",price_minor:19900});
const mercari=exactListing({...offer(),offer_id:"mercari-listing",price_minor:20100});
const options={cardId,clock,offers:[snkr,mercari],research:{...research(),source_readiness:readiness({source:"snkrdunk"})}};
const articles=html=>html.match(/<article\b[^>]*>[\s\S]*?<\/article>/g) || [];

test("external marketplace filters replace the board selector without retaining a hidden single-source filter",()=>{
  const h=board(options);
  h.filter("Marketplace filter","mercari");
  assert.equal(articles(h.html).length,1);
  h.update({filteredMarkets:true,offers:[snkr,mercari]});
  assert.doesNotMatch(h.html,/aria-label="Marketplace filter"/);
  assert.equal(articles(h.html).length,2);
  h.update({offers:[snkr]});
  assert.equal(articles(h.html).length,1);
  assert.match(articles(h.html)[0],/SNKRDUNK/);
  assert.match(h.html,/aria-label="Offer status filter"/);
  assert.match(h.html,/aria-label="Offer sort order"/);
});

test("fee estimates stay beside the original SNKRDUNK ask in listings and pins; ranking and quote choice use the seller offer",()=>{
  const requests=[];
  const h=board({...options,onSandboxQuote:id=>requests.push(id)});
  h.filter("Offer sort order","price");
  const prices=()=>articles(h.html).map(row=>row.match(/class="price"><strong>([^<]*)/)[1]);
  assert.deepEqual(prices(),["¥19,900","¥20,100"]);
  assert.doesNotMatch(h.html,/Est\. with fee/);
  h.update({showSnkrdunkFeeEstimate:true});
  const [snkrRow,mercariRow]=articles(h.html);
  assert.match(snkrRow,/Est\. with fee <b>¥20,597<\/b>/);
  assert.match(snkrRow,/Includes ¥697 estimated fee/);
  assert.doesNotMatch(mercariRow,/Est\. with fee/);
  assert.deepEqual(prices(),["¥19,900","¥20,100"]);
  h.click("Pin to compare");h.click("Pin to compare");
  const pinned=h.html.match(/aria-label="Pinned offer comparison"[\s\S]*?<\/table>/)[0];
  assert.equal((pinned.match(/Est\. with fee/g)||[]).length,1);
  assert.match(pinned,/¥19,900[\s\S]*?Est\. with fee <b>¥20,597<\/b>/);
  assert.match(pinned,/¥20,100/);
  const quote=h.find(node=>node.type==="button"&&node.props["aria-label"]?.includes("SNKRDUNK listing 53389859"))[0];
  assert.ok(quote&&!quote.props.disabled);quote.props.onClick();
  assert.deepEqual(requests,["snkr-listing"]);
  assert.equal(snkr.price_minor,19900);
  h.update({showSnkrdunkFeeEstimate:false});
  assert.doesNotMatch(h.html,/Est\. with fee/);
});
