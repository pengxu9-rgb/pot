"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {cardId, clock, listing, candidate} = require("./comparisonQualitySamples.cjs");

// The same labeled synthetic Charizard ex SAR listings as card-hub-offers, rendered
// as a shopper in Hong Kong with a PSA 10 search would see them.
const snkr = listing("snkr-152k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/1", price_minor: 152000, currency: "JPY"});
const mercariCheck = Object.assign(candidate("mercari-139k"), {price_minor: 139000});
const CHECKOUT = "https://kanto-breaks.example/cart/1049:1?_gsid=synthetic";
const shopify = listing("shop-1049", {source: "shopify", url: "https://kanto-breaks.example/products/charizard", price_minor: 104900, currency: "USD", shopify_catalog: {checkout_url: CHECKOUT}});
const ebay = listing("ebay-1035", {source: "ebay_us", url: "https://www.ebay.com/itm/1", price_minor: 103500, currency: "USD"});
const psa9 = listing("snkr-psa9", {source: "snkrdunk", price_minor: 62000, grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}});
const offers = [ebay, mercariCheck, psa9, shopify, snkr];

function hub(extra = {}) {
  const calls = {quote: [], store: [], watch: 0, terms: 0};
  const h = harness("CardHub.tsx", {identity: null, offers, cardId, clock, requestedPsaGrade: "10",
    gradeLabel: "PSA 10", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false,
    onWatch: () => calls.watch++, onEditTerms: () => calls.terms++, quotable: o => o.source === "snkrdunk",
    storeCheckout: true, onQuote: id => calls.quote.push(id), onAskForwarder: o => calls.store.push(o.offer_id),
    busy: false, ...extra});
  return {h, calls};
}
const rowFor = (h, id) => h.find(n => typeof n.props?.onOpen === "function" && n.props.row?.id === id)[0];
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the hub lists every platform's offers in one place, grouped, with the cheapest exact match marked", () => {
  const {h} = hub();
  const page = text(h.html);
  assert.match(page, /5 offers/);
  assert.match(page, /Cheapest exact match about ¥157,320 on SNKRDUNK\./);
  assert.match(page, /Exact match · 3/);
  assert.match(page, /Needs checking · 1/);
  assert.match(page, /Other printings and grades · 1/);
  assert.doesNotMatch(page, /¥62,000/, "other grades stay folded until asked for");
  assert.match(page, /ranked within it/, "mixed currencies are said, never converted");
  for (const route of ["Buy&amp;Ship buys it", "Store checkout ↗", "Buy on eBay ↗"]) assert.ok(h.html.includes(route), route);
  assert.equal(rowFor(h, "snkr-152k").props.accent, true);
  assert.equal(rowFor(h, "ebay-1035").props.accent, false);
  h.find(n => n.type === "button" && n.props["aria-expanded"] === false)[0].props.onClick();
  h.update({});
  assert.match(text(h.html), /¥62,000/);
});

test("the shopper's terms and Watch are one tap away", () => {
  const {h, calls} = hub();
  assert.match(text(h.html), /Grade PSA 10 Ship to Hong Kong Budget Not set/);
  h.find(n => n.type === "button" && n.props["aria-pressed"] === false)[0].props.onClick();
  assert.equal(calls.watch, 1);
  h.update({watching: true});
  assert.match(text(h.html), /In your Watchlist/);
});

test("opening a forwarder offer shows why it matches, the route, the ship-to and the exact-price step", () => {
  const {h, calls} = hub();
  rowFor(h, "snkr-152k").props.onOpen();
  h.update({});
  const page = text(h.html);
  assert.match(page, /All offers/);
  assert.match(page, /Why this is your card/);
  assert.match(page, /Buy&amp;Ship buys it for you/);
  // A filler promise, gone after the 2026-12-09 walkthrough.
  assert.doesNotMatch(page, /More forwarders/);
  assert.match(page, /Ship to Hong Kong/);
  assert.match(page, /Estimated price ~¥157,320/);
  assert.match(page, /Get exact price/);
  const detail = h.find(n => typeof n.props?.onQuote === "function")[0];
  detail.props.onQuote(detail.props.row.id);
  assert.deepEqual(calls.quote, ["snkr-152k"]);
  detail.props.onBack();
  h.update({});
  assert.match(text(h.html), /5 offers/);
});

test("store and eBay offers send the shopper to the right place, never to a forwarder", () => {
  const {h} = hub();
  rowFor(h, "shop-1049").props.onOpen();
  h.update({});
  assert.match(text(h.html), /Check out on the store/);
  assert.ok(h.html.includes(`href="${CHECKOUT}"`), "one tap opens the store's checkout");
  assert.doesNotMatch(text(h.html), /Get exact price|More forwarders/);
  h.find(n => typeof n.props?.onBack === "function")[0].props.onBack();
  h.update({});
  rowFor(h, "ebay-1035").props.onOpen();
  h.update({});
  const page = text(h.html);
  assert.match(page, /Buy on eBay/);
  assert.match(page, /The site shows the final price, including delivery\./);
  assert.doesNotMatch(page, /Get exact price/);
});

