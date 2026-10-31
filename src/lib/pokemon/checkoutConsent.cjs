"use strict";
// Internal normalized-quote guards only. This does not call a provider, create
// an order, authorize payment, or establish that a partner contract is ready.
const { createHash } = require("node:crypto");
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const canonical = (v) =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
const {
  connectorRegistry,
  normalizePlatformOffers,
} = require("./platformOffers.cjs");
function quoteDigest(quote, context, now = Date.now()) {
  if (
    !quote ||
    quote.schema !== "pokemon.checkout-quote.v1" ||
    Object.keys(quote).sort().join() !==
      ["schema", "owner", "provider_quote"].sort().join() ||
    typeof quote.owner !== "string" ||
    !quote.owner ||
    !context?.listing ||
    !Array.isArray(context.units)
  )
    fail("checkout_quote_invalid");
  try {
    const registry = connectorRegistry(context.connectors),
      p = quote.provider_quote,
      c = registry.get(p?.connector_id),
      listing = context.listing;
    if (
      !c?.enabled ||
      !c.capabilities.checkout ||
      !c.capabilities.orders ||
      !c.permissions.quote_store ||
      !c.permissions.order_write
    )
      fail("checkout_quote_invalid");
    const coverage = [...registry.values()].map((d) => ({
      connector_id: d.id,
      state: !d.enabled
        ? "not_connected"
        : [listing.connector_id, p.connector_id].includes(d.id)
          ? "available"
          : "not_requested",
      checked_at: new Date(now).toISOString(),
      error_code: null,
    }));
    const body = {
      schema: "pokemon.platform-offers.v1",
      card_id: listing.card_id,
      destination: p.destination,
      connectors: [...registry.values()],
      coverage,
      offers: [{ ...listing, quotes: [p] }],
    };
    normalizePlatformOffers(
      listing.card_id,
      p.destination,
      context.units,
      body,
      now,
    );
  } catch {
    fail("checkout_quote_invalid");
  }
  return createHash("sha256")
    .update(JSON.stringify(canonical(quote)))
    .digest("hex");
}
function assertCheckoutConsent({
  quote,
  context,
  consent,
  owner,
  now = Date.now(),
}) {
  const digest = quoteDigest(quote, context, now),
    q = quote.provider_quote;
  if (
    !consent ||
    consent.accepted !== true ||
    consent.owner !== owner ||
    quote.owner !== owner ||
    typeof owner !== "string" ||
    !owner ||
    consent.connector_id !== q.connector_id ||
    consent.quote_id !== q.quote_id ||
    consent.quote_digest !== digest ||
    !Number.isFinite(consent.consented_at) ||
    consent.consented_at < Date.parse(q.quoted_at) ||
    consent.consented_at > now
  )
    fail("checkout_reconfirmation_required");
  return {
    connector_id: q.connector_id,
    quote_id: q.quote_id,
    quote_digest: digest,
    merchant_of_record: q.merchant_of_record,
  };
}
function prepareCheckoutIntent({
  quote,
  context,
  consent,
  owner,
  attempt_id,
  now = Date.now(),
}) {
  if (
    typeof attempt_id !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      attempt_id,
    )
  )
    fail("checkout_attempt_invalid");
  const binding = assertCheckoutConsent({
    quote,
    context,
    consent,
    owner,
    now,
  });
  return {
    schema: "pokemon.checkout-intent.v1",
    attempt_id,
    owner,
    ...binding,
    platform_id: quote.provider_quote.platform_id,
    native_id: quote.provider_quote.native_id,
    unit_id: quote.provider_quote.unit_id,
    idempotency_key: createHash("sha256")
      .update(
        JSON.stringify([
          owner,
          attempt_id,
          binding.connector_id,
          binding.quote_digest,
        ]),
      )
      .digest("hex"),
    requires_durable_attempt_before_send: true,
    order_write_enabled: false,
  };
}
function writeDisposition(result, attempt) {
  if (
    !attempt ||
    result?.schema !== "pokemon.order-outcome.v1" ||
    ["confirmed", "definitely_rejected"].some(
      (k) => Object.hasOwn(result, k) && typeof result[k] !== "boolean",
    ) ||
    (Object.hasOwn(result, "order_id") &&
      result.order_id !== null &&
      (typeof result.order_id !== "string" ||
        !result.order_id.trim() ||
        result.order_id.length > 200 ||
        result.order_id !== result.order_id.trim())) ||
    ["owner", "attempt_id", "connector_id", "quote_digest"].some(
      (k) => !attempt[k] || result[k] !== attempt[k],
    )
  )
    return "reconcile_provider_state_before_continuing";
  if (
    result?.confirmed === true &&
    result.definitely_rejected !== true &&
    typeof result.order_id === "string" &&
    result.order_id
  )
    return "read_confirmed_order";
  if (
    result?.definitely_rejected === true &&
    result.confirmed !== true &&
    !result.order_id
  )
    return "request_new_confirmation";
  return "reconcile_provider_state_before_continuing";
}
module.exports = {
  quoteDigest,
  assertCheckoutConsent,
  prepareCheckoutIntent,
  writeDisposition,
};
