"use strict";
const {offerEvidence, listingObservations, groupComparableOffers} = require("./offerEvidence.cjs");
const {certificateRecordView} = require("./certificateRecordView.cjs");
const {platformIdentity} = require("./sellerEvidence.cjs");
const {soldAsCopy} = require("./originalCard.cjs");

const SECTIONS = ["available", "review", "excluded", "sold"];
const REASONS = {
  not_original: "The seller’s own words say this isn’t an original card",
  target_missing: "No catalog printing is bound to this comparison",
  target_mismatch: "This listing refers to a different catalog card",
  target_dimensions_unknown: "The catalog variant cannot be interpreted safely for comparison",
  identity_conflict: "Printing or language evidence conflicts",
  title_names_other_printing: "The listing title names a different printing of this card",
  certificate_conflict: "Certificate evidence blocks this listing",
  multiple_cards: "Multi-card listing excluded from single-card comparison; no unit price is inferred",
  grade_mismatch: "Seller grade claim differs from the requested PSA grade",
  grade_filter_invalid: "The requested PSA grade cannot be interpreted",
  printing_unverified: "Exact printing, language, finish and edition are not established",
  quantity_unknown: "The seller doesn’t say how many cards are included",
  grade_unknown: "Seller grade claim is missing or ambiguous",
  grade_unsupported: "Grader or grade value is outside the supported comparison groups",
  raw_condition_unknown: "Raw-card condition is not reported",
  stale: "Availability or price needs a fresh observation",
  stock_unknown: "Availability is not established",
  inactive: "Sold or unavailable; retained for inspection only",
  price_missing: "Item price and currency are required",
  price_zero: "A positive item price is required for comparison",
  not_listing: "This is a product reference, not an exact listing",
  evidence_review: "Conflicting or incomplete seller evidence needs review",
};

function targetCoordinates(cardId) {
  if (typeof cardId !== "string") return null;
  const [language, set, number, variant, extra] = cardId.split(":");
  // Match the server's catalog_identity_target variant decoding. Plain finishes
  // do not imply standard/unlimited edition; exact structured proof still has
  // to supply that dimension. An explicit vintage suffix must agree as well.
  let finish = variant?.normalize("NFKC").trim().toLowerCase(), edition = null;
  for (const [suffix, value] of [["_1st_edition", "first_edition"], ["_unlimited", "unlimited"], ["_shadowless", "shadowless"]]) {
    if (finish?.endsWith(suffix)) { finish = finish.slice(0, -suffix.length); edition = value; break; }
  }
  finish = {"non-holo":"normal", "non holo":"normal", nonfoil:"normal", "non-foil":"normal", "non foil":"normal", "no holo":"normal", "ノンホロ":"normal", "ホロ":"holo", "reverse holo":"reverse", "マスターボールミラー":"reverse_masterball", "モンスターボールミラー":"reverse_pokeball"}[finish] || finish;
  if (extra !== undefined || !["ja", "en", "zh-Hans", "zh-Hant", "ko", "fr", "de", "es", "it", "pt"].includes(language) ||
      !/^[A-Z0-9][A-Z0-9._-]{0,39}$/i.test(set || "") ||
      !/^[A-Z]?[0-9]{1,4}[A-Z]?(?:\/[A-Z]?[0-9]{1,4}[A-Z]?)?$/i.test(number || "") ||
      !["normal", "holo", "reverse", "reverse_masterball", "reverse_pokeball", "cosmos_holo", "alternate_holo"].includes(finish)) return null;
  return {language, set_code: set.toUpperCase(), collector_number: number.toUpperCase().replace(/[0-9]+/g, n => String(Number(n))), finish, ...(edition ? {edition} : {})};
}

