"use strict";
// Every shop's listings as products: one entry a card, with all its offers inside, cheapest first. A platform is a fact
// about an offer and never a heading (product decision, 2026-12-25). Pure and display-only.
const {soldAsCopy} = require("./originalCard.cjs");

const cardKey = card => [card.language, card.set_code, card.collector_number].join(":");
const byPrice = (a, b) => a.priceMinor - b.priceMinor || a.key.localeCompare(b.key);

// listings: [{key, source, title, priceMinor, url, seller?, photoUrls?}], prices in one currency. cardOf(listing): its
// card, null for a listing that names none, undefined while that isn't known yet (it is left out until then).
function productResults(listings, cardOf) {
  const products = new Map(), seen = new Set();
  let waiting = 0;
  for (const listing of listings) {
    if (seen.has(listing.key) || soldAsCopy({title: listing.title, seller: {display_name: listing.seller}})) continue;
    seen.add(listing.key);
    const card = cardOf(listing);
    if (card === undefined) { waiting++; continue; }
    const key = card ? cardKey(card) : "listing:" + listing.key;
    if (!products.has(key)) products.set(key, {key, card, offers: []});
    products.get(key).offers.push(listing);
  }
  const rows = [...products.values()].map(product => ({...product, offers: product.offers.sort(byPrice)}));
  // Products a shopper can compare come first; a single listing Pot can't name a card for comes after them.
  return {products: rows.sort((a, b) => !a.card - !b.card || byPrice(a.offers[0], b.offers[0])), waiting};
}
const offersLine = count => `${count} ${count === 1 ? "offer" : "offers"}`;

module.exports = {productResults, offersLine};
