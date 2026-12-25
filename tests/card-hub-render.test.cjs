"use strict";
// A card's own page as a shopper sees it: what it is, its best offer, and every shop's offers in one list. An offer opens
// in its row, and the page is only left at the Buy button (product decision, 2026-12-25).
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {fromEuro} = require("../src/lib/pokemon/usdRates.cjs");
const {cardId, clock, listing, candidate} = require("./comparisonQualitySamples.cjs");
const css = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/CardHub.module.css"), "utf8");

// The same labeled synthetic Charizard ex SAR listings as card-hub-offers, as a shopper in Hong Kong with a PSA 10 search
// would see them. One dollar is 150 yen here.
const rates = fromEuro("2026-11-02", {EUR: 1, USD: 1, JPY: 150});
const snkr = listing("snkr-152k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/1", price_minor: 152000, currency: "JPY"});
const mercariCheck = Object.assign(candidate("mercari-139k"), {price_minor: 139000});
const CHECKOUT = "https://kanto-breaks.example/cart/1049:1?_gsid=synthetic";
const shopify = listing("shop-1049", {source: "shopify", url: "https://kanto-breaks.example/products/charizard", price_minor: 104900, currency: "USD", shopify_catalog: {checkout_url: CHECKOUT}});
const ebay = listing("ebay-1035", {source: "ebay_us", url: "https://www.ebay.com/itm/1", price_minor: 103500, currency: "USD"});
const psa9 = listing("snkr-psa9", {source: "snkrdunk", price_minor: 62000, grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}});
const offers = [ebay, mercariCheck, psa9, shopify, snkr];

function hub(extra = {}) {
  const calls = {quote: [], ask: [], watch: 0, grade: [], country: [], left: [], refresh: 0};
  const h = harness("CardHub.tsx", {title: "Charizard ex", facts: "Shiny Treasure ex (SV4A) · 349/190 · SAR · Japanese · Holo", artwork: "ARTWORK", offers, cardId, clock, requestedPsaGrade: "10", rates,
    onGrade: pick => calls.grade.push(pick), shipTo: {country: "HK", region: "", label: "Hong Kong", onCountry: v => calls.country.push(v)}, budget: null, budgetLabel: "Not set",
    watching: false, onWatch: () => calls.watch++, quotable: o => o.source === "snkrdunk", storeCheckout: true, onQuote: id => calls.quote.push(id),
    onAskForwarder: o => calls.ask.push(o.offer_id), onOutside: (o, platform, url) => calls.left.push([o.offer_id, platform, url]), onRefresh: () => calls.refresh++, busy: false, ...extra});
  return {h, calls, page: () => text(h.html)};
}
const text = html => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const rowOf = (h, id) => h.find(n => typeof n.props?.onToggle === "function" && n.props.row?.id === id)[0];
const open = (h, id) => { rowOf(h, id).props.onToggle(); h.update({}); return text(h.html); };
// What is said inside the open row, after its own line.
const detail = h => text(/aria-expanded="true"[\s\S]*?<\/button>([\s\S]*?)<\/li><li class="item"|aria-expanded="true"[\s\S]*?<\/button>([\s\S]*?)<\/ul>/.exec(h.html.slice(h.html.indexOf('aria-labelledby="card-hub-offers"')))?.slice(1).find(Boolean) || "");
const press = (h, words) => h.find(n => n.type === "button" && text(require("react-dom/server").renderToStaticMarkup(n)).includes(words))[0].props.onClick();

test("the page says what the card is, its best offer and why, then every shop's offers together", () => {
  const {page} = hub(), p = page();
  assert.match(p, /Charizard ex Shiny Treasure ex \(SV4A\) · 349\/190 · SAR · Japanese · Holo/);
  assert.match(p, /Best PSA 10 offer \$1,035\.00 The cheapest whose seller says PSA 10\. Synthetic ebay-1035 · eBay\./);
  assert.match(p, /A cheaper one is in the list, with something to check first: its row says what\./);
  assert.match(p, /4 offers .*Cheapest first, all shops together, shown in US dollars, before delivery\. “About” prices are converted at the European Central Bank’s rates of 2 Nov; the shop charges its own currency\./);
  const at = ["about $927 ¥139,000", "$1,035.00", "about $1,049 ¥152,000 + 3.5% fee", "$1,049.00"].map(price => p.indexOf(price, p.indexOf("4 offers")));
  assert.ok(at.every((v, i) => v > 0 && (!i || v > at[i - 1])), "one list, in order of price: " + at);
  assert.doesNotMatch(p, /Exact match ·|Needs checking ·|Other printings and grades/, "no sections by shop or by certainty");
  assert.match(p, /1 set aside, and why/); assert.doesNotMatch(p, /¥62,000/, "folded until asked for");
});

