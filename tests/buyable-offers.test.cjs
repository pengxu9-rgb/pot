"use strict";
// Live 2026-12-16 (Peng): "lots of messy buy options, but none of them is really buyable". Every Shopify row said "Store
// checkout", and each one ended at "Checkout link unavailable": Pot refused every link Shopify gave it.
const test = require("node:test"), assert = require("node:assert/strict");
const React = require("react");
const catalog = require("../src/lib/pokemon/shopifyCatalog.cjs"), server = require("../src/lib/pokemon/shopifyCatalogServer.cjs");
const {fingerprint, cautions} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {hubBuyLine} = require("../src/lib/pokemon/cardHubOffers.cjs");
const component = require("./helpers/shopifyBuyingUiHarness.cjs"), hook = require("./helpers/shopifyHookHarness.cjs");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const {card, now, product} = require("./shopifyCatalogSamples.cjs");
const SELLER = "https://synthetic-cards.example.org", ID = "gid://shopify/ProductVariant/90071992547409931234", N = "90071992547409931234";
const offerWith = link => { const p = product(); p.variants[0].checkout_url = link; return catalog.normalizeCatalog({products: [p]}, card, {now}).offers[0]; };

test("the links Shopify sends are kept exactly as sent", () => {
  for (const link of [
    // What its catalog returned to us (2026-10-30 sample).
    `${SELLER}/cart/${N}:1?_gsid=AbC-1_2.3&utm_source=shopify&utm_medium=catalog`,
    // Its published example (shopify.dev, Global Catalog, read 2026-12-24).
    `https://synthetic-store.myshopify.com/buy/${N}:1?ucp/version=2026-08-25&attribution/utm_source=shopify&attribution/utm_medium=catalog&attribution/click_id_tag=_gsid&attribution/click_id_value=x-1&_gsid=x-1`,
    `https://synthetic-store.myshopify.com/buy/${N}:1?ucp%2Fversion=2026-08-25&_gsid=x`,
    `${SELLER}/cart/${N}:1?payment=shop_pay&_gsid=x`, `https://www.synthetic-cards.example.org/cart/${N}:1`,
  ]) assert.equal(catalog.merchantCheckoutUrl(link, SELLER, ID), link, link);
});

test("a link for another item, more than one, another site, or one that changes the order is refused", () => {
  for (const link of [`${SELLER}/cart/1:1`, `${SELLER}/buy/${N}:2`, `${SELLER}/cart/${N}:1,1:1`, `${SELLER}/buy/${N}:1/extra`,
    `https://elsewhere.example.org/cart/${N}:1`, `https://myshopify.com/cart/${N}:1`, `https://a.b.myshopify.com/cart/${N}:1`, `https://synthetic-store.myshopify.com.example.org/cart/${N}:1`, `http://synthetic-store.myshopify.com/cart/${N}:1`,
    ...["discount=X", "return_to=https://elsewhere.example.org", "checkout[email]=a", "attributes[x]=1", "note=x", "selling_plan=1", "_gsid=a&_gsid=b", "_GSID=a", "attribution/=x", "utm_=x", "quantity=2", "utm_source=a;discount=X"].map(q => `${SELLER}/cart/${N}:1?${q}`),
  ]) assert.equal(catalog.merchantCheckoutUrl(link, SELLER, ID), null, link);
});

test("a link to another store's Shopify host is refused where Shopify names the seller's own", () => {
  assert.match(offerWith("https://synthetic.myshopify.com/buy/1:1?_gsid=x").shopify_catalog.checkout_url, /synthetic\.myshopify/);
  assert.equal(offerWith("https://another-store.myshopify.com/buy/1:1?_gsid=x").shopify_catalog.checkout_url, null);
});

