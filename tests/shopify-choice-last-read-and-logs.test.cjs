"use strict";
// Readiness re-check on cardlog1 (2026-12-11), three should-fix findings:
// 1. After the panel released the offer (60 s, a hidden tab), the filters judged the old search row again, so a listing
//    whose fresh read was outside them got its buying buttons back.
// 2. Any error with a string code counted as Pot's own refusal, so a body that stopped with a code (a reset socket), a
//    200 with no body, or a 200 whose JSON is null logged nothing.
// 3. The "another card" note didn't say which card.
// Readiness re-check on lastread1 (2026-12-11): the last read was lost when the choice's version moved on without a read
// the page keeps (a tab hidden while the read came back, a resync, another tab); some read outcomes still logged
// nothing; and the card's name and number alone could be the open card's own.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs"), component = require("./helpers/shopifyBuyingUiHarness.cjs");
const {savedCardLabel} = require("../src/lib/pokemon/shopifyChoicePanel.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const server = require("../src/lib/pokemon/shopifyCatalogServer.cjs");
const {fingerprint, warnings} = require("../src/lib/pokemon/shopifyBuying.cjs");
const {card, now, product, response} = require("./shopifyCatalogSamples.cjs");
const conversation = "11111111-1111-4111-8111-111111111111", choiceId = "22222222-2222-4222-8222-222222222222";

async function savedController(t) {
  const offers = normalizeCatalog({products: [product()]}, card, {now: Date.now()}).offers, offer = offers[0];
  const at = Date.now(), chosen = {schema: "pokemon.shopify-choice.v1", status: "selected", version: 4, busy: false, choice: {choice_id: choiceId, version: 4, conversation_id: conversation,
    card_id: card.card_id, product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: await fingerprint(offer), candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()}, offer, warnings: warnings(offer)};
  const state = {version: 4, choiceId};
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => p.action === "current" ? {...chosen, status: "needs_recheck", version: state.version, choice: {...chosen.choice, choice_id: state.choiceId, version: state.version}, offer: undefined, warnings: undefined}
      : p.action === "clear" ? {schema: chosen.schema, status: "empty", version: 6, busy: false, choice: null} : chosen};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  await h.settle();
  void h.value.recheck();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  return {h, offer, props: state, hookProps: props};
}

// 1
test("after the panel releases the offer, the listing as Pot last read it is still known; cleared, it is gone", async t => {
  const {h, offer, props, hookProps} = await savedController(t);
  assert.equal(h.value.result.status, "selected");
  assert.equal(h.value.lastRead, h.value.result.offer);
  h.value.release(); await h.settle();
  assert.equal(h.value.result.offer, undefined, "the panel released the offer");
  assert.equal(h.value.lastRead.offer_id, offer.offer_id, "but the last read is still the one the filters judge");
  // The choice's version moved on elsewhere (another tab) with no read here: the last read of this listing still decides,
  // not the search row.
  props.version = 6; void h.value.restore();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.result.choice.version, 6);
  assert.equal(h.value.lastRead?.offer_id, offer.offer_id, "the same listing's last read, at whatever version");
  // Another choice (another tab chose again): Pot hasn't read it, so nothing it read before decides (only a hub row
  // would, and there is none here).
  hookProps.offers = [];
  props.choiceId = "33333333-3333-4333-8333-333333333333"; props.version = 7; void h.value.restore();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.result.choice.choice_id, props.choiceId);
  assert.equal(h.value.lastRead, null, "a read of another choice is not this one's");
  void h.value.clear();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.result.choice, null);
  assert.equal(h.value.lastRead, null);
});

