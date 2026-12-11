"use strict";
// Live e2e on 2026-12-10 found two faults in the Shopify choice.
// 1. A choice the server refuses after reserving it (reserve, then withdraw) moves the saved choice's version on by two.
//    The hook kept its old version, so every later choice on any listing failed with a version conflict until a reload.
//    Now a failed action reads the saved choice again; the error stays on screen.
// 2. One listing's every Shopify re-read was refused as invalid_commerce_response, and no log said which check refused
//    it. Each refusal now names its check as one fixed word, and the server logs that word only.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs");
const {normalizeCatalog, REFUSALS} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const server = require("../src/lib/pokemon/shopifyCatalogServer.cjs");
const {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, now, product, response} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";

const empty = version => ({schema: "pokemon.shopify-choice.v1", status: "empty", version, busy: false, choice: null});
async function selected(offer, version) {
  const at = Date.now();
  return {schema: "pokemon.shopify-choice.v1", status: "selected", version, busy: false, choice: {choice_id: choiceId, version, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}, offer, warnings: warnings(offer)};
}
const reference = value => {const out = {...value, status: "needs_recheck"}; delete out.offer; delete out.warnings; return out;};
const refusal = code => Object.assign(new Error(code), {code});
const COULD_NOT = "This choice could not be checked. Reopen the saved choice or try again explicitly.";

// The server holds `state.value` at `state.version`; `answer(payload)` answers every other action.
function mount(t, state, answer) {
  const offers = normalizeCatalog({products: [product()]}, card).offers, calls = [];
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => {calls.push({action: p.action, version: p.version});
      if (p.action === "current") return state.current ? state.current() : empty(state.version);
      if (!state.anyVersion && p.version !== state.version) throw refusal("shopify_choice_version_conflict");
      return answer(p, offers[0]);}};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  return {h, offer: offers[0], calls, props};
}

test("a choice the server refuses after reserving it is read again, so the next choice carries the server's version", async t => {
  const state = {version: 2}; let fail = true;
  const {h, offer, calls} = mount(t, state, async (p, o) => {
    // The server reserved the choice, failed its fresh read, then withdrew it: two versions on.
    if (fail) {fail = false; state.version += 2; throw refusal("shopify_choice_unavailable");}
    state.version += 2; return selected(o, state.version);
  });
  await h.settle();
  await h.value.choose(offer); await h.settle();
  assert.equal(h.value.error, COULD_NOT, "the failure stays on screen");
  assert.equal(h.value.result.version, 4, "the version the server now holds");
  assert.deepEqual(calls.map(c => c.action), ["current", "select", "current"]);
  await h.value.choose(offer); await h.settle();
  assert.deepEqual(calls.at(-1), {action: "select", version: 4});
  assert.equal(h.value.result.status, "selected");
  assert.equal(h.value.error, "");
});

test("a refused checkout request reads the choice again; clearing it then succeeds", async t => {
  const state = {version: 2}; let saved;
  const {h, offer, calls} = mount(t, state, async (p, o) => {
    if (p.action === "select") return saved = await selected(o, state.version);
    if (p.action === "direct") {state.version += 2; saved = {...saved, version: state.version, choice: {...saved.choice, version: state.version}};
      throw refusal("shopify_choice_set_aside");}
    if (p.action === "clear") {state.version += 1; state.current = null; return empty(state.version);}
    throw Error("unexpected " + p.action);
  });
  await h.settle(); await h.value.choose(offer); await h.settle();
  state.current = () => reference(saved);
  await h.value.direct(); await h.settle();
  assert.match(h.value.error, /doesn’t fit your search now/);
  assert.equal(h.value.result.version, 4); assert.equal(h.value.result.status, "needs_recheck");
  assert.equal(h.value.result.choice.choice_id, choiceId, "the choice stays saved");
  await h.value.clear(); await h.settle();
  assert.deepEqual(calls.map(c => c.action), ["current", "select", "direct", "current", "clear"]);
  assert.deepEqual(calls.at(-1), {action: "clear", version: 4});
  assert.equal(h.value.result.status, "empty");
});

test("an action started while the read-again is out wins over it", async t => {
  const state = {version: 2}; let release;
  const {h, offer, calls} = mount(t, state, async (p, o) => {
    if (p.action === "select") {state.version += 2; throw refusal("shopify_choice_unavailable");}
    if (p.action === "clear") {state.version += 1; return empty(state.version);}
    throw Error("unexpected " + p.action);
  });
  await h.settle();
  // The read after the failure hangs until released, then answers with a version that is no longer the server's.
  state.current = () => new Promise(resolve => {release = () => resolve(empty(99));});
  await h.value.choose(offer); await h.settle();
  assert.equal(typeof release, "function", "the read-again is out");
  // The clear isn't the point here (it may carry the old version while the read is out): the late read is.
  state.version = 4; state.current = null; state.anyVersion = true;
  await h.value.clear(); await h.settle();
  assert.equal(h.value.result.version, 5);
  release(); await h.settle();
  assert.equal(h.value.result.version, 5, "the late read doesn't replace the clear's answer");
  assert.deepEqual(calls.map(c => c.action), ["current", "select", "current", "clear"]);
});

