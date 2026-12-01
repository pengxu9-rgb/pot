"use strict";
const { reviewToken, validOrderRequest, validOrderBasis } = require("./sandboxOrderContract.cjs");
const eventName = "pot-sandbox-order-change";
const key = partition => {
  if (typeof partition !== "string" || !/^[a-f0-9]{64}$/.test(partition)) throw Error("Invalid recovery partition");
  return "pot.sandbox-order.v1." + partition;
};
function validateRow(row) {
  const savedReceipt = row?.order_id !== undefined || row?.receipt_proof !== undefined;
  const fields = savedReceipt ? ["review","quote_id","grand_total","order_id","receipt_proof"] : ["review","quote_id","grand_total"];
  if (row?.payment_issue !== undefined) {
    if (!savedReceipt || !["payment_unavailable","payment_refused","order_lookup_pending"].includes(row.payment_issue)) throw Error("Unreadable payment recovery");
    fields.push("payment_issue");
    if (row.payment_issue === "payment_unavailable") {
      if (!validOrderRequest("sandbox-order",{review:row.review,confirmed:true,order_id:row.order_id,payment_retry_proof:row.payment_retry_proof})) throw Error("Unreadable payment retry proof");
      fields.push("payment_retry_proof");
    }
  }
  if (!row || Object.keys(row).length !== fields.length || !fields.every(k=>Object.hasOwn(row,k)) ||
      !reviewToken(row.review) || !validOrderBasis(row.quote_id,row.grand_total) ||
      savedReceipt && !validOrderRequest("sandbox-order-status",{review:row.review,order_id:row.order_id,receipt_proof:row.receipt_proof}))
    throw Error("Unreadable sandbox order recovery");
  return row;
}
function loadOrder(storage, partition) {
  const raw = storage.getItem(key(partition));
  return raw === null ? null : validateRow(JSON.parse(raw));
}
function saveOrder(storage, partition, row) {
  validateRow(row);
  const old = loadOrder(storage, partition);
  if (old && (old.review !== row.review || old.order_id && old.order_id !== row.order_id)) throw Error("Another order is pending");
  storage.setItem(key(partition),JSON.stringify(row));
}
function clearOrder(storage, partition, review) {
  if (loadOrder(storage, partition)?.review === review) storage.removeItem(key(partition));
}
module.exports = {eventName,loadOrder,saveOrder,clearOrder};
