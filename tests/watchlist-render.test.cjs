"use strict";
// The Watchlist as a shopper sees it: labeled synthetic saved cards, targets read
// from the (faked or real) personal-records API, last checks from browser storage.
const test = require("node:test"), assert = require("node:assert/strict"), {randomUUID} = require("node:crypto");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {memory, gate, KEY: HASH_KEY} = require("./helpers/ebay-memory.cjs");
const {withDeletionGuard, GATE} = require("../src/lib/pokemon/ebayDeletionStore.cjs");
const {createDurableState} = require("../src/lib/pokemon/googleState.cjs");
const {createPersonalService} = require("../src/lib/pokemon/personalRecords.cjs");
const {cardHubOffers} = require("../src/lib/pokemon/cardHubOffers.cjs");
const W = require("../src/lib/pokemon/watchlist.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");

const charizard = {card_id: cardId, name: "Charizard ex", collector_number: "349/190", set_code: "SV4a"};
const mew = {card_id: "ja:SV2A:205/165:holo", name: "Mew ex", collector_number: "205/165", set_code: "SV2a"};
const bookmark = (card, savedAt) => ({id: randomUUID(), kind: "catalog_bookmark", card, savedAt, expiresAt: savedAt + 30 * 86400000});
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;|&#39;/g, "'");
function storage() { const d = new Map(); return {getItem: k => d.get(k) ?? null, setItem: (k, v) => d.set(k, String(v))}; }
const flush = () => new Promise(r => setImmediate(r));
const graded = {kind: "graded", description: null, grade_company: "PSA", grade: "10"};

function withCheck() {
  const s = storage();
  const list = cardHubOffers([listing("snkr-152k", {source: "snkrdunk", price_minor: 152000, currency: "JPY"})], {cardId, clock, requestedPsaGrade: "10"});
  W.writeCheck(s, W.lastCheckFrom(list, cardId, clock), clock);
  return s;
}
function fakeApi(alerts) {
  const calls = [];
  return {calls, pokemonApi: async (operation, payload) => { calls.push([operation, payload]);
    if (operation === "alert-remove") { alerts = alerts.filter(a => a.id !== payload.id); return {removed: true}; }
    if (operation === "alert-list") return alerts; throw Error("unexpected " + operation); }};
}
async function mount(props, api) {
  const removed = [], checked = [];
  const h = harness("Watchlist.tsx", {bookmarks: [], canMutate: true, grade: "10", defaultCurrency: "JPY", art: () => null,
    onCheck: c => checked.push(c.card_id), onRemove: c => removed.push(c.card_id), clock: clock + 3600000, api: api.pokemonApi, ...props});
  await flush(); h.update({});
  return {h, removed, checked};
}

test("a card whose last check met its target is called out first, with the price, platform and a nudge to check again", async () => {
  const api = fakeApi([{id: randomUUID(), card_id: cardId, version: 0, updatedAt: clock, currency: "JPY", threshold_minor: 155000, condition: graded}]);
  const {h, checked} = await mount({bookmarks: [bookmark(mew, clock + 5), bookmark(charizard, clock)], storage: withCheck()}, api);
  const page = text(h.html);
  assert.match(page, /2 cards/);
  assert.match(page, /Charizard ex · PSA 10 reached your target ¥152,000 on SNKRDUNK at your last check\. Your target is ¥155,000\./);
  assert.match(page, /Target ¥155,000 · reached/);
  assert.match(page, /Checked 1 h ago/);
  assert.match(page, /Mew ex .*Set a target .*Not checked yet/);
  assert.match(page, /doesn’t check prices in the background yet/);
  assert.ok(page.indexOf("Charizard ex 349/190") < page.indexOf("Mew ex 205/165"), "the card that reached its target is listed first");
  h.find(n => n.type === "button" && n.props.className === "primary")[0].props.onClick();
  assert.deepEqual(checked, [cardId]);
});

test("unwatching a card drops its target on the server before the card leaves the list", async () => {
  const target = {id: randomUUID(), card_id: cardId, version: 2, updatedAt: clock, currency: "JPY", threshold_minor: 150000, condition: graded};
  const api = fakeApi([target]);
  const {h, removed} = await mount({bookmarks: [bookmark(charizard, clock)], storage: withCheck()}, api);
  await h.find(n => n.type === "button" && /Stop watching Charizard ex/.test(n.props["aria-label"] || ""))[0].props.onClick();
  await flush();
  assert.deepEqual(api.calls.map(c => c[0]), ["alert-list", "alert-remove", "alert-list"]);
  assert.equal(JSON.stringify(api.calls[1][1]), JSON.stringify({id: target.id, version: 2}));
  assert.deepEqual(removed, [cardId]);
});

test("no saved cards shows how to start watching; unreadable targets say so without hiding the cards", async () => {
  const empty = await mount({bookmarks: []}, fakeApi([]));
  assert.match(text(empty.h.html), /Nothing watched yet/);
  const broken = await mount({bookmarks: [bookmark(charizard, clock)], storage: storage()}, {pokemonApi: async () => { throw Error("down"); }});
  const page = text(broken.h.html);
  assert.match(page, /Your targets could not be read/);
  assert.match(page, /Charizard ex/);
});

