"use strict";
// Finds the printings a shopper's question names, for the app's catalog search (liveCatalog.cjs). The catalog matches a
// card's own words, all of them, and refuses a number with no set code beside it. So the question is read here first
// (cardWords.cjs), the catalog is asked only for what it can match, and every card it returns is checked against the
// whole question again. No card is made up: each one is the catalog's own record.
const {readWords, missing, openSets, finishFirst, plain, PEOPLE} = require("./cardWords.cjs");
const {catalogNames} = require("./chineseNames.cjs");

// A full page costs the catalog up to half a second. At most 33 cards share a number; more than 36 of a name are not a
// few, and are left to the catalog's own list.
const PAGE = {number: 60, name: 36};
const NATIVE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A form stands before the name: "Mega Gengar" is メガゲンガー, one word, where the name alone would not be read.
const FORMS = [["Mega", "メガ"], ["Primal", "ゲンシ"], ["Alolan", "アローラ"], ["Galarian", "ガラル"], ["Hisuian", "ヒスイ"], ["Paldean", "パルデア"]];

// records: the reviewed English and Japanese species names (shopperCatalogPrinting.cjs speciesNames).
function nameTable(records) {
  const byName = new Map();
  for (const [, english, japanese] of [...records, ...[...PEOPLE, ...FORMS].map(([english, japanese]) => [null, english, japanese])]) {
    const who = {english, japanese};
    byName.set(plain(english), who); byName.set(plain(japanese), who);
  }
  const kana = "[\\u30a1-\\u30fa\\u30fc]", form = FORMS.map(([, japanese]) => japanese).join("|"), start = `(?:(?<!${kana})|(?<=(?<!${kana})(?:${form})))`;
  const pattern = new RegExp([...byName.keys()].sort((a, b) => b.length - a.length).map(name => NATIVE.test(name) ?
    `${start}${escape(name)}${FORMS.some(([, japanese]) => japanese === name) ? "" : `(?!${kana})`}` : `(?<![a-z\\d])${escape(name)}(?:'s)?(?![a-z\\d])`).join("|"), "gu");
  const known = new Map();
  // Who a text names, and the text without them.
  const read = text => {
    const own = plain(text).replace(/^m (?=[a-z])/u, "mega "); // "M Charizard EX", as XY cards print it
    if (known.has(own)) return known.get(own);
    const who = [], rest = own.replace(pattern, name => { const one = byName.get(name) || byName.get(name.slice(0, -2)); if (!who.includes(one)) who.push(one); return " "; });
    const value = {who, rest: rest.split(/\s+/u).filter(word => /[\p{L}\p{N}]/u.test(word))};
    if (known.size > 5000) known.clear();
    known.set(own, value); return value;
  };
  // One letter wrong, missing, added or swapped ("Umberon", "Charzard"), in a name of six letters or more.
  const close = word => {
    if (word.length < 6 || NATIVE.test(word)) return null;
    const near = new Set([...byName].filter(([name]) => name.length >= 6 && oneSlip(word, name)).map(([, who]) => who));
    return near.size === 1 ? [...near][0] : null;
  };
  return {read, close};
}
function oneSlip(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2);
}
let table = null, tableOf = null;
const names = records => tableOf === records ? table : (tableOf = records, table = nameTable(records));

