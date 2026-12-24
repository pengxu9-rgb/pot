"use strict";
// Pot's catalog reader finds the printings a question names (liveCatalog.cjs search, cardQuestion.cjs), against a
// catalog service that keeps the real one's rules (journey/catalog.cjs catalogPage).
const test = require("node:test"), assert = require("node:assert/strict");
const {createLiveCatalog} = require("../src/lib/pokemon/liveCatalog.cjs");
const {oneSlip} = require("../src/lib/pokemon/cardQuestion.cjs");
const {printing, catalogPage} = require("./helpers/journey/catalog.cjs");

const PRINTINGS = [
  printing("en", "SWSH7", "Evolving Skies", "095/203", "Umbreon VMAX", "Holo Rare VMAX"), printing("en", "SWSH7", "Evolving Skies", "215/203", "Umbreon VMAX", "Secret Rare"),
  printing("en", "SWSH7", "Evolving Skies", "189/203", "Umbreon V", "Ultra Rare"), printing("ja", "S6A", "イーブイヒーローズ", "095/069", "ブラッキーVMAX", "HR", "unverified_hr_sa"),
  printing("en", "SV03.5", "151", "205/165", "Mew ex", "Hyper rare"), printing("ja", "SV2A", "ポケモンカード151", "205/165", "ミュウex", "Special illustration rare"),
  printing("en", "SV03.5", "151", "150/165", "Mewtwo", "Rare"), printing("en", "SWSH9TG", "Brilliant Stars Trainer Gallery", "TG23/0030", "Umbreon VMAX", "Ultra Rare"), printing("en", "SWSH10TG", "Astral Radiance Trainer Gallery", "TG23/0030", "Garchomp V", "Ultra Rare"),
  printing("ja", "S10P", "スペースジャグラー", "084/067", "カイ", "SR"), {...printing("ja", "SMP", "サン＆ムーン プロモカード", "397/SM-P", "がんばリーリエ", "Promo"), also: "Extra Battle Day Lillie"},
  printing("ja", "SV9", "バトルパートナーズ", "126/100", "リーリエのピッピex", "SAR"), printing("ja", "SV4A", "シャイニートレジャーex", "178/190", "博士の研究", "Uncommon"), printing("ja", "M2A", "MEGAドリームex", "230/193", "メガゲンガーex", "SAR"), printing("en", "XY2", "Flashfire", "069/106", "M Charizard EX", "Ultra Rare", "standard"), printing("ja", "SM10", "ダブルブレイズ", "101/095", "デデンネGX", "SR"),
  printing("en", "SM10", "Unbroken Bonds", "195/214", "Dedenne GX", "Ultra Rare"), printing("en", "BASE1", "Base Set", "002/102", "Blastoise", "Rare", "holo_unlimited"), printing("en", "SM9", "Team Up", "170/181", "Latias & Latios GX", "Ultra Rare"), printing("en", "SV10", "Destined Rivals", "231/182", "Team Rocket's Mewtwo ex", "Special illustration rare"),
  printing("en", "SWSHP", "SWSH Black Star Promos", "SWSH020/0000307", "Pikachu", "Promo"), printing("en", "SM3.5", "Shining Legends", "040/073", "Shining Mew", "Ultra Rare"),
  printing("en", "SM1", "Sun & Moon", "120/149", "Hau", "Uncommon"), {...printing("ja", "SM10", "ダブルブレイズ", "032/095", "ハウ", "Uncommon"), also: "Hau"},
  printing("en", "POP8", "POP Series 8", "015/017", "Piplup", "Common"), printing("en", "DP5", "Majestic Dawn", "008/100", "Piplup", "Rare"), printing("en", "EX10", "Unseen Forces", "092/115", "Solid Rage", "Uncommon"), printing("ja", "S12A", "VSTARユニバース", "020/172", "バオッキーV", "Double rare"),
  printing("en", "BASE5", "Team Rocket", "004/082", "Dark Charizard", "Rare"), printing("en", "SWSH3", "Darkness Ablaze", "019/189", "Charizard V", "Holo Rare V"),
];
async function search(q, more = {}, printings = PRINTINGS) {
  const reads = [];
  const reader = createLiveCatalog({baseUrl: "https://pokemon-commerce-index-test.us-west1.run.app", getIdToken: async () => "test",
    fetchImpl: async url => { const p = new URL(url).searchParams; reads.push(p.get("q")); return Response.json(catalogPage(printings, {q: p.get("q"), limit: Number(p.get("limit")), offset: Number(p.get("offset"))})); }});
  const result = await reader.search({q, offset: 0, printing_lookup: true, ...more});
  return {...result, reads, ids: result.cards.map(c => `${c.language} ${c.set_code} ${c.collector_number}`)};
}
const near = q => search(q, {near: true});

