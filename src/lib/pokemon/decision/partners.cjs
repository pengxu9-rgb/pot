"use strict";

const unknown = () => ({ status: "unknown", minor: null, currency: null, evidence: null });

// A provider supplies assessments independently of any transaction adapter.
// This adapter has no client, service credentials or supported-route assertions.
const buyAndShip = {
  shipping({ destination }) {
    return { provider: "Buy&Ship", destination, status: "unavailable", reason: "partner_quote_unavailable",
      quoteId: null, quoteExpiresAt: null, observedAt: null, exchangeRateAt: null,
      included: [], unconfirmed: ["domestic shipping", "international shipping", "tax", "duty", "service fee", "insurance"],
      components: { domesticShipping: unknown(), internationalShipping: unknown(), tax: unknown(), duty: unknown(),
        serviceFee: unknown(), insurance: unknown(), total: unknown() } };
  },
  authentication() {
    return { provider: null, forwarder: "Buy&Ship", status: "unavailable", fee: unknown(),
      warehouseInspection: "unknown", physicalAuthentication: "unknown", grading: "unknown" };
  },
};

module.exports = { buyAndShip };
