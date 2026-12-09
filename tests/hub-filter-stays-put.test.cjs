"use strict";
// Walkthrough 6 (2026-12-09): "Clear all" emptied the offer list, the centred hub shrank and moved, and the eBay range
// and notes above the filters went away, so the open Grades menu jumped about 140 px from under the pointer.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");
const css = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/MobileAgent.module.css"), "utf8");

const props = extra => ({identity: null, cardId, clock, requestedPsaGrade: "10", gradeLabel: "PSA 10", shipToLabel: "Hong Kong",
  budget: null, budgetLabel: "Not set", watching: false, onWatch() {}, onEditTerms() {}, quotable: () => false, storeCheckout: true,
  onQuote() {}, onStoreCheckout() {}, busy: false, onRefresh() {}, filters: "FILTER-CONTROLS", ...extra});

test("the filters lead the offer list, above every line that comes and goes with the filter", () => {
  const offers = [listing("snkr-1", {source: "snkrdunk", price_minor: 152000, currency: "JPY"}),
    listing("shop-1", {source: "shopify", url: "https://kanto-breaks.example/products/a", price_minor: 104900, currency: "USD"})];
  for (const page of [harness("CardHub.tsx", props({offers})).html, harness("CardHub.tsx", props({offers: [], filterHidden: 2})).html]) {
    const section = page.slice(page.indexOf('aria-labelledby="card-hub-offers"'));
    const filters = section.indexOf("FILTER-CONTROLS");
    assert.ok(filters > 0, "the filters render in the offer list");
    for (const later of ['id="card-hub-offers"', "Prices are shown", "Your filters hide", "Needs checking"]) {
      const at = section.indexOf(later);
      if (at >= 0) assert.ok(at > filters, later + " comes after the filters");
    }
  }
});

test("the hub keeps its top edge: pinned on a wide screen, a full-height sheet on a phone", () => {
  const tail = css.slice(css.lastIndexOf("walkthrough 6"));
  assert.match(tail, /:global\(\[data-pot-shopper\]\) \.sheet\.comparisonSheet \{inset:3svh 0 auto;margin:0 auto\}/);
  assert.match(tail, /@media\(max-width:820px\) \{\n  :global\(\[data-pot-shopper\]\) \.sheet\.comparisonSheet \{inset:auto 0 0;height:94dvh\}/);
  assert.match(tail, /\.comparisonSheet \.sheetContent \{flex:1\}/);
  // It comes after the shopper theme's centred `.sheet {inset:0;...margin:auto}` and its phone override, so it wins.
  assert.ok(css.lastIndexOf(".sheet.comparisonSheet {inset:3svh") > css.indexOf("inset:0;width:min(580px"));
  assert.ok(css.lastIndexOf(".sheet.comparisonSheet {inset:3svh") > css.indexOf(".sheet {inset:auto 0 0;width:100%"));
});
