"use strict";
// The offers behind the tile a shopper opened, as rows of the card's own list. The tile said "3 offers", so its page
// lists those three at once, before its own check answers, and keeps any that check doesn't find again. Page-only, like
// eBay's rows (ebayHubOffers.cjs); a shop's row links to the shop and is never a way to check out (no shopify_catalog).
const {ebayHubOffers} = require("./ebayHubOffers.cjs");
const {gradeClaim, titleIdentity, TTL} = require("./shopifyCatalog.cjs");
const {printingSearch, matchesPrinting} = require("./ebayPrintingMatch.cjs");

const EBAY_FRESH_MS = 5 * 60_000;

function shopRow(offer, card) {
  const id = String(offer.key).split("/").at(-1), read = Date.parse(offer.observedAt);
  if (!/^\d+$/.test(id) || !Number.isFinite(read)) return null;
  const observed_at = new Date(read).toISOString(), ref = "shopify-catalog:" + offer.key, proof = titleIdentity(card, offer.title, offer.url, observed_at, ref);
  return {
    offer_id: "shopify:" + id, source: "shopify", native_id: id, card_id: card.card_id, title: offer.title, url: offer.url,
    price_minor: offer.priceMinor, currency: "USD", availability: "available", observed_at, fresh_until: new Date(read + TTL).toISOString(), scope: "listing",
    identity_status: proof.status === "conflict" ? "identity_conflict" : "unverified_candidate", identity_evidence: proof, grade: gradeClaim(offer.title), listing_quantity: null,
    seller: offer.seller ? {id: null, display_name: String(offer.seller).slice(0, 160), url: null, evidence_ref: ref, observed_at, reputation: null} : null,
    listing_photos: (offer.photoUrls || []).map(url => ({url, role: "listing_photo", listing_url: offer.url, evidence_ref: ref, observed_at})),
  };
}

// A tile's eBay listing named the card's number and name, not always its set (listingCards.cjs): the row says which.
function ebayRow(offer, card) {
  const target = printingSearch(card);
  return ebayHubOffers({mode: "live", observedAt: offer.observedAt, offers: [offer]}, card).map(row => target && matchesPrinting(target, offer.title) ? row : {...row, ebay_title_names: "number"});
}

// seen: the tile's listings (useListingProducts.ts), each with the time it was read.
function seenHubOffers(seen, card) {
  if (!seen || !card?.card_id || seen.cardId !== card.card_id) return [];
  return [...seen.offers.filter(offer => offer.source === "ebay").flatMap(offer => ebayRow(offer, card)),
    ...seen.offers.filter(offer => offer.source === "shopify").map(offer => shopRow(offer, card)).filter(Boolean)];
}
// eBay's listings may be shown for five minutes after they were read; a shop's stay, marked with their age.
const ebayEnds = offers => Math.min(...offers.filter(offer => offer.source === "ebay").map(offer => Date.parse(offer.observedAt) + EBAY_FRESH_MS));
const stillShown = (offers, now) => offers.filter(offer => offer.source !== "ebay" || Date.parse(offer.observedAt) + EBAY_FRESH_MS > now);
// A row the card's own check has is the newer read of it.
const withSeen = (rows, seen) => [...rows, ...seen.filter(row => !rows.some(known => known.offer_id === row.offer_id))];

module.exports = {seenHubOffers, withSeen, ebayEnds, stillShown};
