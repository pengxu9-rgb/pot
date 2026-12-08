"use strict";
// The exact-price step inside the card hub, rendered from quoteState's steps.
// Listings are labeled synthetic samples.
const test = require("node:test"), assert = require("node:assert/strict");
const component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {quoteState} = require("../src/lib/pokemon/quoteState.cjs");
const {MESSAGES} = require("../src/lib/pokemon/bnsPreview.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&amp;/g, "&");

function panel(state, extra = {}) {
  const calls = {retry: 0, watch: 0, back: 0};
  const h = component("HubQuote.tsx", {state, busy: false, onRetry: () => calls.retry++, onWatch: () => calls.watch++, onBack: () => calls.back++,
    children: "QUOTE-REVIEW-AND-ORDER-FORM", ...extra}, {}, {window: {setInterval: (fn, ms) => setInterval(fn, ms).unref(), clearInterval}});
  return {h, calls};
}

test("while Buy&Ship is asked, the panel says so and offers nothing to press", () => {
  const {h} = panel(quoteState({offerId: "o", chosenId: "o", pending: "handoff"}));
  const page = text(h.html);
  assert.match(page, /Getting the exact price/);
  assert.match(page, /20 to 45 seconds/);
  assert.doesNotMatch(h.html, /<button/);
  assert.doesNotMatch(page, /QUOTE-REVIEW/);
});

test("a ready price shows its hold countdown above the existing review and order form", () => {
  const {h} = panel({step: "ready", title: "Exact delivered price", note: "Includes every fee you pay Buy&Ship.", endsAt: Date.now() + 840500});
  const page = text(h.html);
  assert.match(page, /Exact delivered price/);
  assert.match(page, /Holds 14:00/);
  assert.match(page, /QUOTE-REVIEW-AND-ORDER-FORM/, "the review and order form are the ones passed in, unchanged");
});

test("a hold that runs out while the shopper reads turns into 'expired' with Get a new price, without the order form", () => {
  const {h, calls} = panel({step: "ready", title: "Exact delivered price", note: "", endsAt: Date.now() - 1000});
  const page = text(h.html);
  assert.match(page, /This price expired/);
  assert.doesNotMatch(page, /QUOTE-REVIEW-AND-ORDER-FORM/, "an expired price can't be confirmed");
  h.click("Get a new price");
  assert.equal(calls.retry, 1);
});

test("problems read plainly: a sold listing offers Watch, a refusal gives Buy&Ship's reason and no retry", () => {
  const gone = panel({step: "gone", title: "This listing may have sold", note: "Nothing was charged.", watch: true, retry: false});
  assert.match(text(gone.h.html), /This listing may have sold.*Watch this card.*Back to offers/);
  assert.doesNotMatch(text(gone.h.html), /Get a new price/);
  gone.h.click("Watch this card"); gone.h.click("Back to offers");
  assert.deepEqual(gone.calls, {retry: 0, watch: 1, back: 1});
  const watched = panel({step: "gone", title: "This listing may have sold", note: "", watch: true}, {watching: true});
  assert.doesNotMatch(text(watched.h.html), /Watch this card/, "already watched cards don't offer it again");
  const refused = panel({step: "refused", title: "Buy&Ship can’t take this order", note: MESSAGES.product_not_eligible, retry: false});
  assert.match(text(refused.h.html), /cannot ship this product under the current restrictions/);
  assert.doesNotMatch(text(refused.h.html), /Get a new price/);
});

function hub(quotePanel) {
  const snkr = listing("snkr-152k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/1", price_minor: 152000, currency: "JPY"});
  const h = component("CardHub.tsx", {identity: null, offers: [snkr], cardId, clock, requestedPsaGrade: "10", gradeLabel: "PSA 10", shipToLabel: "Hong Kong",
    budget: null, budgetLabel: "Not set", watching: false, quotable: () => true, storeCheckout: false, busy: false, onQuote: () => {}, quotePanel});
  h.find(n => n.props?.row?.id === "snkr-152k" && n.props.onOpen)[0].props.onOpen(); h.update({});
  return text(h.html);
}

test("in the offer detail the panel replaces Get exact price, and an exact price replaces the estimate", () => {
  const before = hub(() => null);
  assert.match(before, /Estimated price ~¥157,320.*Get exact price/);
  const getting = hub(() => ({exact: false, node: "PANEL-GETTING"}));
  assert.match(getting, /Estimated price ~¥157,320.*PANEL-GETTING/, "the estimate stays while Buy&Ship is asked");
  assert.doesNotMatch(getting, /Get exact price/);
  const ready = hub(() => ({exact: true, node: "PANEL-READY"}));
  assert.match(ready, /PANEL-READY/);
  assert.doesNotMatch(ready, /Estimated price|~¥157,320/, "two totals never sit side by side");
});
