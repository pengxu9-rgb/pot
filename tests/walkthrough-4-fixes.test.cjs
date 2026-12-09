"use strict";
// Walkthrough 4 (2026-12-09) fixes.
const test = require("node:test"), assert = require("node:assert/strict");
const {cardHubOffers, hubHeadline} = require("../src/lib/pokemon/cardHubOffers.cjs");
const W = require("../src/lib/pokemon/watchlist.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");

const {shop} = require("./helpers/shopifyAskSamples.cjs");

test("an ask far below the other asks in its currency is marked, listed last and never the cheapest or the Watchlist price", () => {
  const offers = [shop("too-cheap", 40), shop("a", 172), shop("b", 277), shop("c", 360)];
  const list = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"});
  const rows = [...list.exact, ...list.check];
  const low = rows.find(r => r.id === "too-cheap");
  assert.equal(low.farBelow.text, "Far below the other 3 USD asks · check it’s genuine and the same card");
  assert.ok(rows.filter(r => r.id !== "too-cheap").every(r => !r.farBelow), "only the outlier is marked");
  assert.equal(list.check[list.check.length - 1].id, "too-cheap", "listed after the rest");
  const check = W.lastCheckFrom(list, cardId, clock);
  assert.deepEqual(check.prices.map(p => p.minor), [17200], "the Watchlist keeps $172, not $40");
});

test("a far-below exact match is not the headline's cheapest exact match", () => {
  const offers = [shop("too-cheap", 40, true), shop("a", 172, true), shop("b", 277, true), shop("c", 360, true)];
  const list = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"});
  assert.equal(list.cheapest.id, "a");
  assert.match(hubHeadline(list, null), /Cheapest exact match \$172\.00/);
});

test("with fewer than three other asks, or a price only somewhat lower, nothing is marked", () => {
  for (const offers of [[shop("x", 40), shop("a", 172), shop("b", 277)], [shop("x", 100), shop("a", 172), shop("b", 180), shop("c", 190)]]) {
    const list = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"});
    assert.ok([...list.exact, ...list.check].every(r => !r.farBelow));
  }
});

