"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {cardHubOffers, buyRoutes, hubQuotable, unquotedReason} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {fromEuro} = require("../src/lib/pokemon/usdRates.cjs");
const {cardId, clock, listing, candidate} = require("./comparisonQualitySamples.cjs");
const {readiness} = require("./sourceReadinessSamples.cjs");

// A shopper asks for a PSA 10 Japanese Charizard ex SAR (SV4a 349/190). These are labeled synthetic listings shaped like
// what the four channels return for that card. One dollar is 150 yen here.
const rates = fromEuro("2026-11-02", {EUR: 1, USD: 1, JPY: 150, HKD: 7.8});
const snkr = listing("snkr-152k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/1?slide=right", price_minor: 152000, currency: "JPY"});
const snkrHigh = listing("snkr-171k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/2", price_minor: 171000, currency: "JPY"});
const mercariCheck = Object.assign(candidate("mercari-139k"), {price_minor: 139000});
const shopify = listing("shop-1049", {source: "shopify", url: "https://kanto-breaks.example/products/charizard", price_minor: 104900, currency: "USD"});
const ebay = listing("ebay-1035", {source: "ebay_us", url: "https://www.ebay.com/itm/1", price_minor: 103500, currency: "USD"});
const psa9 = listing("snkr-psa9", {source: "snkrdunk", price_minor: 62000, grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}});
const raw = (id, price_minor, extra = {}) => listing(id, {source: "ebay_us", price_minor, currency: "USD", grade: {kind: "raw", company: null, value: null}, ...extra});
const usd = (id, price_minor, extra = {}) => listing(id, {source: "ebay_us", url: `https://www.ebay.com/itm/${id}`, price_minor, currency: "USD", ...extra});
const snkrAt = (id, price_minor) => listing(id, {source: "snkrdunk", url: "https://snkrdunk.com/apparels/" + id, price_minor, currency: "JPY"});
const offers = [snkrHigh, ebay, mercariCheck, psa9, shopify, snkr];
const quotable = offer => offer.source === "snkrdunk" || offer.source === "mercari";
const read = (list, options = {}) => cardHubOffers(list, {cardId, clock, requestedPsaGrade: "10", quotable, rates, ...options});
const ids = rows => rows.map(r => r.id), by = (r, id) => [...r.list, ...r.aside].find(x => x.id === id);

test("one list for every shop, cheapest first in US dollars; another grade is set aside with its reason", () => {
  const r = read(offers);
  // ¥139,000 = $927; $1,035; $1,049; ¥152,000 with the 3.5% fee = ¥157,320 = $1,049 and a bit less; ¥171,000 = $1,180.
  assert.deepEqual(ids(r.list), ["mercari-139k", "ebay-1035", "snkr-152k", "shop-1049", "snkr-171k"]);
  assert.deepEqual(ids(r.aside), ["snkr-psa9"]);
  assert.equal(by(r, "snkr-psa9").match.text, "PSA 9 copy; you’re looking at PSA 10");
  assert.equal(new Set(ids([...r.list, ...r.aside])).size, r.total, "each listing is on the page once"); assert.equal(r.total, 6);
  assert.deepEqual([by(r, "snkr-152k").usd, by(r, "ebay-1035").usd], [{minor: 104880, about: true, label: "about $1,049"}, {minor: 103500, about: false, label: "$1,035.00"}]);
  assert.equal(r.converted, true); assert.equal(read([ebay, shopify]).converted, false);
});

test("a price in a currency Pot has no rate for comes last, and is never the best", () => {
  const odd = listing("odd", {price_minor: 100, currency: "SEK"}), r = read([odd, ebay]);
  assert.deepEqual(ids(r.list), ["ebay-1035", "odd"]); assert.equal(by(r, "odd").usd, null); assert.equal(r.best.row.id, "ebay-1035");
  assert.equal(read([odd]).best, null); assert.equal(read([snkr], {rates: undefined}).best, null, "no rates at all: the list still stands");
  assert.deepEqual(ids(read(offers, {rates: undefined}).list), ["ebay-1035", "shop-1049", "mercari-139k", "snkr-152k", "snkr-171k"]);
});

