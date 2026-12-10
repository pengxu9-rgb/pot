"use strict";
// A Shopify title's rarity word is compared with the printing's rarity, as eBay's filter already did (follow-up to
// step 4, 2026-12-10). Walkthrough 4 (2026-12-09): "Mew ex Hyper Rare … 205/165" was the gold 208/165, not the SAR
// 205/165 the shopper asked for. Before this, a Shopify row with that title stayed under Needs checking.
const test = require("node:test");
const assert = require("node:assert/strict");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {validateCommerceResponse} = require("../src/lib/pokemon/commerceContract.cjs");
const {validateIdentityEvidence} = require("../src/lib/pokemon/listingEvidence.cjs");
const {comparisonAssessment} = require("../src/lib/pokemon/comparisonQuality.cjs");
const {rowLine} = require("../src/lib/pokemon/offerRowText.cjs");
const {listingSemanticBinding} = require("../src/lib/pokemon/bnsChatState.cjs");
const {shopifyProduct} = require("./helpers/journey/offers.cjs");

const NOW = Date.parse("2026-12-10T00:00:00Z");
const card = (language, set_code, collector_number, name, extra = {}) =>
  ({language, set_code, collector_number, name, card_id: [language, set_code, collector_number, "holo"].join(":"), ...extra});
const MEW = card("ja", "SV2A", "205/165", "ミュウex", {set_name: "ポケモンカード151", rarity: "Special illustration rare", en: "Mew ex"});
const UMBREON = card("en", "SWSH7", "189/203", "Umbreon V", {set_name: "Evolving Skies"});
const research = (c, title) => {
  const r = normalizeCatalog({products: [shopifyProduct({title, amount: 10000})]}, c, {now: NOW, cardNames: c.en ? [c.en] : []});
  validateCommerceResponse("research", r);
  return r.offers[0];
};
const section = (c, offer) => comparisonAssessment(offer, c.card_id, NOW).section;

test("a Shopify title naming another rarity of the asked Japanese printing is set aside, with the codes it named", () => {
  const offer = research(MEW, "Mew ex Hyper Rare Gold 205/165 SV2a Japanese PSA 10");
  const e = offer.identity_evidence;
  assert.equal(offer.identity_status, "identity_conflict");
  assert.deepEqual(e.conflicting_fields, ["rarity"]);
  assert.equal(e.claims.rarity, "UR/HR", "Hyper Rare is the gold UR or an English HR");
  assert.equal(e.target.rarity, "SAR");
  assert.equal(section(MEW, offer), "excluded", "with the other printings, as a wrong number is");
  // The bare code counts as well.
  const sr = research(MEW, "Mew ex SR 205/165 SV2a Japanese PSA 10").identity_evidence;
  assert.deepEqual([sr.conflicting_fields, sr.claims.rarity], [["rarity"], "SR"]);
  assert.equal(research(MEW, "Mew ex Shiny Super Rare 205/165 SV2a Japanese PSA 10").identity_evidence.claims.rarity, "SSR");
  // A title naming its own code and another claims the other one only.
  assert.equal(research(MEW, "Mew ex SAR 205/165 SV2a Japanese PSA 10 Super Rare").identity_evidence.claims.rarity, "SR");
});

test("a title naming the printing's own rarity matches it, and one naming none leaves the row's line as it was", () => {
  const own = research(MEW, "Mew ex SAR 205/165 SV2a Japanese PSA 10");
  assert.equal(own.identity_status, "unverified_candidate");
  assert.deepEqual(own.identity_evidence.matched_fields, ["language", "set_code", "collector_number", "rarity"]);
  assert.equal(section(MEW, own), "review");

  const none = research(MEW, "Mew ex 205/165 SV2a Japanese PSA 10");
  assert.ok(none.identity_evidence.missing_fields.includes("rarity"));
  const line = rowLine({offer: none, section: "review", reasons: comparisonAssessment(none, MEW.card_id, NOW).reasons});
  assert.equal(line.text, "Check the finish and edition", "a rarity the title doesn't name is no extra thing to check");
});

