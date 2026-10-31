"use strict";
// Server-only integration seam. No environment default, sample adapter, secret,
// automatic alternate provider or order write is installed by this module.
const {
  connectorRegistry,
  normalizePlatformOffers,
  validateUnits,
  validateQuote,
} = require("./platformOffers.cjs");
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
function createPlatformGateway({
  connectors,
  adapters,
  resolveListing,
  now = Date.now,
  timeoutMs = 20000,
}) {
  const registry = connectorRegistry(connectors);
  if (
    !adapters ||
    typeof adapters !== "object" ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 20000 ||
    Object.keys(adapters).some((id) => !registry.has(id))
  )
    fail("platform_configuration_invalid");
  for (const c of registry.values())
    if (
      c.enabled &&
      c.capabilities.listings &&
      typeof adapters[c.id]?.readListings !== "function"
    )
      fail("platform_configuration_invalid");
  async function bounded(options, work) {
    if (options?.signal?.aborted) fail("platform_cancelled");
    if (
      options?.deadline !== undefined &&
      (!Number.isFinite(options.deadline) || options.deadline <= now())
    )
      fail("platform_timeout");
    const c = new AbortController(),
      deadline = Math.min(now() + timeoutMs, options?.deadline ?? Infinity);
    const abort = () => c.abort(options.signal.reason);
    options?.signal?.addEventListener("abort", abort, { once: true });
    if (options?.signal?.aborted) abort();
    let timer, listener;
    const stopped = new Promise((_, reject) => {
      listener = () =>
        reject(
          Object.assign(
            new Error(
              c.signal.reason?.code === "platform_timeout"
                ? "platform_timeout"
                : "platform_cancelled",
            ),
            {
              code:
                c.signal.reason?.code === "platform_timeout"
                  ? "platform_timeout"
                  : "platform_cancelled",
            },
          ),
        );
      c.signal.addEventListener("abort", listener, { once: true });
      if (c.signal.aborted) listener();
      timer = setTimeout(
        () => c.abort({ code: "platform_timeout" }),
        Math.max(0, deadline - now()),
      );
    });
    try {
      return await Promise.race([
        Promise.resolve().then(() => {
          c.signal.throwIfAborted();
          return work(c.signal);
        }),
        stopped,
      ]);
    } finally {
      clearTimeout(timer);
      c.signal.removeEventListener("abort", listener);
      options?.signal?.removeEventListener("abort", abort);
      c.abort();
    }
  }
  return {
    async readMarket({ card_id, destination, units }, options = {}) {
      validateUnits(card_id, units);
      if (!(
        destination === null ||
        (typeof destination === "string" && /^[A-Z]{2}$/.test(destination))
      ))
        fail("platform_request_invalid");
      const sources = [...registry.values()].filter(
        (c) =>
          c.enabled && c.capabilities.listings && c.permissions.listing_display,
      );
      if (
        sources.length > 1 &&
        sources.some((c) => !c.permissions.cross_source_comparison)
      )
        fail("platform_operation_not_enabled");
      return bounded(options, async (signal) => {
        const offers = [],
          coverage = [];
        // Every configured source is read independently. A failed source is
        // reported; another source is never called as its replacement.
        for (const c of registry.values()) {
          signal.throwIfAborted();
          let state = c.enabled ? "not_requested" : "not_connected",
            error_code = null;
          if (c.enabled && c.capabilities.listings) {
            if (!c.permissions.listing_display) {
              coverage.push({
                connector_id: c.id,
                state: "unavailable",
                error_code: "access_denied",
                checked_at: new Date(now()).toISOString(),
              });
              continue;
            }
            let result;
            try {
              result = await adapters[c.id].readListings({
                card_id,
                destination,
                signal,
              });
            } catch (e) {
              signal.throwIfAborted();
              state = "unavailable";
              error_code = [
                "access_denied",
                "timeout",
                "rate_limited",
              ].includes(e.code)
                ? e.code
                : "source_unavailable";
            }
            if (result !== undefined) {
              if (
                !result ||
                Object.keys(result).join() !== "offers" ||
                !Array.isArray(result.offers) ||
                result.offers.some(
                  (o) =>
                    o.connector_id !== c.id ||
                    o.quotes?.some((q) => q.connector_id !== c.id),
                )
              )
                fail("invalid_live_catalog_response");
              offers.push(...result.offers);
              state = result.offers.length ? "available" : "empty";
            } else if (state !== "unavailable")
              fail("invalid_live_catalog_response");
          }
          coverage.push({
            connector_id: c.id,
            state,
            error_code,
            checked_at: new Date(now()).toISOString(),
          });
        }
        const body = {
          schema: "pokemon.platform-offers.v1",
          card_id,
          destination,
          connectors: [...registry.values()],
          coverage,
          offers,
        };
        normalizePlatformOffers(card_id, destination, units, body, now());
        return structuredClone(body);
      });
    },
    async readQuote(request, options = {}) {
      const c = registry.get(request.connector_id);
      if (
        !c?.enabled ||
        !c.capabilities.locked_quotes ||
        typeof adapters[c.id]?.readQuote !== "function" ||
        typeof resolveListing !== "function"
      )
        fail("platform_operation_not_enabled");
      if (!c.destinations.includes(request.destination))
        fail("platform_destination_unsupported");
      if (!c.permissions.quote_display) fail("platform_operation_not_enabled");
      if (
        !c.platforms.some((p) => p.id === request.platform_id) ||
        !Number.isSafeInteger(request.purchase_quantity) ||
        request.purchase_quantity < 1 ||
        request.purchase_quantity > 999
      )
        fail("platform_request_invalid");
      return bounded(options, async (signal) => {
        // Resolve the listing again on the server; callers provide identity,
        // never their own source price, seller, merchant or quote body.
        const resolved = await resolveListing(
          {
            card_id: request.card_id,
            unit_id: request.unit_id,
            platform_id: request.platform_id,
            native_id: request.native_id,
            seller_id: request.seller_id,
          },
          signal,
        );
        const current = resolved && structuredClone(resolved);
        if (
          !current ||
          current.card_id !== request.card_id ||
          current.unit_id !== request.unit_id ||
          current.platform_id !== request.platform_id ||
          current.native_id !== request.native_id ||
          (current.seller?.id ?? null) !== request.seller_id
        )
          fail("platform_listing_changed");
        const coverage = [...registry.values()].map((d) => ({
          connector_id: d.id,
          state: !d.enabled
            ? "not_connected"
            : d.id === current.connector_id
              ? "available"
              : "not_requested",
          checked_at: new Date(now()).toISOString(),
          error_code: null,
        }));
        normalizePlatformOffers(
          request.card_id,
          request.destination,
          request.units,
          {
            schema: "pokemon.platform-offers.v1",
            card_id: request.card_id,
            destination: request.destination,
            connectors: [...registry.values()],
            coverage,
            offers: [{ ...current, quotes: [] }],
          },
          now(),
        );
        if (
          current.availability !== "available" ||
          (current.stock_quantity !== null &&
            current.stock_quantity < request.purchase_quantity) ||
          (current.valid_until !== null &&
            Date.parse(current.valid_until) <= now())
        )
          fail("platform_listing_changed");
        if (
          current.connector_id !== c.id &&
          (!c.permissions.cross_source_comparison ||
            !registry.get(current.connector_id).permissions
              .cross_source_comparison)
        )
          fail("platform_operation_not_enabled");
        const q = await adapters[c.id].readQuote({
          listing: structuredClone(current),
          destination: request.destination,
          purchase_quantity: request.purchase_quantity,
          signal,
        });
        if (
          q?.connector_id !== c.id ||
          q.purchase_quantity !== request.purchase_quantity
        )
          fail("platform_quote_changed");
        signal.throwIfAborted();
        const validated = validateQuote(
          q,
          current,
          registry,
          request.destination,
          now(),
        );
        const { provider_name, checkout_enabled, ...wire } = validated;
        return wire;
      });
    },
  };
}
module.exports = { createPlatformGateway };