// This gate is narrower than informational selection. It admits single-card
// asking prices only; a search hit, a title claim or a lot total cannot qualify.
// Certificate matching is deliberately separate from a seller's grade claim.
// A listing title that names one mirror pattern ("Master Ball Mirror", "モンボミラー") is a different printing from a card
// of another finish. Live 25 Nov: SNKRDUNK "Pikachu C: Master Ball Mirror [SV2a 025/165]" PSA 10 at 250,000 yen sat
// among the plain SV2A 025/165 card's offers. View-time negative evidence only: it never proves a printing and never
// changes the listing's identity evidence. A ball name alone ("Poké Ball [SV2a 165/165]", a trainer card) is not a
// pattern. Only one uncontradicted, affirmative pattern can rule out a printing.
// "Foil" is left out on purpose: sellers use it for an ordinary holo.
const MIRROR_WORD = "(?:mirror|ミラー|미러|rev(?:erse)?\\.?(?:\\s*holo)?|\\brh\\b|リバース|pattern|柄|镜面|鏡面)";
const BALL = {reverse_masterball: "(?:master[\\s-]*ball|マスターボール|マスボ|大师球|大師球|마스터볼)", reverse_pokeball: "(?:pok[eé][\\s-]*ball|monster[\\s-]*ball|モンスターボール|モンボ|精灵球|精靈球|몬스터볼)"};
// A seller can offer a choice of patterns with just one "Mirror" label.
const CHOICE = `(?:\\s*${MIRROR_WORD})?\\s*(?:or\\s*(?:not\\s+)?|(?:and|vs\\.?|/|&|または)\\s*)`;
const MIRROR_CHOICE = new RegExp(`${BALL.reverse_masterball}${CHOICE}${BALL.reverse_pokeball}|${BALL.reverse_pokeball}${CHOICE}${BALL.reverse_masterball}`, "iu");
// A negation may sit before the whole phrase or before an "X or" list ("Not a Poké Ball or Master Ball mirror").
const NEGATED_BEFORE = /(?:\b(?:not|no|non|without|except|excluding)\b[^.,;:/|()\[\]]{0,32}|\bnon-|非|不是)$/iu;
const NEGATED_AFTER = /^\s*(?:ではない|じゃない|ではありません|なし|無し|以外|は除く)/u;
function titleNamesOtherMirror(title, targetFinish) {
  if (typeof title !== "string" || !targetFinish || targetFinish === "reverse") return false;
  const text = title.normalize("NFKC"), affirmed = new Set(), negated = new Set();
  if (MIRROR_CHOICE.test(text)) return false;
  for (const [finish, ball] of Object.entries(BALL)) {
    for (const match of text.matchAll(new RegExp(`${ball}\\s*${MIRROR_WORD}|${MIRROR_WORD}\\s*${ball}`, "giu"))) {
      const before = text.slice(Math.max(0, match.index - 42), match.index).split(/\bbut\b/iu).pop();
      if (/\bnot\s+only\s+(?:(?:a|the)\s+)?$/iu.test(before)) return false;
      const after = text.slice(match.index + match[0].length);
      (NEGATED_BEFORE.test(before) || NEGATED_AFTER.test(after) ? negated : affirmed).add(finish);
    }
  }
  const [finish] = affirmed;
  return affirmed.size === 1 && !negated.has(finish) && finish !== targetFinish;
}

