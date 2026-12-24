"use strict";
const React = require("react");
// Live check (2026-12-10, Mew ex SAR 205/165 PSA 10): rows under Other printings still showed "Store checkout" (the
// store checkout refuses them, shopifyBuying.cjs) and said only "Printing or language evidence conflicts", e.g. the
// Shopify "PSA 10 Mew ex SR #195/165 – Pokémon Card 151 Japanese SV2a" at $155.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {validateCommerceResponse} = require("../src/lib/pokemon/commerceContract.cjs");
const {comparisonAssessment} = require("../src/lib/pokemon/comparisonQuality.cjs");
const {rowLine} = require("../src/lib/pokemon/offerRowText.cjs");
const {buyRoute, hubHasQuotableOffer} = require("../src/lib/pokemon/cardHubOffers.cjs");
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
  const calls = {store: [], outside: []};
  const h = harness("CardHub.tsx", {identity: null, offers: [other, gold, own], cardId: MEW.card_id, clock: NOW, requestedPsaGrade: "10",
    gradeLabel: "PSA 10", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false,
    onWatch: () => {}, onEditTerms: () => {}, quotable: () => true, storeCheckout: true,
    onQuote: () => {}, onAskForwarder: o => calls.store.push(o.offer_id), onOutside: o => calls.outside.push(o.offer_id), busy: false});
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
  assert.match(page, /\$277\.00 Check the finish and edition Store checkout ↗/, "the asked card keeps its checkout");
  assert.equal((page.match(/Store checkout/g) || []).length, 1);
  assert.match(page, /3 offers .*You can go straight to the store’s checkout for 1 of these\. The other 2 open on the seller’s own site\./);
  assert.doesNotMatch(page, /Printing or language evidence conflicts/);
});

test("a sold Shopify listing of the asked card offers no checkout either", () => {
  const sold = {...own, offer_id: "shopify:4", availability: "sold_out"};
  const h = harness("CardHub.tsx", {identity: null, offers: [sold], cardId: MEW.card_id, clock: NOW, requestedPsaGrade: "10",
    gradeLabel: "PSA 10", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false,
    onWatch: () => {}, onEditTerms: () => {}, quotable: () => true, storeCheckout: true, onQuote: () => {}, onAskForwarder: () => {}, busy: false});
  h.find(n => n.type === "button" && n.props["aria-expanded"] === false)[0].props.onClick();
  h.update({});
  const page = text(h.html);
  assert.match(page, /\$277\.00 .*See listing ↗/);
  assert.doesNotMatch(page, /Store checkout|Check out on the store|Buy&amp;Ship buys it/);
  h.find(n => typeof n.props?.onOpen === "function" && n.props.row?.id === "shopify:4")[0].props.onOpen();
  h.update({});
  const detail = text(h.html);
  assert.match(detail, /See the listing ↗ It’s sold or unavailable\. It opens on Shopify\./, "a sold row is the asked card");
  assert.doesNotMatch(detail, /doesn’t fit your search|isn’t the card/);
});

test("a set-aside listing with no web link says so instead of linking", () => {
  assert.deepEqual(buyRoute({source: "shopify", url: "http://kanto.example/p/1"}, {section: "excluded", storeCheckout: true}), {kind: "link", label: "Set aside"});
  assert.deepEqual(buyRoute({source: "shopify", url: "https://kanto.example/p/1"}, {section: "sold", storeCheckout: true}), {kind: "link", label: "See listing ↗"});
});

test("the shipping notice waits for a listing the hub can quote, at the asked grade", () => {
  const psa10 = samples.listing("m-psa10"), research = {mode: "synthetic_fixture"};
  const asked = grade => hubHasQuotableOffer([psa10], {research, cardId: samples.cardId, clock: samples.clock, requestedPsaGrade: grade});
  assert.equal(asked(""), true);
  assert.equal(asked("10"), true);
  assert.equal(asked("9"), false, "a PSA 10 listing is set aside in a PSA 9 search and gets no quote");
});

test("its details say why it is set aside and open the listing, never the store checkout", () => {
  const {h, calls} = hub();
  h.find(n => n.type === "button" && n.props["aria-expanded"] === false)[0].props.onClick();
  h.update({});
  rowFor(h, "shopify:1").props.onOpen();
  h.update({});
  const page = text(h.html);
  assert.match(page, /Why it’s set aside The seller’s title names another number and rarity/);
  assert.doesNotMatch(page, /Why this is your card|Store checkout|Check out on the store|Get exact price|Buy&amp;Ship/);
  assert.match(page, /See the listing ↗ It doesn’t fit your search, for the reason above\. It opens on Shopify\./);
  assert.match(page, /See listing on Shopify/);
  // Looking at a listing that isn't the card is no purchase to ask about in Orders.
  // The harness walks host elements only, so the details component is rendered here to reach its link.
  const detail = h.find(n => typeof n.type === "function" && n.type.name === "OfferDetail")[0];
  const walk = (node, out = []) => { if (Array.isArray(node)) node.forEach(c => walk(c, out)); else if (React.isValidElement(node)) { if (node.type === "a" && typeof node.props.onClick === "function") out.push(node); walk(node.props.children, out); } return out; };
  const links = walk(detail.type(detail.props));
  assert.equal(links.length, 1);
  links[0].props.onClick();
  assert.deepEqual(calls, {store: [], outside: []});
  // The asked card still offers the store checkout (and Buy&Ship, which every offer here may use).
  h.find(n => typeof n.props?.onBack === "function")[0].props.onBack();
  h.update({});
  rowFor(h, "shopify:3").props.onOpen();
  h.update({});
  assert.match(text(h.html), /Why this is your card .*Check out on the store ↗ Opens the store’s own checkout with one of this item/);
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
