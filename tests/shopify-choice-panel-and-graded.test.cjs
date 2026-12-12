"use strict";
// Readiness re-check on instep1 (2026-12-11), four should-fix findings:
// 1. Under custom filters the Shopify panel wasn't rendered when the saved listing was outside them: the hub's store
//    button's results and notices were invisible, and "Review selected Shopify offer" offered no way to clear it.
// 2. One malformed row beside only off-topic rows refused the whole search instead of reading as no results.
// 3. The exact variant read refused a saved choice when a sibling variant in the product was malformed.
// 4. The graded (PSA-scoped) search read a catalog error as no results, refused every store for one malformed
//    product, and logged neither.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs"), component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {choicePanelView} = require("../src/lib/pokemon/shopifyChoicePanel.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {queryGraded} = require("../src/lib/pokemon/shopifyGraded.cjs");
const {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, now, product, response} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";

// 1
test("the panel shows a saved choice, a check in progress or its message even outside the filters", () => {
  const choice = {choice_id: choiceId, card_id: card.card_id, merchant_id: "m", product_id: "p", variant_id: "v"};
  const row = {shopify_catalog: {merchant_id: "m", product_id: "p", variant_id: "v"}};
  assert.deepEqual(choicePanelView({}), {show: true, filteredOut: null, refreshable: false, justRead: false});
  assert.deepEqual(choicePanelView({choice, cardId: card.card_id}), {show: true, filteredOut: null, refreshable: false, justRead: false});
  assert.deepEqual(choicePanelView({filtered: true, showShopify: false}), {show: false, filteredOut: null, refreshable: false, justRead: false}, "nothing to show");
  assert.deepEqual(choicePanelView({filtered: true, showShopify: false, choice, cardId: card.card_id}), {show: true, filteredOut: "filters", refreshable: false, justRead: false});
  assert.deepEqual(choicePanelView({filtered: true, choice, cardId: card.card_id, offers: [row], matchingOffers: []}), {show: true, filteredOut: "filters", refreshable: false, justRead: false});
  assert.deepEqual(choicePanelView({filtered: true, choice, cardId: card.card_id, offers: [row], matchingOffers: [row]}), {show: true, filteredOut: null, refreshable: false, justRead: false});
  for (const active of [{pending: "select"}, {error: "This listing’s check is over a minute old."}, {busy: true}])
    assert.deepEqual(choicePanelView({filtered: true, showShopify: false, ...active}), {show: true, filteredOut: null, refreshable: false, justRead: false});
});

async function savedController(t, {pending = false} = {}) {
  const offers = normalizeCatalog({products: [product()]}, card, {now: Date.now()}).offers, offer = offers[0];
  const at = Date.now(), chosen = {schema: "pokemon.shopify-choice.v1", status: "selected", version: 4, busy: false, choice: {choice_id: choiceId, version: 4, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}, offer, warnings: warnings(offer)};
  let release;
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => {
      if (p.action === "current") return {...chosen, status: "needs_recheck", offer: undefined, warnings: undefined};
      if (pending) await new Promise(r => {release = r;});
      return chosen;
    }};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  await h.settle();
  void h.value.recheck();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  return {h, release: () => release?.()};
}
const texts = (ui, type) => ui.find(n => n.type === type).map(n => [].concat(n.props.children).filter(c => typeof c === "string").join(""));

test("outside the filters the panel offers no buying path: only its note, Clear choice, progress and messages", async t => {
  const {h} = await savedController(t);
  assert.equal(h.value.result.status, "selected");
  const inside = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => inside.dispose());
  const paths = ui => ui.find(n => n.type === "button" && n.props["aria-pressed"] !== undefined).length;
  assert.equal(paths(inside), 2, "inside the filters both buying paths show");
  const outside = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "filters"}); t.after(() => outside.dispose());
  assert.equal(paths(outside), 0);
  assert.deepEqual(outside.find(n => n.type === "button").length, 1);
  assert.deepEqual(texts(outside, "button"), ["Clear choice"]);
  assert.ok(texts(outside, "p").some(p => p.startsWith("Your saved Shopify listing isn’t in your current filters.")));
  // A message stays visible there too.
  const withError = component("ShopifyBuyingPaths.tsx", {controller: {...h.value, error: "This listing’s check is over a minute old. Refresh offers, then choose it again.", errorSettled: true}, filteredOut: "filters"});
  t.after(() => withError.dispose());
  assert.ok(withError.find(n => n.type === "p" && n.props.role === "alert").length === 1);
  assert.equal(paths(withError), 0);
});

