"use strict";
// Which catalog card a seller's title names (listingCards.cjs). A listing under the wrong card would show one card's price
// as another's, so the titles here are the ones a reviewer got wrong matches with, beside what real sellers write.
const test = require("node:test"), assert = require("node:assert/strict");
const {PRINTINGS, printing, service} = require("./helpers/results-shop.cjs");
const {validListings, listingCards} = require("../src/lib/pokemon/listingCards.cjs"), {names} = require("../src/lib/pokemon/cardQuestion.cjs"), {speciesNames} = require("../src/lib/pokemon/shopperCatalogPrinting.cjs");

test("a title names a card only when its number and its name agree, and nothing it says disagrees", async () => {
  const {live, asked} = service([...PRINTINGS, printing("en", "SWSH4", "Vivid Voltage", "056/076", "Zekrom", "Rare", "holo")]);
  const read = async (titles, language = "ja") => (await live.search({listings: titles, language})).cards.map(card => card && [card.set_code, card.collector_number].join(" "));
  assert.deepEqual(await read(["PSA 10 Rayquaza 056/076 Japanese Pokemon", "2020 POKEMON JAPANESE RAYQUAZA AMAZING #056/076 PSA 10 GEM MINT cert #12345678", "レックウザ 056/076 S3a PSA10", "Gengar CHR 074/071 Dark Phantasma Japanese PSA 10"]), ["S3A 056/076", "S3A 056/076", "S3A 056/076", "S10A 074/071"]);
  assert.deepEqual(await read(["Mewtwo 056/076 Japanese PSA 10", "Rayquaza Japanese Pokemon PSA 10", "Rayquaza 056/076 & Gengar 074/071 Japanese lot PSA 10", "Rayquaza 056/076 English PSA 10", "Rayquaza 056/077 Japanese PSA 10", "Japanese PSA 10 card"]), [null, null, null, null, null, null]);
  assert.deepEqual(await read(["Umbreon VMAX 215/203 Evolving Skies PSA 10"], "en"), ["SWSH7 215/203"]); assert.deepEqual(await read(["Umbreon VMAX 215/203 Evolving Skies PSA 10"], "ja"), [null], "a search for Japanese cards finds no English one");
  const before = asked.length; await read(["Rayquaza 056/076 Japanese PSA 10", "Rayquaza Amazing Rare 056/076 Japanese PSA 10", "PSA 10 Rayquaza 056/076 Japanese"]); assert.equal(asked.length - before, 1, "one number is asked once");
});
test("the listing question is bounded, stands alone, and a page over its size is refused", async () => {
  const {live} = service(PRINTINGS);
  for (const listings of [[], Array(31).fill("x"), ["x".repeat(301)], [" "], [7], "Rayquaza"]) { assert.equal(validListings(listings), false); await assert.rejects(live.search({listings}), /invalid_catalog_request/); }
  for (const extra of [{q: "Rayquaza"}, {offset: 0}, {language: "fr"}]) await assert.rejects(live.search({listings: ["Rayquaza 056/076"], ...extra}), /invalid_catalog_request/);
  assert.equal((await live.search({listings: Array(30).fill("x".repeat(300))})).cards.length, 30);
});

