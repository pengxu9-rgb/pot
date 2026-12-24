"use strict";
// Readiness check of 2026-12-24 (pot#144 and pot#145): what the offer screen lost, mixed up or left out. The first was seen
// live: the list closed and opened again went from 15 offers to 7, without the ones a shopper can check out at, and two
// suspiciously cheap ones lost their warning and came first.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const {shopifyProduct} = require("./helpers/journey/offers.cjs");
const component = require("./helpers/shopifyBuyingUiHarness.cjs"), hook = require("./helpers/shopifyHookHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs"), {disclosures, cautions, fingerprint} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, now, product} = require("./shopifyCatalogSamples.cjs");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = html => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const FIRST = /^Shopify offer, \$1,329\.99/, SECOND = /^Shopify offer, \$1,495\.00/;
const SHOPS = () => [shopifyProduct({title: "Umbreon VMAX 215/203 Evolving Skies Alt Art PSA 9", amount: 132999, shop: "1"}),
  shopifyProduct({title: "Umbreon VMAX (Alternate Art Secret) 215/203 PSA 9 MINT", amount: 149500, shop: "2"})];
// A shop whose Shopify answers can be changed on the way: `refuse(payload)` gives an error code, or nothing.
function shop({products = SHOPS(), slow = 0} = {}) {
  const base = scenes.offers(), backend = createBackend({catalog: scenes.catalog(), offers: {...base, shopify: () => products}}), answer = backend.fetch;
  const at = {products, refuse: () => null, reads: 0};
  backend.fetch = async (url, init) => {
    const route = String(url).split("/pokemon-collector/")[1], payload = init?.body ? JSON.parse(init.body) : {};
    const shopify = route === "commerce/research" && payload.platforms?.includes("shopify");
    if (shopify) { at.reads++; if (slow) await pause(slow); }
    const code = shopify || route === "shopify-choice" ? at.refuse(route, payload) : null;
    return code ? new Response(JSON.stringify({error: code, retry_after: 60}), {status: code === "shopify_rate_limited" ? 429 : 409}) : answer(url, init);
  };
  return Object.assign(at, {backend, page: openShopper(backend)});
}
async function atOffers(options) {
  const at = shop(options), {page} = at;
  await page.settle(); await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
  await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.settle(20);
  return at;
}
const rows = page => page.find(n => n.type === "button" && /Open details$/.test(n.props?.["aria-label"] || "")).map(n => n.props["aria-label"]);
const shopify = page => rows(page).filter(label => /^Shopify/.test(label));
const summaries = page => page.find(n => n.type === "details" && /Your saved Shopify listing/.test(JSON.stringify(n.children))).map(n => n.props.open);

test("the list opened again, by any button, has the Shopify offers it had, read once per opening", async () => {
  const at = await atOffers(), {page} = at;
  try {
    const before = rows(page); assert.equal(shopify(page).length, 2); assert.equal(at.reads, 1);
    let reads = 1;
    for (const [button, options] of [["Compare buying options", {index: -1}], ["View listings", {}]]) {
      await page.back(); const all = page.buttons(button).filter(n => !n.props.disabled);
      await page.tap(button, {index: options.index === -1 ? all.length - 1 : 0}); await page.settle(30);
      assert.deepEqual(rows(page), before, button); assert.equal(at.reads, ++reads, `${button}: one read`);
      assert.match(page.hub, /You can go straight to the store’s checkout/);
    }
  } finally { page.close(); }
});

