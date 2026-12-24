"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {cardHubOffers, hubHeadline, buyRoute} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {cardId, clock, listing, candidate} = require("./comparisonQualitySamples.cjs");

// A shopper asks for a PSA 10 Japanese Charizard ex SAR (SV4a 349/190) around
// $1,000, shipped to Hong Kong. These are labeled synthetic listings shaped like
// what the four channels return for that card.
const snkr = listing("snkr-152k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/1?slide=right", price_minor: 152000, currency: "JPY"});
const snkrHigh = listing("snkr-171k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/2", price_minor: 171000, currency: "JPY"});
const mercariCheck = Object.assign(candidate("mercari-139k"), {price_minor: 139000});
const shopify = listing("shop-1049", {source: "shopify", url: "https://kanto-breaks.example/products/charizard", price_minor: 104900, currency: "USD"});
const ebay = listing("ebay-1035", {source: "ebay_us", url: "https://www.ebay.com/itm/1", price_minor: 103500, currency: "USD"});
const psa9 = listing("snkr-psa9", {source: "snkrdunk", price_minor: 62000, grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}});
const offers = [snkrHigh, ebay, mercariCheck, psa9, shopify, snkr];
const quotable = offer => offer.source === "snkrdunk" || offer.source === "mercari";

test("one list across platforms: exact matches first, then ones to check, then other grades, each with one reason", () => {
  const r = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable});
  assert.deepEqual(r.exact.map(x => x.id), ["snkr-152k", "snkr-171k", "ebay-1035", "shop-1049"]);
  assert.deepEqual(r.check.map(x => x.id), ["mercari-139k"]);
  assert.deepEqual(r.other.map(x => x.id), ["snkr-psa9"]);
  assert.match(r.other[0].match.text, /differs from the requested PSA grade/);
  assert.equal(r.total, 6);
  const ids = [...r.exact, ...r.check, ...r.other].map(x => x.id);
  assert.equal(new Set(ids).size, ids.length, "a listing never sits in two groups");
});

test("prices are ranked within one currency only, the budget's currency first, never across an unstated exchange rate", () => {
  const usd = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable, budget: {minor: 100000, currency: "USD"}});
  assert.deepEqual(usd.currencies, ["USD", "JPY"]);
  assert.deepEqual(usd.exact.map(x => x.id), ["ebay-1035", "shop-1049", "snkr-152k", "snkr-171k"]);
  const jpy = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable});
  assert.equal(jpy.currencies[0], "JPY", "without a budget the most common currency leads");
  assert.deepEqual(jpy.exact.map(x => x.id), ["snkr-152k", "snkr-171k", "ebay-1035", "shop-1049"]);
});

test("each row names its platform, its buy route and its freshness", () => {
  const r = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable, storeCheckout: true});
  const by = id => [...r.exact, ...r.check, ...r.other].find(x => x.id === id);
  assert.equal(by("snkr-152k").platform, "SNKRDUNK");
  assert.deepEqual(by("snkr-152k").route, {kind: "forwarder", label: "Buy&Ship buys it"});
  assert.deepEqual(by("shop-1049").route, {kind: "link", label: "View on store ↗"}, "no checkout link, so no checkout is promised");
  assert.deepEqual(by("ebay-1035").route, {kind: "link", label: "Buy on eBay ↗"});
  assert.equal(by("snkr-152k").fresh.label, "Checked just now");
  assert.equal(by("snkr-152k").price.label, "¥152,000");
  assert.equal(by("snkr-152k").estimate.label, "¥157,320", "SNKRDUNK's 3.5% fee is added, and said so");
  assert.match(by("snkr-152k").estimate.note, /delivery is priced in the quote/);
  assert.match(by("snkr-152k").match.text, /^Matches /);
  assert.equal(by("mercari-139k").match.tone, "check");
  const later = cardHubOffers(offers, {cardId, clock: clock + 3 * 3600000, requestedPsaGrade: "10", quotable});
  assert.equal(later.check.find(x => x.id === "snkr-152k")?.fresh.stale ?? later.exact.find(x => x.id === "snkr-152k")?.fresh.stale, true);
});