test("a failed read of the saved choice is not read again, and a failed read-again leaves the error", async t => {
  const state = {version: 2, current: () => {throw refusal("shopify_choice_unavailable");}};
  const {h, offer, calls} = mount(t, state, async () => {state.version += 2; throw refusal("shopify_choice_unavailable");});
  await h.settle();
  assert.equal(h.value.error, COULD_NOT);
  assert.deepEqual(calls.map(c => c.action), ["current"], "no loop on a failed current read");
  await h.value.choose(offer); await h.settle();
  // The page never read the server's version, so the choice is refused as a conflict; the read-again failed too, so
  // the text asks for Reopen and the panel stays blocked.
  assert.equal(h.value.error, "Your choice changed in another tab or check. Reopen the saved listing, then try again.");
  assert.equal(h.value.errorSettled, false);
  assert.deepEqual(calls.map(c => c.action), ["current", "select", "current"]);
});

test("a read-again that finds the choice busy in another tab reads it again once that ends, so choosing works", async t => {
  const state = {version: 2}; let busy = true;
  const {h, offer, calls} = mount(t, state, async (p, o) => {
    if (busy) throw refusal("shopify_choice_busy");
    state.version += 2; return selected(o, state.version);
  });
  await h.settle();
  state.current = () => ({...empty(state.version), busy});
  await h.value.choose(offer); await h.settle();
  assert.equal(h.value.result.busy, true);
  assert.deepEqual(h.timerDelays(), [3000], "a later read is scheduled");
  busy = false; h.advance(3000); await h.settle();
  assert.equal(h.value.result.busy, false);
  await h.value.choose(offer); await h.settle();
  assert.deepEqual(calls.map(c => c.action), ["current", "select", "current", "current", "select"]);
  assert.equal(h.value.result.status, "selected");
});

test("a read-again for a conversation the page has left is dropped", async t => {
  const state = {version: 2}; let release;
  const {h, offer, props} = mount(t, state, async () => {state.version += 2; throw refusal("shopify_choice_unavailable");});
  await h.settle();
  state.current = () => {state.current = null; return new Promise(resolve => {release = () => resolve(empty(99));});};
  await h.value.choose(offer); await h.settle();
  assert.equal(typeof release, "function");
  props.conversationId = "33333333-3333-4333-8333-333333333333"; h.render(); await h.settle();
  release(); await h.settle();
  assert.notEqual(h.value.result.version, 99);
});

// Each check the normalizer makes, broken once, names itself.
const variant = p => p.variants[0];
const BREAKS = {
  products_missing: () => ({products: "x"}),
  catalog_error: () => ({ucp: {status: "error"}, messages: [{type: "error", code: "invalid_request"}]}),
  products_over_limit: () => ({products: Array.from({length: 51}, (_, i) => product({id: String(i + 1)}))}),
  product_shape: () => ({products: [null]}),
  product_id: () => {const p = product(); p.id = "not-a-product"; return {products: [p]};},
  variants_shape: () => {const p = product(); p.variants = null; return {products: [p]};},
  variants_over_limit: () => {const p = product(); p.variants = Array.from({length: 251}, () => variant(p)); return {products: [p]};},
  variant_shape: () => {const p = product(); p.variants = [null]; return {products: [p]};},
  variant_id: () => {const p = product(); variant(p).id = "not-a-variant"; return {products: [p]};},
  variant_title: () => {const p = product(); variant(p).title = ""; p.title = ""; return {products: [p]};},
  seller_id: () => {const p = product(); variant(p).seller.id = "not-a-shop"; return {products: [p]};},
  listing_url: () => {const p = product(); variant(p).url = "not a url"; return {products: [p]};},
  seller_url: () => {const p = product(); variant(p).seller.url = null; return {products: [p]};},
  listing_host_mismatch: () => {const p = product(); variant(p).url = "https://another-store.example.org/products/1"; return {products: [p]};},
  duplicate_variant: () => {const p = product(); p.variants = [variant(p), variant(p)]; return {products: [p]};},
  price_shape: () => {const p = product(); variant(p).price = {amount: 1.5, currency: "USD"}; return {products: [p]};},
};

