"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const {rarityLabel} = require("../src/lib/pokemon/rarityLabel.cjs");
const {rarityFirst} = require("../src/lib/pokemon/rarityMark.cjs");

// Walkthrough 4 (2026-12-09): Mew ex 195/165 (a Japanese SR) read "Ultra Rare" and the gold 208/165 (UR) "Mega Hyper Rare".
const mew = (n, rarity, extra = {}) => ({card_id: "ja:SV2A:" + n + ":holo", language: "ja", set_code: "SV2A", collector_number: n, rarity, ...extra});

test("Japanese Scarlet & Violet cards show the Japanese rarity code", () => {
  assert.equal(rarityLabel(mew("195/165", "Ultra Rare")), "SR · Super Rare");
  assert.equal(rarityLabel(mew("208/165", "Mega Hyper Rare")), "UR · gold");
  assert.equal(rarityLabel(mew("205/165", "Special illustration rare")), "SAR · Special Art Rare");
  assert.equal(rarityLabel(mew("151/165", "Double rare")), "RR · Double Rare");
  assert.equal(rarityLabel({card_id: "ja:SV4A:349/190:holo", set_code: "SV4a", rarity: "Illustration rare"}), "AR · Art Rare", "language from the card id");
});

test("other sets, languages and unknown names show the stored rarity; none reads unreported", () => {
  assert.equal(rarityLabel(mew("110/076", "Mega Hyper Rare", {set_code: "M6", card_id: "ja:M6:110/076:holo"})), "Mega Hyper Rare", "a Mega-era set");
  assert.equal(rarityLabel(mew("195/165", "Ultra Rare", {language: "en", card_id: "en:SV2A:195/165:holo"})), "Ultra Rare");
  assert.equal(rarityLabel(mew("1/165", "Common")), "Common");
  assert.equal(rarityLabel(mew("1/165", "None")), "Rarity unreported");
  assert.equal(rarityLabel(mew("1/165", null)), "Rarity unreported");
});

test("SR, UR and SAR marks order Japanese Scarlet & Violet cards by the code shown", () => {
  const cards = [mew("205/165", "Special illustration rare"), mew("195/165", "Ultra Rare"), mew("208/165", "Mega Hyper Rare")];
  assert.deepEqual(rarityFirst(cards, "Mew ex SR").map(c => c.collector_number)[0], "195/165");
  assert.deepEqual(rarityFirst(cards, "Mew ex UR").map(c => c.collector_number)[0], "208/165", "UR is the gold card only");
  assert.deepEqual(rarityFirst(cards, "Mew ex SAR").map(c => c.collector_number)[0], "205/165");
  // The chat's cards are walked in tests/shopper-journeys.test.cjs (walkthroughs 3–6); the card explorer is not yet.
  const src = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/ShopperResearch.tsx"), "utf8");
  assert.match(src, /rarityLabel\(card\)/);
  assert.doesNotMatch(src, /<small>\{card\.rarity\}<\/small>|card\.rarity!=="None"\?card\.rarity/);
});

// Architecture review 2026-12-09, step 3: the label, the mark order and eBay's title check had three rarity tables, and
// only eBay's read a stored "Super Rare" as SR. One table now: each reader names the same tier for the same card.
test("one rarity table: a stored name reads as the same tier in the label, the mark order and eBay's title check", () => {
  const {printingSearch, matchesPrinting} = require("../src/lib/pokemon/ebayPrintingMatch.cjs");
  const {japaneseCode} = require("../src/lib/pokemon/rarityTiers.cjs");
  const stored = {"Special illustration rare": "SAR", "Illustration rare": "AR", "Super Rare": "SR", "Ultra Rare": "SR", "Mega Hyper Rare": "UR", "Double rare": "RR"};
  for (const [name, code] of Object.entries(stored)) {
    const card = {...mew("195/165", name), name: "Mew ex", set_name: "Pokémon Card 151"};
    assert.equal(japaneseCode(name), code, name);
    assert.equal(rarityLabel(card).split(" · ")[0], code, name + " label");
    const others = [mew("001/165", "Common"), mew("100/165", "Rare")];
    assert.equal(rarityFirst([...others, card], "Mew ex " + code)[0], card, name + " goes first for its mark");
    const search = printingSearch(card, "");
    assert.equal(matchesPrinting(search, `Mew ex ${code} 195/165 SV2a Japanese`), true, name + ": a title naming its own code");
    const wrong = code === "SAR" ? "SR" : "SAR";
    assert.equal(matchesPrinting(search, `Mew ex ${wrong} 195/165 SV2a Japanese`), false, name + ": a title naming another tier");
  }
});
