"use strict";

const { createHash } = require("node:crypto");
const { DEFAULTS, decisionEvidence } = require("./evidence.cjs");
const { resolveCatalog, fixtureOffers } = require("./fixtures.cjs");
const { buyAndShip } = require("./partners.cjs");

// The sole approved source here is generated in-process. There is no upstream
// pass-through. Access to the private catalog does not grant distribution rights.
const fixturePolicy = Object.freeze({
  pot_fixture: Object.freeze({ ui: true, api: true, mcp: true, persist: true, media: false, handoff: false, export: false }),
});

function admissible(offer, tenant, surface) {
  const policy = Object.hasOwn(fixturePolicy, offer.source) && fixturePolicy[offer.source];
  if (!policy?.[surface] || !policy.persist || !tenant.catalogs.includes(offer.source)) return false;
  return /^[a-z0-9-]{1,40}$/.test(offer.native_id) &&
    offer.url === "https://seller.example.invalid/listing/" + offer.native_id;
}

function selectionKey(row, constraints, shipping, authentication) {
  const evidence = { ...row };
  delete evidence.selectable;
  return createHash("sha256").update(JSON.stringify([evidence, constraints, shipping, authentication])).digest("hex");
}

function proposalView(record, tenant, surface, clock, sources = fixtureOffers, partner = buyAndShip) {
  const { constraints, goal } = record;
  const candidates = tenant.catalogs.includes("pot_fixture") ? resolveCatalog(goal, constraints.language) : [];
  const target = candidates.find(card => card.id === record.targetId) ?? null;
  const { offers, certificates, partial } = target ? sources(target, record.observed) : { offers: [], certificates: {}, partial: false };
  const allowed = offers.filter(offer => admissible(offer, tenant, surface));
  const { comparison, comparable, recommendations, shipping, authentication } =
    decisionEvidence({ offers: allowed, target, constraints, certificates, partial, clock, partner });
  const { exact } = comparison;
  const selected = comparable.find(row => row.id === record.selectedId &&
    selectionKey(row, constraints, shipping, authentication) === record.selectionKey);
  const state = !target ? candidates.length ? "choose_printing" : "clarification_needed"
    : partial ? "partial" : !allowed.length ? "no_supply" : exact.length ? "compare" : "review_required";
  const actions = ["get", "refine"];
  if (target) actions.push("refresh", "clear_printing");
  else if (candidates.length) actions.push("choose_printing");
  const canSelect = tenant.capabilities.includes("select");
  if (canSelect && comparable.length) actions.push("select");
  if (selected && tenant.capabilities.includes("save")) actions.push("save");
  return {
    schema: "pot.decision-proposal.v1", fixture: true, id: record.id, version: record.version,
    goal, constraints, state, updatedAt: new Date(record.updated).toISOString(),
    catalog: { candidates, target, provenance: "pot_fixture_catalog" },
    comparison: { ...comparison, exact: canSelect ? exact : exact.map(row => ({ ...row, selectable: false })) },
    recommendations, shipping, authentication,
    selection: selected ? { offerId: selected.id, copyId: selected.copy.id, reserved: false, purchaseApproved: false } : null,
    selectionNeedsReview: Boolean(record.selectedId && !selected),
    saved: Boolean(selected && record.saved),
    execution: { status: "disabled", purchase: null, authentication: null, shipment: null },
    allowedNextActions: actions,
  };
}

module.exports = { DEFAULTS, proposalView, fixturePolicy, selectionKey };