test("a read that came back while the tab was hidden is still the one the filters judge, at its new version", async t => {
  const offers = normalizeCatalog({products: [product()]}, card, {now: Date.now()}).offers, offer = offers[0];
  const at = Date.now(), choice = version => ({choice_id: choiceId, version, conversation_id: conversation, card_id: card.card_id,
    product_id: offer.shopify_catalog.product_id, variant_id: offer.shopify_catalog.variant_id, merchant_id: offer.shopify_catalog.merchant_id,
    fingerprint: null, candidate_fingerprint: null, observed_at: offer.observed_at, selected_at: new Date(at).toISOString(),
    expires_at: new Date(at + 1800000).toISOString(), retention_expires_at: new Date(at + 86400000).toISOString()});
  choice.fp = await fingerprint(offer);
  const reply = (version, read) => ({schema: "pokemon.shopify-choice.v1", status: read ? "selected" : "needs_recheck", version, busy: false,
    choice: {...choice(version), fingerprint: choice.fp}, ...(read ? {offer: read, warnings: warnings(read)} : {})});
  const first = {...offer}, fresh = {...offer};
  let version = 4;
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers, requestedGrade: "10",
    transport: async (_op, p) => p.action === "current" ? reply(version) : (version += 3, reply(version, version === 7 ? first : fresh))};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  await h.settle();
  void h.value.recheck();
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.lastRead, first);
  // Refresh, and the shopper switches away before the answer arrives: the page keeps only the reference.
  void h.value.recheck(); h.hide({dispatch: false});
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.result.version, 10);
  assert.equal(h.value.result.offer, undefined, "hidden: only the reference is shown");
  assert.equal(h.value.lastRead, fresh, "the read that came back, not the one before it");
});

// 3
test("the another-card note names the card when Pot has shown it, and says only 'another card' when not", async t => {
  const choice = {card_id: "card-a"};
  assert.equal(savedCardLabel(choice, [{card_id: "card-b", name: "Synthetic B", collector_number: "2/9"}, {card_id: "card-a", name: " Synthetic A ", collector_number: "1/9"}]), "Synthetic A 1/9");
  assert.equal(savedCardLabel(choice, [{card_id: "card-a", name: "Synthetic A"}]), "Synthetic A");
  assert.equal(savedCardLabel(choice, [{card_id: "card-a", name: ""}]), null);
  assert.equal(savedCardLabel(choice, [null, {card_id: "card-b", name: "Synthetic B"}]), null);
  assert.equal(savedCardLabel(null, [{card_id: "card-a", name: "Synthetic A"}]), null);
  assert.equal(savedCardLabel(choice, [{card_id: "card-a", name: "x".repeat(300)}]).length, 120);
  // Only as much as tells it from the open card: set, then printing, then language; none of that, no name at all.
  const holo = {card_id: "en:SYN1:4/9:holo", name: "Synthetic A", collector_number: "4/9", set_code: "SYN1", language: "en"};
  const reverse = {...holo, card_id: "en:SYN1:4/9:reverse"}, otherSet = {...holo, card_id: "en:SYN2:4/9:holo", set_code: "SYN2"};
  const japanese = {...holo, card_id: "ja:SYN1:4/9:holo", language: "ja"}, unknown = {...holo, card_id: "en:SYN1:4/9"};
  const label = (saved, open) => savedCardLabel({card_id: saved.card_id}, [open, saved], open);
  assert.equal(label(holo, {card_id: "card-b", name: "Synthetic B", collector_number: "1/9"}), "Synthetic A 4/9");
  assert.equal(label(holo, otherSet), "Synthetic A 4/9 · SYN1");
  assert.equal(label(holo, reverse), "Synthetic A 4/9 · SYN1 · Holo");
  assert.equal(label(holo, japanese), "Synthetic A 4/9 · SYN1 · Holo · English");
  assert.equal(label(holo, {...holo, card_id: "en:syn1:4/9:holo"}), null, "nothing tells them apart");
  assert.equal(label(unknown, reverse), null, "a printing the saved card doesn't report tells nothing apart");
  assert.equal(label({...unknown, card_id: "en:SYN1:4/9: "}, reverse), null, "a blank printing is no printing");
  assert.equal(label({...unknown, card_id: "ja:SYN1:4/9", language: "ja"}, reverse), "Synthetic A 4/9 · SYN1 · Japanese", "a missing part is skipped, not the end");
  assert.equal(savedCardLabel({card_id: holo.card_id}, [holo], null), "Synthetic A 4/9", "no open card: name and number");
  const {h} = await savedController(t);
  const texts = ui => ui.find(n => n.type === "p").map(n => [].concat(n.props.children).filter(c => typeof c === "string").join(""));
  const named = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "other_card", savedCard: "Synthetic A 1/9"}); t.after(() => named.dispose());
  assert.ok(texts(named).includes("Your saved Shopify listing is for another card, Synthetic A 1/9. Open that card to continue with it, or clear it here."));
  const unnamed = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "other_card"}); t.after(() => unnamed.dispose());
  assert.ok(texts(unnamed).includes("Your saved Shopify listing is for another card. Open that card to continue with it, or clear it here."));
  const filters = component("ShopifyBuyingPaths.tsx", {controller: h.value, filteredOut: "filters", savedCard: "Synthetic A 1/9"}); t.after(() => filters.dispose());
  assert.ok(!texts(filters).some(p => p.includes("Synthetic A")), "only the another-card note names a card");
});

