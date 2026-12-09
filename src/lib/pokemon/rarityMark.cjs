"use strict";
// A rarity mark in the shopper's words ("Mew ex SAR 151 PSA 10") is left out of the catalog query on purpose: the
// catalog would apply it as a strict title word. The answer then listed every Mew ex printing with the SAR third
// (walkthrough 3, 2026-12-09). The mark now orders the printings whose catalog rarity it names first. It never
// removes a card: catalog rarity names differ by provider and language.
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
  if (!Array.isArray(cards) || cards.length < 2) return cards;
  const marks = namedMarks(text);
  if (marks.length !== 1) return cards;
  const named = card => typeof card?.rarity === "string" && MARKS[marks[0]].some(rule => rule.test(card.rarity.trim().toLowerCase()));
  const first = cards.filter(named);
  if (!first.length || first.length === cards.length) return cards;
  return [...first, ...cards.filter(card => !named(card))];
}

module.exports = {rarityFirst, namedMarks};
