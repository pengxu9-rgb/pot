"use strict";
// After a page reload the server returns only the saved choice's reference: no price, photos or grade. The panel used to
// offer "Buy from the store" and Buy&Ship until the listing was read again, even for a listing the search sets aside.
// Now the hub's own row for that listing decides, and with no row and no read the panel offers only a refresh
// (follow-up to the saved-choice set-aside release, 2026-12-10).
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs"), component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs"), {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, product} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";

async function selected(offer) {
  const now = Date.now();
  return {schema: "pokemon.shopify-choice.v1", status: "selected", version: 2, busy: false, choice: {choice_id: choiceId, version: 2, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(now).toISOString(),
    expires_at: new Date(now + 1800000).toISOString(), retention_expires_at: new Date(now + 86400000).toISOString()}, offer, warnings: warnings(offer)};
}
const referenceOnly = value => {const out = {...value, status: "needs_recheck"}; delete out.offer; delete out.warnings; return out;};

// A reloaded page: the first read returns only the reference. `hub` is what the hub's research holds for the card.
async function reloaded(t, {hub, requestedGrade = "10"}) {
  const offer = normalizeCatalog({products: [product()]}, card).offers[0], saved = await selected(offer), calls = [];
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers: hub(offer), requestedGrade,
    transport: async (_op, p) => {calls.push(p.action); return p.action === "current" ? referenceOnly(saved) : saved;}};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose()); await h.settle();
  assert.equal(h.value.result.status, "needs_recheck"); assert.equal(h.value.result.offer, undefined);
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  return {h, ui, offer, calls, props};
}
const BUYING = /Buy from the store|Use Buy&amp;Ship|Check store checkout|Buy&amp;Ship quote|International shipping/;

test("after a reload, a saved choice the hub sets aside offers no buying before any read", async t => {
  const {h, ui, calls} = await reloaded(t, {hub: offer => [offer], requestedGrade: "9"});
  assert.deepEqual(h.value.setAside.reasons, ["grade_mismatch"]);
  assert.match(ui.html, /Set aside for this search/);
  assert.match(ui.html, /Seller grade claim differs from the requested PSA grade\. Pot won’t check out/);
  assert.doesNotMatch(ui.html, BUYING);
  await h.value.direct(); await h.value.bns({country: "HK"}); await h.settle();
  assert.deepEqual(calls, ["current"], "no checkout link or Buy&Ship details are asked for");
});

test("after a reload, a saved choice the hub shows as fitting keeps its buying paths", async t => {
  const {h, ui, calls} = await reloaded(t, {hub: offer => [offer]});
  assert.equal(h.value.setAside, null); assert.equal(h.value.offerKnown, true);
  assert.match(ui.html, /Buy from the store/);
  assert.match(ui.html, /Refresh this listing for its current price and photos\./);
  await h.value.direct(); await h.settle();
  assert.deepEqual(calls, ["current", "direct"]);
});

test("after a reload with no hub row, the panel offers only a refresh, then buying once the read fits", async t => {
  const {h, ui, calls, props} = await reloaded(t, {hub: () => []});
  assert.equal(h.value.offerKnown, false); assert.equal(h.value.setAside, null);
  assert.match(ui.html, /Refresh this listing to check it still fits your search, and for its current price and photos\./);
  assert.doesNotMatch(ui.html, BUYING);
  assert.doesNotMatch(ui.html, /Set aside for this search/);
  await h.value.direct(); await h.value.bns({country: "HK"}); await h.settle();
  assert.deepEqual(calls, ["current"]);
  await h.value.recheck(); await h.settle(); ui.update({controller: h.value});
  assert.equal(h.value.offerKnown, true);
  assert.match(ui.html, /Buy from the store/);
  // A read the search sets aside: the panel says so, and still asks for nothing.
  props.requestedGrade = "9"; h.render(); await h.settle(); ui.update({controller: h.value});
  assert.match(ui.html, /Set aside for this search/);
  await h.value.direct(); await h.settle();
  assert.deepEqual(calls, ["current", "recheck"]);
});

test("a hub row counts only for the saved listing and card", async t => {
  const otherVariant = offer => [{...offer, shopify_catalog: {...offer.shopify_catalog, variant_id: "gid://shopify/ProductVariant/2"}}];
  const otherCard = offer => [{...offer, card_id: "another-card"}];
  const otherSource = offer => [{...offer, source: "ebay"}];
  for (const hub of [otherVariant, otherCard, otherSource]) {
    const {h, ui} = await reloaded(t, {hub, requestedGrade: "9"});
    assert.equal(h.value.offerKnown, false); assert.equal(h.value.setAside, null);
    assert.doesNotMatch(ui.html, BUYING);
  }
});

test("a PSA record that conflicts sets a reloaded choice aside through the hub row", async t => {
  const {h, ui, offer, props} = await reloaded(t, {hub: offer => [offer]});
  props.certificateResults = {[offer.offer_id]: {status: "not_found"}}; h.render(); await h.settle(); ui.update({controller: h.value});
  assert.deepEqual(h.value.setAside.reasons, ["certificate_conflict"]);
  assert.doesNotMatch(ui.html, BUYING);
});

// The hub row is the last resort: the listing as Pot last read it for this choice still decides once the hub's
// research no longer lists it (another search, say) and the panel has released the read.
test("a released choice the hub no longer lists stays set aside from its last read", async t => {
  const offer = normalizeCatalog({products: [product()]}, card).offers[0], saved = await selected(offer), calls = [];
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers: [offer], requestedGrade: "10",
    transport: async (_op, p) => {calls.push(p.action); return p.action === "current" ? {schema: "pokemon.shopify-choice.v1", status: "empty", version: 0, busy: false, choice: null} : saved;}};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose()); await h.settle();
  await h.value.choose(offer); await h.settle();
  props.offers = []; props.requestedGrade = "9"; h.render(); await h.settle();
  h.value.release(); await h.settle();
  assert.equal(h.value.result.offer, undefined);
  assert.deepEqual(h.value.setAside?.reasons, ["grade_mismatch"]);
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  assert.doesNotMatch(ui.html, BUYING);
  await h.value.direct(); await h.settle();
  assert.deepEqual(calls, ["current", "select"]);
});
