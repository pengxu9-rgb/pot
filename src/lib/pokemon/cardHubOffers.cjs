"use strict";
// One offer list per card for its page: every shop's offers together, in US dollars, cheapest first, with the best one
// named and the ones that don't belong set aside with their reason (product decision, 2026-12-25).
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
const {usdMinor} = require("./usdRates.cjs");
const {printingSearch, matchesPrinting} = require("./ebayPrintingMatch.cjs");
const {readTitle} = require("./titleClaims.cjs");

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
  if (!row || !FORWARDED.includes(row.offer?.source) || row.quotable) return null;
  if (row.section === "sold") return "This listing is sold, so there is no price to get.";
  if (row.fresh?.stale) return "No exact price for this one yet: its price and availability were checked too long ago. Check prices again first.";
  if (row.reasons?.includes("not_original")) return "No exact price for this one: by the seller’s own words it isn’t an original card.";
  if (row.section === "excluded") return "No exact price for this one: it isn’t the printing or grade you asked for.";
  if (row.section === "review")
    return `No exact price for this one yet: Pot asks Buy&Ship only about listings it can match to your card, and this one needs a check (${row.match?.text || "Needs a check before buying"}). Check the listing yourself, or open an exact match.`;
  return "Buy&Ship can’t be asked about this listing right now. Check prices again to try once more.";
}

function priceOf(offer) {
  return Number.isSafeInteger(offer?.price_minor) && typeof offer?.currency === "string" ? offer.price_minor : null;
}

function row(entry, options) {
  const {offer, section, reasons, labels} = entry;
  const {clock, quotable = () => false, budget = null} = options;
  const minor = priceOf(offer);
  const fee = snkrdunkReferenceEstimate(offer, true);
  const freshUntil = Date.parse(offer?.fresh_until || "");
  const seller = sellerView(offer);
  const names = !!options.target && matchesPrinting(options.target, offer.title);
  const match = section === "excluded" && entry.reasons[0] === "grade_mismatch" && options.asked && gradeName(offer.grade) ?
    {tone: "other", text: `${gradeName(offer.grade)} copy; you’re looking at ${options.asked === "Ungraded" ? "ungraded ones" : options.asked}`, said: ["grade_mismatch"]} :
    rowLine(entry, {requestedPsaGrade: options.requestedPsaGrade, names});
  const usd = minor === null ? null : usdMinor(fee ? fee.estimatedMinor : minor, fee ? fee.currency : offer.currency, options.rates);
  return {
    id: offer.offer_id,
    offer,
    section,
    platform: platformLabel(offer.source),
    seller: seller.label,
    // Whose ask it is: one shop's three listings are one opinion of the price.
    sellerKey: seller.reported ? seller.identityKey || offer.source + "|" + seller.label : offer.offer_id,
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
    // What to look at first in one that belongs here: never the best offer while there is something (judgePrices adds to it).
    doubt: section === "available" || section === "review" ? wordingDoubt(offer) || (section === "review" && unnamedPrinting(offer, options.cardId)) ||
      (reasons.includes("stock_unknown") ? "The shop doesn’t say whether it’s still for sale" : "") : "",
    // Whether a forwarder can be asked for its exact price right now: never for one set aside or sold.
    quotable: (section === "available" || section === "review") && !!quotable(offer),
    fresh: {label: ago(offer.observed_at, clock), stale: Number.isFinite(freshUntil) && freshUntil <= clock},
    // The price every offer is compared by, SNKRDUNK's with its fee: what the shopper would pay before delivery.
    usd: usd && {...usd, label: (usd.about ? "about " : "") + dollars(usd.minor, usd.about)},
    grade: gradeName(offer.grade),
    // Whether the listing names this very printing, by the card's number and set: only then is it ever called the best.
    sure: section === "available" || (section === "review" && namesPrinting(offer, match, names)),
    // In the limit's own currency where the shop asks in it, or else in dollars at the page's rates.
    overBudget: !!(budget && minor !== null && (budget.currency === offer.currency ? (fee ? fee.estimatedMinor : minor) > budget.minor :
      usd && usd.minor > (usdMinor(budget.minor, budget.currency, options.rates)?.minor ?? Infinity))),
  };
}

// Converted prices are close, not exact: no cents.
const dollars = (minor, about) => "$" + (about ? Math.max(1, Math.round(minor / 100)).toLocaleString("en-US") : (minor / 100).toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2}));

// The seller's grade in a few words; "" when the listing names none.
function gradeName(grade) {
  if (grade?.kind === "slab" && grade.company && grade.value) return `${grade.company} ${grade.value}`;
  return grade?.kind === "raw" ? "Ungraded" : "";
}

