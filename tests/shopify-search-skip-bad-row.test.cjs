"use strict";
// Review 2026-12-11: one store's malformed row (a seller URL with a path, a listing on another host, a bad price, a
// duplicate variant id) refused the whole Shopify search, so no Shopify offer showed for the card. A search now leaves
// that row out and logs how many rows it left out, by check; a response with no usable row is still refused. A lookup
// (the exact variant a shopper chose, or a product's variants) stays strict.
const test = require("node:test"), assert = require("node:assert/strict");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const server = require("../src/lib/pokemon/shopifyCatalogServer.cjs");
const {card, now, product, response} = require("./shopifyCatalogSamples.cjs");

const variant = p => p.variants[0];
const BREAKS = {
  product_id: p => {p.id = "gid://shopify/Other/1";},
  variants_shape: p => {p.variants = "x";},
  variant_id: p => {variant(p).id = "gid://shopify/ProductVariant/x";},
  seller_id: p => {variant(p).seller.id = "shop-1";},
  listing_url: p => {variant(p).url = "http://synthetic-cards.example.org/products/card";},
  seller_url: p => {variant(p).seller.url = "https://synthetic-cards.example.org/en";},
  listing_host_mismatch: p => {variant(p).url = "https://another-store.example.org/products/card";},
  price_shape: p => {variant(p).price = {amount: 10.5, currency: "USD"};},
};
const broken = (id, reason) => {const p = product({id}); BREAKS[reason](p); return p;};
const ids = value => value.offers.map(o => o.native_id).sort();

test("a search leaves each malformed row out, keeps the good ones and counts what it left out", () => {
  const reasons = Object.keys(BREAKS), counts = [];
  const products = [product({id: "1"}), ...reasons.map((reason, i) => broken(String(10 + i), reason)), product({id: "2"})];
  const value = normalizeCatalog({products}, card, {now, onSkip: c => counts.push(c)});
  assert.deepEqual(ids(value), ["1", "2"]);
  assert.equal(value.platforms[0].status, "researched");
  assert.deepEqual(counts, [Object.fromEntries(reasons.map(r => [r, 1]))]);
});

test("a search shows neither of two rows naming one variant, and counts both", () => {
  const a = product({id: "3"}), b = product({id: "4"}); variant(b).id = variant(a).id; variant(b).url = variant(a).url;
  const counts = [];
  const value = normalizeCatalog({products: [product({id: "1"}), a, b]}, card, {now, onSkip: c => counts.push(c)});
  assert.deepEqual(ids(value), ["1"]);
  assert.deepEqual(counts, [{duplicate_variant: 2}]);
});

test("a clean search reports nothing left out", () => {
  const counts = [];
  normalizeCatalog({products: [product({id: "1"}), product({id: "2"})]}, card, {now, onSkip: c => counts.push(c)});
  assert.deepEqual(counts, []);
});

test("a search with no usable row and a malformed one is still refused, naming the first check", () => {
  assert.throws(() => normalizeCatalog({products: [broken("1", "seller_url"), broken("2", "price_shape")]}, card, {now}),
    {code: "invalid_commerce_response", reason: "seller_url"});
  // Rows that are only off-topic are no refusal: the search found nothing.
  const offTopic = product({id: "5"}); offTopic.title = variant(offTopic).title = "Synthetic booster box";
  assert.equal(normalizeCatalog({products: [offTopic]}, card, {now}).platforms[0].status, "no_results");
});

test("the exact variant read stays strict", () => {
  const detail = {product_id: "gid://shopify/p/synthetic1", variant_id: "gid://shopify/ProductVariant/1", merchant_id: "gid://shopify/Shop/1"};
  for (const reason of ["seller_url", "listing_host_mismatch", "price_shape", "seller_id"])
    assert.throws(() => normalizeCatalog({products: [broken("1", reason)]}, card, {now, detail}), {code: "invalid_commerce_response", reason}, reason);
  const nullPrice = product({id: "1"}); variant(nullPrice).price = null;
  assert.throws(() => normalizeCatalog({products: [nullPrice]}, card, {now, detail}), {code: "invalid_commerce_response", reason: "price_shape"});
});

