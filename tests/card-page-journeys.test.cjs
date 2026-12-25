"use strict";
// A shopper on one card's own page (2026-12-25): the grade, the place it goes to and the Ask box all work on the page
// itself, without a trip back to the chat. The real page, hooks and services, offline.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), {text} = require("./helpers/journey/render.cjs");
const scenes = require("./helpers/journey/scenes.cjs");
const {shopifyProduct, sidecarResearch} = require("./helpers/journey/offers.cjs");

const sale = (grade, median) => ({kind: grade ? "slab" : "raw", company: grade && "PSA", grade, enough: median !== null, sales: median === null ? null : 12, window_days: median === null ? null : 30,
  median_minor: median, low_minor: median, high_minor: median, newest_sale: median === null ? null : "2026-12-20"});
const reference = card => ({schema: "pot.sold-reference.v1", card_id: card.card_id, status: "matched", checked_at: new Date().toISOString(), currency: "USD", basis: "completed_sales",
  rule: {min_sales: 3, max_window_days: 90}, source: {name: "Synthetic Sales", attribution: "Sold prices from Synthetic Sales", url: "https://sales.example.org"},
  pokeinvest: {id: "synthetic", name: card.name, set: card.set_code, page_url: null}, values: [sale("10", 30000), sale("9", null), sale(null, 9000)]});
