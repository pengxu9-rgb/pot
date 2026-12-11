"use strict";
// Readiness re-check on panel1 (2026-12-11), three should-fix findings and one logging gap:
// 1. A malformed row for this card that failed an id or shape check (before relevance was known) beside an off-topic
//    row read as "no results" instead of refusing the search.
// 2. Whether the saved listing fits the filters was judged from the old search row, not the listing as Pot last read
//    it (a recheck can show a new title and grade).
// 3. A choice saved for another card kept its buying paths on this one, and the set-aside note always blamed the
//    filters, even when the current offers didn't list the listing at all.
// 4. A Shopify read that failed, or that Shopify answered with a JSON-RPC or tool error, left a 503 with no reason.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs"), component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {choicePanelView} = require("../src/lib/pokemon/shopifyChoicePanel.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const server = require("../src/lib/pokemon/shopifyCatalogServer.cjs");
const {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, now, product, response} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";
const offTopic = id => {const p = product({id}); p.title = p.variants[0].title = "Synthetic booster box"; return p;};

// 1
test("a row for this card that fails an id or shape check refuses the search, even beside an off-topic row", () => {
  const breaks = {
    product_id: p => {p.id = "gid://shopify/Other/7";},
    variants_shape: p => {p.variants = null;},
    variant_shape: p => {p.variants = [null];},
    variant_id: p => {p.variants[0].id = "gid://shopify/Other/7";},
  };
  for (const [reason, make] of Object.entries(breaks)) {
    const broken = product({id: "7"}); make(broken);
    assert.throws(() => normalizeCatalog({products: [offTopic("5"), broken]}, card, {now}), {code: "invalid_commerce_response", reason}, reason);
  }
  // Its variant title alone tells: a product titled for another card with this card's variant is this card's row.
  const variantOnly = product({id: "7"}); variantOnly.title = "Synthetic lot"; variantOnly.id = "gid://shopify/Other/7";
  assert.throws(() => normalizeCatalog({products: [offTopic("5"), variantOnly]}, card, {now}), {reason: "product_id"});
});

test("a broken row with no readable title, or one that is off-topic, still reads as no results; good rows still serve", () => {
  const counts = [];
  const untitled = product({id: "7"}); untitled.title = ""; untitled.variants[0].title = ""; untitled.id = "gid://shopify/Other/7";
  const offTopicBroken = offTopic("8"); offTopicBroken.variants[0].id = "gid://shopify/Other/8";
  for (const bad of [untitled, offTopicBroken]) {
    const value = normalizeCatalog({products: [offTopic("5"), bad]}, card, {now, onSkip: c => counts.push(c)});
    assert.equal(value.platforms[0].status, "no_results");
  }
  assert.deepEqual(counts, [{product_id: 1}, {variant_id: 1}]);
  const broken = product({id: "7"}); broken.id = "gid://shopify/Other/7";
  const value = normalizeCatalog({products: [product({id: "1"}), broken]}, card, {now});
  assert.deepEqual(value.offers.map(o => o.native_id), ["1"], "a good row beside a broken one is served");
});

// 2, 3
test("why a saved listing is set aside: another card, the fresh read, the filters, or not listed", () => {
  const choice = {choice_id: choiceId, card_id: card.card_id, merchant_id: "m", product_id: "p", variant_id: "v"};
  const row = {shopify_catalog: {merchant_id: "m", product_id: "p", variant_id: "v"}, grade: "PSA 9"};
  const fresh = {...row, grade: "PSA 10"}, psa9 = offer => offer.grade === "PSA 9";
  const view = extra => choicePanelView({choice, cardId: card.card_id, offers: [row], matchingOffers: [row], inFilters: psa9, ...extra}).filteredOut;
  assert.equal(view({}), null);
  assert.equal(view({cardId: "another-card"}), "other_card");
  assert.equal(view({cardId: "another-card", filtered: true, showShopify: false}), "other_card", "another card is named first");
  assert.equal(view({freshOffer: row}), null);
  assert.equal(view({freshOffer: fresh}), "filters", "the listing as last read is outside the filters");
  assert.equal(view({freshOffer: fresh, filtered: false}), "filters", "with default filters too");
  assert.equal(view({filtered: true, matchingOffers: []}), "filters");
  assert.equal(view({filtered: true, matchingOffers: [], offers: []}), "not_listed");
  assert.equal(view({filtered: false, matchingOffers: [], offers: []}), null, "with no filters an unlisted saved choice continues");
  assert.equal(view({cardId: null}), null, "no card open: nothing to compare");
});