// 2
function captureWarnings(t) {
  const lines = [], original = console.warn; console.warn = line => lines.push(line); t.after(() => {console.warn = original;}); return lines;
}
const search = () => ({card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"]});
const reads = lines => lines.map(line => JSON.parse(line)).filter(line => line.kind === "shopify_catalog_read").map(({duration_ms, ...rest}) => rest);
const stopsWith = code => async () => new Response(new ReadableStream({start(c) {c.enqueue(new TextEncoder().encode("{")); c.error(Object.assign(new Error("reset synthetic-cards.example.org"), {code}));}}));

test("every failed read logs once, whatever its error code: a reset body, a 200 with no body", async t => {
  const lines = captureWarnings(t);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stopsWith("ECONNRESET")}), {code: "ECONNRESET"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stopsWith("Z_DATA_ERROR")}), {code: "Z_DATA_ERROR"});
  // A body that stops with a code that looks like one of Pot's own is still a failed read.
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stopsWith("shopify_unavailable")}));
  await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => new Response(null)}), {code: "shopify_unavailable"});
  assert.deepEqual(reads(lines), [
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "network"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "empty_body"},
  ]);
  assert.ok(!lines.join("\n").match(/example\.org|reset/), "no error text or hosts");
});

test("a JSON body that isn't an object is refused and logged by name, never a crash with no reason", async t => {
  const lines = captureWarnings(t);
  for (const body of ["null", "3", "[]", "\"x\""])
    await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => new Response(body)}), {code: "invalid_commerce_response", reason: "body_shape"}, body);
  assert.deepEqual(reads(lines).map(line => [line.outcome, line.reason]), Array(4).fill(["refused", "body_shape"]));
});

test("every exact or product read Pot doesn't use logs one line: listing missing or changed, product changed, too many, stopped early", async t => {
  const lines = captureWarnings(t);
  const reply = body => async () => new Response(JSON.stringify(body));
  const detail = () => ({...search(), shopify_request: {product_id: "gid://shopify/p/synthetic1", variant_id: "gid://shopify/ProductVariant/1", merchant_id: "gid://shopify/Shop/1"}});
  const productRead = () => ({...search(), shopify_product_request: {product_id: "gid://shopify/p/synthetic1"}});
  await assert.rejects(server.query(detail(), {card, now, fetchImpl: reply(response([product({id: "2"})]))}), {code: "shopify_listing_unavailable"});
  await assert.rejects(server.query(detail(), {card, now, fetchImpl: reply(response([product({id: "1", shop: "2"})]))}), {code: "shopify_listing_changed"});
  await assert.rejects(server.query(productRead(), {card, now, fetchImpl: reply(response([product({id: "2"})]))}), {code: "shopify_product_changed"});
  const many = Array.from({length: 31}, (_, i) => {const p = product({id: String(i + 1)}); p.variants.push(product({id: String(i + 101)}).variants[0]); return p;});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply(response(many))}), {code: "shopify_result_limit"});
  let fetched = 0;
  await assert.rejects(server.query(search(), {card, now, signal: AbortSignal.abort(), fetchImpl: async () => {fetched++; return new Response("{}");}}));
  assert.equal(fetched, 0);
  assert.deepEqual(reads(lines), [
    {kind: "shopify_catalog_read", tool: "get_product", outcome: "not_found", reason: "not_in_response"},
    {kind: "shopify_catalog_read", tool: "get_product", outcome: "listing_changed"},
    {kind: "shopify_catalog_read", tool: "get_product", outcome: "product_changed"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "result_limit"},
    {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "failed", reason: "caller_aborted"},
  ]);
  // An error Pot didn't expect is logged by kind only, never its text; one readCatalog logged isn't logged again.
  lines.length = 0;
  server.logRefused("search_catalog", new TypeError("synthetic-cards.example.org broke"), 0, () => 5);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: stopsWith("ECONNRESET")}));
  await assert.rejects(server.query(search(), {card, now, fetchImpl: async () => {throw new TypeError("fetch failed");}}), TypeError);
  assert.deepEqual(reads(lines).map(line => [line.outcome, line.reason]), [["failed", "internal"], ["failed", "network"], ["failed", "network"]]);
  assert.doesNotMatch(lines.join(), /example|broke/);
});

