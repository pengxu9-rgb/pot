"use strict";
// Live 2026-12-24: the browser's Back from an open offer left the chat for the start page, and the offers were gone.
// Back now takes the page's own steps: offer, offer list, what was under the sheet, and only then away. The page runs on
// a history with Next's router on it, as in the browser (tests/helpers/journey/browser.cjs).
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackSteps} = require("../src/lib/pokemon/backSteps.cjs");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const OFFER = /^Shopify offer, \$1,329\.99/, LIST = /5 offers/, DETAIL = /Check out on the store/;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function shop({slowChat = 0} = {}) {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), answer = backend.fetch;
  // A new chat takes a moment to make, as live (4.7 s on 2026-12-24): the sheet is open before it exists.
  backend.fetch = async (url, init) => { if (slowChat && /chat-create$/.test(url)) await pause(slowChat); return answer(url, init); };
  return {backend, page: openShopper(backend), loads: () => backend.requests.filter(r => r.route === "bootstrap").length};
}
async function atOffers(options) {
  const at = shop(options), {page} = at;
  await page.settle(); await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
  await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.settle();
  return {...at, chat: page.browser.url};
}
const sheetOpen = page => page.find(n => n.type === "dialog" && n.dom?.open).length > 0;
const section = page => page.find(n => n.props?.["aria-current"] === "page").map(n => String(n.children?.at?.(-1) ?? "")).join() ;

test("Back from an open offer shows the list, then the chat, with nothing loaded again", async () => {
  const {page, chat, loads} = await atOffers();
  try {
    const before = loads(), start = page.browser.at - 1;
    await page.tap(OFFER); assert.match(page.hub, DETAIL);
    await page.back(); assert.match(page.hub, LIST); assert.doesNotMatch(page.hub, DETAIL);
    await page.back(); assert.equal(sheetOpen(page), false); assert.match(page.text, /source-backed options/, "the chat is still there");
    assert.equal(page.browser.url, chat); assert.equal(loads(), before, "the chat was not loaded again"); assert.equal(page.browser.reloads, 0);
    // The next Back is the browser's own: no step of Pot's is left before it, and the entry is the router's again.
    assert.equal(page.browser.at, start); assert.equal(page.browser.entries[start].state.__NA, true);
  } finally { page.close(); }
});

test("a long press on Back, from an offer past the list, closes the sheet and stays in the chat", async () => {
  const {page, chat, loads} = await atOffers();
  try {
    const before = loads(), start = page.browser.at - 1;
    await page.tap(OFFER); page.browser.window.history.go(-2); await page.settle(20);
    assert.equal(sheetOpen(page), false); assert.equal(page.browser.at, start); assert.equal(page.browser.url, chat); assert.equal(loads(), before);
  } finally { page.close(); }
});

test("All offers and Close leave no extra step behind, and Forward to one does no harm", async () => {
  const {page, chat, loads} = await atOffers();
  try {
    const list = page.browser.at, before = loads();
    await page.tap(OFFER); await page.settle(20); assert.equal(page.browser.at, list + 1);
    await page.tap("All offers"); await page.settle(20); assert.equal(page.browser.at, list); assert.match(page.hub, LIST);
    await page.tap(OFFER); await page.settle(20);
    await page.tap("Close panel"); await page.settle(20); assert.equal(sheetOpen(page), false); assert.equal(page.browser.at, list - 1);
    page.browser.window.history.forward(); await page.settle(20);
    assert.equal(page.browser.reloads, 0); assert.equal(page.browser.url, chat); assert.match(page.text, /source-backed options/); assert.equal(loads(), before);
    // Opened again, it steps back the same way.
    await page.tap("Compare buying options", {index: 0}); await page.settle(20); await page.tap(OFFER);
    await page.back(); assert.match(page.hub, LIST); await page.back(); assert.equal(sheetOpen(page), false); assert.equal(page.browser.url, chat);
  } finally { page.close(); }
});

