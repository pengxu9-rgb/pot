"use strict";
// A search with no card named ("Japanese PSA 10s under $300") answers with cards, not with shops: one tile a card, all
// shops' offers inside, and everything opens in Pot until the shopper buys (product decision, 2026-12-25).
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs");
const {createCatalog, printing} = require("./helpers/journey/catalog.cjs"), {shopifyProduct, sidecarResearch} = require("./helpers/journey/offers.cjs");
const {createLiveCatalog} = require("../src/lib/pokemon/liveCatalog.cjs"), {validListings} = require("../src/lib/pokemon/listingCards.cjs");
const {productResults, offersLine} = require("../src/lib/pokemon/productResults.cjs"), {seenHubOffers, withSeen} = require("../src/lib/pokemon/seenHubOffers.cjs");
const {sellerView} = require("../src/lib/pokemon/sellerEvidence.cjs");

const RAYQUAZA = {...printing("ja", "S3A", "伝説の鼓動", "056/076", "レックウザ", "A", "unverified", "2020-07-10")}, GENGAR = printing("ja", "S10A", "ダークファンタズマ", "074/071", "ゲンガー", "CHR", "holo", "2022-05-13");
const PIKACHU = printing("ja", "SV8", "超電ブレイカー", "132/106", "ピカチュウex", "SAR", "holo", "2024-10-18"), UMBREON = printing("en", "SWSH7", "Evolving Skies", "215/203", "Umbreon VMAX", "Secret Rare", "holo", "2021-08-27");
const PRINTINGS = [RAYQUAZA, GENGAR, PIKACHU, UMBREON];
const link = n => "https://www.ebay.com/itm/" + (100000000000 + n);
const EBAY = [["2020 Pokemon Japanese Rayquaza A Legendary Heartbeat #056/076 PSA 10", 17486], ["Pokemon Japanese Rayquaza Amazing Rare 056/076 S3a PSA 10", 17900], ["2022 Pokemon Japanese Gengar CHR Dark Phantasma 074/071 PSA 10", 12858],
  ["🔥 CHARMANDER • 2025 POKÉMON TARUKA • PSA 10 GEM MINT 🔥", 9000]];
const MORE = [["PSA 10 Rayquaza Amazing 056/076 Pokemon Japanese Legendary Heartbeat", 16000], ["Pikachu ex SAR 132/106 Super Electric Breaker Pokemon Japanese PSA 10", 29000]];
const SHOP = () => [shopifyProduct({title: "PSA 10 Rayquaza 056/076 Japanese Pokemon Card Legendary Heartbeat", amount: 17200, id: "901"}), shopifyProduct({title: "PSA 10 Gengar 074/071 Japanese Pokemon Card Proxy", amount: 2000, id: "902"})];
function shop({ebay = EBAY, stores = SHOP, observedAt = () => new Date().toISOString(), cardShop = () => [], real = true} = {}) {
  const offers = {
    ebay: payload => {
      if (!payload.filters) return {mode: "live", observedAt: new Date().toISOString(), offers: [{title: EBAY[0][0], priceMinor: EBAY[0][1], url: link(0)}, {title: "Rayquaza 056/076 S3a Japanese Pokemon Amazing Rare PSA 10", priceMinor: 19900, url: link(77)}].filter(() => /056\/076/.test(payload.query))};
      const offset = payload.offset || 0, rows = offset ? MORE : ebay;
      return rows && {mode: "live", filters: payload.filters, observedAt: observedAt(), offers: rows.map(([title, priceMinor], i) => ({title, priceMinor, url: link(offset * 10 + i), language: "ja", grader: "PSA", grade: "10", currency: "USD"})),
        coverage: {source: "ebay_us", exhaustive: false, maxListings: 10, checkedListings: 10, offset, nextOffset: offset ? null : 10, pageStatus: offset ? "end" : "more"}};
    },
    graded: () => stores?.(), shopify: cardShop, sidecar: (card, request) => sidecarResearch(card, request),
  };
  const backend = createBackend({catalog: createCatalog({printings: PRINTINGS, answers: [], realSearch: real}), offers});
  return {backend, offers, page: openShopper(backend)};
}
const area = page => page.find(n => n.type === "section" && n.props["aria-label"] === "Cards for sale")[0];
const words = node => typeof node === "string" ? node : Array.isArray(node) ? node.map(words).join(" ") : node?.children ? words(node.children) : "";
const tidy = value => words(value).replace(/\s+/g, " ").trim();
const tiles = page => page.find(n => n.type === "li").filter(li => /offers?$/.test(tidy(li))).map(tidy);
const ask = async page => { await page.settle(); await page.say("Japanese PSA 10s under $300"); await page.settle(200); };