test("a refused link is counted in the log by reason, never shown there, and its listing still shows", async t => {
  const lines = [], original = console.warn; console.warn = line => lines.push(JSON.parse(line)); t.after(() => { console.warn = original; });
  const bad = product({id: "1"}), good = product({id: "2", shop: "2"}), none = product({id: "3", shop: "3"}), bundle = product({id: "4", shop: "4"});
  bad.variants[0].checkout_url += "&discount=SYNTHETIC-CODE"; delete none.variants[0].checkout_url; bundle.variants[0].requires = {components: true};
  const read = products => server.query({card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"]}, {card, now, fetchImpl: async () => new Response(JSON.stringify({result: {structuredContent: {products}}}))});
  const r = await read([bad, good, none, bundle]);
  assert.deepEqual(r.offers.map(o => !!o.shopify_catalog.checkout_url), [false, true, false, false]);
  assert.equal(lines.length, 1); const {duration_ms, ...line} = lines[0]; assert.ok(Number.isInteger(duration_ms));
  assert.deepEqual(line, {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "checkout_links_refused", refused: {link_parameter: 1, bundle_only: 1}});
  await read([good, none]); assert.equal(lines.length, 1, "a link Shopify didn't give is no refusal");
});

test("a new tracking value, another link form or no link is no change to confirm; choices saved before still match", async () => {
  const link = q => `${SELLER}/cart/1:1?_gsid=${q}`, first = await fingerprint(offerWith(link("a")));
  for (const other of [link("b"), "https://synthetic.myshopify.com/buy/1:1?_gsid=c", undefined]) assert.equal(await fingerprint(offerWith(other)), first, String(other));
  const changed = offerWith(link("a")); changed.price_minor++; assert.notEqual(await fingerprint(changed), first);
  // What a choice saved before 2026-12-24 was bound with: the same listing, its link always null.
  const old = offerWith(undefined); assert.equal(old.shopify_catalog.checkout_url, null); assert.equal(await fingerprint(old), first);
});

test("one line says what can be bought here", () => {
  const rows = (...kinds) => ({exact: kinds.slice(0, 1).map(kind => ({route: {kind}})), check: kinds.slice(1).map(kind => ({route: {kind}})), other: []});
  assert.equal(hubBuyLine(rows("link", "link")), "Pot can’t check out for any of these. Each opens on the seller’s own site, where you buy it yourself.");
  assert.equal(hubBuyLine(rows("store", "store")), "You can go straight to the store’s checkout for all of these.");
  assert.equal(hubBuyLine(rows("store", "link", "link")), "You can go straight to the store’s checkout for 1 of these. The other 2 open on the seller’s own site.");
  assert.equal(hubBuyLine(rows("store", "forwarder", "forwarder", "link")), "You can go straight to the store’s checkout for 1 of these. Buy&Ship can buy 2 of these for you. The other one opens on the seller’s own site.");
  // It counts what the heading counts: live-like, 3 to buy among "5 offers", 2 of them set aside.
  assert.equal(hubBuyLine({...rows("store", "store", "store"), other: [{route: {kind: "link"}}, {route: {kind: "link"}}]}), "You can go straight to the store’s checkout for 3 of these. The other 2 open on the seller’s own site.");
  // A forwarder listing read too long ago may be buyable again once refreshed.
  const old = {route: {kind: "link"}, offer: {source: "mercari"}, fresh: {stale: true}};
  assert.equal(hubBuyLine({exact: [old], check: [], other: []}), "Refresh offers to see how you can buy this one: it was checked too long ago.");
  assert.equal(hubBuyLine({exact: [old, old], check: [{route: {kind: "store"}}, {route: {kind: "link"}, offer: {source: "ebay"}, fresh: {stale: true}}], other: []}),
    "You can go straight to the store’s checkout for 1 of these. Refresh offers to see how you can buy 2 of these: they were checked too long ago. The other one opens on the seller’s own site.");
  assert.equal(hubBuyLine({exact: [], check: [], other: [{route: {kind: "store"}}]}), null, "set-aside rows are not for buying");
});

test("the panel gives one caution, and a second only for what this listing discloses", () => {
  assert.equal(cautions(undefined).length, 1); assert.equal(cautions(offerWith(undefined)).length, 1);
  const both = offerWith(undefined); both.shopify_catalog.stock_photo_disclosed = true; both.shopify_catalog.certificate_varies = true;
  assert.equal(cautions(both).length, 2); assert.match(cautions(both)[1], /stock photos/);
});

test("a shopper opens the store's checkout from the offer in one tap, and nothing is stacked on it", async () => {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), page = openShopper(backend);
  try {
    await page.settle();
    await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options");
    assert.match(page.hub, /5 offers .*You can go straight to the store’s checkout for 3 of these\. The other 2 open on the seller’s own site\./);
    assert.doesNotMatch(page.hub, /Buying options|Your saved Shopify listing/);
    await page.tap(/^Shopify offer, \$1,329\.99/);
    const links = page.find(n => n.type === "a" && /Check out on the store/.test(n.children?.join?.("") || ""));
    assert.equal(links.length, 1);
    assert.match(links[0].props.href, /^https:\/\/journey-cards-1\.example\.org\/cart\/\d+:1\?_gsid=journey&utm_source=shopify&utm_medium=catalog$/);
    assert.equal(links[0].props.target, "_blank");
    // Buy&Ship stays one tap away, and its request opens in the offer, not on top of it.
    await page.tap("Ask Buy&Ship to buy it"); await page.settle(50);
    assert.equal((page.hub.match(/Ask Buy&Ship to buy it/g) || []).length, 1);
    await page.tap("Prepare Buy&Ship details"); await page.settle(50);
    assert.match(page.hub, /Copy details for Buy&Ship/); assert.doesNotMatch(page.text, /Buying options/);
    // Cancel brings the button back, to ask again.
    await page.tap("Cancel"); await page.settle(50);
    assert.doesNotMatch(page.hub, /Prepare Buy&Ship details|Cancel/); await page.tap("Ask Buy&Ship to buy it"); await page.settle(50);
    assert.match(page.hub, /Prepare Buy&Ship details/);
    // Kept as this chat's saved listing: folded above the list, and nowhere in another open offer.
    await page.tap("All offers"); assert.match(page.hub, /Your saved Shopify listing/);
    await page.tap(/^Shopify offer, \$1,495\.00/);
    assert.doesNotMatch(page.hub, /Prepare Buy&Ship details|Your saved Shopify listing/);
    // The tab hidden while Pot reads this listing: the read is let go, and the button is there to ask again.
    const asking = page.tap("Ask Buy&Ship to buy it"); page.browser.hide(); await asking; await page.settle(50); page.browser.show(); await page.settle(50);
    assert.equal(page.buttons("Ask Buy&Ship to buy it").length, 1); assert.doesNotMatch(page.hub, /Prepare Buy&Ship details/);
  } finally { page.close(); }
});

test("a declined request says why in its offer, and is no saved listing in the list", async () => {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), answer = backend.fetch;
  // The store sells out between the search and the request.
  backend.fetch = async (url, init) => /shopify-choice$/.test(url) && JSON.parse(init.body).action === "select" ?
    new Response(JSON.stringify({error: "shopify_choice_offer_unavailable"}), {status: 409}) : answer(url, init);
  const page = openShopper(backend);
  try {
    await page.settle(); await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.tap(/^Shopify offer, \$1,329\.99/);
    await page.tap("Ask Buy&Ship to buy it"); await page.settle(50);
    assert.match(page.hub, /Shopify doesn’t confirm this listing’s stock and price right now\..*Try again/);
    await page.tap("All offers"); assert.match(page.hub, /5 offers/);
    assert.doesNotMatch(page.hub, /Your saved Shopify listing|doesn’t confirm this listing/);
  } finally { page.close(); }
});

