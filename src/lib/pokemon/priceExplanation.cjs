"use strict";
// "Why this price" for one seller listing (product owner, 2026-11-22). It names the facts Pot already reads that move a
// card's price, and places an ask among the other current asks of its own comparable group.
// Rules: an ask is never called a value or a sale; a position is given only inside one price-comparable group with at
// least two distinct current listings; a grade stays the seller's claim unless a certificate record matched it.
const {offerEvidence, offerSection, comparableAskStats, listingObservations, listingKey} = require("./offerEvidence.cjs");
const {comparisonAssessment} = require("./comparisonQuality.cjs");

const LANGUAGE = {ja: "Japanese", en: "English", "zh-Hans": "Simplified Chinese", "zh-Hant": "Traditional Chinese", ko: "Korean",
  fr: "French", de: "German", es: "Spanish", it: "Italian", pt: "Portuguese"};
const FINISH = {normal: "Non-holo", holo: "Holo", reverse: "Reverse holo", reverse_masterball: "Master Ball mirror",
  reverse_pokeball: "Poké Ball mirror", cosmos_holo: "Cosmos holo", alternate_holo: "Alternate holo"};
const EDITION = {first_edition: "1st edition", shadowless: "Shadowless", unlimited: "Unlimited"};
// With at least three current asks, one at half or less of their middle, or at twice or more, is called out.
const FAR_BELOW = 0.5, FAR_ABOVE = 2, FAR_MINIMUM_ASKS = 3;

const tag = (kind, tone, text) => ({kind, tone, text});

// `reasons` are the board's comparison reasons for this row; the printing tag never contradicts them.
function printingTag(e, targetCardId, reasons) {
  if (reasons.includes("identity_conflict")) return tag("printing", "danger", "Printing details conflict · check which card this is");
  if (reasons.includes("target_mismatch")) return tag("printing", "danger", "A different printing from the card you asked for");
  const t = e.identityEvidence?.status === "exact_match" && e.cardId ? e.identityEvidence.target : null;
  if (!t || (targetCardId && (e.cardId !== targetCardId || (e.identityEvidence.target_card_id && e.identityEvidence.target_card_id !== targetCardId))))
    return tag("printing", "warning", "Printing not confirmed · lookalike printings can sell for very different prices");
  const parts = [LANGUAGE[t.language] || t.language, FINISH[t.finish], EDITION[t.edition]].filter(Boolean);
  // Without a requested card there is nothing to confirm against: the listing's own proof is only recorded.
  if (!targetCardId) return tag("printing", "neutral", parts.length ? `Printing recorded · ${parts.join(" · ")}` : "Printing recorded");
  return tag("printing", "good", parts.length ? `Printing confirmed · ${parts.join(" · ")}` : "Printing confirmed");
}

function gradeTag(e, certificate) {
  if (e.gradeKind === "slab") {
    const name = [e.gradeCompany, e.gradeValue].filter(Boolean).join(" ") || "Slab";
    const label = e.specialLabel ? ` · ${e.specialLabel.replace(/[_\s]+/g, " ")}` : "";
    if (certificate?.blocked) return tag("grade", "danger", `${name}${label} · certificate record does not match`);
    if (certificate?.matched) return tag("grade", "good", `${name}${label} · certificate record matches`);
    if (certificate?.gradeMatched) return tag("grade", "neutral", `${name}${label} · record grade matches, card not checked`);
    if (certificate?.recordFound) return tag("grade", "neutral", `${name}${label} · record found, not compared`);
    return tag("grade", "neutral", `${name}${label} · seller's claim, not checked`);
  }
  if (e.gradeKind === "raw") return e.sellerCondition ? tag("grade", "neutral", `Ungraded · seller's condition: ${e.sellerCondition}`) :
    tag("grade", "warning", "Ungraded · condition not reported");
  return tag("grade", "warning", "Grade not stated");
}

function photoTag(offer, photos) {
  if (photos.shown > 0) return offer?.source === "shopify" ? tag("photos", "neutral", "Store images · may not show this copy") :
    tag("photos", "neutral", `${photos.shown} listing ${photos.shown === 1 ? "photo" : "photos"}`);
  if (photos.hidden) return tag("photos", "neutral", `${offer?.source === "shopify" ? "Store images" : "Listing photos"} not shown here`);
  return offer?.source === "shopify" ? tag("photos", "warning", "No store images") : tag("photos", "warning", "No photos of this copy");
}

function lotTag(e) {
  if (e.reviewReasons.includes("Lot quantity needs review")) return tag("lot", "warning", "Number of cards differs between listing fields");
  if (e.lotQuantity === null) return tag("lot", "warning", "Number of cards not stated");
  return e.lotQuantity > 1 ? tag("lot", "warning", `Lot of ${e.lotQuantity} cards · the price is for all of them`) : null;
}