test("an empty check says so and offers to check again", () => {
  const {h} = hub({offers: [], onRefresh: () => {}});
  const page = text(h.html);
  assert.match(page, /0 offers/);
  assert.match(page, /No offers yet for this card\./);
  assert.match(page, /Check offers/);
});

test("the hub hands the Watchlist one list per settled check, not one per render or while checking", () => {
  const listed = [];
  const {h} = hub({busy: true, onListed: list => listed.push(list.exact.map(r => r.id))});
  assert.equal(listed.length, 0, "nothing is recorded while a check is still running");
  h.update({busy: false});
  h.update({offers: [...offers]});
  assert.equal(listed.length, 1, "a new array with the same offers is not a new check");
  assert.deepEqual([...listed[0]], ["snkr-152k", "ebay-1035", "shop-1049"]);
  h.update({offers: offers.filter(o => o.offer_id !== "ebay-1035")});
  assert.equal(listed.length, 2);
});

// Live walkthrough (2026-12-08) follow-ups.
const snkrCheck = Object.assign(candidate("snkr-check"), {source: "snkrdunk", url: "https://snkrdunk.com/apparels/3", price_minor: 44999, currency: "JPY"});

test("while the exact price is being got, the offer stays on Buy&Ship with the getting step, not the listing link", () => {
  const panel = offer => offer.offer_id === "snkr-152k" ? {exact: false, node: "PANEL-GETTING"} : null;
  const {h} = hub({quotePanel: panel});
  rowFor(h, "snkr-152k").props.onOpen();
  h.update({busy: true});
  const page = text(h.html);
  assert.match(page, /Buy&amp;Ship buys it for you/);
  assert.match(page, /Estimated price ~¥157,320.*PANEL-GETTING/);
  assert.doesNotMatch(page, /Buy on SNKRDUNK|Item price/);
});

test("a list price with SNKRDUNK's fee says so, and the listing's detail gives both prices", () => {
  const {h} = hub({offers: [snkr, snkrCheck], quotable: o => o.offer_id === "snkr-152k"});
  assert.match(text(h.html), /~¥157,320 with 3.5% fee · ¥152,000 item/);
  rowFor(h, "snkr-check").props.onOpen();
  h.update({});
  const page = text(h.html);
  assert.match(page, /Item price ¥44,999/);
  assert.match(page, /About ¥46,574 with SNKRDUNK’s 3.5% fee \(¥1,575\), as in the list\./);
});

test("an offer that needs checking says why it has no exact price, instead of promising more forwarders", () => {
  const {h} = hub({offers: [snkr, snkrCheck], quotable: o => o.offer_id === "snkr-152k"});
  rowFor(h, "snkr-check").props.onOpen();
  h.update({});
  const page = text(h.html);
  assert.match(page, /No exact price for this one yet: Pot asks Buy&amp;Ship only about listings it can match to your card/);
  assert.doesNotMatch(page, /More forwarders are on the way|Get exact price/);
});

