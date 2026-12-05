"use strict";
const { reviewToken, validOrderId, validOrderRequest, validOrderResult, validOrderBasis } = require("./sandboxOrderContract.cjs");
const {partnerOrigin,validClaim} = require("./partnerHandoff.cjs");
const eventName = "pot-sandbox-order-change";
const key = partition => {
  if (typeof partition !== "string" || !/^[a-f0-9]{64}$/.test(partition)) throw Error("Invalid recovery partition");
  return "pot.sandbox-order.v1." + partition;
};
const historyLimit = 25;
function listingSummary(offer) {
  if (!["snkrdunk","mercari"].includes(offer?.source) ||
      typeof offer.native_id !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(offer.native_id) ||
      typeof offer.title !== "string" || !offer.title.trim()) return undefined;
  return {source:offer.source, native_id:offer.native_id, title:offer.title.trim().slice(0,240)};
}
function validListing(listing) {
  const safe=listingSummary(listing);
  return !!safe && Object.keys(listing).length === 3 && listing.title === safe.title;
}
function validateRow(row) {
  const savedReceipt = row?.order_id !== undefined || row?.receipt_proof !== undefined;
  const fields = savedReceipt ? ["review","quote_id","grand_total","order_id","receipt_proof"] : ["review","quote_id","grand_total"];
  if (row?.partner_claim !== undefined) {
    if (!validClaim(row.partner_claim) || row.partner_claim.quote_id!==row.quote_id ||
        row.grand_total?.currency!=="USD" || row.partner_claim.amount_minor!==row.grand_total.subunit_amount)
      throw Error("Unreadable partner order claim");
    fields.push("partner_claim");
  }
  if (row?.comparison_checkout !== undefined) {
    if (row.comparison_checkout !== true || row.conversation_id !== undefined || row.partner_claim !== undefined)
      throw Error("Unreadable independent checkout");
    fields.push("comparison_checkout");
  }
  if (row?.conversation_id !== undefined) {
    if (typeof row.conversation_id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.conversation_id)) throw Error("Unreadable conversation reference");
    fields.push("conversation_id");
  }
  if (row?.listing !== undefined) {
    if (!validListing(row.listing)) throw Error("Unreadable listing reference");
    fields.push("listing");
  }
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
  if (old && (old.review !== row.review || old.quote_id !== row.quote_id ||
      old.grand_total.subunit_amount !== row.grand_total.subunit_amount || old.grand_total.currency !== row.grand_total.currency ||
      old.comparison_checkout!==row.comparison_checkout || old.conversation_id!==row.conversation_id || old.order_id && old.order_id !== row.order_id)) throw Error("Another order is pending");
  storage.setItem(key(partition),JSON.stringify(row));
}
function clearOrder(storage, partition, review) {
  if (loadOrder(storage, partition)?.review === review) storage.removeItem(key(partition));
}
// History keeps only the last provider readback and the listing the shopper selected.
// Finish releases the signed review and payment permissions in the single recovery slot.
function validPartner(value) {
  return value && Object.keys(value).length===2 && typeof value.origin==="string" && value.origin.length<=255 &&
    partnerOrigin(value.origin)===value.origin && typeof value.requestId==="string" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.requestId);
}
function receiptHistory(storage, partition) {
  const raw=storage.getItem(key(partition)+".receipts");
  if (raw === null) return [];
  const rows=JSON.parse(raw);
  if (!Array.isArray(rows) || rows.length>historyLimit || !rows.every(row=>
      validOrderId(row?.order_id) && validOrderBasis(row.quote_id,row.grand_total) &&
      ["CREATED","IN_PROGRESS","COMPLETED","CLOSED"].includes(row.status) &&
      Number.isSafeInteger(row.checked_at) && row.checked_at>0 && row.checked_at<=8640000000000000 &&
      (row.listing===undefined || validListing(row.listing)) && (row.partner===undefined || validPartner(row.partner)) &&
      Object.keys(row).every(k=>["order_id","quote_id","grand_total","status","checked_at","listing","partner"].includes(k))
    )) throw Error("Unreadable receipt history");
  return rows;
}
function recordReceipt(storage, partition, result, recovery, partner) {
  if (!validOrderResult(result) || !result.status) return;
  const row=validateRow(recovery);
  if (row.order_id!==result.order_id || row.quote_id!==result.quote_id || row.receipt_proof!==result.receipt_proof ||
      row.grand_total.currency!==result.grand_total.currency ||
      row.grand_total.subunit_amount!==result.grand_total.subunit_amount) throw Error("Receipt does not match reviewed order");
  const rows=receiptHistory(storage,partition);
  const previous=rows.find(item=>item.order_id===row.order_id);
  if (previous && previous.quote_id!==row.quote_id) throw Error("Conflicting receipt reference");
  const summary={order_id:row.order_id,quote_id:row.quote_id,grand_total:row.grand_total,status:result.status,checked_at:Date.now()};
  if (row.listing) summary.listing=row.listing;
  if (previous?.partner) summary.partner=previous.partner;
  else if (validPartner(partner)) summary.partner={origin:partner.origin,requestId:partner.requestId};
  const others=rows.filter(item=>item.order_id!==row.order_id);
  storage.setItem(key(partition)+".receipts",JSON.stringify([summary,...others].slice(0,historyLimit)));
}
module.exports = {eventName,loadOrder,saveOrder,clearOrder,listingSummary,receiptHistory,recordReceipt};