const FINISHES = [
  printing("en", "BASE1", "Base Set", "004/102", "Charizard", "Holo Rare", "holo_unlimited"), printing("en", "BASE1", "Base Set", "004/102", "Charizard", "Holo Rare", "holo_1999_2000_copyright"),
  printing("en", "BASE1", "Base Set", "004/102", "Charizard", "Holo Rare", "holo_shadowless"), printing("en", "BASE1", "Base Set", "004/102", "Charizard", "Holo Rare", "holo_shadowless_1st_edition"),
  printing("en", "BASE5", "Team Rocket", "004/082", "Dark Charizard", "Holo Rare", "holo"), printing("en", "BASE5", "Team Rocket", "004/082", "Dark Charizard", "Holo Rare", "holo_1st_edition"),
  printing("en", "SV03.5", "151", "025/165", "Pikachu", "Common", "normal"), printing("en", "SV03.5", "151", "025/165", "Pikachu", "Common", "reverse"),
  printing("en", "SWSH7", "Evolving Skies", "095/203", "Umbreon VMAX", "Holo Rare", "holo"), printing("en", "BASE1", "Base Set", "010/102", "Mewtwo", "Holo Rare", "holo_unlimited"),
  printing("ja", "SV2A", "ポケモンカード151", "025/165", "ピカチュウ", "C", "normal"), printing("ja", "SV2A", "ポケモンカード151", "025/165", "ピカチュウ", "C", "reverse_pokeball"), printing("ja", "SV2A", "ポケモンカード151", "025/165", "ピカチュウ", "C", "reverse_masterball"),
  printing("ja", "M2A", "MEGAドリームex", "237/193", "ロケット団のミュウツーex", "SAR", "holo"), printing("ja", "M2A", "MEGAドリームex", "234/193", "ピカチュウex", "SAR", "holo"), printing("ja", "M2", "インフェルノX", "110/080", "メガリザードンXex", "MA", "holo"),
  printing("ja", "SV9", "バトルパートナーズ", "020/100", "ホゲータ", "C", "normal"), printing("ja", "SV9", "バトルパートナーズ", "020/100", "ホゲータ", "C", "reverse_pokeball"),
  printing("ja", "S3A", "伝説の鼓動", "056/076", "レックウザ", "A", "unverified"), printing("ja", "S10A", "ダークファンタズマ", "074/071", "ゲンガー", "CHR", "holo"),
];
const found = async (rows, language) => { const {live} = service(FINISHES), out = await live.search({listings: rows, ...(language ? {language} : {})}); assert.deepEqual(out.unread, []); return out.cards.map(card => card && card.card_id.split(":").slice(1).join(" ")); };

test("a finish the title names is the card's, and another finish is another card", async () => {
  const right = {
    "1999 Pokemon Base Set 1st Edition Shadowless Charizard Holo 4/102 PSA 8 NM-MT": "BASE1 004/102 holo_shadowless_1st_edition", "BGS 8 1999 Pokemon Base Set Charizard Holo #4/102 1st Ed. Thin Stamp English": "BASE1 004/102 holo_shadowless_1st_edition",
    "Charizard 4/102 Base Set Shadowless Holo PSA 7": "BASE1 004/102 holo_shadowless", "1999 Pokemon Charizard Base Set Holo 4/102 PSA 5": "BASE1 004/102 holo_unlimited",
    "Dark Charizard 4/82 1st Edition Team Rocket Holo PSA 9": "BASE5 004/082 holo_1st_edition", "Dark Charizard 4/82 Team Rocket Holo PSA 9": "BASE5 004/082 holo",
    "Pikachu 025/165 SV2a Master Ball Japanese PSA 10": "SV2A 025/165 reverse_masterball", "Pikachu 025/165 SV2a Reverse Holo Poke Ball Japanese PSA 10": "SV2A 025/165 reverse_pokeball", "Pikachu 025/165 SV2a Japanese PSA 10": "SV2A 025/165 normal",
    "2023 POKEMON MEW EN-151 REVERSE HOLO 025/165 PIKACHU PSA 8": "SV03.5 025/165 reverse", "Pikachu 025/165 Rev Holo Scarlet & Violet 151 English PSA 10": "SV03.5 025/165 reverse",
    "PSA 10 GEM MINT JAPANESE POKEMON 2025 Team Rocket's Mewtwo ex 237/193 M2a": "M2A 237/193 holo", "Mega Charizard X ex 110/080 Japanese PSA 10 Inferno X": "M2 110/080 holo", "メガリザードンXex 110/080 MA PSA10": "M2 110/080 holo",
    "PSA10 2025 POKEMON JAPANESE M2a-MEGA DREAM ex 234/193 PIKACHU ex SPECIAL ART RARE": "M2A 234/193 holo",
  };
  assert.deepEqual(await found(Object.keys(right)), Object.values(right));
});