test("a saved listing cleared in another tab says so, in its offer and in the list", async () => {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), page = openShopper(backend);
  const choice = async payload => (await backend.fetch("/api/creator-agent/pokemon-collector/shopify-choice", {body: JSON.stringify(payload)})).json();
  try {
    await page.settle(); await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await page.tap(/^Shopify offer, \$1,329\.99/);
    await page.tap("Ask Buy&Ship to buy it"); await page.settle(50);
    // Reopened, so the request shows because it is saved, not because it was just asked for.
    await page.tap("All offers"); await page.tap(/^Shopify offer, \$1,329\.99/);
    const conversation_id = backend.requests.filter(r => r.route === "shopify-choice").at(-1).payload.conversation_id, saved = await choice({action: "current", conversation_id});
    assert.equal((await choice({action: "clear", conversation_id, choice_id: saved.choice.choice_id, version: saved.version})).status, "empty");
    await page.tap("Prepare Buy&Ship details"); await page.settle(50);
    assert.match(page.hub, /Your choice changed in another tab or check\. Pot has read it again; try once more\..*Try again/);
    await page.tap("All offers"); assert.match(page.hub, /Your saved Shopify listing.*Your choice changed in another tab/);
    // It belongs to that listing: another one just has its button.
    await page.tap(/^Shopify offer, \$1,495\.00/); assert.doesNotMatch(page.hub, /changed in another tab/); assert.equal(page.buttons("Ask Buy&Ship to buy it").length, 1);
  } finally { page.close(); }
});

