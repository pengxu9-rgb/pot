"use strict";
// Orders as one timeline. Labeled synthetic data throughout: the decline comes from
// the real order form reading a Buy&Ship refusal, outside rows from the real card
// hub's buy link, receipts from the real receipt recorder.
const test = require("node:test"), assert = require("node:assert/strict");
const component = require("./helpers/shopifyBuyingUiHarness.cjs");
const T = require("../src/lib/pokemon/orderTimeline.cjs");
const {saveOrder, recordReceipt, listingSummary} = require("../src/lib/pokemon/sandboxOrderRecovery.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");

const review = "review." + "a".repeat(43);
const quoteId = "aaaa0000-aaaa-4000-8000-000000000001";
const orderId = "aaaa0000-aaaa-4000-8000-000000000002";
const total = {currency: "USD", subunit_amount: 41230};
const proof = "p".repeat(43);
const partition = "b".repeat(64);
const snkr = listingSummary({source: "snkrdunk", native_id: "53389859", title: "SYNTHETIC Pikachu ex SAR PSA 10"});
function db() { const m = new Map(); return {m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k)}; }
const flush = async h => { await new Promise(r => setImmediate(r)); h.update({}); };
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&amp;/g, "&");

function orderForm(store, send) {
  const window = new EventTarget();
  window.setTimeout = (fn, ms) => setTimeout(fn, ms).unref(); window.clearTimeout = clearTimeout;
  window.document = {createElement: () => ({click() {}})};
  window.sessionStorage = store;
  const now = Date.now();
  return component("BnsSandboxOrder.tsx", {review, partition, quoteId, amount: total, fresh: {expiresAt: now + 60000, title: "Pikachu ex SAR · PSA 10",
    listing: snkr, destination: {country: "US", state: "CA"}, variant: "option-a", clock: now,
    recipient: {recipient_name: "Pot Sandbox Tester", address_line1: "100 Sample Street", city: "Test City", state: "CA", country: "US", postal_code: "00000", email: "pot-sandbox@example.invalid", phone_number: "+14155550123"}}},
    {"./PartnerHandoff": {usePartnerHandoff: () => ({beforeOrder: () => null, recordStatus: () => {}})}}, {fetch: send, window, exportName: "OrderForm"});
}
async function place(store, error) {
  const shop = orderForm(store, async () => Response.json({error}, {status: 409}));
  shop.find(n => n.type === "input")[0].props.onChange({target: {checked: true}}); shop.update({});
  shop.click("Place order"); await flush(shop);
  return shop;
}

test("when Buy&Ship declines a new order, Orders keeps it as declined with the listing and total, and nothing as pending", async () => {
  const store = db();
  const shop = await place(store, "order_rejected");
  assert.match(text(shop.html), /Buy&Ship declined this order\./);
  const [row] = T.declinedOrders(store, partition);
  assert.equal(row.title, "Pikachu ex SAR · PSA 10");
  assert.deepEqual({...row.total}, total);
  assert.deepEqual({...row.listing}, snkr);
  assert.equal(store.getItem("pot.sandbox-order.v1." + partition), null, "no order is left waiting for recovery");
  const [card] = T.orderTimeline({declined: T.declinedOrders(store, partition)});
  assert.equal(card.status.label, "Declined");
  assert.equal(card.via, "SNKRDUNK → Buy&Ship → you · Test order");
  assert.match(card.next, /nothing was charged/);
  const expired = db();
  await place(expired, "quote_expired");
  assert.deepEqual(T.declinedOrders(expired, partition), [], "an expired price is not a declined order");
});

test("tapping Buy on eBay in the hub adds one 'Did you buy?' row; marking it bought keeps it, removing drops it", () => {
  const store = db();
  const ebay = listing("ebay-1035", {source: "ebay_us", url: "https://www.ebay.com/itm/1", price_minor: 103500, currency: "USD"});
  const hub = component("CardHub.tsx", {identity: null, offers: [ebay], cardId, clock, requestedPsaGrade: "10", gradeLabel: "PSA 10", shipToLabel: "Hong Kong",
    budget: null, budgetLabel: "Not set", watching: false, quotable: () => false, storeCheckout: false, busy: false,
    onOutside: (offer, platform, url) => T.recordOutside(store, {offer, platform, url, at: clock})});
  hub.find(n => n.props?.row?.id === "ebay-1035" && n.props.onOpen)[0].props.onOpen(); hub.update({});
  const detail = hub.find(n => typeof n.props?.onOutside === "function")[0];
  // Render the offer detail and tap its own "Buy on eBay" link, twice.
  const links = [];
  (function walk(node) { if (Array.isArray(node)) return node.forEach(walk); if (!node || typeof node !== "object" || !node.props) return;
    if (node.type === "a" && node.props.onClick) links.push(node); walk(node.props.children); })(detail.type(detail.props));
  const buy = links.find(a => a.props.href === "https://www.ebay.com/itm/1" && a.props.className === "primary");
  assert.ok(buy, "the detail shows a Buy on eBay link");
  buy.props.onClick(); buy.props.onClick();
  let rows = T.outsideOrders(store);
  assert.equal(rows.length, 1, "a second tap is the same row");
  const [ask] = T.orderTimeline({outside: rows});
  assert.equal(ask.status.label, "Did you buy?");
  assert.equal(ask.total, "Price on the site"); assert.equal(ask.title, "eBay listing");
  assert.doesNotMatch(JSON.stringify(rows), /103500|1,035/, "eBay's price is shown and never kept"); assert.ok(!JSON.stringify(rows).includes(ebay.title), "nor its title");
  assert.match(ask.next, /Pot can’t see eBay orders/);
  T.markOutside(store, "ebay-1035", true);
  T.recordOutside(store, {offer: ebay, platform: "eBay", url: "https://www.ebay.com/itm/1", at: clock + 5});
  rows = T.outsideOrders(store);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].bought, true, "opening the listing again never un-marks a purchase");
  T.markOutside(store, "ebay-1035", null);
  assert.deepEqual(T.outsideOrders(store), []);
  assert.equal(T.recordOutside(store, {offer: ebay, platform: "eBay", url: "javascript:alert(1)"}), false, "only https links are kept");
});

