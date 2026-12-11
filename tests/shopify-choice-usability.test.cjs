"use strict";
// Readiness review and live run on 2026-12-11 (lookup1) found five usability faults in the Shopify choice:
// A. Every choice of a listing whose exact read carries Shopify's catalog images, where the search row had none,
//    reported "The offer changed" and asked to confirm: the images were part of the offer's fingerprint.
// B. Almost every refusal said "This choice could not be checked" (a version conflict, a sold or changed listing).
// C. After a failed action the read-again had the server's version, but the error kept every panel button disabled
//    until Reopen saved listing.
// D. The hub's "Continue to store checkout" did nothing, silently, for a row over a minute old, a busy choice or a
//    listing Shopify doesn't report as available.
// E. A saved choice another tab's action held was read again only once, so the page could stay busy after it freed.
const test = require("node:test"), assert = require("node:assert/strict"), {createHash} = require("node:crypto");
const harness = require("./helpers/shopifyHookHarness.cjs"), component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {createService, validateStored, RECORD_RETENTION_MS} = require("../src/lib/pokemon/shopifyBuyingServer.cjs");
const {card, product} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";

const empty = (version, busy = false) => ({schema: "pokemon.shopify-choice.v1", status: "empty", version, busy, choice: null});
async function selected(offer, version) {
  const at = Date.now();
  return {schema: "pokemon.shopify-choice.v1", status: "selected", version, busy: false, choice: {choice_id: choiceId, version, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}, offer, warnings: warnings(offer)};
}
const refusal = code => Object.assign(new Error(code), {code});
// The hook module's named exports (texts, retry budget), loaded as the hook harness loads it.
function hookModule() {
  const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript");
  const file = path.resolve(__dirname, "../src/components/creator/pokemon/shopper/useShopifyChoice.ts"), module = {exports: {}};
  const compiled = ts.transpileModule(fs.readFileSync(file, "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(compiled, {module, exports: module.exports, require(id) {
    if (id === "react") return {};
    if (id.endsWith("pokemonClient")) return {pokemonApi: async () => {}};
    if (id.startsWith("@/lib/")) return require(path.resolve(__dirname, "../src/lib", id.slice(6)));
    throw Error("Unexpected dependency " + id);
  }});
  return module.exports;
}
// A product whose media holds a second image: the variant's photo is the listing's own, the other a catalog image.
function withCatalogImage() {
  const p = product();
  p.media.push({type: "image", url: "https://cdn.shopify.com/s/files/1/0001/files/synthetic-1-back.png?v=1"});
  return p;
}
const listed = () => normalizeCatalog({products: [withCatalogImage()]}, card).offers[0];
const savedAt = (value, version) => {
  const out = {...value, status: "needs_recheck", version, choice: {...value.choice, version}};
  delete out.offer; delete out.warnings; return out;
};

function mount(t, state, answer) {
  const offers = normalizeCatalog({products: [product()]}, card).offers, calls = [];
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => {calls.push({action: p.action, version: p.version});
      if (p.action === "current") return state.current ? state.current() : empty(state.version);
      if (p.version !== state.version) throw refusal("shopify_choice_version_conflict");
      return answer(p, offers[0]);}};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  return {h, offer: offers[0], calls, props};
}

// A
test("the offer fingerprint ignores Shopify's shared catalog images, and still binds what the shopper relies on", async () => {
  const base = listed(), bare = structuredClone(base);
  assert.ok(base.shopify_catalog.product_images.length, "the sample carries catalog images");
  bare.shopify_catalog.product_images = [];
  assert.equal(await fingerprint(bare), await fingerprint(base));
  for (const change of [o => {o.price_minor += 1;}, o => {o.title += " PSA 9";}, o => {o.listing_photos = [];}, o => {o.availability = "unknown";}, o => {o.seller.display_name = "Another store";}]) {
    const other = structuredClone(bare); change(other);
    assert.notEqual(await fingerprint(other), await fingerprint(bare), String(change));
  }
});