function comparisonAssessment(offer, cardId, clock = Date.now(), certificateResult, requestedPsaGrade = "") {
  const e = offerEvidence(offer, clock), reasons = [];
  const add = code => { if (!reasons.includes(code)) reasons.push(code); };
  const target = typeof cardId === "string" && cardId.trim() === cardId && cardId ? cardId : null;
  const coordinates = targetCoordinates(target);
  const excluded = () => ({section: "excluded", reasons, labels: reasons.map(code => REASONS[code])});
  // First, so it is the reason shown. The server refuses to choose or check out a set-aside listing too (shopifyBuyingServer.cjs).
  if (soldAsCopy(offer)) add("not_original");
  if (e.identityStatus === "identity_conflict" || e.identityEvidence?.status === "conflict" ||
      e.catalogCoordinates?.status === "conflict" || e.platformProduct?.status === "conflict" ||
      ["Card identity evidence is invalid", "Card identity evidence conflicts", "Platform product and exact listing fields disagree", "Catalog coordinate evidence is invalid"].some(r => e.reviewReasons.includes(r))) add("identity_conflict");
  if (target && (e.cardId && e.cardId !== target || e.identityEvidence?.target_card_id && e.identityEvidence.target_card_id !== target)) add("target_mismatch");
  if (coordinates && e.identityEvidence?.target && Object.keys(coordinates).some(field =>
      e.identityEvidence.target[field] != null && e.identityEvidence.target[field] !== coordinates[field])) add("target_mismatch");
  if (coordinates && titleNamesOtherMirror(offer?.title, coordinates.finish)) add("title_names_other_printing");
  if (certificateRecordView(offer, certificateResult, clock).blocked) add("certificate_conflict");
  if (e.lotQuantity !== null && e.lotQuantity !== 1) add("multiple_cards");
  const gradeRequested = requestedPsaGrade !== "" && requestedPsaGrade != null;
  const gradeValid = typeof requestedPsaGrade === "string" && /^(?:10|[1-9](?:\.5)?)$/.test(requestedPsaGrade);
  if (gradeRequested && gradeValid && e.gradeKind !== "unknown" &&
      (e.gradeKind !== "slab" || e.gradeCompany !== "PSA" || e.gradeValue !== requestedPsaGrade)) add("grade_mismatch");
  if (reasons.length) return excluded();
  if (["sold_out", "unavailable", "withdrawn"].includes(e.availability)) {
    add("inactive"); return {section: "sold", reasons, labels: reasons.map(code => REASONS[code])};
  }
  if (!target) add("target_missing");
  else if (!coordinates) add("target_dimensions_unknown");
  if (gradeRequested && !gradeValid) add("grade_filter_invalid");
  if (!e.identityEvidence || e.identityEvidence.status !== "exact_match" || e.cardId !== target) add("printing_unverified");
  if (e.lotQuantity === null) add("quantity_unknown");
  if (e.gradeKind === "unknown") add("grade_unknown");
  if (e.gradeKind === "slab" && (!["PSA", "BGS", "CGC", "ARS"].includes(e.gradeCompany) || !/^(?:10|[1-9](?:\.5)?)$/.test(e.gradeValue || ""))) add("grade_unsupported");
  if (e.gradeKind === "raw" && !e.sellerCondition) add("raw_condition_unknown");
  if (e.freshness !== "current") add("stale");
  if (e.availability !== "available") add("stock_unknown");
  if (!e.hasPrice) add("price_missing");
  else if (offer.price_minor === 0) add("price_zero");
  if (offer?.scope !== "listing") add("not_listing");
  if (e.reviewRequired || !e.priceComparable && !reasons.length) add("evidence_review");
  return {section: reasons.length ? "review" : "available", reasons, labels: reasons.map(code => REASONS[code])};
}

function comparisonQuality(offers, cardId, clock = Date.now(), certificateResults = {}, requestedPsaGrade = "") {
  const rows = listingObservations(offers).offers.map(offer => ({offer,
    ...comparisonAssessment(offer, cardId, clock, certificateResults[offer.offer_id], requestedPsaGrade)}));
  const counts = {available: 0, review: 0, excluded: 0, sold: 0}, gaps = {};
  for (const row of rows) {
    counts[row.section]++;
    for (const reason of row.reasons) gaps[reason] = (gaps[reason] || 0) + 1;
  }
  return {rows, counts, gaps};
}

function qualityOffers(quality, {section = "available", source = "all", sort = "source"} = {}, cardId, clock = Date.now()) {
  // Unknown filters fail closed to the default qualified view.
  const selected = SECTIONS.includes(section) || section === "all" ? section : "available";
  const rows = quality.rows.filter(r => (selected === "all" || r.section === selected) &&
    (source === "all" || platformIdentity(r.offer.source) === platformIdentity(source)));
  return SECTIONS.flatMap(status => groupComparableOffers(rows.filter(r => r.section === status).map(r => r.offer), cardId, clock,
    {sort: status === "available" ? sort : "source"}).flatMap(g => g.offers));
}

module.exports = {titleNamesOtherMirror, BALL, SECTIONS, REASONS, comparisonAssessment, comparisonQuality, qualityOffers};