test("a check in progress shows outside the filters", async t => {
  const {h, release} = await savedController(t, {pending: true});
  assert.equal(h.value.pending, "recheck");
  const outside = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "filters"}); t.after(() => {release(); outside.dispose();});
  assert.ok(outside.find(n => n.type === "p" && n.props.role === "status").some(n => [].concat(n.props.children).join("") === "Checking your listing…"));
});

// 2
const offTopic = id => {const p = product({id}); p.title = p.variants[0].title = "Synthetic booster box"; return p;};
test("a malformed row beside only off-topic rows reads as no results, and is counted", () => {
  const counts = [];
  for (const bad of [null, {...offTopic("8"), id: "gid://shopify/Other/8"}, {...offTopic("9"), variants: [null]}]) {
    const value = normalizeCatalog({products: [offTopic("5"), bad]}, card, {now, onSkip: c => counts.push(c)});
    assert.equal(value.platforms[0].status, "no_results");
  }
  assert.deepEqual(counts, [{product_shape: 1}, {product_id: 1}, {variant_shape: 1}]);
});

test("a malformed row for this card, or nothing readable at all, is still refused", () => {
  const broken = product({id: "6"}); broken.variants[0].seller.url = "https://synthetic-cards.example.org/en";
  assert.throws(() => normalizeCatalog({products: [offTopic("5"), broken]}, card, {now}), {code: "invalid_commerce_response", reason: "seller_url"});
  assert.throws(() => normalizeCatalog({products: [null, null]}, card, {now}), {code: "invalid_commerce_response", reason: "product_shape"});
});

// 3
test("the exact variant read ignores a malformed sibling variant", () => {
  const p = product({id: "1"});
  p.variants.push(null, "x", {id: "not-a-variant"});
  const detail = {product_id: p.id, variant_id: p.variants[0].id, merchant_id: p.variants[0].seller.id};
  const value = normalizeCatalog({products: [p]}, card, {now, detail});
  assert.deepEqual(value.offers.map(o => o.native_id), ["1"]);
  // The chosen variant itself malformed: still refused.
  const own = product({id: "1"}); own.variants[0].seller.url = "https://synthetic-cards.example.org/en";
  assert.throws(() => normalizeCatalog({products: [own]}, card, {now, detail}), {code: "invalid_commerce_response", reason: "seller_url"});
});

// 4
const filters = {language: "ja", grader: "PSA", grade: "10", currency: "USD", maxPriceExclusiveMinor: 30000};
const payload = {platforms: ["shopify"], shopify_graded_search: filters};
function listing(id) {
  const p = product({id: String(id), amount: 29999});
  p.title = "Japanese Pokémon Pikachu SV4a 236/190 PSA 10";
  p.variants[0].title = p.title;
  return p;
}
function captureWarnings(t) {
  const lines = [], original = console.warn; console.warn = line => lines.push(line); t.after(() => {console.warn = original;}); return lines;
}
const graded = body => queryGraded(payload, {fetchImpl: async () => Response.json(body), clock: () => now});

test("the graded search leaves a malformed product out, keeps the others and logs how many, by check", async t => {
  const lines = captureWarnings(t);
  const result = await graded(response([listing(1), null, {...listing(2), id: "gid://shopify/Other/2"}, listing(3)]));
  assert.deepEqual(result.offers.map(o => o.variantId.split("/").at(-1)), ["1", "3"]);
  assert.equal(lines.length, 1);
  const line = JSON.parse(lines[0]);
  assert.deepEqual({...line, duration_ms: 0}, {kind: "shopify_catalog_read", tool: "search_catalog_graded", outcome: "rows_skipped", skipped: {product_shape: 1, product_id: 1}, duration_ms: 0});
  assert.doesNotMatch(lines[0], /gid:|example\.org|Pikachu/);
});

test("the graded search refuses a catalog error or an all-malformed answer, and logs the check", async t => {
  const lines = captureWarnings(t);
  await assert.rejects(graded({result: {structuredContent: {ucp: {status: "error"}, products: [], messages: [{type: "error", code: "internal"}]}}}), {code: "invalid_commerce_response", reason: "catalog_error"});
  await assert.rejects(graded(response([null])), {code: "invalid_commerce_response", reason: "product_shape"});
  assert.deepEqual(lines.map(l => {const j = JSON.parse(l); return [j.tool, j.outcome, j.reason];}),
    [["search_catalog_graded", "refused", "catalog_error"], ["search_catalog_graded", "refused", "product_shape"]]);
  // An empty answer with no error is still no results, and a clean search logs nothing.
  const lines2 = captureWarnings(t);
  assert.deepEqual((await graded(response([]))).offers, []);
  assert.equal((await graded(response([listing(1)]))).offers.length, 1);
  assert.deepEqual(lines2, []);
});