test("the scripted catalog refuses a number with no set code, as the real one does", () => {
  const ask = q => catalogPage(PRINTINGS, {q, limit: 12, offset: 0}).cards.length;
  assert.equal(ask("Umbreon VMAX 215/203"), 0); assert.equal(ask("Umbreon VMAX 215/203 Evolving Skies"), 0); assert.equal(ask("Umbreon VMAX SWSH7 215/203"), 1); assert.equal(ask("215/ /203"), 1);
});
test("a name and a number find the card in one read, in every language that has it", async () => {
  const mew = await near("Mew ex 205/165");
  assert.deepEqual(mew.ids, ["en SV03.5 205/165", "ja SV2A 205/165"]); assert.deepEqual(mew.reads, ["205/ /165"]); assert.equal(mew.searched, undefined); assert.equal(mew.checked, true); assert.equal(mew.total, 2); assert.equal(mew.query, "Mew ex 205/165");
  assert.deepEqual((await search("ja Mew ex 205/165")).reads, ["205/ /165"], "ex is the card's type, not its set");
  for (const [q, ids] of [["Umbreon VMAX 95/69", ["ja S6A 095/069"]], ["ミュウex 205/165", ["ja SV2A 205/165"]], ["ja Mew ex 205/165", ["ja SV2A 205/165"]], ["Umbreon VMAX TG23/TG30", ["en SWSH9TG TG23/0030"]],
    ["Latias & Latios GX 170/181", ["en SM9 170/181"]], ["リーリエのピッピex 126/100", ["ja SV9 126/100"]], ["Lillie's Clefairy ex 126/100", ["ja SV9 126/100"]], ["博士の研究 178/190", ["ja SV4A 178/190"]],
    ["Mega Gengar ex 230/193", ["ja M2A 230/193"]], ["Mega Charizard EX 69/106", ["en XY2 069/106"]], ["Dedenne GX SM10 195/214", ["en SM10 195/214"]], ["Blastoise 2/102 unlimited", ["en BASE1 002/102"]], ["Team Rocket's Mewtwo ex 231/182", ["en SV10 231/182"]], ["Mewtwo 205/165", []], ["Umbreon 205/165", []]]) { const found = await near(q); assert.deepEqual(found.ids, ids, q); assert.equal(found.searched, undefined, q); }
});
test("without a number, a name with its type or set is asked once for English and once for Japanese cards", async () => {
  const all = await near("umbreon vmax");
  assert.deepEqual(all.ids, ["en SWSH7 095/203", "en SWSH7 215/203", "en SWSH9TG TG23/0030", "ja S6A 095/069"]); assert.deepEqual(all.reads, ["en Umbreon vmax", "ja ブラッキー vmax"]);
  assert.deepEqual((await near("Umbreon VMAX Evolving Skies")).reads, ["en Umbreon vmax SWSH7"], "that set has English cards only");
  assert.deepEqual((await near("Umbreon V MAX 215 Evolving Skies")).ids, ["en SWSH7 215/203"], "MAX 215 is no price"); assert.deepEqual((await near("Mega Gengar ex Mega Dream")).ids, ["ja M2A 230/193"]);
  assert.deepEqual((await near("Dedenne GX SM10")).ids, ["en SM10 195/214", "ja SM10 101/095"], "a set code both languages use");
  assert.deepEqual((await near("Umbreon V Evolving Skies")).ids, ["en SWSH7 189/203"], "a V is not a VMAX");
  assert.deepEqual((await near("Mew ex 151")).ids, ["en SV03.5 205/165", "ja SV2A 205/165"], "151 is the set; Mewtwo is not Mew");
  const lillie = await near("Extra Battle Day Lillie");
  assert.deepEqual(lillie.ids, ["ja SMP 397/SM-P"], "a Japanese card by a name only the catalog knows"); assert.equal(lillie.checked, true, "which the catalog matched itself");
  assert.deepEqual((await near("Pikachu SWSH020")).ids, ["en SWSHP SWSH020/0000307"]); assert.deepEqual((await near("Shining Mew")).ids, ["en SM3.5 040/073"]);
  assert.deepEqual((await near("Hau SM1")).ids, ["en SM1 120/149"], "SM1 is not SM10");
  assert.deepEqual((await near("Dark Charizard")).ids, ["en BASE5 004/082"], "Darkness Ablaze does not make a Charizard dark");
});
test("what does not match every word is a choice only for a caller that says so beside it", async () => {
  for (const [q, searched, ids] of [["Umberon VMAX 215/203", "Umbreon VMAX 215/203", ["en SWSH7 215/203"]], ["Umbreon VMAX 215/203 Lost Origin", "Umbreon VMAX 215/203", ["en SWSH7 215/203"]], ["Umbreon V 215/203", "Umbreon 215/203", ["en SWSH7 215/203"]],
    ["ja Umbreon VMAX Evolving Skies", "Umbreon VMAX Evolving Skies", ["en SWSH7 095/203", "en SWSH7 215/203"]], ["shiny ol Umbreon VMAX Evolving Skies", "Umbreon VMAX Evolving Skies", ["en SWSH7 095/203", "en SWSH7 215/203"]], ["Umbreon VMAX 999/203", "Umbreon VMAX", ["en SWSH7 095/203", "en SWSH7 215/203"]], ["Irida 84/67", "84/67", ["ja S10P 084/067"]],
    ["Blastoise 2/102 reverse holo", "Blastoise 2/102", ["en BASE1 002/102"]]]) {
    const shown = await near(q);
    assert.deepEqual(shown.ids, ids, q); assert.equal(shown.searched, searched, q);
    const strict = await search(q);
    assert.deepEqual(strict.ids, [], q + ": another caller gets no near card"); assert.equal(strict.searched, undefined, q);
  }
});
test("too many cards for one page are never shown as all of them", async () => {
  const many = Array.from({length: 130}, (_, i) => printing("en", "SV" + i, "Set " + i, "001/100", "Umbreon VMAX", "Rare"));
  const result = await search("umbreon vmax", {near: true}, many);
  assert.equal(result.checked, undefined, "the catalog's own first page, as before"); assert.equal(result.total, 130); assert.equal(result.cards.length, 12);
});
test("where only part of a question can be read, the catalog's own answer to all of it comes first", async () => {
  const found = await near("Piplup POP Series 8");
  assert.deepEqual(found.ids, ["en POP8 015/017"], "the 8 is no card number"); assert.equal(found.searched, undefined); assert.equal(found.checked, undefined, "a question without a grade still goes to the chat");
});
test("a known name left with the question's own words is asked for by itself; any other words are not", async () => {
  const found = await near("Pikachu , any one"), other = await near("track this price of it");
  assert.deepEqual(found.reads.at(-1), "Pikachu"); assert.deepEqual(found.ids, ["en SWSHP SWSH020/0000307"]); assert.equal(found.checked, undefined);
  assert.deepEqual((await near("ja Umbreon")).ids, ["ja S6A 095/069"], "a Japanese card is asked for by its Japanese name"); assert.equal(other.reads.length, 1); assert.deepEqual(other.ids, []);
});
test("the request's shape is checked: near goes with a printing lookup only", async () => {
  for (const more of [{near: false}, {near: 1}, {printing_lookup: undefined, near: true}]) await assert.rejects(search("Mew ex 205/165", more), {code: "invalid_catalog_request"}, JSON.stringify(more));
  assert.deepEqual((await search("Mew ex 205/165", {printing_lookup: undefined})).reads, ["Mew ex 205/165"], "a plain catalog search is asked as typed");
});
test("one slip in a long name, no more", () => {
  for (const [a, b] of [["umberon", "umbreon"], ["charzard", "charizard"], ["girantina", "giratina"], ["rayquasa", "rayquaza"]]) assert.equal(oneSlip(a, b), true, a);
  for (const [a, b] of [["umbreon", "umbreon"], ["umbreon", "espeon"], ["mew", "mewtwo"], ["charmander", "charizard"]]) assert.equal(oneSlip(a, b), false, a);
});
