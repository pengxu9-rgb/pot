"use strict";
// One title reader (titleClaims.cjs) for Shopify rows and the eBay printing filter. Step 4 of the 2026-12-09 review:
// on the same 68 walkthrough titles the two old readers disagreed on 28 (2026-12-10).
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../src/lib/pokemon/titleClaims.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {printingSearch, matchesPrinting} = require("../src/lib/pokemon/ebayPrintingMatch.cjs");
const {ebayHubOffers} = require("../src/lib/pokemon/ebayHubOffers.cjs");
const {shopifyProduct} = require("./helpers/journey/offers.cjs");

const card = (language, set_code, collector_number, name, extra = {}) =>
  ({language, set_code, collector_number, name, card_id: [language, set_code, collector_number, extra.finish || "holo"].join(":"), ...extra});
const PIKACHU = card("ja", "SV4A", "236/190", "ピカチュウ", {set_name: "シャイニートレジャーex", rarity: "S", en: "Pikachu"});
const MEW = card("ja", "SV2A", "205/165", "ミュウex", {set_name: "ポケモンカード151", rarity: "Special illustration rare", en: "Mew ex"});
const UMBREON = card("en", "SWSH7", "189/203", "Umbreon V", {set_name: "Evolving Skies"});
const GIRATINA = card("en", "SWSH11", "186/196", "Giratina V", {set_name: "Lost Origin"});
const DARK = card("en", "BASE5", "021/082", "Dark Charizard", {set_name: "Team Rocket", finish: "normal"});

// Walkthrough titles (3–9, 2026-12-08/09) and the eBay filter's own cases, with what each field reads for the card.
// Fields left out read nothing either way.
const CORPUS = [
  [PIKACHU, "Pikachu 236/190 Shiny Treasure ex Japanese", {language: "match", set_code: "match", collector_number: "match"}],
  [PIKACHU, "ピカチュウ ＳＶ４ａ ＃０２３６／０１９０ 日本語", {language: "match", set_code: "match", collector_number: "match"}],
  [PIKACHU, "Pikachu #236 SV4a 236/190 PSA Cert #99999999 Japanese", {language: "match", set_code: "match", collector_number: "match"}],
  [PIKACHU, "Pikachu M6a 236/190 Japanese", {language: "match", set_code: "conflict", collector_number: "match"}],
  [PIKACHU, "Pikachu SV4a M6a 236/190", {set_code: "conflict", collector_number: "match"}],
  [PIKACHU, "Pikachu SV4a 236/190 #036", {set_code: "match", collector_number: "unclear"}],
  [PIKACHU, "Pikachu SV4a 236/190 PSA 10 #105988558", {set_code: "match", collector_number: "match"}],
  [PIKACHU, "Pikachu Shiny Treasure ex 236/190 & 036/103", {set_code: "match", collector_number: "unclear"}],
  [PIKACHU, "Pikachu SV4a 236/190 Japanese/Korean", {language: "conflict", set_code: "match", collector_number: "match"}],
  [PIKACHU, "Pikachu SV4a 236/190 Chinese", {language: "conflict", set_code: "match", collector_number: "match"}],
  [PIKACHU, "Pikachu Shiny Treasure ex 236/190 Not Japanese", {language: "negated", set_code: "match", collector_number: "match"}],
  [PIKACHU, "Pikachu SV4a 236/190 Master Ball mirror", {set_code: "match", collector_number: "match", finish: "conflict"}],
  [PIKACHU, "Pikachu Sv4a 236/190 Non-Holo", {set_code: "match", collector_number: "match", finish: "conflict"}],
  [PIKACHU, "Pikachu SV4a 236/190 1st Edition", {set_code: "match", collector_number: "match", finish: "conflict", edition: "conflict"}],
  [PIKACHU, "Pikachu SV4a 236/190 SAR", {set_code: "match", collector_number: "match", rarity: "conflict"}],
  [MEW, "Mew ex SAR 205/165 SV2a Japanese PSA 10", {language: "match", set_code: "match", collector_number: "match", rarity: "match"}],
  [MEW, "Mew ex Hyper Rare Gold 205/165 SV2a Japanese PSA 10", {language: "match", set_code: "match", collector_number: "match", rarity: "conflict"}],
  [MEW, "Mew ex SAR 205/165 Pokemon Card 151 Japanese PSA 10", {language: "match", set_code: "match", collector_number: "match", rarity: "match"}],
  [MEW, "Mew ex SAR 205/165 Pokémon Card 151 Japanese PSA 10", {language: "match", set_code: "match", collector_number: "match", rarity: "match"}],
  [MEW, "PSA10 Mew ex SAR Japanese Graded Card", {language: "match", rarity: "match"}],
  [UMBREON, "Umbreon V 189/203 Evolving Skies Full Art PSA 9", {set_code: "match", collector_number: "match"}],
  [UMBREON, "Umbreon V 189/203 SWSH11 PSA 9", {set_code: "conflict", collector_number: "match"}],
  [UMBREON, "Umbreon V - 2021 Pokémon Sword & Shield #094 - PSA 9 (PSA-0021)", {collector_number: "conflict"}],
  [UMBREON, "Umbreon V SWSH203 PSA 9 Promo V Heroes Tin Pokémon Card 2022 Single Strike Holo", {set_code: "conflict", finish: "match"}],
  [UMBREON, "Umbreon V #SWSH203 Promo PSA 9", {set_code: "conflict", collector_number: "conflict"}],
  [UMBREON, "Umbreon V 189/203 #189 PSA 9", {collector_number: "match"}],
  [UMBREON, "Umbreon V #189 PSA 9", {}],
  [UMBREON, "Umbreon V 189/203 Evolving Skies No Reserve", {set_code: "match", collector_number: "match"}],
  [UMBREON, "Umbreon V SWSH 189/203 Evolving Skies", {set_code: "match", collector_number: "match"}],
  [UMBREON, "Umbreon V PSA 189/203 Evolving Skies", {set_code: "match", collector_number: "match"}],
  [UMBREON, "Umbreon V 189/203 PSA 10 / PSA 9", {collector_number: "match"}],
  [UMBREON, "Umbreon V 189/203 BGS 9.5/10", {collector_number: "match"}],
  [UMBREON, "Umbreon V 189/203 Evolving Skies Korean PSA 9", {language: "conflict", set_code: "match", collector_number: "match"}],
  [GIRATINA, "Giratina V 186/196 Lost Origin Alt Art PSA 10", {set_code: "match", collector_number: "match"}],
  [GIRATINA, "Giratina V 186/196 Lost Origin Reverse Holo PSA 10", {set_code: "match", collector_number: "match", finish: "conflict"}],
  [GIRATINA, "Giratina V 186/196 Lost Origin Holo PSA 10", {set_code: "match", collector_number: "match", finish: "match"}],
  [DARK, "Dark Charizard 21/82 Team Rocket Unlimited Non-Holo Pokémon TCG", {set_code: "match", collector_number: "match", finish: "match"}],
  [DARK, "Dark Charizard Team Rocket 21/82 Holo 1st Edition", {set_code: "match", collector_number: "match", finish: "conflict"}],
  [DARK, "Dark Charizard 4/82 Holo Team Rocket (English)", {language: "match", set_code: "match", collector_number: "conflict", finish: "conflict"}],
];
const FIELDS = ["language", "set_code", "collector_number", "finish", "edition", "rarity"];
const read = (c, title) => T.compareTitle(T.readTitle(title), T.printingTarget(c));
const shopify = (c, title) => normalizeCatalog({products: [shopifyProduct({title, amount: 10000})]}, c,
  {now: Date.parse("2026-12-10T00:00:00Z"), cardNames: c.en ? [c.en] : []}).offers[0];