test("every catalog check the normalizer makes names itself when it refuses", () => {
  assert.deepEqual(Object.keys(BREAKS).sort(), [...REFUSALS].sort());
  assert.ok(normalizeCatalog({products: [product()]}, card, {now}).offers.length === 1, "the sample itself passes");
  for (const [reason, broken] of Object.entries(BREAKS))
    assert.throws(() => normalizeCatalog(broken(), card, {now}), error => error.code === "invalid_commerce_response" && error.reason === reason, reason);
  // A caller error is no catalog refusal: it names no check.
  assert.throws(() => normalizeCatalog({products: [product()]}, card, {now, detail: {}, product: {}}), error => error.code === "invalid_commerce_response" && error.reason === undefined);
});

function captureWarnings(t) {
  const lines = [], original = console.warn; console.warn = line => lines.push(line); t.after(() => {console.warn = original;}); return lines;
}
const detail = () => ({card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"],
  shopify_request: {product_id: "gid://shopify/p/synthetic1", variant_id: "gid://shopify/ProductVariant/1", merchant_id: "gid://shopify/Shop/1"}});
const search = () => ({card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"]});
const reply = body => async () => new Response(typeof body === "string" ? body : JSON.stringify(body));

test("a refused catalog read logs the tool and the check that refused it, and nothing from the listing", async t => {
  const lines = captureWarnings(t);
  const p = product(); variant(p).url = "https://another-store.example.org/products/synthetic-listing";
  await assert.rejects(server.query(detail(), {card, now, fetchImpl: reply(response([p]))}), {code: "invalid_commerce_response"});
  assert.equal(lines.length, 1);
  const line = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(line).sort(), ["duration_ms", "kind", "outcome", "reason", "tool"]);
  assert.deepEqual({...line, duration_ms: 0}, {kind: "shopify_catalog_read", tool: "get_product", outcome: "refused", reason: "listing_host_mismatch", duration_ms: 0});
  assert.doesNotMatch(lines[0], /synthetic|another-store|gid:/);
});

test("the read's own refusals and the response contract name themselves too; other failures log no refusal", async t => {
  const lines = captureWarnings(t);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("not json")}), {code: "invalid_commerce_response"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply({result: {content: [{type: "image"}]}})}), {code: "invalid_commerce_response"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("x".repeat(2097153))}), {code: "invalid_commerce_response"});
  // The response contract refusing what the normalizer returned (simulated: no real catalog shape gets past one and not
  // the other today).
  const contract = require("../src/lib/pokemon/commerceContract.cjs"), original = contract.validateCommerceResponse;
  contract.validateCommerceResponse = () => {throw refusal("invalid_commerce_response");}; t.after(() => {contract.validateCommerceResponse = original;});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply(response())}), {code: "invalid_commerce_response"});
  contract.validateCommerceResponse = original;
  assert.deepEqual(lines.map(l => [JSON.parse(l).tool, JSON.parse(l).reason]),
    [["search_catalog", "body_not_json"], ["search_catalog", "content_shape"], ["search_catalog", "body_over_limit"], ["search_catalog", "response_contract"]]);
  lines.length = 0;
  // Other codes keep their own lines: a listing that isn't in the answer anymore is not_found, not a refusal (review
  // 2026-12-11, lastread1); Shopify answering with a JSON-RPC error is its own provider_error line, by code only
  // (review 2026-12-11, panel1).
  const other = product({id: "2"});
  await assert.rejects(server.query(detail(), {card, now, fetchImpl: reply(response([other]))}), {code: "shopify_listing_unavailable"});
  assert.deepEqual(lines.map(l => [JSON.parse(l).outcome, JSON.parse(l).reason]), [["not_found", "not_in_response"]]);
  lines.length = 0;
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply({error: {code: -32001}})}), {code: "shopify_unavailable"});
  assert.deepEqual(lines.map(l => [JSON.parse(l).outcome, JSON.parse(l).rpc_code]), [["provider_error", -32001]]);
});

// get_product's answer for an identifier it can't resolve (UCP catalog lookup, "Product Not Found"): no product key.
const notFound = () => ({result: {structuredContent: {ucp: {version: "2026-04-08", status: "error"},
  messages: [{type: "error", code: "not_found", content: "Product not found: gid://shopify/p/synthetic1", severity: "unrecoverable"}]}}});

