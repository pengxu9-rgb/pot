"use strict";
// Live check (2026-12-10, Mew ex SAR 205/165 PSA 10): rows under Other printings still showed "Store checkout" (the
// store checkout refuses them, shopifyBuying.cjs) and said only "Printing or language evidence conflicts", e.g. the
// Shopify "PSA 10 Mew ex SR #195/165 – Pokémon Card 151 Japanese SV2a" at $155.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {validateCommerceResponse} = require("../src/lib/pokemon/commerceContract.cjs");
const {comparisonAssessment} = require("../src/lib/pokemon/comparisonQuality.cjs");
const {rowLine} = require("../src/lib/pokemon/offerRowText.cjs");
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
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function hub() {
  const calls = {store: []};
  const h = harness("CardHub.tsx", {identity: null, offers: [other, gold, own], cardId: MEW.card_id, clock: NOW, requestedPsaGrade: "10",
    gradeLabel: "PSA 10", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false,
    onWatch: () => {}, onEditTerms: () => {}, quotable: () => true, storeCheckout: true,
    onQuote: () => {}, onStoreCheckout: o => calls.store.push(o.offer_id), busy: false});
  return {h, calls};
}
const rowFor = (h, id) => h.find(n => typeof n.props?.onOpen === "function" && n.props.row?.id === id)[0];

test("a set-aside row names what the seller's title says differently and offers no checkout", () => {
  const {h} = hub();
  h.find(n => n.type === "button" && n.props["aria-expanded"] === false)[0].props.onClick();
  h.update({});
  const page = text(h.html);
  assert.match(page, /Other printings and grades · 2/);
  assert.match(page, /\$155\.00 The seller’s title names another number and rarity See listing ↗/);
  assert.match(page, /\$173\.00 The seller’s title names another rarity See listing ↗/);
  assert.match(page, /\$277\.00 Check the finish and edition Store checkout/, "the asked card keeps its checkout");
  assert.equal((page.match(/Store checkout/g) || []).length, 1);
  assert.doesNotMatch(page, /Printing or language evidence conflicts/);
});

test("its details say why it is set aside and open the listing, never the store checkout", () => {
  const {h, calls} = hub();
  h.find(n => n.type === "button" && n.props["aria-expanded"] === false)[0].props.onClick();
  h.update({});
  rowFor(h, "shopify:1").props.onOpen();
  h.update({});
  const page = text(h.html);
  assert.match(page, /Why it’s set aside The seller’s title names another number and rarity/);
  assert.doesNotMatch(page, /Why this is your card|Store checkout|Continue to store checkout|Get exact price|Buy&amp;Ship/);
  assert.match(page, /See the listing ↗ It isn’t the card or grade you asked for\. It opens on Shopify\./);
  assert.match(page, /See listing on Shopify/);
  assert.deepEqual(calls.store, []);
  // The asked card still offers the store checkout (and Buy&Ship, which every offer here may use).
  h.find(n => typeof n.props?.onBack === "function")[0].props.onBack();
  h.update({});
  rowFor(h, "shopify:3").props.onOpen();
  h.update({});
  assert.match(text(h.html), /Why this is your card .*Store checkout You check out with the store/);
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
  // Another grade is said as before.
  const psa9 = samples.listing("psa9", {grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}});
  assert.equal(rowLine({offer: psa9, ...comparisonAssessment(psa9, samples.cardId, samples.clock, undefined, "10")}).text,
    "Seller grade claim differs from the requested PSA grade");
});
