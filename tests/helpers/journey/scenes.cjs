"use strict";
// The cards and listings of the live walkthroughs (rounds 7–9, 2026-12-08/09), written out by hand. Printing facts are
// public; listing titles keep the shapes the walkthroughs met on real stores, with synthetic sellers and prices near
// the ones seen, so the same rows land in the same hub sections.
const {createCatalog, printing} = require("./catalog.cjs");
const {shopifyProduct, sidecarResearch} = require("./offers.cjs");
const {readiness} = require("../../sourceReadinessSamples.cjs");

const SKIES = (n, name, rarity, variant = "holo") => printing("en", "SWSH7", "Evolving Skies", n, name, rarity, variant, "2021-08-27");
const LOST = (n, name, rarity, variant = "holo") => printing("en", "SWSH11", "Lost Origin", n, name, rarity, variant, "2022-09-09");
const UMBREON = [SKIES("095/203", "Umbreon VMAX", "Holo Rare VMAX"), SKIES("188/203", "Umbreon V", "Ultra Rare"), SKIES("189/203", "Umbreon V", "Ultra Rare"),
  SKIES("214/203", "Umbreon VMAX", "Secret Rare", "holo_rainbow"), SKIES("215/203", "Umbreon VMAX", "Secret Rare")];
const GIRATINA = [LOST("130/196", "Giratina V", "Holo Rare V"), LOST("185/196", "Giratina V", "Ultra Rare"), LOST("186/196", "Giratina V", "Ultra Rare"),
  LOST("201/196", "Giratina VSTAR", "Secret Rare", "holo_rainbow"), LOST("212/196", "Giratina VSTAR", "Secret Rare", "holo_gold")];
// Walkthroughs 3–6 (2026-12-09): Japanese Scarlet & Violet cards whose rarity the card data names in English tiers
// (151) or bare codes (Super Electric Breaker), listed in the provider's order with the SAR not first.
const S151 = (n, name, rarity) => printing("ja", "SV2A", "Pokémon Card 151", n, name, rarity, "holo", "2023-06-16");
const SV8 = (n, name, rarity) => printing("ja", "SV8", "Super Electric Breaker", n, name, rarity, "holo", "2024-10-18");
const MEW = [S151("151/165", "Mew ex", "Double Rare"), S151("195/165", "Mew ex", "Ultra Rare"), S151("205/165", "Mew ex", "Special Illustration Rare"),
  S151("208/165", "Mew ex", "Mega Hyper Rare")];
const PIKACHU = [SV8("033/106", "Pikachu ex", "RR"), SV8("120/106", "Pikachu ex", "SR"), SV8("136/106", "Pikachu ex", "UR"), SV8("132/106", "Pikachu ex", "SAR")];
const ids = list => list.map(c => c.card_id);

