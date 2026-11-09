"use strict";

const object = (properties, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false });
const enumeration = (...values) => ({ enum: values });
const string = (maxLength, pattern) => ({ type: "string", minLength: 1, maxLength, ...(pattern ? { pattern } : {}) });
const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const nullable = schema => ({ anyOf: [schema, { type: "null" }] });
const uuid = string(36, "^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$");
const goal = string(160, "^[^\\x00-\\x1f\\x7f]+$");
const constraints = object({
  language: enumeration(null, "ja", "en"),
  condition: enumeration(null, "raw", "graded"),
  grade: nullable(string(3, "^(?:10|[1-9](?:\\.5)?)$")),
  budgetMinor: nullable(integer(1, 100_000_000)),
  currency: enumeration("JPY", "USD", "HKD"),
  budgetBasis: enumeration("item", "delivered"),
  destination: nullable(string(2, "^[A-Z]{2}$")),
}, []);
const reference = { id: uuid, version: integer(1, Number.MAX_SAFE_INTEGER) };
const tools = {
  resolve: ["discover", "Start a fixture decision from a collecting goal or an exact card request.", object({ id: uuid, goal, constraints }, ["id", "goal"])],
  get: ["discover", "Get one owned proposal with its current freshness and allowed actions.", object({ id: uuid })],
  list: ["discover", "List recent owned proposals and wantlists.", object({})],
  refine: ["discover", "Change the goal or merge changes to constraints. Review the resulting decision again.", object({ ...reference, goal, constraints }, ["id", "version"])],
  choose_printing: ["discover", "Confirm an exact printing from this proposal's candidates and compare fixture offers.", object({ ...reference, printingId: string(100) })],
  clear_printing: ["discover", "Return to the available printing choices without changing the collecting brief.", object(reference)],
  refresh: ["discover", "Re-run fixture observations. Review and choose again.", object(reference)],
  select: ["select", "Record an explicit informational offer selection. It does not reserve or purchase inventory.", object({ ...reference, offerId: string(40, "^[a-z0-9-]+$") })],
  save: ["save", "Save this current, explicitly selected decision.", object(reference)],
  project_create: ["save", "Create an owned collecting project.", object({ id: uuid, name: goal })],
  project_add: ["save", "Add up to eight owned decisions to a wantlist without changing printing choices.", object({
    ...reference, proposalIds: { type: "array", items: uuid, minItems: 1, maxItems: 8 },
  })],
};

function valid(schema, value) {
  if (Object.hasOwn(schema, "const")) return schema.const === value;
  if (schema.anyOf) return schema.anyOf.some(candidate => valid(candidate, value));
  if (schema.enum) return schema.enum.includes(value);
  switch (schema.type) {
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value) &&
        (schema.required || []).every(key => Object.hasOwn(value, key)) &&
        Object.keys(value).every(key => Object.hasOwn(schema.properties || {}, key)
          ? valid(schema.properties[key], value[key]) : schema.additionalProperties !== false);
    case "string":
      return typeof value === "string" && value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity) &&
        (!schema.pattern || new RegExp(schema.pattern, "u").test(value)) &&
        (schema.format !== "date-time" || Number.isFinite(Date.parse(value)));
    case "integer":
      return Number.isSafeInteger(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
    case "array":
      return Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.length <= (schema.maxItems ?? Infinity) &&
        (!schema.items || value.every(item => valid(schema.items, item)));
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

const array = items => ({ type: "array", items });
const boolean = { type: "boolean" };
const text = { type: "string" };
const timestamp = { type: "string", format: "date-time" };
const count = integer(0, Number.MAX_SAFE_INTEGER);
const nil = { type: "null" };
const printing = object({ id: text, concept: text, name: text, set: text, number: text, language: text, finish: text, edition: text });
const cost = object({ status: { const: "unknown" }, minor: nil, currency: nil, evidence: nil });
const offer = object({
  id: text, source: { const: "pot_fixture" }, sourceId: text, listingUrl: string(128, "^https://seller[.]example[.]invalid/listing/[a-z0-9-]+$"),
  title: text, printingId: nullable(text), copy: object({ id: nullable(text), physicalPossession: { const: "unknown" } }),
  seller: nullable(object({ id: text, name: text, evidence: { const: "fixture_seller_claim" } })),
  grade: object({ kind: enumeration("slab", "raw", "unknown"), company: nullable(text), value: nullable(text),
    label: text, condition: nullable(text), evidence: enumeration("seller_claim", "unknown") }),
  certificate: object({ provider: { const: "PSA" }, evidence: enumeration("fixture_record_conflict", "unknown"),
    label: text, physicalAuthenticity: { const: "unknown" } }),
  media: object({ actualItemPhoto: nil, representativeImage: nil }),
  matching: object({ basis: text, fields: array(text), status: text }),
  price: object({ status: enumeration("seller_claim", "unknown"), minor: nullable(count), currency: nullable(text) }),
  budget: enumeration("unspecified", "within_budget", "over_budget", "unknown"), observedAt: timestamp, freshUntil: timestamp,
  freshness: enumeration("current", "expired", "unreported"), availability: text, section: enumeration("available", "review", "excluded", "sold"),
  reasons: array(text), notes: array(text), group: nullable(text), selectable: boolean,
});
const project = object({ id: uuid, version: reference.version, name: goal, proposalIds: { ...array(uuid), maxItems: 8 } });
const resultSchemas = {
  proposal: object({
    schema: { const: "pot.decision-proposal.v1" }, fixture: { const: true }, id: uuid, version: reference.version,
    goal, constraints: object(constraints.properties), updatedAt: timestamp,
    state: enumeration("choose_printing", "clarification_needed", "partial", "no_supply", "compare", "review_required"),
    catalog: object({ candidates: array(printing), target: nullable(printing), provenance: { const: "pot_fixture_catalog" } }),
    comparison: object({ exact: array(offer), unresolved: array(offer), alternatives: array(offer), excluded: array(offer),
      duplicateObservations: count, conflictingListings: count, partial: boolean }),
    recommendations: array(object({ offerId: text, reason: text, tradeOff: text })),
    shipping: object({ provider: { const: "Buy&Ship" }, destination: nullable(text), status: { const: "unavailable" }, reason: text,
      quoteId: nil, quoteExpiresAt: nil, observedAt: nil, exchangeRateAt: nil, included: array(text), unconfirmed: array(text),
      components: object({ domesticShipping: cost, internationalShipping: cost, tax: cost, duty: cost, serviceFee: cost, insurance: cost, total: cost }) }),
    authentication: object({ provider: nil, forwarder: { const: "Buy&Ship" }, status: { const: "unavailable" },
      fee: cost, warehouseInspection: { const: "unknown" }, physicalAuthentication: { const: "unknown" }, grading: { const: "unknown" } }),
    selection: nullable(object({ offerId: text, copyId: nullable(text), reserved: { const: false }, purchaseApproved: { const: false } })),
    selectionNeedsReview: boolean, saved: boolean,
    execution: object({ status: { const: "disabled" }, purchase: nil, authentication: nil, shipment: nil }),
    allowedNextActions: array(enumeration("get", "refine", "choose_printing", "clear_printing", "refresh", "select", "save")),
  }),
  list: object({ proposals: array(object({ id: uuid, goal, version: reference.version, targetId: nullable(text), wasSaved: boolean })), projects: array(project) }),
  project,
};

function error(code, status = 400) {
  return Object.assign(new Error(code), { decisionCode: code, status });
}

module.exports = { tools, valid, error, uuid, resultSchemas };
