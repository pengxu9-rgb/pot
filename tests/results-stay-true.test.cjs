"use strict";
// The results page over time: prices that run out, reads that fail, a limit typed later, the browser's Back. Each test is
// a fault the review of the first build found (2026-12-25).
const test = require("node:test"), assert = require("node:assert/strict");
const {RAYQUAZA, GENGAR, link, shop, area, tidy, tiles, ask, SHOP, shopifyProduct, sidecarResearch} = require("./helpers/results-shop.cjs");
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

// Found by the second review.
const later = ms => { const real = Date.now, {setTimeout: wait} = globalThis; let by = ms; Date.now = () => real() + by; return {more: ms => { by += ms; }, done: () => { Date.now = real; globalThis.setTimeout = wait; }}; };
const wake = async page => { page.browser.document.dispatchEvent({type: "visibilitychange"}); page.renderer.flush(); await page.settle(50); };
test("Back while the card's first check still runs keeps the results, also when the answer makes a new chat", async () => {
  const {page, offers} = shop(); let answer; const held = new Promise(resolve => { answer = resolve; });
  offers.sidecar = async (card, request) => { await held; return sidecarResearch(card, request); };
  try {
    await ask(page); const opening = page.tapIn("056/076", /Rayquaza/); await new Promise(resolve => setTimeout(resolve, 300)); page.renderer.flush(); assert.ok(page.hub);
    page.browser.window.history.back(); await new Promise(resolve => setTimeout(resolve, 100)); page.renderer.flush(); assert.equal(page.hub, ""); assert.equal(tiles(page).length, 3);
    answer(); await opening; await page.settle(300); assert.equal(tiles(page).length, 3, "the results are still there when the check has ended");
  } finally { page.close(); }
});
test("an eBay price is gone five minutes after it came, also where the shopper's clock is behind the server's", async () => {
  const clock = later(0), {page} = shop({observedAt: () => new Date(Date.now() + 25_000).toISOString()});
  try {
    await ask(page); await page.tapIn("056/076", /Rayquaza/); await page.settle(100); assert.match(page.hub, /\$174\.86/);
    clock.more(5 * MINUTES + 1000); await wake(page); assert.doesNotMatch(page.hub, /\$174\.86/);
    await page.tap("Close panel"); assert.doesNotMatch(tidy(area(page)), /\$174\.86|\$128\.58|\$90\.00/); assert.match(tidy(area(page)), /more than five minutes old/);
  } finally { clock.done(); page.close(); }
});
test("leaving the page takes eBay's prices out of an opened card at once", async () => {
  const {page} = shop();
  try {
    await ask(page); await page.tapIn("056/076", /Rayquaza/); await page.settle(100); assert.match(page.hub, /\$174\.86/);
    page.browser.window.dispatchEvent({type: "pagehide", persisted: true}); assert.doesNotMatch(page.text + page.hub, /\$174\.86|\$179\.00/, "before anything else runs");
  } finally { page.close(); }
});
test("a card look-up that never answers doesn't hide the listings", async () => {
  const {page, backend} = shop(), answer = backend.fetch, {window} = page.browser, real = window.setTimeout; window.setTimeout = (fn, ms, ...more) => real(fn, ms === 12_000 ? 150 : ms, ...more);
  backend.fetch = (url, init) => /"listings"/.test(init?.body || "") ? new Promise((_, stop) => init.signal.addEventListener("abort", () => stop(init.signal.reason))) : answer(url, init);
  try {
    await page.settle(); void page.say("Japanese PSA 10s under $300"); await new Promise(resolve => setTimeout(resolve, 900)); page.renderer.flush();
    assert.equal(tiles(page).length, 5); assert.match(tidy(area(page)), /couldn’t look up the card for 5 listings/); assert.equal(page.buttons("Show more").length, 1);
  } finally { page.close(); }
});
test("a shop's old price is read again when the shopper asks, by button or by the same question", async () => {
  const clock = later(0), {page, backend} = shop({ebay: null}), read = backend.fetch, reads = () => backend.requests.filter(r => r.payload?.shopify_graded_search).length;
  // The shops' answer carries the pretend time too.
  backend.fetch = async (url, init) => { const reply = await read(url, init); if (!/shopify_graded_search/.test(init?.body || "")) return reply; return Response.json({...await reply.json(), observedAt: new Date(Date.now()).toISOString()}); };
  try {
    await ask(page); assert.match(tiles(page).join("|"), /\$172\.00/); assert.equal(reads(), 1); assert.equal(page.buttons("Check the prices again").length, 0);
    await page.tap("Try again"); await page.settle(200); assert.equal(reads(), 1, "still fresh: not asked again");
    clock.more(6 * MINUTES); await wake(page); assert.match(tiles(page).join("|"), /\$172\.00/); await page.tap("Check the prices again"); await page.settle(200); assert.equal(reads(), 2);
    clock.more(6 * MINUTES); await page.say("Japanese PSA 10s under $300"); await page.settle(200); assert.equal(reads(), 3);
    await page.say("Japanese PSA 10s under $300"); await page.settle(200); assert.equal(reads(), 3);
  } finally { clock.done(); page.close(); }
});
test("what ran out isn't kept behind the page: its titles are looked up afresh when it comes back", async () => {
  const clock = later(0), {page, backend} = shop({observedAt: () => new Date(Date.now()).toISOString()}), asked = () => backend.requests.filter(r => r.payload?.listings?.some(title => title.includes("CHARMANDER"))).length;
  try {
    await ask(page); assert.equal(asked(), 1); clock.more(5 * MINUTES + 1000); await wake(page); assert.doesNotMatch(tidy(area(page)), /CHARMANDER/);
    await page.tap("Check the prices again"); await page.settle(200); assert.match(tidy(area(page)), /CHARMANDER/); assert.equal(asked(), 2);
  } finally { clock.done(); page.close(); }
});
test("a message being written keeps the focus when an open listing runs out", async () => {
  const clock = later(0), {page} = shop({observedAt: () => new Date(Date.now()).toISOString()}), {document} = page.browser;
  try {
    for (const [on, moved] of [[{typing: true}, false], [document.body, true]]) {
      await ask(page); await page.tapIn("CHARMANDER", /CHARMANDER/); document.activeElement = on; const before = page.renderer.focused.length;
      clock.more(5 * MINUTES + 1000); await wake(page); assert.doesNotMatch(tidy(area(page)), /CHARMANDER/);
      assert.deepEqual(page.renderer.focused.slice(before), moved ? ["H2"] : []);
    }
  } finally { clock.done(); page.close(); }
});
test("no cards for sale is a reading too: an hour later the shops are asked again", async () => {
  const clock = later(0); let stock = []; const {page, backend} = shop({ebay: null, stores: () => stock}), read = backend.fetch;
  backend.fetch = async (url, init) => { const reply = await read(url, init); if (!/shopify_graded_search/.test(init?.body || "")) return reply; return Response.json({...await reply.json(), observedAt: new Date(Date.now()).toISOString()}); };
  try {
    await ask(page); assert.match(tidy(area(page)), /No cards for sale right now/); stock = SHOP(); clock.more(60 * MINUTES);
    await page.say("Japanese PSA 10s under $300"); await page.settle(200); assert.match(tiles(page).join("|"), /056\/076 \$172\.00/);
  } finally { clock.done(); page.close(); }
});
test("the number of results is said aloud once the shops have answered", async () => {
  const {page} = shop();
  try { await ask(page); assert.ok(page.find(n => n.props?.role === "status").some(n => tidy(n) === "3 results")); } finally { page.close(); }
});
test("opening a listing on eBay leaves neither its title nor its price in the browser's storage", async () => {
  const {page} = shop();
  try {
    await ask(page); await page.tapIn("056/076", /Rayquaza/); await page.settle(100);
    await page.tap(/^eBay offer, \$174\.86/); const buy = page.find(n => n.type === "a" && n.props.href === link(0) && n.props.onClick)[0]; assert.ok(buy, "a way to eBay");
    buy.props.onClick({}); page.renderer.flush();
    const kept = page.browser.window.sessionStorage.getItem("pot.orders.outside.v1"); assert.match(kept, /レックウザ 056\/076/); assert.match(kept, /itm\/100000000000/); assert.doesNotMatch(kept, /17486|174\.86|Legendary Heartbeat|#056/);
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
  assert.deepEqual([plain, ball, {card_id: "ja:S3A:056/076:unverified"}, {card_id: "en:BASE1:004/102:holo_shadowless_1st_edition"}, {card_id: "en:BASE1:004/102:holo_unlimited"}].map(finishLine), ["", "Master Ball mirror", "", "Holo Shadowless 1st Edition", ""], "no seller said Unlimited");
});