test("a tool error is logged as one whatever form its flag takes; HTTP refusals and Pot's own still log once", async t => {
  const lines = captureWarnings(t);
  const reply = (body, init) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), init);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply({jsonrpc: "2.0", id: 1, result: {isError: "yes"}})}), {code: "shopify_unavailable"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("{}", {status: 500})}), {code: "shopify_unavailable"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("{}", {status: 429, headers: {"retry-after": "5"}})}), {code: "shopify_rate_limited"});
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply("not json")}), {code: "invalid_commerce_response"});
  await server.query(search(), {card, now, fetchImpl: reply(response([product({id: "1"})]))});
  assert.deepEqual(reads(lines).map(line => [line.outcome, line.tool_error ?? line.http ?? line.reason]),
    [["provider_error", true], ["unavailable", 500], ["rate_limited", 429], ["refused", "body_not_json"]]);
});

// Readiness re-check on verlog1 (2026-12-11): the filters and the buying checks judged different reads after a version
// move, and an older read outside the filters hid buying though a newer search row fitted.
test("Pot's read of the listing decides over any search row, for the filters and the buying checks alike", async t => {
  const rows = normalizeCatalog({products: [product()]}, card, {now: Date.now()}).offers, row = rows[0];
  const at = Date.now(), iso = ms => new Date(ms).toISOString();
  const choice = version => ({choice_id: choiceId, version, conversation_id: conversation, card_id: card.card_id,
    product_id: row.shopify_catalog.product_id, variant_id: row.shopify_catalog.variant_id, merchant_id: row.shopify_catalog.merchant_id,
    fingerprint: null, candidate_fingerprint: null, observed_at: row.observed_at, selected_at: iso(at),
    expires_at: iso(at + 1800000), retention_expires_at: iso(at + 86400000)});
  const fp = await fingerprint(row);
  const state = {version: 4, read: null};
  const reply = (version, read) => ({schema: "pokemon.shopify-choice.v1", status: read ? "selected" : "needs_recheck", version, busy: false,
    choice: {...choice(version), fingerprint: fp}, ...(read ? {offer: read, warnings: warnings(read)} : {})});
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers: rows, requestedGrade: "10",
    transport: async (_op, p) => p.action === "current" ? reply(state.version) : (state.version += 2, reply(state.version, state.read))};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  const settle = async () => {for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}};
  await settle();
  // A recheck reads the listing as sold, newer than the search row.
  state.read = {...row, availability: "unavailable", observed_at: iso(Date.parse(row.observed_at) + 1000)};
  void h.value.recheck(); await settle();
  assert.equal(h.value.setAside?.section, "sold");
  // Another tab moves the version on; the page keeps only the reference. Both checks still judge that read.
  state.version += 3; void h.value.restore(); await settle();
  assert.equal(h.value.result.offer, undefined);
  assert.equal(h.value.lastRead.availability, "unavailable");
  assert.equal(h.value.setAside?.section, "sold", "the buying checks judge the same read as the filters");
  assert.equal(h.value.offerKnown, true);
  assert.equal(h.value.lastReadSource, "read");
  // Refresh offers brings a newer search row that says available: the search index can lag the listing, so Pot's read
  // still decides (review 2026-12-11, newest1), and the panel offers to read the listing again instead.
  for (const newer of [{...row, observed_at: iso(Date.parse(row.observed_at) + 5000)}, {...row, observed_at: iso(Date.now() + 300000)}]) {
    props.offers = [newer]; h.render(); await h.settle();
    assert.equal(h.value.lastRead.availability, "unavailable", "a newer (or future-stamped) search row doesn't beat Pot's read");
    assert.equal(h.value.setAside?.section, "sold");
    assert.equal(h.value.lastReadSource, "read");
  }
  // A read the server returns now decides, and says so.
  state.read = {...row, observed_at: iso(Date.parse(row.observed_at) + 9000)};
  void h.value.recheck(); await settle();
  assert.equal(h.value.lastRead, h.value.result.offer);
  assert.equal(h.value.lastReadSource, "server");
  assert.equal(h.value.setAside, null);
  // The version moves on again; that read (it fits) is remembered and decides.
  const fitted = h.value.result.offer;
  state.version += 3; void h.value.restore(); await settle();
  assert.equal(h.value.result.offer, undefined);
  assert.equal(h.value.lastRead, fitted);
  assert.equal(h.value.lastReadSource, "read");
  assert.equal(h.value.setAside, null);
  // A search row newer than that read says it's sold: lag argues only against rows that say it fits, so the sold row
  // decides and the panel offers no buying (review 2026-12-11, readsrc1).
  const sold = {...row, availability: "sold_out", observed_at: iso(Date.parse(fitted.observed_at) + 2000)};
  props.offers = [sold]; h.render(); await h.settle();
  assert.equal(h.value.lastRead, sold);
  assert.equal(h.value.lastReadSource, "row");
  assert.equal(h.value.setAside?.section, "sold");
  let sent = 0; const transport = props.transport;
  props.transport = async (...args) => {sent++; return transport(...args);}; h.render(); await h.settle();
  assert.equal(h.value.direct(), undefined); assert.equal(h.value.bns({country: "HK"}), undefined); await settle();
  assert.equal(sent, 0, "no buying request for a listing the hub shows sold");
  props.transport = transport;
  // Not when the sold row is older than the read, stamped more than a minute ahead, or has no readable time.
  for (const [observed_at, why] of [[iso(Date.parse(fitted.observed_at) - 2000), "older"], [iso(Date.now() + 300000), "future"], ["not a time", "unreadable"]]) {
    props.offers = [{...sold, observed_at}]; h.render(); await h.settle();
    assert.equal(h.value.lastRead, fitted, why);
    assert.equal(h.value.lastReadSource, "read", why);
    assert.equal(h.value.setAside, null, why);
  }
});