// The open offer, as the page renders it.
const HUB = {identity: null, cardId: card.card_id, clock: now, requestedPsaGrade: "10", gradeLabel: "PSA 10", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set",
  watching: false, onWatch() {}, onEditTerms() {}, quotable: () => false, storeCheckout: true, onQuote() {}, busy: false};
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
function opened(offer, extra = {}) {
  const h = component("CardHub.tsx", {...HUB, offers: [offer], ...extra});
  h.find(n => typeof n.props?.onOpen === "function")[0].props.onOpen(); h.update({});
  return h;
}
// The links with an action inside the open offer: the harness walks host elements only, so the offer is rendered here.
function actions(h) {
  const d = h.find(n => typeof n.type === "function" && n.type.name === "OfferDetail")[0], out = [];
  (function walk(n) { if (Array.isArray(n)) n.forEach(walk); else if (React.isValidElement(n)) { if (n.type === "a" && n.props.onClick) out.push(n); walk(n.props.children); } })(d.type(d.props));
  return out;
}

test("an offer with a link opens the checkout itself; Orders keeps the listing's page", () => {
  const left = [], offer = offerWith(`${SELLER}/cart/1:1?_gsid=x`), h = opened(offer, {onOutside: (o, platform, url) => left.push([o.offer_id, platform, url])}), page = text(h.html);
  assert.match(page, /Check out on the store ↗ Opens the store’s own checkout with one of this item\. Check there that it ships to Hong Kong: Pot only looks for stores that ship to the United States\./);
  assert.ok(h.html.includes(`href="${offer.shopify_catalog.checkout_url}"`)); assert.doesNotMatch(page, /Continue to store checkout|Buying options/);
  assert.equal((page.match(/See listing/g) || []).length, 1); assert.doesNotMatch(page, /View on the store/, "one way to buy, and the listing under its title");
  const [link, ...more] = actions(h); assert.equal(more.length, 0);
  link.props.onClick(); assert.deepEqual(left, [["shopify:1", "Shopify", offer.url]]);
});

