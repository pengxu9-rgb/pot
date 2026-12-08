"use strict";
// One offer list per card for the card hub: every platform in one list, grouped
// by how sure the match is, cheapest first, each row naming how it is bought.
// Pure and display-only: it never decides that an offer may be ordered; the
// quote and order paths keep their own checks.
const {comparisonQuality} = require("./comparisonQuality.cjs");
const {sellerView} = require("./sellerEvidence.cjs");
const {snkrdunkReferenceEstimate} = require("./shopperOfferFilters.cjs");
const {money} = require("./mobileAgent.cjs");

const PLATFORMS = {snkrdunk: "SNKRDUNK", mercari: "Mercari JP", shopify: "Shopify", ebay: "eBay", ebay_us: "eBay"};
const FIELD_NAMES = {language: "language", set_code: "set", collector_number: "number", finish: "finish", edition: "edition"};
const FORWARDED = ["snkrdunk", "mercari"];

function platformLabel(source) {
  return PLATFORMS[source] || (typeof source === "string" && source ? source : "Marketplace");
}

function ago(iso, clock) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "Check time not reported";
  const minutes = Math.max(0, Math.floor((clock - at) / 60000));
  if (minutes < 1) return "Checked just now";
  if (minutes < 60) return `Checked ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Checked ${hours} h ago`;
  return `Checked ${Math.floor(hours / 24)} days ago`;
}

function listedFields(fields) {
  const names = (Array.isArray(fields) ? fields : []).map(f => FIELD_NAMES[f]).filter(Boolean);
  if (!names.length) return "";
  return names.length === 1 ? names[0] : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

function matchLine(offer, section, labels) {
  const e = offer?.identity_evidence;
  if (section === "available") {
    const matched = listedFields(e?.matched_fields);
    return {tone: "ok", text: matched ? `Matches ${matched}` : "Exact match"};
  }
  if (section === "review") {
    const missing = listedFields(e?.missing_fields);
    return {tone: "check", text: missing ? `Check the ${missing}` : (labels[0] || "Needs a check before buying")};
  }
  return {tone: "other", text: labels[0] || "Not this card"};
}

// How the shopper would buy this offer. A forwarder quote is only offered
// where the caller says the listing can be quoted right now.
function buyRoute(offer, {quotable, storeCheckout}) {
  const source = offer?.source;
  if (FORWARDED.includes(source)) {
    return quotable ? {kind: "forwarder", label: "Buy&Ship buys it"} : {kind: "link", label: "See listing ↗"};
  }
  if (source === "shopify") {
    return storeCheckout ? {kind: "store", label: "Store checkout"} : {kind: "link", label: "Buy on the store ↗"};
  }
  if (source === "ebay" || source === "ebay_us") return {kind: "link", label: "Buy on eBay ↗"};
  return {kind: "link", label: "See listing ↗"};
}

function priceOf(offer) {
  return Number.isSafeInteger(offer?.price_minor) && typeof offer?.currency === "string" ? offer.price_minor : null;
}

function row(entry, options) {
  const {offer, section, labels} = entry;
  const {clock, quotable = () => false, storeCheckout = false, budget = null} = options;
  const minor = priceOf(offer);
  const fee = snkrdunkReferenceEstimate(offer, true);
  const freshUntil = Date.parse(offer?.fresh_until || "");
  const seller = sellerView(offer);
  return {
    id: offer.offer_id,
    offer,
    section,
    platform: platformLabel(offer.source),
    seller: seller.label,
    price: minor === null ? null : {minor, currency: offer.currency, label: money(minor, offer.currency)},
    estimate: fee ? {minor: fee.estimatedMinor, currency: fee.currency, label: money(fee.estimatedMinor, fee.currency),
      note: `Includes SNKRDUNK’s 3.5% fee (${money(fee.feeMinor, fee.currency)}); delivery is priced in the quote`} : null,
    match: matchLine(offer, section, labels),
    reasons: labels,
    route: buyRoute(offer, {quotable: quotable(offer), storeCheckout}),
    fresh: {label: ago(offer.observed_at, clock), stale: Number.isFinite(freshUntil) && freshUntil <= clock},
    overBudget: !!(budget && minor !== null && budget.currency === offer.currency && (fee ? fee.estimatedMinor : minor) > budget.minor),
  };
}

function sortKey(r) {
  return r.estimate ? r.estimate.minor : r.price ? r.price.minor : Number.MAX_SAFE_INTEGER;
}

// Rows are ordered by currency (the budget's first, then the most common) and
// then by price. Prices in different currencies are never ranked against each
// other: there is no stated exchange rate yet.
function rank(rows, currencyOrder) {
  const place = c => { const i = currencyOrder.indexOf(c); return i < 0 ? currencyOrder.length : i; };
  return [...rows].sort((a, b) => place(a.price?.currency) - place(b.price?.currency) || sortKey(a) - sortKey(b) ||
    String(a.id).localeCompare(String(b.id)));
}

function cardHubOffers(offers, options = {}) {
  const {cardId, clock = Date.now(), certificateResults = {}, requestedPsaGrade = "", budget = null} = options;
  const quality = comparisonQuality(Array.isArray(offers) ? offers : [], cardId, clock, certificateResults, requestedPsaGrade);
  const rows = quality.rows.map(entry => row(entry, {...options, clock}));
  const counts = {};
  for (const r of rows) if (r.price) counts[r.price.currency] = (counts[r.price.currency] || 0) + 1;
  const currencyOrder = Object.keys(counts).sort((a, b) =>
    (b === budget?.currency) - (a === budget?.currency) || counts[b] - counts[a] || a.localeCompare(b));
  const exact = rank(rows.filter(r => r.section === "available"), currencyOrder);
  const check = rank(rows.filter(r => r.section === "review"), currencyOrder);
  const other = rank(rows.filter(r => r.section === "excluded" || r.section === "sold"), currencyOrder);
  const cheapest = exact.find(r => r.price) || null;
  const fits = budget ? exact.find(r => r.price && r.price.currency === budget.currency && !r.overBudget) || null : null;
  return {exact, check, other, cheapest, fits, currencies: currencyOrder, total: rows.length};
}

// One sentence for the top of the list.
function hubHeadline(result, budget) {
  if (!result.total) return "No offers in this check yet.";
  const best = result.cheapest;
  if (!best) return "No exact match yet. Check the listings below before buying.";
  const price = best.estimate ? `about ${best.estimate.label}` : best.price.label;
  const lead = `Cheapest exact match ${price} on ${best.platform}.`;
  if (budget && !result.fits && best.price.currency === budget.currency) return `Nothing exact fits your budget of ${money(budget.minor, budget.currency)}. ${lead}`;
  return lead;
}

module.exports = {cardHubOffers, hubHeadline, platformLabel, buyRoute};