test("after a reload only the search row is known: it decides, but isn't offered as Pot's read to refresh", async t => {
  const rows = normalizeCatalog({products: [product()]}, card, {now: Date.now()}).offers, row = rows[0];
  const at = Date.now(), iso = ms => new Date(ms).toISOString();
  const reference = {schema: "pokemon.shopify-choice.v1", status: "needs_recheck", version: 4, busy: false, choice: {choice_id: choiceId, version: 4,
    conversation_id: conversation, card_id: card.card_id, product_id: row.shopify_catalog.product_id, variant_id: row.shopify_catalog.variant_id,
    merchant_id: row.shopify_catalog.merchant_id, fingerprint: await fingerprint(row), candidate_fingerprint: null, observed_at: row.observed_at,
    selected_at: iso(at), expires_at: iso(at + 1800000), retention_expires_at: iso(at + 86400000)}};
  const props = {enabled: true, conversationId: conversation, cardId: card.card_id, offers: rows, requestedGrade: "9", transport: async () => reference};
  const h = harness("shopper/useShopifyChoice.ts", {props}); t.after(() => h.dispose());
  for (let i = 0; i < 20; i++) {await new Promise(r => setImmediate(r)); await h.settle();}
  assert.equal(h.value.lastRead, row);
  assert.equal(h.value.lastReadSource, "row");
  assert.equal(h.value.setAside?.section, "excluded", "a PSA 10 row is set aside for a PSA 9 search");
  const {choicePanelView} = require("../src/lib/pokemon/shopifyChoicePanel.cjs");
  const view = choicePanelView({choice: h.value.result.choice, cardId: card.card_id, filtered: true, offers: rows, matchingOffers: [],
    freshOffer: h.value.lastRead, freshIsRead: h.value.lastReadSource === "read", inFilters: () => false});
  assert.deepEqual(view, {show: true, filteredOut: "filters", refreshable: false, justRead: false});
});