// Review 2026-12-11: the product read ("other stores for this product") lists many stores' variants; one store's bad
// row blanked it.
test("the product read leaves one store's bad variant out and keeps the others", () => {
  const p = product({id: "1"}), counts = [];
  for (const [i, reason] of ["seller_url", "listing_host_mismatch", "price_shape"].entries()) p.variants.push(broken(String(20 + i), reason).variants[0]);
  p.variants.push(null, product({id: "2"}).variants[0]);
  const value = normalizeCatalog({product: p}, card, {now, product: {product_id: p.id}, onSkip: c => counts.push(c)});
  assert.deepEqual(ids(value), ["1", "2"]);
  assert.deepEqual(counts, [{seller_url: 1, listing_host_mismatch: 1, price_shape: 1, variant_shape: 1}]);
  // Every variant bad: still refused, naming the first check.
  const bad = broken("7", "seller_url");
  assert.throws(() => normalizeCatalog({product: bad}, card, {now, product: {product_id: bad.id}}), {code: "invalid_commerce_response", reason: "seller_url"});
});

// Review 2026-12-11: a null inside one row threw a TypeError: the whole read failed as "could not reach its source" and
// no line said why.
test("a null product, variant, price or option is one bad row in a search, not a crash", () => {
  const nullPrice = product({id: "3"}); variant(nullPrice).price = null;
  const nullOption = product({id: "4"}); variant(nullOption).options = [null, {name: "Certificate number", label: "12345678"}];
  const counts = [];
  const value = normalizeCatalog({products: [product({id: "1"}), null, nullPrice, nullOption, {...product({id: "5"}), variants: [null]}]}, card, {now, onSkip: c => counts.push(c)});
  assert.deepEqual(ids(value), ["1", "4"]);
  assert.equal(value.offers.find(o => o.native_id === "4").certificate_number_claim, "12345678", "a null option is ignored, the others still read");
  assert.deepEqual(counts, [{product_shape: 1, price_shape: 1, variant_shape: 1}]);
});

test("a catalog that reports an error with an empty product list is refused, not read as no results", () => {
  assert.throws(() => normalizeCatalog({ucp: {status: "error"}, products: [], messages: [{type: "error", code: "internal"}]}, card, {now}),
    {code: "invalid_commerce_response", reason: "catalog_error"});
  assert.equal(normalizeCatalog({ucp: {status: "success"}, products: []}, card, {now}).platforms[0].status, "no_results");
  assert.equal(normalizeCatalog({products: []}, card, {now}).platforms[0].status, "no_results");
});

function captureWarnings(t) {
  const lines = [], original = console.warn; console.warn = line => lines.push(line); t.after(() => {console.warn = original;}); return lines;
}
const reply = body => async () => new Response(JSON.stringify(body));
const search = () => ({card_id: card.card_id, query: "Charizard PSA 10", platforms: ["shopify"]});

test("the server serves the good rows and logs only how many it left out, by check", async t => {
  const lines = captureWarnings(t);
  const value = await server.query(search(), {card, now, fetchImpl: reply(response([product({id: "1"}), broken("7", "seller_url"), broken("8", "seller_url"), broken("9", "price_shape")]))});
  assert.deepEqual(ids(value), ["1"]);
  assert.equal(lines.length, 1);
  const line = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(line).sort(), ["duration_ms", "kind", "outcome", "skipped", "tool"]);
  assert.deepEqual({...line, duration_ms: 0}, {kind: "shopify_catalog_read", tool: "search_catalog", outcome: "rows_skipped", skipped: {seller_url: 2, price_shape: 1}, duration_ms: 0});
  assert.doesNotMatch(lines[0], /synthetic|gid:|example\.org|\/en/);
});

test("a clean search logs nothing; a wholly malformed one logs its refusal as before", async t => {
  const lines = captureWarnings(t);
  await server.query(search(), {card, now, fetchImpl: reply(response([product({id: "1"})]))});
  assert.deepEqual(lines, []);
  await assert.rejects(server.query(search(), {card, now, fetchImpl: reply(response([broken("1", "listing_host_mismatch")]))}), {code: "invalid_commerce_response"});
  assert.deepEqual(lines.map(l => JSON.parse(l).outcome + ":" + JSON.parse(l).reason), ["refused:listing_host_mismatch"]);
});