test("the best offer is the cheapest whose seller names this printing and the grade asked for", () => {
  const r = read(offers);
  assert.equal(r.best.row.id, "ebay-1035", "¥139,000 on Mercari is cheaper, but its listing doesn’t name the card well enough");
  assert.deepEqual([r.best.named, r.best.unsure, r.asked], [true, 1, "PSA 10"]);
  assert.equal(read([mercariCheck]).best, null);
  // Its title settles it: the card's own number and set in the seller's words.
  const named = {...mercariCheck, title: "リザードンex SV4a 349/190 PSA10 シャイニートレジャーex"};
  const card = {card_id: cardId, language: "ja", name: "リザードンex", set_code: "SV4a", set_name: "Shiny Treasure ex", collector_number: "349/190", finish: "holo"};
  assert.equal(read([named, ebay], {card}).best.row.id, "mercari-139k"); assert.equal(read([named, ebay], {card}).best.unsure, 0);
});

test("a copy with no grade named is the best only when nobody names the grade, and the page is told", () => {
  const unnamed = usd("unnamed", 60000, {grade: {kind: "unknown", company: null, value: null}});
  const both = read([unnamed, ebay]); assert.equal(both.best.row.id, "ebay-1035"); assert.equal(both.best.named, true);
  const alone = read([unnamed]); assert.equal(alone.best.row.id, "unnamed"); assert.equal(alone.best.named, false);
  const any = read([unnamed, ebay, psa9], {requestedPsaGrade: ""}); assert.equal(any.best.named, true); assert.equal(any.asked, "");
});

test("asked for ungraded: slabs are set aside, and a seller naming no grade counts as ungraded", () => {
  const unnamed = usd("unnamed", 17254, {grade: {kind: "unknown", company: null, value: null}});
  const r = read([raw("raw", 30000), unnamed, ebay, psa9], {requestedPsaGrade: "", ungraded: true});
  assert.deepEqual(ids(r.list), ["unnamed", "raw"]); assert.deepEqual(ids(r.aside).sort(), ["ebay-1035", "snkr-psa9"]);
  assert.equal(by(r, "ebay-1035").match.text, "PSA 10 copy; you’re looking at ungraded ones");
  assert.deepEqual([r.asked, r.best.row.id, r.best.named], ["Ungraded", "unnamed", true]);
});

test("an ask at half the others or less is set aside, whatever currency the others ask in", () => {
  // Live 2026-12-25: two shops asked $47 for an Umbreon SNKRDUNK's sellers asked ¥80,000 for, and neither was marked.
  const r = read([usd("cheap-1", 4700), usd("cheap-2", 4700), snkr, snkrHigh, listing("mercari-150k", {price_minor: 150000})]);
  assert.deepEqual(ids(r.aside), ["cheap-1", "cheap-2"]); assert.equal(by(r, "cheap-1").farBelow.text, "Far below the other 4 asks · check it’s genuine and the same card");
  assert.equal(r.best.row.id, "mercari-150k");
  assert.deepEqual(read([usd("cheap", 4700), snkr]).aside, [], "one other ask is no market");
});

test("an ask at half of what the card sells for, or less, is set aside even with nothing to compare it to", () => {
  const cheap = usd("cheap", 4700), sold = {"PSA 10": 100000}, r = read([cheap, usd("fair", 60000)], {sold});
  assert.deepEqual(ids(r.aside), ["cheap"]); assert.equal(by(r, "cheap").farBelow.text, "Far below what PSA 10 copies sell for ($1,000) · check it’s genuine and the same card");
  assert.deepEqual(ids(read([cheap]).aside), [], "without sold prices nothing says so");
  // The sold price is this grade's: a copy naming no grade isn't held to a slab's.
  const unnamed = usd("unnamed", 4700, {grade: {kind: "unknown", company: null, value: null}});
  assert.deepEqual(read([unnamed], {sold}).aside, []);
  assert.deepEqual(ids(read([unnamed], {sold: {Ungraded: 100000}, ungraded: true, requestedPsaGrade: ""}).aside), ["unnamed"]);
  // With no grade picked each copy still has its own grade's price (review 2026-12-25: $47 was "Best offer" beside "Sold for $1,000").
  const any = read([cheap, usd("fair", 60000), raw("raw", 30000)], {sold: {...sold, Ungraded: 50000}, requestedPsaGrade: ""});
  assert.deepEqual([ids(any.aside), any.best.row.id], [["cheap"], "raw"]);
});

test("where Pot knows what it sells for, a fair ask stays however much the others ask", () => {
  // Review 2026-12-25: a $1,200 copy of a card that sells for $1,250 was set aside under one shop's three dear ones.
  const dear = [250000, 260000, 270000].map((price, i) => usd("dear-" + i, price)), r = read([usd("fair", 120000), ...dear], {sold: {"PSA 10": 125000}});
  assert.deepEqual([r.aside, r.best.row.id, r.best.unsure], [[], "fair", 0]);
});

