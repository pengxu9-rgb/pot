"use strict";

const {comparisonQuality, titleNamesOtherMirror} = require("./comparisonQuality.cjs");
const {offerEvidence, groupComparableOffers, listingKey} = require("./offerEvidence.cjs");
const {wordingCautions} = require("./likelyMatch.cjs");
const {money} = require("./mobileAgent.cjs");
const {snkrdunkReferenceEstimate} = require("./shopperOfferFilters.cjs");
const {relativeTime} = require("./displayTime.cjs");
const {sourceReadAllowed} = require("./sourceReadiness.cjs");

const markets = new Map([["mercari", "Mercari"], ["snkrdunk", "SNKRDUNK"], ["shopify", "Shopify stores"]]);
const mirrors = {reverse_masterball: ["reverse_pokeball", "Master Ball"], reverse_pokeball: ["reverse_masterball", "Poké Ball"]};

function gradeText(e) {
  if (e.gradeKind === "slab" && e.gradeCompany && e.gradeValue)
    return [e.gradeCompany, e.gradeValue, e.specialLabel?.replace(/_/g, " ")].filter(Boolean).join(" ");
  if (e.gradeKind === "raw") return ["Raw", e.sellerCondition].filter(Boolean).join(" · ");
  return "Grade unstated";
}

// Use the same affirmative, negative and competing-pattern rules as the edition conflict check.
// A title can explain which listing to inspect, but cannot establish the offered printing.
function inspectEvidence(offer, e, exact, cardId) {
  if (exact) return {strength: 4, fact: "matches the recorded printing and grade", label: "Printing matched"};
  const fields = e.identityEvidence?.matched_fields || [];
  const coordinates = e.catalogCoordinates?.status === "coordinates_match" ||
    ["set_code", "collector_number"].every(field => fields.includes(field));
  const mirror = Object.hasOwn(mirrors, cardId.split(":")[3]) && mirrors[cardId.split(":")[3]];
  if (coordinates && mirror && titleNamesOtherMirror(offer.title, mirror[0]))
    return {strength: 3, fact: "matches the set and number and names the " + mirror[1] + " finish", label: mirror[1] + " in title"};
  if (coordinates) return {strength: 2, fact: "matches the set and card number", label: "Set & number match"};
  return {strength: 0, label: "Printing unconfirmed"};
}

