"use strict";
// "Why this price" for one seller listing (product owner, 2026-11-22). It names the facts Pot already reads that move a
// card's price, and places an ask among the other current asks of its own comparable group.
// Rules: an ask is never called a value or a sale; a position is given only inside one price-comparable group with at
// least two distinct current listings; a grade stays the seller's claim unless a certificate record matched it.
const {offerEvidence, offerSection, comparableAskStats, listingObservations, listingKey} = require("./offerEvidence.cjs");

const FINISH = {normal: "Non-holo", holo: "Holo", reverse: "Reverse holo", reverse_masterball: "Master Ball mirror",
  reverse_pokeball: "Poké Ball mirror", cosmos_holo: "Cosmos holo", alternate_holo: "Alternate holo"};
const EDITION = {first_edition: "1st edition", shadowless: "Shadowless", unlimited: "Unlimited"};
// An ask at half or less of the middle of its group's current asks, or at twice or more, is called out.
const FAR_BELOW = 0.5, FAR_ABOVE = 2;

const tag = (kind, tone, text) => ({kind, tone, text});

function printingTag(e) {
  const t = e.identityEvidence?.status === "exact_match" && e.cardId ? e.identityEvidence.target : null;
  if (!t) return tag("printing", "warning", "Printing not confirmed · lookalike printings can sell for very different prices");
  const parts = [FINISH[t.finish], EDITION[t.edition]].filter(Boolean);
  return tag("printing", "good", parts.length ? `Printing confirmed · ${parts.join(" · ")}` : "Printing confirmed");
}

function gradeTag(e, certificate) {
  if (e.gradeKind === "slab") {
    const name = [e.gradeCompany, e.gradeValue].filter(Boolean).join(" ") || "Slab";
    const label = e.specialLabel ? ` · ${e.specialLabel.replace(/[_\s]+/g, " ")}` : "";
    if (certificate?.blocked) return tag("grade", "danger", `${name}${label} · certificate record does not match`);
    if (certificate?.matched) return tag("grade", "good", `${name}${label} · certificate record matches`);
    return tag("grade", "neutral", `${name}${label} · seller's claim, not checked`);
  }
  if (e.gradeKind === "raw") return e.sellerCondition ? tag("grade", "neutral", `Ungraded · condition: ${e.sellerCondition}`) :
    tag("grade", "warning", "Ungraded · condition not reported");
  return tag("grade", "warning", "Grade not stated");
}

function photoTag(offer, e, photos) {
  if (offer?.source === "shopify") return photos.shown > 0 ? tag("photos", "neutral", "Store images · may not show this copy") :
    tag("photos", "warning", "No store images");
  if (photos.shown > 0) return tag("photos", "neutral", `${photos.shown} listing ${photos.shown === 1 ? "photo" : "photos"}`);
  if (photos.hidden) return tag("photos", "neutral", "Listing photos not shown here");
  return tag("photos", "warning", "No photos of this copy");
}

// The facts behind a listing's price, in a fixed order. `photos` is what the board actually shows:
// {shown: number, hidden: boolean}. `certificate` is the board's certificate state ({matched, blocked}).
function priceTags(offer, {clock = Date.now(), certificate = null, photos = {shown: 0, hidden: false}} = {}) {
  const e = offerEvidence(offer, clock), tags = [printingTag(e), gradeTag(e, certificate), photoTag(offer, e, photos)];
  if (e.lotQuantity === null) tags.push(tag("lot", "warning", "Number of cards not stated"));
  else if (e.lotQuantity > 1) tags.push(tag("lot", "warning", `Lot of ${e.lotQuantity} cards · the price is for all of them`));
  if (e.hasPrice) tags.push(tag("basis", "neutral", "Item price only · shipping, fees and duties not included"));
  if (e.freshness === "expired") tags.push(tag("freshness", "warning", "Not rechecked recently · the ask may have changed"));
  else if (e.freshness !== "current") tags.push(tag("freshness", "warning", "Check time unknown"));
  if (e.reviewRequired) tags.push(tag("review", "warning", "Seller details need checking"));
  return tags;
}

const median = values => {
  const v = [...values].sort((a, b) => a - b), m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const asks = n => `${n} current ${n === 1 ? "ask" : "asks"}`;

// Where this ask sits among the current asks of the same printing, grade claim, condition, currency and lot size,
// measured against the middle (median) of all of them. Returns null whenever the board would not rank the group.
function askPosition(offer, group, {clock = Date.now(), certificateResults = {}} = {}) {
  const target = group?.targetCardId;
  if (!comparableAskStats(group, clock, certificateResults, target)) return null;
  const own = listingKey(offer);
  if (!own || offerSection(offer, clock, certificateResults[offer.offer_id], target) !== "available") return null;
  const current = new Map();
  for (const o of listingObservations(group.offers).offers)
    if (offerSection(o, clock, certificateResults[o.offer_id], target) === "available") current.set(listingKey(o), o);
  if (current.size < 2 || current.get(own)?.price_minor !== offer.price_minor) return null;
  const prices = [...current.values()].map(o => o.price_minor), others = [...current].filter(([key]) => key !== own).map(([, o]) => o.price_minor);
  const price = offer.price_minor, middle = median(prices), all = asks(prices.length);
  if (middle > 0 && price <= middle * FAR_BELOW)
    return {kind: "far_below", tone: "caution", text: `Far below the middle of ${all} · check it's genuine and the same card`};
  if (middle > 0 && price >= middle * FAR_ABOVE)
    return {kind: "far_above", tone: "warning", text: `Far above the middle of ${all} · check what's different`};
  if (others.every(p => p > price)) return {kind: "lowest", tone: "good", text: `Lowest in this sample · ${all}`};
  if (others.every(p => p < price)) return {kind: "highest", tone: "neutral", text: `Highest in this sample · ${all}`};
  const percent = middle > 0 ? Math.round(Math.abs(price - middle) / middle * 100) : 0;
  if (percent === 0) return {kind: "middle", tone: "neutral", text: `At the middle of ${all}`};
  return {kind: price < middle ? "below" : "above", tone: "neutral", text: `${percent}% ${price < middle ? "below" : "above"} the middle of ${all}`};
}

module.exports = {priceTags, askPosition, FAR_BELOW, FAR_ABOVE};
