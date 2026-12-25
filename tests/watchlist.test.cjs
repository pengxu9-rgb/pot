"use strict";
// A shopper in Hong Kong watches a PSA 10 Japanese Charizard ex SAR (SV4a 349/190)
// and wants it at ¥150,000 or less. These are labeled synthetic listings; the last
// check is made by the real card-hub list, and targets are saved through the real
// personal-records service and read back through the real confirmation helper.
const test = require("node:test"), assert = require("node:assert/strict"), {randomUUID} = require("node:crypto");
const {memory, gate} = require("./helpers/ebay-memory.cjs");
const {withDeletionGuard, GATE} = require("../src/lib/pokemon/ebayDeletionStore.cjs");
const {KEY: HASH_KEY} = require("./helpers/ebay-memory.cjs");
const {createDurableState} = require("../src/lib/pokemon/googleState.cjs");
const {createPersonalService} = require("../src/lib/pokemon/personalRecords.cjs");
const {changePersonal, recordMatches} = require("../src/lib/pokemon/personalChange.cjs");
const {cardHubOffers} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {FALLBACK_RATES} = require("../src/lib/pokemon/usdRates.cjs");
const W = require("../src/lib/pokemon/watchlist.cjs");
const {cardId, clock, listing, candidate} = require("./comparisonQualitySamples.cjs");

const offers = [
  listing("snkr-152k", {source: "snkrdunk", price_minor: 152000, currency: "JPY"}),
  listing("snkr-171k", {source: "snkrdunk", price_minor: 171000, currency: "JPY"}),
  Object.assign(candidate("mercari-139k"), {price_minor: 139000}),
  listing("ebay-1035", {source: "ebay_us", price_minor: 103500, currency: "USD"}),
  listing("snkr-psa9", {source: "snkrdunk", price_minor: 62000, grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}}),
];
const charizard = {card_id: cardId, name: "Charizard ex", collector_number: "349/190", set_code: "SV4a"};
const mew = {card_id: "ja:SV2A:205/165:holo", name: "Mew ex", collector_number: "205/165", set_code: "SV2a"};
const bookmark = (card, savedAt) => ({id: randomUUID(), kind: "catalog_bookmark", card, savedAt, expiresAt: savedAt + 30 * 86400000});
function storage() {
  const data = new Map();
  return {getItem: k => data.has(k) ? data.get(k) : null, setItem: (k, v) => data.set(k, String(v)), data};
}

test("the last check keeps the cheapest exact match per currency, never another grade, and a listing to check only when nothing is exact", () => {
  const list = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"});
  const check = W.lastCheckFrom(list, cardId, clock);
  assert.deepEqual([...check.prices].sort((a, b) => a.currency.localeCompare(b.currency)), [
    {minor: 152000, currency: "JPY", platform: "SNKRDUNK", fee_minor: 157320},
    {minor: 103500, currency: "USD", platform: "eBay"},
  ]);
  // A listing that needs checking is not a price the shopper can count on: with no exact match it is kept, marked, and
  // never reaches a target (see the walkthrough test below).
  assert.equal(W.lastCheckFrom(cardHubOffers([offers[2]], {cardId, clock, requestedPsaGrade: "10"}), cardId, clock).prices[0].check, true);
  const earlier = [listing("snkr-seen-earlier", {source: "snkrdunk", price_minor: 152000, currency: "JPY", observed_at: "2026-11-02T23:20:00Z"})];
  const restored = W.lastCheckFrom(cardHubOffers(earlier, {cardId, clock, requestedPsaGrade: "10"}), cardId, clock);
  assert.equal(restored.at, Date.parse("2026-11-02T23:20:00Z"), "offers reopened later keep the time they were seen");
  const stale = [listing("snkr-stale", {source: "snkrdunk", price_minor: 152000, currency: "JPY", observed_at: "2026-11-02T00:00:00Z", fresh_until: "2026-11-02T01:00:00Z"})];
  assert.equal(W.lastCheckFrom(cardHubOffers(stale, {cardId, clock, requestedPsaGrade: "10"}), cardId, clock), null,
    "stale offers are not a last check");
});