test("three listings of one seller are one opinion of the price", () => {
  const seller = {...usd("x", 1).seller, id: "one-shop"}, same = [250000, 260000, 270000].map((price, i) => usd("same-" + i, price, {seller}));
  assert.deepEqual(read([usd("low", 120000), ...same]).aside, []);
  assert.deepEqual(ids(read([usd("low", 120000), ...same, usd("b", 260000), usd("c", 260000)]).aside), ["low"]);
});

test("a yen ask is held to yen ones: prices in Japan are often well under those abroad", () => {
  const abroad = [16500, 17000, 17500, 18000].map((price, i) => usd("us-" + i, price)), japan = snkrAt("japan", 12000), r = read([japan, ...abroad]);
  assert.deepEqual([r.aside, r.best.row.id, by(r, "japan").quotable, by(r, "japan").doubt], [[], "japan", true, ""]);
  const others = [30000, 31000, 32000].map((price, i) => snkrAt("jp-" + i, price)); assert.deepEqual(ids(read([japan, ...others, ...abroad]).aside), ["japan"]);
  assert.match(by(read([snkrAt("fake", 3000), ...abroad]), "fake").doubt, /^Much cheaper than the other 4 asks/, "a sixth of them is no market gap");
});

test("one much cheaper than the few others there are stays in the list, never as the best offer", () => {
  const few = read([usd("low", 60000), usd("a", 172000), usd("b", 175000)]);
  assert.deepEqual([ids(few.list), few.best.row.id, few.best.unsure], [["low", "a", "b"], "a", 1]); assert.equal(by(few, "low").doubt, "Much cheaper than the other 2 asks · check it’s genuine and the same card");
  const one = read([usd("low", 4700), usd("a", 172000)]); assert.equal(one.best.row.id, "a"); assert.equal(by(one, "low").doubt, "Much cheaper than the other ask · check it’s genuine and the same card");
  assert.equal(read([usd("low", 80000), usd("a", 172000)]).best.row.id, "low", "one dear ask says little");
  // Copies naming no grade say nothing about a PSA 10's price.
  const unnamed = [55000, 58000, 60000, 64000].map((price, i) => usd("unnamed-" + i, price, {grade: {kind: "unknown", company: null, value: null}}));
  assert.equal(read([usd("low", 60000), usd("a", 172000), usd("b", 175000), ...unnamed]).best.row.id, "a");
});

test("eBay listings matched by title are held to each other", () => {
  const title = (id, price) => { const o = usd(id, price, {ebay_title_match: true}); delete o.identity_evidence; o.identity_status = "unverified_candidate"; return o; };
  const r = read([title("cheap", 4900), ...[170000, 172000, 175000, 179000].map((price, i) => title("e" + i, price))]);
  assert.deepEqual([ids(r.aside), r.best.row.id], [["cheap"], "e0"]);
});

test("a price of $0 is no price", () => {
  const r = read([usd("free", 0), usd("a", 172000), usd("b", 175000)]);
  assert.deepEqual([ids(r.aside), r.best.row.id, by(r, "free").farBelow.text], [["free"], "a", "Its price says $0, which can’t be right"]);
  assert.deepEqual(ways(by(r, "free")), [["link", "See it on eBay"]]);
});

test("a printing that shares its set and number is the best only when its seller says which one it is", () => {
  const card = (card_id, name, set_code, set_name, collector_number, language) => ({card_id, language, name, set_code, set_name, collector_number, finish: "holo"});
  const plain = (id, title, price) => ({...usd(id, price), title, card_id: undefined, identity_evidence: undefined, identity_status: "unverified_candidate"});
  const mirror = card("ja:SV2a:025/165:reverse_masterball", "ピカチュウ", "SV2a", "ポケモンカード151", "025/165", "ja");
  const r = read([plain("plain", "Pikachu 025/165 SV2a Japanese PSA 10", 100000), plain("mirror", "Pikachu 025/165 SV2a Master Ball Mirror Japanese PSA 10", 160000)], {card: mirror, cardId: mirror.card_id});
  assert.deepEqual([r.best.row.id, r.best.unsure, by(r, "plain").doubt], ["mirror", 1, "The seller’s title doesn’t say it’s the Master Ball mirror · look at the photo"]);
  const first = card("en:BASE1:4/102:holo_1st_edition", "Charizard", "BASE1", "Base Set", "4/102", "en");
  const c = read([plain("any", "Charizard 4/102 Base Set Holo PSA 10", 2500000), plain("first", "Charizard 4/102 Base Set 1st Edition Holo PSA 10", 4000000)], {card: first, cardId: first.card_id});
  assert.deepEqual([c.best.row.id, by(c, "any").doubt], ["first", "The seller’s title doesn’t say it’s 1st Edition · look at the photo"]);
  const common = {...first, card_id: "en:BASE1:4/102:holo"}; assert.equal(by(read([plain("any", "Charizard 4/102 Base Set Holo PSA 10", 2500000)], {card: common, cardId: common.card_id}), "any").doubt, "", "an ordinary printing needs no word for it");
});

