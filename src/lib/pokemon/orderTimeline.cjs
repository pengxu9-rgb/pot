"use strict";
// The Orders page as one timeline: Buy&Ship receipts this tab has read back,
// orders Buy&Ship declined, and listings the shopper opened to buy outside Pot.
//
// Everything here is per tab (sessionStorage), like the receipts it sits
// beside. Declined orders are kept under the same account partition as the
// receipts; outside-Pot rows hold only the public listing (platform, title,
// https link, ask) and what the shopper said about it. eBay's titles and prices may be shown and never kept, so its rows
// have the card's own name and no price.
const {money} = require("./mobileAgent.cjs");
const {listingSummary} = require("./sandboxOrderRecovery.cjs");

const LIMIT = 25;
const DECLINED = partition => {
  if (typeof partition !== "string" || !/^[a-f0-9]{64}$/.test(partition)) throw Error("Invalid recovery partition");
  return "pot.orders.declined.v1." + partition;
};
const OUTSIDE = "pot.orders.outside.v1";
const PLATFORM = {snkrdunk: "SNKRDUNK", mercari: "Mercari JP"};
const STATUS = {
  CREATED: {label: "Waiting for payment", tone: "wait", next: "Buy&Ship created this order and was waiting for payment at its last check. If you didn’t pay, nothing is bought."},
  IN_PROGRESS: {label: "Buying", tone: "active", next: "Buy&Ship is buying it from the seller. Next it arrives at Buy&Ship, then ships to you."},
  COMPLETED: {label: "Completed", tone: "done", next: "Buy&Ship marked this order complete."},
  CLOSED: {label: "Closed", tone: "closed", next: "Buy&Ship closed this order. If that’s unexpected, contact Buy&Ship with the order ID."},
};

function validMoney(m) {
  return !!m && typeof m === "object" && Object.keys(m).length === 2 && typeof m.currency === "string" && /^[A-Z]{3}$/.test(m.currency) &&
    Number.isSafeInteger(m.subunit_amount) && m.subunit_amount >= 0;
}
function validAt(at) { return Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000; }
function validDeclined(r) {
  return !!r && Object.keys(r).every(k => ["at", "title", "total", "listing"].includes(k)) && validAt(r.at) &&
    typeof r.title === "string" && r.title.length > 0 && r.title.length <= 240 && validMoney(r.total) &&
    (r.listing === undefined || JSON.stringify(listingSummary(r.listing)) === JSON.stringify(r.listing));
}
function validOutside(r) {
  return !!r && Object.keys(r).every(k => ["id", "at", "platform", "title", "url", "price", "bought"].includes(k)) &&
    typeof r.id === "string" && r.id.length > 0 && r.id.length <= 200 && validAt(r.at) &&
    typeof r.platform === "string" && r.platform.length > 0 && r.platform.length <= 40 &&
    typeof r.title === "string" && r.title.length > 0 && r.title.length <= 240 &&
    typeof r.url === "string" && r.url.length <= 2048 && /^https:\/\//.test(r.url) &&
    (r.price === null || validMoney(r.price)) && typeof r.bought === "boolean";
}
// A record the page cannot trust reads as nothing, never as an error the shopper must handle.
function read(storage, key, valid) {
  try {
    const rows = JSON.parse(storage?.getItem(key) || "[]");
    return Array.isArray(rows) ? rows.slice(0, LIMIT).filter(valid) : [];
  } catch { return []; }
}
function write(storage, key, rows) {
  try { storage?.setItem(key, JSON.stringify(rows.slice(0, LIMIT))); return true; } catch { return false; }
}

function declinedOrders(storage, partition) { return read(storage, DECLINED(partition), validDeclined); }
// Called only when Buy&Ship refused to create the order, so no order exists and nothing was charged.
function recordDeclined(storage, partition, {title, total, listing, at = Date.now()}) {
  const row = {at, title: String(title || "Buy&Ship order").trim().slice(0, 240) || "Buy&Ship order", total: total && {currency: total.currency, subunit_amount: total.subunit_amount}};
  const safe = listingSummary(listing);
  if (safe) row.listing = safe;
  if (!validDeclined(row)) return false;
  return write(storage, DECLINED(partition), [row, ...declinedOrders(storage, partition)]);
}
function removeDeclined(storage, partition, at) {
  return write(storage, DECLINED(partition), declinedOrders(storage, partition).filter(r => r.at !== at));
}

