"use strict";
// Live 2026-12-24: the page read the chat's saved Shopify listing after opening or making a chat, and counted that read as
// work in progress. The message box stayed locked 1.5 to 2.3 s longer, and a finished price check said "Checking seller
// listings…" for as long. Only choosing a listing has to know what is saved.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const harness = require("./helpers/shopifyHookHarness.cjs"), {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs"), {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, product} = require("./shopifyCatalogSamples.cjs");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const CARD = "215/203 Secret Rare · Alternate art", QUESTION = "Umbreon VMAX alt art Evolving Skies PSA 9 under $1500";
// The saved-listing read is held back until `open`, as a slow one.
function shop() {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), answer = backend.fetch, at = {backend, reads: 0, held: false}; let open; const wait = new Promise(resolve => { open = resolve; });
  backend.fetch = async (url, init) => {
    if (/shopify-choice$/.test(url) && JSON.parse(init.body).action === "current") { at.reads++; if (at.held) await Promise.race([wait, new Promise((_, no) => init.signal?.addEventListener("abort", () => no(init.signal.reason), {once: true}))]); }
    return answer(url, init);
  };
  return Object.assign(at, {open, page: openShopper(backend)});
}
const turns = async (page, n = 60) => { for (let i = 0; i < n; i++) { await pause(1); page.renderer.flush(); } };
const box = page => page.find(n => n.type === "input" && n.props["aria-label"] === "Message Pot" || n.type === "textarea")[0];
const enabled = (page, name) => page.buttons(name).some(b => !b.props.disabled);

test("an old chat can be typed in, left and searched while its saved listing is still being read", async () => {
  const at = shop(); let {page} = at;
  try {
    await page.settle(); await page.say("Which Umbreon cards are popular?"); await page.settle(40); at.held = true;
    const kept = page.browser.keep(); page.close(); page = openShopper(at.backend, {persisted: kept}); await turns(page);
    assert.equal(at.reads, 1, "a chat this page didn't make is asked about"); assert.match(page.text, /Which Umbreon cards are popular/);
    assert.equal(!!box(page).props.disabled, false, "the message box"); assert.ok(enabled(page, "New chat")); assert.ok(enabled(page, "Conversation history")); assert.equal(page.buttons(/^Stop/).length, 0, "nothing to stop");
    page.say(QUESTION).catch(() => {}); await turns(page); assert.match(page.text, /215\/203/, "the next question is answered meanwhile");
  } finally { at.open(); page.close(); }
});

test("a chat this page has just made has nothing saved, and isn't asked: its first price check is done when the offers are in", async () => {
  const at = shop(), {page} = at; at.held = true;
  try {
    await page.settle(); await page.say(QUESTION); await page.settle(20); page.tapIn(CARD, "Compare buying options").catch(() => {}); await turns(page, 120);
    assert.match(page.browser.url, /conversation=/); assert.equal(at.reads, 0); assert.doesNotMatch(page.hub, /Checking seller listings/); assert.ok(enabled(page, "Refresh offers"));
  } finally { at.open(); page.close(); }
});

const chat = "11111111-1111-4111-8111-111111111111", old = "44444444-4444-4444-8444-444444444444", savedId = "22222222-2222-4222-8222-222222222222";
// Waits for what the test is about, not for a number of milliseconds: a busy machine needs longer for the same replies.
async function until(h, ready) { for (const end = Date.now() + 5000; ; await pause(1)) { await h.settle(); if (ready()) return; if (Date.now() > end) return; } }
const empty = version => ({schema: "pokemon.shopify-choice.v1", status: "empty", version, busy: false, choice: null});
async function chosen(offer, version) {
  const at = Date.now(), c = offer.shopify_catalog;
  return {schema: "pokemon.shopify-choice.v1", status: "selected", version, busy: false, offer, warnings: warnings(offer), choice: {choice_id: savedId, version, conversation_id: chat, card_id: card.card_id, product_id: c.product_id, variant_id: c.variant_id,
    merchant_id: c.merchant_id, fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(), expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}};
}
const reference = value => { const out = {...value, status: "needs_recheck"}; delete out.offer; delete out.warnings; return out; };
function hook(t, props, answer) {
  const offer = normalizeCatalog({products: [product()]}, card).offers[0], calls = [];
  const all = {enabled: true, conversationId: chat, cardId: card.card_id, offers: [offer], requestedGrade: "10", transport: async (_op, p) => { calls.push(p); return answer(p, offer); }, ...props};
  const h = harness("shopper/useShopifyChoice.ts", {props: all}); t.after(() => h.dispose()); return {h, props: all, offer, calls, actions: () => calls.map(c => c.action)};
}

