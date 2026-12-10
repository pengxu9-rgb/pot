"use strict";
// A rarity mark in the shopper's words ("Mew ex SAR 151 PSA 10") is left out of the catalog query on purpose: the
// catalog would apply it as a strict title word. The answer then listed every Mew ex printing with the SAR third
// (walkthrough 3, 2026-12-09). The mark now orders the printings whose catalog rarity it names first. It never
// removes a card: catalog rarity names differ by provider and language.
const {rarityLabel, isAltArt} = require("./rarityLabel.cjs");
const MARKS = {
  SAR: [/^special illustration rare$/],
  AR: [/^illustration rare$/],
  SR: [/^super rare$/, /^ultra rare$/],
  UR: [/hyper rare$/, /^ultra rare$/],
  HR: [/hyper rare$/],
  RR: [/^double rare$/],
  RRR: [/^triple rare$/],
  CHR: [/^character (?:holo )?rare$/],
  CSR: [/^character super rare$/],
  ACE: [/^ace spec rare$/],
};

function namedMarks(text) {
  if (typeof text !== "string") return [];
  const words = text.normalize("NFKC").toUpperCase().split(/[^A-Z0-9]+/u);
  return Object.keys(MARKS).filter(mark => words.includes(mark));
}

function rarityFirst(cards, text) {
  const marks = namedMarks(text);
  return marks.length === 1 ? markFirst(cards, marks[0]) : cards;
}
function markFirst(cards, mark) {
  if (!Array.isArray(cards) || cards.length < 2 || !Object.hasOwn(MARKS, mark ?? "")) return cards;
  const marks = [mark];
  // A Japanese Scarlet & Violet card is compared by the Japanese code it shows ("UR · gold"), not the provider's name.
  const named = card => {
    const code = /^([A-Z]{2,3}) · /.exec(rarityLabel(card));
    if (code) return code[1] === marks[0];
    return typeof card?.rarity === "string" && MARKS[marks[0]].some(rule => rule.test(card.rarity.trim().toLowerCase()));
  };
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

// Walkthrough 7 (2026-12-09): "Umbreon VMAX alt art Evolving Skies" listed three Umbreon V cards beside the VMAX
// cards, in the catalog's order, and the alt art came last. The shopper's own words now order the list: a card whose
// whole name the question contains goes first ("Umbreon VMAX" matches; "Umbreon V" does not, the next letter is "M"),
// and among those an alternate art goes first when the question asks for one. A rarity mark still orders as before.
const ALT_ART = /\b(?:alt(?:ernate|ernative)?[\s-]*arts?)\b/iu;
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
  if (request ? q?.alt_art === true : ALT_ART.test(words)) ordered = partition(ordered, isAltArt);
  if (request?.language === "ja" || request?.language === "en") ordered = partition(ordered, card => card?.language === request.language);
  return words ? partition(ordered, card => nameIn(words, card?.name)) : ordered;
}

const MARK_NAMES = Object.freeze(Object.keys(MARKS));
module.exports = {rarityFirst, namedMarks, askedFirst, MARK_NAMES};
