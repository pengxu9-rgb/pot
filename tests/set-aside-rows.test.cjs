"use strict";
// Live check (2026-12-10, Mew ex SAR 205/165 PSA 10): rows under Other printings still showed "Store checkout" (the
// store checkout refuses them, shopifyBuying.cjs) and said only "Printing or language evidence conflicts", e.g. the
// Shopify "PSA 10 Mew ex SR #195/165 – Pokémon Card 151 Japanese SV2a" at $155.
const test = require("node:test"), assert = require("node:assert/strict");
const cardPage = require("./helpers/cardPage.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {validateCommerceResponse} = require("../src/lib/pokemon/commerceContract.cjs");
const {comparisonAssessment} = require("../src/lib/pokemon/comparisonQuality.cjs");
const {rowLine} = require("../src/lib/pokemon/offerRowText.cjs");
const {hubHasQuotableOffer} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {shopifyProduct} = require("./helpers/journey/offers.cjs");
const samples = require("./comparisonQualitySamples.cjs");

const NOW = Date.parse("2026-12-10T00:00:00Z");
const MEW = {language: "ja", set_code: "SV2A", collector_number: "205/165", name: "ミュウex", card_id: "ja:SV2A:205/165:holo",
  set_name: "ポケモンカード151", rarity: "Special illustration rare", en: "Mew ex"};
const shopify = (title, amount, n) => {
  const product = shopifyProduct({title, amount});
  const r = normalizeCatalog({products: [product]}, MEW, {now: NOW, cardNames: ["Mew ex"]});
  validateCommerceResponse("research", r);
  return {...r.offers[0], offer_id: `shopify:${n}`};
};
const other = shopify("PSA 10 Mew ex SR #195/165 – Pokémon Card 151 Japanese SV2a", 15500, 1);
const gold = shopify("Mew ex Hyper Rare Gold 205/165 SV2a Japanese PSA 10", 17300, 2);
const own = shopify("Mew ex SAR 205/165 SV2a Japanese PSA 10", 27700, 3);
function hub(offers = [other, gold, own]) {
  const calls = {ask: [], outside: []};
  return {calls, page: cardPage({offers, cardId: MEW.card_id, clock: NOW, requestedPsaGrade: "10", quotable: () => true,
    onAskForwarder: o => calls.ask.push(o.offer_id), onOutside: o => calls.outside.push(o.offer_id)})};
}

test("a set-aside row names what the seller's title says differently", () => {
  const {page} = hub(); assert.match(page.text, /1 offer .*2 set aside, and why/); assert.doesNotMatch(page.text, /\$155\.00|\$173\.00/);
  page.press("set aside");
  assert.match(page.rows["shopify:1"], /The seller’s title names another number and rarity .*\$155\.00/);
  assert.match(page.rows["shopify:2"], /The seller’s title names another rarity .*\$173\.00/);
  assert.match(page.rows["shopify:3"], /\$277\.00/); assert.doesNotMatch(page.text, /Printing or language evidence conflicts/);
  assert.match(page.text, /Best PSA 10 offer \$277\.00/, "neither cheaper one is ever the best");
});

test("a sold Shopify listing of the asked card can't be bought either", () => {
  const {page} = hub([{...own, offer_id: "shopify:4", availability: "sold_out"}]);
  assert.match(page.text, /No offers right now/); page.press("set aside").toggle("shopify:4");
  assert.match(page.open.text, /Why it’s set aside .*See it on Shopify/); assert.doesNotMatch(page.open.text, /Buy for|Buy&Ship|\/cart\//); assert.doesNotMatch(page.open.html, /\/cart\//);
});

test("the shipping notice waits for a listing the hub can quote, at the asked grade", () => {
  const psa10 = samples.listing("m-psa10"), research = {mode: "synthetic_fixture"};
  const asked = grade => hubHasQuotableOffer([psa10], {research, cardId: samples.cardId, clock: samples.clock, requestedPsaGrade: grade});
  assert.equal(asked(""), true);
  assert.equal(asked("10"), true);
  assert.equal(asked("9"), false, "a PSA 10 listing is set aside in a PSA 9 search and gets no quote");
});

test("opened, it says why it is set aside and shows the listing, never a way to buy", () => {
  const {page, calls} = hub(); page.press("set aside").toggle("shopify:1");
  assert.match(page.open.text, /Why it’s set aside The seller’s title names another number and rarity/);
  assert.doesNotMatch(page.open.text, /Matches this card|Delivery to|Buy for|Buy&Ship/); assert.doesNotMatch(page.open.html, /\/cart\//);
  const [link, ...more] = page.open.links; assert.equal(more.length, 0); assert.equal(link.props.href, other.url); assert.equal(link.props.className, "secondary");
  // Looking at a listing that isn't the card is no purchase to ask about in Orders.
  link.props.onClick(); assert.deepEqual(calls, {ask: [], outside: []});
  // The asked card opens the store's checkout, and is asked about.
  page.toggle("shopify:3"); assert.match(page.open.text, /Matches this card .*Buy for \$277\.00 You pay on the shop’s own checkout/);
  page.open.links[0].props.onClick(); assert.deepEqual(calls.outside, ["shopify:3"]);
});

test("a structured listing's conflict is the listing's, and a conflict with no field keeps the reason's label", () => {
  const o = samples.listing("conflict-language"), e = o.identity_evidence;
  o.identity_status = "identity_conflict"; e.status = "conflict"; e.claims.language = "en";
  e.matched_fields = e.matched_fields.filter(f => f !== "language"); e.conflicting_fields = ["language"];
  const entry = {offer: o, ...comparisonAssessment(o, samples.cardId, samples.clock)};
  assert.equal(entry.section, "excluded");
  assert.deepEqual(rowLine(entry), {tone: "other", text: "The listing names another language", said: ["identity_conflict"]});
  const bare = {...entry, offer: {...o, identity_evidence: {...e, conflicting_fields: []}}};
  assert.equal(rowLine(bare).text, "Printing or language evidence conflicts");
  // A product page that disagrees too keeps the reason's own label: the listing's fields aren't the whole story.
  const url = "https://snkrdunk.com/apparels/103074/used/47052026";
  const both = samples.listing("47052026", {source: "snkrdunk", native_id: "47052026", url}), be = both.identity_evidence;
  both.identity_status = "identity_conflict"; be.status = "conflict"; be.claims.finish = "normal";
  be.matched_fields = be.matched_fields.filter(f => f !== "finish"); be.conflicting_fields = ["finish"];
  both.platform_product_reference = {schema: "pokemon.platform-product-reference.v1", source: "snkrdunk", source_product_id: "103074",
    listing_url: url, observed_at: both.observed_at, evidence_ref: "synthetic:product", basis: "path_bound_product_fields", status: "conflict",
    set_code: null, collector_number: null, catalog_match_verified: false, physical_copy_verified: false};
  assert.equal(rowLine({offer: both, ...comparisonAssessment(both, samples.cardId, samples.clock)}).text, "Printing or language evidence conflicts");
  delete both.platform_product_reference;
  assert.equal(rowLine({offer: both, ...comparisonAssessment(both, samples.cardId, samples.clock)}).text, "The listing names another finish");
  // Another grade is said as before.
  const psa9 = samples.listing("psa9", {grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}});
  assert.equal(rowLine({offer: psa9, ...comparisonAssessment(psa9, samples.cardId, samples.clock, undefined, "10")}).text,
    "Seller grade claim differs from the requested PSA grade");
});