function sortKey(r) {
  return r.estimate ? r.estimate.minor : r.price ? r.price.minor : Number.MAX_SAFE_INTEGER;
}

// By US dollars. A price Pot has no rate for can't be compared: it comes last.
function byPrice(a, b) {
  return (a.usd ? a.usd.minor : Number.MAX_SAFE_INTEGER) - (b.usd ? b.usd.minor : Number.MAX_SAFE_INTEGER) || sortKey(a) - sortKey(b) || String(a.id).localeCompare(String(b.id));
}

// A printing whose set and number another, cheaper one shares: only a listing that says which one it is can be the best
// offer. A "Pikachu 025/165" at $45 isn't the Master Ball mirror that sells for $1,600 (review 2026-12-25).
const SPECIAL = [["1st_edition", "1st Edition"], ["shadowless", "Shadowless"], ["masterball", "the Master Ball mirror"], ["pokeball", "the Poké Ball mirror"], ["cosmos", "the cosmos holo"], ["reverse", "the reverse holo"]];
function unnamedPrinting(offer, cardId) {
  const finish = String(cardId || "").split(":")[3] || "", special = SPECIAL.find(([word]) => finish.includes(word));
  return special && !readTitle(offer.title).finishes.includes(special[0]) ? `The seller’s title doesn’t say it’s ${special[1]} · look at the photo` : "";
}

// A price too low to be true. Walkthrough 4 (2026-12-09): a Shopify "PSA10 Mew ex SAR" at $40, against every other ask at
// $172 or more, was listed first and became the Watchlist's price: it may be a fake, a deposit, a different card or a typo.
//  - Where Pot knows what the card sells for in this copy's own grade, that decides alone: half of it or less is set
//    aside, and a fair ask stays however much the others ask.
//  - Or else the other asks for that grade, one per seller: at or under half their middle it is set aside where at least
//    FAR_MINIMUM_ASKS say so, and with fewer it stays in the list, never as the best offer.
// Every currency counts together: two shops asked $47 for an Umbreon that SNKRDUNK's sellers asked ¥80,000 for (live
// 2026-12-25). A yen ask is held to yen ones, though: prices in Japan are often well under those abroad.
// eBay listings matched by title alone never mark a checked listing (pot#116 review), only one that needs a check too.
const inGrade = (r, asked) => r.grade === asked || (asked === "Ungraded" && !r.grade); // few sellers write "ungraded"
const CHECK = "check it’s genuine and the same card";
function judgePrices(rows, sold) {
  const live = rows.filter(r => r.usd && (r.section === "available" || r.section === "review")), kind = r => r.grade || "Ungraded";
  const byTitle = r => r.offer.ebay_title_match === true, yen = r => r.offer.currency === "JPY";
  // How many sellers ask at least twice (or 1 / share times) as much, going by the middle of their lowest asks; 0: not far below them.
  const below = (r, others, least, share) => {
    const asks = new Map(); for (const o of others) asks.set(o.sellerKey, Math.min(o.usd.minor, asks.get(o.sellerKey) ?? Infinity));
    const sorted = [...asks.values()].sort((a, b) => a - b), m = Math.floor(sorted.length / 2), middle = sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
    return sorted.length >= least && r.usd.minor <= middle * share ? sorted.length : 0;
  };
  for (const r of live) {
    const known = sold?.[kind(r)];
    if (r.usd.minor <= 0) r.farBelow = {text: "Its price says $0, which can’t be right"};
    else if (known > 0) {
      if (r.usd.minor <= known * FAR_BELOW) r.farBelow = {text: `Far below what ${r.grade && r.grade !== "Ungraded" ? r.grade : "ungraded"} copies sell for (${dollars(known, true)}) · ${CHECK}`};
    } else {
      const others = live.filter(o => o !== r && o.usd.minor > 0 && kind(o) === kind(r) && !(byTitle(o) && r.section === "available")), near = yen(r) ? others.filter(yen) : others;
      const far = below(r, near.filter(o => !byTitle(o) || byTitle(r)), FAR_MINIMUM_ASKS, FAR_BELOW), low = below(r, near, 2, FAR_BELOW) || below(r, others, 1, FAR_BELOW / 2);
      if (far) r.farBelow = {text: `Far below the other ${far} asks · ${CHECK}`};
      else if (low) r.doubt = r.doubt || `Much cheaper than the other ${low === 1 ? "ask" : low + " asks"} · ${CHECK}`;
    }
  }
}

