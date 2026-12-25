"use strict";
// What sellers write for a printing that titleClaims.cjs doesn't read: a Love Ball pattern, a 4th print, a GameStop stamp,
// a signature. Each stands with the catalog's word for it, or with none ("other"): then no printing in the catalog is
// the one meant, and the listing stays on its own instead of under the plain card, at another card's price.
const {setNames} = require("./titleClaims.cjs");

const WORDS = [
  // The balls and patterns of Japanese mirror cards. "Master Ball" and "Poké Ball" are read in titleClaims.cjs.
  [/love\s*ball|ラブラブボール/iu, "loveball"], [/friend\s*ball|フレンドボール/iu, "friendball"], [/quick\s*ball|クイックボール/iu, "quickball"], [/dusk\s*ball|ダークボール/iu, "duskball"],
  [/rocket\s+(?:ball|mirror|pattern)|\br\s*ball\b|ロケット団?(?:ミラー|柄)/iu, "team-rocket"], [/energy\s+(?:mark|symbol|mirror|reverse|pattern|holo|foil)|エネルギー(?:ミラー|柄|マーク)/iu, "energy"],
  [/(?<![a-z])(?:great|ultra|premier|heavy|fast|level|lure|moon|nest|net|beast|dream|luxury|heal|timer|repeat|dive|safari|cherish)\s*ball(?![a-z])|(?<!(?:master|pok[eé]|pok[eé]mon|monster|love|friend|quick|dusk|rocket|\br)[\s-]*)ball\s+(?:pattern|mirror|holo|foil)/iu, "otherball"],
  [/(?<![a-z\d])(?:mbm?|pbm?)(?![a-z\d])/iu, "other"],
  // Foils.
  [/cracked[\s-]+ice/iu, "cracked-ice"], [/(?<![a-z])cosmos?(?![a-z])|コスモス/iu, "cosmos"], [/(?<![a-z])galaxy(?![a-z])/iu, "galaxy"], [/snow\s*flake/iu, "snowflake"], [/(?<![a-z])tinsel(?![a-z])/iu, "tinsel"], [/fire\s*works?(?![a-z])/iu, "other"], [/(?<![a-z])glossy(?![a-z])/iu, "glossy"],
  // Editions of the first sets.
  [/(?<![a-z])(?:4th|fourth|uk)\s+(?:print(?:ing)?|edition|version)|(?<!\d)1999\s*[-–\/]\s*2000(?!\d)/iu, "4thprint"], [/(?<![a-z])(?:no|missing|without)\s+(?:(?:set|expansion|jungle)\s+)?symbol/iu, "nosymbol"], [/(?<![a-z])no\s+rarity|マーク(?:なし|無し)/iu, "norarity"],
  [/red\s+cheeks?/iu, "redcheek"], [/yellow\s+cheeks?/iu, "other"], [/(?<![a-z\d])1\s*st(?!\s+edition(?![a-z]))|(?<![a-z])first\s+print/iu, "other"],
  // Stamps. A 1st Edition's own stamp is thick or thin.
  [/(?<!(?:thick|thin|1st\s+edition|first\s+edition)[\s-]+)(?<![a-z])stamp(?:ed)?(?![a-z])/iu, "logo"], [/pok[eé]mon\s*(?:center|centre)|ポケモンセンター|ポケセン/iu, "center"], [/game\s*stop/iu, "gamestop"], [/(?<![a-z])eb\s+games/iu, "ebgames"], [/mc\s*donald/iu, "mcdonalds"],
  [/prize\s+pack|play!?\s+pok[eé]mon|(?<!dream\s+)(?<![a-z])league(?![a-z])|professor\s+program|player\s+rewards?|trick\s+or\s+trade|build[\s-]+a[\s-]+bear|toys\s*\W?r\W?\s*us|comic[\s-]*con|(?<![a-z])(?:worlds|regionals?|nationals?|winner|trophy)(?![a-z])|(?:holiday|advent|countdown)\s+calendar|pok[eé]\s*tour|halloween|pikachu\s+tail/iu, "other"],
  [/classic\s+collection|クラシックコレクション/iu, "classic"],
  // One card that isn't like the others of its printing.
  [/(?<![a-z])(?:signed|signature|autograph(?:ed)?|auto)(?![a-z])|サイン/iu, "other"], [/(?<![a-z])(?:errors?|miscut|mis-?prints?|misprinted|crimp(?:ed)?|inverted|test\s+print|sample)(?![a-z])|エラー/iu, "other"],
];
// The catalog writes some printings in several words.
const parts = card => String(card.variant || "").replace("1st_edition", "1st").replace("set_logo", "logo").replace("1999_2000_copyright", "4thprint").replace("missing_expansion_symbol", "nosymbol")
  .replace("no_rarity", "norarity").replace("red_cheek", "redcheek").replace("pokemon_center", "center").replace("eb_games", "ebgames").replace(/(\d\dth)_(?:anniversary|celebration|pokeday)/, "$1").split("_");

