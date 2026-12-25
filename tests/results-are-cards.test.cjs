"use strict";
// A search with no card named ("Japanese PSA 10s under $300") answers with cards, not with shops: one tile a card, all
// shops' offers inside, and everything opens in Pot until the shopper buys (product decision, 2026-12-25).
const test = require("node:test"), assert = require("node:assert/strict");
const {RAYQUAZA, GENGAR, link, shop, area, tidy, tiles, ask, SHOP, shopifyProduct, sidecarResearch} = require("./helpers/results-shop.cjs");
const {productResults, offersLine, finishLine} = require("../src/lib/pokemon/productResults.cjs"), {seenHubOffers, withSeen} = require("../src/lib/pokemon/seenHubOffers.cjs");
const {sellerView} = require("../src/lib/pokemon/sellerEvidence.cjs");

test("one tile a card, every shop's offers inside; copies out, a listing with no card last, no shop as a heading", async () => {
  const {backend, page} = shop();
  try {
    await ask(page);
    const shown = tiles(page);
    assert.equal(shown.length, 3, shown.join("\n"));
    assert.match(shown[0], /Gengar ゲンガー · ダークファンタズマ · 074\/071 \$128\.58 1 offer$/);
    assert.match(shown[1], /Rayquaza レックウザ · 伝説の鼓動 · 056\/076 from \$172\.00 3 offers$/, "eBay's two and the shop's one stand together");
    assert.match(shown[2], /CHARMANDER .*Seller’s own listing \$90\.00 1 offer$/, "cheapest, but no card Pot can compare: last");
    assert.match(tidy(area(page)), /3 results Japanese · PSA 10 ?, as the sellers say · under \$300\.00 ?\. Prices checked at \d{1,2}:\d{2}( [AP]M)?, before delivery and tax/);
    assert.doesNotMatch(tidy(area(page)), /ebay|shopify/i, "a shop is a fact about an offer, never a heading");
    assert.equal(page.find(n => n.type === "a" && /ebay\.com|example\.org/.test(n.props.href || "")).length, 0, "no tile leaves Pot");
    assert.deepEqual(backend.unscripted, []);
  } finally { page.close(); }
});

test("a card opens in Pot with the offers its tile counted, before its own check answers, then every platform's", async () => {
  const {backend, offers, page} = shop();
  let release; const wait = new Promise(resolve => { release = resolve; });
  try {
    await ask(page);
    const {ebay} = offers; offers.ebay = async payload => { await wait; return ebay(payload); };
    offers.sidecar = async (card, request) => { await wait; return sidecarResearch(card, request); };
    const opening = page.tapIn("056/076", /Rayquaza/);
    const until = Date.now() + 4000; while (!/3 offers/.test(page.hub) && Date.now() < until) { await new Promise(r => setTimeout(r, 5)); page.renderer.flush(); }
    assert.match(page.hub, /3 offers/); for (const price of ["$172.00", "$174.86", "$179.00"]) assert.ok(page.hub.includes(price), price);
    assert.match(page.hub, /Journey seller 1/, "the shop is named"); assert.match(page.hub, /\$300\.00 · this search/, "the search's price limit is the budget shown");
    release(); await opening; await page.settle(200);
    assert.match(page.hub, /4 offers/); assert.match(page.hub, /\$199\.00/, "the card's own eBay check runs too");
    assert.doesNotMatch(page.hub, /listings report the requested language/);
    await page.tap("Close panel");
    assert.equal(tiles(page).length, 3, "the results are still there");
    assert.deepEqual(backend.unscripted, []);
  } finally { release(); page.close(); }
});

test("the search's grade and limit hide no offer of the card: a yen copy and one above the limit are listed", async () => {
  const over = () => [shopifyProduct({title: "Rayquaza 056/076 S3a Japanese Pokemon PSA 10", amount: 45000, id: "911"}), shopifyProduct({title: "Rayquaza 056/076 S3a Japanese Pokemon PSA 10", amount: 21000, currency: "JPY", id: "912"})];
  const {page} = shop({cardShop: over});
  try {
    await ask(page); await page.tapIn("056/076", /Rayquaza/); await page.settle(200);
    assert.match(page.hub, /\$450\.00.*Over budget/); assert.match(page.hub, /¥21,000/); assert.match(page.hub, /6 offers/);
  } finally { page.close(); }
});

test("what a card's own check doesn't find is said beside the offers the tile brought, not against them", async () => {
  const {offers, page} = shop({cardShop: () => null}); offers.shopify = () => { throw Object.assign(Error("shopify_unavailable"), {code: "shopify_unavailable"}); };
  try {
    await ask(page); const {ebay} = offers; offers.ebay = payload => payload.filters ? ebay(payload) : {mode: "live", observedAt: new Date().toISOString(), offers: []};
    await page.tapIn("056/076", /Rayquaza/); await page.settle(200);
    assert.match(page.hub, /3 offers/); assert.match(page.hub, /Shopify’s other offers aren’t in this list/); assert.match(page.hub, /eBay US: no other listing title in this check names/);
    // The shop's offer links to the shop: Pot has no checkout for a listing its own check didn't read.
    await page.tap(/^Shopify offer, \$172\.00/); assert.equal(page.buttons(/Buy&Ship/).length, 0);
    assert.equal(page.find(n => n.type === "a" && /journey-cards-1\.example\.org\/products\/card-901/.test(n.props.href || "")).length > 0, true);
  } finally { page.close(); }
});

