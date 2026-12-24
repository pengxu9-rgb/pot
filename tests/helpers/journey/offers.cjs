"use strict";
// Listings a journey's sellers show. Titles are the shapes walkthroughs met on real stores; stores, ids, links and
// sellers are synthetic, so no merchant's listing is kept.
let next = 0;
// A product as Shopify's catalog search returns it (shape of tests/shopifyCatalogSamples.cjs).
function shopifyProduct({title, amount, currency = "USD", available = true, shop = "1", id = String(++next), description = "", options = [], checkout = true}) {
  const image = `https://cdn.shopify.com/s/files/1/0001/files/journey-${id}.png?v=1`;
  return {id: "gid://shopify/p/journey" + id, title, description: {plain: description}, media: [{type: "image", url: image}],
    variants: [{id: "gid://shopify/ProductVariant/" + id, title, url: `https://journey-cards-${shop}.example.org/products/card-${id}?variant=${id}`,
      price: {amount, currency}, availability: {available}, options, eligible: {native_checkout: false},
      ...(checkout ? {checkout_url: `https://journey-cards-${shop}.example.org/cart/${id}:1?_gsid=journey&utm_source=shopify&utm_medium=catalog`} : {}),
      seller: {id: "gid://shopify/Shop/" + shop, name: "Journey seller " + shop, url: `https://journey-cards-${shop}.example.org`, domain: `journey-${shop}.myshopify.com`},
      media: [{type: "image", url: image}]}]};
}
// The commerce sidecar's answer for the forwarder sources: every source read, with the listings given (none by default).
// `readiness` adds the sidecar's source readiness rows (tests/sourceReadinessSamples.cjs); without it no photo is shown.
function sidecarResearch(card, request, {offers = [], now = Date.now(), readiness} = {}) {
  return {schema: "pokemon.agent-commerce.v1", mode: "on_demand_research", card_id: card.card_id, checked_at: new Date(now).toISOString(),
    platforms: request.platforms.map(source => ({source, status: "ok", message: "Public source observation"})), offers,
    forwarders: [{id: "buyship", label: "Buy & Ship", quote_available: true, manual_handoff_available: true}], ...(readiness ? {source_readiness: readiness} : {})};
}
module.exports = {shopifyProduct, sidecarResearch};
