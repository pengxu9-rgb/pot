"use strict";
// The English name shown under a Japanese card's own name, from Pot's reviewed species lists (pokeinvestMatch.cjs), or
// null. Live walkthrough (2026-12-08): Japanese cards showed only "リザードンex". Display only: the catalog name stays
// the card's identity, and a name the lists do not cover gets no guess.
const {japaneseName} = require("./pokeinvestMatch.cjs");

function englishName(card) {
  if (card?.language !== "ja" || typeof card.name !== "string") return null;
  const english = japaneseName(card.name.normalize("NFKC"))?.name || null;
  return english && english !== card.name ? english : null;
}

module.exports = {englishName};