test("a listing get_product no longer finds is unavailable, not a broken response, and logs only not_found", async t => {
  const lines = captureWarnings(t);
  await assert.rejects(server.query(detail(), {card, now, fetchImpl: reply(notFound())}), {code: "shopify_listing_unavailable"});
  const product_ = {card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"], shopify_product_request: {product_id: "gid://shopify/p/synthetic1"}};
  await assert.rejects(server.query(product_, {card, now, fetchImpl: reply(notFound())}), {code: "shopify_listing_unavailable"});
  assert.deepEqual(lines.map(l => {const v = JSON.parse(l); return [v.tool, v.outcome, Object.keys(v).sort().join()];}),
    [["get_product", "not_found", "duration_ms,kind,outcome,tool"], ["get_product", "not_found", "duration_ms,kind,outcome,tool"]]);
  assert.doesNotMatch(lines.join(), /synthetic|gid:/);
});

test("not_found counts only for a lookup with no product; a search or another error stays a refusal", async t => {
  const lines = captureWarnings(t);
  // A search answered with not_found and no products is no lookup: it is refused, as an error response.
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply(notFound())}), {code: "invalid_commerce_response"});
  // A lookup that also carries the product is read as usual.
  const both = response(); both.result.structuredContent.messages = [{type: "info", code: "not_found"}];
  assert.equal((await server.query(detail(), {card, now, fetchImpl: reply(both)})).offers.length, 1);
  // Another error code on a lookup is a refusal, not an unavailable listing.
  const other = notFound(); other.result.structuredContent.messages[0].code = "invalid_request";
  await assert.rejects(server.query(detail(), {card, now, fetchImpl: reply(other)}), {code: "invalid_commerce_response"});
  assert.deepEqual(lines.map(l => [JSON.parse(l).tool, JSON.parse(l).outcome, JSON.parse(l).reason]),
    [["search_catalog", "refused", "catalog_error"], ["get_product", "refused", "catalog_error"]]);
});

test("a choice whose listing Shopify can't find says so, and the next choice carries the server's version", async t => {
  const state = {version: 2}; let gone = true;
  const {h, offer} = mount(t, state, async (p, o) => {
    state.version += 2;
    if (gone) {gone = false; throw refusal("shopify_listing_unavailable");}
    return selected(o, state.version);
  });
  await h.settle(); await h.value.choose(offer); await h.settle();
  assert.equal(h.value.error, "Shopify can’t find this exact listing right now, so Pot won’t use it. Refresh offers, or pick another listing.");
  await h.value.choose(offer); await h.settle();
  assert.equal(h.value.result.status, "selected");
});

test("the choice service refuses a listing get_product can't find as unavailable and leaves no choice; both routes answer 409", async t => {
  captureWarnings(t);
  const {createService, validateStored, RECORD_RETENTION_MS} = require("../src/lib/pokemon/shopifyBuyingServer.cjs");
  const {createHash} = require("node:crypto"), user = {id: "owner-a"}, owner = createHash("sha256").update(user.id).digest("hex");
  const rows = new Map(), key = (o, k, id) => [o, k, id].join("/");
  const store = {async get(o, k, id) {return structuredClone(rows.get(key(o, k, id)) || null);},
    async put(o, k, id, v) {if (k === "shopify_choices") validateStored(v, id); rows.set(key(o, k, id), structuredClone(v));},
    async delete(o, k, id) {rows.delete(key(o, k, id));}};
  rows.set(key(owner, "chats", conversation), {id: conversation, version: 1, expiresAt: Date.now() + RECORD_RETENTION_MS, pending: null, commercePending: null});
  let lookup = false;
  const service = createService({authenticate: async ctx => ctx?.id ? {id: ctx.id} : null, store, isEnabled: () => true,
    getCard: async id => ({card: {...card, card_id: id}}),
    readOffer: (p, o) => {lookup = !!p.shopify_request; return server.query(p, {...o, fetchImpl: reply(notFound())});}});
  const listed = normalizeCatalog({products: [product()]}, card).offers[0], e = listed.shopify_catalog;
  const current = await service.invoke(user, {action: "current", conversation_id: conversation});
  await assert.rejects(service.invoke(user, {action: "select", conversation_id: conversation, choice_id: null, version: current.version, card_id: card.card_id,
    product_id: e.product_id, variant_id: e.variant_id, merchant_id: e.merchant_id, expected_fingerprint: await fingerprint(listed)}), {code: "shopify_listing_unavailable"});
  assert.ok(lookup, "the fresh read was a get_product lookup");
  const after = await service.invoke(user, {action: "current", conversation_id: conversation});
  assert.equal(after.choice, null); assert.equal(after.busy, false);
  const read = f => require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../src/app/api/creator-agent/pokemon-collector", f), "utf8");
  const choice = read("shopify-choice/route.ts").match(/\[([^\]]*shopify_choice_identity_conflict[^\]]*)\]\.includes\(code\)\)return json\(409/);
  assert.ok(choice); assert.match(choice[1], /"shopify_listing_unavailable"/);
  assert.match(read("commerce/[operation]/route.ts"), /code\.startsWith\("shopify_listing_"\)\|\|code==="shopify_product_changed"\?409/);
});