// Mew ex SAR 205/165, searched as a PSA 10, opened on its page.
async function atMew(change = {}) {
  const offers = {...scenes.offers({ebay: true}), reference, ...change}, backend = createBackend({catalog: scenes.catalog(), offers}), page = openShopper(backend);
  await page.settle(); await page.say("Mew ex SAR 151 Japanese PSA 10 under $500"); await page.tapIn("205/165", "Compare buying options"); await page.settle(20);
  return {backend, page, offers, place: async country => { page.find(n => n.type === "select" && /Hong Kong/.test(text(n)) && !n.props["aria-label"])[0].props.onChange({target: {value: country}}); await page.settle(20); },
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

test("a failed exact price on one card never hides what went wrong on the next", async () => {
  // Review 2026-12-25: the next card's own error was taken for the exact price's, and nobody said it.
  const {page, offers} = await atMew();
  try {
    await page.row(/about \$1,035 ¥150,000/); await page.tap("Buy&Ship buys it for me"); await page.settle(20); assert.match(page.hub, /No exact price this time/);
    offers.sidecar = () => null; await page.back(); await page.back(); await page.say("Umbreon VMAX 215/203 PSA 9"); await page.tapIn("215/203", "Compare buying options"); await page.settle(20);
    assert.match(page.hub, /215\/203/); assert.match(page.hub, /Pot couldn’t get an answer just now\. Please try again\./); assert.doesNotMatch(page.hub, /No exact price this time/);
  } finally { page.close(); }
});

test("sales of the 1st Edition, picked to look at, never judge the offers of a card that isn't one", async () => {
  // Review 2026-12-25: $32,000 for the 1st Edition set every ordinary copy aside as "far below what it sells for".
  const {page} = await atMew({reference: (card, payload) => ({...reference(card), edition_choices: ["first", "unlimited"], ...(payload.edition ? {edition: payload.edition} : {}), ...(payload.history_grade ? {history: {grade: payload.history_grade, points: []}} : {}),
    ...(payload.edition === "first" ? {values: [sale("10", 3200000), sale("9", null), sale(null, 900000)]} : {})})});
  try {
    const before = page.rows; assert.match(page.hub, /PSA 10 Sold for \$300/);
    await page.tap("1st Edition"); await page.settle(20); assert.match(page.hub, /Recent sales 1st Edition/);
    assert.deepEqual(page.rows, before); assert.match(page.hub, /Best PSA 10 offer \$277\.00/); assert.doesNotMatch(page.hub, /Sold for \$32,000/);
    await page.tap("Unlimited"); await page.settle(20); assert.match(page.hub, /PSA 10 Sold for \$300/);
  } finally { page.close(); }
});

test("eBay's listings leave after their five minutes, also while its next page is still being read", async () => {
  const {ebay} = scenes.offers({ebay: true}); let first;
  const {page} = await atMew({ebay: payload => { if (payload.offset) return new Promise(done => setTimeout(done, 3600)); const read = ebay(payload); return {...read, observedAt: first ??= new Date(Date.now() - 5 * 60_000 + 2500).toISOString(),
    coverage: {source: "ebay_us", maxListings: 3, offset: 0, nextOffset: 3, pageStatus: "more"}}; }});
  try {
    const ebayRows = () => page.rows.filter(row => /eBay/.test(row)).length; assert.ok(ebayRows() > 0);
    const wait = ms => new Promise(done => setTimeout(done, ms)), next = page.tap("Check more eBay listings"); // its answer takes 3.6 seconds
    await wait(300); assert.ok(ebayRows() > 0, "they stay while they are current"); assert.match(page.hub, /Checking eBay US…/);
    await wait(2700); assert.match(page.hub, /Checking eBay US…/, "still being read"); assert.equal(ebayRows(), 0); assert.ok(page.rows.length > 2, "the other shops' stay");
    await next;
  } finally { page.close(); }
});

test("eBay's next page adds to the list, and one that fails takes nothing away", async () => {
  // Re-check 2026-12-25: page two took the cheaper listings of page one off the list.
  const {ebay} = scenes.offers({ebay: true}), asked = []; let broken = true;
  const {page} = await atMew({ebay: payload => { asked.push(payload.offset || 0); const read = ebay(payload), coverage = {source: "ebay_us", maxListings: 3, offset: payload.offset || 0};
    if (!payload.offset) return {...read, coverage: {...coverage, nextOffset: 3, pageStatus: "more"}};
    return broken ? null : {...read, coverage: {...coverage, nextOffset: null, pageStatus: "end"}, offers: [{title: "Mew ex SAR 205/165 SV2a Japanese PSA 10", priceMinor: 60000, url: "https://www.ebay.com/itm/100000000099"}]}; }});
  try {
    const ebayPrices = () => page.rows.filter(row => /eBay/.test(row)).map(row => /\$[\d.]+/.exec(row)[0]); assert.deepEqual(ebayPrices(), ["$325.00", "$359.00"]);
    await page.tap("Check more eBay listings"); await page.settle(20); assert.deepEqual(ebayPrices(), ["$325.00", "$359.00"], "a page that fails takes nothing away");
    broken = false; await page.tap("Retry eBay listings"); await page.settle(20); assert.deepEqual(ebayPrices(), ["$325.00", "$359.00", "$600.00"]); assert.deepEqual(asked, [0, 3, 3], "the page that failed is the one read again");
  } finally { page.close(); }
});

// eBay's listings of this Mew, three pages of two; `ctl.age(offset)` says how old a page is as it is read, `ctl.fail` whether it isn't.
function ebayPages(ctl) {
  return async ({offset = 0}) => { ctl.asked.push(offset); await ctl.wait?.(offset); if (ctl.fail?.(offset)) return null;
    return {mode: "live", observedAt: new Date(Date.now() - (ctl.age?.(offset) || 0)).toISOString(), offers: [0, 1].map(i => ({title: "Mew ex SAR 205/165 SV2a Japanese PSA 10", priceMinor: 32500 + offset * 100 + i * 100, url: "https://www.ebay.com/itm/" + (100000000000 + offset * 10 + i)})),
      coverage: {source: "ebay_us", maxListings: 10, offset, nextOffset: offset < 20 ? offset + 10 : null, pageStatus: offset < 20 ? "more" : "end"}}; };
}
const fromEbay = page => page.rows.filter(row => /eBay/.test(row)).map(row => /\$[\d.]+/.exec(row)[0]);

test("a phone that slept shows no eBay price past its five minutes, whichever page it is of", async () => {
  // Last look 2026-12-25: after a page that failed, or with an older page listed, they were still there ten minutes later.
  const real = Date.now, sleep = async (page, ms) => { page.browser.hide(); Date.now = () => real() + ms; page.browser.show(); await page.settle(40); };
  for (const [scene, ctl, ms, left] of [["the next page failed", {fail: offset => offset === 10}, 600000, []], ["the first page is older", {age: offset => offset ? 0 : 200000}, 240000, ["$335.00", "$336.00"]],
    ["both are old", {}, 300001, []], ["a clock that is behind", {age: () => -180000}, 300001, []]]) {
    const {page} = await atMew({ebay: ebayPages(Object.assign(ctl, {asked: []}))});
    try {
      await page.tap("Check more eBay listings"); await page.settle(40); assert.ok(fromEbay(page).length >= 2, scene);
      await sleep(page, ms); assert.deepEqual(fromEbay(page), left, scene);
    } finally { Date.now = real; page.close(); }
  }
});

test("eBay's first page, once it is too old, can be read again", async () => {
  // Last look 2026-12-25: it left without a word, and only the pages after it could be asked for.
  const real = Date.now;
  for (const failed of [false, true]) {
    const ctl = {asked: [], age: offset => offset ? 0 : 200000, fail: offset => failed && offset === 10}, {page} = await atMew({ebay: ebayPages(ctl)});
    try {
      await page.tap("Check more eBay listings"); await page.settle(40); assert.equal(fromEbay(page).length, failed ? 2 : 4); assert.equal(page.buttons("Check eBay again").length, 0);
      page.browser.hide(); Date.now = () => real() + 240000; page.browser.show(); await page.settle(40); assert.equal(fromEbay(page).length, failed ? 0 : 2);
      if (!failed) assert.match(page.hub, /Some eBay US prices were more than 5 minutes old, so they left the list\. Check again/); assert.match(page.hub, /Best PSA 10 offer so far .*eBay’s prices need a new check, so this can change\./);
      ctl.age = null; await page.tap(failed ? "Retry eBay listings" : "Check eBay again"); await page.settle(40); assert.deepEqual(ctl.asked, [0, 10, 0]);
      assert.deepEqual(fromEbay(page).slice(0, 2), ["$325.00", "$326.00"]); assert.doesNotMatch(page.hub, /so far|left the list/); assert.equal(page.buttons("Check more eBay listings").length, 1);
    } finally { Date.now = real; page.close(); }
  }
});

test("while eBay is still read the best offer is the best so far, and no last price for the Watchlist", async () => {
  // Last look 2026-12-25: one shop's $40 was the best offer and the Watchlist's price until eBay's three of $325 came, and it stayed there.
  const cheap = shopifyProduct({title: "Mew ex SAR 205/165 SV2a Japanese PSA 10", amount: 4000, shop: "1"}), kept = page => page.browser.window.localStorage.getItem("pot.watch.last-check.v1") || "";
  let answer; const ctl = {asked: [], wait: () => new Promise(done => { answer = done; })}, only = {shopify: () => [cheap], sidecar: (card, request) => sidecarResearch(card, request, {now: Date.now()}), reference: () => null};
  const at = await atMew({...only, ebay: ebayPages(ctl)}), {page} = at;
  try {
    assert.match(page.hub, /Best PSA 10 offer so far \$40\.00 .*Pot is still checking eBay, so this can change\./); assert.doesNotMatch(kept(page), /4000/);
    answer(); await page.settle(40); assert.doesNotMatch(page.hub, /so far/); assert.match(page.hub, /Best PSA 10 offer \$325\.00/); assert.doesNotMatch(kept(page), /4000/);
  } finally { page.close(); }
  const without = await atMew({...only, ebay: () => null}); // eBay gave no answer: the shops' prices are what there is
  try { assert.match(without.page.hub, /Best PSA 10 offer \$40\.00/); assert.match(kept(without.page), /4000/); } finally { without.page.close(); }
});

test("a question about other cards, asked on a card opened from the Watchlist, is answered on Find", async () => {
  const {page} = await atMew();
  try {
    await page.tap("Watch the price"); await page.settle(20); await page.back(); await page.tap("Watchlist", {index: 0}); await page.settle(20); await page.tap("Check now"); await page.settle(20); assert.match(page.hub, /^Watchlist /);
    await page.say("Pikachu ex SAR"); await page.settle(20); assert.equal(page.hub, ""); assert.match(page.text, /Pikachu ex SAR .*Super Electric Breaker SV8 · 132\/106/); assert.doesNotMatch(page.browser.url, /#(card|watchlist)/);
  } finally { page.close(); }
});

test("a Watchlist opened before any chat existed is the page again two steps back from that answer", async () => {
  const {backend, page} = await atMew();
  await page.tap("Watch the price"); await page.settle(20); page.close();
  // As live: the card is on screen a moment before its first check has made the chat.
  const answer = backend.fetch; backend.fetch = async (...a) => { await new Promise(resolve => setTimeout(resolve, 15)); return answer(...a); };
  const later = openShopper(backend, {url: "https://pot.journey/creator/pokemon-collector/shopper#watchlist"});
  try {
    await later.settle(); assert.doesNotMatch(later.browser.url, /conversation/); await later.tap("Check now"); await later.settle(20); assert.match(later.hub, /^Watchlist .*205\/165/);
    await later.say("Pikachu ex SAR"); await later.settle(20); assert.equal(later.hub, ""); assert.equal(later.buttons("Check now").length, 0);
    await later.back(); assert.match(later.hub, /205\/165/); await later.back();
    assert.equal(later.hub, ""); assert.match(later.browser.url, /conversation=.*#watchlist$/); assert.equal(later.buttons("Check now").length, 1, "the Watchlist, as its address says");
  } finally { later.close(); }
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
