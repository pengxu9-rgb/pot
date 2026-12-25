"use strict";
// The results page over time: prices that run out, reads that fail, a limit typed later, the browser's Back. Each test is
// a fault the review of the first build found (2026-12-25).
const test = require("node:test"), assert = require("node:assert/strict");
const {RAYQUAZA, GENGAR, link, shop, area, tidy, tiles, ask, SHOP, shopifyProduct} = require("./helpers/results-shop.cjs");
const {seenHubOffers, ebayEnds, stillShown} = require("../src/lib/pokemon/seenHubOffers.cjs"), {rowLine} = require("../src/lib/pokemon/offerRowText.cjs");
const {productResults, finishLine} = require("../src/lib/pokemon/productResults.cjs");
const MINUTES = 60_000, endingIn = ms => new Date(Date.now() - 5 * MINUTES + ms).toISOString();

test("an eBay listing open in Pot leaves with its price, also when the timer fires a moment early", async () => {
  const read = endingIn(2300), {page} = shop({observedAt: () => read});
  // Browsers may fire a timer up to a millisecond or so early.
  const {window} = page.browser, real = window.setTimeout; window.setTimeout = (fn, ms, ...more) => real(fn, ms > 500 ? ms - 40 : ms, ...more);
  try {
    await ask(page); await page.tapIn("CHARMANDER", /CHARMANDER/); assert.match(tidy(area(page)), /Buy for \$90\.00/);
    await page.settle(2600);
    const shown = tidy(area(page)); assert.doesNotMatch(shown, /CHARMANDER|\$90\.00/); assert.match(shown, /more than five minutes old/);
    assert.match(tiles(page).join("|"), /^Seller’s photo Rayquaza .*\$172\.00 1 offer$|056\/076 \$172\.00 1 offer/); assert.ok(page.buttons("Check the prices again").length);
  } finally { page.close(); }
});

test("a card opened from the results keeps the shop's offer when eBay's run out", async () => {
  const read = endingIn(2600), {page, offers} = shop({observedAt: () => read});
  try {
    await ask(page); const {ebay} = offers; offers.ebay = payload => payload.filters ? ebay(payload) : {mode: "live", observedAt: new Date().toISOString(), offers: []};
    await page.tapIn("056/076", /Rayquaza/); assert.match(page.hub, /3 offers/);
    await page.settle(2900);
    assert.match(page.hub, /1 offer\b/); assert.match(page.hub, /\$172\.00/); assert.doesNotMatch(page.hub, /\$174\.86|\$179\.00/);
  } finally { page.close(); }
});

test("page one runs out before page two: only its listings leave, and checking again brings them back", async () => {
  const first = endingIn(3000), {page, backend} = shop({observedAt: () => reads++ ? new Date().toISOString() : first}); let reads = 0;
  try {
    await ask(page); await page.tap("Show more"); await page.settle(200);
    assert.match(tiles(page).join("|"), /074\/071 \$128\.58 1 offer/); assert.match(tiles(page).join("|"), /132\/106 \$290\.00 1 offer/);
    await page.settle(3000);
    let shown = tiles(page).join("|"); assert.doesNotMatch(shown, /074\/071/); assert.match(shown, /132\/106 \$290\.00/, "page two is still fresh"); assert.match(tidy(area(page)), /more than five minutes old/);
    assert.equal(page.buttons("Show more").length, 0);
    const stores = backend.requests.filter(r => r.payload?.shopify_graded_search).length;
    await page.tap("Check the prices again"); await page.settle(200);
    shown = tiles(page).join("|"); assert.match(shown, /074\/071 \$128\.58 1 offer/); assert.match(shown, /132\/106 \$290\.00/); assert.doesNotMatch(tidy(area(page)), /more than five minutes old/);
    assert.equal(backend.requests.filter(r => r.payload?.shopify_graded_search).length, stores + 1, "the shops are asked again too");
    assert.equal(page.buttons("Show more").length, 0, "both pages are here and there is no third");
  } finally { page.close(); }
});

