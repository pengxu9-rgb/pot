"use strict";

const { createHash } = require("node:crypto");
const { error } = require("./contract.cjs");

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const kinds = ["processing", "unknown", "succeeded", "failed", "cancelled"];
const fees = ["domesticShipping", "internationalShipping", "tax", "duty", "serviceFee", "authentication", "insurance"];
const amount = value => Number.isSafeInteger(value) && value >= 0;
const present = value => typeof value === "string" && value.trim().length > 0 && value.length <= 512;
const epoch = value => typeof value === "string" ? Date.parse(value) : NaN;

// Revalidation reads a provider quote and a currently eligible selection from
// the server. The public routes have no execution adapter or execution scope.
function quoteTerms(quote, selected, clock) {
  if (!selected || selected.fixture !== true || selected.available !== true || !quote || quote.fixture !== true ||
      quote.available !== true || ![quote.printingId, quote.copyId, quote.sellerId, quote.offerId].every(present) ||
      quote.printingId !== selected.printingId || quote.copyId !== selected.copyId ||
      quote.sellerId !== selected.sellerId || quote.offerId !== selected.offerId ||
      quote.destination !== selected.destination || quote.currency !== selected.currency || quote.item !== selected.item ||
      !(epoch(quote.expiresAt) > clock) || ![quote.provider, quote.id, quote.deliveryMethod, quote.destination,
        quote.destinationBinding, quote.termsRevision, quote.restrictionsRevision].every(present) ||
      !/^[A-Z]{3}$/.test(quote.currency) || !amount(quote.item) || !amount(quote.total) ||
      !fees.every(key => amount(quote.fees?.[key])) ||
      quote.total !== quote.item + fees.reduce((sum, key) => sum + quote.fees[key], 0)) throw error("quote_unavailable", 409);
  return {
    provider: quote.provider, quoteId: quote.id, offerId: quote.offerId, printingId: quote.printingId,
    copyId: quote.copyId, sellerId: quote.sellerId, currency: quote.currency, item: quote.item, total: quote.total,
    fees: Object.fromEntries(fees.map(key => [key, quote.fees[key]])), deliveryMethod: quote.deliveryMethod,
    destination: quote.destination, destinationBinding: quote.destinationBinding, expiresAt: quote.expiresAt,
    termsRevision: quote.termsRevision, restrictionsRevision: quote.restrictionsRevision,
  };
}

