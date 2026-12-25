"use strict";
// Which catalog card a seller's listing is, from its title, so every shop's offers for one card stand together: results
// are products, and a platform is a fact about an offer (product decision, 2026-12-25). Used for a
// search with no card named ("Japanese PSA 10s under $300"), where each shop lists what it has.
//
// Certain or nothing. A listing under the wrong card would show one card's price as another's, so a title counts only
// where it names the card's number and its name, and nothing it says disagrees: language, number, name and total name one
// set in 99% of the catalog's 44,903 such groups. A number without its total ("#074") needs the set too. Any other
// listing stays one of its own.
const {readWords, missing, finishFirst, plain} = require("./cardWords.cjs");
const {askedFirst} = require("./rarityMark.cjs");
const {names, numberWords} = require("./cardQuestion.cjs");

const MAX_LISTINGS = 30, MAX_TITLE = 300, AT_ONCE = 4, TIME_MS = 8000;
// What sellers write around a card: the year, the game, the slab, the certificate.
const AROUND = /(?<![\d/])(?:19|20)\d\d(?![\d/])|(?<![a-z])(?:pok[eé]mon(?:\s+(?:card\s+game|tcg|cards?|center))?|tcg|gem\s*-?\s*(?:mint|mt)|graded(?:\s+card)?|cert(?:ificate)?\s*(?:no\.?|number|#)?\s*\d{6,12}|pop\s*\d+|low\s+pop|free\s+shipping|us\s+seller|1st\s+ed(?:ition|\.)?)(?![a-z])|ポケモンカード(?:ゲーム)?(?!\s*151)|ポケカ|[^\p{L}\p{N}\s#/&'’:.,☆★δ()-]/giu;
// The slab: "PSA 5 EX", "CGC 8 NM-MT". Its EX is a condition, not the card's type, and its number not the card's.
const SLAB = /(?<![a-z])(?:psa|bgs|cgc|sgc)\s*\d{1,2}(?:\.5)?(?![\d\/])(?:[\s(]*(?:(?:nm|vg|ex|gd|good|fair|pr|poor|excellent|very\s+good|near\s+mint|mint)(?:\s*[-\/]?\s*(?:mt|ex|mint|nm))?\+?)(?![a-z])\)?)?/giu;
const cleaned = title => {
  const text = title.normalize("NFKC").replace(/&amp;/giu, "&").replace(/&(?:#\d+|[a-z]+);/giu, " ").replace(SLAB, " ").replace(/(?<![\p{L}])M(?=\s+[A-Z][a-z]+\s+EX(?![a-z]))/gu, "Mega").replace(/(\d\/\d{2,3})\/(?=[a-z])/giu, "$1 ")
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
function namesCard(card, text, records) {
  const reader = names(records), own = reader.read(card.name).who, said = reader.read(text).who;
  return own.length ? own.every(who => said.includes(who)) : plain(text).includes(plain(card.name));
}

// titles: as the sellers wrote them. page(query, limit): one page of the catalog's search. Returns, for each title, the
// card (its finishes in the order the title suggests, the first one shown) or null; and the places of the titles there
// was no time for, which say nothing about their cards.
async function listingCards(titles, {page, records, language = null, now = Date.now}) {
  const until = now() + TIME_MS, pages = new Map(), rows = titles.map(() => null), unread = [];
  const read = query => { if (!pages.has(query)) pages.set(query, page(query, 60)); return pages.get(query); };
  let next = 0;
  await Promise.all(Array.from({length: Math.min(AT_ONCE, titles.length)}, async () => {
    while (next < titles.length) {
      const at = next++, asked = records.length ? lookup(titles[at], language) : null;
      if (!asked) continue;
      if (now() >= until) { unread.push(at); continue; }
      const value = await read(asked.query);
      if (value.total > value.cards.length) continue;
      const cards = value.cards.filter(card => missing(card, asked.words)?.length === 0 && namesCard(card, asked.text, records));
      if (new Set(cards.map(card => [card.language, card.set_code, card.collector_number].join(":"))).size !== 1) continue;
      rows[at] = finishFirst(askedFirst(cards, asked.text), asked.words)[0];
    }
  }));
  return {cards: rows, unread: unread.sort((a, b) => a - b)};
}
const validListings = value => Array.isArray(value) && value.length > 0 && value.length <= MAX_LISTINGS &&
  value.every(title => typeof title === "string" && title.trim().length > 0 && title.length <= MAX_TITLE);

module.exports = {listingCards, validListings, MAX_LISTINGS, MAX_TITLE};
