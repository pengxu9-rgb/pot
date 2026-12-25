"use strict";
// One wording of an offer's assessment (offerRowText.cjs), shown by the card hub's rows and by the older offer board
// (architecture review 2026-12-09, step 3: the two wrote their own lines from the same reasons, and walkthrough 9's
// ungraded row came from the hub's line ignoring a reason the board already named).
const test = require("node:test"), assert = require("node:assert/strict");
const {cardHubOffers} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {cardId, clock, cases} = require("./comparisonQualitySamples.cjs");
const board = require("./helpers/comparisonBoardHarness.cjs");
const {snkrOnProductPage} = require("./walkthrough-3-fixes.test.cjs");

const articles = html => Object.fromEntries(html.split("<article").slice(1).map(a => [(a.match(/listing ([\w-]+),/) || [])[1], a]));
const unescape = text => text.replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, "\"");

test("every listing reads the same line on the card hub and on the offer board", () => {
  const tones = new Set();
  for (const grade of ["10", ""]) {
    const offers = [...cases.filter(c => (c.grade ?? "10") === grade).map(c => c.offer), ...(grade ? [snkrOnProductPage()] : [])];
    const list = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: grade});
    const rows = [...list.exact, ...list.check, ...list.other];
    assert.equal(rows.length, offers.length, "every listing is a hub row");
    // The board's table and its card layout (the shopper page's) both show the line.
    for (const cardLayout of [false, true]) {
      const shown = articles(board({initialSection: "all", offers, cardId, clock, requestedPsaGrade: grade, cardLayout}).html);
      for (const row of rows) {
        const article = shown[row.offer.native_id];
        assert.ok(article, `the board shows ${row.offer.native_id}`);
        if (cardLayout && /^[^>]*data-recommended/.test(article)) continue; // its card says why it is recommended instead
        // On the card's page a copy in another grade says which, beside the grade the shopper is looking at.
        if (/copy; you’re looking at PSA 10$/.test(row.match.text)) { assert.match(unescape(article), /differs from the requested PSA grade/); tones.add(row.match.tone); continue; }
        assert.ok(unescape(article).includes(row.match.text), `${row.offer.native_id}${cardLayout ? " (cards)" : ""}: the board says “${row.match.text}”`);
        tones.add(row.match.tone);
      }
    }
  }
  assert.deepEqual([...tones].sort(), ["check", "ok", "other"], "exact, to-check and other rows are all compared");
});

test("a hub row carries its reason codes, and its detail lists only what its line doesn't say", () => {
  const offers = cases.map(c => c.offer);
  const list = cardHubOffers(offers, {cardId, clock, requestedPsaGrade: "10"});
  for (const row of [...list.exact, ...list.check, ...list.other]) {
    assert.ok(row.reasons.every(code => /^[a-z_]+$/.test(code)), "reasons are codes");
    assert.equal(row.reasons.length, row.labels.length);
    for (const detail of row.details) assert.ok(!row.match.text.includes(detail), `${row.id}: “${detail}” is not said twice`);
    assert.equal(row.details.length, row.labels.length - new Set(row.match.said.filter(code => row.reasons.includes(code))).size, row.id);
    assert.ok(!/(grade claim is missing|names no grade).*(grade claim is missing|names no grade)/.test(row.match.text), `${row.id}: the line says the grade is missing once`);
  }
  // Walkthrough 9: a copy still to check, with no grade in its text, says so on its line and not again in its detail.
  const ungraded = snkrOnProductPage(); ungraded.grade = {kind: "unknown", company: null, value: null, certificate_verified: false};
  const row = cardHubOffers([ungraded], {cardId, clock, requestedPsaGrade: "10"}).check[0];
  assert.equal(row.match.text, "Set and number match SNKRDUNK’s product page · check the language, finish and edition · the seller’s text names no grade");
  assert.ok(!row.details.includes("Seller grade claim is missing or ambiguous"));
});

// Review of this change: an exact match waiting for a fresh check keeps the board's match colour; only its words are shared.
test("on the board, an exact-match listing that needs a fresh check keeps its match colour", () => {
  const {listing} = require("./comparisonQualitySamples.cjs");
  const stale = listing("stale-exact", {fresh_until: "2026-11-02T23:59:58Z"});
  const row = cardHubOffers([stale], {cardId, clock, requestedPsaGrade: "10"}).check[0];
  assert.ok(row?.reasons.includes("stale"), "the listing is to check because it is stale");
  const article = articles(board({initialSection: "all", offers: [stale], cardId, clock, requestedPsaGrade: "10"}).html)["stale-exact"];
  assert.match(article, new RegExp(`<span class="matchText">${row.match.text}</span>`));
});
