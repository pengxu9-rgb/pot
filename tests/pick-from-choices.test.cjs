"use strict";
// Short answers about the cards on the page (mobileAgent.cjs pickChoice): art and rarity by what a card's record says
// (rarityMark.cjs), and places in the list as shown. Card facts are public printing facts.
const test = require("node:test"), assert = require("node:assert/strict");
const {pickChoice, NOT_AMONG_SHOWN} = require("../src/lib/pokemon/mobileAgent.cjs");
const {localize} = require("../src/lib/pokemon/replyLanguage.cjs");

const card = (language, set_code, collector_number, name, rarity, variant = "holo") => ({card_id: `${language}:${set_code}:${collector_number}:${variant}`, language, set_code, collector_number, name, rarity, variant});
const MEW = [card("ja", "SV2A", "151/165", "ミュウex", "Double rare"), card("ja", "SV2A", "195/165", "ミュウex", "Ultra Rare"), card("ja", "SV2A", "205/165", "ミュウex", "Special illustration rare"), card("ja", "SV2A", "208/165", "ミュウex", "Mega Hyper Rare"),
  card("en", "SV03.5", "193/165", "Mew ex", "Ultra Rare"), card("en", "SV03.5", "205/165", "Mew ex", "Hyper rare")];
const UMBREON = [card("en", "SWSH7", "188/203", "Umbreon V", "Ultra Rare"), card("en", "SWSH7", "189/203", "Umbreon V", "Ultra Rare"), card("en", "SWSH7", "214/203", "Umbreon VMAX", "Secret Rare", "holo_rainbow"), card("en", "SWSH7", "215/203", "Umbreon VMAX", "Secret Rare"),
  card("ja", "S6A", "094/069", "ブラッキーVMAX", "HR", "unverified_hr"), card("ja", "S6A", "095/069", "ブラッキーVMAX", "HR", "unverified_hr_sa")];
const numbers = (value, cards, options) => { const picked = pickChoice(value, cards, options); return picked && (picked.cards ? picked.cards.map(c => c.collector_number) : "all"); };

test("a mark or a rarity name leaves the cards whose record carries it, the surest first", () => {
  for (const [said, expected] of [["SAR", ["205/165"]], ["special art rare", ["205/165"]], ["UR", ["208/165", "193/165", "205/165"]], ["gold", ["208/165"]], ["the gold one", ["208/165"]], ["SR", ["195/165", "193/165"]], ["double rare", ["151/165"]],
    ["ultra rare", ["195/165", "193/165"]], ["the English hyper rare", ["205/165"]], ["AR", "all"], ["illustration rare", "all"], ["rainbow", "all"]]) assert.deepEqual(numbers(said, MEW), expected, said);
  assert.deepEqual(numbers("UR", [...MEW].reverse()), ["208/165", "205/165", "193/165"], "the card that says UR, before those that may mean it");
  for (const [said, expected] of [["HR", ["094/069", "095/069"]], ["secret rare", ["214/203", "215/203"]], ["rainbow", ["214/203"]], ["レインボーの方", ["214/203"]], ["金色的", "all"]]) assert.deepEqual(numbers(said, UMBREON), expected, said);
});
test("the alternate art is what a record marks; cards that may be one but don't say are named, never picked", () => {
  for (const said of ["alt art", "alternate art please", "Which one is the alt art?", "SAの方", "異圖那張"]) {
    const picked = pickChoice(said, UMBREON);
    assert.deepEqual(picked.cards.map(c => c.collector_number), ["215/203", "095/069"], said);
    assert.equal(picked.said, "Pot’s card data doesn’t say whether these are alternate arts too: Umbreon V 188/203, Umbreon V 189/203.", said);
  }
  assert.equal(pickChoice("alt art", UMBREON.slice(2)).said, "", "a rainbow card says what it is");
  assert.deepEqual(pickChoice("alt art", UMBREON.slice(0, 2)), {cards: null, said: "None of these cards is marked “alt art” in Pot’s card data."});
  assert.deepEqual(pickChoice("full art", UMBREON), {cards: null, said: "None of these cards is marked “full art” in Pot’s card data."});
});
test("a place is the place in the list; a bare number that may be a grade is not one", () => {
  for (const [said, at] of [["the first one", 0], ["1st", 0], ["ok, the second one please", 1], ["third", 2], ["the 6th card", 5], ["the last one", 5], ["第三张", 2], ["第二個", 1], ["三番目", 2], ["2つ目のカード", 1], ["最后一张", 5], ["最初の方", 0]])
    assert.deepEqual(pickChoice(said, MEW).cards, [MEW[at]], said);
  assert.deepEqual(pickChoice("the seventh one", MEW), {cards: null, said: NOT_AMONG_SHOWN});
  for (const said of ["1", "2", "10", "#2", "1st edition", "first edition", "wait a second", "the first Japanese one", "11"]) assert.equal(pickChoice(said, MEW), null, said);
  const twelve = Array.from({length: 12}, (_, i) => card("en", "SV" + i, "101/149", "Eevee", "Common"));
  assert.deepEqual(pickChoice("12", twelve).cards, [twelve[11]], "no grade is above 10"); assert.equal(pickChoice("12", [...twelve.slice(1), card("en", "SM1", "012/149", "Eevee", "Common")]), null, "or a card's own number");
});
test("anything more than that is a question of its own", () => {
  for (const said of ["Umbreon alt art", "not the alt art", "SAR or SR", "gold star", "full art trainer", "hello", "which is better?", "", null, "alt art ".repeat(20)]) assert.equal(pickChoice(said, MEW), null, String(said));
  assert.equal(pickChoice("alt art", []), null);
  assert.equal(pickChoice("the English SAR", MEW.slice(0, 4)), null, "no English card here: the search answers");
  assert.equal(pickChoice("the Japanese SAR", MEW, {whole: false}), null, "a list cut to a page is searched again");
  assert.deepEqual(numbers("the English SAR", MEW), ["193/165", "205/165"], "the English cards, and that none is marked so"); assert.match(pickChoice("the English SAR", MEW).said, /marked “SAR”/);
});
test("what Pot says is in the shopper's language", () => {
  for (const said of [pickChoice("full art", UMBREON).said, pickChoice("alt art", UMBREON).said]) for (const lang of ["zh-Hans", "zh-Hant", "ja"]) {
    const out = localize(said, lang);
    assert.doesNotMatch(out, /None of|doesn’t say/, lang); assert.match(out, /full art|Umbreon V 188\/203, Umbreon V 189\/203/, lang);
  }
});
