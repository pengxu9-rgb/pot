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
  printing("ja", "M2A", "MEGAドリームex", "004/193", "ケムッソ", "C", "normal"), printing("ja", "M2A", "MEGAドリームex", "004/193", "ケムッソ", "C", "reverse_loveball"), printing("ja", "S8A", "25th アニバーサリーコレクション", "001/028", "ピカチュウ", "", "holo"), printing("ja", "SV-P", "プロモカード", "098/SV-P", "ピカチュウ", "Promo", "normal"),
  printing("ja", "SM11B", "ドリームリーグ", "060/049", "ハガネール", "CHR", "holo"), printing("en", "DP2", "Mysterious Treasures", "114/123", "Quick Ball", "Uncommon", "normal"), printing("en", "DP2", "Mysterious Treasures", "114/123", "Quick Ball", "Uncommon", "reverse"), printing("en", "SV02", "Paldea Evolved", "190/193", "Jet Energy", "Uncommon", "normal"), printing("en", "SV02", "Paldea Evolved", "190/193", "Jet Energy", "Uncommon", "reverse"), printing("en", "XY8", "BREAKthrough", "145/162", "Parallel City", "Uncommon", "standard"),
  printing("en", "SV02", "Paldea Evolved", "043/193", "Gyarados", "Rare", "holo"), printing("en", "SV02", "Paldea Evolved", "043/193", "Gyarados", "Rare", "holo_cosmos"), printing("en", "CEL25", "Celebrations", "011/025", "Mew", "Holo Rare", "holo"), printing("ja", "M2A", "MEGAドリームex", "043/193", "ギャラドス", "C", "reverse_loveball"),
  printing("ja", "SV9", "バトルパートナーズ", "020/100", "ホゲータ", "C", "normal"), printing("ja", "SV9", "バトルパートナーズ", "020/100", "ホゲータ", "C", "reverse_pokeball"),
  printing("ja", "S3A", "伝説の鼓動", "056/076", "レックウザ", "A", "unverified"), printing("ja", "S10A", "ダークファンタズマ", "074/071", "ゲンガー", "CHR", "holo"),
];
const found = async (rows, language) => { const {live} = service(FINISHES), cards = [];
  for (let i = 0; i < rows.length; i += 30) { const out = await live.search({listings: rows.slice(i, i + 30), ...(language ? {language} : {})}); assert.deepEqual(out.unread, []); cards.push(...out.cards); }
  return cards.map(card => card && card.card_id.split(":").slice(1).join(" ")); };