test("a listing that cannot be quoted now is a plain link, never a forwarder button", () => {
  assert.deepEqual(buyRoute(snkr, {quotable: false}), {kind: "link", label: "See listing ↗"});
  assert.deepEqual(buyRoute(shopify, {storeCheckout: true}), {kind: "link", label: "View on store ↗"});
  const linked = {...shopify, shopify_catalog: {checkout_url: "https://kanto-breaks.example/cart/1:1"}};
  assert.deepEqual(buyRoute(linked, {storeCheckout: true}), {kind: "store", label: "Store checkout ↗"});
  assert.deepEqual(buyRoute(linked, {storeCheckout: false}), {kind: "link", label: "View on store ↗"}, "buying from Shopify is off");
});

test("the headline says when nothing exact fits the budget, and names the cheapest", () => {
  const budget = {minor: 100000, currency: "USD"};
  const r = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable, budget});
  assert.equal(r.exact.find(x => x.id === "ebay-1035").overBudget, true);
  assert.equal(hubHeadline(r, budget), "Nothing exact fits your budget of $1,000.00. Cheapest exact match $1,035.00 on eBay.");
  const roomy = {minor: 110000, currency: "USD"};
  assert.equal(hubHeadline(cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable, budget: roomy}), roomy),
    "Cheapest exact match $1,035.00 on eBay.");
  assert.equal(hubHeadline(cardHubOffers([], {cardId, clock}), null), "No offers in this check yet.");
  assert.equal(hubHeadline(cardHubOffers([mercariCheck], {cardId, clock, requestedPsaGrade: "10"}), null),
    "No exact match yet. Check the listings below before buying.");
});

test("the list never edits the offers it is given", () => {
  const before = JSON.stringify(offers);
  cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable});
  assert.equal(JSON.stringify(offers), before);
});

// Live walkthrough (2026-12-08) follow-ups: the quote route, the SNKRDUNK fee label and the reason an offer has no quote.
const {hubQuotable, unquotedReason} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {readiness} = require("./sourceReadinessSamples.cjs");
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

test("an unquoted SNKRDUNK or Mercari offer says why; a quoted one and other platforms say nothing", () => {
  const stale = listing("snkr-stale", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/9", fresh_until: "2026-11-02T23:59:59Z"});
  const quotedOnly = offer => offer.offer_id === "snkr-152k";
  const r = cardHubOffers([...offers, stale], {cardId, clock, requestedPsaGrade: "10", quotable: quotedOnly});
  const by = id => [...r.exact, ...r.check, ...r.other].find(x => x.id === id);
  assert.equal(unquotedReason(by("snkr-152k")), null);
  assert.match(unquotedReason(by("mercari-139k")), /only about listings it can match to your card, and this one needs a check \(.+\)/);
  assert.match(unquotedReason(by("snkr-psa9")), /isn’t the printing or grade you asked for/);
  assert.match(unquotedReason(by("snkr-stale")), /checked too long ago\. Refresh offers/);
  assert.equal(unquotedReason(by("shop-1049")), null);
  assert.equal(unquotedReason(by("ebay-1035")), null);
  const none = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10", quotable: () => false});
  assert.match(unquotedReason(none.exact.find(x => x.id === "snkr-152k")), /can’t be asked about this listing right now/);
});

test("the SNKRDUNK fee estimate is said the same way in the list and on the listing's own site", () => {
  const r = cardHubOffers([snkr], {cardId, clock, requestedPsaGrade: "10", quotable});
  assert.equal(r.exact[0].estimate.siteNote, "About ¥157,320 with SNKRDUNK’s 3.5% fee (¥5,320), as in the list");
});
