"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const board = require("./helpers/comparisonBoardHarness.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");
const {readiness} = require("./sourceReadinessSamples.cjs");
const {research: baseResearch} = require("./commerceSamples.cjs");
const {shopperOfferDecision} = require("../src/lib/pokemon/shopperOfferDecision.cjs");

const mercari = listing("m11111111111", {price_minor: 11500});
const snkrdunk = listing("67890", {source: "snkrdunk", price_minor: 10000, url: "https://snkrdunk.com/apparels/12345/used/67890"});
const secondSnkrdunk = listing("67891", {source: "snkrdunk", price_minor: 15000, url: "https://snkrdunk.com/apparels/12345/used/67891"});

function view(offers, extra = {}) {
  const research = {...baseResearch(), card_id: cardId, offers, checked_at: new Date(clock).toISOString(),
    platforms: ["mercari","snkrdunk"].map(source => ({source, status: "researched", method: "crawl", message: "Example research"})),
    source_readiness: readiness().map(row => row.source === "ebay_us" ? row :
      {...row, status: "enabled", method: "crawl", listing_read_enabled: true, blocker: null})};
  return {cardId, clock, offers, research, cardLayout: true, requestedPsaGrade: "10", ...extra};
}

const shortcuts = h => h.find(el => el.type === "button" && el.props.className === "marketRow");
const recommendedCards = h => h.find(el => el.type === "article" && el.props["data-recommended"]);

test("the marketplace comparison shows one price per source and links the recommendation to its exact offer", t => {
  const props = view([mercari, secondSnkrdunk, snkrdunk], {onSandboxQuote: () => assert.fail("Navigation requested a quote")});
  const h = board(props);
  t.after(() => h.dispose());
  const expected = shopperOfferDecision(props);
  assert.equal(expected.kind, "recommendation");
  assert.equal(expected.recommendedOfferId, snkrdunk.offer_id);
  assert.equal(shortcuts(h).length, 2);
  assert.deepEqual(expected.rows.map(row => row.source).sort(), ["Mercari", "SNKRDUNK"]);
  assert.equal(h.find(el => el.type === "p" && el.props.children === expected.reason).length, 1);

  const [recommended] = recommendedCards(h);
  assert.equal(recommendedCards(h).length, 1);
  assert.match(recommended.props["aria-label"], /SNKRDUNK listing 67890/);
  assert.match(h.html, /Lower item price for the same printing and grade/);
  assert.doesNotMatch(h.html, /Why this price is not ranked/);
  const focused = [];
  const element = {focus: () => focused.push("focus"), scrollIntoView: () => focused.push("scroll")};
  recommended.ref(element);
  shortcuts(h).find(el => el.props["data-featured"]).props.onClick();
  recommended.ref(null);
  assert.deepEqual(focused, ["focus","scroll"]);

  h.filter("Marketplace filter", "mercari");
  assert.equal(shortcuts(h).length, 1);
  assert.equal(recommendedCards(h).length, 0);
  assert.doesNotMatch(h.html, /SNKRDUNK listing 67890/);
});

test("different currencies stay in their own offer rows with no recommended seller", t => {
  const props = view([mercari, {...snkrdunk, currency: "USD"}]);
  const h = board(props);
  t.after(() => h.dispose());
  assert.equal(recommendedCards(h).length, 0);
  const expected = shopperOfferDecision(props);
  assert.equal(expected.kind, "comparison");
  assert.equal(shortcuts(h).length, 2);
  for (const row of expected.rows) assert.ok(h.html.includes(row.price));
});

test("Buy here and the original marketplace listing are both available on the same eligible offer", t => {
  const {offer: sample} = require("./commerceSamples.cjs");
  const offer = {...sample(), card_id: baseResearch().card_id, native_id: mercari.native_id, offer_id: mercari.offer_id, url: mercari.url,
    observed_at: mercari.observed_at, fresh_until: mercari.fresh_until};
  const quotes = [];
  const h = board({...view([offer]), cardId: offer.card_id, requestedPsaGrade: "", onSandboxQuote: id => quotes.push(id)});
  t.after(() => h.dispose());
  const action = h.find(el => el.type === "button" && el.props["aria-label"]?.startsWith("See delivered price"))[0];
  assert.ok(action);
  assert.equal(h.find(el => el.type === "a" && el.props.children === "View listing ↗")[0].props.href, offer.url);
  assert.equal(quotes.length, 0);
  action.props.onClick();
  assert.deepEqual(quotes, [offer.offer_id]);

  h.update({checkoutEnabled: true});
  const buy = h.find(el => el.type === "button" && el.props.children === "Buy with Pot")[0];
  assert.ok(buy);
  assert.match(h.html,/aria-label="Listings with delivery quotes"/);
  assert.equal(h.find(el=>el.type==="article").length,1);
  assert.match(h.html, /Buy with Pot<\/button>[\s\S]*Review the Buy&amp;Ship delivery quote before ordering[\s\S]*View listing ↗<\/a>/);
  buy.props.onClick();
  assert.deepEqual(quotes, [offer.offer_id, offer.offer_id]);

  const sold = {...offer, offer_id: "old-listing", native_id: "m22222222222",
    url: "https://jp.mercari.com/item/m22222222222", availability: "sold_out"};
  h.update({offers: [sold, offer]});
  const cards=h.find(el=>el.type==="article");
  assert.equal(cards.length,2);
  assert.match(cards[0].props["aria-label"],new RegExp(offer.native_id));
  assert.match(cards[1].props["aria-label"],/m22222222222/);
  assert.match(h.html,/Sold or unavailable; retained for inspection only/);
  assert.equal(h.find(el=>el.type==="button"&&el.props.children==="Buy with Pot").length,1);

  h.update({onSandboxQuote: undefined});
  assert.equal(h.find(el => el.type === "button" && el.props.children === "Buy with Pot").length, 0);
});

test("the eBay summary mount receives only its parent ref and works without native offers", t => {
  const ebayComparisonSlotRef = () => {};
  const h = board({...view([]), ebayComparisonSlotRef});
  t.after(() => h.dispose());
  const [slot] = h.find(el => el.ref === ebayComparisonSlotRef);
  assert.equal(slot.type, "div");
  assert.equal(slot.props.children, undefined);
  h.update({cardLayout: false});
  assert.equal(h.find(el => el.ref === ebayComparisonSlotRef).length, 0);
});

test("showing the SNKRDUNK fee displays the estimate, its components and clears an item-only recommendation", t => {
  const h = board(view([mercari, snkrdunk]));
  t.after(() => h.dispose());
  assert.equal(recommendedCards(h).length, 1);
  h.update({showSnkrdunkFeeEstimate: true});
  const section = h.html.match(/aria-label="Marketplace price comparison"[\s\S]*?<\/section>/)[0];
  assert.match(section, /Item prices? and fees/);
  assert.match(section, /¥10,350/);
  assert.match(section, /¥10,000 \+ est\. ¥350 fee/);
  assert.equal(recommendedCards(h).length, 0);
  assert.doesNotMatch(h.html, /Item prices exclude shipping, taxes and fees/);
  h.update({showSnkrdunkFeeEstimate: false});
  assert.equal(recommendedCards(h).length, 1);
});