test("each walkthrough title reads as its fields say", () => {
  for (const [c, title, expected] of CORPUS) {
    const fields = read(c, title);
    assert.deepEqual(Object.fromEntries(FIELDS.filter(f => fields[f].status).map(f => [f, fields[f].status])), expected, title);
  }
});

test("the eBay filter keeps a listing only when the reader finds this set and number and nothing else", () => {
  for (const [c, title] of CORPUS) {
    const fields = read(c, title);
    const clean = FIELDS.every(f => !["conflict", "negated", "unclear"].includes(fields[f].status));
    const named = fields.set_code.status === "match" && fields.collector_number.status === "match";
    const kept = matchesPrinting(printingSearch(c), title);
    if (!clean || !named) assert.equal(kept, false, title);
  }
  // Every clean, named title of the card itself is kept.
  for (const [c, title] of [[PIKACHU, "Pikachu 236/190 Shiny Treasure ex Japanese"], [MEW, "Mew ex SAR 205/165 Pokemon Card 151 Japanese PSA 10"],
    [UMBREON, "Umbreon V 189/203 Evolving Skies Full Art PSA 9"], [GIRATINA, "Giratina V 186/196 Lost Origin Holo PSA 10"],
    [PIKACHU, "Pikachu SV4a 236/190 PSA 10 #105988558"], [UMBREON, "Umbreon V 189/203 Evolving Skies No Reserve"],
    [UMBREON, "Umbreon V SWSH 189/203 Evolving Skies"], [UMBREON, "Umbreon V PSA 189/203 Evolving Skies"]])
    assert.equal(matchesPrinting(printingSearch(c), title), true, title);
});

