"use strict";
// Live 2026-12-24: the browser's Back from an open offer left the chat for the start page, and the offers were gone.
// Back now takes the page's own steps: offer, offer list, what was under the sheet, and only then away.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackSteps} = require("../src/lib/pokemon/backSteps.cjs");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const PAGE = "https://pot.journey/creator/pokemon-collector/shopper";
const OFFER = /^Shopify offer, \$1,329\.99/, LIST = /5 offers/, DETAIL = /Check out on the store/;

async function atOffers(options) {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), page = openShopper(backend, options);
  await page.settle(); await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
  await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.settle();
  return {backend, page, chat: page.browser.url, sends: () => backend.requests.filter(r => ["bootstrap", "chat-get", "chat-create"].includes(r.route)).length};
}
const sheetOpen = page => page.find(n => n.type === "dialog" && n.dom?.open).length > 0;

test("Back from an open offer shows the list, then the chat, with nothing asked of the server again", async () => {
  const {page, chat, sends} = await atOffers();
  try {
    const before = sends(), start = page.browser.at - 1;
    await page.tap(OFFER); assert.match(page.hub, DETAIL);
    await page.back(); assert.match(page.hub, LIST); assert.doesNotMatch(page.hub, DETAIL);
    await page.back(); assert.equal(sheetOpen(page), false); assert.match(page.text, /source-backed options/, "the chat is still there");
    assert.equal(page.browser.url, chat); assert.equal(sends(), before, "the chat was not loaded again");
    // The next Back is the browser's own: no step of Pot's is left before it.
    assert.equal(page.browser.at, start);
  } finally { page.close(); }
});

test("All offers and Close leave no extra step behind", async () => {
  const {page} = await atOffers();
  try {
    const list = page.browser.at;
    await page.tap(OFFER); await page.settle(20); assert.equal(page.browser.at, list + 1);
    await page.tap("All offers"); await page.settle(20); assert.equal(page.browser.at, list); assert.match(page.hub, LIST);
    await page.tap(OFFER); await page.settle(20);
    await page.tap("Close panel"); await page.settle(20); assert.equal(sheetOpen(page), false); assert.equal(page.browser.at, list - 1);
    // Opened again, it steps back the same way.
    await page.tap("Compare buying options", {index: 0}); await page.settle(20); assert.equal(page.browser.at, list);
    await page.back(); assert.equal(sheetOpen(page), false); assert.equal(page.browser.at, list - 1);
  } finally { page.close(); }
});

test("a check started from the Watchlist: the chat it creates survives both steps back", async () => {
  const {page, backend} = await atOffers();
  try {
    await page.tap("Watch"); await page.settle(20); await page.tap("Close panel"); await page.settle(20);
    await page.tap("New chat", {index: 0}); await page.settle(20); await page.tap("Watchlist", {index: 0}); await page.settle(20);
    assert.match(page.browser.url, /#watchlist$/);
    await page.tap("Check now"); await page.settle(50); await page.tap(OFFER); await page.settle(20);
    const chat = page.browser.url; assert.match(chat, /\?conversation=/);
    const loads = backend.requests.filter(r => r.route === "bootstrap").length;
    await page.back(); assert.match(page.hub, LIST); assert.equal(page.browser.url, chat);
    await page.back(); assert.equal(sheetOpen(page), false); assert.match(page.text, /Check now/, "back on the Watchlist it was started from");
    assert.equal(page.browser.url, chat, "still this chat, as after Close"); assert.equal(backend.requests.filter(r => r.route === "bootstrap").length, loads);
  } finally { page.close(); }
});

// The steps alone, on a history that answers when told to.
function tab(url = PAGE, state = {__NA: true, tree: "T"}) {
  const entries = [{url, state}], listeners = [], log = []; let at = 0, queue = [], next = 0;
  const win = {location: {get href() { return entries[at].url; }},
    history: {get state() { return entries[at].state; },
      pushState(s, _t, u) { entries.splice(at + 1, entries.length, {url: u ?? entries[at].url, state: s}); at++; },
      replaceState(s, _t, u) { entries[at] = {url: u ?? entries[at].url, state: s}; log.push(["replace", s, u]); },
      go(by) { queue.push(by); }},
    addEventListener: (_t, fn, capture) => listeners.push([fn, capture]), removeEventListener: (_t, fn) => listeners.splice(listeners.findIndex(l => l[0] === fn), 1)};
  // Next's own listener: added first, not capturing.
  listeners.push([() => { next++; }, false]);
  const pop = by => { at += by; let stopped = false; const e = {state: entries[at].state, stopImmediatePropagation() { stopped = true; }}; for (const [fn] of [...listeners].sort((a, b) => !!b[1] - !!a[1])) if (!stopped) fn(e); };
  return {win, entries, log, listeners, get at() { return at; }, get next() { return next; }, get waiting() { return queue.length; },
    back: () => pop(-1), arrive() { const by = queue.shift(); pop(by); }, visit: u => win.history.replaceState({__NA: true, tree: "T2"}, "", u)};
}
function steps(t) { const went = [], b = createBackSteps(t.win, n => went.push(n)); const stop = b.listen(); return {b, went, stop}; }

test("the entry gone back to takes the chat's address, with the router's own state, and the router never hears of it", () => {
  const t = tab(PAGE + "#watchlist", null), {b, went} = steps(t);
  b.update(1); t.visit(PAGE + "?conversation=new"); b.update(1); b.update(2);
  t.back(); assert.deepEqual(went, [1]); b.update(1);
  t.back(); assert.deepEqual(went, [1, 0]); b.update(0);
  assert.equal(t.at, 0); assert.equal(t.win.location.href, PAGE + "?conversation=new");
  assert.deepEqual(t.entries[0].state, {__NA: true, tree: "T2"}, "Next's state: it reloads the page for an entry without it, and its wrapper would cancel a chat switch");
  assert.equal(t.next, 0);
});

test("an offer opened before the chat existed still goes back to the list", () => {
  const t = tab(), {b, went} = steps(t);
  b.update(1); b.update(2); t.visit(PAGE + "?conversation=new"); b.update(2);
  t.back(); assert.deepEqual(went, [1]); assert.equal(t.win.location.href, PAGE + "?conversation=new");
});

test("closing from an open offer drops both steps in one move", () => {
  const t = tab(), {b, went} = steps(t);
  b.update(1); b.update(2); b.update(0); assert.equal(t.waiting, 1); t.arrive();
  assert.equal(t.at, 0); assert.deepEqual(went, [], "the page already closed them"); assert.equal(t.next, 0);
});

test("a sheet opened again before the last one's step is gone keeps Back working", () => {
  const t = tab(), {b, went} = steps(t);
  b.update(1); b.update(0); b.update(1); assert.equal(t.waiting, 1); t.arrive();
  assert.equal(t.at, 1); t.back(); assert.deepEqual(went, [0]);
});

test("with nothing of Pot's open, Back is the browser's", () => {
  const t = tab(), {b, went, stop} = steps(t);
  b.update(1); t.back(); b.update(0); t.win.history.pushState({__NA: true}, "", PAGE + "#orders"); t.back();
  assert.deepEqual(went, [0]); assert.equal(t.next, 1); stop(); assert.equal(t.listeners.length, 1);
});

test("a page without a history (a preview, a test) is left alone", () => {
  for (const win of [undefined, {}, {history: {}}]) { const b = createBackSteps(win, () => assert.fail()); b.update(2); b.listen()(); }
});
