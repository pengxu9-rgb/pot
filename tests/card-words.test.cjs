"use strict";
// How a card question is read (cardWords.cjs, cardSets.cjs). Card facts are public printing facts.
const test = require("node:test"), assert = require("node:assert/strict");
const {readWords, corrected, askedAgain, rulesOut, searchWords, namesPrinting, namesOne, refines, narrow, withoutGradeOrPrice} = require("../src/lib/pokemon/cardWords.cjs");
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
test("a bare number is the card's only where the message is the card's words and nothing else", () => {
  const number = text => readWords(text).number?.n ?? null, hint = text => searchWords(text).hint;
  for (const text of ["Umbreon VMAX 215", "Umbreon VMAX card 215", "umbreon vmax number 215", "Umbreon VMAX #215 PSA 10 under $900", "the 215 one", "173 please", "ブラッキーVMAXのカード 215"]) assert.match(number(text) || "", /^(?:215|173)$/, text);
  for (const text of ["Umbreon VMAX 95, is that fair?", "show me umbreon vmax 95", "any umbreon vmax 95", "umbreon vmax asking 95", "umbreon vmax 95 PSA 9", "umbreon vmax cheap 95", "umbreon vmax 95 each", "2021 umbreon vmax 95", "3x umbreon vmax 95", "umbreon vmax 95+", "umbreon vmax @95", "umbreon vmax =95", "ブラッキーVMAX 95 ありますか", "想要 ブラッキーVMAX 95"]) {
    assert.equal(number(text), null, text); assert.equal(hint(text), "95", text);
  }
  assert.equal(number("Surfing Pikachu V 8/25"), "8"); assert.equal(number("Surfing Pikachu V by 8/25"), null, "a day");
  for (const text of ["umbreon vmax $95-150", "umbreon vmax 95€", "umbreon vmax 95 or best offer", "umbreon vmax around 95", "umbreon vmax <$95", "umbreon vmax ~95", "umbreon vmax <95", "umbreon vmax psa 9", "umbreon vmax 9.5", "umbreon vmax a 10"]) assert.deepEqual([number(text), hint(text)], [null, null], text);
});
test("a set's own number is read before prices, counts and grades; with money beside it, it is money", () => {
  const sets = text => readWords(text).sets.map(s => s.sets.join());
  for (const text of ["mew ex from 151", "mew ex 151 max $300", "mew ex 151 $300", "mew ex 151 - $300", "mew ex for 151", "mew 151 cards psa 9", "mew ex 151 100-150 usd", "ミュウex 151 3万円以下", "梦幻ex 151 100元"]) assert.deepEqual(sets(text), ["en:SV03.5,ja:SV2A"], text);
  for (const text of ["mew ex $151", "mew ex 151 usd", "mew ex 151€", "mew ex under 151", "mew ex 151 or less", "mew ex $100-151", "mew ex 100 to 151 usd", "mew ex 151円以下", "mew ex 151 max", "mew 151/165", "mew #151"]) assert.deepEqual(sets(text), [], text);
  assert.equal(readWords("mew ex 151 205 cheap").sets.length, 1); assert.deepEqual(readWords("mew ex 151 205 cheap").dropped, ["205"], "the other number may be a price");
  for (const [text, code] of [["charizard base set 2 cards", "en:BASE4"], ["umbreon pop series 5 psa 9", "en:POP5"], ["umbreon pop 5 cards under $40", "en:POP5"], ["pikachu mcdonalds 2021 psa 10", "en:2021SWSH"], ["2021 McDonald's pikachu", "en:2021SWSH"], ["charizard vmax SWSH3.5 74", "en:SWSH3.5"], ["mewtwo SM 3.5 psa 9.5", "en:SM3.5"], ["umbreon ex sv8.5", "en:SV08.5"]]) assert.deepEqual(sets(text), [code], text);
});
test("an answer put right is read without the words that put it right; a no that rules out stays", () => {
  for (const [text, left] of [["japanese instead", "japanese"], ["No, the Japanese one", "the Japanese one"], ["no the second one", "the second one"], ["i'd rather have english", "english"], ["sorry, I meant the first", "the first"], ["switch to 214 please", "214"], ["不对，要日文的", "日文的"], ["还是第二张吧", "第二张"], ["やっぱり日本語版で", "日本語版"], ["いや、2番目", "2番目"], ["no japanese", "no japanese"], ["not the rainbow", "not the rainbow"], ["不要日文", "不要日文"], ["no", "no"]]) assert.equal(corrected(text), left, text);
  assert.equal(askedAgain("Charizard 4/102 1st edition PSA 9", "unlimited"), "Charizard 4/102 PSA 9"); assert.equal(askedAgain("Mew ex 151 205", "199"), "Mew ex 151"); assert.equal(askedAgain("Mew ex 205/165", "japanese"), "Mew ex 205/165");
});
test("a link is never read as part of a card question", () => {
  for (const text of ["Umbreon VMAX 215/203 https://www.ebay.com/itm/1", "https://example.com/a Mew ex 205/165 no raw"]) { assert.equal(namesPrinting(text), false, text); assert.equal(refines(text), null, text); }
});
test("what a message rules out is told from any other no", () => {
  for (const text of ["umbreon vmax but not Evolving Skies", "pikachu ex aside from surging sparks", "no japanese cards of pikachu", "umbreon vmax without the alt art", "charizard ex 151, leave out the english ones", "ブラッキーVMAX 095/069以外", "皮卡丘 不要日文版"]) assert.equal(rulesOut(text), true, text);
  for (const text of ["Umbreon VMAX, not PSA 10", "no rush, umbreon cards", "I don't want to spend much on umbreon", "best charizard", "sell my umbreon vmax 215/203", "Umbreon VMAX 215/203"]) assert.equal(rulesOut(text), false, text);
});
test("an answer names no card of its own; a place in the list or a bare grade is not one", () => {
  for (const text of ["the Japanese one", "English please", "SV2a", "Pokemon Card 151, SV2a", "215/203", "#215", "English, holo", "1st edition", "the VMAX", "日版", "not Japanese"]) assert.ok(refines(text), text);
  for (const text of ["gengar", "2", "10", "yes", "PSA 10", "the second one", "not the SV2a one", "Japanese Umbreon", "thanks"]) assert.equal(refines(text), null, text);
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
test("a number right behind its set's code is the card's, as printed, also beside a grade or a price", () => {
  const read = text => { const {number, dropped, sets, names} = readWords(text); return [number?.n ?? null, sets.map(s => s.words), dropped, names]; };
  assert.deepEqual(read("Charizard UPC SVP 056"), ["056", ["SVP"], [], ["Charizard", "UPC"]]); assert.deepEqual(read("Pikachu SVP085 PSA 10"), ["085", ["SVP"], [], ["Pikachu"]]);
  assert.deepEqual(read("Pikachu van gogh svp-085 psa 10 $700"), ["085", ["svp"], [], ["Pikachu", "van", "gogh"]]); assert.deepEqual(read("Mew ex SV2a 205 psa 10"), ["205", ["SV2a"], [], ["Mew"]]);
  assert.deepEqual(read("Mega Lucario ex MEP 012"), ["012", ["MEP"], [], ["Mega", "Lucario"]]); assert.deepEqual(read("Charizard SWSH262 psa 10")[0], "SWSH262", "this set prints its letters in the number");
  // Not a price, a grade, nor a number further off.
  for (const text of ["Umbreon VMAX SWSH7 $215", "Umbreon VMAX SWSH7 max 215", "Umbreon ex SV8a PSA 10", "Umbreon VMAX SWSH7 95 PSA 10", "SWSH7 Umbreon VMAX 215 PSA 10"]) assert.equal(read(text)[0], null, text);
  assert.deepEqual(read("Umbreon ex SV8a 10")[1], ["SV8a"], "not SV8 and \"a 10\"");
});
test("a grade is refused in the next words, or only asked about", () => {
  const {keptGrade} = require("../src/lib/pokemon/chatGrade.cjs");
  for (const text of ["psa 10? no thanks", "PSA 10? no, too expensive", "PSA 10, nah", "PSA 10 is way too much", "PSA 10 not interested", "PSA10？不要", "PSA10はいらない", "PSA 10，太贵了"]) assert.equal(keptGrade(text), "", text);
  for (const text of ["is a PSA 10 too expensive?", "PSA 10, no rush", "PSA 10, no japanese", "PSA 10 no raw", "PSA 10, no limit"]) assert.equal(keptGrade(text), "10", text);
});