test("one its shop may no longer have is never the best offer", () => {
  const r = read([usd("maybe", 100000, {availability: "unknown", listing_status: "unknown"}), usd("a", 172000)]);
  assert.deepEqual([r.best.row.id, by(r, "maybe").doubt], ["a", "The shop doesn’t say whether it’s still for sale"]);
});

test("with no grade asked for, a copy is held only to asks in its own grade", () => {
  const slabs = [100000, 110000, 120000].map((price, i) => usd("slab-" + i, price));
  assert.deepEqual(read([...slabs, raw("raw", 20000)], {requestedPsaGrade: ""}).aside, []);
  assert.deepEqual(ids(read([...slabs, usd("slab-cheap", 20000)], {requestedPsaGrade: ""}).aside), ["slab-cheap"]);
});

test("a limit counts in its own currency, and in dollars for a shop that asks in another", () => {
  const over = (budget, list = offers) => ids(read(list, {budget}).list.filter(r => r.overBudget));
  assert.deepEqual(over({minor: 104000, currency: "USD"}), ["snkr-152k", "shop-1049", "snkr-171k"]);
  assert.deepEqual(over({minor: 155000, currency: "JPY"}), ["ebay-1035", "snkr-152k", "shop-1049", "snkr-171k"], "SNKRDUNK’s fee counts, and ¥155,000 is $1,033");
  assert.deepEqual(over({minor: 500000, currency: "HKD"}, [ebay]), ["ebay-1035"], "HK$5,000 is $641"); assert.deepEqual(over({minor: 100, currency: "SEK"}, [ebay]), [], "no rate, no claim");
  assert.deepEqual(over(null), []);
});

test("each row names its shop, its freshness and SNKRDUNK's fee", () => {
  const r = read(offers), row = by(r, "snkr-152k");
  assert.equal(row.platform, "SNKRDUNK"); assert.equal(row.fresh.label, "Checked just now"); assert.equal(row.price.label, "¥152,000");
  assert.equal(row.estimate.label, "¥157,320"); assert.match(row.estimate.note, /delivery is priced in the quote/);
  assert.equal(row.estimate.siteNote, "About ¥157,320 with SNKRDUNK’s 3.5% fee (¥5,320), as in the list");
  assert.match(row.match.text, /^Matches /); assert.equal(by(r, "mercari-139k").match.tone, "check"); assert.deepEqual([row.grade, by(r, "snkr-psa9").grade], ["PSA 10", "PSA 9"]);
  assert.equal(by(read(offers, {clock: clock + 3 * 3600000}), "snkr-152k").fresh.stale, true);
});

test("the list never edits the offers it is given", () => {
  const before = JSON.stringify(offers); read(offers); assert.equal(JSON.stringify(offers), before);
});

// How to buy one offer, by where the shopper is: every way, the best one first.
const ways = (row, options) => buyRoutes(row, {storeCheckout: true, country: "HK", ...options}).map(route => [route.kind, route.label]);
test("SNKRDUNK and Mercari go through Buy&Ship where it delivers, and are bought directly inside Japan", () => {
  const r = read(offers), snkrdunk = by(r, "snkr-152k"), mercari = by(r, "mercari-139k");
  for (const country of ["HK", "US"]) assert.deepEqual(ways(snkrdunk, {country}), [["forwarder", "Buy&Ship buys it for me"], ["link", "See it on SNKRDUNK"]]);
  for (const country of ["KR", "SG", "GB"]) assert.deepEqual(ways(snkrdunk, {country}), [["link", "See it on SNKRDUNK"]], country + ": Buy&Ship doesn’t deliver there");
  assert.deepEqual(ways(snkrdunk, {country: "JP"}), [["link", "Buy for ¥152,000"]], "the shop’s own price, in its own currency");
  assert.deepEqual(ways(mercari, {country: "JP"}), [["link", "Buy for ¥139,000"]]);
  assert.match(buyRoutes(mercari, {country: "HK"})[1].note, /sells inside Japan only/);
  assert.deepEqual(ways(by(read(offers, {quotable: () => false}), "snkr-152k")), [["link", "See it on SNKRDUNK"]], "no exact price to be had now");
});

