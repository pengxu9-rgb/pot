"use strict";
// Which catalog card a seller's listing is, from its title, so every shop's offers for one card stand together: results
// are products, and a platform is a fact about an offer (product decision, 2026-12-25). Used for a
// search with no card named ("Japanese PSA 10s under $300"), where each shop lists what it has.
//
// Certain or nothing. A listing under the wrong card would show one card's price as another's, so a title counts only
// where it names the card's number and its name, and nothing it says disagrees, by the same refusals the card's own eBay
// check has (ebayPrintingMatch.cjs): another set, finish or Pokémon, a lot, a case. Language, number, name and total name one
// set in 99% of the catalog's 44,903 such groups. A number without its total ("#074") needs the set too. Any other
// listing stays one of its own.
const {readWords, missing, plain} = require("./cardWords.cjs");
const {readTitle} = require("./titleClaims.cjs");
const {printingSearch, refusesPrinting} = require("./ebayPrintingMatch.cjs");
const {names, numberWords, FORMS} = require("./cardQuestion.cjs");
const {printingWords, printingParts} = require("./printingWords.cjs");

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MAX_LISTINGS = 30, MAX_TITLE = 300, AT_ONCE = 4, TIME_MS = 8000;
// What sellers write around a card: the year, the game, the slab, the certificate.
const AROUND = /(?<![\d/])(?:19|20)\d\d(?![\d/])|(?<![a-z])(?:pok[eé]mon(?:\s+(?:card\s+game|tcg|cards?|center))?|tcg|gem\s*-?\s*(?:mint|mt)|graded(?:\s+card)?|cert(?:ificate)?\s*(?:no\.?|number|#)?\s*\d{6,12}|pop\s*\d+|low\s+pop|free\s+shipping|us\s+seller|1st\s+ed(?:ition|\.)?)(?![a-z])|ポケモンカード(?:ゲーム)?(?!\s*151)|ポケカ|[^\p{L}\p{N}\s#/&'’:.,☆★δ()-]/giu;
// The slab: "PSA 5 EX", "CGC 8 NM-MT". Its EX is a condition, not the card's type, and its number not the card's.
const SLAB = /(?<![a-z])(?:psa|bgs|cgc|sgc)\s*\d{1,2}(?:\.5)?(?![\d\/])(?:[\s(]*(?:(?:nm|vg|ex|gd|good|fair|pr|poor|excellent|very\s+good|near\s+mint|mint)(?:\s*[-\/]?\s*(?:mt|ex|mint|nm))?\+?)(?![a-z])\)?)?/giu;
const cleaned = title => {
  const text = title.normalize("NFKC").replace(/&amp;/giu, "&").replace(/&(?:#\d+|[a-z]+);/giu, " ").replace(SLAB, " ").replace(/(?<![\p{L}])M(?=\s+[A-Z][a-z]+\s+EX(?![a-z]))/gu, "Mega").replace(/(\d\/\d{2,3})\/(?=[a-z])/giu, "$1 ")
    .replace(/(?<=\p{Script=Katakana}[XY])(?=ex(?![a-z]))/giu, " ") // メガリザードンXex
    .replace(AROUND, " "), said = new Set();
  // Sellers write the number twice ("#4 … 4/102 4/102"): once is enough.
  return text.replace(/#?(?<![\p{L}\p{N}\/.])\d{1,3}(?:\/\d{1,3})?(?![\p{L}\p{N}\/.])/gu, number => { const own = number.replace(/^#?0*/u, ""); if (said.has(own)) return " "; said.add(own); return number; })
    .replace(/\s+/gu, " ").trim();
};

// The one question the catalog is asked for a title, or null when the title can't name one card.
function lookup(title, language) {
  const text = cleaned(title), words = readWords(text);
  if (!words.language && language) words.language = language;
  const {number, sets} = words;
  if (!number || words.several || words.foreign || !number.total && !(sets.length && /\d/u.test(number.n))) return null;
  const code = number.total ? [] : [...new Set(sets.at(-1).sets)].filter(set => !words.language || set.startsWith(words.language + ":"));
  if (!number.total && code.length !== 1) return null;
  return {text, words, query: number.total ? numberWords(number).join(" ") : [code[0].slice(0, 2), code[0].slice(3), numberWords(number)[0]].join(" ")};
}
// メガリザードンXex: its type is written onto the X.
const typed = card => ({...card, name: String(card.name).replace(/(?<=\p{Script=Katakana}[XY])(?=ex$)/u, " ")});
// The catalog's names are read once and kept; the seller's title is not (eBay's are never stored).
function namesCard(card, text, records) {
  const reader = names(records), own = reader.read(card.name).who, said = reader.read(text, false).who;
  if (!own.length) return plain(text).includes(plain(card.name));
  if (!own.every(who => said.includes(who))) return false;
  // "Mega Charizard" is not Charizard; the "Mega" of the set Mega Dream ex says nothing.
  const words = plain(text), called = own.flatMap(who => [who.english, who.japanese]).map(name => escape(plain(name))).join("|");
  return !FORMS.some(form => !own.some(who => who.english === form[0]) && new RegExp(`(?:${form.map(name => escape(plain(name))).join("|")})\\s*(?:${called})`, "u").test(words));
}

// Not the plain card: a stamped or tournament copy has a price of its own, a case or a pair is no single card, and Base
// Set 2 or an Italian copy has the same picture and its own number.
const NOT_THIS_CARD = /(?<![a-z])(?:staff|pre-?release|championships?|metal|case(?!\s+hit)|pair|duo|trio|sequential|base\s+set\s+(?:ii|2)|italian[ao]|fran[cç]ais|deutsch|espa[nñ]ol|portugu[eê]s)(?![\p{L}\d])/iu;
// "1st Ed.", "1st Editon" and "Edition 1" are 1st Edition, "RH" is a reverse holo, and the "MEW" of "MEW EN-151" is the set's code, not the Pokémon (whose own number is 151/165).
const asRead = title => title.normalize("NFKC").replace(/(?<![a-z])(?:rev(?:[\s-]+holo)?|r\/?h)(?![a-z])/giu, "Reverse Holo")
  .replace(/(?<![a-z\d])(?:1\s*st\.?|first|frist)[\s-]*ed[a-z]{0,8}(?![a-z])\.?|(?<![\d.\/])1\.?\s+edition(?![a-z])|(?<![a-z])edition\s+1(?![\d\/])/giu, "1st Edition").replace(/shadow[\s-]*les+(?![a-z])/giu, "Shadowless")
  // A mirror or a parallel is the reverse; a Monster Ball is the Poké Ball.
  .replace(/(?<![a-z])(?:(?<!silver\s+)mirror|parallel(?!\s+city))(?![a-z])|パラレル(?!シティ)/giu, "Reverse Holo").replace(/monster\s*ball|pok[eé]mon\s+ball|モンボ/giu, "Poke Ball").replace(/マスボ/gu, "Master Ball").replace(/(?<![a-z])mew(?=[\s-]*(?:en[\s-]*)?151(?![\/\d]))|(?<=(?<![\d\/#])151[\s-]{0,3})mew(?![a-z])(?!\s*ex(?![a-z]))/giu, " ");
// The printing of one numbered card a title means. A finish of its own (reverse, Master Ball, 1st Edition, Shadowless…)
// counts only where the title names it, and one the title names must be the card's. Two left over: not known.
const PLAIN_FINISH = new Set(["normal", "holo", "standard", "unlimited"]);
// What another finish says without a word: a pattern of balls is a reverse, and Base Set's 1st Edition is Shadowless.
const SAYS = {...Object.fromEntries(["masterball", "pokeball", "loveball", "friendball", "quickball", "duskball", "team-rocket", "energy"].map(part => [part, "reverse"])), "1st": "shadowless"};
const unconfirmed = card => /^unverified/u.test(card.variant);
function printingOf(cards, title, records) {
  const text = asRead(title), read = readTitle(text), known = cards.filter(card => !unconfirmed(card));
  const said = new Set(read.finishes.map(finish => ({"1st_edition": "1st", stamp: "logo"})[finish] || finish));
  const rivals = known.length ? known : cards;
  // What every printing of the number has tells none of them apart.
  const shared = part => rivals.every(card => printingParts(card).includes(part));
  const rows = rivals.flatMap(card => {
    const target = printingSearch(card), parts = unconfirmed(card) ? [] : printingParts(card), words = printingWords(text, card), told = new Set([...said, ...words.filter(word => word.needed).map(word => word.part)].flatMap(part => [part, SAYS[part]]).concat(words.map(word => word.part)));
    if (!target || [...said].some(part => !PLAIN_FINISH.has(part) && !parts.includes(part)) || words.some(({part, needed}) => needed && !parts.includes(part))) return [];
    if (refusesPrinting({...target, pokemon: names(records).read(card.name).who.map(who => who.english)}, text, read)) return [];
    return [{card, extra: parts.filter(part => !PLAIN_FINISH.has(part) && !told.has(part) && !shared(part)).length}];
  });
  const least = Math.min(...rows.map(row => row.extra)), best = rows.filter(row => row.extra === least);
  // Several unconfirmed records of one number are one card to a shopper.
  if (best.length > 1) return best.every(row => unconfirmed(row.card)) ? best[0].card : null;
  // Left with a finish the title doesn't name, because the plain copy was refused: a guess.
  return best.length && least === 0 ? best[0].card : null;
}

// titles: as the sellers wrote them. page(query, limit, signal): one page of the catalog's search. Returns, for each
// title, the card or null; and the places of the titles whose card could not be looked up (a read that failed, or no
// time left), which says nothing about them.
async function listingCards(titles, {page, records, language = null, timeMs = TIME_MS}) {
  const rows = titles.map(() => null), unread = [], pages = new Map(), over = new AbortController();
  let timer;
  const ended = new Promise(resolve => { timer = setTimeout(() => { over.abort(); resolve(null); }, timeMs); });
  const read = query => {
    if (!pages.has(query)) pages.set(query, Promise.race([Promise.resolve().then(() => page(query, 60, over.signal)).catch(() => null), ended]));
    return pages.get(query);
  };
  let next = 0;
  try {
    await Promise.all(Array.from({length: Math.min(AT_ONCE, titles.length)}, async () => {
      while (next < titles.length) {
        const at = next++, title = titles[at], asked = records.length && !NOT_THIS_CARD.test(title) ? lookup(title, language) : null;
        // A Japanese card in a search for English ones is not what was asked for; it stays a listing of its own.
        if (!asked || language && asked.words.language !== language) continue;
        const value = over.signal.aborted ? null : await read(asked.query);
        if (!value) { unread.push(at); continue; }
        if (value.total > value.cards.length) continue;
        const cards = value.cards.filter(card => missing(typed(card), asked.words)?.length === 0 && namesCard(card, asked.text, records));
        if (new Set(cards.map(card => [card.language, card.set_code, card.collector_number].join(":"))).size !== 1) continue;
        rows[at] = printingOf(cards, title, records);
      }
    }));
  } finally { clearTimeout(timer); }
  return {cards: rows, unread: unread.sort((a, b) => a - b)};
}
const validListings = value => Array.isArray(value) && value.length > 0 && value.length <= MAX_LISTINGS &&
  value.every(title => typeof title === "string" && title.trim().length > 0 && title.length <= MAX_TITLE);

module.exports = {listingCards, validListings, MAX_LISTINGS, MAX_TITLE};
