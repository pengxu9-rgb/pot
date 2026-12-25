"use strict";
// A rarity mark in the shopper's words ("Mew ex SAR 151 PSA 10") is left out of the catalog query on purpose: the
// catalog would apply it as a strict title word. The answer then listed every Mew ex printing with the SAR third
// (walkthrough 3, 2026-12-09). The mark now orders the printings whose catalog rarity it names first. It never
// removes a card: catalog rarity names differ by provider and language.
const {rarityLabel, isAltArt} = require("./rarityLabel.cjs");
const {TIERS, MARK_NAMES, markMayName} = require("./rarityTiers.cjs");

function namedMarks(text) {
  if (typeof text !== "string") return [];
  const words = text.normalize("NFKC").toUpperCase().split(/[^A-Z0-9]+/u);
  return MARK_NAMES.filter(mark => words.includes(mark));
}

function rarityFirst(cards, text) {
  const marks = namedMarks(text);
  return marks.length === 1 ? markFirst(cards, marks[0]) : cards;
}
// 2: the card's record has the mark itself; 1: a provider's name that may mean it; 0: neither.
function markOn(card, mark) {
  // A Japanese Scarlet & Violet card is compared by the Japanese code it shows ("UR · gold"), not the provider's name.
  const code = /^([A-Z]{2,3}) · /.exec(rarityLabel(card));
  if (code) return code[1] === mark ? 2 : 0;
  return String(card?.rarity || "").toUpperCase().split(/[^A-Z]+/u).includes(mark) ? 2 : markMayName(mark, card?.rarity) ? 1 : 0;
}
function markFirst(cards, mark) {
  if (!Array.isArray(cards) || cards.length < 2 || !MARK_NAMES.includes(mark)) return cards;
  const named = card => markOn(card, mark) > 0;
  const first = cards.filter(named);
  if (!first.length || first.length === cards.length) return cards;
  return [...first, ...cards.filter(card => !named(card))];
}

// Cards that match by a test go first, in their order; nothing is removed. All or none matching changes nothing.
function partition(cards, test) {
  const first = cards.filter(test);
  if (!first.length || first.length === cards.length) return cards;
  return [...first, ...cards.filter(card => !test(card))];
}

// The record marks an alternate art in two ways: isAltArt for English cards, and "SA" in a Japanese card's variant.
const marksAltArt = card => isAltArt(card) || /(?:^|_)sa(?:_|$)/u.test(String(card?.variant || ""));
// Art and rarity as shoppers say them about cards already shown, each with what a card's record says to it (as markOn).
// "Full art" is in no record. Longer names first: "special illustration rare" is not an "illustration rare".
const stored = card => String(card?.rarity || "").trim().toLowerCase();
const variant = pattern => card => pattern.test(String(card?.variant || "")) || pattern.test(stored(card)) ? 2 : 0;
const word = names => new RegExp(`(?<![a-z\\d])(?:${names})(?![a-z\\d])`, "giu");
const LOOKS = [
  [new RegExp(word("alt(?:ernate|ernative)?(?:[\\s-]*(?:full[\\s-]*)?arts?)?|sa").source + "|スペシャルアート|[异異][图圖画畫]", "giu"), card => marksAltArt(card) ? 2 : 0, true],
  [new RegExp(word("full[\\s-]*arts?").source + "|フルアート|全[图圖]", "giu"), () => 0],
  [new RegExp(word("rainbow(?:\\s+rare)?").source + "|レインボー|彩虹", "giu"), variant(/rainbow/u)],
  [new RegExp(word("gold(?:en)?(?:\\s+rare)?").source + "|ゴールド|金色?", "giu"), card => Math.max(variant(/gold/u)(card), /gold/iu.test(rarityLabel(card)) ? 2 : 0)],
  [word("special\\s+(?:illustration|art)\\s+rares?|sir"), card => markOn(card, "SAR")],
  [word("(?:illustration|art)\\s+rares?|ir"), card => markOn(card, "AR")],
  [word("character\\s+super\\s+rares?"), card => markOn(card, "CSR")], [word("character\\s+rares?"), card => markOn(card, "CHR")],
  ...[["double", "RR"], ["triple", "RRR"], ["super", "SR"]].map(([name, mark]) => [word(name + "\\s+rares?"), card => markOn(card, mark)]),
  ...["secret", "ultra", "hyper"].map(name => [word(name + "\\s+rares?"), card => stored(card).endsWith(name + " rare") ? 2 : 0]),
  ...TIERS.map(tier => tier.code).filter(code => code !== "S").map(code => [word(code + "s?"), card => markOn(card, code)]),
];
// The art and rarity words in a text, the text without them, and how well a card's record carries them all (0: not).
function looksIn(text) {
  const said = [], tests = [];let rest = text, altArt = false;
  for (const [pattern, test, alternate] of LOOKS) rest = rest.replace(pattern, match => { said.push(match.trim()); tests.push(test); altArt ||= !!alternate; return " "; });
  return {said, rest, altArt, carried: card => Math.min(...tests.map(test => test(card)))};
}

// Walkthrough 7 (2026-12-09): "Umbreon VMAX alt art Evolving Skies" listed three Umbreon V cards beside the VMAX
// cards, in the catalog's order, and the alt art came last. The shopper's own words now order the list: a card whose
// whole name the question contains goes first ("Umbreon VMAX" matches; "Umbreon V" does not, the next letter is "M"),
// and among those an alternate art goes first when the question asks for one. A rarity mark still orders as before.
const ALT_ART = /\b(?:alt(?:ernate|ernative)?(?:[\s-]*arts?)?)\b/iu;
function nameIn(text, name) {
  if (typeof name !== "string" || !name.trim()) return false;
  const escaped = name.normalize("NFKC").trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, "u").test(text);
}
// request: the chat's shopper request (shopperRequest.cjs). Its rarity mark, alternate art and card language order the
// cards, so a follow-up ("the Evolving Skies one") keeps the order its question asked for; the name still comes from the
// words of this turn. Without a request, the words alone order them, as before.
function askedFirst(cards, text, request = null) {
  if (!Array.isArray(cards) || cards.length < 2) return cards;
  const words = typeof text === "string" ? text.normalize("NFKC").toLowerCase() : "";
  const q = request?.qualifiers;
  let ordered = request ? markFirst(cards, q?.rarity_mark) : rarityFirst(cards, text);
  if (request ? q?.alt_art === true : ALT_ART.test(words)) ordered = partition(ordered, marksAltArt);
  if (request?.language === "ja" || request?.language === "en") ordered = partition(ordered, card => card?.language === request.language);
  return words ? partition(ordered, card => nameIn(words, card?.name)) : ordered;
}

module.exports = {rarityFirst, namedMarks, askedFirst, marksAltArt, looksIn, MARK_NAMES};