test("a target is compared with the ask in its own currency: reached, still to go, or no offer in that currency", () => {
  const checks = {[cardId]: W.lastCheckFrom(cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"}), cardId, clock)};
  const alert = minor => ({id: randomUUID(), card_id: cardId, version: 0, updatedAt: clock, threshold_minor: minor, currency: "JPY",
    condition: {kind: "graded", description: null, grade_company: "PSA", grade: "10"}});
  const later = clock + 2 * 3600000;
  const [toGo] = W.watchRows({bookmarks: [bookmark(charizard, clock)], alerts: [alert(150000)], checks, clock: later});
  assert.equal(toGo.hit, false);
  assert.equal(toGo.shown.label, "¥152,000");
  assert.equal(toGo.status.text, "Target ¥150,000 · ¥2,000 to go");
  assert.equal(toGo.checked, "Checked 2 h ago");
  assert.equal(toGo.target.grade, "PSA 10");
  const [reached] = W.watchRows({bookmarks: [bookmark(charizard, clock)], alerts: [alert(155000)], checks, clock: later});
  assert.equal(reached.hit, true);
  assert.equal(reached.status.text, "Target ¥155,000 · reached");
  const hkd = {...alert(1200000), currency: "HKD"};
  const [none] = W.watchRows({bookmarks: [bookmark(charizard, clock)], alerts: [hkd], checks, clock: later});
  assert.equal(none.hit, false, "no exchange rate: a JPY ask never meets an HKD target");
  assert.match(none.status.text, /no HKD offer in your last check/);
});

test("cards that reached their target come first; cards never checked or without a target say so", () => {
  const checks = {[cardId]: W.lastCheckFrom(cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"}), cardId, clock)};
  const alerts = [{id: randomUUID(), card_id: cardId, version: 0, updatedAt: clock, threshold_minor: 160000, currency: "JPY", condition: {kind: "unspecified"}}];
  const rows = W.watchRows({bookmarks: [bookmark(mew, clock + 1000), bookmark(charizard, clock)], alerts, checks, clock});
  assert.deepEqual(rows.map(r => r.card.name), ["Charizard ex", "Mew ex"]);
  assert.equal(rows[1].status.text, "Set a target");
  assert.equal(rows[1].checked, null);
  assert.equal(rows[1].shown, null);
});

test("the browser record holds only listing facts, survives a reload, drops old or tampered entries, and never throws", () => {
  const s = storage();
  const check = W.lastCheckFrom(cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"}), cardId, clock);
  W.writeCheck(s, check, clock);
  assert.deepEqual(Object.keys(JSON.parse(s.data.get(W.KEY))[0]).sort(), ["at", "card_id", "prices"]);
  assert.deepEqual(W.readChecks(s, clock + 1000)[cardId], check);
  assert.deepEqual(W.readChecks(s, clock + 8 * 86400000), {}, "a week-old price is not shown");
  s.setItem(W.KEY, JSON.stringify([{...check, prices: [{minor: -1, currency: "JPY", platform: "SNKRDUNK"}]}, {card_id: "not a card", at: clock, prices: check.prices}]));
  assert.deepEqual(W.readChecks(s, clock), {});
  s.setItem(W.KEY, "{not json");
  assert.deepEqual(W.readChecks(s, clock), {});
  const blocked = {getItem() { throw Error("blocked"); }, setItem() { throw Error("blocked"); }};
  assert.deepEqual(W.readChecks(blocked, clock), {});
  assert.doesNotThrow(() => W.writeCheck(blocked, check, clock));
  for (let i = 0; i < 120; i++) W.writeCheck(s, {...check, card_id: `ja:SV4A:${i}/190:holo`, at: clock + i}, clock + 200);
  assert.equal(JSON.parse(s.data.get(W.KEY)).length, 100);
});

async function personal() {
  const NOW = clock;
  const state = memory(), queue = memory();
  if (!await queue.read(GATE)) await gate(queue, "open");
  const guarded = withDeletionGuard(state, {queue, hashKey: HASH_KEY, now: () => NOW});
  const durable = createDurableState({backend: guarded, now: () => NOW, config: {scope: "beta", bucket: "synthetic-state", namespace: "beta-v1", expiresAt: NOW + 86400000}});
  const session = await durable.createSession(), who = durable.ownerFor(session), ctx = {demoSession: session};
  const authenticate = async c => (await durable.validSession(c?.demoSession)) ? {id: "owner-local-demo:" + c.demoSession} : null;
  const service = createPersonalService({authenticate, store: durable.conversationStore, now: () => NOW,
    getCard: async id => ({card: {card_id: id, name: "Synthetic Charizard ex", language: "ja", set_code: "SV4A", collector_number: "349/190"}})});
  const names = {"alert-add": "alertAdd", "alert-update": "alertUpdate", "alert-list": "alertList"};
  return (operation, payload) => durable.run(who, null, () => service[names[operation]](ctx, payload));
}

test("a target saves through the real service, is confirmed on read-back, and can be changed", async () => {
  const api = await personal(), id = randomUUID();
  const payload = W.targetPayload({id, cardId, minor: 150000, currency: "JPY", grade: "10"});
  assert.equal(payload.market, "JP");
  const added = await changePersonal({api, operation: "alert-add", listOperation: "alert-list", payload,
    confirmed: records => records.some(r => recordMatches(r, {kind: "alert", ...payload}))});
  assert.equal(added.confirmed, true, added.error?.message);
  const saved = added.records.find(r => r.id === id);
  assert.equal(W.targetView(saved).grade, "PSA 10");
  const change = W.targetPayload({id, existing: saved, minor: 1000000, currency: "USD"});
  const updated = await changePersonal({api, operation: "alert-update", listOperation: "alert-list", payload: change,
    confirmed: records => records.some(r => recordMatches(r, {kind: "alert", ...change, card_id: cardId}))});
  assert.equal(updated.confirmed, true, updated.error?.message);
  const now = updated.records.find(r => r.id === id);
  assert.equal(now.currency, "USD");
  assert.equal(now.market, "US");
  assert.equal(W.targetView(now).label, "$10,000.00");
});

test("a target outside what the server keeps is refused before it is sent", () => {
  for (const bad of [{minor: 0, currency: "JPY"}, {minor: 100, currency: "KRW"}, {minor: 1.5, currency: "USD"}, {minor: 2e9, currency: "JPY"}])
    assert.throws(() => W.targetPayload({id: randomUUID(), cardId, grade: "10", ...bad}), /invalid_target/, JSON.stringify(bad));
  assert.deepEqual(W.gradeCondition(""), {kind: "unspecified", description: null, grade_company: null, grade: null});
});

// Live walkthrough (2026-12-08): real cards rarely have an exact match, so the last check stayed "Not checked yet".
test("a check with no exact match keeps the cheapest listing that needs checking, marked, and never as a reached target", () => {
  const check1 = Object.assign(candidate("mercari-check-a"), {price_minor: 41000, currency: "JPY"});
  const check2 = Object.assign(candidate("mercari-check-b"), {price_minor: 39000, currency: "JPY"});
  const list = cardHubOffers([check1, check2], {cardId, clock, requestedPsaGrade: "10"});
  assert.equal(list.exact.length, 0);
  const last = W.lastCheckFrom(list, cardId, clock);
  assert.deepEqual(JSON.parse(JSON.stringify(last.prices)), [{minor: 39000, currency: "JPY", platform: "Mercari JP", check: true}]);
  const store = new Map(), storage = {getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v)};
  const checks = W.writeCheck(storage, last, clock);
  assert.ok(checks[cardId], "a marked price is a valid stored check");
  const bookmark = {id: "b1", card: charizard, savedAt: 1};
  const alert = {id: "a1", version: 1, card_id: cardId, currency: "JPY", threshold_minor: 40000, condition: {kind: "unspecified"}};
  const [row] = W.watchRows({bookmarks: [bookmark], alerts: [alert], checks, clock});
  assert.equal(row.hit, false, "a listing that needs checking never reaches a target");
  assert.match(row.status.text, /a listing to check is under it/);
  assert.equal(row.shown.check, true);
  // An exact match, when there is one, is the only kind kept.
  const mixed = cardHubOffers([check2, listing("snkr-exact", {source: "snkrdunk", price_minor: 50000})], {cardId, clock, requestedPsaGrade: "10"});
  const exactOnly = W.lastCheckFrom(mixed, cardId, clock);
  assert.equal(exactOnly.prices.length, 1);assert.equal(exactOnly.prices[0].check, undefined);
  // A stored mark other than true is tampering and reads as no check.
  store.set(W.KEY, JSON.stringify([{...last, prices: [{...last.prices[0], check: "yes"}]}]));
  assert.deepEqual(W.readChecks(storage, clock), {});
});

test("a price the page itself won’t call the best is not the card’s last price", () => {
  // Re-check 2026-12-25: $600 beside two of $1,720 was kept, and a target of $1,000 read as reached.
  const at = (id, price_minor, extra = {}) => listing(id, {source: "shopify", url: `https://${id}.example/p`, price_minor, currency: "USD", ...extra}), last = offers => W.lastCheckFrom(cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", rates: FALLBACK_RATES}), cardId, clock)?.prices.map(p => [p.minor, !!p.check]);
  assert.deepEqual(last([at("low", 60000), at("a", 172000), at("b", 175000)]), [[172000, false]]);
  const lot = at("lot", 90000, {title: "Synthetic mystery pack Charizard ex SV4a 349/190"}); assert.deepEqual(last([lot, at("a", 172000)]), [[172000, false]]);
  assert.deepEqual(last([lot]), [[90000, true]], "the only one there is, as one to check");
  const doubtful = Object.assign(candidate("lot-check"), {price_minor: 90000, currency: "USD", title: "Synthetic mystery pack Charizard ex SV4a 349/190"}); assert.deepEqual(last([doubtful, Object.assign(candidate("fair-check"), {price_minor: 99000, currency: "USD"})]), [[99000, true]]);
  const list = cardHubOffers([at("low", 4700), at("a", 172000)], {cardId, clock, requestedPsaGrade: "10", rates: FALLBACK_RATES}); assert.equal(W.lastCheckFrom({...list, exact: list.exact.filter(r => r.id === "low")}, cardId, clock), null, "one much cheaper than the rest is never kept");
});

// Live walkthrough (2026-12-09): the hub row read ~¥103,397 (SNKRDUNK's price with its 3.5% fee), the Watchlist ¥99,900.
test('the last check keeps the ask for targets and the fee-included price the hub row shows beside it', () => {
  const now = Date.parse('2026-12-09T02:45:00Z'), at = new Date(now - 30000).toISOString();
  const row = {price: {minor: 99900, currency: 'JPY'}, estimate: {minor: 103397, currency: 'JPY'}, platform: 'SNKRDUNK', offer: {observed_at: at}, fresh: {stale: false}};
  const check = W.lastCheckFrom({exact: [], check: [row]}, 'ja:SV4A:349/190:holo', now);
  assert.deepEqual(check.prices, [{minor: 99900, currency: 'JPY', platform: 'SNKRDUNK', fee_minor: 103397, check: true}]);
  const store = new Map(), storage = {getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v)};
  W.writeCheck(storage, check, now);
  const [shown] = W.watchRows({bookmarks: [{id: 'b', card: {card_id: 'ja:SV4A:349/190:holo'}, savedAt: now}], checks: W.readChecks(storage, now), clock: now}).map(r => r.shown);
  assert.equal(shown.label, '¥99,900');assert.equal(shown.feeLabel, '~¥103,397 with fee');
  // A tampered fee is not a price.
  for (const fee_minor of ['103397', 99000, 1.5]) {
    storage.setItem(W.KEY, JSON.stringify([{...check, prices: [{...check.prices[0], fee_minor}]}]));
    assert.deepEqual(W.readChecks(storage, now), {}, String(fee_minor));
  }
});

// Walkthrough 3 (2026-12-09): the check was saved again a minute later; the Shopify rows had passed their buying window,
// so the Watchlist kept only SNKRDUNK ¥190,000 of a check that also found $277 on Shopify.
test("a later save of the same check keeps prices whose buying window closed minutes ago", () => {
  const seen = "2026-11-03T00:00:00Z", t0 = Date.parse(seen);
  const offers = [listing("snkr-190k", {source: "snkrdunk", price_minor: 190000, currency: "JPY", observed_at: seen, fresh_until: new Date(t0 + 2 * 3600000).toISOString()}),
    listing("shop-277", {source: "shopify", url: "https://kanto-breaks.example/p", price_minor: 27700, currency: "USD", observed_at: seen, fresh_until: new Date(t0 + 60000).toISOString()})];
  const later = t0 + 5 * 60000;
  const check = W.lastCheckFrom(cardHubOffers(offers, {cardId, clock: later, requestedPsaGrade: "10"}), cardId, later);
  assert.deepEqual(check.prices.map(p => p.currency).sort(), ["JPY", "USD"]);
  assert.equal(check.at, t0, "dated by when the prices were seen");
  // An hour on, a stale price is no longer this check.
  const hour = t0 + 3600000;
  assert.deepEqual(W.lastCheckFrom(cardHubOffers(offers, {cardId, clock: hour, requestedPsaGrade: "10"}), cardId, hour).prices.map(p => p.currency), ["JPY"]);
});