test("the target form saves through the real personal-records service and confirms what it reads back", async () => {
  const state = memory(), queue = memory();
  if (!await queue.read(GATE)) await gate(queue, "open");
  const guarded = withDeletionGuard(state, {queue, hashKey: HASH_KEY, now: () => clock});
  const durable = createDurableState({backend: guarded, now: () => clock, config: {scope: "beta", bucket: "synthetic-state", namespace: "beta-v1", expiresAt: clock + 86400000}});
  const session = await durable.createSession(), who = durable.ownerFor(session), ctx = {demoSession: session};
  const service = createPersonalService({authenticate: async c => (await durable.validSession(c?.demoSession)) ? {id: "owner-local-demo:" + c.demoSession} : null,
    store: durable.conversationStore, now: () => clock,
    getCard: async id => ({card: {card_id: id, name: "Synthetic Charizard ex", language: "ja", set_code: "SV4A", collector_number: "349/190"}})});
  const names = {"alert-add": "alertAdd", "alert-update": "alertUpdate", "alert-list": "alertList"};
  const pokemonApi = (operation, payload) => durable.run(who, null, () => service[names[operation]](ctx, payload));
  const first = await pokemonApi("alert-add", W.targetPayload({id: randomUUID(), cardId, minor: 160000, currency: "JPY", grade: "10"}));
  const [row] = W.watchRows({bookmarks: [bookmark(charizard, clock)], alerts: [first], checks: {}, clock});
  let done;
  const form = harness("Watchlist.tsx", {api: pokemonApi, row, grade: "10", defaultCurrency: "JPY", onDone: (records, error) => { done = {records, error}; }},
    {}, {exportName: "TargetForm"});
  assert.match(text(form.html), /Compared with each seller’s asking price in JPY/);
  form.find(n => n.type === "input" && n.props.inputMode === "decimal")[0].props.onChange({target: {value: "150000"}});
  form.update({});
  await form.find(n => n.type === "form")[0].props.onSubmit({preventDefault() {}});
  assert.equal(done.error, null);
  const saved = done.records.find(r => r.id === first.id);
  assert.equal(saved.threshold_minor, 150000);
  assert.equal(saved.version, 1);
  assert.equal(saved.market, "JP");
});

// Live check (2026-12-09): the page said "Nothing watched yet" for 3 to 6 seconds before three saved cards arrived,
// and the "Also" line gave SNKRDUNK's bare price while the hub row and the card's main price include its fee.
test("the Watchlist says it is reading until the saved cards arrive, and never calls a list it couldn't read empty", async () => {
  const api = fakeApi([]);
  let page = text((await mount({loading: true}, api)).h.html);
  assert.match(page, /Reading your Watchlist…/); assert.doesNotMatch(page, /Nothing watched yet/);
  page = text((await mount({unread: true}, api)).h.html);
  assert.match(page, /Your Watchlist could not be read\. Reload the page to try again\./); assert.doesNotMatch(page, /Nothing watched yet/);
  assert.match(text((await mount({}, api)).h.html), /Nothing watched yet/);
  // Cards already here are shown, whatever the flag says.
  assert.match(text((await mount({loading: true, bookmarks: [bookmark(charizard, clock)]}, api)).h.html), /1 card/);
});

test("the Also line gives SNKRDUNK's fee-included price beside its ask, as the main price does", async () => {
  const s = storage();
  const list = cardHubOffers([listing("snkr-152k", {source: "snkrdunk", price_minor: 152000, currency: "JPY"}),
    listing("shop-1049", {source: "shopify", url: "https://kanto-breaks.example/products/charizard", price_minor: 104900, currency: "USD"})], {cardId, clock, requestedPsaGrade: "10"});
  W.writeCheck(s, W.lastCheckFrom(list, cardId, clock), clock);
  const api = fakeApi([{id: randomUUID(), card_id: cardId, version: 0, updatedAt: clock, currency: "USD", threshold_minor: 90000, condition: graded}]);
  const page = text((await mount({bookmarks: [bookmark(charizard, clock)], storage: s}, api)).h.html);
  assert.match(page, /\$1,049\.00 Shopify/);
  assert.match(page, /Also ¥152,000 \(~¥157,320 with fee\) on SNKRDUNK\./);
});

test("the shopper passes whether the saved cards have arrived, set only when a bookmark list is read", () => {
  const fs = require("node:fs"), path = require("node:path"), dir = path.resolve(__dirname, "../src/components/creator/pokemon/shopper");
  const page = fs.readFileSync(path.join(dir, "MobileAgent.tsx"), "utf8"), hook = fs.readFileSync(path.join(dir, "useMobileAgent.ts"), "utf8");
  assert.match(page, /<Watchlist [^>]*loading=\{!a\.bookmarksLoaded&&!a\.error\} unread=\{!a\.bookmarksLoaded&&!!a\.error\}/);
  assert.equal((hook.match(/setBookmarksLoaded\(true\)/g) || []).length, 2);
  assert.match(hook, /setBookmarks\(saved\);setBookmarksLoaded\(true\);/);
});

// Walkthrough 3 (2026-12-09): every row said "Set a target" for a moment before the alert list arrived.
test("while targets are being read, rows say so instead of asking for a target", async () => {
  let answer;
  const api = {pokemonApi: operation => { assert.equal(operation, "alert-list"); return new Promise(r => { answer = r; }); }};
  const h = harness("Watchlist.tsx", {bookmarks: [bookmark(mew, clock)], canMutate: true, grade: "10", defaultCurrency: "JPY", art: () => null,
    onCheck: () => {}, onRemove: () => {}, clock: clock + 3600000, api: api.pokemonApi, storage: storage()});
  await flush(); h.update({});
  let page = text(h.html);
  assert.match(page, /Mew ex .*Reading your target…/);
  assert.doesNotMatch(page, /Set a target/);
  answer([]); await flush(); h.update({});
  page = text(h.html);
  assert.match(page, /Mew ex .*Set a target/);
  assert.doesNotMatch(page, /Reading your target/);
});