test("a shop on Shopify opens its checkout where it gave a link; eBay and the rest open the listing", () => {
  const linked = {...shopify, shopify_catalog: {checkout_url: "https://kanto-breaks.example/cart/1:1"}};
  assert.deepEqual(ways(read([linked]).list[0]), [["store", "Buy for $1,049.00"]]);
  assert.deepEqual(ways(read([linked]).list[0], {storeCheckout: false}), [["link", "Buy for $1,049.00"]], "buying from Shopify is off");
  assert.deepEqual(ways(read([shopify]).list[0]), [["link", "Buy for $1,049.00"]]);
  assert.match(buyRoutes(read([shopify]).list[0], {storeCheckout: true})[0].note, /the shop’s own site/);
  assert.deepEqual(ways(read([ebay]).list[0]), [["link", "Buy for $1,035.00"]]);
  assert.deepEqual(ways(read([{...ebay, price_minor: null}]).list[0]), [["link", "Buy on eBay"]]);
  assert.deepEqual(ways(read([{...ebay, url: "javascript:alert(1)"}]).aside[0]), [], "only a web address is ever opened");
  assert.deepEqual(ways({...read([ebay]).list[0], offer: {...ebay, url: "http://www.ebay.com/itm/1"}}), []);
});

test("one set aside, sold or far below the rest is only ever shown where it is listed", () => {
  const linked = {...shopify, offer_id: "far", price_minor: 9000, shopify_catalog: {checkout_url: "https://kanto-breaks.example/cart/1:1"}};
  const sold = listing("sold", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/5", availability: "sold_out", listing_status: "sold_out"});
  const r = read([linked, ebay, snkr, snkrHigh, psa9, sold]);
  assert.deepEqual(ids(r.aside).sort(), ["far", "snkr-psa9", "sold"]);
  for (const [id, name] of [["far", "Shopify"], ["snkr-psa9", "SNKRDUNK"], ["sold", "SNKRDUNK"]]) for (const country of ["HK", "JP"])
    assert.deepEqual(ways(by(r, id), {country}), [["link", "See it on " + name]], id);
});

// Live walkthrough (2026-12-08): the quote route, and the reason an offer has no quote.
const enabled = () => ({mode: "on_demand_research", source_readiness: readiness().map(r => r.source === "ebay_us" ? r :
  {...r, status: "enabled", method: "crawl", listing_read_enabled: true, blocker: null, photo_display: "authorized_only"})});

test("the Buy&Ship route reads the offer and the session, never whether a request is running", () => {
  const session = {sandboxReview: true, ready: true, research: enabled(), cardId, clock};
  assert.equal(hubQuotable(snkr, session), true);
  assert.equal(hubQuotable(snkr, {...session, pending: "handoff", busy: true}), true, "a running quote keeps its route");
  assert.equal(hubQuotable(snkr, {...session, ready: false}), false);
  assert.equal(hubQuotable(snkr, {...session, sandboxReview: false}), false);
  assert.equal(hubQuotable(snkr, {...session, research: {mode: "on_demand_research"}}), false, "a source not reported as read is never quoted");
  const stale = listing("snkr-stale", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/9", fresh_until: "2026-11-02T23:59:59Z"});
  assert.equal(hubQuotable(stale, session), false, "a listing whose check has gone stale is not quoted");
  assert.equal(hubQuotable(shopify, session), false);
});

test("an unquoted SNKRDUNK or Mercari offer says why; a quoted one and other shops say nothing", () => {
  const stale = listing("snkr-stale", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/9", fresh_until: "2026-11-02T23:59:59Z"});
  const r = read([...offers, stale], {quotable: offer => offer.offer_id === "snkr-152k"});
  assert.equal(unquotedReason(by(r, "snkr-152k")), null);
  assert.match(unquotedReason(by(r, "mercari-139k")), /only about listings it can match to your card, and this one needs a check \(.+\)/);
  assert.match(unquotedReason(by(r, "snkr-psa9")), /isn’t the printing or grade you asked for/);
  assert.match(unquotedReason(by(r, "snkr-stale")), /checked too long ago\. Check prices again/);
  assert.equal(unquotedReason(by(r, "shop-1049")), null); assert.equal(unquotedReason(by(r, "ebay-1035")), null);
  assert.match(unquotedReason(by(read(offers, {quotable: () => false}), "snkr-152k")), /can’t be asked about this listing right now/);
});
