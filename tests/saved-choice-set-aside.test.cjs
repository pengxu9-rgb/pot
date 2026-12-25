"use strict";
// A Shopify listing chosen for one search stays saved when the shopper changes the search. If the hub now sets it aside
// (another grade, say, or it sold), the saved choice must not still offer "Buy from the store" or Buy&Ship: the server
// can't refuse it, since it doesn't know the grade asked for. Follow-up to the set-aside rows release (2026-12-10).
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs"), component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs"), {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, product} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";
const empty = () => ({schema: "pokemon.shopify-choice.v1", status: "empty", version: 0, busy: false, choice: null});

async function response(offer, status = "selected", extra = {}) {
  const now = Date.now();
  return {schema: "pokemon.shopify-choice.v1", status, version: 2, busy: false, choice: {choice_id: choiceId, version: 2, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(now).toISOString(),
    expires_at: new Date(now + 1800000).toISOString(), retention_expires_at: new Date(now + 86400000).toISOString()}, offer, warnings: warnings(offer), ...extra};
}

async function chosen(t, reply) {
  // A store variant with a native checkout link, so "Buy from the store" can come back ready.
  const p = product(); p.variants[0].checkout_url = "https://synthetic-cards.example.org/cart/1:1";
  p.variants[0].eligible = {native_checkout: true}; p.variants[0].requires = {selling_plan: false, components: false};
  const offers = normalizeCatalog({products: [p]}, card).offers, offer = offers[0], calls = [];
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => {calls.push(p.action); return p.action === "current" ? empty() : reply(offer, p);}};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose()); await h.settle();
  await h.value.choose(offer); await h.settle();
  return {h, offer, calls, props};
}

const regrade = async (h, props, grade) => {props.requestedGrade = grade; h.render(); await h.settle();};

test("a saved choice for PSA 10 offers no buying once the search asks for PSA 9, and buys again back at PSA 10", async t => {
  const {h, offer, calls, props} = await chosen(t, o => response(o));
  assert.equal(offer.grade.value, "10");
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  assert.match(ui.html, /Buy from the store/);
  assert.equal(h.value.setAside, null);

  await regrade(h, props, "9"); ui.update({controller: h.value});
  assert.match(ui.html, /Set aside for this search/);
  assert.match(ui.html, /Seller grade claim differs from the requested PSA grade\. Pot won’t check out or prepare Buy&amp;Ship details for it\./);
  assert.match(ui.html, /See the listing ↗/);
  assert.doesNotMatch(ui.html, /Buy from the store|Use Buy&amp;Ship|Check store checkout|Buy&amp;Ship quote/);
  // The guard refuses buying actions (a stale copy click, say) but still lets the shopper open the listing.
  assert.equal(h.value.guard(h.value.result, "review"), true);
  assert.equal(h.value.guard(h.value.result, "copy"), false);
  assert.deepEqual(calls, ["current", "select"]);

  await regrade(h, props, "10"); await h.value.choose(offer); await h.settle(); ui.update({controller: h.value});
  assert.match(ui.html, /Buy from the store/);
  assert.doesNotMatch(ui.html, /Set aside for this search/);
});

test("a store checkout link already shown goes away when the search moves to another grade", async t => {
  const {h, props} = await chosen(t, (o, p) => p.action === "direct"
    ? response(o, "direct_ready", {direct: {status: "ready", checkout_url: o.shopify_catalog.checkout_url}}) : response(o));
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  ui.click("Buy from the store"); await h.value.direct(); await h.settle(); ui.update({controller: h.value});
  assert.equal(h.value.result.status, "direct_ready");
  assert.match(ui.html, /Open merchant checkout/);
  assert.equal(h.value.guard(h.value.result, "direct"), true);

  await regrade(h, props, "9"); ui.update({controller: h.value});
  assert.match(ui.html, /Set aside for this search/);
  assert.doesNotMatch(ui.html, /Open merchant checkout/);
  assert.equal(h.value.guard(h.value.result, "direct"), false);
});