test("choosing a search row without catalog images selects at once when the exact read has them", async () => {
  const user = {id: "owner-a"}, owner = createHash("sha256").update(user.id).digest("hex"), rows = new Map(), key = (o, k, id) => [o, k, id].join("/");
  const store = {async get(o, k, id) {return structuredClone(rows.get(key(o, k, id)) || null);},
    async put(o, k, id, v) {if (k === "shopify_choices") validateStored(v, id); rows.set(key(o, k, id), structuredClone(v));},
    async delete(o, k, id) {rows.delete(key(o, k, id));}};
  rows.set(key(owner, "chats", conversation), {id: conversation, version: 1, expiresAt: Date.now() + RECORD_RETENTION_MS, pending: null, commercePending: null});
  const service = createService({authenticate: async ctx => ctx?.id ? {id: ctx.id} : null, store, isEnabled: () => true,
    getCard: async id => ({card: {...card, card_id: id}}), readOffer: async () => normalizeCatalog({products: [withCatalogImage()]}, card)});
  const row = listed(); row.shopify_catalog.product_images = [];
  const current = await service.invoke(user, {action: "current", conversation_id: conversation}), e = row.shopify_catalog;
  const value = await service.invoke(user, {action: "select", conversation_id: conversation, choice_id: null, version: current.version, card_id: card.card_id,
    product_id: e.product_id, variant_id: e.variant_id, merchant_id: e.merchant_id, expected_fingerprint: await fingerprint(row), requested_grade: "10"});
  assert.equal(value.status, "selected");
  assert.ok(value.offer.shopify_catalog.product_images.length, "the panel still shows the fresh read's images");
});

// B
test("each refusal says what happened; only an unknown failure is 'could not be checked'", async () => {
  const hook = hookModule();
  const texts = new Set();
  for (const code of ["shopify_choice_set_aside", "shopify_listing_unavailable", "shopify_choice_version_conflict", "shopify_choice_busy", "logical_turn_in_progress",
    "shopify_choice_expired", "shopify_choice_evidence_expired", "shopify_choice_offer_unavailable", "shopify_choice_identity_changed", "shopify_listing_changed",
    "shopify_product_changed", "shopify_choice_identity_conflict", "shopify_buying_disabled"]) {
    const text = hook.choiceError(refusal(code));
    assert.notEqual(text, hook.UNKNOWN_CHOICE_ERROR, code); texts.add(text);
    assert.doesNotMatch(text, /shopify_|_/, code);
  }
  assert.ok(texts.size >= 10, "the texts tell the cases apart");
  for (const failure of [refusal("shopify_choice_unavailable"), refusal("toString"), refusal("__proto__"), new Error("x"), null])
    assert.equal(hook.choiceError(failure), hook.UNKNOWN_CHOICE_ERROR);
  assert.match(hook.choiceError(Object.assign(refusal("shopify_rate_limited"), {retryAfter: 30})), /about 30 seconds/);
});

test("a sold listing's refusal says so in the panel, not 'could not be checked'", async t => {
  const state = {version: 2};
  const {h, offer} = mount(t, state, async () => {state.version += 2; throw refusal("shopify_choice_offer_unavailable");});
  await h.settle(); await h.value.choose(offer); await h.settle();
  assert.match(h.value.error, /doesn’t confirm this listing’s stock and price/);
});

// C
test("after a version conflict the read-again says so and leaves the panel usable; the next action carries the new version", async t => {
  const state = {version: 2}, sent = [];
  const {h, offer, calls} = mount(t, state, async (p, o) => {sent.push(p); state.version += 2; return selected(o, state.version);});
  await h.settle(); await h.value.choose(offer); await h.settle();
  assert.equal(h.value.result.version, 4);
  const chosen = h.value.result;
  state.version = 6; // another tab acted
  state.current = () => savedAt(chosen, state.version);
  await h.value.direct(); await h.settle();
  assert.deepEqual(calls.slice(-2).map(c => c.action), ["direct", "current"]);
  assert.equal(h.value.error, "Your choice changed in another tab or check. Pot has read it again; try once more.");
  assert.equal(h.value.errorSettled, true);
  assert.equal(h.value.result.version, 6);
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  const button = text => ui.find(n => n.type === "button" && n.props.children === text)[0];
  assert.equal(button("Clear choice").props.disabled, false, "the panel acts again");
  assert.equal(button("Refresh this listing").props.disabled, false);
  await h.value.recheck(); await h.settle();
  assert.deepEqual(calls.at(-1), {action: "recheck", version: 6});
  assert.equal(h.value.error, "");
});