test("a Shopify check that fails says so where the offers are, is not repeated by itself, and can be asked for again", async () => {
  const at = shop(), {page} = at; at.refuse = route => route === "commerce/research" ? "shopify_rate_limited" : null;
  try {
    await page.settle(); await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.settle(60);
    assert.equal(at.reads, 1, "a refused read is never repeated at once");
    assert.match(page.hub, /Shopify’s offers aren’t in this list\. Shopify temporarily limited this check\./);
    assert.match(page.hub, /Pot couldn’t check .*Shopify stores.*, so there may be offers it hasn’t seen\./); assert.doesNotMatch(page.hub, /No offers yet for this card/);
    at.refuse = () => null; await page.tap("Check Shopify again"); await page.settle(30);
    assert.equal(at.reads, 2); assert.equal(shopify(page).length, 2); assert.doesNotMatch(page.hub, /aren’t in this list/);
    // A refresh that fails keeps the prices on screen, and says they are the earlier ones.
    at.refuse = route => route === "commerce/research" ? "shopify_unavailable" : null;
    await page.tap("Refresh offers"); await page.settle(30);
    assert.equal(shopify(page).length, 2); assert.match(page.hub, /Refresh failed\. The previous prices are still shown\./);
  } finally { page.close(); }
});

test("a check that found nothing is not called unfinished", async () => {
  const at = await atOffers({products: []}), {page} = at;
  try {
    assert.doesNotMatch(page.hub, /aren’t in this list/); await page.back(); await page.tap("View listings"); await page.settle(30);
    assert.doesNotMatch(page.hub, /aren’t in this list/); assert.equal(at.reads, 2);
  } finally { page.close(); }
});

test("a request Pot declines shows its reason with that listing only, never with the one saved before", async () => {
  const at = await atOffers(), {page} = at;
  try {
    await page.tap(FIRST); await page.tap("Ask Buy&Ship to buy it"); await page.settle(40); assert.match(page.hub, /Prepare Buy&Ship details/);
    at.refuse = (route, payload) => route === "shopify-choice" && payload.action === "select" ? "shopify_choice_offer_unavailable" : null;
    await page.tap("All offers"); await page.tap(SECOND); await page.tap("Ask Buy&Ship to buy it"); await page.settle(40);
    const reason = /doesn’t confirm this listing’s stock and price/;
    assert.match(page.hub, reason);
    await page.tap("All offers"); assert.match(page.hub, /Your saved Shopify listing/); assert.doesNotMatch(page.hub, reason, "the saved listing is the first one");
    await page.tap(FIRST); assert.doesNotMatch(page.hub, reason); assert.match(page.hub, /Prepare Buy&Ship details/);
    await page.tap("Prepare Buy&Ship details"); await page.settle(40); assert.match(page.hub, /Copy details for Buy&Ship/, "and it still works");
  } finally { page.close(); }
});

test("a price Pot reads anew is the price everywhere: the offer, its checkout and the list", async () => {
  const at = await atOffers(), {page} = at;
  try {
    await page.tap(FIRST); at.products[0].variants[0].price.amount = 169999;
    await page.tap("Ask Buy&Ship to buy it"); await page.settle(40);
    assert.match(page.hub, /The offer changed/); assert.match(page.hub, /Item price ?\$1,699\.99/); assert.doesNotMatch(page.hub, /\$1,329\.99/);
    await page.tap("Confirm changes"); await page.settle(40);
    assert.match(page.hub, /Item price ?\$1,699\.99/); assert.doesNotMatch(page.hub, /\$1,329\.99/); assert.match(page.hub, /Prepare Buy&Ship details/);
    await page.tap("All offers");
    assert.ok(rows(page).some(label => /^Shopify offer, \$1,699\.99/.test(label))); assert.ok(!rows(page).some(label => FIRST.test(label)));
    assert.match(page.hub, /\$1,699\.99.*Over budget/, "and it is held to the budget");
  } finally { page.close(); }
});

test("'Review selected Shopify offer' opens at that listing, and stays open while the offers arrive", async () => {
  const at = await atOffers({slow: 40}), {page} = at;
  try {
    await page.settle(60); await page.tap(FIRST); await page.tap("Ask Buy&Ship to buy it"); await page.settle(60);
    await page.back(); assert.deepEqual(summaries(page), [false], "folded above the list"); await page.back();
    await page.tap("Review selected Shopify offer"); assert.deepEqual(summaries(page), [true]);
    await page.settle(80); assert.equal(shopify(page).length, 2); assert.deepEqual(summaries(page), [true]);
  } finally { page.close(); }
});

