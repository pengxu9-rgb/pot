"use strict";
// The exact-price step for one hub offer, read from the commerce flow's state.
// Handoffs are the shared labeled synthetic samples; refusals carry the status,
// retryable flag and message the backend's bns_errors.py gives each code.
const test = require("node:test"), assert = require("node:assert/strict");
const {quoteState, countdown} = require("../src/lib/pokemon/quoteState.cjs");
const {MESSAGES} = require("../src/lib/pokemon/bnsPreview.cjs");
const sample = require("./commerceSamples.cjs");

const REFUSED = new Set(["invalid_request", "not_found", "currency_unsupported", "destination_unsupported", "variant_unavailable",
  "product_not_eligible", "quote_limit_exceeded", "product_not_quotable", "product_mismatch", "invalid_destination"]);
const RETRYABLE = new Set(["server_error", "merchant_unreachable", "provider_busy", "provider_timeout", "provider_unavailable",
  "bns_unavailable", "bns_rate_limited", "bns_request_deadline", "bns_relay_identity_unavailable", "bns_relay_unavailable"]);
function refused(code) {
  const h = sample.handoff();
  h.status = "manual_handoff_required";
  h.provider_result = {schema: "pokemon.bns-refusal.v1", status: REFUSED.has(code) ? "refused" : "unavailable", code, reason_codes: [],
    retryable: RETRYABLE.has(code), message: MESSAGES[code], details: {}};
  return h;
}
const quotedAt = Date.parse("2026-10-22T01:00:01Z");
const base = {offerId: "offer-1", chosenId: "offer-1", productUrl: sample.productUrl, selectionExpiresAt: "2026-10-22T01:30:00Z"};

test("another offer's quote never shows on this one, and nothing started reads as the estimate", () => {
  assert.equal(quoteState({...base, chosenId: "offer-2", receipt: sample.preview(), clock: quotedAt}).step, "estimate");
  assert.equal(quoteState({...base, receipt: null, clock: quotedAt}).step, "estimate");
  assert.equal(quoteState({...base, receipt: sample.preview(), productUrl: "https://jp.mercari.com/item/m999", clock: quotedAt}).step, "estimate",
    "a receipt for another listing URL is not this offer's price");
});

test("while Buy&Ship is asked the step says so, and a ready quote counts down to whichever ends first", () => {
  assert.equal(quoteState({...base, pending: "select", clock: quotedAt}).step, "getting");
  assert.match(quoteState({...base, pending: "handoff", clock: quotedAt}).note, /20 to 45 seconds/);
  const ready = quoteState({...base, receipt: sample.preview(), clock: quotedAt + 60000});
  assert.equal(ready.step, "ready");
  assert.equal(ready.endsAt, Date.parse("2026-10-22T01:15:01Z"), "the quote ends before the selection");
  assert.equal(countdown(ready.secondsLeft), "14:00");
  const shortSelection = quoteState({...base, selectionExpiresAt: "2026-10-22T01:05:01Z", receipt: sample.preview(), clock: quotedAt});
  assert.equal(countdown(shortSelection.secondsLeft), "05:00", "a selection ending sooner shortens the hold");
});

test("expired, sold, rate-limited, refused and temporary failures each read as their own step", () => {
  assert.equal(quoteState({...base, receipt: sample.preview(), clock: Date.parse("2026-10-22T01:16:00Z")}).step, "expired");
  const gone = quoteState({...base, receipt: refused("not_found"), clock: quotedAt});
  assert.deepEqual([gone.step, gone.watch, gone.retry], ["gone", true, false]);
  assert.match(gone.note, /Nothing was charged/);
  for (const code of ["bns_rate_limited", "provider_busy"]) assert.equal(quoteState({...base, receipt: refused(code), clock: quotedAt}).step, "limited", code);
  const no = quoteState({...base, receipt: refused("product_not_eligible"), clock: quotedAt});
  assert.equal(no.step, "refused");
  assert.equal(no.note, MESSAGES.product_not_eligible, "Buy&Ship's own reason is shown as given");
  const flaky = quoteState({...base, receipt: refused("merchant_unreachable"), clock: quotedAt});
  assert.deepEqual([flaky.step, flaky.retry], ["failed", true]);
  assert.equal(quoteState({...base, receipt: sample.handoff(), clock: quotedAt}).step, "variant");
});

test("a failed request with no answer shows the flow's error and offers to try again", () => {
  const r = quoteState({...base, error: "The listing evidence changed. Research it again.", clock: quotedAt});
  assert.deepEqual([r.step, r.retry], ["failed", true]);
  assert.equal(r.note, "The listing evidence changed. Research it again.");
  assert.equal(quoteState({...base, receipt: {...sample.preview(), schema: "tampered"}, clock: quotedAt}).step, "failed", "an answer that fails validation is never shown as a price");
});
