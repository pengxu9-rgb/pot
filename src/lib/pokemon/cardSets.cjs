"use strict";
// Sets as shoppers name them. The catalog knows an English set by its English name and a Japanese set by its Japanese
// name, so "Eevee Heroes", "Pokemon 151" and the letters printed on a card ("EVS") matched no word of it (live
// 2026-12-24). Public printing facts. Each row: language, catalog set codes, names in words, printed letters.
// A Japanese set's own name is here too: "シャイニースターV" ends in a card's type.
const ROWS = [
  ["en", "SV01", "Scarlet & Violet", "SVI"], ["en", "SV02", "Paldea Evolved", "PAL"], ["en", "SV03", "Obsidian Flames", "OBF"],
  ["en", "SV03.5", "151|Scarlet & Violet 151", "MEW"], ["en", "SV04", "Paradox Rift", "PAR"], ["en", "SV04.5", "Paldean Fates", "PAF"],
  ["en", "SV05", "Temporal Forces", "TEF"], ["en", "SV06", "Twilight Masquerade", "TWM"], ["en", "SV06.5", "Shrouded Fable", "SFA"],
  ["en", "SV07", "Stellar Crown", "SCR"], ["en", "SV08", "Surging Sparks", "SSP"], ["en", "SV08.5", "Prismatic Evolutions|Prismatic Evolution", "PRE"],
  ["en", "SV09", "Journey Together", "JTG"], ["en", "SV10", "Destined Rivals", "DRI"], ["en", "SV10.5B", "Black Bolt", "BLK"], ["en", "SV10.5W", "White Flare", "WHT"],
  ["en", "ME01", "Mega Evolution", "MEG"], ["en", "ME02", "Phantasmal Flames", "PFL"], ["en", "ME02.5", "Ascended Heroes", "ASC"],
  // Promos whose cards carry a plain number beside the set's letters.
  ["en", "SVP", "Scarlet & Violet Black Star Promos|Scarlet & Violet Black Star Promo|SVP Black Star Promos|SVP Black Star Promo"], ["en", "MEP", "Mega Evolution Black Star Promos|Mega Evolution Black Star Promo|MEP Black Star Promos|MEP Black Star Promo"],
  ["en", "SWSH2", "Rebel Clash", "RCL"], ["en", "SWSH3", "Darkness Ablaze", "DAA"], ["en", "SWSH3.5", "Champion's Path", "CPA"],
  ["en", "SWSH4", "Vivid Voltage", "VIV"], ["en", "SWSH4.5 SWSH4.5SV", "Shining Fates", "SHF"], ["en", "SWSH5", "Battle Styles", "BST"],
  ["en", "SWSH6", "Chilling Reign", "CRE"], ["en", "SWSH7", "Evolving Skies", "EVS"], ["en", "SWSH8", "Fusion Strike", "FST"],
  ["en", "SWSH9 SWSH9TG", "Brilliant Stars", "BRS"], ["en", "SWSH10 SWSH10TG", "Astral Radiance", "ASR"], ["en", "SWSH10.5", "Pokemon Go", "PGO"],
  ["en", "SWSH11 SWSH11TG", "Lost Origin", "LOR"], ["en", "SWSH12 SWSH12TG", "Silver Tempest", "SIT"], ["en", "SWSH12.5 SWSH12.5GG", "Crown Zenith", "CRZ"],
  ["en", "CEL25 CEL25CC", "Celebrations", "CEL"],
  ["en", "SM2", "Guardians Rising", "GRI"], ["en", "SM3", "Burning Shadows"], ["en", "SM3.5", "Shining Legends", "SLG"], ["en", "SM4", "Crimson Invasion", "CIN"],
  ["en", "SM5", "Ultra Prism", "UPR"], ["en", "SM6", "Forbidden Light", "FLI"], ["en", "SM7", "Celestial Storm", "CES"], ["en", "SM7.5", "Dragon Majesty", "DRM"],
  ["en", "SM8", "Lost Thunder", "LOT"], ["en", "SM9", "Team Up", "TEU"], ["en", "SM10", "Unbroken Bonds", "UNB"], ["en", "SM11", "Unified Minds", "UNM"],
  ["en", "SM115 SMA", "Hidden Fates", "HIF"], ["en", "SM12", "Cosmic Eclipse", "CEC"],
  ["en", "XY2", "Flashfire", "FLF"], ["en", "XY3", "Furious Fists", "FFI"], ["en", "XY4", "Phantom Forces", "PHF"], ["en", "XY5", "Primal Clash", "PRC"],
  ["en", "XY6", "Roaring Skies"], ["en", "XY7", "Ancient Origins", "AOR"], ["en", "XY8", "BREAKthrough", "BKT"], ["en", "XY9", "BREAKpoint", "BKP"],
  ["en", "XY10", "Fates Collide", "FCO"], ["en", "XY11", "Steam Siege", "STS"], ["en", "XY12", "Evolutions"],
  ["en", "BASE1", "Base Set|Base"], ["en", "BASE2", "Jungle"], ["en", "BASE3", "Fossil"], ["en", "BASE4", "Base Set 2"], ["en", "BASE5", "Team Rocket"],
  ["en", "GYM1", "Gym Heroes"], ["en", "GYM2", "Gym Challenge"], ["en", "NEO1", "Neo Genesis"], ["en", "NEO2", "Neo Discovery"],
  ["en", "NEO3", "Neo Revelation"], ["en", "NEO4", "Neo Destiny"], ["en", "LC", "Legendary Collection"],
  ["en", "ECARD1", "Expedition|Expedition Base Set"], ["en", "ECARD2", "Aquapolis"], ["en", "ECARD3", "Skyridge"],
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ["en", "POP" + n, `POP Series ${n}|POP ${n}`]),
  ..."2011BW 2012BW 2014XY 2015XY 2016XY 2017SM 2018SM 2019SM 2021SWSH 2022SWSH 2023SV 2024SV".split(" ").map(code => ["en", code, ["McDonald's Collection #", "McDonald's #", "# McDonald's Collection", "# McDonald's"].map(name => name.replace("#", code.slice(0, 4))).join("|")]),
  ["ja", "SV1S", "Scarlet ex|スカーレットex"], ["ja", "SV1V", "Violet ex|バイオレットex"], ["ja", "SV1A", "Triplet Beat|トリプレットビート"], ["ja", "SV2P", "Snow Hazard|スノーハザード"], ["ja", "SV2D", "Clay Burst|クレイバースト"],
  ["ja", "SV2A", "151|ポケモンカード151"], ["ja", "SV3", "Ruler of the Black Flame|黒炎の支配者"], ["ja", "SV3A", "Raging Surf|レイジングサーフ"], ["ja", "SV4K", "Ancient Roar|古代の咆哮"], ["ja", "SV4M", "Future Flash|未来の一閃"],
  ["ja", "SV4A", "Shiny Treasure ex|Shiny Treasures ex|Shiny Treasure|Shiny Treasures|シャイニートレジャーex"], ["ja", "SV5K", "Wild Force|ワイルドフォース"], ["ja", "SV5M", "Cyber Judge|サイバージャッジ"], ["ja", "SV5A", "Crimson Haze|クリムゾンヘイズ"],
  ["ja", "SV6", "Mask of Change|Transformation Mask|変幻の仮面"], ["ja", "SV6A", "Night Wanderer|ナイトワンダラー"], ["ja", "SV7", "Stellar Miracle|ステラミラクル"], ["ja", "SV7A", "Paradise Dragona|楽園ドラゴーナ"],
  ["ja", "SV8", "Super Electric Breaker|超電ブレイカー"], ["ja", "SV8A", "Terastal Festival ex|Terastal Festival|Terastal Fest ex|Terastal Fest|テラスタルフェスex"], ["ja", "SV9", "Battle Partners|バトルパートナーズ"],
  ["ja", "SV9A", "Heat Wave Arena|Hot Air Arena|熱風のアリーナ"], ["ja", "SV10", "Glory of Team Rocket|ロケット団の栄光"], ["ja", "SV11B", "Black Bolt|ブラックボルト"], ["ja", "SV11W", "White Flare|ホワイトフレア"],
  ["ja", "M1L", "Mega Brave|メガブレイブ"], ["ja", "M1S", "Mega Symphonia|メガシンフォニア"], ["ja", "M2", "Inferno X|インフェルノX"], ["ja", "M2A", "Mega Dream ex|Mega Dream|MEGAドリームex"],
  ["ja", "S1A", "VMAX Rising|VMAXライジング"], ["ja", "S2", "Rebellion Crash|反逆クラッシュ"], ["ja", "S2A", "Explosive Walker|爆炎ウォーカー"], ["ja", "S3", "Infinity Zone|ムゲンゾーン"], ["ja", "S3A", "Legendary Heartbeat|伝説の鼓動"],
  ["ja", "S4", "Amazing Volt Tackle|仰天のボルテッカー"], ["ja", "S4A", "Shiny Star V|シャイニースターV"], ["ja", "S5I", "Single Strike Master|一撃マスター"], ["ja", "S5R", "Rapid Strike Master|連撃マスター"],
  ["ja", "S5A", "Peerless Fighters|Matchless Fighters|双璧のファイター"], ["ja", "S6H", "Silver Lance|白銀のランス"], ["ja", "S6K", "Jet Black Spirit|Jet Black Poltergeist|Jet Black Geist|漆黒のガイスト"], ["ja", "S6A", "Eevee Heroes|イーブイヒーローズ"],
  ["ja", "S7R", "Blue Sky Stream|蒼空ストリーム"], ["ja", "S7D", "Skyscraping Perfection|Towering Perfection|摩天パーフェクト"], ["ja", "S8", "Fusion Arts|フュージョンアーツ"], ["ja", "S8A", "25th Anniversary Collection|25th アニバーサリーコレクション"],
  ["ja", "S8B", "VMAX Climax|VMAXクライマックス"], ["ja", "S9", "Star Birth|スターバース"], ["ja", "S9A", "Battle Region|バトルリージョン"], ["ja", "S10D", "Time Gazer|タイムゲイザー"], ["ja", "S10P", "Space Juggler|スペースジャグラー"], ["ja", "S10A", "Dark Phantasma|ダークファンタズマ"],
  ["ja", "S10B", "Pokemon Go"], ["ja", "S11", "Lost Abyss|ロストアビス"], ["ja", "S11A", "Incandescent Arcana|白熱のアルカナ"], ["ja", "S12", "Paradigm Trigger|パラダイムトリガー"], ["ja", "S12A", "VSTAR Universe|VSTARユニバース"],
  ["ja", "SM4P", "GX Battle Boost"], ["ja", "XY3", "Rising Fist"], ["ja", "L3-B", "Clash at the Summit"],
  ["ja", "SM8B", "GX Ultra Shiny|Ultra Shiny GX|GXウルトラシャイニー"], ["ja", "SM9", "Tag Bolt|タッグボルト"], ["ja", "SM10", "Double Blaze|ダブルブレイズ"], ["ja", "SM10B", "Sky Legend|スカイレジェンド"], ["ja", "SM11", "Miracle Twin|Miracle Twins|ミラクルツイン"],
  ["ja", "SM11B", "Dream League|ドリームリーグ"], ["ja", "SM12", "Alter Genesis|オルタージェネシス"], ["ja", "SM12A", "Tag All Stars|Tag Team GX All Stars|TAG TEAM GX タッグオールスターズ"],
];
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const spelling = value => value.normalize("NFKC").toLowerCase().replace(/é/gu, "e").replace(/['’]/gu, "'").replace(/[\s-]+/gu, " ").replace(/ and /gu, " & ").trim();
const key = value => spelling(value).replace(/'/gu, "");
const NAMES = new Map(), LETTERS = new Map(), CODES = new Map();
// Codes an English and a Japanese set share in the catalog: the code alone names both.
const SHARED = "NEO1 NEO2 NEO3 NEO4 SM6 SM7 SM8 SM9 SM10 SM11 SM12 SMA SV10 XY2 XY3 XY4 XY6 XY7".split(" ");
for (const [language, codes, names, letters] of ROWS) {
  const own = codes.split(" ").map(code => language + ":" + code);
  for (const name of names.split("|")) NAMES.set(key(name), [...new Set([...(NAMES.get(key(name)) || []), ...own])]);
  if (letters) LETTERS.set(letters, own);
  for (const code of codes.split(" ")) CODES.set(code, [language + ":" + code]);
}
for (const code of SHARED) CODES.set(code, ["en:" + code, "ja:" + code]);
// Longest first, so "Base Set 2" and "Prismatic Evolutions" are read before "Base Set" and "Evolutions". "Pokemon 151"
// and "Pokemon Card 151" are the set 151; "#151" and "151/165" are a card's number. "Team Rocket's Mewtwo" is a card.
const NAME = new RegExp("(?<![\\p{L}\\p{N}#/.])(?:(?:pok[eé]mon\\s+)?(?:card\\s+)?)?(" +
  [...new Set(ROWS.flatMap(([, , names]) => names.split("|").map(spelling)))].sort((a, b) => b.length - a.length).map(name => escape(name).replace(/ /g, "[\\s-]+").replace(/&/g, "(?:&|and)").replace(/'/g, "['’]?").replace(/pokemon/g, "pok[eé]mon")).join("|") +
  ")(?![\\p{L}\\p{N}/]|['’]s|\\.\\d)", "giu");
const LETTER = new RegExp("(?<![\\p{L}\\p{N}])(" + [...LETTERS.keys()].join("|") + ")(?![\\p{L}\\p{N}])", "gu");

// The sets named in the text, in order, and the text without them. letters: also read a set's printed letters, in
// capitals only ("PRE 161/131"); the caller says when, as "MEW" is also a Pokémon.
function setsNamed(text, {letters = false} = {}) {
  const found = [];
  const take = codes => (match, name, at) => { found.push({at: typeof at === "number" ? at : 0, words: match.trim(), sets: codes(name)}); return " ".repeat(match.length); };
  let rest = text.replace(NAME, take(name => NAMES.get(key(name)) || []));
  if (letters) rest = rest.replace(LETTER, take(name => LETTERS.get(name)));
  return {named: found.filter(f => f.sets.length).sort((a, b) => a.at - b.at), rest};
}
const lettersSet = letters => LETTERS.get(letters) || null;
// "SV3.5" and "sv3pt5", as other card sites write SV03.5.
const codeSets = code => { const own = String(code).toUpperCase(); return CODES.get(own) || CODES.get(own.replace(/(?<=\d)PT(?=\d)/u, ".").replace(/^SV(?=\d\.)/u, "SV0")) || null; };

module.exports = {setsNamed, lettersSet, codeSets};