async function watchlistCheck(options) {
  const at = await atOffers(options), {page} = at;
  await page.tap("Watch"); await page.settle(20); await page.tap("Close panel"); await page.settle(20);
  await page.tap("New chat", {index: 0}); await page.settle(20); await page.tap("Watchlist", {index: 0}); await page.settle(20);
  assert.match(page.browser.url, /shopper#watchlist$/);
  await page.tap("Check now"); await page.settle(150);
  return at;
}
test("a check from the Watchlist makes its chat under the open list: Back keeps that chat, and the Watchlist under it", async () => {
  const {page, loads} = await watchlistCheck({slowChat: 40});
  try {
    const start = page.browser.at - 1, chat = page.browser.url; assert.match(chat, /\?conversation=/);
    assert.match(page.browser.entries[start].url, /shopper#watchlist$/, "the entry under the list is from before the chat");
    await page.tap(OFFER); await page.settle(20);
    const before = loads();
    await page.back(); assert.match(page.hub, LIST); assert.equal(page.browser.url, chat); assert.match(section(page), /Watchlist/);
    await page.back(); assert.equal(sheetOpen(page), false); assert.match(page.text, /Check now/, "back on the Watchlist it was started from"); assert.match(section(page), /Watchlist/);
    assert.equal(page.browser.url, chat, "still this chat, as after Close"); assert.equal(loads(), before); assert.equal(page.browser.reloads, 0);
  } finally { page.close(); }
});

test("a chat made under the open list on the start page is still there after Back", async () => {
  const at = shop({slowChat: 40}), {page} = at;
  try {
    await page.settle(); await page.tap("Seller offers", {index: 0}); await page.settle(20);
    // The start page's own entry, written by the router, has no chat in its address.
    await page.tap("Find", {index: 0}); await page.settle(20);
    await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500"); await page.settle(80);
    const chat = page.browser.url;
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.settle(80); await page.back();
    assert.equal(sheetOpen(page), false); assert.equal(page.browser.url, chat); assert.match(page.text, /source-backed options/);
  } finally { page.close(); }
});

test("choosing another chat from the history sheet is not undone by the sheet's own step back", async () => {
  const {page, backend} = await atOffers();
  try {
    await page.tap("Close panel"); await page.settle(20); const first = page.browser.url;
    await page.tap("New chat", {index: 0}); await page.settle(20); await page.say("Giratina V alt art PSA 10"); await page.settle(20);
    const second = page.browser.url; assert.notEqual(second, first);
    for (const late of [true, false]) { // the switch commits after the step back lands, and before
      const from = page.browser.url, to = from === first ? second : first;
      await page.tap("Conversation history", {index: 0}); await page.settle(20); assert.equal(sheetOpen(page), true);
      const release = page.browser.holdNavigation(), rows = page.buttons().filter(n => /Umbreon|Giratina/.test(JSON.stringify(n.children)) && n.props.onClick);
      const row = rows.find(n => (to === first) === /Umbreon/.test(JSON.stringify(n.children))) || rows[0];
      row.props.onClick({preventDefault() {}, stopPropagation() {}});
      if (late) await page.settle(20);
      release(); await page.settle(40);
      assert.equal(page.browser.url, to, late ? "after" : "before"); assert.equal(sheetOpen(page), false);
      const reads = backend.requests.filter(r => r.route === "chat-get"); assert.equal(reads.at(-1).payload.id, new URL(to).searchParams.get("conversation"));
    }
  } finally { page.close(); }
});

test("after a reload with an offer open, Back walks out over the steps left behind without a reload or a lost chat", async () => {
  const {page, chat} = await atOffers();
  await page.tap(OFFER); await page.settle(20);
  const again = await page.reload();
  try {
    assert.equal(again.browser.url, chat); assert.equal(sheetOpen(again), false);
    for (const step of [1, 2]) { await again.back(); assert.equal(again.browser.url, chat, `Back ${step}`); assert.match(again.text, /source-backed options/); }
    assert.equal(again.browser.reloads, 0);
  } finally { again.close(); }
});
test("after a reload on a check from the Watchlist, Back goes to the Watchlist entry it came from", async () => {
  const {page} = await watchlistCheck({slowChat: 40}), again = await page.reload();
  try {
    assert.match(again.browser.url, /\?conversation=/); await again.back();
    assert.match(again.browser.url, /shopper#watchlist$/); assert.match(again.text, /Check now/); assert.equal(again.browser.reloads, 0);
    // That address has no chat, so the page has none either: the next message starts a new one, not the old.
    await again.tap("Find", {index: 0}); await again.settle(20); assert.match(again.text, /What’s on your wantlist\?/);
  } finally { again.close(); }
});

test("Escape, and Android's Back on the sheet, close an open offer before the sheet", async () => {
  const {page} = await atOffers();
  try {
    const list = page.browser.at, dialog = () => page.find(n => n.type === "dialog" && n.dom?.open)[0];
    const cancel = () => { let kept = false; const d = dialog(); d.props.onCancel({target: d.dom, preventDefault() { kept = true; }}); return kept; };
    await page.tap(OFFER); await page.settle(20);
    assert.equal(cancel(), true); await page.settle(20); assert.match(page.hub, LIST); assert.equal(page.browser.at, list);
    assert.equal(cancel(), false, "from the list, the browser closes the sheet");
  } finally { page.close(); }
});

test("a page without a history (a preview, a test) is left alone", () => {
  for (const win of [undefined, {}, {history: {}}]) { const b = createBackSteps(win, () => assert.fail()); b.update(2); b.listen()(); assert.equal(b.owns({}), false); }
});
