"use strict";
// A shopper on one card's own page (2026-12-25): the grade, the place it goes to and the Ask box all work on the page
// itself, without a trip back to the chat. The real page, hooks and services, offline.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), {text} = require("./helpers/journey/render.cjs");
const scenes = require("./helpers/journey/scenes.cjs");

const sale = (grade, median) => ({kind: grade ? "slab" : "raw", company: grade && "PSA", grade, enough: median !== null, sales: median === null ? null : 12, window_days: median === null ? null : 30,
  median_minor: median, low_minor: median, high_minor: median, newest_sale: median === null ? null : "2026-12-20"});
const reference = card => ({schema: "pot.sold-reference.v1", card_id: card.card_id, status: "matched", checked_at: new Date().toISOString(), currency: "USD", basis: "completed_sales",
  rule: {min_sales: 3, max_window_days: 90}, source: {name: "Synthetic Sales", attribution: "Sold prices from Synthetic Sales", url: "https://sales.example.org"},
  pokeinvest: {id: "synthetic", name: card.name, set: card.set_code, page_url: null}, values: [sale("10", 30000), sale("9", null), sale(null, 9000)]});
// Mew ex SAR 205/165, searched as a PSA 10, opened on its page.
async function atMew() {
  const backend = createBackend({catalog: scenes.catalog(), offers: {...scenes.offers({ebay: true}), reference}}), page = openShopper(backend);
  await page.settle(); await page.say("Mew ex SAR 151 Japanese PSA 10 under $500"); await page.tapIn("205/165", "Compare buying options"); await page.settle(20);
  return {backend, page, place: async country => { page.find(n => n.type === "select" && /Hong Kong/.test(text(n)) && !n.props["aria-label"])[0].props.onChange({target: {value: country}}); await page.settle(20); },
    offer: () => page.find(n => n.type === "li" && n.props["data-open"]).map(text).join()};
}

