"use strict";
// Readiness re-check on cardlog1 (2026-12-11), three should-fix findings:
// 1. After the panel released the offer (60 s, a hidden tab), the filters judged the old search row again, so a listing
//    whose fresh read was outside them got its buying buttons back.
// 2. Any error with a string code counted as Pot's own refusal, so a body that stopped with a code (a reset socket), a
//    200 with no body, or a 200 whose JSON is null logged nothing.
// 3. The "another card" note didn't say which card.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs"), component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {savedCardLabel} = require("../src/lib/pokemon/shopifyChoicePanel.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const server = require("../src/lib/pokemon/shopifyCatalogServer.cjs");
const {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, now, product, response} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";

async function savedController(t) {
  const offers = normalizeCatalog({products: [product()]}, card, {now: Date.now()}).offers, offer = offers[0];
  const at = Date.now(), chosen = {schema: "pokemon.shopify-choice.v1", status: "selected", version: 4, busy: false, choice: {choice_id: choiceId, version: 4, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}, offer, warnings: warnings(offer)};
  const state = {version: 4};
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => p.action === "current" ? {...chosen, status: "needs_recheck", version: state.version, choice: {...chosen.choice, version: state.version}, offer: undefined, warnings: undefined}
      : p.action === "clear" ? {schema: chosen.schema, status: "empty", version: 6, busy: false, choice: null} : chosen};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  await h.settle();
  void h.value.recheck();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  return {h, offer, props: state};
}

// 1
test("after the panel releases the offer, the listing as Pot last read it is still known; cleared, it is gone", async t => {
  const {h, offer, props} = await savedController(t);
  assert.equal(h.value.result.status, "selected");
  assert.equal(h.value.lastRead, h.value.result.offer);
  h.value.release(); await h.settle();
  assert.equal(h.value.result.offer, undefined, "the panel released the offer");
  assert.equal(h.value.lastRead.offer_id, offer.offer_id, "but the last read is still the one the filters judge");
  // The choice changed elsewhere (another tab): Pot's last read was of an older version, so it no longer decides.
  props.version = 6; void h.value.restore();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.result.choice.version, 6);
  assert.equal(h.value.lastRead, null, "a read of another version of the choice is not this one's");
  void h.value.clear();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.result.choice, null);
  assert.equal(h.value.lastRead, null);
});

// 3
test("the another-card note names the card when Pot has shown it, and says only 'another card' when not", async t => {
  const choice = {card_id: "card-a"};
  assert.equal(savedCardLabel(choice, [{card_id: "card-b", name: "Synthetic B", collector_number: "2/9"}, {card_id: "card-a", name: " Synthetic A ", collector_number: "1/9"}]), "Synthetic A 1/9");
  assert.equal(savedCardLabel(choice, [{card_id: "card-a", name: "Synthetic A"}]), "Synthetic A");
  assert.equal(savedCardLabel(choice, [{card_id: "card-a", name: ""}]), null);
  assert.equal(savedCardLabel(choice, [null, {card_id: "card-b", name: "Synthetic B"}]), null);
  assert.equal(savedCardLabel(null, [{card_id: "card-a", name: "Synthetic A"}]), null);
  assert.equal(savedCardLabel(choice, [{card_id: "card-a", name: "x".repeat(300)}]).length, 120);
  const {h} = await savedController(t);
  const texts = ui => ui.find(n => n.type === "p").map(n => [].concat(n.props.children).filter(c => typeof c === "string").join(""));
  const named = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "other_card", savedCard: "Synthetic A 1/9"}); t.after(() => named.dispose());
  assert.ok(texts(named).includes("Your saved Shopify listing is for another card, Synthetic A 1/9. Open that card to continue with it, or clear it here."));
  const unnamed = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "other_card"}); t.after(() => unnamed.dispose());
  assert.ok(texts(unnamed).includes("Your saved Shopify listing is for another card. Open that card to continue with it, or clear it here."));
  const filters = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "filters", savedCard: "Synthetic A 1/9"}); t.after(() => filters.dispose());
  assert.ok(!texts(filters).some(p => p.includes("Synthetic A")), "only the another-card note names a card");
});

// 2
function captureWarnings(t) {
  const lines = [], original = console.warn; console.warn = line => lines.push(line); t.after(() => {console.warn = original;}); return lines;
}
const search = () => ({card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"]});
const reads = lines => lines.map(line => JSON.parse(line)).filter(line => line.kind === "shopify_catalog_read").map(({duration_ms, ...rest}) => rest);
const stopsWith = code => async () => new Response(new ReadableStream({start(c) {c.enqueue(new TextEncoder().encode("{")); c.error(Object.assign(new Error("reset synthetic-cards.example.org"), {code}));}}));

test("every failed read logs once, whatever its error code: a reset body, a 200 with no body", async t => {
  const lines = captureWarnings(t);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stopsWith("ECONNRESET")}), {code: "ECONNRESET"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stopsWith("Z_DATA_ERROR")}), {code: "Z_DATA_ERROR"});
  // A body that stops with a code that looks like one of Pot's own is still a failed read.
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stopsWith("shopify_unavailable")}));
  await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => new Response(null)}), {code: "shopify_unavailable"});
  assert.deepEqual(reads(lines), [
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "empty_body"},
  ]);
  assert.ok(!lines.join("\n").match(/example\.org|reset/), "no error text or hosts");
});

test("a JSON body that isn't an object is refused and logged by name, never a crash with no reason", async t => {
  const lines = captureWarnings(t);
  for (const body of ["null", "3", "[]", "\"x\""])
    await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => new Response(body)}), {code: "invalid_commerce_response", reason: "body_shape"}, body);
  assert.deepEqual(reads(lines).map(line => [line.outcome, line.reason]), Array(4).fill(["refused", "body_shape"]));
});

test("a tool error is logged as one whatever form its flag takes; HTTP refusals and Pot's own still log once", async t => {
  const lines = captureWarnings(t);
  const reply = (body, init) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), init);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply({jsonrpc: "2.0", id: 1, result: {isError: "yes"}})}), {code: "shopify_unavailable"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("{}", {status: 500})}), {code: "shopify_unavailable"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("{}", {status: 429, headers: {"retry-after": "5"}})}), {code: "shopify_rate_limited"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("not json")}), {code: "invalid_commerce_response"});
  await server.query(search(), {card, now, fetchImpl: reply(response([product({id: "1"})]))});
  assert.deepEqual(reads(lines).map(line => [line.outcome, line.tool_error ?? line.http ?? line.reason]),
    [["provider_error", true], ["unavailable", 500], ["rate_limited", 429], ["refused", "body_not_json"]]);
});