// The last year a series was printed: "2021 … Charizard 4/102" is a later copy of Base Set's, with a price of its own.
const LAST = {BASE: 2000, GYM: 2000, SI: 2001, NEO: 2002, LC: 2002, ECARD: 2003, EX: 2007, DP: 2009, POP: 2009, PL: 2010, HGSS: 2011, COL: 2011, BW: 2013, DV: 2013, DC: 2015, XY: 2016, G: 2016, SM: 2019, DET: 2019, SWSH: 2023};
function tooLate(text, card) {
  const last = card.language === "en" && LAST[/^[A-Z]+(?=\d|$)/u.exec(card.set_code)?.[0]], years = [...text.matchAll(/(?<![\d\/#-])(?:19|20)\d\d(?![\d\/])/gu)].map(hit => Number(hit[0]));
  return !!last && years.length > 0 && Math.min(...years) > last + 1;
}

// For each word of another printing in a title: the part the card must have. A word that is the card's own name or its
// set's ("25th Anniversary Collection", a Quick Ball) asks nothing; nor does where a Japanese promo came from, which has a
// number of its own ("012/025 S8a-P").
function printingWords(title, card) {
  const text = title.normalize("NFKC"), own = [card.name, card.set_code, ...setNames(card)].join(" ").normalize("NFKC"), numbered = card.language === "ja" && /-P$/iu.test(card.set_code);
  // Titles name a ball or an Energy in either language, the catalog in one.
  const ball = /(?:ball|ボール)$/iu.test(card.name), energy = /energy|エネルギー/iu.test(card.name);
  const found = WORDS.filter(([word]) => word.test(text)).map(([word, part]) => ({part, needed: !word.test(own) && !(ball && part.endsWith("ball")) && !(energy && part === "energy")}));
  if (tooLate(text, card)) found.push({part: "other", needed: true});
  const year = /(?<!\d)([1-3][05])th(?![a-z])/iu.exec(text)?.[1];
  // The set Celebrations is the 25th anniversary's, whether its name says the year or not.
  const party = /anniversary|celebration|アニバーサリー/iu.test(own), ownYear = /(?<!\d)([1-3][05])th(?![a-z])/iu.exec(own)?.[1];
  if (year) found.push({part: year + "th", needed: ownYear ? ownYear !== year : !party});
  else if (/anniversary|celebrations?(?![a-z])|アニバーサリー|周年/iu.test(text)) found.push({part: "anniversary", needed: !party});
  const event = new Set(["center", "gamestop", "ebgames", "mcdonalds", "anniversary", "10th", "20th", "25th", "30th", "logo"]);
  return found.map(({part, needed}) => ({part, needed: needed && !(numbered && event.has(part))}));
}

module.exports = {printingWords, printingParts: parts};
