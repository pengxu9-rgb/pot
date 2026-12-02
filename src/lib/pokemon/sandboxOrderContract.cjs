"use strict";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const orderOperation = operation => operation === "sandbox-order" || operation === "sandbox-order-status";
const reviewToken = value => typeof value === "string" && value.length <= 16384 &&
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value);
const receiptProof = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const uuid = value => typeof value === "string" && value.length === 36 && UUID.test(value);
const orderId = value => uuid(value) || typeof value === "string" && /^[A-Z0-9]{7}$/.test(value);
const keys = (value, allowed) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === allowed.length && allowed.every(key => Object.hasOwn(value, key));

function validOrderRequest(operation, payload) {
  if (!orderOperation(operation) || !reviewToken(payload?.review)) return false;
  if (operation === "sandbox-order-status") return keys(payload, ["review", "order_id", "receipt_proof"]) && orderId(payload.order_id) && receiptProof(payload.receipt_proof);
  if (payload.confirmed !== true) return false;
  return keys(payload, ["review","confirmed","order_id","payment_retry_proof"]) && orderId(payload.order_id) && receiptProof(payload.payment_retry_proof) ||
    keys(payload, ["review", "confirmed"]) ||
    (keys(payload, ["review", "confirmed", "retry"]) && payload.retry === true);
}

function validOrderBasis(quoteId, money) {
  return uuid(quoteId) && keys(money, ["currency", "subunit_amount"]) && typeof money.currency === "string" &&
    /^[A-Z]{3}$/.test(money.currency) && Number.isSafeInteger(money.subunit_amount) && money.subunit_amount >= 0;
}
function validRecipient(address, dest) {
  if (!dest || !address || address.country !== dest.country || address.state !== dest.state) return false;
  const fields = ["recipient_name","address_line1","city","postal_code","country","phone_number","email"];
  if (dest.country === "US") fields.push("state");
  return ["US","HK"].includes(dest.country) && keys(address, fields) &&
    fields.every(k => typeof address[k] === "string" && address[k].trim() && address[k].length <= 254) &&
    /^\+[1-9]\d{6,14}$/.test(address.phone_number) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.email);
}

function validPaymentAction(action) {
  return keys(action, ["type","url","expires_at"]) && action.type === "redirect_to_url" &&
    typeof action.url === "string" && action.url.length <= 2048 &&
    /^https:\/\/test\.adyen\.link\/[^\s\\#?]+(?:\?[^\s\\#]*)?$/.test(action.url) &&
    /^[!-~]+$/.test(action.url) && typeof action.expires_at === "string" &&
    /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(action.expires_at) && Number.isFinite(Date.parse(action.expires_at));
}

function validOrderResult(order) {
  if (!orderId(order?.order_id) || !uuid(order.quote_id) || !receiptProof(order.receipt_proof)) return false;
  const fields = ["order_id","quote_id","receipt_proof"];
  if (order.payment_issue !== undefined) {
    if (!["payment_refused","payment_unavailable","order_lookup_pending"].includes(order.payment_issue)) return false;
    fields.push("payment_issue");
    if (order.payment_issue === "payment_unavailable") {
      if (!receiptProof(order.payment_retry_proof)) return false;
      fields.push("payment_retry_proof");
    }
  }
  if (order.status === undefined) return !!order.payment_issue && keys(order, fields);
  if (!["CREATED","IN_PROGRESS","COMPLETED","CLOSED"].includes(order.status) || !validOrderBasis(order.quote_id,order.grand_total)) return false;
  if (order.payment_issue === "order_lookup_pending" || order.payment_issue && order.status !== "CREATED") return false;
  fields.push("status","grand_total");
  if (order.payment !== undefined) {
    if (order.status !== "CREATED" || order.payment_issue || !keys(order.payment,["next_action"]) || !validPaymentAction(order.payment.next_action)) return false;
    fields.push("payment");
  }
  return keys(order, fields);
}

module.exports = { orderOperation, reviewToken, validOrderId:orderId, validOrderRequest, validOrderResult, validOrderBasis, validRecipient, validPaymentAction };