test("another card, more than one, or no card at all is left as a listing of its own", async () => {
  const titles = ["PSA 10 Charizard 4/102 Blastoise 2/102 Venusaur 15/102 Base Set of 3", "Pokemon 151 Pikachu 025/165 & Charizard PSA 10 pair English", "Rayquaza 056/076 Japanese PSA 10 & Gengar CHR Pokemon", "Japanese Rayquaza 056/076 + Mew 205 PSA 10 duo",
    "PSA 10 Rayquaza 056/076 x2 Sequential Cert Japanese Pokemon", "2x PSA 10 Rayquaza 056/076 Japanese Pokemon", "Lot of 2 PSA 10 Rayquaza 056/076 Japanese Pokemon", "Japanese PSA 10 Choose Your Card Gengar 074/071 Dark Phantasma CHR",
    "Charizard 4/102 PSA 9 Jumbo Oversized Base Set", "Charizard 4/102 Gold Metal Card PSA 9 Celebrations UPC", "World Championship Deck Mewtwo 10/102 Base Set PSA 9", "Charizard 4/102 Base Set Staff Stamped Prerelease PSA 10", "PSA 10 Slab Case for Rayquaza 056/076 S3a Japanese",
    "Rayquaza 056/076 S3a Japanese PSA 10 Sticker", "Umbreon VMAX 095/203 PSA 10 Reverse Holo Evolving Skies", "Rayquaza 056/076 S3a Japanese PSA 10 Graded Card Extended Art Case",
    "Mega Charizard 4/102 Base Set PSA 9", "Charizard 4/102 Base Set 1999 Italiano PSA 8", "Charizard 4/102 Base Set II Holo PSA 1", "Pikachu 025/165 SV2a Reverse Holo Japanese PSA 10",
    "Amazing Rare 056/076 S3a Japanese PSA 10", "メガレックウザ 056/076 S3a PSA10", "Fuecoco 020/100 Reverse Holo Japanese PSA 10"];
  assert.deepEqual(await found(titles), titles.map(() => null));
  assert.deepEqual(await found(["Umbreon VMAX 095/203 PSA 10 Evolving Skies", "PSA 9 Mewtwo 10/102 Base Set", "Fuecoco 020/100 Japanese PSA 10", "Fuecoco 020/100 Poke Ball Japanese PSA 10"]), ["SWSH7 095/203 holo", "BASE1 010/102 holo_unlimited", "SV9 020/100 normal", "SV9 020/100 reverse_pokeball"], "the same cards, plainly named");
});

test("one catalog read that fails or never answers leaves only its own titles unread, in time", async () => {
  const card = printing("ja", "S3A", "伝説の鼓動", "056/076", "レックウザ", "A", "unverified"), records = speciesNames(), stopped = [];
  const page = (query, limit, signal) => query.includes("074") ? Promise.reject(Error("synthetic failure")) : query.includes("132") ? new Promise(() => { signal.addEventListener("abort", () => stopped.push(query)); }) : Promise.resolve({cards: query.includes("056") ? [card] : [], total: query.includes("056") ? 1 : 0});
  const start = Date.now(), out = await listingCards(["Pikachu ex 132/106 Japanese PSA 10", "Gengar 074/071 Japanese PSA 10", "Rayquaza 056/076 Japanese PSA 10", "Mewtwo 001/002 Japanese PSA 10"], {page, records, language: "ja", timeMs: 120});
  assert.deepEqual(out.unread, [0, 1]); assert.equal(out.cards[2].card_id, card.card_id); assert.equal(out.cards[3], null, "looked up, and no such card");
  assert.ok(Date.now() - start < 1000); assert.equal(stopped.length, 1, "the read that hung is stopped");
});

test("a seller's title is read and not kept", async () => {
  const reader = names(speciesNames()), title = "Synthetic wording Rayquaza 056/076 Japanese PSA 10";
  assert.deepEqual(await found([title]), ["S3A 056/076 unverified"]);
  assert.notEqual(reader.read(title, false), reader.read(title, false), "nothing of it is held"); assert.equal(reader.read(title), reader.read(title), "a catalog name is held");
});
