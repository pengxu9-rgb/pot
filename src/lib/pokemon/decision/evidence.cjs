"use strict";

const { comparisonQuality } = require("../comparisonQuality.cjs");
const { offerEvidence, listingObservations, comparableOfferGroupKey } = require("../offerEvidence.cjs");
const { certificateRecordView } = require("../certificateRecordView.cjs");
const { buyAndShip } = require("./partners.cjs");

const DEFAULTS = { language: null, condition: null, grade: null, budgetMinor: null,
  currency: "JPY", budgetBasis: "item", destination: null };

function assessBudget(offer, costs, constraints) {
  if (constraints.budgetMinor === null) return "unspecified";
  const basis = constraints.budgetBasis === "item" ? offer : costs.total;
  if (basis.minor === null || basis.currency !== constraints.currency) return "unknown";
  return basis.minor <= constraints.budgetMinor ? "within_budget" : "over_budget";
}

function decisionEvidence({ offers, target, constraints, certificates = {}, partial = false, clock,
  partner = buyAndShip, privateView = false }) {
  const { duplicateObservations, conflictingListings } = listingObservations(offers);
  const shipping = partner.shipping({ destination: constraints.destination });
  const authentication = partner.authentication({ destination: constraints.destination });
  const quality = comparisonQuality(offers, target?.id, clock, certificates, constraints.grade || "");
  const rows = quality.rows.map(({ offer, section, reasons, labels }) => {
    const evidence = offerEvidence(offer, clock);
    const cert = certificateRecordView(offer, certificates[offer.offer_id], clock);
    const item = { status: evidence.hasPrice ? "seller_claim" : "unknown", minor: evidence.hasPrice ? offer.price_minor : null, currency: evidence.currency };
    const budget = assessBudget(item, shipping.components, constraints);
    const formatMismatch = constraints.condition && evidence.gradeKind !== "unknown" &&
      evidence.gradeKind !== (constraints.condition === "graded" ? "slab" : "raw");
    const budgetBlocked = ["unknown", "over_budget"].includes(budget);
    const selectable = section === "available" && !formatMismatch && !budgetBlocked;
    const group = section === "available" && !formatMismatch
      ? JSON.stringify([privateView ? offer.source : null, comparableOfferGroupKey(offer, target.id, evidence),
        evidence.gradeKind === "slab" ? evidence.sellerCondition?.toLowerCase() || null : null])
      : null;
    return {
      id: offer.offer_id, source: offer.source, sourceId: privateView ? null : offer.native_id, listingUrl: privateView ? null : offer.url,
      title: privateView ? null : offer.title, printingId: evidence.identityEvidence?.status === "exact_match" ? offer.card_id : null,
      copy: { id: privateView ? null : offer.copy_id ?? null, physicalPossession: "unknown" },
      seller: evidence.seller?.reported ? { id: privateView ? null : offer.seller.id, name: offer.seller.display_name,
        evidence: privateView ? "seller_claim" : "fixture_seller_claim" } : null,
      grade: { kind: evidence.gradeKind, company: evidence.gradeCompany, value: evidence.gradeValue, label: evidence.gradeLabel,
        condition: evidence.sellerCondition, evidence: evidence.gradeKind === "unknown" ? "unknown" : "seller_claim" },
      certificate: { provider: "PSA", evidence: cert.blocked ? privateView ? "record_conflict" : "fixture_record_conflict" : "unknown", label: cert.label, physicalAuthenticity: "unknown" },
      media: { actualItemPhoto: null, representativeImage: null }, // Upstream image rights default to deny.
      matching: { basis: evidence.identityEvidence?.basis ?? "unknown",
        fields: evidence.identityEvidence?.matched_fields ?? [], status: evidence.identityStatus },
      price: item, budget, observedAt: offer.observed_at, freshUntil: offer.fresh_until,
      freshness: evidence.freshness, availability: evidence.availability,
      section: formatMismatch && section === "available" ? "excluded" : section,
      reasons: [...reasons, ...(formatMismatch ? ["format_mismatch"] : []), ...(budgetBlocked ? [budget] : [])],
      notes: [...labels, ...(formatMismatch ? ["Card format differs from your brief."] : []),
        ...(budget === "unknown" ? ["Budget fit is unknown in the selected currency and cost basis."] : []),
        ...(budget === "over_budget" ? ["This ask exceeds your budget."] : [])],
      group, selectable,
    };
  });
  const isAlternative = row => row.section === "excluded" &&
    row.reasons.some(reason => ["target_mismatch", "grade_mismatch", "format_mismatch"].includes(reason)) &&
    !row.reasons.some(reason => ["identity_conflict", "certificate_conflict", "not_original"].includes(reason));
  const exact = rows.filter(row => row.section === "available");
  const comparable = exact.filter(row => row.selectable);
  const recommendations = comparable.flatMap(row => {
    const peers = comparable.filter(peer => peer.group === row.group);
    if (peers.length < 2 || !peers.every(peer => row.price.minor <= peer.price.minor) ||
        peers.filter(peer => peer.price.minor === row.price.minor).length !== 1) return [];
    return [{ offerId: row.id, reason: "Lowest item ask in its like-for-like comparison group.",
      tradeOff: "Delivery cost and physical authenticity are unknown." }];
  });
  return {
    comparison: { exact, unresolved: rows.filter(row => row.section === "review"),
      alternatives: rows.filter(isAlternative),
      excluded: rows.filter(row => row.section === "sold" || row.section === "excluded" && !isAlternative(row)),
      duplicateObservations, conflictingListings, partial },
    comparable, recommendations, shipping, authentication,
  };
}

module.exports = { DEFAULTS, decisionEvidence };
