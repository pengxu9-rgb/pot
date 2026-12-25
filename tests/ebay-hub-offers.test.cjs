"use strict";
// eBay US listings the card hub reads for a printing become hub offers (2026-12-09: list them in Pot with their
// buying options, not "2 listings matched by title · item prices · finish and edition unverified").
const test = require("node:test");
const assert = require("node:assert/strict");
const {ebayHubOffers} = require("../src/lib/pokemon/ebayHubOffers.cjs");
const {cardHubOffers, buyRoutes} = require("../src/lib/pokemon/cardHubOffers.cjs");
const W = require("../src/lib/pokemon/watchlist.cjs");

const card = {card_id: "en:SWSH7:215/203:holo", name: "Umbreon VMAX"};
const clock = Date.parse("2026-12-09T12:00:00Z");
const results = (offers, observedAt = new Date(clock).toISOString()) => ({mode: "live", observedAt, offers});
const listing = (n, title, dollars, extra = {}) => ({title, priceMinor: dollars * 100, url: `https://www.ebay.com/itm/10000000000${n}`, ...extra});

test("each listing is one eBay offer with its item link, grade claim and seller condition", () => {
  const [slab, raw] = ebayHubOffers(results([
    listing(1, "Umbreon VMAX 215/203 Evolving Skies PSA 9", 1450),
    listing(2, "Umbreon VMAX 215/203 Evolving Skies", 1250, {condition: "Ungraded"}),
  ]), card);
  assert.equal(slab.offer_id, "ebay_us:100000000001");
  assert.equal(slab.url, "https://www.ebay.com/itm/100000000001");
  assert.deepEqual([slab.source, slab.currency, slab.price_minor, slab.card_id], ["ebay_us", "USD", 145000, card.card_id]);
  assert.deepEqual(slab.grade, {kind: "slab", company: "PSA", value: "9", certificate_verified: false});
  assert.deepEqual(raw.grade, {kind: "unknown"});
  assert.equal(raw.seller_condition, "Ungraded");
  assert.equal(slab.fresh_until, "2026-12-09T12:05:00.000Z", "current for the 5 minutes the panel keeps eBay prices");
});

test("no offer from a synthetic search, an unpriced or non-item link, or a repeated item", () => {
  assert.deepEqual(ebayHubOffers({...results([listing(1, "Umbreon VMAX", 10)]), mode: "synthetic"}, card), []);
  const out = ebayHubOffers(results([
    listing(1, "Umbreon VMAX 215/203", 0),
    {title: "Umbreon VMAX 215/203", priceMinor: 900, url: "https://www.ebay.com/sch/i.html?_nkw=umbreon"},
    {title: "Umbreon VMAX 215/203", priceMinor: 900, url: "https://ebay.example/itm/100000000003"},
    listing(4, "Umbreon VMAX 215/203 PSA 9", 900), listing(4, "Umbreon VMAX 215/203 PSA 9", 900),
  ]), card);
  assert.deepEqual(out.map(o => o.offer_id), ["ebay_us:100000000004"]);
});

test("the hub lists them to check, with the eBay buying option, and the Watchlist never keeps them as a price", () => {
  const offers = ebayHubOffers(results([listing(1, "Umbreon VMAX 215/203 Evolving Skies PSA 9", 1450)]), card);
  const list = cardHubOffers(offers, {cardId: card.card_id, clock, requestedPsaGrade: "9"});
  const [row] = list.check;
  assert.equal(row.platform, "eBay");
  assert.deepEqual(buyRoutes(row, {country: "HK"}).map(route => route.label), ["Buy for $1,450.00"]);
  assert.match(row.match.text, /^The seller’s title names this card, set and number · check the photo/);
  assert.equal(W.lastCheckFrom(list, card.card_id, clock), null, "a title match read live is not the card's last price");
});

test("eBay title matches never mark a checked listing far below (pot#116 review)", () => {
  const exact = {offer_id: "shop-1", source: "shopify", card_id: card.card_id, title: "Umbreon VMAX 215/203 PSA 9", url: "https://shop.example/p/1",
    price_minor: 17200, currency: "USD", availability: "available", observed_at: new Date(clock).toISOString(), scope: "listing"};
  const ebay = ebayHubOffers(results([400, 420, 450].map((d, i) => listing(i + 1, "Umbreon VMAX 215/203 PSA 9", d))), card);
  const list = cardHubOffers([exact, ...ebay], {cardId: card.card_id, clock, requestedPsaGrade: "9"});
  const rows = [...list.exact, ...list.check];
  assert.ok(rows.every(r => !r.farBelow), "three eBay asks are no baseline for the $172 listing");
});
