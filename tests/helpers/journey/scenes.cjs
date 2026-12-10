"use strict";
// The cards and listings of the live walkthroughs (rounds 7–9, 2026-12-08/09), written out by hand. Printing facts are
// public; listing titles keep the shapes the walkthroughs met on real stores, with synthetic sellers and prices near
// the ones seen, so the same rows land in the same hub sections.
const {createCatalog, printing} = require("./catalog.cjs");
const {shopifyProduct, sidecarResearch} = require("./offers.cjs");

const SKIES = (n, name, rarity, variant = "holo") => printing("en", "SWSH7", "Evolving Skies", n, name, rarity, variant, "2021-08-27");
const LOST = (n, name, rarity, variant = "holo") => printing("en", "SWSH11", "Lost Origin", n, name, rarity, variant, "2022-09-09");
const UMBREON = [SKIES("095/203", "Umbreon VMAX", "Holo Rare VMAX"), SKIES("188/203", "Umbreon V", "Ultra Rare"), SKIES("189/203", "Umbreon V", "Ultra Rare"),
  SKIES("214/203", "Umbreon VMAX", "Secret Rare", "holo_rainbow"), SKIES("215/203", "Umbreon VMAX", "Secret Rare")];
const GIRATINA = [LOST("130/196", "Giratina V", "Holo Rare V"), LOST("185/196", "Giratina V", "Ultra Rare"), LOST("186/196", "Giratina V", "Ultra Rare"),
  LOST("201/196", "Giratina VSTAR", "Secret Rare", "holo_rainbow"), LOST("212/196", "Giratina VSTAR", "Secret Rare", "holo_gold")];
const ids = list => list.map(c => c.card_id);

function catalog() {
  return createCatalog({printings: [...UMBREON, ...GIRATINA], answers: [
    {ask: /\b189\/203\b/, cards: ["en:SWSH7:189/203:holo"], task: "exact_coordinates"},
    {ask: /umbreon/i, cards: ids(UMBREON)},
    // A follow-up that names only the set: the catalog answers with the same printings, in its own order.
    {ask: /^the evolving skies ones?$/i, cards: ids(UMBREON)},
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
// eBay US search results (Browse, read by title) for a printing's query. Synthetic item numbers.
const EBAY = [
  {match: /215\/203/, offers: [
    {title: "Umbreon VMAX 215/203 Evolving Skies Alt Art PSA 9", priceMinor: 145000, url: "https://www.ebay.com/itm/100000000001"},
    {title: "Umbreon VMAX 215/203 Alt Art Evolving Skies Pokemon Card NM", priceMinor: 125000, url: "https://www.ebay.com/itm/100000000002", condition: "Ungraded"},
    {title: "2021 Pokemon Evolving Skies Umbreon VMAX 215/203 PSA 10", priceMinor: 290000, url: "https://www.ebay.com/itm/100000000003"},
  ]},
];
const offers = ({now = Date.now, ebay = false} = {}) => ({
  shopify: card => SHOPIFY[card.card_id]?.() ?? [],
  sidecar: (card, request) => sidecarResearch(card, request, {now: now()}),
  ...(ebay ? {ebay: ({query}) => ({mode: "live", observedAt: new Date(now()).toISOString(), offers: EBAY.find(e => e.match.test(query))?.offers ?? []})} : {}),
});
module.exports = {catalog, offers, UMBREON, GIRATINA};
