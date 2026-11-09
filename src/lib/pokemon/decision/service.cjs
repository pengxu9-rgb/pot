"use strict";

const { DEFAULTS, proposalView, selectionKey } = require("./proposal.cjs");
const { tools, valid, error } = require("./contract.cjs");

const projectView = ({ id, version, name, proposalIds }) => ({ id, version, name, proposalIds });

function cleanGoal(value) {
  const result = value.normalize("NFKC").trim();
  if (!result || result.length > 160) throw error("invalid_arguments");
  return result;
}

function updateConstraints(before, patch) {
  const result = { ...before, ...patch };
  if (result.condition === "raw" && result.grade) throw error("raw_grade_conflict");
  return result;
}

function canOperate(tenant, principal, scope) {
  return Boolean(tenant && ["discover", scope].every(required =>
    tenant.capabilities.includes(required) && principal.scopes.includes(required)));
}

function createDecisionService({ store, tenants, now = Date.now }) {
  return (principal, surface, operation, input) => {
    const tenant = Object.hasOwn(tenants, principal.tenant) && tenants[principal.tenant];
    const spec = Object.hasOwn(tools, operation) && tools[operation];
    if (!spec) throw error("unknown_operation", 404);
    if (!canOperate(tenant, principal, spec[0]))
      throw error("capability_denied", 403);
    if (!valid(spec[2], input)) throw error("invalid_arguments");
    const clock = now();
    const effectiveTenant = { ...tenant, capabilities: tenant.capabilities.filter(cap => principal.scopes.includes(cap)) };
    const view = record => proposalView(record, effectiveTenant, surface, clock);
    const kind = operation.startsWith("project_") ? "project" : "proposal";
    const get = (id, type = kind) => {
      const record = store.get(principal, type, id);
      if (!record) throw error("not_found", 404);
      return record;
    };
    if (operation === "list") return {
      proposals: store.list(principal, "proposal").map(({ id, goal, version, targetId, saved }) => ({ id, goal, version, targetId, wasSaved: saved })),
      projects: store.list(principal, "project").map(projectView),
    };
    if (operation === "resolve" || operation === "project_create") {
      const value = operation === "resolve" ? {
        goal: cleanGoal(input.goal), constraints: updateConstraints(DEFAULTS, input.constraints),
        targetId: null, selectedId: null, selectionKey: null, saved: false, observed: clock,
      } : { name: cleanGoal(input.name), proposalIds: [] };
      const initial = { ...value };
      delete initial.observed;
      const startKey = JSON.stringify(initial);
      const record = { ...value, id: input.id, version: 1, updated: clock, startKey };
      if (!store.create(principal, kind, record)) {
        const existing = get(input.id);
        // A repeated start can safely resume the original decision after later edits.
        if (existing.startKey !== startKey) {
          throw error("id_conflict", 409);
        }
        return kind === "project" ? projectView(existing) : view(existing);
      }
      return kind === "project" ? projectView(record) : view(record);
    }

    const record = get(input.id);
    if (operation === "get") return view(record);
    if (record.version !== input.version) throw error("version_conflict", 409);
    const next = { ...record, version: record.version + 1, updated: clock };

    if (operation === "project_add") {
      input.proposalIds.forEach(id => get(id, "proposal"));
      next.proposalIds = [...new Set([...record.proposalIds, ...input.proposalIds])];
      if (next.proposalIds.length > 8) throw error("project_limit", 409);
      if (next.proposalIds.length === record.proposalIds.length) return projectView(record);
    } else {
      const current = view(record);
      if (!current.allowedNextActions.includes(operation)) throw error("action_unavailable", 409);
      if (["refine", "refresh", "choose_printing", "clear_printing"].includes(operation)) {
        Object.assign(next, { selectedId: null, selectionKey: null, saved: false, observed: clock });
      }
      if (operation === "refine") {
        if (input.goal !== undefined) {
          next.goal = cleanGoal(input.goal);
          if (next.goal !== record.goal) next.targetId = null;
        }
        next.constraints = updateConstraints(record.constraints, input.constraints);
        if (!view(next).catalog.target) next.targetId = null;
      }
      if (operation === "clear_printing") next.targetId = null;
      if (operation === "choose_printing") {
        if (!current.catalog.candidates.some(card => card.id === input.printingId)) throw error("printing_unavailable", 409);
        next.targetId = input.printingId;
      }
      if (operation === "select") {
        const offer = current.comparison.exact.find(row => row.id === input.offerId && row.selectable);
        if (!offer) throw error("offer_unavailable", 409);
        if (current.selection?.offerId === input.offerId) return current;
        Object.assign(next, { selectedId: input.offerId, saved: false,
          selectionKey: selectionKey(offer, current.constraints, current.shipping, current.authentication) });
      }
      if (operation === "save") {
        if (current.saved) return current;
        next.saved = true;
      }
    }
    if (!store.update(principal, kind, next, input.version)) throw error("version_conflict", 409);
    return kind === "project" ? projectView(next) : view(next);
  };
}

module.exports = { createDecisionService, canOperate };