test("the beta usage limit says so and when to try again, not \"could not be checked\"", async t => {
  const options = transport => ({enabled: true, conversationId: conversation, cardId: card.card_id, offers: [], requestedGrade: "10", transport});
  const limit = "Pot’s beta usage limit is reached. Try again ";
  for (const [failure, expected] of [
    [{code: "beta_usage_limit", retryAfter: 43966}, limit + "in about 12 hours."],
    [{code: "beta_usage_limit", retryAfter: 40}, limit + "in about 40 seconds."],
    [{code: "beta_usage_limit", retryAfter: 600}, limit + "in about 10 minutes."],
    [{code: "beta_usage_limit"}, limit + "later."],
    [{code: "beta_usage_limit", retryAfter: 90000}, limit + "later."],
    [{code: "beta_limit_unavailable"}, "Pot couldn’t check its usage limit just now. Try again shortly."],
    [{code: "shopify_rate_limited", retryAfter: 120}, "Shopify is limiting listing checks right now. Your choice is saved; reopen it and check again in about 2 minutes."],
    // The sign-in entry's own limit on one connection (review 2026-12-11, readsrc1).
    [{code: "rate_limited", retryAfter: 45}, "Pot is getting too many requests from this connection. Try again in about 45 seconds."],
    [{code: "rate_limited"}, "Pot is getting too many requests from this connection. Try again in a minute."],
    [{code: "rate_limited", retryAfter: 90000}, "Pot is getting too many requests from this connection. Try again in a minute."],
    [{code: "something_else", retryAfter: 30}, "This choice could not be checked. Reopen the saved choice or try again explicitly."]]) {
    const h = harness("shopper/useShopifyChoice.ts", {props: options(async () => {throw Object.assign(Error("refused"), failure);})});
    t.after(() => h.dispose()); await h.settle();
    assert.equal(h.value.error, expected, JSON.stringify(failure));
  }
});


test("a listing Pot's read set aside offers Refresh this listing beside the filters note; one set aside otherwise doesn't", async t => {
  const {choicePanelView} = require("../src/lib/pokemon/shopifyChoicePanel.cjs");
  const {h} = await savedController(t);
  const choice = h.value.result.choice, row = h.value.result.offer;
  const base = {choice, cardId: card.card_id, filtered: true, offers: [row], matchingOffers: [row]};
  assert.deepEqual(choicePanelView({...base, freshOffer: row, freshIsRead: true, inFilters: () => false}), {show: true, filteredOut: "filters", refreshable: true, justRead: false});
  assert.deepEqual(choicePanelView({...base, freshOffer: row, inFilters: () => false}), {show: true, filteredOut: "filters", refreshable: false, justRead: false}, "not Pot's remembered read");
  assert.deepEqual(choicePanelView({...base, showShopify: false, freshOffer: row, freshIsRead: true, inFilters: () => false}), {show: true, filteredOut: "filters", refreshable: false, justRead: false}, "Shopify left out");
  assert.deepEqual(choicePanelView({...base, matchingOffers: []}), {show: true, filteredOut: "filters", refreshable: false, justRead: false}, "its search row is outside");
  assert.deepEqual(choicePanelView({...base, cardId: "another", freshOffer: row, freshIsRead: true, inFilters: () => false}), {show: true, filteredOut: "other_card", refreshable: false, justRead: false});
  let rechecks = 0;
  const controller = {...h.value, recheck: () => {rechecks++;}};
  const refresh = ui => ui.find(n => n.type === "button" && [].concat(n.props.children).join("") === "Refresh this listing");
  const shown = component("ShopifyBuyingPaths.tsx", {controller, filteredOut: "filters", refreshable: true, justRead: false}); t.after(() => shown.dispose());
  assert.equal(refresh(shown).length, 1);
  assert.equal(shown.find(n => n.type === "button" && /^(Buy from the store|Use Buy&Ship)/.test([].concat(n.props.children).join(""))).length, 0, "still no buying path");
  refresh(shown)[0].props.onClick(); assert.equal(rechecks, 1);
  const plain = component("ShopifyBuyingPaths.tsx", {controller, filteredOut: "filters"}); t.after(() => plain.dispose());
  assert.equal(refresh(plain).length, 0);
  const otherCard = component("ShopifyBuyingPaths.tsx", {controller, filteredOut: "other_card", refreshable: true, justRead: false}); t.after(() => otherCard.dispose());
  assert.equal(refresh(otherCard).length, 0);
  const expired = component("ShopifyBuyingPaths.tsx", {controller: {...controller, result: {...controller.result, status: "expired"}}, filteredOut: "filters", refreshable: true, justRead: false}); t.after(() => expired.dispose());
  assert.equal(refresh(expired).length, 0, "an expired choice can't be read again");
});