test("what is set aside opens with the reason on each row", () => {
  const {h, page} = hub(); press(h, "set aside"); h.update({});
  assert.match(page(), /PSA 9 PSA 9 copy; you’re looking at PSA 10 .*about \$428 ¥62,000 \+ 3\.5% fee/);
  open(h, "snkr-psa9"); assert.match(detail(h), /Why it’s set aside PSA 9 copy; you’re looking at PSA 10/); assert.doesNotMatch(detail(h), /Delivery to|Buy for|Buy&Ship/);
  press(h, "set aside"); h.update({}); assert.doesNotMatch(page(), /¥62,000/, "folding it closes the offer in it too");
});

test("the best offer's button opens that offer in its row", () => {
  const {h, page} = hub(); press(h, "See this offer"); h.update({});
  assert.equal(rowOf(h, "ebay-1035").props.open, true); assert.equal(h.find(n => n.props?.open === true && n.props.row).length, 1);
  assert.match(page(), /Buy for \$1,035\.00/); assert.match(page(), /4 offers/, "the list stays around it");
});

test("nothing sure enough is never called the best offer", () => {
  const check = hub({offers: [mercariCheck]}).page();
  assert.match(check, /No PSA 10 offer Pot is sure about Each offer below has something to check first: its row says what\./); assert.doesNotMatch(check, /See this offer/);
  const unnamed = listing("unnamed", {source: "ebay_us", price_minor: 60000, currency: "USD", grade: {kind: "unknown", company: null, value: null}, title: "SYNTHETIC Japanese Charizard ex SV4a 349/190"});
  assert.match(hub({offers: [unnamed]}).page(), /No PSA 10 offer right now \$600\.00 The cheapest one that doesn’t name a grade\. Look at its photo first\./);
  assert.match(hub({offers: []}).page(), /No offers right now .*0 offers .*No offers for this card right now\./);
  assert.match(hub({offers: [], busy: true}).page(), /Looking for offers….*Offers Check prices again/, "nothing is counted before the answer");
  assert.match(hub({offers: [], unchecked: ["SNKRDUNK", "Mercari"]}).page(), /Pot couldn’t check SNKRDUNK, Mercari, so there may be offers it hasn’t seen\./);
});

test("grades are buttons with what each sells for; pressing the chosen one clears it", () => {
  const value = (kind, grade, median_minor, enough = true) => ({kind, company: kind === "slab" ? "PSA" : null, grade, median_minor, enough});
  const {h, calls, page} = hub({sold: {values: [value("slab", "10", 110000), value("slab", "9", 41250, false), value("raw", null, 17850)], pending: false}});
  assert.match(page(), /PSA 10 Sold for \$1,100 PSA 9 Too few sales Ungraded Sold for \$178\.50/);
  const grades = h.find(n => n.type?.name === "Grades")[0], picks = require("react").Children.toArray(grades.type(grades.props).props.children[0]);
  assert.deepEqual(picks.map(b => b.props["aria-pressed"]), [true, false, false]);
  for (const b of picks) b.props.onClick(); assert.deepEqual(calls.grade, ["", "9", "raw"]);
  assert.match(hub({sold: {values: null, pending: true}}).page(), /PSA 10 Checking sales…/); assert.doesNotMatch(hub().page(), /Checking sales|Too few sales/, "no sold prices: nothing is said");
  assert.match(hub({requestedPsaGrade: "8"}).page(), /PSA 10 PSA 9 PSA 8 Ungraded/, "a grade asked for in the chat has its button");
  assert.match(hub({requestedPsaGrade: ""}).page(), /Pick a grade to compare the same thing\. Best offer/);
});