test("the Buy&Ship request starts from the place the shopper ships to", async () => {
  const at = await atOffers(), {page} = at;
  try {
    await page.tap(FIRST); await page.tap("Ask Buy&Ship to buy it"); await page.settle(40);
    const select = page.find(n => n.type === "select" && n.props["aria-label"] === "Shopify BNS destination")[0];
    assert.match(page.hub, /Ship to ?Hong Kong/); assert.equal(select.props.value, "HK");
    // Only saved preferences change the place, which no journey here answers: that the page hands its own over is read from it.
    const agent = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../src/components/creator/pokemon/shopper/MobileAgent.tsx"), "utf8");
    assert.ok(agent.includes("shipTo={{country:a.flow.country,state:a.flow.region}}"));
  } finally { page.close(); }
});

// The parts alone.
const HUB = {identity: null, cardId: card.card_id, clock: now, requestedPsaGrade: "10", gradeLabel: "PSA 10", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set",
  watching: false, onWatch() {}, onEditTerms() {}, quotable: () => false, storeCheckout: true, onQuote() {}, busy: false};
const offerOf = change => { const p = product(); change?.(p.variants[0], p); return normalizeCatalog({products: [p]}, card, {now}).offers[0]; };
function opened(offer, extra = {}) {
  const h = component("CardHub.tsx", {...HUB, offers: [offer], ...extra});
  h.find(n => typeof n.props?.onOpen === "function")[0].props.onOpen(); h.update({}); return h;
}