const pad = n => /^\d+$/u.test(n) ? n.padStart(3, "0") : n;
// "215/" and "/203" are read as two words of the card's own text. Together, "215/203" with no set code beside it finds
// nothing. A lettered number's total is stored in another form (TG23/0030), so only its own half is asked for.
const numberWords = ({n, total}) => total === null || !/^\d+$/u.test(n) ? [pad(n) + "/"] : [pad(n) + "/", "/" + pad(total)];
const wordsOf = name => plain(name).split(/[\s()[\]]+/u);
// A Japanese name has no spaces, so a word of it can stand anywhere in it.
const one = word => word.replace(/'?s$/u, "");
const carries = (own, word) => own.some(w => w === word || one(w) === one(word) || /[^\x00-\x7f]/u.test(word) && w.includes(word));

// What of the question a card does not carry, as {words, cost}; null when it is another card.
function misses(card, words, asked, lookup, unread) {
  const out = missing(card, words);
  if (!out) return null;
  const own = lookup.read(card.name);
  if (asked.who.some(who => !own.who.includes(who))) return null;
  const nameWords = wordsOf(card.name), otherWords = plain([card.set_name, card.set_code, card.rarity, String(card.collector_number).split("/")[0]].filter(Boolean).join(" ")).split(/\s+/u);
  const lost = asked.rest.filter(word => !carries(nameWords, word) && !carries(otherWords, word));
  if (!asked.who.length && asked.rest.length && !asked.rest.some(word => carries(nameWords, word)) &&
    !(unread && card.language === "ja" && !own.who.length)) return null;
  return {out, lost, cost: lost.length + out.reduce((sum, name) => sum + (name === "type" ? 2 : 3), 0)};
}
const TYPES = {ex: "ex", gx: "GX", v: "V", vmax: "VMAX", vstar: "VSTAR"};
function searchedFor(words, named, {out = []} = {}, number = true) {
  return [words.language && !out.includes("language") ? {ja: "Japanese", en: "English"}[words.language] : "", ...named,
    words.type && !out.includes("type") ? TYPES[words.type] : "", ...(out.includes("set") ? [] : words.sets.map(s => s.words)),
    number && words.number ? words.number.n + (words.number.total ? "/" + words.number.total : "") : ""].filter(Boolean).join(" ");
}

// The question without a grade, a price or the question's own words, for the catalog to match as it is, where it names a
// Pokémon or a known character: any other words left over matched unrelated cards (live persona test 2026-11-26).
function plainQuestion(query, records) {
  const words = readWords(catalogNames(query).text), {who = [], rest = []} = records.length ? names(records).read(words.names.join(" ")) : {};
  if (words.several || !who.length) return "";
  return [words.language, ...(words.language === "ja" ? [...who.map(one => one.japanese), ...rest] : words.names), words.type, ...words.sets.map(s => s.words), words.number && [words.number.n, words.number.total].filter(Boolean).join("/")].filter(Boolean).join(" ");
}

// page(query, limit) reads one page of the catalog's search. Returns {value, cards, searched}, cards in the order to
// show, or null when the question names no printing this can find. searched: the part of the question the cards carry,
// when that is not all of it; only given where near is true, for a caller that shows it beside the choices.
async function findPrintings(query, {page, records, near = false}) {
  const text = catalogNames(query).text, words = readWords(text);
  if (words.several || !records.length) return null;
  const lookup = names(records);
  let spelled = words.names, asked = lookup.read(spelled.join(" ")), value = null;
  const pages = async queries => {
    const cards = [], limit = words.number ? PAGE.number : PAGE.name;
    for (const q of queries) { value = await page(q, limit); if (value.total > value.cards.length) return null; cards.push(...value.cards.filter(c => !cards.some(o => o.card_id === c.card_id))); }
    return cards;
  };
  // One question for English cards and one for Japanese ones, each by the name that card prints.
  const byName = (number, language_ = words.language) => {
    const sets = openSets(words.sets), number_ = number ? numberWords(number) : [], type = words.type ? [words.type] : [];
    const code = sets?.length === 1 ? [sets[0].slice(3)] : [];
    if (!asked.who.length && asked.rest.length) return [[language_, ...asked.rest, ...type, ...code, ...number_].filter(Boolean).join(" ")];
    const native = spelled.some(word => NATIVE.test(word));
    if (!native && asked.rest.length) return [[language_, ...spelled.map(plain), ...type, ...code, ...number_].filter(Boolean).join(" ")];
    return ["en", "ja"].filter(language => (!language_ || language_ === language) && !(native && language === "en") && (!sets || sets.some(set => set.startsWith(language + ":"))))
      .map(language => {
        const own = (sets || []).filter(set => set.startsWith(language + ":")).map(set => set.slice(3));
        return [language, ...asked.who.map(who => language === "ja" ? who.japanese : who.english), ...type, ...(own.length === 1 ? own : []), ...asked.rest, ...number_].join(" ");
      });
  };
  // aliased: the catalog matched every word itself. On a Japanese card, an English one is another name it knows it by; on
  // any other card the word must be there whole ("go" also matched "gold").
  const best = (cards, {fixed = false, unread = false, aliased = false} = {}) => {
    const rows = (cards || []).map(card => ({card, miss: misses(card, words, aliased && card.language === "ja" ? {...asked, rest: asked.rest.filter(word => NATIVE.test(word) || /\d/u.test(word))} : asked, lookup, unread)})).filter(row => row.miss && !(aliased && row.miss.lost.length));
    if (!rows.length) return null;
    const cost = Math.min(...rows.map(row => row.miss.cost));
    if ((cost || fixed) && !near) return null;
    let chosen = rows.filter(row => row.miss.cost === cost);
    // A name typed in Japanese is the Japanese card's own.
    if (!words.language && spelled.some(word => NATIVE.test(word)) && chosen.some(row => row.card.language === "ja")) chosen = chosen.filter(row => row.card.language === "ja");
    // A finish none of them has: they are choices, not that card.
    const finish = words.finish.every(f => chosen.some(row => f.test(row.card.variant)));
    if (!finish && !near) return null;
    return {value, cards: finishFirst(chosen.map(row => row.card), words), searched: cost || fixed || !finish ? searchedFor(words, nameOn(chosen[0].card), chosen[0].miss) : null};
  };
  // The typed words the card's own name carries.
  const nameOn = card => spelled.filter(word => lookup.read(word).who.length || carries(wordsOf(card.name), plain(word)));
  const respell = () => {
    const fixed = spelled.map(word => lookup.read(word).who.length ? null : lookup.close(plain(word)));
    if (!fixed.some(Boolean)) return false;
    spelled = spelled.map((word, i) => fixed[i]?.english || word); asked = lookup.read(spelled.join(" ")); return true;
  };

  if (words.number?.total) {
    // The number says which card; "shiny" is its rarity, named unevenly.
    spelled = spelled.filter(word => !/^(?:shiny|色違いの?|色ちがいの?)$/iu.test(word)); asked = lookup.read(spelled.join(" "));
    // Every card with this number, in any set and either language: 33 at the most.
    const numbered = await pages([numberWords(words.number).join(" ")]);
    let found = best(numbered);
    // A name the catalog knows only as another name of the card.
    if (!found && !asked.who.length && asked.rest.length && numbered?.length) {
      const known = new Set((await pages(byName(words.number)) || []).map(card => card.card_id)), rest = asked.rest;
      asked = {who: [], rest: []}; found = best(numbered.filter(card => known.has(card.card_id))); asked = {who: [], rest};
    }
    if (!found && near && respell()) found = best(numbered, {fixed: true});
    // A Japanese trainer card named in English: Pot can't read its name, so its number alone makes it a choice.
    if (!found && near && !words.type) found = best(numbered, {unread: true});
    if (found || !near || !asked.who.length || !(words.type || words.sets.length)) return found;
    // No such number on this card: the card's other printings, closest number first, are choices and never a match.
    const {number} = words, half = card => card.collector_number.split("/");
    const others = {...words, number: null}, cards = (await pages(byName(null)) || []).filter(card => misses(card, others, {...asked, rest: []}, lookup)?.cost === 0);
    const closest = cards.filter(card => half(card)[0] === pad(number.n) || half(card)[1] === pad(number.total));
    const shown = closest.length ? closest : cards.length <= 12 ? cards : [];
    return shown.length ? {value, cards: shown, searched: searchedFor(words, nameOn(shown[0]), {}, false)} : null;
  }
  const enough = () => words.number ? asked.who.length || asked.rest.length || words.sets.length
    : (asked.who.length || asked.rest.length > 1 || asked.rest.length && words.sets.length) && (asked.rest.length || words.type || words.sets.length || near && words.language);
  let found = enough() ? best(await pages(byName(words.number)), {aliased: true}) : null;
  if (!found && near && respell() && enough()) found = best(await pages(byName(words.number)), {fixed: true});
  // Words no card of that name carries: its cards for the rest of the question are choices.
  if (!found && near && asked.who.length && asked.rest.length && (words.number || words.type || words.sets.length)) {
    const all = asked;
    asked = {who: all.who, rest: []}; const cards = await pages(byName(words.number)); asked = all;
    found = best(cards);
  }
  // "Japanese Umbreon VMAX Evolving Skies": that set has no Japanese card, so its English ones are choices.
  if (!found && near && words.language && words.sets.length && enough()) found = best(await pages(byName(words.number, null)));
  return found;
}
module.exports = {findPrintings, plainQuestion, oneSlip};
