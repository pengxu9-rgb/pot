"use strict";

const { comparisonChannels } = require("../comparisonChannels.cjs");
const { validateOffer } = require("../commerceContract.cjs");
const { offerEvidence } = require("../offerEvidence.cjs");
const { sourceReadAllowed } = require("../sourceReadiness.cjs");
const { DEFAULTS, decisionEvidence } = require("./evidence.cjs");

const COHORT = "ja:SV4A:349/190:holo";
const SOURCES = ["snkrdunk", "shopify"];

function privateDecisionReview({ card, research, requestedSources = [], clock = Date.now(), grade, budgetMinor, currency, destination }) {
  if (card?.card_id !== COHORT || card.language !== "ja" || typeof card.set_code !== "string" || card.set_code.toUpperCase() !== "SV4A" ||
      card.collector_number !== "349/190" || typeof card.name !== "string" || !card.name.trim()) return null;
  const target = { id: COHORT, name: card.name, language: "ja", set: "SV4A", number: "349/190", finish: "holo" };
  const constraints = { ...DEFAULTS, language: "ja", condition: grade ? "graded" : null, grade: grade || null,
    budgetMinor: Number.isSafeInteger(budgetMinor) && budgetMinor > 0 ? budgetMinor : null,
    currency: /^[A-Z]{3}$/.test(currency || "") ? currency : null,
    destination: /^[A-Z]{2}$/.test(destination || "") ? destination : null };
  const requested = SOURCES.filter(source => requestedSources.includes(source));
  const channels = research?.card_id === COHORT && research.mode === "on_demand_research" && comparisonChannels(research);
  const currentChannels = requested.map(source => channels?.rows?.find(row => row.source === source && row.requested));
  const admitted = new Set(currentChannels.filter(row => row && (row.success || row.partial) &&
    sourceReadAllowed(research, row.source)).map(row => row.source));
  let dropped = false;
  const offers = admitted.size ? research.offers.filter(offer => {
    if (!admitted.has(offer?.source)) return false;
    try { validateOffer(offer); } catch { dropped = true; return false; }
    if (offer.synthetic === true || offer.scope !== "listing") { dropped = true; return false; }
    // A released Shopify view must never keep even a derived listing summary.
    if (offer.source === "shopify" && offerEvidence(offer, clock).freshness !== "current") {
      dropped = true;
      return false;
    }
    return true;
  }) : [];
  const incomplete = currentChannels.some(row => !row || !row.success || !admitted.has(row.source)) || dropped;
  const evidence = decisionEvidence({ offers, target, constraints, clock, privateView: true, partial: incomplete });
  const { comparison, recommendations, shipping } = evidence;
  const state = !requested.length || !research || research.card_id !== COHORT ? "awaiting_check"
    : incomplete ? "partial"
    : !offers.length ? "no_supply"
    : !comparison.exact.length ? "review_required"
    : "compare";
  return {
    schema: "pot.decision-proposal.v1", fixture: false, scope: "private_current_view", state, target, constraints,
    comparison: {
      exact: comparison.exact.map(row => ({ ...row, selectable: false })),
      needsReview: comparison.unresolved.length,
      excluded: comparison.alternatives.length + comparison.excluded.length,
      partial: incomplete,
    },
    recommendations,
    shipping,
    execution: { status: "disabled" },
  };
}

module.exports = { privateDecisionReview };
