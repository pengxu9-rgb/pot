"use strict";
// eBay US listings read for one printing (the invite search behind the card hub), as offers the hub lists beside every
// other seller's: each with its own row, section and "Buy on eBay ↗". Peng, 2026-12-09: the hub showed only "2 listings
// matched by title · item prices · finish and edition unverified"; the listings belong in Pot, with their buying options.
// Rows stay in the page: they are never sent to the chat or saved (eBay's listings are read for the shopper, live).
const {gradeClaim} = require("./shopifyCatalog.cjs");
const {listingPhotoUrl} = require("./listingEvidence.cjs");
const FRESH_MS = 5 * 60 * 1000;

const itemId = url => /^https:\/\/(?:www\.)?ebay\.com\/itm\/(?:[A-Za-z0-9_-]+\/)?([0-9]{8,20})$/.exec(String(url || "").split("?")[0])?.[1] || null;

// results: {mode:"live", offers:[{title, priceMinor, url, condition?, photoUrls?}], observedAt} as the panel read them.
function ebayHubOffers(results, card) {
  if (!results || results.mode !== "live" || !Array.isArray(results.offers) || !card?.card_id) return [];
  const observed = Date.parse(results.observedAt);
  if (!Number.isFinite(observed)) return [];
  const seen = new Set(), out = [];
  for (const listing of results.offers) {
    const id = itemId(listing?.url);
    if (!id || seen.has(id) || !Number.isSafeInteger(listing.priceMinor) || listing.priceMinor <= 0 || typeof listing.title !== "string") continue;
    seen.add(id);
    const url = `https://www.ebay.com/itm/${id}`, observed_at = new Date(observed).toISOString();
    const grade = gradeClaim(listing.title);
    out.push({
      offer_id: "ebay_us:" + id, source: "ebay_us", native_id: `v1|${id}|0`, card_id: card.card_id, title: listing.title, url,
      price_minor: listing.priceMinor, currency: "USD", availability: "available", observed_at,
      fresh_until: new Date(observed + FRESH_MS).toISOString(), scope: "listing",
      // Matched by the seller's title (name, set and number), never by eBay's item specifics: a candidate to check.
      identity_status: "unverified_candidate", ebay_title_match: true,
      grade: grade.kind === "slab" ? {kind: "slab", company: grade.company, value: grade.value, certificate_verified: false} : {kind: "unknown"},
      ...(typeof listing.condition === "string" && listing.condition ? {seller_condition: listing.condition} : {}),
      listing_photos: (Array.isArray(listing.photoUrls) ? listing.photoUrls : []).filter(p => listingPhotoUrl(p, "ebay_us")).slice(0, 8)
        .map(p => ({url: p, role: "listing_photo", listing_url: url, evidence_ref: "ebay_us:browse", observed_at})),
    });
  }
  return out;
}
module.exports = {ebayHubOffers, itemId};
