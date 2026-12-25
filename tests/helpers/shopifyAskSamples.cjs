"use strict";
// A Shopify ask for the sample card in USD: exact (structured listing identity) or needing a check.
const {cardId, listing} = require("../comparisonQualitySamples.cjs");
const {exactListing} = require("../listingEvidenceSamples.cjs");
function shop(id, usd, exact = false) {
  const o = listing(id, {source: "shopify", url: `https://${id}.example/products/charizard`, currency: "USD", price_minor: usd * 100});
  if (exact) return exactListing(o, cardId);
  delete o.identity_evidence; o.identity_status = "unverified_candidate"; return o;
}
module.exports = {shop};