function currentDecision({observations, research, cardId, cardName, requestedPsaGrade, showSnkrdunkFeeEstimate, clock}) {
  const byOffer = new Map();
  for (const {offer, section, reasons} of observations) {
    if (!markets.has(offer.source) || !listingKey(offer) || !offer.offer_id || offer.card_id !== cardId ||
        (research?.source_readiness !== undefined && !sourceReadAllowed(research, offer.source)) ||
        !["available", "review"].includes(section)) continue;
    const e = offerEvidence(offer, clock);
    if (!e.hasPrice || offer.price_minor <= 0 || e.availability !== "available" || e.freshness !== "current" ||
        e.reviewRequired || (requestedPsaGrade && (e.gradeCompany !== "PSA" || e.gradeValue !== requestedPsaGrade)) ||
        ["target_dimensions_unknown", "grade_filter_invalid", "grade_unsupported"].some(reason => reasons.includes(reason)) ||
        wordingCautions(offer.title, cardName).length) continue;
    const proof = inspectEvidence(offer, e, section === "available", cardId);
    byOffer.set(offer, {offer, e, proof, exact: section === "available"});
  }
  const entries = [...byOffer.values()];
  if (!entries.length) return null;

  // Group exact comparable prices before choosing a representative from each source.
  // Grade, edition, lot, raw condition and currency are part of the existing comparison key.
  const groups = groupComparableOffers(entries.filter(row => row.exact).map(row => row.offer), cardId, clock);
  const cohorts = groups.filter(group => group.priceComparable).map(group => {
    const sources = new Map();
    for (const offer of group.offers) {
      const row = byOffer.get(offer);
      if (row && !sources.has(offer.source)) sources.set(offer.source, row);
    }
    return [...sources.values()];
  }).filter(rows => rows.length > 1).sort((a, b) => b.length - a.length);
  const comparable = cohorts[0] || [];
  const selected = new Map(comparable.map(row => [row.offer.source, row]));
  // For different versions or currencies the lowest numerical amount would be meaningless.
  for (const row of [...entries].sort((a, b) => b.proof.strength - a.proof.strength)) {
    if (!selected.has(row.offer.source)) selected.set(row.offer.source, row);
  }
  const rows = [...selected.values()].map(({offer, e, proof}) => {
    const estimate = snkrdunkReferenceEstimate(offer, showSnkrdunkFeeEstimate);
    const fee = estimate ? " · " + money(estimate.originalMinor, e.currency) + " + est. " + money(estimate.feeMinor, e.currency) + " fee" : "";
    return {offerId: offer.offer_id, source: markets.get(offer.source), currency: e.currency,
      price: money(estimate?.estimatedMinor ?? offer.price_minor, e.currency), label: gradeText(e) + " · " + proof.label + fee};
  });
  if (showSnkrdunkFeeEstimate && selected.has("snkrdunk")) return {kind: rows.length > 1 ? "comparison" : "single",
    title: "Item price and fees", reason: rows.length > 1 ? "SNKRDUNK includes its estimated fee. Other sellers show item prices." :
      "SNKRDUNK includes its estimated purchase fee, before shipping.", rows};
  if (comparable.length) {
    const [first, next] = comparable, a = first.offer, b = next.offer;
    const match = gradeText(first.e), source = markets.get(a.source), other = markets.get(b.source);
    const saving = b.price_minor - a.price_minor;
    if (saving === 0) return {kind: "comparison", title: "Same item price", reason:
      source + " and " + other + " both ask " + rows[0].price + " for this " + match + " printing, before shipping.", rows};
    return {kind: "recommendation", title: "Start with " + source, recommendedOfferId: a.offer_id, reason:
      money(saving, first.e.currency) + " less than " + other + " for the same " + match + " printing, before shipping.", rows};
  }
  const [first] = selected.values(), source = markets.get(first.offer.source);
  const strongestSources = [...selected.values()].filter(row => row.proof.strength === first.proof.strength);
  if (first.proof.strength > 0 && strongestSources.length === 1) return {kind: rows.length === 1 ? "single" : "comparison",
    title: "Inspect " + source + " first", recommendedOfferId: first.offer.offer_id,
    reason: "This listing " + first.proof.fact + ".", rows};
  const currencies = new Set(rows.map(row => row.currency));
  const grades = new Set([...selected.values()].map(row => gradeText(row.e)));
  return {kind: rows.length === 1 ? "single" : "comparison", title: rows.length === 1 ? source + " item price" : "Compare item prices",
    reason: currencies.size > 1 ? "These listings use different currencies. Shipping is extra." : grades.size > 1 ?
      "The sellers report different grades or conditions." : "The listings do not establish the same printing, grade and quantity.", rows};
}

function shopperOfferDecision({offers, research, cardId, cardName, requestedPsaGrade = "", showSnkrdunkFeeEstimate = false,
  clock = Date.now(), certificateResults = {}} = {}) {
  if (!cardId || (research?.card_id && research.card_id !== cardId)) return null;
  const observations = comparisonQuality(offers, cardId, clock, certificateResults, requestedPsaGrade).rows;
  const decision = currentDecision({observations, research, cardId, cardName, requestedPsaGrade, showSnkrdunkFeeEstimate, clock});
  if (decision?.rows.some(row => row.source === markets.get("shopify")) ||
      (research?.source_readiness !== undefined && !sourceReadAllowed(research, "shopify"))) return decision;
  for (const {offer, section, reasons} of observations) {
    if (offer.source !== "shopify" || !offer.offer_id || !listingKey(offer) || section !== "review" || offer.card_id !== cardId ||
        reasons.some(reason => ["grade_unsupported", "grade_filter_invalid", "target_dimensions_unknown"].includes(reason))) continue;
    const e = offerEvidence(offer, clock);
    if (e.freshness !== "expired" || e.reviewRequired || !e.hasPrice || offer.price_minor <= 0 || e.availability !== "available" ||
        (requestedPsaGrade && (e.gradeCompany !== "PSA" || e.gradeValue !== requestedPsaGrade)) ||
        wordingCautions(offer.title, cardName).length) continue;
    const lastSeen = {offerId: offer.offer_id, source: markets.get("shopify"), currency: e.currency,
      price: money(offer.price_minor, e.currency), label: "Last seen " + relativeTime(offer.observed_at, clock) + " · " + gradeText(e)};
    if (decision) return {...decision, rows: [...decision.rows, lastSeen]};
    return {kind: "single", title: "Last seen on Shopify", reason: "Recheck this listing for its current price.", rows: [lastSeen]};
  }
  return decision;
}

module.exports = {shopperOfferDecision};
