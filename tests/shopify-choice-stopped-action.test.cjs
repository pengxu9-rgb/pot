"use strict";
// Review 2026-12-11 (skiprow1): a choice action the page stopped waiting for (the tab hidden, Stop, a card change, a
// quick second choose) still ran on the server: it reserved the choice and then finished or withdrew it, two versions
// on. The page kept the old version, so the next action said "Your choice changed in another tab" with no other tab,
// and after a quick second choose the first listing could be the one saved. The next action now reads the saved
// choice first and carries the server's version.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, product} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceA = "22222222-2222-4222-8222-222222222222", choiceB = "33333333-3333-4333-8333-333333333333";

const empty = (version, busy = false) => ({schema: "pokemon.shopify-choice.v1", status: "empty", version, busy, choice: null});
async function selected(offer, version, choiceId = choiceA) {
  const at = Date.now();
  return {schema: "pokemon.shopify-choice.v1", status: "selected", version, busy: false, choice: {choice_id: choiceId, version, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}, offer, warnings: warnings(offer)};
}
const savedAt = (value, version, busy = false) => {
  const out = {...value, status: "needs_recheck", version, busy, choice: {...value.choice, version}};
  delete out.offer; delete out.warnings; return out;
};
const refusal = code => Object.assign(new Error(code), {code});
const deferred = () => {let resolve; const promise = new Promise(r => {resolve = r;}); return {promise, resolve};};

// The server: every action reserves (+1) as it arrives, then finishes or withdraws (+1) when the test says so,
// whatever the page does meanwhile.
function mount(t, offers = normalizeCatalog({products: [product({id: "1"}), product({id: "2"})]}, card).offers) {
  const server = {version: 2, saved: null, busy: false, held: [], answered: 0}, calls = [];
  const transport = async (_op, p) => {
    calls.push({action: p.action, version: p.version, choice_id: p.choice_id});
    if (p.action === "current") return server.saved ? savedAt(server.saved, server.version, server.busy) : empty(server.version, server.busy);
    if (p.version !== server.version) throw refusal("shopify_choice_version_conflict");
    server.version++; server.busy = true;
    const step = deferred(); server.held.push(step);
    const outcome = await step.promise;
    server.version++; server.busy = false;
    if (outcome === "withdraw") {server.answered++; throw refusal("shopify_unavailable");}
    const offer = p.action === "select" ? offers.find(o => o.shopify_catalog.variant_id === p.variant_id) : server.saved.offer;
    server.saved = await selected(offer, server.version, p.action === "select" ? (offer === offers[0] ? choiceA : choiceB) : server.saved.choice.choice_id);
    server.answered++;
    return server.saved;
  };
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10", transport};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  // Choosing fingerprints the offer with Web Crypto, which resolves off the microtask queue: wait for real turns.
  const until = async (ready, what) => {
    for (let i = 0; i < 200 && !ready(); i++) {await new Promise(r => setImmediate(r)); await h.settle();}
    assert.ok(ready(), what);
  };
  const sent = async n => until(() => calls.length >= n, `request ${n} sent`);
  // Lets the held action land, and waits (real turns: the answer fingerprints too) until the server has answered and
  // the page has stopped waiting, rather than a fixed number of turns (a slow CI runner needed more).
  const finish = async (outcome = "finish") => {
    await until(() => server.held.length > 0, "an action is held on the server");
    const answered = server.answered + 1;
    server.held.shift().resolve(outcome);
    await until(() => server.answered >= answered && !h.value.pending, "the action answered and the page applied it");
    for (let i = 0; i < 5; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  };
  return {h, offers, server, calls, finish, sent};
}

test("an action the page stopped waiting for: the next one reads the saved choice first and carries the server's version", async t => {
  const {h, offers, server, calls, finish, sent} = mount(t);
  await h.settle();
  void h.value.choose(offers[0]); await h.settle(); await finish();
  assert.equal(h.value.result.version, 4);
  void h.value.direct(); await h.settle();
  h.hide(); await h.settle(); // the shopper switched apps; the page stops waiting
  await finish();             // the server still finished the check
  assert.equal(server.version, 6);
  h.show(); await h.settle();
  void h.value.recheck(); await h.settle();
  assert.deepEqual(calls.slice(-2).map(c => [c.action, c.version]), [["current", undefined], ["recheck", 6]]);
  await finish();
  assert.equal(h.value.error, "", "no 'changed in another tab'");
  assert.equal(h.value.result.version, 8);
  // In step again: the next action sends no read first.
  const before = calls.length;
  void h.value.recheck(); await sent(before + 1);
  assert.deepEqual(calls.slice(before), [{action: "recheck", version: 8, choice_id: choiceA}]);
});

test("a withdrawn stopped action counts too: the server moved on two versions either way", async t => {
  const {h, offers, server, calls, finish, sent} = mount(t);
  await h.settle();
  void h.value.choose(offers[0]); await h.settle(); await finish();
  void h.value.direct(); await h.settle();
  h.value.release(); await h.settle();
  await finish("withdraw");
  assert.equal(server.version, 6);
  const before = calls.length;
  void h.value.recheck(); await sent(before + 2);
  assert.deepEqual(calls.slice(-2), [{action: "current", version: undefined, choice_id: undefined}, {action: "recheck", version: 6, choice_id: choiceA}]);
});

test("a quick second choose waits for the first to free the choice, then saves the second listing", async t => {
  const {h, offers, server, calls, finish, sent} = mount(t);
  await h.settle();
  void h.value.choose(offers[0]); await sent(2);      // A is on its way
  void h.value.choose(offers[1]); await h.settle();   // the shopper picks B at once
  await sent(3); for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  // B reads the saved choice first: A's check still holds it, so B says so rather than racing it.
  assert.deepEqual(calls.slice(-1).map(c => c.action), ["current"]);
  assert.equal(h.value.error, "Your saved choice is still being checked. Try again in a moment.");
  await finish();                                     // A lands on the server
  h.advance(3000); await h.settle();                  // the page reads it again once it's free
  assert.equal(h.value.result.busy, false);
  const before = calls.length;
  void h.value.choose(offers[1]); await sent(before + 1);
  assert.deepEqual(calls.slice(before), [{action: "select", version: 4, choice_id: choiceA}], "no extra read once in step");
  await finish();
  assert.equal(h.value.result.choice.variant_id, offers[1].shopify_catalog.variant_id, "B is saved, not A");
  assert.equal(h.value.error, "");
});

test("an ordinary action sends no extra read; an action that only fingerprinted sends none either", async t => {
  const {h, offers, calls, finish, sent} = mount(t);
  await h.settle();
  void h.value.choose(offers[0]); await h.settle(); await finish();
  void h.value.recheck(); await h.settle(); await finish();
  assert.deepEqual(calls.map(c => c.action), ["current", "select", "recheck"]);
  // A stop before any request left the page leaves nothing out of step.
  h.value.release(); await h.settle();
  void h.value.recheck(); await sent(4);
  assert.deepEqual(calls.map(c => c.action), ["current", "select", "recheck", "recheck"]);
});

test("clearing after a stopped action clears what the server has saved now", async t => {
  const {h, offers, server, calls, finish, sent} = mount(t);
  await h.settle();
  void h.value.choose(offers[0]); await sent(2);
  h.value.release(); await h.settle();
  await finish();
  void h.value.clear(); await sent(4);
  assert.deepEqual(calls.slice(-2), [{action: "current", version: undefined, choice_id: undefined}, {action: "clear", version: 4, choice_id: choiceA}]);
});