test("the shopper page takes the Buy&Ship route from the offer, and hides the old sheet footer under the hub", () => {
  const source = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../src/components/creator/pokemon/shopper/MobileAgent.tsx"), "utf8");
  const quotable = /const hubQuotable=[^;]+;/.exec(source)?.[0] || "";
  assert.match(quotable, /hubQuotableOffer\(/);
  assert.doesNotMatch(quotable, /canMutate|busy/, "a running request must not take the route away");
  const footer = source.slice(0, source.indexOf("<footer className={s.sheetFooter"));
  assert.match(footer.slice(footer.lastIndexOf("{a.sheet===\"compare\"")), /^\{a\.sheet==="compare"&&!hub&&/);
});

test("Watch says it is saving while the Watchlist is updated, instead of only dimming", () => {
  const {h} = hub({watchPending: true});
  const button = h.find(n => n.type === "button" && n.props["aria-pressed"] === false)[0];
  assert.equal(button.props.disabled, true);assert.equal(button.props["aria-busy"], true);
  assert.match(text(h.html), /Adding to Watchlist…/);
  h.update({watching: true});
  assert.match(text(h.html), /Removing…/);
  h.update({watchPending: false});
  assert.match(text(h.html), /In your Watchlist/);
});

test("Watch never names the opposite action while its save settles", () => {
  // Live walkthrough 2026-12-09: the list confirmed the add before the save task ended, so the button read "Removing…".
  const {h} = hub({watchPending: true, watchIntent: "add", watching: false});
  assert.match(text(h.html), /Adding to Watchlist…/);
  h.update({watching: true});
  assert.doesNotMatch(text(h.html), /Removing…|Adding/);assert.match(text(h.html), /In your Watchlist/);
  const button = h.find(n => n.type === "button" && n.props["aria-pressed"] === true)[0];
  assert.equal(button.props.disabled, true);assert.equal(button.props["aria-busy"], undefined);
  h.update({watchIntent: "remove", watching: true});
  assert.match(text(h.html), /Removing…/);
  h.update({watching: false});
  assert.doesNotMatch(text(h.html), /Removing…|Adding/);assert.match(text(h.html), /\bWatch\b/);
});

test("the pin icon stays inside its sentence", () => {
  const css = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../src/components/creator/pokemon/shopper/CardHub.module.css"), "utf8");
  assert.match(css, /\.fine>svg\{display:inline-block;/);
});

test("reopening the hub for the same card reads Shopify again when closing cleared it; Stop sits with the composer", () => {
  const fs = require("node:fs"), path = require("node:path");
  const agent = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/MobileAgent.tsx"), "utf8");
  const reopen = /function reopenCompare\(\)\{[\s\S]*?\n  \}/.exec(agent)?.[0] || "";
  assert.match(reopen, /a\.setSheet\("compare"\)/);
  assert.match(reopen, /a\.shopify\.released\?\.reason==="closed"[^;]*readShopifyAgain\(\)/);
  assert.ok(agent.includes('onClick={()=>sameAnchor?reopenCompare():void researchSellerListings(card)}'));
  const dock = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/PrivateWorkspace.module.css"), "utf8");
  assert.match(dock, /\.dock>\.tool \{ display: flex; width: min\(100%, 710px\); margin-inline: auto; \}/);
});

test("an open offer takes the whole sheet: listing and buying column side by side on a wide one", () => {
  const css = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../src/components/creator/pokemon/shopper/CardHub.module.css"), "utf8");
  assert.match(css, /\.hub\.solo\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(css, /\.solo \.detailBody\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(340px,420px\)/);
  // Walkthrough 3: the listing stays in view beside a long order review, and never hides its own end.
  assert.match(css, /\.solo \.detailMain\{position:sticky;top:16px;max-height:calc\(100dvh - 32px\);overflow-y:auto/);
  assert.match(css, /\.solo \.photos\{grid-template-columns:none;grid-auto-flow:column/);
  const {h} = hub();
  rowFor(h, "snkr-152k").props.onOpen();
  h.update({});
  const frame = h.find(n => typeof n.props?.className === "string" && n.props.className.includes("solo"));
  assert.equal(frame.length, 1);
  assert.match(h.html, /class="detailBody"><div class="detailMain">/);
  assert.match(h.html, /<div class="detailBuy">.*How you buy/s);
});

test("other checks can put their summary under the hub headline", () => {
  let element = "unset";
  const {h} = hub({summarySlot: el => { element = el; }});
  const slot = h.find(n => n.props?.className === "summary");
  assert.equal(slot.length, 1);
  assert.equal(typeof slot[0].ref, "function");
  const none = hub().h.find(n => n.props?.className === "summary");
  assert.equal(none.length, 0);
});

// Walkthrough 3 (2026-12-09): the cheapest SNKRDUNK PSA 10 was ¥190,000 against $200 to $359 on eBay; Pot reads a few
// SNKRDUNK copies per check, so the hub says so.
test("the hub says how many SNKRDUNK listings it read, and that a cheaper one may exist", () => {
  const page = text(hub().h.html);
  assert.match(page, /Pot read 2 SNKRDUNK listings, not every one: a cheaper copy may be listed there\./);
  const none = text(hub({offers: [shopify, ebay]}).h.html);
  assert.doesNotMatch(none, /SNKRDUNK listing/);
});

// Walkthrough 4 (2026-12-09): a $40 "PSA10 Mew ex SAR" against asks of $172 and up.
test("an ask far below the rest says so in its row and in its detail", () => {
  const {shop} = require("./helpers/shopifyAskSamples.cjs");
  const {h} = hub({offers: [shop("too-cheap", 40), shop("a", 172), shop("b", 277), shop("c", 360)]});
  assert.match(text(h.html), /\$40\.00 .*Far below the other 3 USD asks · check it’s genuine and the same card/);
});

// Walkthrough 4 (2026-12-09): a slab photo showed a readable certificate while the detail said "Not in the listing".
test("with no certificate in the seller's text, the detail says so and doesn't claim the listing has none", () => {
  const {h} = hub();
  rowFor(h, "snkr-152k").props.onOpen();
  h.update({});
  const page = text(h.html);
  assert.match(page, /PSA certificate (?:Not in the seller’s text · it may be on the slab in the photos|Not in the seller’s text)/);
  assert.doesNotMatch(page, /Not in the listing/);
  // Which line a slab and an ungraded copy get is walked in tests/shopper-journeys.test.cjs (walkthroughs 3–5).
});