test("a PSA 10 in the list is never denied: the page says what is unsure", () => {
  // Review 2026-12-25: "No PSA 10 offer right now" stood over a PSA 10 row.
  const unnamed = listing("unnamed", {source: "ebay_us", price_minor: 60000, currency: "USD", grade: {kind: "unknown", company: null, value: null}, title: "SYNTHETIC Japanese Charizard ex SV4a 349/190"});
  assert.match(hub({offers: [unnamed, mercariCheck]}).page(), /No PSA 10 offer Pot is sure about \$600\.00 The cheapest one that doesn’t name a grade/);
});

test("a price read a while ago says so on its row and beside the best offer", () => {
  const old = listing("old", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/8", price_minor: 12000, currency: "JPY", observed_at: "2026-11-02T23:54:00Z", fresh_until: "2026-11-02T23:59:00Z"});
  const {page} = hub({offers: [old]}), p = page();
  assert.match(p, /Best PSA 10 offer about \$83 .*Checked 6 min ago\. Check prices again before you buy\./); assert.match(p, /PSA 10 Best SNKRDUNK · checked 6 min ago/);
  assert.doesNotMatch(hub().page(), /checked just now|Check prices again before you buy/i, "a fresh one needs no word");
});

test("while shops are still answering, the best offer is only the best so far", () => {
  assert.match(hub({busy: true, checking: true}).page(), /Best PSA 10 offer so far \$1,035\.00 .*Pot is still checking shops, so this can change\./);
  assert.match(hub({sold: {values: null, pending: true}}).page(), /Best PSA 10 offer so far .*Pot is still checking what it sells for, so this can change\./);
  assert.doesNotMatch(hub({busy: true}).page(), /so far/, "an exact price being asked for changes nothing here"); assert.doesNotMatch(hub().page(), /so far/);
});

test("an offer Pot can’t compare says why on its row, and an unread grade is unclear", () => {
  const odd = listing("odd", {source: "shopify", url: "https://odd.example/p", price_minor: 100000, currency: "NZD"}), none = {...ebay, offer_id: "none", price_minor: null};
  const p = hub({offers: [odd, none]}).page(); assert.match(p, /Pot has no exchange rate for this price/); assert.match(p, /The listing gives no price .*No price/);
  const {h, page} = hub({offers: [{...ebay, title: "Charizard ex SV4a 349/190 PSA-9", grade: {kind: "unknown", company: null, value: null}}]});
  assert.match(page(), /Grade unclear The title speaks of grading · look at the photo for the grade/); open(h, "ebay-1035"); assert.match(detail(h), /Grade Grade unclear\. Look at the photo/); assert.doesNotMatch(page(), /Grade not named/);
});

test("the page’s own call to check again is not repeated on the best offer, and one set aside shows no age", () => {
  const stale = {observed_at: "2026-11-02T23:54:00Z", fresh_until: "2026-11-02T23:59:00Z"}, old = listing("old", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/8", price_minor: 152000, currency: "JPY", ...stale});
  const p = hub({offers: [old], recheckRequired: true}).page(); assert.match(p, /Check prices again before choosing/); assert.doesNotMatch(p, /Check prices again before you buy/);
  const {h, page} = hub({offers: [ebay, listing("snkr-psa9", {source: "snkrdunk", price_minor: 62000, grade: {...psa9.grade, value: "9"}, ...stale})]}); press(h, "set aside"); h.update({}); assert.match(page(), /PSA 9 copy; you’re looking at PSA 10/); assert.doesNotMatch(page(), /checked 6 min ago/);
});

test("half of what the card sells for sets an offer aside, and the page says what it sells for", () => {
  const cheap = listing("cheap", {source: "ebay_us", url: "https://www.ebay.com/itm/2", price_minor: 4700, currency: "USD"});
  const sold = {values: [{kind: "slab", company: "PSA", grade: "10", median_minor: 100000, enough: true}], pending: false}, {h, page} = hub({offers: [cheap, ebay], sold});
  assert.match(page(), /Best PSA 10 offer \$1,035\.00/); press(h, "set aside"); h.update({});
  assert.match(page(), /Far below what PSA 10 copies sell for \(\$1,000\) · check it’s genuine and the same card/);
  open(h, "cheap"); assert.match(detail(h), /See it on eBay/); assert.doesNotMatch(detail(h), /Buy for/);
});

test("a SNKRDUNK offer opens in place: what the seller says, the delivery, and Buy&Ship first", () => {
  const {h, calls} = hub(); open(h, "snkr-152k"); const d = detail(h);
  assert.match(d, /SYNTHETIC Japanese Charizard ex SV4a 349\/190 PSA 10 Seller’s title · checked just now/);
  assert.match(d, /Grade PSA 10, the seller says/); assert.match(d, /Matches this card Matches /);
  assert.match(d, /Delivery to Hong Kong Part of Buy&Ship’s price/); assert.match(d, /About ¥157,320 with SNKRDUNK’s 3\.5% fee \(¥5,320\), as in the list/);
  assert.match(d, /Buy&Ship buys it for me .*You see the exact price before you pay\. .*20 to 45 seconds\. See it on SNKRDUNK/);
  assert.doesNotMatch(d, /More forwarders/);
  const offer = h.find(n => n.type?.name === "OfferRow" && n.props.open)[0], shown = require("react-dom/server").renderToStaticMarkup(offer);
  assert.match(shown, /<button type="button" class="primary">Buy&amp;Ship buys it for me/); assert.match(shown, /<a class="secondary" href="https:\/\/snkrdunk\.com\/apparels\/1"/);
  assert.equal(calls.quote.length, 0);
});

test("the ways to buy follow the place the card goes to", () => {
  const to = (country, label) => { const {h} = hub({shipTo: {country, region: "", label, onCountry() {}}}); open(h, "snkr-152k"); return detail(h); };
  assert.match(to("JP", "Japan"), /Delivery to Japan SNKRDUNK shows it before you pay .*Buy for ¥152,000 You pay on SNKRDUNK\./); assert.doesNotMatch(to("JP", "Japan"), /Buy&Ship/);
  assert.match(to("KR", "South Korea"), /Delivery to South Korea Pot has no way to send it to South Korea yet .*See it on SNKRDUNK/); assert.doesNotMatch(to("KR", "South Korea"), /Buy&Ship buys it/);
  // Review 2026-12-25: "Part of Buy&Ship’s price" stood over "Buy&Ship can’t be asked", and Singapore was told to try again.
  const none = {quotable: () => false}, hk = hub(none).h; open(hk, "snkr-152k"); assert.match(detail(hk), /Delivery to Hong Kong Not known: Buy&Ship can’t price this one yet .*can’t be asked about this listing right now/);
  for (const country of ["SG", "GB", "JP"]) { const {h} = hub({...none, shipTo: {country, region: "", label: country, onCountry() {}}}); open(h, "snkr-152k"); assert.doesNotMatch(detail(h), /Buy&Ship/, country); }
  const {h, calls, page} = hub(); assert.match(page(), /Deliver to Hong Kong United States Japan South Korea Singapore United Kingdom/);
  h.find(n => n.type === "select")[0].props.onChange({target: {value: "JP"}}); assert.deepEqual(calls.country, ["JP"]);
  const typed = [], us = hub({shipTo: {country: "US", region: "", label: "United States", askState: true, onCountry() {}, onRegion: v => typed.push(v)}}).h;
  us.find(n => n.type === "input" && n.props["aria-label"] === "US state")[0].props.onChange({target: {value: "c4a"}}); assert.deepEqual(typed, ["CA"]);
});

test("a shop's offer opens its own checkout, eBay's the listing, and never Buy&Ship first", () => {
  const {h} = hub(); open(h, "shop-1049");
  assert.ok(h.html.includes(`href="${CHECKOUT}"`)); assert.match(detail(h), /Buy for \$1,049\.00 You pay on the shop’s own checkout\. It opens in a new tab; this page stays open\. See the shop’s own page for it/);
  assert.match(detail(h), /Check at checkout that it ships to Hong Kong: Pot only looks for shops that ship to the United States/);
  open(h, "ebay-1035"); assert.match(detail(h), /Buy for \$1,035\.00/); assert.match(detail(h), /You pay on eBay\./); assert.doesNotMatch(detail(h), /Buy&Ship/);
});

test("one shop is one name: a Shopify store by its own, an unnamed eBay seller as eBay", () => {
  const nobody = extra => hub({offers: [listing("x", {url: "https://www.ebay.com/itm/9", price_minor: 100000, currency: "USD", seller: null, ...extra})]}).page();
  assert.match(nobody({source: "ebay_us"}), /PSA 10\. eBay\./); assert.doesNotMatch(nobody({source: "ebay_us"}), /Seller not reported|eBay · eBay/);
  assert.match(nobody({source: "shopify", url: "https://a.example/p"}), /A shop that didn’t give its name\./);
  assert.match(hub({offers: [shopify]}).page(), /Synthetic shop-1049\./); assert.doesNotMatch(hub({offers: [shopify]}).page(), /Shopify/, "the shopper buys from the shop, not from its software");
});

test("while the exact price is being got, the offer keeps its place and shows the getting step", () => {
  const {h} = hub({quotePanel: offer => offer.offer_id === "snkr-152k" ? {exact: false, node: "PANEL-GETTING"} : null}); open(h, "snkr-152k"); h.update({busy: true});
  assert.match(detail(h), /PANEL-GETTING .*See it on SNKRDUNK/); assert.doesNotMatch(detail(h), /Buy&Ship buys it for me/);
});

test("an offer that needs checking says why it has no exact price", () => {
  const check = Object.assign(candidate("snkr-check"), {source: "snkrdunk", url: "https://snkrdunk.com/apparels/3", price_minor: 150000, currency: "JPY"});
  const {h} = hub({offers: [snkr, check], quotable: o => o.offer_id === "snkr-152k"}); open(h, "snkr-check");
  assert.match(detail(h), /No exact price for this one yet: Pot asks Buy&Ship only about listings it can match to your card/); assert.doesNotMatch(detail(h), /Buy&Ship buys it for me/);
  h.update({shipTo: {country: "JP", region: "", label: "Japan"}}); assert.doesNotMatch(detail(h), /Buy&Ship/, "inside Japan it is bought without one");
});

test("the list handed to the Watchlist is one per settled check, not one per render or while checking", () => {
  const listed = [], {h} = hub({busy: true, onListed: list => listed.push(list.exact.map(r => r.id))});
  assert.equal(listed.length, 0, "nothing is recorded while a check is still running");
  h.update({busy: false}); h.update({offers: [...offers]}); assert.equal(listed.length, 1, "a new array with the same offers is not a new check");
  assert.deepEqual([...listed[0]], ["ebay-1035", "snkr-152k", "shop-1049"]);
  h.update({offers: offers.filter(o => o.offer_id !== "ebay-1035")}); assert.equal(listed.length, 2);
  // What the card sold for is still being read: it may set an offer aside, so the list isn't settled yet.
  const later = [], {h: waiting} = hub({busy: false, sold: {values: null, pending: true}, onListed: list => later.push(list)});
  assert.equal(later.length, 0); waiting.update({sold: {values: null, pending: false}}); assert.equal(later.length, 1);
});

test("Watch says it is saving, and never names the opposite action while its save settles", () => {
  const {h, page, calls} = hub(); press(h, "Watch the price"); assert.equal(calls.watch, 1);
  h.update({watchPending: true}); const button = h.find(n => n.type === "button" && n.props["aria-pressed"] === false && n.props["aria-busy"])[0];
  assert.equal(button.props.disabled, true); assert.match(page(), /Adding to Watchlist…/);
  h.update({watching: true}); assert.match(page(), /Removing…/); h.update({watchPending: false}); assert.match(page(), /In your Watchlist/);
  // Live walkthrough 2026-12-09: the list confirmed the add before the save task ended, so the button read "Removing…".
  h.update({watchPending: true, watchIntent: "add", watching: false}); assert.match(page(), /Adding to Watchlist…/);
  h.update({watching: true}); assert.doesNotMatch(page(), /Removing…|Adding/); assert.match(page(), /In your Watchlist/);
  h.update({watchIntent: "remove", watching: true}); assert.match(page(), /Removing…/);
  h.update({watching: false}); assert.doesNotMatch(page(), /Removing…|Adding/); assert.match(page(), /Watch the price/);
});

test("pictures: the card's art first, then sellers' own photos where they may be shown; a broken one is dropped", () => {
  const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs"), {card, now, product} = require("./shopifyCatalogSamples.cjs");
  const research = normalizeCatalog({products: [product()]}, card, {now}), at = {offers: research.offers, cardId: card.card_id, clock: now};
  const {h, page} = hub({...at, research}); assert.match(page(), /ARTWORK Card art Card art, then sellers’ own photos\./);
  const photo = () => h.find(n => n.type === "button" && /^Seller’s photo/.test(n.props["aria-label"] || ""));
  assert.equal(photo().length, 1); photo()[0].props.onClick(); h.update({}); assert.equal(photo()[0].props["aria-pressed"], true); assert.doesNotMatch(page(), /ARTWORK/);
  photo()[0].props.children.props.onGone(photo()[0].props.children.props.url); h.update({}); assert.equal(photo().length, 0); assert.match(page(), /ARTWORK Card art\. Sellers’ copies may look different\./);
  assert.match(hub({...at, research: null}).page(), /Sellers’ copies may look different/, "no leave to show them: none are");
});

test("other versions are looked for only when asked, and each opens as its own card", async () => {
  const other = {card_id: "ja:SV4A:115/190:holo", name: "Charizard ex", set_code: "SV4A", set_name: "Shiny Treasure ex", collector_number: "115/190"}, opened = [], tries = [];
  const versions = {find: async () => { tries.push(1); if (tries.length === 1) throw Error("x"); return tries.length === 2 ? [other] : []; }, open: card => opened.push(card.card_id), line: () => "RR"};
  assert.match(hub({versions}).page(), /Other versions The same card in other sets and rarities\. Show other versions/); assert.equal(tries.length, 0);
  assert.doesNotMatch(hub().page(), /Other versions/);
  const ui = harness("CardHub.tsx", {versions, busy: false}, {}, {exportName: "Versions"}), tick = async () => { await new Promise(r => setImmediate(r)); ui.update({}); };
  ui.click("Show other versions"); await tick(); assert.match(text(ui.html), /couldn’t look them up just now\. Try again/);
  ui.click("Try again"); await tick(); assert.match(text(ui.html), /Shiny Treasure ex · 115\/190 RR/); ui.find(n => n.type === "button")[0].props.onClick(); assert.deepEqual(opened, [other.card_id]);
});

test("a card's page starts over when another card opens on it", () => {
  const {h} = hub(); open(h, "ebay-1035"); assert.equal(rowOf(h, "ebay-1035").props.open, true);
  h.update({cardId: cardId + "x"}); h.update({cardId}); assert.equal(rowOf(h, "ebay-1035").props.open, false);
});

test("the page says how many SNKRDUNK listings it read, and that a cheaper one may exist", () => {
  // Walkthrough 3 (2026-12-09): the cheapest SNKRDUNK PSA 10 was ¥190,000 against $200 to $359 on eBay.
  assert.match(hub({filters: "FILTERS"}).page(), /Shops and filters Pot read 2 SNKRDUNK listings, not every one: a cheaper copy may be listed there\. FILTERS/);
  assert.doesNotMatch(hub({offers: [shopify, ebay], filters: "FILTERS"}).page(), /SNKRDUNK listing/);
});

test("with no certificate in the seller's text, the offer says so and doesn't claim the listing has none", () => {
  const {h} = hub(); open(h, "snkr-152k");
  assert.match(detail(h), /PSA certificate Not in the seller’s text/); assert.doesNotMatch(detail(h), /Not in the listing/);
});

test("on a phone the page is one column, and nothing in it is wider than the screen", () => {
  assert.match(css, /\.frame\{container-type:inline-size\}/); assert.match(css, /@container \(min-width:\s*\d+px\)/); assert.match(css, /width:\s*min\(48%,\s*180px\)/);
  const dock = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/PrivateWorkspace.module.css"), "utf8");
  assert.match(dock, /\.cardScroll\s*\{[^}]*position:\s*relative/, "hidden labels scroll with the page instead of stretching the document");
  assert.match(dock, /\.dock>\.tool \{ display: flex; width: min\(100%, 710px\); margin-inline: auto; \}/, "Stop sits with the composer");
});

test("the shopper page takes the Buy&Ship route from the offer, not from whether a request is running", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/MobileAgent.tsx"), "utf8");
  const quotable = /const hubQuotable=[^;]+;/.exec(source)?.[0] || "";
  assert.match(quotable, /hubQuotableOffer\(/); assert.doesNotMatch(quotable, /canMutate|busy/, "a running request must not take the route away");
});