function outsideOrders(storage) { return read(storage, OUTSIDE, validOutside); }
// A tap on "Buy on eBay" (or another listing's own site) from the card hub. card: the one whose offers were open.
function recordOutside(storage, {offer, platform, url, card, at = Date.now()}) {
  const ebay = String(offer?.source || "").startsWith("ebay"), title = ebay ? [card?.name, card?.collector_number].filter(Boolean).join(" ") || "eBay listing" : offer?.title;
  const row = {id: String(offer?.offer_id || ""), at, platform, title: String(title || "").trim().slice(0, 240), url,
    price: !ebay && Number.isSafeInteger(offer?.price_minor) && /^[A-Z]{3}$/.test(offer?.currency || "") ? {currency: offer.currency, subunit_amount: offer.price_minor} : null,
    bought: false};
  if (!validOutside(row)) return false;
  const kept = outsideOrders(storage).filter(r => r.id !== row.id || r.bought);
  if (kept.some(r => r.id === row.id)) return true; // already marked bought: a second tap changes nothing
  return write(storage, OUTSIDE, [row, ...kept]);
}
function markOutside(storage, id, bought) {
  const rows = outsideOrders(storage);
  return write(storage, OUTSIDE, bought === null ? rows.filter(r => r.id !== id) : rows.map(r => r.id === id ? {...r, bought} : r));
}

const total = m => money(m.subunit_amount, m.currency);
const day = at => new Intl.DateTimeFormat("en-GB", {day: "numeric", month: "short", timeZone: "UTC"}).format(at);

// One card per order, newest first. The order Buy&Ship is still settling (the
// tab's recovery slot) is left out: the page shows it with its own controls.
function orderTimeline({receipts = [], declined = [], outside = [], currentOrderId = null} = {}) {
  const rows = [];
  for (const r of receipts) {
    if (r.order_id === currentOrderId) continue;
    const status = STATUS[r.status] || {label: "Unknown", tone: "closed", next: "Check this order with Buy&Ship."};
    const from = r.listing ? PLATFORM[r.listing.source] : null;
    rows.push({key: "bns:" + r.order_id, kind: "receipt", at: r.checked_at, title: r.listing?.title || "Buy&Ship order",
      via: `${from ? from + " → " : ""}Buy&Ship → you · Test order`, ref: `Buy&Ship order #${r.order_id}`, total: total(r.grand_total),
      status: {label: status.label, tone: status.tone}, next: status.next});
  }
  for (const r of declined) {
    const from = r.listing ? PLATFORM[r.listing.source] : null;
    rows.push({key: "declined:" + r.at, kind: "declined", at: r.at, title: r.listing?.title || r.title,
      via: `${from ? from + " → " : ""}Buy&Ship → you · Test order`, ref: `Declined ${day(r.at)}`, total: total(r.total),
      status: {label: "Declined", tone: "declined"}, next: "Buy&Ship didn’t accept this order, so nothing was charged. Check your delivery details, then get a new price from the card’s offers."});
  }
  for (const r of outside) {
    rows.push({key: "outside:" + r.id, kind: "outside", at: r.at, id: r.id, url: r.url, title: r.title, bought: r.bought,
      via: `${r.platform} · bought outside Pot`, ref: `Opened on ${r.platform} ${day(r.at)}`, total: r.price ? total(r.price) : "Price on the site",
      status: r.bought ? {label: "Bought", tone: "done"} : {label: "Did you buy?", tone: "ask"},
      next: r.bought ? `Pot can’t see ${r.platform} orders. Check ${r.platform} for delivery.` : `Pot can’t see ${r.platform} orders. Mark it bought to keep it here, or remove it.`});
  }
  return rows.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

module.exports = {LIMIT, OUTSIDE, declinedOrders, recordDeclined, removeDeclined, outsideOrders, recordOutside, markOutside, orderTimeline};
