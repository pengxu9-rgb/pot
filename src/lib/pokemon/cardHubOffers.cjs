"use strict";
// One offer list per card for the card hub: every platform in one list, grouped
// by how sure the match is, cheapest first, each row naming how it is bought.
// Pure and display-only: it never decides that an offer may be ordered; the
// quote and order paths keep their own checks.
const {comparisonQuality} = require("./comparisonQuality.cjs");
const {sellerView} = require("./sellerEvidence.cjs");
const {snkrdunkReferenceEstimate} = require("./shopperOfferFilters.cjs");
const {money} = require("./mobileAgent.cjs");
const {bnsSandboxListingAllowed} = require("./bnsChatState.cjs");
const {sourceReadAllowed} = require("./sourceReadiness.cjs");
const {FAR_BELOW, FAR_MINIMUM_ASKS} = require("./priceExplanation.cjs");
const {catalogCoordinateView} = require("./listingEvidence.cjs");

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
    // SNKRDUNK's own product page names the set and number. That isn't the listing proving language, finish and
    // edition, so the row still needs a check, but it says what does match (walkthrough 3, 2026-12-09: a title reading
    // "Mew ex SAR [SV2a 205/165]" was told to check its set and number).
    const coordinates = catalogCoordinateView(offer);
    if (coordinates?.status === "coordinates_match" && Array.isArray(e?.missing_fields)) {
      const rest = listedFields(e.missing_fields.filter(f => f !== "set_code" && f !== "collector_number"));
      return {tone: "check", text: `Set and number match ${platformLabel(offer.source)}’s product page${rest ? ` · check the ${rest}` : ""}`};
    }
    // An eBay listing the hub read for this printing: its title named the card, set and number (ebayHubOffers.cjs).
    if (offer?.ebay_title_match === true && !e) return {tone: "check", text: "The seller’s title names this card, set and number · check the photo for language, finish and edition"};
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

// Whether the hub offers Buy&Ship's exact price for this offer. It reads the offer and the session, never whether a
// request is running. Live walkthrough (2026-12-08): the route was gated on "nothing in flight", so pressing Get exact
// price flipped the offer to the listing link with its bare item price and the "getting" step never showed. The
// buttons disable themselves while busy, and the quote request keeps its own checks.
function hubQuotable(offer, {sandboxReview, ready, research, cardId, clock, certificateResult}) {
  return !!(sandboxReview && ready === true && cardId && sourceReadAllowed(research, offer?.source) &&
    bnsSandboxListingAllowed(offer, cardId, clock, certificateResult));
}

// Why a SNKRDUNK or Mercari offer has no Buy&Ship route, or null where it has one (or is not forwarded at all).
// Live walkthrough (2026-12-08): an offer that needs checking said only "More forwarders are on the way".
function unquotedReason(row) {
  if (!row || !FORWARDED.includes(row.offer?.source) || row.route?.kind === "forwarder") return null;
  if (row.section === "sold") return "This listing is sold, so there is no price to get.";
  if (row.fresh?.stale) return "No exact price for this one yet: its price and availability were checked too long ago. Refresh offers to check it again.";
  if (row.section === "excluded") return "No exact price for this one: it isn’t the printing or grade you asked for.";
  if (row.section === "review")
    return `No exact price for this one yet: Pot asks Buy&Ship only about listings it can match to your card, and this one needs a check (${row.match?.text || "Needs a check before buying"}). Check the listing yourself, or open an exact match.`;
  return "Buy&Ship can’t be asked about this listing right now. Refresh offers to check it again.";
}

function priceOf(offer) {
  return Number.isSafeInteger(offer?.price_minor) && typeof offer?.currency === "string" ? offer.price_minor : null;
}

// Walkthrough 9 (2026-12-09): in a PSA 10 search for Giratina V 186/196, an ungraded "Giratina V (Alternate Full Art)
// (186/196)" at $784 sat under Needs checking with "Check the language, set, finish and edition", the one row under
// the $800 budget. A listing whose text names no grade may still be a slab, so it stays to check, but it says so.
function noGradeNamed(match, entry, requestedPsaGrade) {
  if (entry.section !== "review" || !requestedPsaGrade || !entry.reasons?.includes("grade_unknown")) return match;
  return {...match, text: `${match.text} · the seller’s text names no grade`};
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
      note: `Includes SNKRDUNK’s 3.5% fee (${money(fee.feeMinor, fee.currency)}); delivery is priced in the quote`,
      // What the shopper pays SNKRDUNK when they buy on the site themselves.
      siteNote: `About ${money(fee.estimatedMinor, fee.currency)} with SNKRDUNK’s 3.5% fee (${money(fee.feeMinor, fee.currency)}), as in the list`} : null,
    match: noGradeNamed(matchLine(offer, section, labels), entry, options.requestedPsaGrade),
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
  // An ask far below the rest is listed after them, so it never reads as the best price.
  return [...rows].sort((a, b) => place(a.price?.currency) - place(b.price?.currency) || !!a.farBelow - !!b.farBelow || sortKey(a) - sortKey(b) ||
    String(a.id).localeCompare(String(b.id)));
}