test("a finish the title names is the card's, and another finish is another card", async () => {
  const right = {
    "1999 Pokemon Base Set 1st Edition Shadowless Charizard Holo 4/102 PSA 8 NM-MT": "BASE1 004/102 holo_shadowless_1st_edition", "BGS 8 1999 Pokemon Base Set Charizard Holo #4/102 1st Ed. Thin Stamp English": "BASE1 004/102 holo_shadowless_1st_edition",
    "Charizard 4/102 Base Set Shadowless Holo PSA 7": "BASE1 004/102 holo_shadowless", "1999 Pokemon Charizard Base Set Holo 4/102 PSA 5": "BASE1 004/102 holo_unlimited",
    "Dark Charizard 4/82 1st Edition Team Rocket Holo PSA 9": "BASE5 004/082 holo_1st_edition", "Dark Charizard 4/82 Team Rocket Holo PSA 9": "BASE5 004/082 holo",
    "Pikachu 025/165 SV2a Master Ball Japanese PSA 10": "SV2A 025/165 reverse_masterball", "Pikachu 025/165 SV2a Reverse Holo Poke Ball Japanese PSA 10": "SV2A 025/165 reverse_pokeball", "Pikachu 025/165 SV2a Japanese PSA 10": "SV2A 025/165 normal",
    "2023 POKEMON MEW EN-151 REVERSE HOLO 025/165 PIKACHU PSA 8": "SV03.5 025/165 reverse", "Pikachu 025/165 Rev Holo Scarlet & Violet 151 English PSA 10": "SV03.5 025/165 reverse",
    "PSA 10 GEM MINT JAPANESE POKEMON 2025 Team Rocket's Mewtwo ex 237/193 M2a": "M2A 237/193 holo", "Mega Charizard X ex 110/080 Japanese PSA 10 Inferno X": "M2 110/080 holo", "メガリザードンXex 110/080 MA PSA10": "M2 110/080 holo",
    "PSA10 2025 POKEMON JAPANESE M2a-MEGA DREAM ex 234/193 PIKACHU ex SPECIAL ART RARE": "M2A 234/193 holo",
    // Words for a printing the shared title reader doesn't know: the printing that has it.
    "Charizard 4/102 Base Set First Ed. Holo PSA 8": "BASE1 004/102 holo_shadowless_1st_edition", "Charizard 4/102 Base Set 1st Edition Thick Stamp PSA 7": "BASE1 004/102 holo_shadowless_1st_edition",
    "Charizard 4/102 Base Set 4th Print PSA 8": "BASE1 004/102 holo_1999_2000_copyright", "Charizard 4/102 Base Set UK Print 1999-2000 PSA 8": "BASE1 004/102 holo_1999_2000_copyright", "Gyarados 043/193 Paldea Evolved Cosmos Foil PSA 10": "SV02 043/193 holo_cosmos",
    "Pikachu 025/165 SV2a Monster Ball Mirror Japanese PSA 10": "SV2A 025/165 reverse_pokeball", "ピカチュウ 025/165 モンボ SV2a PSA10": "SV2A 025/165 reverse_pokeball", "ピカチュウ 025/165 マスボ SV2a PSA10": "SV2A 025/165 reverse_masterball", "Wurmple 004/193 Love Ball Japanese PSA 10": "M2A 004/193 reverse_loveball",
    // As sellers misspell and shorten them.
    ...Object.fromEntries(["1st Editon", "1st Edt", "1stEd", "1st. Edition", "1 st Edition", "First Editon", "Frist Edition", "1. Edition", "Edition 1"].map(edition => [`Charizard 4/102 Base Set ${edition} Holo PSA 5`, "BASE1 004/102 holo_shadowless_1st_edition"])), "Charizard 4/102 Base Set Shadowles Holo PSA 5": "BASE1 004/102 holo_shadowless",
    "Pikachu 025/165 151 English RH PSA 10": "SV03.5 025/165 reverse", "Pikachu 025/165 151 English REV PSA 10": "SV03.5 025/165 reverse",
    // Cards and sets that are called so themselves.
    "Dream League Steelix 060/049 CHR Japanese PSA 10": "SM11B 060/049 holo", "Quick Ball 114/123 Mysterious Treasures PSA 10": "DP2 114/123 normal", "Quick Ball 114/123 Mysterious Treasures Reverse Holo PSA 10": "DP2 114/123 reverse", "Jet Energy Reverse Holo 190/193 PSA 10": "SV02 190/193 reverse", "Parallel City 145/162 PSA 10": "XY8 145/162 standard",
    // The same words where they are the set's own name, or say where a numbered promo came from.
    "Pikachu 001/028 25th Anniversary Collection Japanese PSA 10": "S8A 001/028 holo", "Mew 011/025 Celebrations 25th Anniversary PSA 10": "CEL25 011/025 holo", "Pikachu 098/SV-P Pokemon Center Japanese PSA 10": "SV-P 098/SV-P normal",
    "Wurmple 004/193 Mega Dream ex Japanese PSA 10": "M2A 004/193 normal", "Gyarados 043/193 Paldea Evolved PSA 10": "SV02 043/193 holo",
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

test("a printing the catalog doesn't have, a signed copy or an error is never the plain card", async () => {
  const titles = ["Charizard 4/102 25th Anniversary Classic Collection PSA 10 Pokemon", "Charizard 4/102 Classic Collection 2021 Holo PSA 10 Pokemon", "2021 Pokemon Charizard 4/102 Holo PSA 10 Celebration", "Charizard 4/102 1st Base Set PSA 8", "Charizard 4/102 Base Set First Print PSA 8", "2021 Pokemon Charizard Holo 4/102 PSA 10", "Pikachu 025/165 SV2a MB Japanese PSA 10", "Charizard 4/102 Base Set No Symbol PSA 9",
    "Pikachu 025/165 Pokemon Japanese SV2a Mirror PSA 10", "Wurmple 004/193 Friend Ball Japanese PSA 10", "Wurmple 004/193 Great Ball Japanese PSA 10", "Gyarados 043/193 Paldea Evolved Cracked Ice PSA 10", "Umbreon VMAX 095/203 Evolving Skies Pokemon Center Stamp PSA 10",
    "Umbreon VMAX 095/203 Evolving Skies GameStop Promo PSA 10", "Umbreon VMAX 095/203 Evolving Skies Prize Pack Stamp PSA 10", "Mewtwo 10/102 Base Set Signed Autograph PSA 8 Auto 10", "Mewtwo 10/102 Base Set Error Miscut PSA 8", "Rayquaza 056/076 S3a Pokemon Center Stamp Japanese PSA 10"];
  assert.deepEqual(await found(titles), titles.map(() => null));
  assert.deepEqual(await found(["Gyarados 043/193 PSA 10", "Gyarados 043/193 English PSA 10"]), [null, "SV02 043/193 holo"], "a number and name two cards share is neither of them");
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