test("a Shopify row is set aside for every identity field the reader finds another value for, and matches only what it reads", () => {
  const identity = ["language", "set_code", "collector_number", "finish", "rarity"];
  for (const [c, title] of CORPUS) {
    const fields = read(c, title), offer = shopify(c, title);
    if (!offer) {
      assert.equal(title, "Pikachu Shiny Treasure ex 236/190 & 036/103", "only the two-card title makes no row");
      continue;
    }
    const e = offer.identity_evidence;
    for (const f of identity) {
      if (fields[f].status !== "match") assert.ok(!e.matched_fields.includes(f), `${title}: ${f} not matched`);
      // "Chinese" with no script, a "1st Edition", "stamped" or a promo number "SWSH203" have no value in the identity
      // record; the row still asks (and "#SWSH203" is set aside by its set).
      const recordable = !(f === "language" && fields[f].claim === "zh") && !(f === "finish" && ["1st_edition", "unlimited", "both editions", "stamp", "shadowless"].includes(fields[f].claim)) &&
        !(f === "collector_number" && !/^[A-Z]?[0-9]{1,4}[A-Z]?(?:\/[A-Z]?[0-9]{1,4}[A-Z]?)?$/.test(fields[f].claim));
      if (fields[f].status === "conflict" && recordable) {
        assert.ok(e.conflicting_fields.includes(f), `${title}: ${f} conflicts`);
        assert.equal(offer.identity_status, "identity_conflict", title);
      }
    }
  }
});

test("Shopify now sees what only eBay used to: another set family, a second set, Korean, a reverse holo, a release name", () => {
  const umbreon = title => shopify(UMBREON, title).identity_evidence;
  assert.deepEqual(umbreon("Umbreon V 189/203 SWSH11 PSA 9").conflicting_fields, ["set_code"]);
  assert.equal(umbreon("Umbreon V 189/203 SWSH11 PSA 9").claims.set_code, "SWSH11");
  assert.deepEqual(umbreon("Umbreon V 189/203 Evolving Skies Korean PSA 9").conflicting_fields, ["language"]);
  assert.equal(umbreon("Umbreon V 189/203 Evolving Skies Korean PSA 9").claims.language, "ko");
  assert.deepEqual(umbreon("Umbreon V 189/203 Evolving Skies Full Art PSA 9").matched_fields, ["set_code", "collector_number"], "the release name names the set");
  const giratina = shopify(GIRATINA, "Giratina V 186/196 Lost Origin Reverse Holo PSA 10").identity_evidence;
  assert.deepEqual([giratina.conflicting_fields, giratina.claims.finish], [["finish"], "reverse"]);
  assert.deepEqual(shopify(GIRATINA, "Giratina V 186/196 Lost Origin Holo PSA 10").identity_evidence.matched_fields, ["set_code", "collector_number", "finish"]);
  assert.deepEqual(shopify(PIKACHU, "Pikachu SV4a M6a 236/190 Japanese").identity_evidence.conflicting_fields, ["set_code"]);
  assert.deepEqual(umbreon("Umbreon V #SWSH203 Promo PSA 9").conflicting_fields, ["set_code"], "a promo written with #");
  assert.deepEqual(umbreon("Umbreon V 189/203 Evolving Skies No Reserve").matched_fields, ["set_code", "collector_number"], "a word after \"no\" is no number");
});

test("a grade with its label word is the grade, on Shopify rows, the eBay filter and the hub's eBay rows", () => {
  for (const title of ["Umbreon V 189/203 Evolving Skies PSA GEM MINT 10", "Umbreon V 189/203 Evolving Skies PSA Gem-Mt 10", "Umbreon V 189/203 Evolving Skies PSA Mint 9"]) {
    const value = /9$/.test(title) ? "9" : "10";
    assert.deepEqual([T.gradeClaim(title).company, T.gradeClaim(title).value, T.gradeClaim(title).kind], ["PSA", value, "slab"], title);
    assert.deepEqual([shopify(UMBREON, title).grade.company, shopify(UMBREON, title).grade.value], ["PSA", value], title);
    assert.equal(matchesPrinting(printingSearch(UMBREON, value), title), true, title);
    const [row] = ebayHubOffers({mode: "live", observedAt: "2026-12-10T00:00:00.000Z", offers: [{title, priceMinor: 10000, url: "https://www.ebay.com/itm/100000000001"}]}, {card_id: UMBREON.card_id, name: "Umbreon V"});
    assert.deepEqual(row.grade, {kind: "slab", company: "PSA", value, certificate_verified: false}, title);
  }
  assert.equal(T.gradeClaim("PSA GEM MINT 10 or BGS 9.5").kind, "unknown", "two grades stay unclear");
});

test("a title's Latin accents go, a katakana sound mark stays", () => {
  assert.equal(T.titleText("Pokémon Flabébé"), "Pokemon Flabebe");
  assert.equal(T.titleText("ピカチュウ ポケモンカード ゲンガー"), "ピカチュウ ポケモンカード ゲンガー");
  assert.deepEqual(T.setNames(MEW), ["ポケモンカード151", "Scarlet & Violet 151", "Pokemon Card 151"]);
});