// Review 2026-12-11, readsrc1: an expired choice outside the filters said "Change the filters to continue with it" (it
// can't continue: it has to be chosen again); and after a recheck that was still outside, Refresh vanished for a minute.
test("an expired set-aside choice says to clear it and choose again; a listing read just now holds Refresh and says why", async t => {
  const {h} = await savedController(t);
  let rechecks = 0;
  const controller = {...h.value, recheck: () => {rechecks++;}};
  const notes = ui => ui.find(n => n.type === "p").map(n => [].concat(n.props.children).join(""));
  const expiredController = {...controller, result: {...controller.result, status: "expired"}};
  for (const [reason, savedCard, live, expired] of [
    ["filters", null, "Your saved Shopify listing isn’t in your current filters. Change the filters to continue with it, or clear it here.",
      "Your saved Shopify listing has expired, and it isn’t in your current filters. Clear it here, then choose a listing again."],
    ["not_listed", null, "Your saved Shopify listing isn’t among the offers shown now. Refresh offers to continue with it, or clear it here.",
      "Your saved Shopify listing has expired, and it isn’t among the offers shown now. Clear it here, then choose a listing again."],
    ["other_card", null, "Your saved Shopify listing is for another card. Open that card to continue with it, or clear it here.",
      "Your saved Shopify listing for another card has expired. Clear it here, or open that card and choose a listing again."],
    ["other_card", "Synthetic A 4/9", "Your saved Shopify listing is for another card, Synthetic A 4/9. Open that card to continue with it, or clear it here.",
      "Your saved Shopify listing for another card, Synthetic A 4/9, has expired. Clear it here, or open that card and choose a listing again."]]) {
    const now = component("ShopifyBuyingPaths.tsx", {controller, filteredOut: reason, savedCard}); t.after(() => now.dispose());
    assert.ok(notes(now).includes(live), reason + " live: " + JSON.stringify(notes(now)));
    const old = component("ShopifyBuyingPaths.tsx", {controller: expiredController, filteredOut: reason, savedCard}); t.after(() => old.dispose());
    assert.ok(notes(old).includes(expired), reason + " expired: " + JSON.stringify(notes(old)));
    assert.ok(!notes(old).includes(live), reason);
  }
  // An expiry the server hasn't reported yet (expires_at passed) reads the same.
  const lapsed = {...controller, result: {...controller.result, choice: {...controller.result.choice, expires_at: new Date(Date.now() - 1000).toISOString()}}};
  const late = component("ShopifyBuyingPaths.tsx", {controller: lapsed, filteredOut: "filters"}); t.after(() => late.dispose());
  assert.ok(notes(late).some(note => note.startsWith("Your saved Shopify listing has expired")));
  const refresh = ui => ui.find(n => n.type === "button" && [].concat(n.props.children).join("") === "Refresh this listing");
  const held = component("ShopifyBuyingPaths.tsx", {controller, filteredOut: "filters", refreshable: true, justRead: true}); t.after(() => held.dispose());
  assert.equal(refresh(held).length, 1, "Refresh stays in place");
  assert.equal(refresh(held)[0].props.disabled, true, "but waits: Pot read it just now");
  assert.ok(notes(held).includes("Pot read this listing just now, and it’s still outside your filters. You can read it again in a minute."));
  const ready = component("ShopifyBuyingPaths.tsx", {controller, filteredOut: "filters", refreshable: true, justRead: false}); t.after(() => ready.dispose());
  assert.equal(refresh(ready)[0].props.disabled, false);
  assert.ok(notes(ready).includes("The listing may have changed since Pot last read it."));
  refresh(ready)[0].props.onClick(); assert.equal(rechecks, 1);
  // The panel rule: Refresh held only for the server's read just now; Pot's remembered read wins if both are said.
  const {choicePanelView} = require("../src/lib/pokemon/shopifyChoicePanel.cjs");
  const base = {choice: controller.result.choice, cardId: card.card_id, filtered: true, offers: [controller.result.offer], matchingOffers: [controller.result.offer],
    freshOffer: controller.result.offer, inFilters: () => false};
  assert.deepEqual(choicePanelView({...base, freshJustRead: true}), {show: true, filteredOut: "filters", refreshable: true, justRead: true});
  assert.deepEqual(choicePanelView({...base, freshIsRead: true, freshJustRead: true}), {show: true, filteredOut: "filters", refreshable: true, justRead: false});
  assert.deepEqual(choicePanelView({...base, freshJustRead: true, inFilters: () => true}), {show: true, filteredOut: null, refreshable: false, justRead: false}, "fits: nothing to refresh");
  assert.deepEqual(choicePanelView({...base, cardId: "another", freshJustRead: true}), {show: true, filteredOut: "other_card", refreshable: false, justRead: false});
});

