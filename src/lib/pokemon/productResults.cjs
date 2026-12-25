"use strict";
// Every shop's listings as products: one entry a card, with all its offers inside, cheapest first. A platform is a fact
// about an offer and never a heading (product decision, 2026-12-25). Pure and display-only.
const {soldAsCopy} = require("./originalCard.cjs");
const {variantLabel} = require("./variantLabel.cjs");

// A card's printings are products of their own: a Master Ball Pikachu isn't the plain one, at any price.
const cardKey = card => card.card_id;
const byPrice = (a, b) => a.priceMinor - b.priceMinor || a.key.localeCompare(b.key);

// listings: [{key, source, title, priceMinor, url, seller?, photoUrls?}], prices in one currency. cardOf(listing): its
// card, null for a listing that names none, false when that couldn't be looked up, undefined while it isn't known yet (it
// is left out until then).
function productResults(listings, cardOf) {
  const products = new Map(), seen = new Set();
  let waiting = 0;
  for (const listing of listings) {
    if (seen.has(listing.key) || soldAsCopy({title: listing.title, seller: {display_name: listing.seller}})) continue;
    seen.add(listing.key);
    const card = cardOf(listing);
    if (card === undefined) { waiting++; continue; }
    const key = card ? cardKey(card) : "listing:" + listing.key;
    if (!products.has(key)) products.set(key, {key, card: card || null, offers: [], ...(card === false ? {unread: true} : {})});
    products.get(key).offers.push(listing);
  }
  const rows = [...products.values()].map(product => ({...product, offers: product.offers.sort(byPrice)}));
  // Products a shopper can compare come first; a single listing Pot can't name a card for comes after them.
  return {products: rows.sort((a, b) => !a.card - !b.card || byPrice(a.offers[0], b.offers[0])), waiting};
}
// The printing in words where it sets the card apart ("Master Ball mirror"); a plain holo, a finish the catalog hasn't
// confirmed or an Unlimited print, which sellers leave unsaid, says nothing.
const finishLine = card => { const code = String(card.card_id).split(":").slice(3).join(":").replace(/^(normal|holo)_unlimited$/, "$1"); return !code || /^(?:normal|holo|standard|unverified.*)$/.test(code) ? "" : variantLabel(code); };
const offersLine = count => `${count} ${count === 1 ? "offer" : "offers"}`;

module.exports = {productResults, offersLine, finishLine};