test("receipts, declined and outside rows read as one list, newest first, and the order still settling is left to its own form", () => {
  const store = db();
  const recovery = {review, quote_id: quoteId, grand_total: total, order_id: orderId, receipt_proof: proof, listing: snkr};
  saveOrder(store, partition, recovery);
  recordReceipt(store, partition, {receipt_proof: proof, quote_id: quoteId, order_id: orderId, status: "IN_PROGRESS", grand_total: total}, recovery);
  const receipts = require("../src/lib/pokemon/sandboxOrderRecovery.cjs").receiptHistory(store, partition);
  T.recordDeclined(store, partition, {title: "Mew ex", total: {currency: "USD", subunit_amount: 49760}, at: receipts[0].checked_at - 1000});
  T.recordOutside(store, {offer: listing("ebay-9", {source: "ebay_us", price_minor: 152000, currency: "USD"}), platform: "eBay", url: "https://www.ebay.com/itm/9", at: receipts[0].checked_at + 1000});
  const rows = T.orderTimeline({receipts, declined: T.declinedOrders(store, partition), outside: T.outsideOrders(store)});
  assert.deepEqual(rows.map(r => r.status.label), ["Did you buy?", "Buying", "Declined"]);
  assert.equal(rows[1].ref, `Buy&Ship order #${orderId}`);
  assert.match(rows[1].next, /buying it from the seller/);
  assert.equal(T.orderTimeline({receipts, currentOrderId: orderId}).length, 0);
});

test("tampered or unreadable records read as no orders, never as an error", () => {
  const store = db();
  store.setItem(T.OUTSIDE, JSON.stringify([{id: "x", at: 1, platform: "eBay", title: "t", url: "http://plain.example", price: null, bought: false}]));
  assert.deepEqual(T.outsideOrders(store), []);
  store.setItem("pot.orders.declined.v1." + partition, "{not json");
  assert.deepEqual(T.declinedOrders(store, partition), []);
  assert.deepEqual(T.outsideOrders({getItem() { throw Error("blocked"); }}), []);
  assert.throws(() => T.declinedOrders(store, "not-a-partition"), /Invalid recovery partition/);
});

test("the Orders page lists the cards and lets the shopper mark an outside purchase", async () => {
  const store = db();
  T.recordDeclined(store, partition, {title: "Pikachu ex SAR · PSA 10", total, listing: snkr, at: clock});
  T.recordOutside(store, {offer: listing("ebay-1035", {source: "ebay_us", price_minor: 103500, currency: "USD"}), platform: "eBay", url: "https://www.ebay.com/itm/1", at: clock + 1});
  const page = component("OrderTimeline.tsx", {partition, storage: store}, {"./BnsSandboxOrder": {OrderForm: () => null}});
  await flush(page);
  let shown = text(page.html);
  assert.match(shown, /Everything you started from Pot in this tab/);
  assert.match(shown, /Did you buy\?.*Declined/);
  page.click("Mark as bought"); page.update({});
  shown = text(page.html);
  assert.match(shown, /Bought/);
  assert.doesNotMatch(shown, /Mark as bought/);
  const none = component("OrderTimeline.tsx", {partition: null, storage: db()}, {"./BnsSandboxOrder": {OrderForm: () => null}});
  await flush(none);
  assert.match(text(none.html), /No orders yet.*ordering isn’t open for this account/);
});

test("on desktop the Orders list starts under its page title, like the Watchlist, instead of centring in the page", () => {
  const fs = require("node:fs"), path = require("node:path");
  const css = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/OrderTimeline.module.css"), "utf8");
  const rule = css.match(/\.timeline\{([^}]*)\}/)[1];
  assert.match(rule, /max-width:760px/, "the reading width stays capped");
  assert.doesNotMatch(rule, /margin(-inline|-left)?:[^;]*auto/, "an auto margin centres the list away from the title");
});