test("what the store says about its photos and certificate stands right above the way to pay", () => {
  const plain = offerOf(), said = offerOf((v, p) => { p.description = {plain: "Stock photos used. The certification number may vary."}; });
  assert.deepEqual(disclosures(plain), []); assert.equal(disclosures(said).length, 2); assert.equal(cautions(said).length, 2);
  assert.doesNotMatch(text(opened(plain).html), /The store says/);
  const html = text(opened(said).html), pay = html.indexOf("Check out on the store ", html.indexOf("Item price"));
  for (const line of disclosures(said)) { const at = html.indexOf(line); assert.ok(at > html.indexOf("Item price") && at < pay, line); }
  // A stock photo shows no slab of this card, and a number the store says may vary is not this card's.
  const slab = structuredClone(said); slab.certificate_number_claim = null; slab.certificate = {...slab.certificate, number_claim: null, status: "number_missing"};
  const own = structuredClone(slab); own.shopify_catalog.stock_photo_disclosed = false;
  const research = normalizeCatalog({products: [product()]}, card, {now}); // photos may be shown, as live
  assert.match(text(opened(own, {research}).html), /on the slab in the photos/); assert.doesNotMatch(text(opened(slab, {research}).html), /on the slab in the photos/);
  const numbered = structuredClone(said); numbered.certificate_number_claim = "12345678"; assert.match(text(opened(numbered).html), /#12345678 · the store says it may differ/);
  // Without a checkout link the way to pay is the store's page: said there too.
  const page = structuredClone(said); page.shopify_catalog.checkout_url = null; assert.match(text(opened(page).html), /stock photos, not this card\..*View on the store/);
});

test("the checkout note names the place, and says which stores Pot looks for", () => {
  assert.match(text(opened(offerOf()).html), /Check there that it ships to Hong Kong: Pot only looks for stores that ship to the United States\./);
  assert.match(text(opened(offerOf(), {shipToLabel: "United States · CA"}).html), /one of this item\. Check there that it ships to you\./);
});

const CHAT = "11111111-1111-4111-8111-111111111111";
async function chosen(offer) {
  const at = Date.now(), iso = ms => new Date(ms).toISOString(), c = offer.shopify_catalog;
  return {schema: "pokemon.shopify-choice.v1", status: "selected", version: 2, busy: false, choice: {choice_id: "22222222-2222-4222-8222-222222222222", version: 2, conversation_id: CHAT, card_id: card.card_id,
    product_id: c.product_id, variant_id: c.variant_id, merchant_id: c.merchant_id, fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at,
    selected_at: iso(at), expires_at: iso(at + 1800000), retention_expires_at: iso(at + 86400000)}, offer, warnings: []};
}
test("a request from a place Buy&Ship doesn't cover is not sent to Hong Kong unasked", async t => {
  const offer = offerOf(), asked = [], controller = {result: await chosen(offer), pending: "", error: "", hidden: false, offerKnown: true, setAside: null, clear() {}, release() {}, restore() {}, recheck() {}, confirm() {}, direct() {}, bns: to => asked.push(to), guard: () => true};
  const panel = shipTo => { const ui = component("ShopifyBuyingPaths.tsx", {controller, listing: offer.shopify_catalog.variant_id, shipTo}); t.after(() => ui.dispose()); return ui; };
  const prepare = ui => ui.find(n => n.type === "button" && n.props.children === "Prepare Buy&Ship details")[0], to = ui => ui.find(n => n.type === "select")[0].props.value;
  const us = panel({country: "US", state: "CA"}); assert.equal(to(us), "US"); prepare(us).props.onClick();
  const hk = panel({country: "HK", state: ""}); assert.equal(to(hk), "HK"); assert.doesNotMatch(hk.html, /only\. Choose one/); prepare(hk).props.onClick();
  assert.equal(JSON.stringify(asked), '[{"country":"US","state":"CA"},{"country":"HK"}]');
  const sg = panel({country: "SG", state: ""}); assert.equal(to(sg), ""); assert.equal(prepare(sg).props.disabled, true);
  assert.match(text(sg.html), /Buy&Ship takes requests for Hong Kong and the United States only\. Choose one if you can receive the card there\./);
  assert.equal(to(panel(undefined)), "HK", "a page that names no place");
});

test("a message about another listing doesn't stand under this one, but what it blocks is said", async t => {
  const offer = offerOf(), base = {result: await chosen(offer), pending: "", hidden: false, offerKnown: true, setAside: null, clear() {}, release() {}, restore() {}, recheck() {}, confirm() {}, direct() {}, bns() {}, guard: () => true};
  const mine = offer.shopify_catalog.variant_id, other = "gid://shopify/ProductVariant/999";
  const html = (controller, listing) => { const ui = component("ShopifyBuyingPaths.tsx", {controller: {...base, ...controller}, listing}); t.after(() => ui.dispose()); return text(ui.html); };
  for (const listing of [mine, undefined]) {
    assert.doesNotMatch(html({error: "DECLINED", errorSettled: true, errorListing: other}, listing), /DECLINED|read your saved listing again/);
    assert.match(html({error: "DECLINED", errorSettled: false, errorListing: other}, listing), /Pot needs to read your saved listing again\. Reopen saved listing/);
    assert.match(html({error: "DECLINED", errorSettled: true, errorListing: mine}, listing), /DECLINED/); assert.match(html({error: "DECLINED"}, listing), /DECLINED/);
  }
});

test("a first request Shopify holds back is not called saved", async t => {
  const offer = normalizeCatalog({products: [product()]}, card).offers[0];
  const h = hook("shopper/useShopifyChoice.ts", {props: {enabled: true, conversationId: CHAT, cardId: card.card_id, offers: [offer], requestedGrade: "10",
    transport: async (_op, p) => { if (p.action === "current") return {schema: "pokemon.shopify-choice.v1", status: "empty", version: 0, busy: false, choice: null}; throw Object.assign(Error("x"), {code: "shopify_rate_limited", retryAfter: 30}); }}});
  t.after(() => h.dispose()); await h.settle(); await h.value.choose(offer); await h.settle();
  assert.match(h.value.error, /^Shopify is limiting listing checks right now\. Ask for this listing again in about 30 seconds\.$/);
});
