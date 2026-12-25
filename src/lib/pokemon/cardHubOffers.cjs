"use strict";
// One offer list per card for the card hub: every platform in one list, grouped
// by how sure the match is, cheapest first, each row naming how it is bought.
// Pure and display-only: it never decides that an offer may be ordered; the
// quote and order paths keep their own checks.
const {comparisonQuality, comparisonAssessment} = require("./comparisonQuality.cjs");
const {sellerView} = require("./sellerEvidence.cjs");
const {snkrdunkReferenceEstimate} = require("./shopperOfferFilters.cjs");
const {money} = require("./mobileAgent.cjs");
const {bnsSandboxListingAllowed} = require("./bnsChatState.cjs");
const {sourceReadAllowed} = require("./sourceReadiness.cjs");
const {FAR_BELOW, FAR_MINIMUM_ASKS} = require("./priceExplanation.cjs");
const {rowLine, rowDetails, platformLabel} = require("./offerRowText.cjs");
const {wordingDoubt} = require("./originalCard.cjs");

const FORWARDED = ["snkrdunk", "mercari"];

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

// How the shopper would buy this offer. A forwarder quote is only offered
// where the caller says the listing can be quoted right now. A set-aside or sold listing is never offered to buy: the
// store checkout refuses it anyway (shopifyBuying.cjs), and live (2026-12-10) such rows still said "Store checkout".
function buyRoute(offer, {quotable, storeCheckout, section}) {
  const source = offer?.source;
  if (section === "excluded" || section === "sold") return {kind: "link", label: /^https:\/\//.test(offer?.url || "") ? "See listing ↗" : "Set aside"};
  if (FORWARDED.includes(source)) {
    return quotable ? {kind: "forwarder", label: "Buy&Ship buys it"} : {kind: "link", label: "See listing ↗"};
  }
  // "Store checkout" opens a checkout, so only a listing with a checkout link says it. Live 2026-12-16: every Shopify
  // row said it, and each one ended at "Checkout link unavailable".
  if (source === "shopify") {
    return storeCheckout && offer.shopify_catalog?.checkout_url ? {kind: "store", label: "Store checkout ↗"} : {kind: "link", label: "View on store ↗"};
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

// Whether the hub shows a listing Buy&Ship may quote: what the "choose where to ship" notice waits for. A row the hub
// sets aside (another grade, say) is offered no quote, so it doesn't count (review of set-aside rows, 2026-12-10).
function hubHasQuotableOffer(offers, {research, cardId, clock, certificateResults = {}, requestedPsaGrade = ""}) {
  return !!cardId && (offers || []).some(offer => sourceReadAllowed(research, offer?.source) &&
    bnsSandboxListingAllowed(offer, cardId, clock, certificateResults[offer.offer_id]) &&
    ["available", "review"].includes(comparisonAssessment(offer, cardId, clock, certificateResults[offer.offer_id], requestedPsaGrade).section));
}

// Why a SNKRDUNK or Mercari offer has no Buy&Ship route, or null where it has one (or is not forwarded at all).
// Live walkthrough (2026-12-08): an offer that needs checking said only "More forwarders are on the way".
function unquotedReason(row) {
  if (!row || !FORWARDED.includes(row.offer?.source) || row.route?.kind === "forwarder") return null;
  if (row.section === "sold") return "This listing is sold, so there is no price to get.";
  if (row.fresh?.stale) return "No exact price for this one yet: its price and availability were checked too long ago. Refresh offers to check it again.";
  if (row.reasons?.includes("not_original")) return "No exact price for this one: by the seller’s own words it isn’t an original card.";
  if (row.section === "excluded") return "No exact price for this one: it isn’t the printing or grade you asked for.";
  if (row.section === "review")
    return `No exact price for this one yet: Pot asks Buy&Ship only about listings it can match to your card, and this one needs a check (${row.match?.text || "Needs a check before buying"}). Check the listing yourself, or open an exact match.`;
  return "Buy&Ship can’t be asked about this listing right now. Refresh offers to check it again.";
}

function priceOf(offer) {
  return Number.isSafeInteger(offer?.price_minor) && typeof offer?.currency === "string" ? offer.price_minor : null;
}

function row(entry, options) {
  const {offer, section, reasons, labels} = entry;
  const {clock, quotable = () => false, storeCheckout = false, budget = null} = options;
  const minor = priceOf(offer);
  const fee = snkrdunkReferenceEstimate(offer, true);
  const freshUntil = Date.parse(offer?.fresh_until || "");
  const seller = sellerView(offer);
  const match = rowLine(entry, {requestedPsaGrade: options.requestedPsaGrade});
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
    // The line (offerRowText.cjs), the assessment's reason codes and labels, and the labels the line doesn't say.
    match,
    reasons,
    labels,
    details: rowDetails(entry, match),
    doubt: section === "available" || section === "review" ? wordingDoubt(offer) : "",
    route: buyRoute(offer, {quotable: quotable(offer), storeCheckout, section}),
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
    // Nothing to buy or check, only listings set aside: "check them before buying" sent the shopper to those.
    if (!result.check.length && !result.exact?.length) return "No offer for this card yet. The listings below are set aside, and each one says why.";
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

// What the shopper can buy from here, in one line under the headline, so nobody opens every row to find out. It counts
// every offer in the heading, by how its row says it is bought; a set-aside one opens on its seller's site. A forwarder
// listing checked too long ago can't say yet: refreshing decides, so the line asks for that and claims nothing.
function hubBuyLine(result) {
  const rows = [...(result?.exact || []), ...(result?.check || [])], total = rows.length + (result?.other || []).length;
  if (!rows.length) return null;
  const count = is => rows.filter(is).length;
  const store = count(r => r.route.kind === "store"), forwarder = count(r => r.route.kind === "forwarder");
  const old = count(r => r.route.kind === "link" && FORWARDED.includes(r.offer?.source) && !!r.fresh?.stale);
  const rest = total - store - forwarder - old;
  const some = n => n === total ? (n === 1 ? "this one" : "all of these") : `${n} of these`;
  if (rest === total) return "Pot can’t check out for any of these. Each opens on the seller’s own site, where you buy it yourself.";
  return [store && `You can go straight to the store’s checkout for ${some(store)}.`, forwarder && `Buy&Ship can buy ${some(forwarder)} for you.`,
    old && `Refresh offers to see how you can buy ${some(old)}: ${old === 1 ? "it was" : "they were"} checked too long ago.`,
    rest && `${rest === 1 ? "The other one opens" : `The other ${rest} open`} on the seller’s own site.`].filter(Boolean).join(" ");
}

module.exports = {cardHubOffers, hubHeadline, hubBuyLine, platformLabel, buyRoute, hubQuotable, unquotedReason, hubHasQuotableOffer};
