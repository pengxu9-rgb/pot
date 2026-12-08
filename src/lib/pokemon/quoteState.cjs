"use strict";
// Where the exact-price step stands for one offer in the card hub. Read-only:
// it describes the commerce flow's own state (pending task, chosen offer,
// Buy&Ship's answer, last error) and never decides that an order may be placed;
// the quote review and order form keep their own checks.
const {handoffView} = require("./bnsChatState.cjs");

const GONE = new Set(["not_found"]);
const LIMITED = new Set(["bns_rate_limited", "provider_busy"]);

function quoteState({offerId, chosenId, pending = "", receipt = null, error = "", clock = Date.now(), selectionExpiresAt, productUrl}) {
  const mine = !!offerId && offerId === chosenId;
  if (!mine) return {step: "estimate"};
  if (pending === "select" || pending === "handoff") return {step: "getting", title: "Getting the exact price", note: "Buy&Ship usually answers in 20 to 45 seconds. You can stay on this page."};
  if (!receipt || (productUrl && receipt.product_url !== productUrl)) {
    if (error) return {step: "failed", title: "No exact price this time", note: error, retry: true};
    return {step: "estimate"};
  }
  let view;
  try { view = handoffView(receipt, clock, selectionExpiresAt); } catch { return {step: "failed", title: "No exact price this time", note: "Buy&Ship’s answer couldn’t be checked. Get a new price.", retry: true}; }
  const code = receipt.provider_result?.code || "";
  if (view.kind === "quote") {
    const quoteEnds = Date.parse(receipt.quote.buyship.expires_at);
    const selectionEnds = selectionExpiresAt ? Date.parse(selectionExpiresAt) : Infinity;
    const endsAt = Math.min(quoteEnds, selectionEnds);
    return {step: "ready", title: "Exact delivered price", note: "Includes every fee you pay Buy&Ship. Check it, then confirm below.", endsAt,
      secondsLeft: Math.max(0, Math.floor((endsAt - clock) / 1000))};
  }
  if (view.kind === "variant") return {step: "variant", title: view.title, note: "Choose the listing option you want, then check its price."};
  if (view.kind === "expired" || code === "quote_expired")
    return {step: "expired", title: "This price expired", note: "Prices hold for a short time and may have changed since. Get a new price to continue.", retry: true};
  if (GONE.has(code)) return {step: "gone", title: "This listing may have sold", note: "Buy&Ship no longer recognizes it. Nothing was charged. Refresh offers or watch the card.", retry: false, watch: true};
  if (LIMITED.has(code)) return {step: "limited", title: "Too many price checks right now", note: "Buy&Ship is limiting requests. Try again in a few minutes, or watch the card.", retry: true, watch: true};
  if (view.kind === "refused") return {step: "refused", title: "Buy&Ship can’t take this order", note: receipt.provider_result.message, retry: false};
  return {step: "failed", title: "No exact price this time", note: receipt.provider_result?.message || "Buy&Ship couldn’t price this listing right now.", retry: view.canRetry !== false};
}

function countdown(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

module.exports = {quoteState, countdown};