test("each grade says what it sells for, and picking one lists that grade first", async () => {
  const {backend, page} = await atMew();
  try {
    assert.equal(page.grade, "PSA 10"); assert.match(page.hub, /PSA 10 Sold for \$300 PSA 9 Too few sales Ungraded Sold for \$90 Best PSA 10 offer \$277\.00/);
    assert.match(page.hub, /2 set aside, and why/, "the $40 “PSA 10” is far below the others, and below half of what it sells for");
    await page.tap(/^Ungraded Sold/); await page.settle(20); assert.equal(page.grade, "Ungraded");
    assert.match(page.hub, /Best ungraded offer \$172\.54 The cheapest whose seller names no grade\. .*2 offers/);
    assert.match(page.rows[0], /^Grade not named ?Best/); assert.match(page.rows[1], /^Ungraded .*about \$676 ¥98,000/); assert.ok(page.rows.slice(2).every(row => /PSA 10 copy; you’re looking at ungraded ones/.test(row)), "slabs stay under them, and say why");
    await page.tap(/^PSA 9 Too few/); await page.settle(20); assert.equal(page.grade, "PSA 9");
    assert.match(page.hub, /No PSA 9 offer right now \$172\.54 The cheapest one that doesn’t name a grade\. Look at its photo first\./); assert.ok(!page.rows.some(row => /Best/.test(row)), "so no row is called the best");
    assert.match(page.browser.url, /#card=/, "all on the card's own page"); assert.deepEqual(backend.unscripted, []);
  } finally { page.close(); }
});

test("the ways to buy a SNKRDUNK copy follow the place it goes to", async () => {
  const {page, place, offer} = await atMew();
  try {
    await page.row(/about \$1,035 ¥150,000/);
    assert.match(offer(), /Delivery to Hong Kong ?Part of Buy&Ship’s price .*Buy&Ship buys it for me .*See it on SNKRDUNK/);
    await place("JP"); assert.match(offer(), /Delivery to Japan ?SNKRDUNK shows it before you pay .*Buy for ¥150,000 You pay on SNKRDUNK\./); assert.doesNotMatch(page.hub, /Buy&Ship/, "nothing on the page offers it in Japan");
    await place("GB"); assert.match(offer(), /Pot has no way to send it to United Kingdom yet/); assert.doesNotMatch(offer(), /Buy&Ship buys it for me/);
    await place("US"); assert.match(offer(), /Buy&Ship buys it for me/);
  } finally { page.close(); }
});

test("asked on a card's page: what Pot can answer itself is answered there, a new search goes to Find", async () => {
  const {backend, page} = await atMew();
  try {
    await page.say("actually PSA 9"); assert.equal(page.grade, "PSA 9"); assert.match(page.hub, /actually PSA 9 The seller listings for this card are now filtered to PSA 9 claims\./);
    await page.say("Pikachu ex SAR"); assert.equal(page.hub, ""); assert.doesNotMatch(page.browser.url, /#card/);
    assert.match(page.text, /Pikachu ex SAR .*Super Electric Breaker SV8 · 132\/106/); assert.deepEqual(backend.unscripted, []);
    await page.forward(); assert.match(page.hub, /205\/165/, "the card is one step forward"); assert.doesNotMatch(page.hub, /now filtered to PSA 9 claims/, "without the old answer");
  } finally { page.close(); }
});

test("an exact price that can't be got says so in its own offer, with what to do next", async () => {
  const {page, offer} = await atMew(), alerts = () => page.find(n => n.props?.role === "alert").map(text).filter(Boolean);
  try {
    await page.row(/about \$1,035 ¥150,000/); await page.tap("Buy&Ship buys it for me"); await page.settle(20); // the journey's back end has no price
    assert.match(offer(), /No exact price this time Pot couldn’t get an answer just now\..*Check prices again/); assert.doesNotMatch(offer(), /Buy&Ship buys it for me|Get a new price/);
    assert.equal(alerts().filter(line => /get an answer/.test(line)).length, 1, "said once, where the shopper is looking"); assert.match(offer(), /See it on SNKRDUNK/, "the shop's own page is still there");
    await page.tap("Shopping preferences", {index: 0}); await page.settle(20); assert.equal(alerts().filter(line => /get an answer/.test(line)).length, 1, "not in the sheet as well"); await page.back();
    await page.row(/about \$1,311 ¥190,000/); assert.doesNotMatch(offer(), /No exact price this time/, "another offer was never asked for");
    await page.row(/about \$1,035 ¥150,000/); await page.tapIn("No exact price this time", "Check prices again"); await page.settle(20);
    assert.match(offer(), /Buy&Ship buys it for me/, "the same offer can be asked for again"); assert.doesNotMatch(page.hub, /No exact price this time|Check prices again before choosing/);
  } finally { page.close(); }
});

test("a question about other cards, asked on a card opened from the Watchlist, is answered on Find", async () => {
  const {page} = await atMew();
  try {
    await page.tap("Watch the price"); await page.settle(20); await page.back(); await page.tap("Watchlist", {index: 0}); await page.settle(20); await page.tap("Check now"); await page.settle(20); assert.match(page.hub, /^Watchlist /);
    await page.say("Pikachu ex SAR"); await page.settle(20); assert.equal(page.hub, ""); assert.match(page.text, /Pikachu ex SAR .*Super Electric Breaker SV8 · 132\/106/); assert.doesNotMatch(page.browser.url, /#(card|watchlist)/);
  } finally { page.close(); }
});

test("a search for graded cards typed on a card's page shows its results on Find", async () => {
  const {shop, ask, tiles, RAYQUAZA} = require("./helpers/results-shop.cjs"), {page} = shop({answers: [{ask: /^Inspect catalog record ja:S3A/, cards: [RAYQUAZA.card_id]}]});
  try {
    await ask(page); await page.tapIn("056/076", /Rayquaza/); await page.settle(50); assert.match(page.hub, /056\/076/);
    await page.say("Japanese PSA 10s under $200"); await page.settle(200);
    assert.equal(page.hub, ""); assert.doesNotMatch(page.browser.url, /#card/); assert.ok(tiles(page).length); assert.match(page.text, /Japanese PSA 10s under \$200/);
    // From a card opened off the Watchlist too: the results are on Find, not behind the Watchlist.
    await page.tapIn("056/076", /Rayquaza/); await page.settle(50); await page.tap("Watch the price"); await page.settle(20); await page.back();
    await page.tap("Watchlist", {index: 0}); await page.settle(20); await page.tap("Check now"); await page.settle(50); assert.match(page.hub, /^Watchlist /);
    await page.say("Japanese PSA 10s under $300"); await page.settle(200); assert.equal(page.hub, ""); assert.ok(tiles(page).length);
    assert.doesNotMatch(page.browser.url, /#(card|watchlist)/); await page.back(); assert.match(page.hub, /056\/076/, "Back is the card again"); await page.back(); assert.match(page.browser.url, /#watchlist$/, "and then the Watchlist"); assert.equal(page.buttons("Check now").length, 1);
  } finally { page.close(); }
});