test("choosing a listing before the saved one is known reads it first, and carries its id and version", async t => {
  let late, pick; const first = new Promise(resolve => { late = resolve; }), store = new Promise(resolve => { pick = resolve; }), {h, offer, calls, actions} = hook(t, {}, async (p, o) => {
    if (p.action === "current") { if (calls.length === 1) await first; return reference(await chosen(o, 7)); }
    await store; return chosen(o, 9);
  });
  await h.settle(); assert.equal(h.value.pending, "current"); assert.equal(h.value.working, false, "nobody waits for the read");
  const choosing = h.value.choose(offer); await until(h, () => actions().length === 3); assert.equal(h.value.working, true, "a choice being made is waited for");
  assert.deepEqual(actions(), ["current", "current", "select"]); assert.equal(calls[2].version, 7); assert.equal(calls[2].choice_id, savedId);
  pick(); await choosing; late(); await h.settle(); assert.equal(h.value.result.status, "selected"); assert.equal(h.value.result.version, 9, "the slow first read changes nothing"); assert.equal(h.value.error, "");
});

test("a chat made on this page is asked about from the second time on: a listing chosen in it comes back after Stop, and when it is opened again", async t => {
  let saved = null; const {h, props, offer, actions} = hook(t, {madeHere: chat}, async (p, o) => p.action === "current" ? saved && p.conversation_id === chat ? reference(saved) : empty(0) : saved = await chosen(o, 2));
  await h.settle(); assert.deepEqual(actions(), []); await h.value.choose(offer); await h.settle(); assert.deepEqual(actions(), ["select"]);
  props.enabled = false; h.render(); await h.settle(); props.enabled = true; h.render(); await h.settle(); assert.deepEqual(actions(), ["select", "current"]); assert.equal(h.value.result.choice?.choice_id, savedId);
  props.conversationId = old; h.render(); await h.settle(); props.conversationId = chat; h.render(); await h.settle(); assert.deepEqual(actions(), ["select", "current", "current", "current"]); assert.equal(h.value.result.choice?.choice_id, savedId);
});

// Review of pot#149: the choice that ended the first read was left, and the listing saved before stayed off the page.
for (const [leave, act] of [["the sheet is closed", h => h.value.release()], ["the tab is hidden", async h => { h.hide(); await h.settle(); h.show(); }], ["another card is opened", (h, props) => { props.cardId = "another"; h.render(); }]])
  for (const stage of ["while the saved one is still being read", "while the new one is being checked"]) test(`a listing saved earlier stays on the page when a new choice is left ${stage}: ${leave}`, async t => {
    const never = new Promise(() => {}), reads = stage.includes("saved one") ? 2 : 1, {h, props, offer, actions} = hook(t, {}, async (p, o) => {
      if (p.action !== "current" || actions().filter(a => a === "current").length <= reads) await (p.action === "current" && reads === 1 && actions().length > 1 ? null : never); return reference(await chosen(o, 7));
    });
    const asked = reads === 2 ? ["current", "current"] : ["current", "current", "select"];
    await h.settle(); h.value.choose(offer); await until(h, () => actions().length >= asked.length); assert.deepEqual(actions(), asked);
    await act(h, props); await until(h, () => h.value.result?.choice); assert.equal(h.value.result.choice?.choice_id, savedId); assert.equal(h.value.working, false);
  });
test("leaving a choice in a chat whose saved listing is known, or that has none, asks nothing more", async t => {
  const never = new Promise(() => {}), {h, offer, actions} = hook(t, {madeHere: chat}, () => never);
  await h.settle(); h.value.choose(offer); await until(h, () => actions().length === 1); h.value.release(); await pause(20); await h.settle(); assert.deepEqual(actions(), ["select"]);
});
test("closing the sheet or hiding the tab after a read that failed, with no choice under way, asks nothing more", async t => {
  const {h, actions} = hook(t, {}, async () => { throw Object.assign(Error("The connection dropped"), {name: "TypeError"}); });
  await h.settle(); h.value.release(); await pause(5); await h.settle(); h.hide(); await h.settle(); h.show(); await pause(5); await h.settle(); assert.deepEqual(actions(), ["current"]);
});