test("the card label names languages, every printing part, and ignores letter case", () => {
  const holo = {card_id: "fr:SYN1:4/9:holo", name: "Synthetic A", collector_number: "4/9", set_code: "SYN1", language: "fr"};
  const label = (saved, open) => savedCardLabel({card_id: saved.card_id}, [open, saved], open);
  assert.equal(label(holo, {...holo, card_id: "en:SYN1:4/9:holo", language: "en"}), "Synthetic A 4/9 · SYN1 · Holo · French");
  for (const [code, name] of [["de", "German"], ["es", "Spanish"], ["it", "Italian"], ["pt", "Portuguese"]])
    assert.equal(label({...holo, card_id: code + ":SYN1:4/9:holo", language: code}, holo), "Synthetic A 4/9 · SYN1 · Holo · " + name);
  assert.equal(label({...holo, card_id: "fr:SYN1:4/9:holo:promo"}, holo), "Synthetic A 4/9 · SYN1 · Holo Promo");
  assert.equal(label({...holo, card_id: "fr:SYN1:4/9:holo:"}, {...holo, card_id: "fr:SYN1:4/9:reverse"}), "Synthetic A 4/9 · SYN1 · Holo", "an empty part is no part");
  assert.equal(label({...holo, card_id: "fr:SYN1:4/9:holo:x", set_code: "syn1"}, {...holo, card_id: "fr:SYN1:4/9:reverse"}), "Synthetic A 4/9 · syn1 · Holo X", "a case-only set isn't the difference");
  assert.equal(label({...holo, card_id: "fr:SYN1:4/9:holo:y", name: "SYNTHETIC a"}, holo), "SYNTHETIC a 4/9 · SYN1 · Holo Y", "a case-only name isn't the difference");
  assert.equal(label({...holo, card_id: "fr:SYN1:4/9:HOLO"}, holo), null, "a case-only printing code reads the same");
  assert.equal(label({...holo, card_id: "fr:ＳＹＮ1:4/9:holo:z", set_code: "ＳＹＮ1"}, holo), "Synthetic A 4/9 · ＳＹＮ1 · Holo Z", "full-width letters read the same");
});