function createExecutionScaffold({ store, adapter, selectedProposal, verifyShopper, now = Date.now }) {
  const enabled = principal => {
    if (adapter?.fixture !== true || !principal.scopes.includes("execution_fixture")) throw error("execution_disabled", 403);
  };
  const kind = "execution";
  const get = (principal, id) => {
    const record = store.get(principal, kind, id);
    if (!record) throw error("not_found", 404);
    return record;
  };
  const put = (principal, record, patch) => {
    const next = { ...record, ...patch, version: record.version + 1, updated: now() };
    if (!store.update(principal, kind, next, record.version)) throw error("version_conflict", 409);
    return next;
  };
  const recheck = async (principal, proposalId, proposalVersion, quoteId) => {
    const selected = await selectedProposal(principal, proposalId);
    if (selected?.version !== proposalVersion || selected.executionEligible !== true) throw error("proposal_changed", 409);
    const quote = await adapter.recheck(quoteId);
    const current = await selectedProposal(principal, proposalId);
    if (current?.version !== proposalVersion || current.executionEligible !== true) throw error("proposal_changed", 409);
    const terms = quoteTerms(quote, current, now());
    if (terms.quoteId !== quoteId) throw error("quote_changed", 409);
    return terms;
  };
  const outcome = (principal, record, providerResult) => {
    const status = providerResult?.idempotencyKey === record.id && kinds.includes(providerResult.status) ? providerResult.status : "unknown";
    const purchase = status === "succeeded" && providerResult.fixture === true && present(providerResult.purchaseRef)
      ? { status: "simulated", reference: providerResult.purchaseRef } : null;
    const next = { status: status === "succeeded" && !purchase ? "unknown" : status, purchase };
    try { return put(principal, record, next); }
    catch (failure) {
      if (failure.decisionCode !== "version_conflict") throw failure;
      const current = get(principal, record.id);
      // An in-flight lookup may return unknown before submit returns its
      // definitive result. An uncertain response cannot erase that result.
      if (["processing", "unknown"].includes(current.status) && !["processing", "unknown"].includes(next.status)) {
        try { return put(principal, current, next); }
        catch (retry) {
          if (retry.decisionCode !== "version_conflict") throw retry;
        }
      }
      return get(principal, record.id);
    }
  };
  return {
    async prepare(principal, { proposalId, proposalVersion, quoteId }) {
      enabled(principal);
      const terms = await recheck(principal, proposalId, proposalVersion, quoteId);
      // A newly reviewed proposal or quote cannot bypass a processing or
      // uncertain attempt to buy the same physical copy from the same seller.
      const id = digest([principal.tenant, principal.owner, terms.sellerId, terms.copyId]);
      const record = { id, fixture: true, version: 1, updated: now(), proposalId, proposalVersion,
        terms, reviewDigest: digest(terms), status: "pending_confirmation", purchase: null,
        authentication: null, shipment: null };
      if (store.create(principal, kind, record)) return record;
      const existing = get(principal, id);
      if (existing.reviewDigest === record.reviewDigest && existing.proposalId === proposalId &&
          existing.proposalVersion === proposalVersion) return existing;
      if (!["pending_confirmation", "confirmed"].includes(existing.status))
        throw error("execution_already_recorded", 409);
      return put(principal, existing, {
        proposalId, proposalVersion, terms, reviewDigest: record.reviewDigest, status: "pending_confirmation",
      });
    },
    async confirm(shopperContext, id, reviewDigest) {
      // This callback must resolve a trusted first-party shopper session. The
      // agent cannot supply a Boolean or convert its bearer into this session.
      const shopper = await verifyShopper(shopperContext);
      if (!shopper) throw error("shopper_confirmation_required", 403);
      enabled(shopper);
      const record = get(shopper, id);
      if (record.status !== "pending_confirmation" || record.reviewDigest !== reviewDigest ||
          epoch(record.terms.expiresAt) <= now()) throw error("confirmation_unavailable", 409);
      const terms = await recheck(shopper, record.proposalId, record.proposalVersion, record.terms.quoteId);
      if (digest(terms) !== record.reviewDigest) throw error("quote_changed", 409);
      return put(shopper, record, { status: "confirmed" });
    },
    status(principal, id) {
      enabled(principal);
      return get(principal, id);
    },
    cancel(principal, id) {
      enabled(principal);
      const record = get(principal, id);
      if (record.status === "cancelled") return record;
      if (!["pending_confirmation", "confirmed"].includes(record.status)) throw error("cancel_unavailable", 409);
      return put(principal, record, { status: "cancelled" });
    },
    async submit(principal, id) {
      enabled(principal);
      const record = get(principal, id);
      if (kinds.includes(record.status)) return record;
      if (record.status !== "confirmed") throw error("shopper_confirmation_required", 403);
      const terms = await recheck(principal, record.proposalId, record.proposalVersion, record.terms.quoteId);
      if (digest(terms) !== record.reviewDigest || epoch(terms.expiresAt) <= now()) throw error("quote_changed", 409);
      let processing;
      try { processing = put(principal, record, { status: "processing" }); }
      catch (failure) {
        if (failure.decisionCode !== "version_conflict") throw failure;
        return get(principal, id);
      }
      let result;
      try { result = await adapter.submit({ idempotencyKey: id, terms }); }
      catch { result = null; }
      return outcome(principal, processing, result);
    },
    async reconcile(principal, id) {
      enabled(principal);
      const record = get(principal, id);
      if (!["processing", "unknown"].includes(record.status)) return record;
      let result;
      try { result = await adapter.lookup({ idempotencyKey: id }); }
      catch { result = null; }
      return outcome(principal, record, result);
    },
  };
}

module.exports = { createExecutionScaffold };