async function savedController(t) {
  const offers = normalizeCatalog({products: [product()]}, card, {now: Date.now()}).offers, offer = offers[0];
  const at = Date.now(), chosen = {schema: "pokemon.shopify-choice.v1", status: "selected", version: 4, busy: false, choice: {choice_id: choiceId, version: 4, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}, offer, warnings: warnings(offer)};
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => p.action === "current" ? {...chosen, status: "needs_recheck", offer: undefined, warnings: undefined} : chosen};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  await h.settle();
  void h.value.recheck();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  return h;
}
const texts = (ui, type) => ui.find(n => n.type === type).map(n => [].concat(n.props.children).filter(c => typeof c === "string").join(""));

test("each set-aside reason says why, offers no buying path and keeps Clear choice", async t => {
  const h = await savedController(t);
  assert.equal(h.value.result.status, "selected");
  const notes = {
    other_card: "Your saved Shopify listing is for another card. Open that card to continue with it, or clear it here.",
    filters: "Your saved Shopify listing isn’t in your current filters. Change the filters to continue with it, or clear it here.",
    not_listed: "Your saved Shopify listing isn’t among the offers shown now. Refresh offers to continue with it, or clear it here.",
  };
  for (const [reason, note] of Object.entries(notes)) {
    const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: reason}); t.after(() => ui.dispose());
    assert.equal(ui.find(n => n.type === "button" && n.props["aria-pressed"] !== undefined).length, 0, reason);
    assert.deepEqual(texts(ui, "button"), ["Clear choice"], reason);
    assert.ok(texts(ui, "p").includes(note), reason);
    assert.equal(ui.find(n => n.type === "a").length, 0, `${reason}: no listing or checkout link`);
  }
  const inside = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: null}); t.after(() => inside.dispose());
  assert.equal(inside.find(n => n.type === "button" && n.props["aria-pressed"] !== undefined).length, 2);
  assert.ok(!texts(inside, "p").some(p => Object.values(notes).includes(p)));
});

// 4
function captureWarnings(t) {
  const lines = [], original = console.warn; console.warn = line => lines.push(line); t.after(() => {console.warn = original;}); return lines;
}
const search = () => ({card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"]});
const reads = lines => lines.map(line => JSON.parse(line)).filter(line => line.kind === "shopify_catalog_read");
const strip = line => {const {duration_ms, ...rest} = line; assert.ok(Number.isInteger(duration_ms) && duration_ms >= 0); return rest;};

test("a read that fails is logged with a fixed reason, never the error", async t => {
  const lines = captureWarnings(t);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => {throw new TypeError("fetch failed: gid://shopify/Shop/1 synthetic-cards.example.org");}}), TypeError);
  const caller = new AbortController();
  await assert.rejects(server.query(search(), {card, now, signal: caller.signal, fetchImpl: async () => {caller.abort(); throw new DOMException("stopped", "AbortError");}}));
  // The body stops part way.
  const stops = async () => new Response(new ReadableStream({start(c) {c.enqueue(new TextEncoder().encode("{")); c.error(new Error("socket hang up synthetic-cards.example.org"));}}));
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stops}));
  assert.deepEqual(reads(lines).map(strip), [
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "caller_aborted"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
  ]);
  assert.ok(!lines.join("\n").match(/gid:|example\.org|socket|fetch failed|stopped/), "no error text, ids or hosts");
});

test("a JSON-RPC or tool error is logged by its numeric code only, and still refused as unavailable", async t => {
  const lines = captureWarnings(t);
  const reply = body => async () => new Response(JSON.stringify(body));
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply({jsonrpc: "2.0", id: 1, error: {code: -32603, message: "internal gid://shopify/Shop/1 synthetic-cards.example.org"}})}), {code: "shopify_unavailable"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply({jsonrpc: "2.0", id: 1, error: {code: "x", message: "odd"}})}), {code: "shopify_unavailable"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply({jsonrpc: "2.0", id: 1, result: {isError: true, content: [{type: "text", text: "rate synthetic-cards.example.org"}]}})}), {code: "shopify_unavailable"});
  assert.deepEqual(reads(lines).map(strip), [
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "provider_error", rpc_code: -32603, tool_error: false},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "provider_error", rpc_code: null, tool_error: false},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "provider_error", rpc_code: null, tool_error: true},
  ]);
  assert.ok(!lines.join("\n").match(/gid:|example\.org|internal|odd|rate/), "no message, ids or hosts");
});

test("Pot's own refusals and HTTP refusals are each logged once, as before", async t => {
  const lines = captureWarnings(t);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => new Response("not json")}), {code: "invalid_commerce_response"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => new Response("{}", {status: 502})}), {code: "shopify_unavailable"});
  await server.query(search(), {card, now, fetchImpl: async () => new Response(JSON.stringify(response([product({id: "1"})])))});
  assert.deepEqual(reads(lines).map(line => [line.outcome, line.reason || line.http]), [["refused", "body_not_json"], ["unavailable", 502]]);
});
