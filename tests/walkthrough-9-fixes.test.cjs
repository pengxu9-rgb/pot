"use strict";
// Walkthrough 9 (2026-12-09, live on walk8-48108e9b25ad): "Giratina V alt art Lost Origin PSA 10 under $800", then
// "Which one is the alt art?"; and a reload of an Umbreon chat. Behaviour tests on the real functions.
const test = require("node:test"), assert = require("node:assert/strict");
const {altArtAnswer, chatPriceCap} = require("../src/lib/pokemon/mobileAgent.cjs");
const s = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {cardHubOffers} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {card, now, product} = require("./shopifyCatalogSamples.cjs");

const c = (name, number, rarity, variant, set = "SWSH11") =>
  ({card_id: `en:${set}:${number}:${variant}`, name, collector_number: number, rarity, variant, set_code: set, language: "en"});
const GIRATINA = [c("Giratina V", "130/196", "Holo Rare V", "holo"), c("Giratina V", "185/196", "Ultra Rare", "holo"),
  c("Giratina V", "186/196", "Ultra Rare", "holo"), c("Giratina VSTAR", "201/196", "Secret Rare", "holo_rainbow"),
  c("Giratina VSTAR", "212/196", "Secret Rare", "holo_gold")];
const UMBREON = [c("Umbreon V", "188/203", "Ultra Rare", "holo", "SWSH7"), c("Umbreon V", "189/203", "Ultra Rare", "holo", "SWSH7"),
  c("Umbreon VMAX", "215/203", "Secret Rare", "holo", "SWSH7"), c("Umbreon VMAX", "214/203", "Secret Rare", "holo_rainbow", "SWSH7")];

test("\"which one is the alt art?\" is answered from the cards shown, saying what the data does not mark", () => {
  assert.equal(altArtAnswer("Which one is the alt art?", GIRATINA),
    "Pot’s card data doesn’t mark which of these is an alternate art: Giratina V 185/196 and Giratina V 186/196 are both listed as “Ultra Rare”. " +
    "Compare the reference art on each card, or open Compare buying options: sellers’ titles often say “Alt Art”.");
  const umbreon = altArtAnswer("which is the alternate art", UMBREON);
  assert.match(umbreon, /^The alternate art here is Umbreon VMAX 215\/203\. /);
  assert.match(umbreon, /which of the others is an alternate art: Umbreon V 188\/203 and Umbreon V 189\/203 are both/);
  assert.doesNotMatch(umbreon, /214\/203/, "a rainbow printing is never the unmarked alt art");
  assert.match(altArtAnswer("Is there an alt art?", [c("Pikachu", "025/165", "Common", "normal", "SV3pt5")]),
    /^Pot’s card data doesn’t mark an alternate art among these cards\./);
});

test("only a question about the alt art is answered here; anything else still goes to the catalog", () => {
  for (const text of ["alt art please", "Which is the alt art 186?", "Giratina V alt art Lost Origin PSA 10", "Which one is cheaper?"])
    assert.equal(altArtAnswer(text, GIRATINA), null, text);
  assert.equal(altArtAnswer("Which one is the alt art?", []), null, "no cards shown");
});

test("a reloaded chat reads its typed price limit back from its own messages", () => {
  const user = text => ({role: "user", text}), pot = text => ({role: "assistant", text});
  assert.deepEqual(chatPriceCap([user("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500"), pot("Here are 6 source-backed options…"),
    user("That's too much. What about the Umbreon V 189/203?")]), {minor: 150000, currency: "USD"});
  assert.deepEqual(chatPriceCap([user("Gengar under $300"), user("actually up to $450")]), {minor: 45000, currency: "USD"}, "the latest wins");
  assert.equal(chatPriceCap([user("Gengar under $300"), pot("I’ve updated your preferences. Your saved cards stay in place.")]), null,
    "applied preferences replace it, as in an open chat");
  assert.equal(chatPriceCap([user("Gengar"), pot("under $300")]), null, "only the shopper's own words");
  assert.equal(chatPriceCap(undefined), null);
});

test("a listing to check whose text names no grade says so when a grade was asked for", () => {
  const ungraded = product({id: "9"});
  ungraded.title = "Synthetic Japanese Charizard ex SV4a 349/190";
  for (const v of ungraded.variants) v.title = ungraded.title;
  const research = s.normalizeCatalog({products: [ungraded, product({id: "2", amount: 20000})]}, card, {now});
  const rows = grade => cardHubOffers(research.offers, {cardId: card.card_id, clock: now, requestedPsaGrade: grade}).check;
  const noGrade = rows("10").find(r => r.offer.title === ungraded.title);
  assert.ok(noGrade, "it stays to check: it may still be a slab");
  assert.match(noGrade.match.text, / · the seller’s text names no grade$/);
  const slab = rows("10").find(r => r.offer.title !== ungraded.title);
  assert.ok(slab && !/names no grade/.test(slab.match.text), "a listing naming PSA 10 says nothing of the kind");
  assert.ok(!/names no grade/.test(rows("").find(r => r.offer.title === ungraded.title).match.text), "no grade asked: no note");
});