test("an error the read-again could not move past still blocks the panel until Reopen", async t => {
  const state = {version: 2, current: () => ({...empty(state.version)})}; let failRead = false;
  const {h, offer} = mount(t, state, async (p, o) => {state.version += 2; return selected(o, state.version);});
  await h.settle(); await h.value.choose(offer); await h.settle();
  const chosen = h.value.result;
  state.version = 6; failRead = true; state.current = () => {if (failRead) throw refusal("shopify_choice_unavailable"); return savedAt(chosen, state.version);};
  await h.value.direct(); await h.settle();
  assert.equal(h.value.errorSettled, false);
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  assert.equal(ui.find(n => n.type === "button" && n.props.children === "Clear choice")[0].props.disabled, true);
});

// D
test("the hub's store button says why Pot won't choose a row: a minute old, not available, or a busy choice", async t => {
  const state = {version: 2};
  const {h, offer, calls} = mount(t, state, async (p, o) => {state.version += 2; return selected(o, state.version);});
  await h.settle();
  const fresh = offer.fresh_until;
  offer.fresh_until = new Date(Date.now() - 1000).toISOString();
  await h.value.choose(offer); await h.settle();
  assert.equal(h.value.error, "This listing’s check is over a minute old. Refresh offers, then choose it again.");
  assert.equal(h.value.errorSettled, true); assert.equal(h.value.notice, 1);
  offer.fresh_until = fresh; offer.availability = "unknown";
  await h.value.choose(offer); await h.settle();
  assert.match(h.value.error, /doesn’t report this listing as available/); assert.equal(h.value.notice, 2);
  assert.deepEqual(calls.map(c => c.action), ["current"], "nothing was asked of the server");
  // The panel shows the reason with no saved choice, and its next choose clears it.
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value}); t.after(() => ui.dispose());
  assert.match(ui.html, /doesn’t report this listing as available/);
  offer.availability = "available";
  await h.value.choose(offer); await h.settle();
  assert.equal(h.value.result.status, "selected"); assert.equal(h.value.error, "");
});

test("choosing while the saved choice is busy says so and reads it again until it's free", async t => {
  const state = {version: 2}; let busy = true;
  state.current = () => empty(state.version, busy);
  const {h, offer, calls} = mount(t, state, async (p, o) => {state.version += 2; return selected(o, state.version);});
  await h.settle();
  assert.equal(h.value.result.busy, true);
  await h.value.choose(offer); await h.settle();
  assert.equal(h.value.error, "Your saved choice is still being checked. Try again in a moment.");
  assert.deepEqual(h.timerDelays(), [3000]);
  busy = false; h.advance(3000); await h.settle();
  assert.equal(h.value.result.busy, false);
  await h.value.choose(offer); await h.settle();
  assert.equal(h.value.result.status, "selected");
  assert.ok(!calls.some(c => c.action === "select" && c.version !== 2));
});

// E
test("a busy saved choice is read again until it's free, not once", async t => {
  const state = {version: 2}; let reads = 0;
  state.current = () => {reads++; return empty(state.version, reads < 4);};
  const {h} = mount(t, state, async () => {throw Error("unused");});
  await h.settle();
  for (let i = 0; i < 3; i++) {assert.deepEqual(h.timerDelays(), [3000], `read ${reads}`); h.advance(3000); await h.settle();}
  assert.equal(reads, 4); assert.equal(h.value.result.busy, false);
  assert.deepEqual(h.timerDelays(), [], "no more reads once it's free");
});

test("a choice that stays busy stops being read after the retry budget", async t => {
  const hook = hookModule();
  const state = {version: 2}; let reads = 0;
  state.current = () => {reads++; return empty(state.version, true);};
  const {h} = mount(t, state, async () => {throw Error("unused");});
  await h.settle();
  for (let i = 0; i < hook.BUSY_RETRIES + 3 && h.timerDelays().length; i++) {h.advance(3000); await h.settle();}
  assert.deepEqual(h.timerDelays(), []);
  assert.equal(reads, hook.BUSY_RETRIES + 1);
});