// Walkthrough 4 (2026-12-09): a Shopify "PSA10 Mew ex SAR" at $40, against every other ask at $172 or more, was listed
// first and became the Watchlist's price. An ask at or under half the middle of the other asks for this card in its
// currency (at least FAR_MINIMUM_ASKS of them, exact or needing a check) is marked: it may be a fake, a deposit, a
// different card or a typo. The row stays, with the reason, after the rest.
function markFarBelow(rows) {
  const byCurrency = new Map();
  for (const r of rows) if (r.price && (r.section === "available" || r.section === "review"))
    byCurrency.set(r.price.currency, [...(byCurrency.get(r.price.currency) || []), r]);
  for (const [currency, group] of byCurrency) {
    for (const r of group) {
      // eBay listings matched by title alone are no baseline: they never mark a checked listing far below (pot#116 review).
      const others = group.filter(o => o !== r && o.offer?.ebay_title_match !== true).map(sortKey).sort((a, b) => a - b);
      if (others.length < FAR_MINIMUM_ASKS) continue;
      const m = Math.floor(others.length / 2), middle = others.length % 2 ? others[m] : (others[m - 1] + others[m]) / 2;
      if (middle > 0 && sortKey(r) <= middle * FAR_BELOW)
        r.farBelow = {text: `Far below the other ${others.length} ${currency} asks · check it’s genuine and the same card`};
    }
  }
}

function cardHubOffers(offers, options = {}) {
  const {cardId, clock = Date.now(), certificateResults = {}, requestedPsaGrade = "", budget = null} = options;
  const quality = comparisonQuality(Array.isArray(offers) ? offers : [], cardId, clock, certificateResults, requestedPsaGrade);
  const rows = quality.rows.map(entry => row(entry, {...options, clock}));
  markFarBelow(rows);
  const counts = {};
  for (const r of rows) if (r.price) counts[r.price.currency] = (counts[r.price.currency] || 0) + 1;
  const currencyOrder = Object.keys(counts).sort((a, b) =>
    (b === budget?.currency) - (a === budget?.currency) || counts[b] - counts[a] || a.localeCompare(b));
  const exact = rank(rows.filter(r => r.section === "available"), currencyOrder);
  const check = rank(rows.filter(r => r.section === "review"), currencyOrder);
  const other = rank(rows.filter(r => r.section === "excluded" || r.section === "sold"), currencyOrder);
  const cheapest = exact.find(r => r.price && !r.farBelow) || null;
  const fits = budget ? exact.find(r => r.price && !r.farBelow && r.price.currency === budget.currency && !r.overBudget) || null : null;
  return {exact, check, other, cheapest, fits, currencies: currencyOrder, total: rows.length};
}

// One sentence for the top of the list.
function hubHeadline(result, budget) {
  if (!result.total) return "No offers in this check yet.";
  const best = result.cheapest;
  if (!best) {
    // Walkthrough 8 (2026-12-09): with "under $1500" kept for Umbreon VMAX 215/203, the one US dollar listing to check
    // was $2,200, marked "Over budget" far down the row, and the headline said only "No exact match yet".
    const priced = budget ? result.check.filter(r => r.price && r.price.currency === budget.currency) : [];
    if (priced.length && priced.every(r => r.overBudget))
      return `No exact match yet, and every ${budget.currency} listing to check is above your budget of ${money(budget.minor, budget.currency)}. Check the listings below before buying.`;
    return "No exact match yet. Check the listings below before buying.";
  }
  const price = best.estimate ? `about ${best.estimate.label}` : best.price.label;
  const lead = `Cheapest exact match ${price} on ${best.platform}.`;
  if (budget && !result.fits && best.price.currency === budget.currency) return `Nothing exact fits your budget of ${money(budget.minor, budget.currency)}. ${lead}`;
  return lead;
}

module.exports = {cardHubOffers, hubHeadline, platformLabel, buyRoute, hubQuotable, unquotedReason};