function catalog() {
  return createCatalog({printings: [...UMBREON, ...GIRATINA, ...MEW, ...PIKACHU], answers: [
    {ask: /mew ex/i, cards: ids(MEW)},
    {ask: /pikachu ex/i, cards: ids(PIKACHU)},
    {ask: /\b189\/203\b/, cards: ["en:SWSH7:189/203:holo"], task: "exact_coordinates"},
    {ask: /umbreon/i, cards: ids(UMBREON)},
    // A follow-up that names only the set ("the Evolving Skies ones", asked for by its code): the same printings, in the
    // catalog's own order.
    {ask: /^SWSH7$/, cards: ids(UMBREON)},
    {ask: /giratina/i, cards: ids(GIRATINA)},
  ]});
}
// Shopify search results per printing (walkthrough 8: #094 and SWSH203 are other printings; walkthrough 9: an
// ungraded "Alternate Full Art" copy under budget in a PSA 10 search).
const SHOPIFY = {
  "en:SWSH7:215/203:holo": () => [
    shopifyProduct({title: "Umbreon VMAX 215/203 Evolving Skies Alt Art PSA 9", amount: 132999, shop: "1"}),
    shopifyProduct({title: "Umbreon VMAX (Alternate Art Secret) 215/203 PSA 9 MINT", amount: 149500, shop: "2"}),
    shopifyProduct({title: "Umbreon VMAX #094 Evolving Skies PSA 9", amount: 32999, shop: "3"}),
    shopifyProduct({title: "Umbreon VMAX SWSH203 Black Star Promo PSA 9", amount: 45000, shop: "4"}),
    shopifyProduct({title: "Umbreon VMAX 215/203 Alt Art", amount: 189900, shop: "5"}),
  ],
  "en:SWSH11:186/196:holo": () => [
    shopifyProduct({title: "Giratina V (Alternate Full Art) (186/196)", amount: 78400, shop: "6"}),
    shopifyProduct({title: "Giratina V 186/196 Lost Origin Alt Art PSA 10", amount: 115000, shop: "7"}),
    shopifyProduct({title: "Giratina V Alt Art 186/196 PSA 10 GEM MINT", amount: 129900, shop: "8"}),
  ],
};
// Walkthrough 8 (2026-12-09): Umbreon V 189/203 PSA 9 copies, every one above a $300 limit.
SHOPIFY["en:SWSH7:189/203:holo"] = () => [
  shopifyProduct({title: "Umbreon V 189/203 Evolving Skies Full Art PSA 9", amount: 32999, shop: "1"}),
  shopifyProduct({title: "Umbreon V (Full Art) 189/203 PSA 9 MINT", amount: 36500, shop: "2"}),
];
// Walkthroughs 4–5 (2026-12-09): Mew ex SAR 205/165 PSA 10. A "PSA10 Mew ex SAR" at $40 against asks of $277 and up;
// an ungraded copy ("Condition: A-") among the slabs.
SHOPIFY["ja:SV2A:205/165:holo"] = () => [
  shopifyProduct({title: "Mew ex SAR 205/165 Pokemon Card 151 Japanese PSA 10", amount: 27700, shop: "1"}),
  shopifyProduct({title: "Mew ex 205/165 SAR Japanese 151 PSA 10 GEM MINT", amount: 28900, shop: "2"}),
  shopifyProduct({title: "Japanese Mew ex Special Art Rare 205/165 SV2a PSA 10", amount: 31000, shop: "3"}),
  shopifyProduct({title: "PSA10 Mew ex SAR Japanese Graded Card", amount: 4000, shop: "4"}),
  shopifyProduct({title: "Mew ex SAR 205/165 SV2a Japanese Condition: A-", amount: 17254, shop: "5"}),
];
// Walkthrough 6 (2026-12-09): Pikachu ex SAR 132/106 (SV8), slabs and one ungraded copy.
SHOPIFY["ja:SV8:132/106:holo"] = () => [
  shopifyProduct({title: "Pikachu ex SAR 132/106 Super Electric Breaker Japanese PSA 10", amount: 52000, shop: "1"}),
  shopifyProduct({title: "Pikachu ex 132/106 SAR SV8 Japanese PSA 9", amount: 41000, shop: "2"}),
  shopifyProduct({title: "Pikachu ex SAR 132/106 SV8 Japanese Near Mint", amount: 37400, shop: "3"}),
];
// SNKRDUNK copies: no structured listing identity, on a product page that names the catalog's set and number
// (walkthrough 3, 2026-12-09: "Mew ex SAR[SV2a 205/165]" was told to check its set and number).
// Walkthrough 5 (2026-12-09): SNKRDUNK grades an ungraded copy by condition ("Condition: A-"); both copies carry photos.
function snkrdunkOnProductPage(card, {id, product, price, now, slab = true}) {
  const url = `https://snkrdunk.com/apparels/${product}/used/${id}`, at = new Date(now - 5000).toISOString(), until = new Date(now + 120000).toISOString();
  const [language, set_code, collector_number, finish] = card.card_id.split(":"), fields = ["language", "set_code", "collector_number", "finish", "edition"];
  return {offer_id: "snkr-" + id, source: "snkrdunk", native_id: id, url, title: `${card.name} SAR [${card.set_code} ${card.collector_number}] ${slab ? "PSA 10" : "Condition: A-"}`, scope: "listing",
    price_minor: price, currency: "JPY", availability: "available", listing_status: "on_sale", observed_at: at, fresh_until: until, listing_quantity: 1,
    grade: slab ? {kind: "slab", company: "PSA", value: "10", certificate_verified: false} : {kind: "raw", company: null, value: null, certificate_verified: false},
    ...(slab ? {} : {seller_condition: "A-"}),
    listing_photos: [1, 2].map(n => ({url: `https://cdn.snkrdunk.com/apparel_used_listings/00000000-0000-4000-8000-0000${id}/${n}.jpg`, role: "listing_photo", listing_url: url,
      evidence_ref: "synthetic:snkrdunk-photo", observed_at: at})),
    certificate: {number_claim: null, status: "number_missing", physical_authenticity: "not_verified"},
    seller: {id: "journey-snkr-" + id, display_name: "Journey SNKRDUNK seller " + id, url: null, evidence_ref: "synthetic:seller", observed_at: at, reputation: null},
    card_id: card.card_id, identity_status: "unverified_candidate",
    identity_evidence: {status: "candidate", target_card_id: card.card_id, target: {language, set_code, collector_number, finish, edition: "standard", evidence_ref: "fixture:server-catalog"},
      claims: Object.fromEntries(fields.map(f => [f, null])), matched_fields: [], missing_fields: fields, conflicting_fields: [],
      listing_url: null, evidence_ref: null, observed_at: at, basis: "unavailable", authenticity_verified: false},
    platform_product_reference: {schema: "pokemon.platform-product-reference.v1", source: "snkrdunk", source_product_id: product, listing_url: url,
      observed_at: at, evidence_ref: "synthetic:pp", basis: "path_bound_product_fields", status: "reported", set_code, collector_number,
      catalog_match_verified: false, physical_copy_verified: false},
    catalog_coordinate_match: {schema: "pokemon.catalog-coordinate-match.v1", target_card_id: card.card_id, source_product_id: product, status: "coordinates_match",
      matched_fields: ["set_code", "collector_number"], conflicting_fields: [], missing_fields: ["language", "finish", "edition"],
      source_evidence_ref: "synthetic:pp", catalog_evidence_ref: "fixture:server-catalog", printing_verified: false, physical_copy_verified: false}};
}
const SIDECAR = {
  "ja:SV2A:205/165:holo": (card, now) => [snkrdunkOnProductPage(card, {id: "70000001", product: "120001", price: 150000, now}),
    snkrdunkOnProductPage(card, {id: "70000002", product: "120001", price: 190000, now}),
    snkrdunkOnProductPage(card, {id: "70000003", product: "120001", price: 98000, now, slab: false})],
};
// eBay US search results (Browse, read by title) for a printing's query. Synthetic item numbers.
const EBAY = [
  // Walkthrough 4: two "Hyper Rare … 205/165" titles were the gold 208/165; the $200 one set the range's low end.
  {match: /205\/165/, offers: [
    {title: "Mew ex SAR 205/165 SV2a Japanese PSA 10", priceMinor: 32500, url: "https://www.ebay.com/itm/100000000011"},
    {title: "PSA 10 Japanese Mew ex Special Art Rare 205/165 SV2a", priceMinor: 35900, url: "https://www.ebay.com/itm/100000000012"},
    {title: "Mew ex Hyper Rare Gold 205/165 SV2a Japanese PSA 10", priceMinor: 20000, url: "https://www.ebay.com/itm/100000000013"},
  ]},
  {match: /215\/203/, offers: [
    {title: "Umbreon VMAX 215/203 Evolving Skies Alt Art PSA 9", priceMinor: 145000, url: "https://www.ebay.com/itm/100000000001"},
    {title: "Umbreon VMAX 215/203 Alt Art Evolving Skies Pokemon Card NM", priceMinor: 125000, url: "https://www.ebay.com/itm/100000000002", condition: "Ungraded"},
    {title: "2021 Pokemon Evolving Skies Umbreon VMAX 215/203 PSA 10", priceMinor: 290000, url: "https://www.ebay.com/itm/100000000003"},
  ]},
];
const offers = ({now = Date.now, ebay = false} = {}) => ({
  shopify: card => SHOPIFY[card.card_id]?.() ?? [],
  sidecar: (card, request) => SIDECAR[card?.card_id]
    ? sidecarResearch(card, request, {now: now(), offers: SIDECAR[card.card_id](card, now()).filter(o => request.platforms.includes(o.source)), readiness: readiness({source: "snkrdunk"})})
    : sidecarResearch(card, request, {now: now()}),
  ...(ebay ? {ebay: ({query}) => ({mode: "live", observedAt: new Date(now()).toISOString(), offers: EBAY.find(e => e.match.test(query))?.offers ?? []})} : {}),
});
module.exports = {catalog, offers, UMBREON, GIRATINA, MEW, PIKACHU};
