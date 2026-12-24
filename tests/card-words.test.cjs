"use strict";
// How a card question is read (cardWords.cjs, cardSets.cjs). Card facts are public printing facts.
const test = require("node:test"), assert = require("node:assert/strict");
const {readWords, namesPrinting, namesOne, refines, narrow, withoutGradeOrPrice} = require("../src/lib/pokemon/cardWords.cjs");
const {setsNamed} = require("../src/lib/pokemon/cardSets.cjs");
const {lastCatalogTurn} = require("../src/lib/pokemon/mobileAgent.cjs");

const read = text => { const w = readWords(text); return [w.names.join(" "), w.type, w.number && w.number.n + (w.number.total ? "/" + w.number.total : ""), w.language, w.sets.flatMap(s => s.sets).join(" ")].map(v => v || "-").join(" | "); };

test("name, card type, number, language and set are read out of a shopper's sentence", () => {
  for (const [text, expected] of [
    ["Umbreon VMAX 215/203 Evolving Skies PSA 10", "Umbreon | vmax | 215/203 | - | en:SWSH7"],
    ["how much is an umbreon v max 215/203 psa 9?", "umbreon | vmax | 215/203 | - | -"],
    ["Japanese Mew ex 205/165 PSA 10 under $400", "Mew | ex | 205/165 | ja | -"],
    ["I want to buy Mew ex 205/165 in PSA 10, budget $400", "Mew | ex | 205/165 | - | -"],
    ["New question: Mew ex SV2a 205/165 PSA 10 under $400", "Mew | ex | 205/165 | - | ja:SV2A"],
    ["¥50,000以下 ブラッキーVMAX 095/069 PSA10", "ブラッキー | vmax | 095/069 | - | -"], ["ブラッキーVMAX095/069", "ブラッキー | vmax | 095/069 | - | -"],
    ["Charizard ex #199 151", "Charizard | ex | 199 | - | en:SV03.5 ja:SV2A"], ["Umbreon VMAX TG23/TG30", "Umbreon | vmax | TG23/TG30 | - | -"],
    ["Pikachu 161/SV-P", "Pikachu | - | 161/SV-P | - | -"], ["Lillie's Clefairy ex 184/159", "Lillie's Clefairy | ex | 184/159 | - | -"],
    ["リーリエのピッピex 126/100", "リーリエのピッピ | ex | 126/100 | - | -"], ["Solid Rage EX10 092/115", "Solid Rage EX10 | - | 092/115 | - | -"], ["バオッキーV VSTARユニバース", "バオッキー | v | - | - | ja:S12A"], ["ピッピ シャイニースターV", "ピッピ | - | - | - | ja:S4A"], ["ピカチュウの 173/165 いくら", "ピカチュウ | - | 173/165 | - | -"],
    ["Umbreon ex PRE 161/131", "Umbreon | ex | 161/131 | - | en:SV08.5"], ["MEW ex 205/165", "MEW | ex | 205/165 | - | -"],
  ]) assert.equal(read(text), expected, text);
});
test("a grade or a price is never read as a card's number, nor a number as a grade or a price", () => {
  for (const text of ["Umbreon VMAX PSA 10", "Umbreon VMAX PSA 9/10", "Umbreon VMAX PSA 9 or 10", "Umbreon VMAX BGS 9.5 or PSA 10", "Umbreon VMAX graded 10", "Umbreon VMAX gem mint 10", "Umbreon VMAX under 400", "Umbreon VMAX $400 max",
    "Umbreon VMAX up to 1,500 usd", "Umbreon VMAX 5万円以下", "Umbreon VMAX budget 900"]) assert.equal(readWords(text).number, null, text);
  assert.equal(readWords("Umbreon VMAX PSA 10 215/203").number.n, "215"); assert.equal(readWords("what about 215").number.n, "215");
  assert.equal(withoutGradeOrPrice("Japanese Mew ex 205/165 PSA 10 under $400"), "Japanese Mew ex 205/165");
});
test("sets are named in words, by English names of Japanese sets, and never out of a card's own name or number", () => {
  const sets = text => setsNamed(text).named.flatMap(n => n.sets).join(" ");
  for (const [text, expected] of [["Pokemon 151", "en:SV03.5 ja:SV2A"], ["Pokémon Card 151", "en:SV03.5 ja:SV2A"], ["Eevee Heroes", "ja:S6A"], ["prismatic evolutions", "en:SV08.5"], ["Scarlet and Violet", "en:SV01"],
    ["Champions Path", "en:SWSH3.5"], ["Base Set 2", "en:BASE4"], ["Lost Origin", "en:SWSH11 en:SWSH11TG"],
    ["Mew 151/165", ""], ["Mew #151", ""], ["Team Rocket's Mewtwo ex", ""], ["PRE", ""], ["Umbreon", ""]]) assert.equal(sets(text), expected, text);
  assert.equal(setsNamed("Umbreon PRE", {letters: true}).named[0].sets[0], "en:SV08.5");
});
test("only a question naming a printing by number, set or type is searched for before the catalog agent is asked", () => {
  for (const text of ["Umbreon VMAX 215/203", "215/203", "umbreon vmax", "Charizard 151", "Umbreon VMAX #215", "Shining Mew", "Pikachu with Grey Felt Hat", "Pikachu SWSH020", "Umbreon VMAX PSA 9 or 10"]) assert.equal(namesPrinting(text), true, text);
  for (const text of ["gengar", "Recommend Umbreon cards", "PSA 10", "hello", "cute Eevee cards", "find binder ideas", "Umbreon VMAX 215/203 or 214/203", "not the Umbreon VMAX 215/203", "compare Umbreon VMAX and Rayquaza VMAX",
    "Inspect catalog record en:SWSH7:215/203:holo", "https://example.com/Umbreon-VMAX-215/203", "Umbreon VMAX 215/203 " + "x".repeat(200), "", null]) assert.equal(namesPrinting(text), false, String(text));
  assert.equal(namesOne("Pikachu 215/203"), true); assert.equal(namesOne("215/203"), false); assert.equal(namesOne("Pikachu V"), false);
});
test("an answer names no card of its own; a place in the list or a bare grade is not one", () => {
  for (const text of ["the Japanese one", "English please", "SV2a", "Pokemon Card 151, SV2a", "215/203", "#215", "English, holo", "1st edition", "the VMAX", "日版"]) assert.ok(refines(text), text);
  for (const text of ["gengar", "2", "10", "yes", "PSA 10", "the second one", "not Japanese", "Japanese Umbreon", "thanks"]) assert.equal(refines(text), null, text);
});
test("narrowing keeps the cards that carry every word of the answer", () => {
  const card = (language, set_code, collector_number, variant, name) => ({language, set_code, collector_number, variant, name});
  const cards = [card("en", "SV03.5", "205/165", "holo", "Mew ex"), card("ja", "SV2A", "205/165", "holo", "ミュウex"), card("en", "BASE1", "002/102", "holo_unlimited", "Blastoise"), card("en", "BASE1", "002/102", "holo_shadowless_1st_edition", "Blastoise")];
  const kept = text => narrow(cards, refines(text)).map(c => cards.indexOf(c));
  assert.deepEqual(kept("Japanese"), [1]); assert.deepEqual(kept("Pokemon 151"), [0, 1]); assert.deepEqual(kept("Pokemon 151, SV2a"), [1]); 
  assert.deepEqual(narrow([card("en", "SM10", "195/214", "holo", "Dedenne GX"), card("ja", "SM10", "101/095", "holo", "デデンネGX")], refines("Unbroken Bonds, SM10")).map(c => c.language), ["en"], "both words hold"); assert.deepEqual(kept("2/102"), [2, 3]);
  assert.deepEqual(narrow([card("en", "SWSH6", "075/198", "holo", "Calyrex")], refines("the ex")), [], "a name that ends in ex is not an ex card");
  assert.deepEqual(kept("1st edition"), [3]); assert.deepEqual(kept("SV9"), []); assert.deepEqual(kept("reverse holo"), []); assert.deepEqual(kept("English, reverse holo"), [], "every word, the finish too");
});
test("the chat's last question to the catalog leaves out seller checks, page answers and failed turns", () => {
  const user = (text, more) => ({role: "user", text, ...more}), pot = (cards, more) => ({role: "assistant", status: "accepted", cards, ...more});
  assert.equal(lastCatalogTurn([]), null); assert.equal(lastCatalogTurn(null), null);
  assert.deepEqual(lastCatalogTurn([user("first"), pot([1]), user("Mew ex 205/165"), pot([]), user("PSA 9", {local: "grade"}), pot([], {local: "grade"}), {role: "assistant", status: "accepted", commerce: {}}, user("later"), {role: "assistant", status: "failed"}]), {text: "Mew ex 205/165", cards: []});
});
