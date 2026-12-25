"use strict";
// One wording of an offer's comparison assessment, for every list that shows offers: the card hub's rows and the older
// offer board (architecture review 2026-12-09, step 3). Before this, each wrote its own line from the same reasons, and
// they drifted: the board named listings with no grade, and the hub's line ignored that reason (walkthrough 9).
//
// entry: {offer, section, reasons, labels}, as comparisonAssessment (comparisonQuality.cjs) returns it with its offer.
// Display only: it never decides that an offer may be bought.
const {catalogCoordinateView, platformProductView} = require("./listingEvidence.cjs");
const {soldAsCopy, copyLine} = require("./originalCard.cjs");

const PLATFORMS = {snkrdunk: "SNKRDUNK", mercari: "Mercari JP", shopify: "Shopify", ebay: "eBay", ebay_us: "eBay"};
const FIELD_NAMES = {language: "language", set_code: "set", collector_number: "number", finish: "finish", edition: "edition"};

function platformLabel(source) {
  return PLATFORMS[source] || (typeof source === "string" && source ? source : "Marketplace");
}

// A conflict names rarity too (a Shopify title's rarity word, listingEvidence.cjs); a rarity the title doesn't name is
// no extra thing to check, so the missing list leaves it out.
const CONFLICT_NAMES = {...FIELD_NAMES, rarity: "rarity"};

function listedFields(fields, names_ = FIELD_NAMES) {
  const names = (Array.isArray(fields) ? fields : []).map(f => names_[f]).filter(Boolean);
  if (!names.length) return "";
  return names.length === 1 ? names[0] : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

// The line, and the reasons it says (so a list of the rest never repeats them).
// names: its title names the card's set and number in words the evidence doesn't record ("Pokemon Card 151").
function matchLine({offer, section, reasons = [], labels = []}, names = false) {
  const e = offer?.identity_evidence;
  const first = {tone: section === "review" ? "check" : "other", text: labels[0] || (section === "review" ? "Needs a check before buying" : "Not this card"), said: reasons.slice(0, 1)};
  if (section === "available") {
    const matched = listedFields(e?.matched_fields);
    return {tone: "ok", text: matched ? `Matches ${matched}` : "Exact match", said: []};
  }
  const copy = section === "excluded" && reasons[0] === "not_original" && soldAsCopy(offer);
  if (copy) return {tone: "other", text: copyLine(copy), said: ["not_original"]};
  // Live check (2026-12-10): a set-aside "Mew ex SR #195/165" said only "Printing or language evidence conflicts".
  // It names what the listing says differently, where the evidence records it.
  // A product page or catalog coordinates that disagree too keep the reason's own label (it covers both).
  const alsoElsewhere = catalogCoordinateView(offer)?.status === "conflict" || platformProductView(offer)?.status === "conflict";
  const conflicts = section === "excluded" && reasons[0] === "identity_conflict" && !alsoElsewhere ? listedFields(e?.conflicting_fields, CONFLICT_NAMES) : "";
  if (conflicts) return {tone: "other", text: `${e.basis === "merchant_title_claim" ? "The seller’s title" : "The listing"} names another ${conflicts}`, said: ["identity_conflict"]};
  if (section !== "review") return first;
  // SNKRDUNK's own product page names the set and number. That isn't the listing proving language, finish and
  // edition, so the row still needs a check, but it says what does match (walkthrough 3, 2026-12-09: a title reading
  // "Mew ex SAR [SV2a 205/165]" was told to check its set and number).
  const coordinates = catalogCoordinateView(offer);
  if (coordinates?.status === "coordinates_match" && Array.isArray(e?.missing_fields)) {
    const rest = listedFields(e.missing_fields.filter(f => f !== "set_code" && f !== "collector_number"));
    return {tone: "check", text: `Set and number match ${platformLabel(offer.source)}’s product page${rest ? ` · check the ${rest}` : ""}`, said: ["printing_unverified"]};
  }
  // An eBay listing the hub read for this printing: its title named the card, set and number (ebayHubOffers.cjs).
  if (offer?.ebay_title_match === true && !e)
    return {tone: "check", text: offer.ebay_title_names === "number" ? "The seller’s title names this card and number · check the photo for the set, language, finish and edition" : "The seller’s title names this card, set and number · check the photo for language, finish and edition", said: ["printing_unverified"]};
  const missing = listedFields(e?.missing_fields?.filter(f => !names || (f !== "set_code" && f !== "collector_number")));
  return missing ? {tone: "check", text: `Check the ${missing}`, said: ["printing_unverified"]} : first;
}

// Walkthrough 9 (2026-12-09): in a PSA 10 search for Giratina V 186/196, an ungraded "Giratina V (Alternate Full Art)
// (186/196)" at $784 sat under Needs checking with "Check the language, set, finish and edition", the one row under
// the $800 budget. A listing whose text names no grade may still be a slab, so it stays to check, but it says so.
function rowLine(entry, {requestedPsaGrade = "", names = false} = {}) {
  const line = matchLine(entry, names);
  // A line that already is the missing grade ("Seller grade claim is missing or ambiguous") doesn't say it twice.
  if (entry.section !== "review" || !requestedPsaGrade || !entry.reasons?.includes("grade_unknown") || line.said.includes("grade_unknown")) return line;
  return {...line, text: `${line.text} · the seller’s text names no grade`, said: [...line.said, "grade_unknown"]};
}

// The assessment's labels the line doesn't already say, in the assessment's order.
function rowDetails(entry, line) {
  const reasons = entry.reasons || [], labels = entry.labels || [];
  return labels.filter((_, i) => !line.said.includes(reasons[i]));
}

module.exports = {rowLine, rowDetails, platformLabel};