test("a listing Pot can't name a card for opens in Pot too, with one way out: the Buy button", async () => {
  const {backend, page} = shop();
  try {
    await ask(page);
    const before = backend.requests.length;
    await page.tapIn("CHARMANDER", /CHARMANDER/);
    const shown = tidy(area(page));
    assert.match(shown, /couldn’t tell from the title which card this is/); assert.match(shown, /Buy for \$90\.00/); assert.match(shown, /You pay on eBay/);
    const out = page.find(n => n.type === "a" && /ebay\.com/.test(n.props.href || "")); assert.equal(out.length, 1); assert.equal(out[0].props.target, "_blank"); assert.match(out[0].props.rel, /noopener noreferrer/);
    assert.equal(backend.requests.length, before, "opening it asks nothing");
    await page.tap(/3 results/); assert.equal(tiles(page).length, 3);
  } finally { page.close(); }
});

test("Show more adds to the same cards, and a shop that fails says so and can be tried again", async () => {
  let down = true;
  const {page} = shop({stores: () => down ? null : SHOP()});
  try {
    await ask(page);
    assert.match(tidy(area(page)), /Some shops couldn’t be checked\. Try them again/); assert.match(tiles(page).join("|"), /056\/076 from \$174\.86 2 offers/);
    down = false; await page.tap("Try them again"); await page.settle(200);
    assert.match(tiles(page).join("|"), /056\/076 from \$172\.00 3 offers/); assert.doesNotMatch(tidy(area(page)), /couldn’t be checked/);
    await page.tap("Show more"); await page.settle(200);
    const shown = tiles(page).join("|");
    assert.match(shown, /056\/076 from \$160\.00 4 offers/); assert.match(shown, /132\/106 \$290\.00 1 offer/); assert.match(shown, /074\/071 \$128\.58 1 offer/, "the first page stays");
  } finally { page.close(); }
});

test("a server that doesn't know the question yet: every listing still shows, each on its own", async () => {
  const {page} = shop({real: false});
  try { await ask(page); assert.equal(tiles(page).length, 5); assert.doesNotMatch(tiles(page).join("|"), /from \$/); }
  finally { page.close(); }
});

test("eBay's listings leave after five minutes, on the results and on the card opened from them", async () => {
  const read = new Date(Date.now() - 5 * 60_000 + 2600).toISOString(), {page} = shop({observedAt: () => read});
  try {
    await ask(page); await page.tapIn("074/071", /Gengar/);
    assert.match(page.hub, /\$128\.58/);
    await page.settle(3200);
    assert.doesNotMatch(page.hub, /\$128\.58/); await page.tap("Close panel");
    const left = tiles(page).join("|"); assert.match(left, /056\/076 \$172\.00 1 offer/); assert.doesNotMatch(left, /CHARMANDER|\$17[49]/);
    assert.match(tidy(area(page)), /more than five minutes old/); assert.ok(page.buttons("Check the prices again").length);
  } finally { page.close(); }
});

const row = (key, priceMinor, more = {}) => ({key, source: "ebay", title: "Rayquaza 056/076 PSA 10", priceMinor, url: link(Number(key)), observedAt: new Date().toISOString(), ...more});
test("products: cards first and cheapest first, one listing once, a copy never, an unread title waits", () => {
  const card = {card_id: "ja:S3A:056/076:holo", set_code: "S3A"}, other = {card_id: "ja:S10A:074/071:holo", set_code: "S10A"};
  const of = {1: card, 2: other, 3: null, 4: card, 5: undefined}, read = productResults([row("1", 300), row("2", 200), row("3", 100), row("4", 250), row("4", 250), row("5", 10), row("6", 5, {title: "Rayquaza 056/076 proxy"}), row("7", 5, {seller: "Synthetic Proxy Cards"})], listing => of[listing.key]);
  assert.deepEqual(read.products.map(p => [p.card?.set_code ?? null, p.offers.map(o => o.priceMinor)]), [["S10A", [200]], ["S3A", [250, 300]], [null, [100]]]); assert.equal(read.waiting, 1);
  assert.deepEqual([offersLine(1), offersLine(2)], ["1 offer", "2 offers"]);
});
test("a seen shop offer is a row that links to its shop, never a checkout, and the newer read of it wins", () => {
  const at = new Date().toISOString(), seen = {cardId: RAYQUAZA.card_id, observedAt: at, offers: [row("1", 17486), row("gid://shopify/ProductVariant/901", 17200, {source: "shopify", seller: "Synthetic Shop", url: "https://synthetic.example.org/products/901"}), row("bad", 1, {source: "shopify"})]};
  const rows = seenHubOffers(seen, RAYQUAZA); assert.deepEqual(rows.map(r => r.offer_id), ["ebay_us:100000000001", "shopify:901"]);
  assert.equal(sellerView(rows[1]).label, "Synthetic Shop"); assert.equal(rows[1].shopify_catalog, undefined); assert.equal(rows[1].grade.value, "10");
  assert.deepEqual(seenHubOffers(seen, GENGAR), []); assert.deepEqual(seenHubOffers(null, GENGAR), []);
  const newer = {...rows[1], price_minor: 16000}; assert.deepEqual(withSeen([newer], rows).map(r => r.price_minor), [16000, 17486]);
});
