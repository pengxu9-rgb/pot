"use strict";
// The results page of a search with no card named, on the journey's pretend shops (used by results-*.test.cjs).
const {createBackend} = require("./journey/backend.cjs"), {openShopper} = require("./journey/shopper.cjs");
const {createCatalog, printing} = require("./journey/catalog.cjs"), {shopifyProduct, sidecarResearch} = require("./journey/offers.cjs");
const {createLiveCatalog} = require("../../src/lib/pokemon/liveCatalog.cjs");

const RAYQUAZA = {...printing("ja", "S3A", "伝説の鼓動", "056/076", "レックウザ", "A", "unverified", "2020-07-10")}, GENGAR = printing("ja", "S10A", "ダークファンタズマ", "074/071", "ゲンガー", "CHR", "holo", "2022-05-13");
const PIKACHU = printing("ja", "SV8", "超電ブレイカー", "132/106", "ピカチュウex", "SAR", "holo", "2024-10-18"), UMBREON = printing("en", "SWSH7", "Evolving Skies", "215/203", "Umbreon VMAX", "Secret Rare", "holo", "2021-08-27");
const PRINTINGS = [RAYQUAZA, GENGAR, PIKACHU, UMBREON];
const link = n => "https://www.ebay.com/itm/" + (100000000000 + n);
const EBAY = [["2020 Pokemon Japanese Rayquaza A Legendary Heartbeat #056/076 PSA 10", 17486], ["Pokemon Japanese Rayquaza Amazing Rare 056/076 S3a PSA 10", 17900], ["2022 Pokemon Japanese Gengar CHR Dark Phantasma 074/071 PSA 10", 12858],
  ["🔥 CHARMANDER • 2025 POKÉMON TARUKA • PSA 10 GEM MINT 🔥", 9000]];
const MORE = [["PSA 10 Rayquaza Amazing 056/076 Pokemon Japanese Legendary Heartbeat", 16000], ["Pikachu ex SAR 132/106 Super Electric Breaker Pokemon Japanese PSA 10", 29000]];
const SHOP = () => [shopifyProduct({title: "PSA 10 Rayquaza 056/076 Japanese Pokemon Card Legendary Heartbeat", amount: 17200, id: "901"}), shopifyProduct({title: "PSA 10 Gengar 074/071 Japanese Pokemon Card Proxy", amount: 2000, id: "902"})];
function shop({ebay = EBAY, stores = SHOP, observedAt = () => new Date().toISOString(), cardShop = () => [], real = true, answers = []} = {}) {
  const offers = {
    ebay: payload => {
      if (!payload.filters) return {mode: "live", observedAt: new Date().toISOString(), offers: [{title: EBAY[0][0], priceMinor: EBAY[0][1], url: link(0)}, {title: "Rayquaza 056/076 S3a Japanese Pokemon Amazing Rare PSA 10", priceMinor: 19900, url: link(77)}].filter(() => /056\/076/.test(payload.query))};
      const offset = payload.offset || 0, rows = offset ? MORE : ebay;
      return rows && {mode: "live", filters: payload.filters, observedAt: observedAt(), offers: rows.map(([title, priceMinor], i) => ({title, priceMinor, url: link(offset * 10 + i), language: "ja", grader: "PSA", grade: "10", currency: "USD"})),
        coverage: {source: "ebay_us", exhaustive: false, maxListings: 10, checkedListings: 10, offset, nextOffset: offset ? null : 10, pageStatus: offset ? "end" : "more"}};
    },
    graded: () => stores?.(), shopify: cardShop, sidecar: (card, request) => sidecarResearch(card, request),
  };
  const backend = createBackend({catalog: createCatalog({printings: PRINTINGS, answers, realSearch: real}), offers});
  return {backend, offers, page: openShopper(backend)};
}
const area = page => page.find(n => n.type === "section" && n.props["aria-label"] === "Cards for sale")[0];
const words = node => typeof node === "string" ? node : Array.isArray(node) ? node.map(words).join(" ") : node?.children ? words(node.children) : "";
const tidy = value => words(value).replace(/\s+/g, " ").trim();
const tiles = page => page.find(n => n.type === "li").filter(li => /offers?$/.test(tidy(li))).map(tidy);
const ask = async page => { await page.settle(); await page.say("Japanese PSA 10s under $300"); await page.settle(200); };

const service = printings => { const catalog = createCatalog({printings, answers: [], realSearch: true}), asked = [];
  return {asked, live: createLiveCatalog({baseUrl: "https://pokemon-commerce-index-journey.us-west1.run.app", getIdToken: async () => "journey", fetchImpl: async url => { const p = new URL(url).searchParams; asked.push(p.get("q")); return Response.json(catalog.page({q: p.get("q"), limit: Number(p.get("limit")), offset: Number(p.get("offset"))})); }})}; };
module.exports = {RAYQUAZA, GENGAR, PIKACHU, UMBREON, PRINTINGS, EBAY, MORE, SHOP, link, shop, area, tidy, tiles, ask, service, printing, shopifyProduct, sidecarResearch};