// Review of this fix (2026-12-10): the panel drops the offer after 60 s or when the tab hides. The set-aside call must
// outlast that, or the panel offers buying again and its buttons ask the server for a checkout link.
test("a released set-aside choice stays set aside and asks the server for nothing until it is read again", async t => {
  const {h, calls, props} = await chosen(t, o => response(o));
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  ui.click("Buy from the store");
  await regrade(h, props, "9"); h.value.release(); await h.settle(); ui.update({controller: h.value});
  assert.equal(h.value.result.offer, undefined, "the price and photos are released");
  assert.match(ui.html, /Set aside for this search/);
  assert.doesNotMatch(ui.html, /Buy from the store|Check store checkout|Use Buy&amp;Ship|Buy&amp;Ship quote/);
  assert.match(ui.html, /Refresh this listing for its current price and photos\./);
  await h.value.direct(); await h.value.bns({country: "HK"}); await h.settle();
  assert.deepEqual(calls, ["current", "select"]);
  // A recheck reads it again, and the search back at PSA 10 offers buying again.
  await regrade(h, props, "10"); ui.update({controller: h.value});
  assert.match(ui.html, /Buy from the store/);
  await h.value.recheck(); await h.settle();
  assert.deepEqual(calls, ["current", "select", "recheck"]);
});

test("a PSA record that conflicts sets the saved choice aside, as it does the hub's row", async t => {
  const {h, offer, props} = await chosen(t, o => response(o));
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  props.certificateResults = {[offer.offer_id]: {status: "not_found"}}; h.render(); await h.settle(); ui.update({controller: h.value});
  assert.deepEqual(h.value.setAside.reasons, ["certificate_conflict"]);
  assert.match(ui.html, /Set aside for this search/);
  assert.equal(h.value.guard(h.value.result, "direct"), false);
});

test("a set-aside choice doesn't ask to confirm changes or to choose the listing again", async () => {
  const offers = normalizeCatalog({products: [product()]}, card).offers, offer = offers[0];
  const changed = {...await response(offer, "needs_confirmation"), offer};
  changed.choice.candidate_fingerprint = changed.choice.fingerprint;
  const aside = {offer, section: "excluded", reasons: ["grade_mismatch"], labels: ["Seller grade claim differs from the requested PSA grade"]};
  const controller = {result: changed, setAside: aside, pending: "", error: "", hidden: false, guard: () => true, clear() {}, release() {}, restore() {}, recheck() {}, confirm() {}, direct() {}, bns() {}};
  const ui = component("ShopifyBuyingPaths.tsx", {controller});
  assert.match(ui.html, /Set aside for this search/);
  assert.doesNotMatch(ui.html, /The offer changed|Confirm changes/);
  const expired = {...changed, status: "expired", offer: undefined, warnings: undefined};
  ui.update({controller: {...controller, result: expired}});
  assert.match(ui.html, /This choice expired\./);
  assert.doesNotMatch(ui.html, /choose the listing again/);
  ui.dispose();
});

test("a remembered offer counts only for the same choice version and listing", async t => {
  const offers = normalizeCatalog({products: [product()]}, card).offers, offer = offers[0];
  let restore = null;
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => p.action === "current" ? (restore || empty()) : response(offer)};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose()); await h.settle();
  await h.value.choose(offer); await h.settle();
  await regrade(h, props, "9"); h.value.release(); await h.settle();
  assert.ok(h.value.setAside, "the same choice, released: still set aside");
  // The server now holds a newer choice under the same id (another listing chosen elsewhere): read it again first.
  const newer = await response(offer); delete newer.offer; delete newer.warnings;
  restore = {...newer, status: "needs_recheck", version: 3, choice: {...newer.choice, version: 3, variant_id: "gid://shopify/ProductVariant/2"}};
  await h.value.restore(); await h.settle();
  assert.equal(h.value.result.choice.version, 3);
  assert.equal(h.value.setAside, null);
});

test("a saved listing its seller calls a proxy is set aside for good, not for this search", async t => {
  const {h} = await chosen(t, (o, p) => response(p.action === "recheck" ? {...o, title: o.title + " Proxy"} : o));
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  assert.match(ui.html, /Buy from the store/);
  await h.value.recheck(); await h.settle(); ui.update({controller: h.value});
  assert.match(ui.html, /Set aside<\/strong><p>The seller’s title says “Proxy”: not an original card\. Pot won’t check out or prepare Buy&amp;Ship details for it\./);
  assert.doesNotMatch(ui.html, /for this search|Buy from the store|Use Buy&amp;Ship/);
});
