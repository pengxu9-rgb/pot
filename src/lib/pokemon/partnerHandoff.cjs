"use strict";

// The private shopper connects to a single explicitly registered web origin.
// No destinations, credentials or provider capability tokens come from messages.
const protocol = "pot.shopper.partner.v1";
const sameKeys = (v, keys) => v && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const goodMinor = value => Number.isSafeInteger(value) && value >= 0;
const statuses = ["CREATED","IN_PROGRESS","COMPLETED","CLOSED"];

function partnerOrigin(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

// This frontend release ships the direct shopper. A future partner pilot needs
// its own reviewed origin and activation on both sides of the order boundary.
function registeredPartnerOrigin() {
  return null;
}

function validRequest(value) {
  return sameKeys(value,["request_id","card_id","search","limit_minor","currency","destination"]) &&
    uuid(value.request_id) && typeof value.card_id === "string" && value.card_id.length <= 240 &&
    /^(ja|en):[^\s:|]+:[^\s:|]+:[^\s:|]+$/u.test(value.card_id) &&
    typeof value.search === "string" && value.search.trim().length > 0 && value.search.length <= 160 &&
    !/[\u0000-\u001f\u007f]/.test(value.search) && goodMinor(value.limit_minor) &&
    value.currency === "USD" && value.destination === "US-CA";
}

const sameRequest = (a,b) => validRequest(a) && validRequest(b) && Object.keys(a).every(k=>a[k]===b[k]);

function inbound(event, opener, origin) {
  if (!opener || event.source !== opener || !origin || event.origin !== origin) return null;
  const m=event.data;
  if(m?.protocol !== protocol)return null;
  if(m.type==="request" && sameKeys(m,["protocol","type","request"]) && validRequest(m.request))return m;
  if(m.type==="read" && sameKeys(m,["protocol","type","request_id"]) && uuid(m.request_id))return m;
  return null;
}

// Only these fields may accompany the buyer's authenticated order POST.
function orderClaim(origin, row) {
  if (!row || row.closed || !row.binding) return null;
  const {request,binding}=row;
  return {origin,request_id:request.request_id,card_id:request.card_id,limit_minor:request.limit_minor,
    marketplace:binding.marketplace,listing_id:binding.listing_id,quote_id:binding.quote_id,amount_minor:binding.amount_minor};
}
function validClaim(value) {
  return sameKeys(value,["origin","request_id","card_id","limit_minor","marketplace","listing_id","quote_id","amount_minor"]) &&
    typeof value.origin==="string" && partnerOrigin(value.origin)===value.origin &&
    validRequest({request_id:value.request_id,card_id:value.card_id,limit_minor:value.limit_minor,
      currency:"USD",destination:"US-CA",search:"purchase"}) &&
    uuid(value.quote_id) && ["snkrdunk","mercari"].includes(value.marketplace) &&
    typeof value.listing_id==="string" && /^[a-z0-9_-]{1,100}$/i.test(value.listing_id) &&
    goodMinor(value.amount_minor) && value.amount_minor<=value.limit_minor;
}

function checkQuote(request,basis) {
  const s=basis.selection;
  if (!s || s.cardId !== request.card_id) return "Choose the exact catalog printing requested by the partner.";
  if (!["snkrdunk","mercari"].includes(s.source) || typeof s.listingId !== "string" ||
      !s.listingId.trim() || s.listingId.length > 128 || !s.listingUrl || s.listingUrl !== s.quotedUrl)
    return "Select a seller and get a quote for that same listing.";
  if (basis.destination?.country !== "US" || basis.destination?.state !== "CA")
    return "This partner request requires a delivered quote for California, US.";
  if (!uuid(basis.quoteId) || basis.amount?.currency !== request.currency ||
      !goodMinor(basis.amount.subunit_amount) || basis.amount.subunit_amount > request.limit_minor)
    return "The delivered quote must be in USD and within the partner’s spending limit.";
  return null;
}

function validatedReceipt(binding,prior,value) {
  if(!binding || binding.quote_id!==value.quoteId || !statuses.includes(value.status) ||
     typeof value.orderId!=="string" || !(uuid(value.orderId)||/^[A-Z0-9]{7}$/.test(value.orderId)) ||
     prior && (prior.order_id !== value.orderId || prior.status !== value.status &&
       (["COMPLETED","CLOSED"].includes(prior.status) || value.status==="CREATED")) ||
     value.amount?.currency!=="USD" || value.amount.subunit_amount!==binding.amount_minor)return null;
  return {order_id:value.orderId,status:value.status};
}

function validStored(row) {
  if (!sameKeys(row,["request","binding","receipt","closed"]) || !validRequest(row.request) || typeof row.closed!=="boolean")
    return false;
  if(row.binding===null)return row.receipt===null;
  const b=row.binding;
  if(!sameKeys(b,["quote_id","amount_minor","marketplace","listing_id"]) || !uuid(b.quote_id) ||
    !goodMinor(b.amount_minor) || b.amount_minor>row.request.limit_minor || !["snkrdunk","mercari"].includes(b.marketplace) ||
    typeof b.listing_id!=="string" || !b.listing_id.trim() || b.listing_id.length>128)return false;
  const r=row.receipt;
  return r===null || sameKeys(r,["order_id","status"]) && !!validatedReceipt(b,null,
     {quoteId:b.quote_id,orderId:r.order_id,amount:{currency:"USD",subunit_amount:b.amount_minor},status:r.status});
}

// Preserve the exact quote when the outcome of an attempt is unknown. Only the
// existing order flow can retry it, using its owner-bound review/recovery proof.
function prepare(row,basis,{lookup,recovery}) {
  if(lookup || !row || row.closed)return {row};
  const existing=row.binding;
  if(existing && (existing.quote_id!==basis.quoteId || existing.amount_minor!==basis.amount?.subunit_amount || basis.amount?.currency!=="USD"))
    return {issue:"An order attempt already uses a different quote for this partner request."};
  if(recovery)return existing ? {row} : {issue:"This recovery belongs to an earlier order. Use a separate shopper tab for that order."};
  // The binding is written before the provider call. Reuse the exact quote even if
  // the tab's ordinary recovery marker could not be written on the first attempt.
  const issue=checkQuote(row.request,basis);
  if(issue)return {issue};
  if(existing && (existing.marketplace!==basis.selection.source || existing.listing_id!==basis.selection.listingId))
    return {issue:"This quote belongs to a different seller selection."};
  return existing ? {row} : {row:{...row,binding:{quote_id:basis.quoteId,amount_minor:basis.amount.subunit_amount,
    marketplace:basis.selection.source,listing_id:basis.selection.listingId}}};
}

function publicResult(row,verifiedInPage=false) {
  if(!row || row.closed)return null;
  const b=row.binding,r=verifiedInPage ? row.receipt : null;
  return {protocol,type:"result",request_id:row.request.request_id,
    state:r?"order":row.receipt?"refresh_required":b?"awaiting_receipt":"accepted",
    ...(r?{order:{card_id:row.request.card_id,marketplace:b.marketplace,listing_id:b.listing_id,
      currency:row.request.currency,delivered_minor:b.amount_minor,destination:row.request.destination,
      order_id:r.order_id,status:r.status,environment:"buyship_uat"}}:{})};
}

module.exports={registeredPartnerOrigin,orderClaim,validClaim,protocol,partnerOrigin,validRequest,sameRequest,inbound,prepare,validatedReceipt,validStored,publicResult};
