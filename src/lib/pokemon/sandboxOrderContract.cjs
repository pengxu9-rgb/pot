"use strict";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const orderOperation = operation => operation === "sandbox-order" || operation === "sandbox-order-status";
const reviewToken = value => typeof value === "string" && value.length <= 16384 &&
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value);
const receiptProof = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const uuid = value => typeof value === "string" && value.length === 36 && UUID.test(value);
const keys = (value, allowed) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === allowed.length && allowed.every(key => Object.hasOwn(value, key));

function validOrderRequest(operation, payload) {
  if (!orderOperation(operation) || !reviewToken(payload?.review)) return false;
  if (operation === "sandbox-order-status") return keys(payload, ["review", "order_id", "receipt_proof"]) && uuid(payload.order_id) && receiptProof(payload.receipt_proof);
  if (payload.confirmed !== true) return false;
  return keys(payload, ["review", "confirmed"]) ||
    (keys(payload, ["review", "confirmed", "retry"]) && payload.retry === true);
}

function validOrderBasis(quoteId, money) {
  return uuid(quoteId) && keys(money, ["currency", "subunit_amount"]) && typeof money.currency === "string" &&
    /^[A-Z]{3}$/.test(money.currency) && Number.isSafeInteger(money.subunit_amount) && money.subunit_amount >= 0;
}
function validOrderResult(order) {
  if (!keys(order, ["order_id", "quote_id", "status", "grand_total", "receipt_proof"]) ||
      !uuid(order.order_id) || !receiptProof(order.receipt_proof) ||
      !["CREATED", "IN_PROGRESS", "COMPLETED", "CLOSED"].includes(order.status)) return false;
  return validOrderBasis(order.quote_id, order.grand_total);
}

module.exports = { orderOperation, reviewToken, validOrderRequest, validOrderResult, validOrderBasis };