function namesPrinting(offer, match, names) {
  if (offer.ebay_title_match === true) return offer.ebay_title_names !== "number";
  if (names || match.text.startsWith("Set and number match")) return true;
  const missing = offer.identity_evidence?.missing_fields;
  return Array.isArray(missing) && !missing.includes("set_code") && !missing.includes("collector_number");
}

// options.ungraded: the shopper wants copies nobody graded (a PSA grade is options.requestedPsaGrade).
// options.sold: the middle price it sold for by grade ({"PSA 10": 170000, Ungraded: 90000}), in US cents, where there are enough sales.
function cardHubOffers(offers, options = {}) {
  const {cardId, clock = Date.now(), certificateResults = {}, requestedPsaGrade = "", ungraded = false, sold = null} = options;
  const wanted = ungraded ? "" : requestedPsaGrade, asked = ungraded ? "Ungraded" : wanted && `PSA ${wanted}`, target = options.card ? printingSearch(options.card) : null;
  const quality = comparisonQuality(Array.isArray(offers) ? offers : [], cardId, clock, certificateResults, wanted);
  const rows = quality.rows.map(entry => ungraded && entry.offer.grade?.kind === "slab" && (entry.section === "available" || entry.section === "review") ?
    {...entry, section: "excluded", reasons: ["grade_mismatch"], labels: [""]} : entry).map(entry => row(entry, {...options, clock, asked, target, requestedPsaGrade: wanted}));
  judgePrices(rows, sold);
  const of = (...sections) => rows.filter(r => sections.includes(r.section)).sort((a, b) => !!a.farBelow - !!b.farBelow || byPrice(a, b));
  const exact = of("available"), check = of("review"), other = of("excluded", "sold");
  const list = [...exact, ...check].filter(r => !r.farBelow).sort(byPrice), aside = [...[...exact, ...check].filter(r => r.farBelow), ...other];
  const sound = list.filter(r => r.usd && !r.doubt && r.sure), named = asked ? sound.filter(r => inGrade(r, asked)) : sound;
  const pick = named[0] || (asked ? sound.find(r => !r.grade) : null) || null;
  // Cheaper ones with something to check first: the page says so beside its pick.
  const unsure = pick ? list.filter(r => r.usd && r.usd.minor < pick.usd.minor && (r.doubt || !r.sure) && (!asked || inGrade(r, asked))).length : 0;
  return {exact, check, other, list, aside, asked: asked || "", best: pick && {row: pick, named: !asked || named[0] === pick, unsure}, converted: list.some(r => r.usd?.about), total: rows.length};
}

// Every way to buy one offer, the best one first, for a shopper in `country`. A new way (another forwarder, ordering
// inside Japan, paying in Pot) is one more entry here; a set-aside or sold listing gets none but its own page.
const FORWARDER = {name: "Buy&Ship", countries: ["HK", "US"]};
const forwards = country => FORWARDER.countries.includes(country);
function buyRoutes(r, {storeCheckout = false, country = ""} = {}) {
  // The button names what the shop itself charges, in its own currency.
  const source = r.offer.source, url = /^https:\/\//.test(r.offer.url || "") ? r.offer.url : null, price = r.price?.label || "", routes = [];
  const see = label => url && {kind: "link", label, note: `It opens on ${r.platform} in a new tab; this page stays open.`};
  if (r.section === "excluded" || r.section === "sold" || r.farBelow) return [see(`See it on ${r.platform}`)].filter(Boolean);
  const abroad = FORWARDED.includes(source) && country !== "JP";
  if (r.quotable && forwards(country)) routes.push({kind: "forwarder", label: `${FORWARDER.name} buys it for me`, note: `${FORWARDER.name} buys it on ${r.platform} and sends it to you. You see the exact price before you pay.`});
  const checkout = storeCheckout && source === "shopify" && r.offer.shopify_catalog?.checkout_url;
  if (checkout) routes.push({kind: "store", label: `Buy for ${price}`, note: "You pay on the shop’s own checkout. It opens in a new tab; this page stays open."});
  else if (url && abroad) routes.push({...see(`See it on ${r.platform}`), note: source === "mercari" ? "Mercari sells inside Japan only." : `You pay on ${r.platform}, with your own account. It opens in a new tab; this page stays open.`});
  else if (url) routes.push({kind: "link", label: price ? `Buy for ${price}` : `Buy on ${r.platform}`,
    note: `You pay on ${source === "shopify" ? "the shop’s own site" : r.platform}. It opens in a new tab; this page stays open.`});
  return routes;
}

module.exports = {cardHubOffers, platformLabel, buyRoutes, forwards, hubQuotable, unquotedReason, hubHasQuotableOffer};