test("one tile a card, every shop's offers inside; copies out, a listing with no card last, no shop as a heading", async () => {
  const {backend, page} = shop();
  try {
    await ask(page);
    const shown = tiles(page);
    assert.equal(shown.length, 3, shown.join("\n"));
    assert.match(shown[0], /Gengar ゲンガー · ダークファンタズマ · 074\/071 \$128\.58 1 offer$/);
    assert.match(shown[1], /Rayquaza レックウザ · 伝説の鼓動 · 056\/076 from \$172\.00 3 offers$/, "eBay's two and the shop's one stand together");
    assert.match(shown[2], /CHARMANDER .*Seller’s own listing \$90\.00 1 offer$/, "cheapest, but no card Pot can compare: last");
    assert.match(tidy(area(page)), /3 results Japanese · PSA 10 · under \$300\.00 ?\. Prices checked at \d{1,2}:\d{2}( [AP]M)?, before delivery and tax/);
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

const service = printings => { const catalog = createCatalog({printings, answers: [], realSearch: true}), asked = [];
  return {asked, live: createLiveCatalog({baseUrl: "https://pokemon-commerce-index-journey.us-west1.run.app", getIdToken: async () => "journey", fetchImpl: async url => { const p = new URL(url).searchParams; asked.push(p.get("q")); return Response.json(catalog.page({q: p.get("q"), limit: Number(p.get("limit")), offset: Number(p.get("offset"))})); }})}; };
test("a title names a card only when its number and its name agree, and nothing it says disagrees", async () => {
  const {live, asked} = service([...PRINTINGS, printing("en", "SWSH4", "Vivid Voltage", "056/076", "Zekrom", "Rare", "holo")]);
  const read = async (titles, language = "ja") => (await live.search({listings: titles, language})).cards.map(card => card && [card.set_code, card.collector_number].join(" "));
  assert.deepEqual(await read(["PSA 10 Rayquaza 056/076 Japanese Pokemon", "2020 POKEMON JAPANESE RAYQUAZA AMAZING #056/076 PSA 10 GEM MINT cert #12345678", "レックウザ 056/076 S3a PSA10", "Gengar CHR 074/071 Dark Phantasma Japanese PSA 10"]), ["S3A 056/076", "S3A 056/076", "S3A 056/076", "S10A 074/071"]);
  assert.deepEqual(await read(["Mewtwo 056/076 Japanese PSA 10", "Rayquaza Japanese Pokemon PSA 10", "Rayquaza 056/076 & Gengar 074/071 Japanese lot PSA 10", "Rayquaza 056/076 English PSA 10", "Rayquaza 056/077 Japanese PSA 10", "Japanese PSA 10 card"]), [null, null, null, null, null, null]);
  assert.deepEqual(await read(["Umbreon VMAX 215/203 Evolving Skies PSA 10"], "en"), ["SWSH7 215/203"]); assert.deepEqual(await read(["Umbreon VMAX 215/203 Evolving Skies PSA 10"], "ja"), [null], "a search for Japanese cards finds no English one");
  const before = asked.length; await read(["Rayquaza 056/076 Japanese PSA 10", "Rayquaza Amazing Rare 056/076 Japanese PSA 10", "PSA 10 Rayquaza 056/076 Japanese"]); assert.equal(asked.length - before, 1, "one number is asked once");
});
test("the listing question is bounded, stands alone, and a page over its size is refused", async () => {
  const {live} = service(PRINTINGS);
  for (const listings of [[], Array(31).fill("x"), ["x".repeat(301)], [" "], [7], "Rayquaza"]) { assert.equal(validListings(listings), false); await assert.rejects(live.search({listings}), /invalid_catalog_request/); }
  for (const extra of [{q: "Rayquaza"}, {offset: 0}, {language: "fr"}]) await assert.rejects(live.search({listings: ["Rayquaza 056/076"], ...extra}), /invalid_catalog_request/);
  assert.equal((await live.search({listings: Array(30).fill("x".repeat(300))})).cards.length, 30);
});

const row = (key, priceMinor, more = {}) => ({key, source: "ebay", title: "Rayquaza 056/076 PSA 10", priceMinor, url: link(Number(key)), observedAt: new Date().toISOString(), ...more});
test("products: cards first and cheapest first, one listing once, a copy never, an unread title waits", () => {
  const card = {language: "ja", set_code: "S3A", collector_number: "056/076"}, other = {language: "ja", set_code: "S10A", collector_number: "074/071"};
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