function reviewTag(e) {
  const reasons = e.reviewReasons.filter(r => r !== "Lot quantity needs review");
  if (reasons.length) return tag("review", "warning", `Needs checking · ${reasons[0].replaceAll("_", " ")}${reasons.length > 1 ? ` (+${reasons.length - 1} more)` : ""}`);
  return e.reviewRequired && !e.reviewReasons.length ? tag("review", "warning", "Needs checking · the grade evidence") : null;
}

// The facts behind a listing's price, in a fixed order.
// photos: what the board actually shows, {shown, hidden}. certificate: the board's certificate record view.
// targetCardId + reasons: the requested card and the board's comparison reasons for this row (worked out here when not given).
function priceTags(offer, {clock = Date.now(), certificate = null, photos = {shown: 0, hidden: false}, targetCardId = null, reasons = null} = {}) {
  const e = offerEvidence(offer, clock);
  if (!Array.isArray(reasons)) reasons = comparisonAssessment(offer, targetCardId, clock).reasons;
  const tags = [printingTag(e, targetCardId, reasons), gradeTag(e, certificate), photoTag(offer, photos), lotTag(e)];
  if (e.hasPrice) tags.push(offer.price_minor === 0 ? tag("basis", "danger", "Price shown as 0 · check the listing") :
    tag("basis", "neutral", "Item price only · shipping, fees and duties not included"));
  if (e.freshness === "expired") tags.push(tag("freshness", "warning", "Not rechecked recently · the ask may have changed"));
  else if (e.freshness !== "current") tags.push(tag("freshness", "warning", "Check time unknown"));
  tags.push(reviewTag(e));
  return tags.filter(Boolean);
}

const median = values => {
  const v = [...values].sort((a, b) => a - b), m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const asks = n => `${n} current ${n === 1 ? "ask" : "asks"}`;

function place(price, allPrices) {
  const all = asks(allPrices.length);
  if (price === 0) return {kind: "zero", tone: "caution", text: "Price shown as 0 · check the listing before relying on it"};
  // A zero ask is flagged on its own row and never moves the others' middle, lowest or highest.
  const prices = allPrices.filter(p => p > 0);
  if (prices.length < 2) return {kind: "only_priced", tone: "neutral", text: `The only ask above 0 · ${all}`};
  const middle = median(prices), low = Math.min(...prices), high = Math.max(...prices);
  if (prices.length >= FAR_MINIMUM_ASKS && middle > 0) {
    if (price <= middle * FAR_BELOW) return {kind: "far_below", tone: "caution", text: `Far below the middle of ${all} · check it's genuine and the same card`};
    if (price >= middle * FAR_ABOVE) return {kind: "far_above", tone: "warning", text: `Far above the middle of ${all} · check what's different`};
  }
  if (low === high) return {kind: "same", tone: "neutral", text: `Same as the other ${prices.length === 2 ? "ask" : "asks"} · ${all}`};
  if (price === low) return {kind: "lowest", tone: "good", text: `Lowest in this sample · ${all}`};
  if (price === high) return {kind: "highest", tone: "neutral", text: `Highest in this sample · ${all}`};
  const percent = middle > 0 ? Math.round(Math.abs(price - middle) / middle * 100) : 0;
  if (percent === 0) return {kind: "middle", tone: "neutral", text: `At the middle of ${all}`};
  return {kind: price < middle ? "below" : "above", tone: "neutral", text: `${percent}% ${price < middle ? "below" : "above"} the middle of ${all}`};
}

// Where each current ask of one group sits among the group's current asks (same printing, grade claim, condition,
// currency and lot size), measured against their middle (median). Computed once per group; returns a Map from each
// offer object in group.offers to its position. Empty whenever the board would not rank the group.
function askPositions(group, {clock = Date.now(), certificateResults = {}} = {}) {
  const positions = new Map(), target = group?.targetCardId;
  if (!comparableAskStats(group, clock, certificateResults, target)) return positions;
  const current = new Map();
  for (const o of listingObservations(group.offers).offers)
    if (offerSection(o, clock, certificateResults[o.offer_id], target) === "available") current.set(listingKey(o), o);
  if (current.size < 2) return positions;
  const prices = [...current.values()].map(o => o.price_minor);
  for (const offer of group.offers) {
    const key = listingKey(offer);
    if (!key || current.get(key)?.price_minor !== offer.price_minor ||
        offerSection(offer, clock, certificateResults[offer.offer_id], target) !== "available") continue;
    positions.set(offer, place(offer.price_minor, prices));
  }
  return positions;
}

// One offer's position; prefer askPositions when rendering a whole group.
function askPosition(offer, group, options = {}) {
  if (!group || !Array.isArray(group.offers) || !group.offers.includes(offer)) return null;
  return askPositions(group, options).get(offer) || null;
}

module.exports = {priceTags, askPositions, askPosition, FAR_BELOW, FAR_ABOVE, FAR_MINIMUM_ASKS};
