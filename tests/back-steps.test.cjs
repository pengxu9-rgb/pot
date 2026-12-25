"use strict";
// Live 2026-12-24: the browser's Back from an open offer left the chat for the start page, and the offers were gone.
// Back takes the page's own steps: a sheet over a card, the card's page, and only then away. A card has an address, so a
// reload or a link opens it (product decision, 2026-12-25). The page runs on a history with Next's router on it, as in
// the browser (tests/helpers/journey/browser.cjs).
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackSteps, cardFromHash, cardHash} = require("../src/lib/pokemon/backSteps.cjs");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const UMBREON = "en:SWSH7:215/203:holo", CARD = "#card=" + UMBREON, OFFERS = /3 offers/, CHAT = /source-backed options/;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function shop({slowChat = 0, slowChecks = 0, url} = {}) {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), answer = backend.fetch, at = {backend, slowChecks};
  // A new chat takes a moment to make, as live (4.7 s on 2026-12-24): the card is open before it exists.
  backend.fetch = async (address, init) => {
    if (slowChat && /"create":true/.test(init?.body || "")) await pause(slowChat);
    if (at.slowChecks && /commerce\/research$/.test(address)) await pause(at.slowChecks);
    return answer(address, init);
  };
  return Object.assign(at, {page: openShopper(backend, url ? {url} : {}), loads: () => backend.requests.filter(r => r.route === "bootstrap").length});
}
const ASK = "Umbreon VMAX alt art Evolving Skies PSA 9 under $1500";
async function atCard(options) {
  const at = shop(options), {page} = at;
  await page.settle(); await page.say(ASK); const chat = page.browser.url;
  await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.settle(20);
  return Object.assign(at, {chat: options?.slowChat ? page.browser.url.replace(/#.*/, "") : chat});
}
const sheetOpen = page => page.find(n => n.type === "dialog" && n.dom?.open).length > 0;
const section = page => page.find(n => n.props?.["aria-current"] === "page").map(n => String(n.children?.at?.(-1) ?? "")).join();

test("a card opens as a page with its own address; Back shows the chat, with nothing loaded again, and Forward the card", async () => {
  const {page, chat, loads} = await atCard();
  try {
    const before = loads(), start = page.browser.at - 1;
    assert.equal(page.browser.url, chat + CARD); assert.match(page.hub, OFFERS); assert.doesNotMatch(page.text, CHAT, "a page, not a sheet over the chat"); assert.equal(sheetOpen(page), false);
    await page.back(); assert.equal(page.hub, ""); assert.match(page.text, CHAT, "the chat is still there");
    assert.equal(page.browser.url, chat); assert.equal(loads(), before, "the chat was not loaded again"); assert.equal(page.browser.reloads, 0);
    // The next Back is the browser's own: no step of Pot's is left before it, and the entry is the router's again.
    assert.equal(page.browser.at, start); assert.equal(page.browser.entries[start].state.__NA, true);
    await page.forward(); await page.settle(20); assert.match(page.hub, /Umbreon VMAX .*3 offers/); assert.equal(page.browser.url, chat + CARD); assert.equal(page.browser.reloads, 0);
    await page.back(); assert.match(page.text, CHAT); assert.equal(page.browser.url, chat);
  } finally { page.close(); }
});

test("the page's own Back leaves no extra step behind, and the card opened again steps back the same way", async () => {
  const {page, chat, loads} = await atCard();
  try {
    const card = page.browser.at, before = loads();
    await page.tap("Back"); await page.settle(20); assert.equal(page.hub, ""); assert.equal(page.browser.at, card - 1); assert.equal(page.browser.url, chat);
    await page.tap("Compare buying options", {index: 0}); await page.settle(20); assert.equal(page.browser.at, card);
    await page.back(); assert.equal(page.hub, ""); assert.equal(page.browser.url, chat); assert.equal(loads(), before);
  } finally { page.close(); }
});

test("a sheet opened from the card lies over it: Back closes the sheet, then the card; a long press closes both", async () => {
  const {page, chat} = await atCard();
  try {
    const card = page.browser.at;
    await page.tap("Shopping preferences", {index: 0}); await page.settle(20); assert.equal(sheetOpen(page), true); assert.match(page.hub, OFFERS, "the card is under it");
    await page.back(); assert.equal(sheetOpen(page), false); assert.match(page.hub, OFFERS); assert.equal(page.browser.at, card);
    await page.tap("Shopping preferences", {index: 0}); await page.settle(20); await page.tap("Close panel"); await page.settle(20); assert.match(page.hub, OFFERS); assert.equal(page.browser.at, card);
    await page.tap("Shopping preferences", {index: 0}); await page.settle(20); page.browser.window.history.go(-2); await page.settle(20);
    assert.equal(sheetOpen(page), false); assert.equal(page.hub, ""); assert.equal(page.browser.url, chat); assert.match(page.text, CHAT);
  } finally { page.close(); }
});

async function watchlistCheck(options) {
  const at = await atCard(options), {page} = at;
  await page.tap("Watch the price"); await page.settle(20); await page.tap("Back"); await page.settle(20);
  await page.tap("New chat", {index: 0}); await page.settle(20); await page.tap("Watchlist", {index: 0}); await page.settle(20);
  assert.match(page.browser.url, /shopper#watchlist$/);
  await page.tap("Check now"); await page.settle(150);
  return at;
}
test("a card opened from the Watchlist goes back to the Watchlist, also when its chat was made meanwhile", async () => {
  const {page, loads} = await watchlistCheck({slowChat: 40});
  try {
    const start = page.browser.at - 1, card = page.browser.url; assert.match(card, /\?conversation=[0-9a-f-]+#card=/); assert.match(page.hub, /^Watchlist .*3 offers/, "its Back says where it goes");
    assert.match(page.browser.entries[start].url, /shopper#watchlist$/, "the entry under the card is from before the chat");
    const before = loads();
    await page.back(); assert.equal(page.hub, ""); assert.match(page.text, /Check now/, "back on the Watchlist it was started from"); assert.match(section(page), /Watchlist/);
    assert.equal(page.browser.url, card.replace(/#.*/, "#watchlist"), "still this chat"); assert.equal(loads(), before); assert.equal(page.browser.reloads, 0);
  } finally { page.close(); }
});

test("choosing another chat from the history sheet is not undone by the sheet's own step back", async () => {
  const {page, backend} = await atCard();
  try {
    await page.tap("Back"); await page.settle(20); const first = page.browser.url;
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

test("a reload on a card opens that card again; Back goes to the chat it was opened from, with no reload", async () => {
  const {page, chat} = await atCard(), again = await page.reload(); await again.settle(40);
  try {
    assert.equal(again.browser.url, chat + CARD); assert.match(again.hub, /Umbreon VMAX .*Your limit: \$1,500\.00 · this chat .*3 offers/); assert.equal(again.grade, "PSA 9");
    await again.back(); assert.equal(again.hub, ""); assert.equal(again.browser.url, chat); assert.match(again.text, CHAT); assert.equal(again.browser.reloads, 0);
  } finally { again.close(); }
});

test("a reload while the card's check still runs opens it again and lists its offers", async () => {
  const at = await atCard(), {page} = at; at.slowChecks = 60;
  await page.tap("Back"); await page.settle(20); 
  page.buttons("Compare buying options")[1].props.onClick({preventDefault() {}, stopPropagation() {}}); await pause(10); page.renderer.flush(); assert.match(page.hub, /095\/203 .*Looking for offers…/);
  const again = await page.reload(); await again.settle(200);
  try { assert.match(again.hub, /095\/203/); assert.doesNotMatch(again.text, /This chat changed/); } finally { again.close(); }
});

test("a link to a card opens it, named with its set; its own Back goes to Find", async () => {
  const {page} = shop({url: "https://pot.journey/creator/pokemon-collector/shopper" + CARD});
  try {
    await page.settle(60); assert.match(page.hub, /Umbreon VMAX Evolving Skies/); assert.match(page.hub, OFFERS); assert.equal(page.browser.at, 0, "no step of Pot's was added");
    await page.tap("Back"); await page.settle(20); assert.equal(page.hub, ""); assert.match(section(page), /Find/); assert.doesNotMatch(page.browser.url, /#card/); assert.equal(page.browser.at, 0);
  } finally { page.close(); }
});

test("an address naming no card Pot knows opens Find, and one that is no card at all is left alone", async () => {
  for (const id of ["en:SWSH7:999/203:holo", "nonsense", "en:a:b", "%E0%A4%A"]) {
    const {page} = shop({url: "https://pot.journey/creator/pokemon-collector/shopper#card=" + id});
    try { await page.settle(60); assert.equal(page.hub, "", id); assert.doesNotMatch(page.text, /Opening the card|couldn’t open yet/, id); assert.match(page.text, id === "en:SWSH7:999/203:holo" ? /This exact card is unavailable in the connected catalog\./ : /What’s on your wantlist\?/, id); } finally { page.close(); }
  }
  assert.equal(cardFromHash(cardHash(UMBREON)), UMBREON); assert.equal(cardFromHash(cardHash("ja:SV-P:001/SV-P:non holo")), ""); assert.equal(cardFromHash("#watchlist"), "");
});

test("the menu goes on from a card, and the card is still one Back away", async () => {
  const {page, chat} = await atCard();
  try {
    await page.tap("Watchlist", {index: 0}); await page.settle(20); assert.equal(page.hub, ""); assert.match(section(page), /Watchlist/); assert.match(page.browser.url, /#watchlist$/);
    await page.back(); await page.settle(40); assert.match(page.hub, /Umbreon VMAX .*3 offers/); assert.equal(page.browser.url, chat + CARD);
    await page.tap("Find", {index: 0}); await page.settle(20); assert.equal(page.hub, ""); assert.match(page.text, CHAT, "Find is the page under it"); assert.equal(page.browser.reloads, 0);
  } finally { page.close(); }
});

test("New chat from a card starts empty", async () => {
  const {page} = await atCard();
  try {
    await page.tap("New chat", {index: 0}); await page.settle(40);
    assert.equal(page.hub, ""); assert.match(page.text, /What’s on your wantlist\?/); assert.doesNotMatch(page.browser.url, /conversation=|#card/);
    await page.say("Giratina V alt art PSA 10"); assert.match(page.text, CHAT); assert.equal(page.hub, "");
  } finally { page.close(); }
});

test("another version opens in the card's place: one Back returns to the chat", async () => {
  const {page, chat} = await atCard();
  try {
    const at = page.browser.at; await page.tap("Show other versions"); await page.settle(20);
    await page.tap(/095\/203/); await page.settle(40);
    assert.match(page.hub, /Umbreon VMAX Evolving Skies \(SWSH7\) · 095\/203/); assert.equal(page.browser.at, at); assert.equal(page.browser.url, chat + "#card=en:SWSH7:095/203:holo"); assert.equal(page.grade, "PSA 9", "the grade stays");
    await page.back(); assert.equal(page.hub, ""); assert.equal(page.browser.url, chat);
  } finally { page.close(); }
});

test("a card's check running in the background never holds up another card, nor the same one opened again", async () => {
  const at = await atCard(), {page} = at, tap = async (words, index = 0) => {
    const button = page.buttons(words)[index]; assert.ok(!button.props.disabled, `${words} can be pressed`);
    button.props.onClick({preventDefault() {}, stopPropagation() {}}); page.renderer.flush(); };
  const turn = async () => { await pause(10); page.renderer.flush(); };
  try {
    await page.tap("Watch the price"); await page.settle(20); await page.tap("Back"); await page.settle(20); at.slowChecks = 120;
    await tap("Compare buying options", 1); await turn(); assert.match(page.hub, /095\/203 .*Looking for offers…/);
    page.browser.window.history.back(); await turn(); assert.match(page.text, CHAT);
    await tap("Compare buying options", 1); await turn(); assert.match(page.hub, /095\/203 .*Looking for offers…/, "the same card, its check still running");
    page.browser.window.history.back(); await turn();
    await tap("Compare buying options", 0); assert.match(page.text, /Opening Umbreon VMAX…/, "its page is there before its offers"); await page.settle(400);
    assert.match(page.hub, /215\/203 .*3 offers/); assert.match(page.browser.url, /215\/203/);
    // From the Watchlist too.
    await page.tap("Back"); await page.settle(20); await tap("Compare buying options", 1); await turn(); page.browser.window.history.back(); await turn();
    await tap("Watchlist"); await turn(); await tap("Check now"); await page.settle(400); assert.match(page.hub, /^Watchlist .*215\/203 .*3 offers/);
  } finally { page.close(); }
});

// A tab's history without a page or a router on it: what the steps themselves do.
function tab(urls, at, {sameDocument = () => true, navigation = true} = {}) {
  const entries = urls.map(url => ({url: "https://pot.journey" + url, state: null})), listeners = [], moves = [];
  const write = add => (state, _t, url) => { const next = {url: url === undefined ? entries[at].url : new URL(url, entries[at].url).href, state}; if (add) entries.splice(++at, entries.length, next); else entries[at] = next; };
  const win = {get location() { return new URL(entries[at].url); }, addEventListener: (_n, fn) => listeners.push(fn), removeEventListener() {}, history: {get state() { return entries[at].state; }, replaceState: write(false), pushState: write(true), go(by) { moves.push(by); }}};
  if (navigation) win.navigation = {entries: () => entries.map((entry, index) => ({url: entry.url, sameDocument: sameDocument(index)})), get currentEntry() { return {index: at}; }};
  const steps = [], cards = [], back = createBackSteps(win, step => steps.push(step), card => cards.push(card)); back.listen();
  return {back, steps, cards, moves, get url() { return entries[at].url.replace("https://pot.journey", ""); }, step(by) { at += by; listeners.forEach(fn => fn({type: "popstate", state: entries[at].state})); }};
}
const PAGE = "/creator/pokemon-collector/shopper?conversation=a", OTHER = "/creator/pokemon-collector/shopper?conversation=b";
test("a card's own Back steps back only to a page of Pot in the same chat that this tab still holds", () => {
  const own = (before, options) => { const t = tab([before, PAGE + CARD], 1, options); t.back.update(1, UMBREON); t.back.back(); t.back.update(0); return [t.moves, t.url]; };
  assert.deepEqual(own(PAGE + "#watchlist"), [[-1], PAGE + CARD]);
  assert.deepEqual(own(OTHER + "#watchlist"), [[], PAGE], "another chat"); assert.deepEqual(own(PAGE + "#card=en:SWSH7:095/203:holo"), [[], PAGE], "another card");
  assert.deepEqual(own(PAGE, {sameDocument: () => false}), [[], PAGE], "a page load away"); assert.deepEqual(own(PAGE, {navigation: false}), [[], PAGE], "a browser that doesn't say");
  const other = tab([PAGE + "#watchlist", PAGE + CARD], 1); other.back.update(1, UMBREON); other.back.update(0); assert.deepEqual([other.moves, other.url], [[], PAGE], "any other way out leads to Find");
});

test("Back from a sheet over a reloaded card closes the sheet, and the next Back leaves the card, drawn again or not", () => {
  // Re-check 2026-12-25: with nothing redrawn between the two, the second Back was swallowed and the card's address came again.
  const t = tab([PAGE, PAGE + CARD, PAGE + CARD], 2); t.back.update(1, UMBREON); t.cards.length = 0;
  t.step(-1); assert.deepEqual([t.steps, t.cards], [[1], []], "the card stays"); t.step(-1); assert.deepEqual([t.steps, t.cards, t.url], [[1, 0], [], PAGE]);
});

test("a page without a history (a preview, a test) is left alone", () => {
  for (const win of [undefined, {}, {history: {}}]) { const b = createBackSteps(win, () => assert.fail()); b.update(2); b.listen()(); assert.equal(b.owns({}), false); }
});

test("back from a card opened by its address to a page of Pot: that page is shown, as its address says", () => {
  // The step is the workspace's to follow: called one of the card's own, it left the chat on screen under #watchlist (preview, 2026-12-25).
  const heard = [], at = new URL("https://pot.journey/shopper?conversation=1#card=en:SWSH7:215/203:holo"), stepped = [], opened = [];
  const write = (state, _t, url) => { if (url) at.href = new URL(url, at).href; }, win = {location: at, addEventListener: (_, fn) => heard.push(fn), removeEventListener() {}, history: {state: null, go() {}, pushState: write, replaceState: write}};
  const steps = createBackSteps(win, layer => stepped.push(layer), id => opened.push(id)); steps.listen(); assert.deepEqual(opened, ["en:SWSH7:215/203:holo"]);
  steps.update(1, "en:SWSH7:215/203:holo"); at.search = ""; at.hash = "#watchlist";
  const back = {type: "popstate", state: 0}; heard[0](back); assert.deepEqual(stepped, [0], "the card closes"); assert.equal(steps.owns(back), false);
  assert.equal(at.search + at.hash, "?conversation=1#watchlist", "with the chat that is open now");
});