test("the browser's Back closes an open listing, then a card, and never the page of results", async () => {
  const {page} = shop();
  try {
    await ask(page); const {at, url} = page.browser;
    await page.tapIn("CHARMANDER", /CHARMANDER/); assert.equal(tiles(page).length, 0); assert.equal(page.browser.at, at + 1);
    await page.back(); assert.equal(tiles(page).length, 3); assert.equal(page.browser.at, at); assert.equal(page.browser.url, url);
    await page.tapIn("CHARMANDER", /CHARMANDER/); await page.tap(/3 results/); await page.settle(20); assert.equal(page.browser.at, at, "the page's own way back leaves no step behind");
    await page.tapIn("056/076", /Rayquaza/); await page.settle(50); await page.back(); assert.equal(page.hub, ""); assert.equal(tiles(page).length, 3); assert.equal(page.browser.reloads, 0);
    // Another part of Pot chosen from the menu, with a listing open, is where the shopper stays.
    await page.tapIn("CHARMANDER", /CHARMANDER/); await page.tap("Watchlist", {index: 0}); await page.settle(50); assert.match(page.browser.url, /#watchlist$/); assert.equal(area(page), undefined);
  } finally { page.close(); }
});

test("a card stays tappable when the shopper's own grade filter hides its offers, and says so", async () => {
  const {page} = shop();
  try {
    await ask(page); await page.tapIn("074/071", /Gengar/); await page.settle(100);
    await page.tap(/^Grades?\b.*|All grades/, {index: 0}); const ten = page.find(n => n.type === "label" && /^PSA 10$/.test(tidy(n)))[0]; assert.ok(ten, "a grade to filter by");
    ten.children.find(n => n?.type === "input").props.onChange({}); page.renderer.flush(); await page.settle(50);
    await page.tap("Close panel"); assert.ok(tiles(page).length, "the results are still there");
    await page.tapIn("056/076", /Rayquaza/); await page.settle(100);
    assert.match(page.hub, /レックウザ|Rayquaza/); assert.match(page.hub, /Your filters hide all \d offers/);
  } finally { page.close(); }
});

test("a catalog that can't answer says so on the page and in the listing, and is asked again when told to", async () => {
  const {page, backend} = shop(), answer = backend.fetch; let down = true, asks = 0;
  backend.fetch = async (url, init) => { if (/"listings"/.test(init?.body || "")) { asks++; if (down) return new Response(JSON.stringify({error: "synthetic"}), {status: 502, headers: {"Content-Type": "application/json"}}); } return answer(url, init); };
  try {
    await ask(page); assert.equal(tiles(page).length, 5); assert.match(tidy(area(page)), /couldn’t look up the card for 5 listings just now, so they stand alone/); assert.ok(asks <= 2, `${asks} questions: a catalog that is down isn't asked over and over`);
    await page.tapIn("CHARMANDER", /CHARMANDER/); assert.match(tidy(area(page)), /couldn’t look up which card this is just now/); await page.tap(/5 results/);
    down = false; await page.tap("Look again"); await page.settle(200);
    assert.equal(tiles(page).length, 3); assert.match(tiles(page).join("|"), /056\/076 from \$172\.00 3 offers/); assert.doesNotMatch(tidy(area(page)), /couldn’t look up/);
  } finally { page.close(); }
});

test("the limit in an opened card is the search's, and a lower saved one tightens it", async () => {
  const answers = [{ask: /delivered budget/, cards: [GENGAR.card_id]}];
  for (const [saved, shown] of [["100", /\$100\.00 · saved, lower than this search’s/], ["500", /\$300\.00 · this search/]]) {
    const {page} = shop({answers});
    try {
      await page.settle(); await page.tap("Shopping preferences", {index: 0});
      const set = (label, value) => { page.find(n => n.props?.["aria-label"] === label)[0].props.onChange({target: {value}}); page.renderer.flush(); };
      set("Budget including delivery", saved); set("Budget currency", "USD"); await page.tap(/^Apply collecting brief/); await page.settle(100);
      await ask(page); await page.tapIn("056/076", /Rayquaza/); await page.settle(100);
      assert.match(page.hub, shown);
    } finally { page.close(); }
  }
});
test("a limit typed after the search is the card's from then on", async () => {
  const {page} = shop();
  try {
    await ask(page); await page.tapIn("056/076", /Rayquaza/); await page.settle(100); assert.match(page.hub, /\$300\.00 · this search/);
    await page.tap("Close panel"); await page.tap("Back to conversation"); await page.say("under $150"); await page.settle(100);
    if (!page.hub) { await page.tap(/Compare buying options/, {index: 0}); await page.settle(100); }
    assert.match(page.hub, /\$150\.00 · this chat/);
  } finally { page.close(); }
});

const row = (key, observedAt, more = {}) => ({key, source: "ebay", title: "Rayquaza 056/076 S3a Japanese PSA 10", priceMinor: 100, url: link(Number(key)), observedAt, ...more});
test("each listing goes by its own read time; a shop's stay", () => {
  const now = Date.now(), old = new Date(now - 4 * MINUTES).toISOString(), late = new Date(now).toISOString(), offers = [row("1", late), row("2", old), row("3", old, {source: "shopify"})];
  assert.equal(ebayEnds(offers), Date.parse(old) + 5 * MINUTES); assert.deepEqual(stillShown(offers, ebayEnds(offers)).map(o => o.key), ["1", "3"]);
  assert.equal(ebayEnds([offers[2]]), Infinity);
  assert.deepEqual(seenHubOffers({cardId: RAYQUAZA.card_id, offers: offers.slice(0, 2)}, RAYQUAZA).map(r => r.observed_at), [late, old]);
});
test("a row says the set is named only where the seller's title names it", () => {
  const at = new Date().toISOString(), says = title => rowLine({section: "review", reasons: [], offer: seenHubOffers({cardId: RAYQUAZA.card_id, offers: [row("1", at, {title})]}, RAYQUAZA)[0]}).text;
  assert.match(says("Rayquaza 056/076 S3a Japanese PSA 10"), /names this card, set and number/); assert.match(says("Rayquaza 056/076 Japanese PSA 10"), /names this card and number · check the photo for the set/);
});
test("a finish of its own is a product of its own, and is named on the tile", () => {
  const plain = {...GENGAR, card_id: "ja:SV2A:025/165:normal"}, ball = {...GENGAR, card_id: "ja:SV2A:025/165:reverse_masterball"};
  assert.equal(productResults([row("1", "", {priceMinor: 9000}), row("2", "", {priceMinor: 400})], o => o.key === "1" ? ball : plain).products.length, 2);
  assert.deepEqual([plain, ball, {card_id: "ja:S3A:056/076:unverified"}, {card_id: "en:BASE1:004/102:holo_shadowless_1st_edition"}].map(finishLine), ["", "Master Ball mirror", "", "Holo Shadowless 1st Edition"]);
});
