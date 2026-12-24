"use strict";
// What a shopper's message says about one card, beside its name: number, set, language, card type and finish. Grades,
// prices and the words of the question itself are set aside, so none of them can keep a card from being found (live
// 2026-12-24: "Umbreon VMAX 215/203 Evolving Skies PSA 10" showed no card). Used by the page and by the card search.
const {questionlessQuery} = require("./commerceChat.cjs");
const {NEGATION} = require("./chatGrade.cjs");
const {setsNamed, codeSets} = require("./cardSets.cjs");
const {ja: JA_NAMES, dex: DEX_NAMES} = require("./pokeinvestNames.cjs");

// "PSA 10", "BGS 9.5", "PSA 9 or 10", "at least PSA 9", "PSA 9+", "graded 10", "near mint".
const GRADES = /(?:(?<![a-z])(?:at\s+least|at\s+most|above|below|over|under|between|minimum|maximum)\s+(?:a\s+)?)?(?<![a-z])(?:psa|bgs|cgc|ars|pgc|sgc|tag|ace|beckett)\s*(?:gem\s*(?:mint|mt)\s*)?\d{1,2}(?:\.\d)?(?!\d|\/(?!(?:10|[1-9])(?!\d)))(?:\s*(?:\+|(?:or|and|&)\s+(?:better|higher|above|up|lower|below|worse)(?![a-z])|(?:or|and|to|&|[-–~\/])\s*(?:psa\s*)?(?:10|[1-9](?:\.5)?)(?![\d./])|(?:or|and|&|\/)\s*(?=(?:psa|bgs|cgc|ars|sgc|beckett)\s*\d)))?|(?<![a-z])(?:graded?|gem\s*(?:mint|mt)|near\s*mint|mint|slab(?:s|bed)?|ungraded|raw)(?![a-z])(?:\s+(?:at\s+|a\s+)?(?:10|[1-9](?:\.5)?)(?![\d/]))?|鑑定(?:済み?|品)?|鉴定|评级|評級/giu;
const CAP = String.raw`under|below|less\s+than|up\s+to|at\s+most|no\s+more\s+than|max(?:imum)?(?:\s+of)?|budget(?:\s+(?:of|is))?`;
const LIMIT = String.raw`(?:(?<![a-z])(?:${CAP}|around|about|over|above|within)\s*:?\s*)`;
const AMOUNT = String.raw`\d[\d,]*(?:\.\d+)?\s*(?:k(?![a-z])|[万萬])?`;
const MONEY = new RegExp(String.raw`${LIMIT}?(?:(?:us|hk|ca|au|nz|sg|nt)?[$¥￥€£]\s*${AMOUNT}(?![\d/])(?:\s*(?:usd|hkd|jpy))?|(?<![\d/a-z])${AMOUNT}\s*(?:usd|hkd|jpy|yen|dollars?|bucks|eur|euros?|円|日元|美元|美金|港币|港幣))(?:\s*(?:or\s+(?:less|under|below)|max(?![a-z])|以下|以[内內]|まで|未満|以内的))?|(?<![a-z])(?:${CAP})\s*:?\s*\d[\d,]*(?![\d/])`, "giu");
const NUMBER = /(?<![a-z\d/])#?([a-z]{0,4}\d{1,3}[a-z]?)\s?\/\s?((?:[a-z]{1,4})?\d{1,3}|[a-z\d]{1,3}-p|mep)(?![a-z\d/])/giu;
const PROMO_NUMBER = /^(?:(?:tg|gg|rc)\d{1,2}|(?:swsh|sm|xy|bw|hgss|svp?)\d{3})$/iu;
const LANGUAGE = {ja: /(?<![a-z])(?:japanese|japan|jpn?|ja)(?![a-z])|日本語版?|日本版|日文版?|日版/giu, en: /(?<![a-z])(?:english|eng?)(?![a-z])|英語版?|英语版?|英文版?|英版/giu};
// Not the "EX" of the set EX10, nor the start of a Japanese word (VSTARユニバース).
const TYPE = /(?<![a-z])(v[\s-]?max|v[\s-]?star|ex|gx|v)(?![a-z\d\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/giu;
const FINISH = [[/(?<![a-z\d])(?:1st|first)\s+ed(?:ition|\.)?(?![a-z])/giu, /1st_edition/u], [/(?<![a-z])shadowless(?![a-z])/giu, /shadowless/u], [/(?<![a-z])unlimited(?![a-z])/giu, /unlimited/u],
  [/(?<![a-z])(?:non[\s-]?holo|normal)(?![a-z])/giu, /^(?:normal|standard)/u], [/(?<![a-z])reverse(?:[\s-]holo)?(?![a-z])/giu, /reverse/u],
  [/(?<![a-z])master\s?ball(?![a-z])/giu, /masterball/u], [/(?<![a-z])pok[eé]\s?ball(?![a-z])/giu, /pokeball/u], [/(?<![a-z])rainbow(?:\s+rare)?(?![a-z])/giu, /rainbow/u],
  [/(?<![a-z])(?:holo(?:graphic|foil)?|foil)(?![a-z])/giu, /^holo/u]];
// Art and rarity order the cards shown (rarityMark.cjs); the catalog names them too unevenly to rule a card out.
const RARITY = /(?<![a-z])(?:(?:alt(?:ernate|ernative)?|full)[\s-]*(?:full[\s-]*)?arts?|(?:special\s+)?(?:illustration|art)\s+rare|(?:secret|hyper|ultra|double|triple|super|character\s+super|character)\s+rare|sar|sir|chr|csr|ssr|rrr|rr|ar|sr|ur|hr|ir)(?![a-z])/giu;
const NOISE = new Set(("pokemon pokémon tcg card cards one ones version versions ver print prints printing printings set sets copy copies number no in to of with by any some got get there available " +
  "really also then now actually maybe please hi hello about if at my i we us or your all every sale selling sell order looks like something anything new question mean means go going").split(" "));
const CJK_NOISE = /カード|ポケカ|卡牌|宝可梦|寶可夢|推荐|推薦|一[张張]|这[张張]|這張|[请請]|帮我|幫我|我想|想要|想买|想買|有没有|有沒有|欲しい|ほしい|探して(?:います|る)?|ください|教えて|ありますか|ですか|[找买買卡的呢吗嗎]|(?<=\p{L})[のをはが](?=\s|$)/gu;

const plain = value => String(value ?? "").normalize("NFKC").toLowerCase().replace(/é/gu, "e").replace(/['’]/gu, "'");
const digits = value => plain(value).replace(/\d+/gu, n => String(Number(n)));
// language: the last one named, so an answer ("the English one") replaces what was asked first.
function readWords(value) {
  // "V MAX" first: "MAX 215" would read as a price limit.
  let text = String(value ?? "").normalize("NFKC").replace(/\s+/gu, " ").replace(/[’‘]/gu, "'").replace(/(?<![a-z])v[ -](max|star)(?![a-z])/giu, "V$1")
    .replace(/^ ?["“'「]?new (?:collection )?question ?[:：]?/iu, " ");
  const take = (pattern, note = () => {}) => { text = text.replace(pattern, (...match) => { note(...match); return " "; }); };
  take(GRADES); take(MONEY);
  text = text.replace(/((?<![a-z])(?:v\s?max|v\s?star|ex|gx|v))(?=\d{1,3}\/)/giu, "$1 ");
  const numbers = new Map();
  take(NUMBER, (all, n, total) => numbers.set(digits(n) + "/" + digits(total), {n, total}));
  text = questionlessQuery(text).replace(/[()[\]{}。、！？!?,，;:：「」“”"・·•]+/gu, " ");
  const capitals = /\p{Ll}/u.test(String(value));
  let {named, rest} = setsNamed(text, {letters: numbers.size === 1 && capitals});
  if (named.length && !/\p{L}/u.test(rest.replace(TYPE, " "))) ({named, rest} = setsNamed(text));
  text = rest;
  const spoken = [];
  for (const [code, pattern] of Object.entries(LANGUAGE)) take(pattern, (...match) => spoken.push([match.at(-2), code]));
  take(RARITY);
  const finish = [];
  for (const [pattern, variant] of FINISH) take(pattern, () => finish.push(variant));
  let type = null;
  take(TYPE, (all, name) => { type = name.toLowerCase().replace(/[\s-]/gu, ""); });
  take(CJK_NOISE);
  const bare = [], names = [];
  for (const token of text.split(/\s+/u)) {
    const word = token.replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}♀♂'.]+$/gu, "").replace(/(?<=\p{L}{3})\.$/u, "");
    if (!word || NOISE.has(plain(word))) continue;
    const at = /^#?(\d{1,3})$/u.exec(word)?.[1] || (PROMO_NUMBER.test(word) ? word : null), code = codeSets(word);
    if (code) named.push({words: word, sets: code}); else if (at) bare.push({n: at, total: null, marked: word.startsWith("#")}); else names.push(word);
  }
  const marked = bare.filter(b => b.marked), only = bare.length === 1 ? bare[0] : marked.length === 1 ? marked[0] : null;
  return {number: numbers.size === 1 ? [...numbers.values()][0] : numbers.size ? null : only, several: numbers.size > 1 || !numbers.size && !only && bare.length > 1,
    language: spoken.sort((a, b) => a[0] - b[0]).at(-1)?.[1] || null, sets: named, type, finish, names};
}

const typeOf = card => /(?<![a-z])(vmax|vstar|ex|gx|v)$/u.exec(plain(card?.name).trim())?.[1] || null;
function numberFits(card, number) {
  const [n, total = ""] = digits(card?.collector_number).split("/"), wanted = digits(number.n), all = number.total === null ? null : digits(number.total);
  const letters = /^[a-z]+/u.exec(wanted)?.[0];
  return n === wanted && (all === null || all === total || !!letters && all === letters + total);
}
const setKey = card => `${card?.language}:${String(card?.set_code || "").toUpperCase()}`;
// The sets the words leave open: every set named must hold the card ("Pokemon 151, SV2a"); where none can, the last does.
function openSets(named) {
  return named.reduce((open, {sets}) => { if (!open) return sets; const both = open.filter(set => sets.includes(set)); return both.length ? both : sets; }, null);
}
// Which of these words the card does not carry: [] fits them all, null when it is another number.
function missing(card, words) {
  if (words.number && !numberFits(card, words.number)) return null;
  const sets = openSets(words.sets), out = [];
  if (words.language && card.language !== words.language) out.push("language");
  if (sets && !sets.includes(setKey(card))) out.push("set");
  if (words.type && typeOf(card) !== words.type) out.push("type");
  return out;
}
const finishFirst = (cards, words) => words.finish.length ? [...cards].sort((a, b) => words.finish.filter(f => f.test(b.variant)).length - words.finish.filter(f => f.test(a.variant)).length) : cards;

const OTHER_TALK = /https?:|www\.|[\r\n<>\\]|(?<![a-z])(?:ja|en):|(?<![a-z])(?:compar(?:e|ing|ison)|versus|vs|or|and|difference|cert(?:ificate)?|similar|more|another|other|same|which|why|better|(?:cards?|something|anything|one)\s+like)(?![a-z])|比较|比較|对比|對比|还是|還是|または|それとも/iu;
// Words about a Pokémon's cards in general, never part of a card's name: those questions are the catalog agent's.
const NOT_A_NAME = /^(?:who|artist|illustrat\w*|when|where|dr[ae]w\w*|best|most|new(?:est)?|old(?:est)?|latest|popular|cute(?:st)?|cool|rar(?:e|est|er)|valu\w*|invest\w*|collect\w*|story|box(?:es)?|boosters?|packs?|sealed|decks?|recent|sold|sales?|every\w*|recommend\w*|suggest\w*)$/u;
function readable(value) {
  if (typeof value !== "string" || value.length > 200) return false;
  const talk = setsNamed(withoutGradeOrPrice(value.replace(/[\r\n]/gu, "\\").normalize("NFKC"))).rest;
  return !OTHER_TALK.test(talk) && !NEGATION.test(talk);
}
// Whitespace first: long runs of it would make the price pattern slow.
const withoutGradeOrPrice = value => String(value ?? "").replace(/\s+/gu, " ").replace(GRADES, " ").replace(MONEY, " ").replace(/\s+/gu, " ").trim();
// The message names one printing, or a few, by number, set or card type: the card search can show them at once.
function namesPrinting(value) {
  if (!readable(value)) return false;
  const words = readWords(value);
  if (words.several) return false;
  if (words.number?.total) return true;
  if (!words.names.length || words.names.length > 5 || words.names.some(word => NOT_A_NAME.test(plain(word)))) return false;
  // A known name with a word more can be a card's whole name ("Shining Mew"); alone, it is every card of it.
  return !!(words.sets.length || words.type || words.number && (words.number.marked || /[a-z]/iu.test(words.number.n)) || words.names.length > 1 && words.names.some(isKnownName));
}
// Japanese cards of well-known characters who are not Pokémon carry only their Japanese name.
const PEOPLE = [["Iono", "ナンジャモ"], ["Lillie", "リーリエ"], ["Cynthia", "シロナ"], ["Marnie", "マリィ"], ["Erika", "エリカ"], ["Misty", "カスミ"], ["Serena", "セレナ"], ["Acerola", "アセロラ"],
  ["Penny", "ボタン"], ["Miriam", "ミモザ"], ["Nemona", "ネモ"], ["Rosa", "メイ"], ["Elesa", "カミツレ"], ["Skyla", "フウロ"], ["Sabrina", "ナツメ"], ["Carmine", "ゼイユ"], ["Kieran", "スグリ"], ["Lana", "スイレン"],
  ["Mallow", "マオ"], ["Raihan", "キバナ"], ["Leon", "ダンデ"], ["Bea", "サイトウ"], ["Nessa", "ルリナ"], ["Steven", "ダイゴ"], ["Giovanni", "サカキ"]];
let known = null;
function isKnownName(word) {
  known ||= new Set([...Object.values(DEX_NAMES), ...Object.keys(JA_NAMES), ...PEOPLE.flat()].map(plain));
  return known.has(plain(word).replace(/'s$/u, ""));
}
// The question gives a card's name and its full number, so the search can say for certain that there is no such card.
function namesOne(value) {
  const words = readWords(value);
  return !!words.number?.total && words.names.length > 0;
}
// The message only says which of the cards asked about: "the Japanese one", "SV2a", "215/203", "English, holo".
function refines(value) {
  if (!readable(value)) return null;
  const words = readWords(value);
  // "2" or "10" alone may be a place in the list or a grade.
  if (words.number?.total === null && !words.number.marked && !/\d{3}|[a-z]/iu.test(words.number.n)) return null;
  return !words.several && !words.names.length && (words.number || words.language || words.sets.length || words.type || words.finish.length) ? words : null;
}
// The cards shown that carry every such word, or [].
function narrow(cards, words) {
  return cards.filter(card => missing(card, words)?.length === 0 && words.finish.every(f => f.test(card.variant)));
}

module.exports = {withoutGradeOrPrice, readWords, missing, openSets, finishFirst, namesPrinting, namesOne, refines, narrow, plain, typeOf, PEOPLE};