test("an offer without a link, or with buying off, only offers the listing", () => {
  const list = component("CardHub.tsx", {...HUB, offers: [offerWith(undefined)]});
  assert.match(text(list.html), /View on store ↗/); assert.doesNotMatch(text(list.html), /Store checkout/); assert.match(text(list.html), /Pot can’t check out for any of these/);
  for (const [h, none] of [[opened(offerWith(undefined)), true], [opened(offerWith(`${SELLER}/cart/1:1`), {storeCheckout: false}), false]]) {
    assert.equal(/Pot has no checkout link for this one/.test(text(h.html)), none, "said only when it is so");
    assert.match(text(h.html), /View on the store ↗/); assert.doesNotMatch(text(h.html), /Check out on the store|Store checkout/); assert.doesNotMatch(h.html, /\/cart\//);
  }
});

test("the saved listing's panel shows once: folded above the list, and never on another open offer", () => {
  const offer = offerWith(undefined), saved = "SAVED-PANEL";
  const list = component("CardHub.tsx", {...HUB, offers: [offer], savedChoice: saved});
  assert.equal(list.html.split(saved).length - 1, 1); assert.match(list.html, /<details[^>]*><summary>Your saved Shopify listing<\/summary>SAVED-PANEL/); assert.doesNotMatch(list.html, /<details[^>]*open[^>]*><summary>Your saved/);
  assert.doesNotMatch(opened(offer, {savedChoice: saved}).html, /SAVED-PANEL/);
  assert.match(component("CardHub.tsx", {...HUB, offers: [], savedChoice: saved, savedOpen: true}).html, /<details[^>]*open=""[^>]*><summary>Your saved/, "open for a shopper who came to review it");
});

const CHAT = "11111111-1111-4111-8111-111111111111";
async function choiceOf(offer, status = "selected", extra = {}) {
  const at = Date.now(), iso = ms => new Date(ms).toISOString(), c = offer.shopify_catalog;
  return {schema: "pokemon.shopify-choice.v1", status, version: 2, busy: false, choice: {choice_id: "22222222-2222-4222-8222-222222222222", version: 2, conversation_id: CHAT, card_id: card.card_id,
    product_id: c.product_id, variant_id: c.variant_id, merchant_id: c.merchant_id, fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at,
    selected_at: iso(at), expires_at: iso(at + 1800000), retention_expires_at: iso(at + 86400000)}, offer, warnings: [], ...extra};
}
const controls = (result, extra = {}) => ({result, pending: "", error: "", hidden: false, offerKnown: true, setAside: null, clear() {}, release() {}, restore() {}, recheck() {}, confirm() {}, direct() {}, bns() {}, guard: () => true, ...extra});

test("the Buy&Ship request inside an offer acts only on that offer's own choice", async t => {
  const mine = offerWith(undefined), other = catalog.normalizeCatalog({products: [product({id: "2", shop: "2"})]}, card).offers[0];
  const panel = (result, extra) => { const ui = component("ShopifyBuyingPaths.tsx", {controller: controls(result, extra), listing: mine.shopify_catalog.variant_id, onAskAgain() {}}); t.after(() => ui.dispose()); return ui; };
  const own = panel(await choiceOf(mine)); assert.match(own.html, /Prepare Buy&amp;Ship details/); assert.doesNotMatch(own.html, /Buying options|Item price|Listing references|Pot hasn’t verified/);
  // A copy the browser refuses points at what is there: this view has no listing references.
  const copy = panel({...await choiceOf(mine, "bns_manual"), bns: {status: "manual", code: "manual_handoff", message: "Manual.", entry_url: "https://www.buyandship.today/account/v2020/buyforyou/new/", handoff: {mode: "on_demand_research"}}});
  copy.click("Copy buying details"); await new Promise(resolve => setImmediate(resolve)); copy.update({});
  assert.match(copy.html, /Couldn’t copy\. Open the listing and copy its link instead\./);
  // Declined: the choice still saved is another listing's.
  const declined = panel(await choiceOf(other), {error: "Shopify doesn’t report this listing as available.", errorSettled: true});
  assert.match(declined.html, /doesn’t report this listing/); assert.match(declined.html, /Try again/); assert.doesNotMatch(declined.html, /Prepare Buy&amp;Ship details|>Cancel</);
  // The price moved: the new one is shown before anything can be confirmed.
  const moved = await choiceOf(mine, "needs_confirmation"); moved.choice.candidate_fingerprint = "a".repeat(64);
  const changed = panel(moved); assert.match(changed.html, /The offer changed/); assert.match(changed.html, /Item price now: \$100\.00/);
  assert.equal(changed.find(n => n.type === "button" && n.props.children === "Prepare Buy&Ship details")[0].props.disabled, true);
});

test("changing the country keeps the Buy&Ship request open", async t => {
  const offer = catalog.normalizeCatalog({products: [product()]}, card).offers[0], value = await choiceOf(offer);
  const h = hook("shopper/useShopifyChoice.ts", {props: {enabled: true, conversationId: CHAT, cardId: card.card_id, offers: [offer], requestedGrade: "10",
    transport: async (_op, p) => p.action === "current" ? {schema: "pokemon.shopify-choice.v1", status: "empty", version: 0, busy: false, choice: null} : value}});
  t.after(() => h.dispose()); await h.settle(); await h.value.choose(offer); await h.settle();
  const ui = component("ShopifyBuyingPaths.tsx", {controller: h.value, listing: offer.shopify_catalog.variant_id}); t.after(() => ui.dispose());
  ui.find(n => n.type === "select")[0].props.onChange({target: {value: "US"}}); await h.settle(); ui.update({controller: h.value});
  assert.equal(h.value.result.offer, undefined, "what Pot read is let go");
  assert.match(ui.html, /US state/); assert.match(ui.html, /Prepare Buy&amp;Ship details/); assert.doesNotMatch(ui.html, /Refresh this listing/);
});

test("an expired request starts again from the same offer", async t => {
  let again = 0; const offer = offerWith(undefined), result = await choiceOf(offer, "expired"); delete result.offer; delete result.warnings;
  const ui = component("ShopifyBuyingPaths.tsx", {controller: controls(result), listing: offer.shopify_catalog.variant_id, onAskAgain: () => again++}); t.after(() => ui.dispose());
  assert.doesNotMatch(ui.html, /Prepare Buy&amp;Ship details/); ui.click("Start again"); assert.equal(again, 1);
});