test("a card with no rarity code keeps five identity fields", () => {
  const e = research(UMBREON, "Umbreon V 189/203 Evolving Skies Hyper Rare PSA 9").identity_evidence;
  assert.equal(Object.hasOwn(e.claims, "rarity"), false);
  assert.equal(Object.hasOwn(e.target, "rarity"), false);
  assert.equal([...e.matched_fields, ...e.missing_fields, ...e.conflicting_fields].length, 5);
});

test("the history binding of evidence without rarity is unchanged, and a rarity claim is bound", () => {
  const offer = research(MEW, "Mew ex SAR 205/165 SV2a Japanese PSA 10");
  const bound = listingSemanticBinding(offer);
  assert.equal(bound.length, 5);
  assert.deepEqual(bound[4], ["SAR", "SAR"]);
  const {rarity: _c, ...claims} = offer.identity_evidence.claims, {rarity: _t, ...target} = offer.identity_evidence.target;
  const legacy = {...offer, identity_evidence: {...offer.identity_evidence, claims, target,
    matched_fields: offer.identity_evidence.matched_fields.filter(f => f !== "rarity")}};
  validateIdentityEvidence(legacy);
  assert.equal(listingSemanticBinding(legacy).length, 4, "a stored five-field record hashes as before");
  const other = research(MEW, "Mew ex Hyper Rare 205/165 SV2a Japanese PSA 10");
  assert.notDeepEqual(listingSemanticBinding(other)[4], bound[4]);
});

// One bad value per case: each is refused on its own.
test("the evidence contract refuses a rarity outside a Shopify title's evidence or off the rarity table", () => {
  const good = research(MEW, "Mew ex Hyper Rare Gold 205/165 SV2a Japanese PSA 10");
  validateIdentityEvidence(good);
  const variant = change => { const o = structuredClone(good); change(o.identity_evidence, o); return o; };
  const cases = {
    "another basis": variant(e => { e.basis = "exact_listing_structured"; }),
    "an unknown code": variant(e => { e.claims.rarity = "UR/XR"; }),
    "a repeated code": variant(e => { e.claims.rarity = "UR/UR"; }),
    "a target of two codes": variant(e => { e.target.rarity = "SAR/SR"; e.claims.rarity = "UR"; }),
    "a target with no rarity": variant(e => { delete e.target.rarity; }),
    "a claim with no rarity": variant(e => { delete e.claims.rarity; }),
    "rarity in no field list": variant(e => { e.conflicting_fields = []; e.matched_fields = []; }),
    "an English target": variant(e => { e.target.language = "en"; e.claims.language = null; e.missing_fields.push("language"); e.matched_fields = e.matched_fields.filter(f => f !== "language"); }),
    "no target key": variant(e => { delete e.target; }),
  };
  for (const [name, offer] of Object.entries(cases)) assert.throws(() => validateIdentityEvidence(offer), {code: "invalid_commerce_response"}, name);
});

// Review of this change (2026-12-10): each is the asked printing and must stay under Needs checking, not be set aside.
test("rarity words that are the asked printing's own, denied, or not a rarity are no conflict", () => {
  const CHARIZARD = card("ja", "SV4A", "349/190", "リザードンex", {set_name: "シャイニートレジャーex", rarity: "SSR", en: "Charizard ex"});
  const GOLD = card("ja", "SV2A", "208/165", "ミュウex", {set_name: "ポケモンカード151", rarity: "Mega Hyper Rare", en: "Mew ex"});
  for (const [c, title] of [
    [CHARIZARD, "Charizard ex Shiny Super Rare 349/190 SV4a Japanese PSA 10"],
    [GOLD, "Mew ex 208/165 Gold HR SV2a Japanese PSA 10"],
    [GOLD, "Mew ex Gold Hyper Rare HR 208/165 SV2a Japanese PSA 10"],
    [MEW, "Mew ex Special  Art Rare 205/165 SV2a Japanese PSA 10"],
    [MEW, "Mew ex Special-Illustration Rare 205/165 SV2a Japanese PSA 10"],
    [MEW, "Mew ex SAR 205/165 SV2a Japanese PSA 10 - not SR"],
    [MEW, "Mew ex SAR 205/165 SV2a Japanese PSA 10 Ships in 24 HR"],
  ]) {
    const offer = research(c, title);
    assert.deepEqual(offer.identity_evidence.conflicting_fields, [], title);
    assert.equal(section(c, offer), "review", title);
  }
});
