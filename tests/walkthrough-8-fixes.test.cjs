"use strict";
// Walkthrough 8 (2026-12-09, live on walk7-91a62962b179): Umbreon VMAX 215/203 PSA 9 under $1500, then "What about the
// Umbreon V 189/203?". Shopify titles naming another card by a bare "#094" or a promo "SWSH203" were listed as
// listings to check, cheapest first; and the hub headline said nothing when every listing to check was over budget.
const test = require("node:test"), assert = require("node:assert/strict");
const s = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {validateCommerceResponse} = require("../src/lib/pokemon/commerceContract.cjs");
const {hubHeadline} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {card, now, product} = require("./shopifyCatalogSamples.cjs");

const titled = title => {
  const p = product();
  p.title = title;
  for (const v of p.variants) v.title = title;
  return p;
};
const offerFor = title => {
  const r = s.normalizeCatalog({products: [titled(title)]}, card, {now});
  validateCommerceResponse("research", r);
  return r.offers[0];
};
const base = "Synthetic Japanese Charizard ex SV4a";

test("a bare #number naming another card is a conflict; the card's own bare number is no claim", () => {
  const other = offerFor(`${base} #094 PSA 10`);
  assert.equal(other.identity_status, "identity_conflict");
  assert.deepEqual(other.identity_evidence.conflicting_fields, ["collector_number"]);
  assert.equal(other.identity_evidence.claims.collector_number, "94");
  const own = offerFor(`${base} #349 PSA 10`);
  assert.equal(own.identity_status, "unverified_candidate", "never a match on its own");
  assert.equal(own.identity_evidence.claims.collector_number, null);
  assert.ok(own.identity_evidence.missing_fields.includes("collector_number"));
});

test("two different numbers are unclear, and certificate numbers and two bare numbers are no claim", () => {
  // Step 4 (2026-12-10): Shopify used to trust the full number here while eBay dropped the listing; the one title
  // reader calls two different numbers unclear, so the row asks for a number check instead of claiming a match.
  const two = offerFor(`${base} 349/190 #094 PSA 10`);
  assert.equal(two.identity_evidence.claims.collector_number, null);
  assert.ok(two.identity_evidence.missing_fields.includes("collector_number"));
  assert.equal(offerFor(`${base} 349/190 #349 PSA 10`).identity_evidence.claims.collector_number, "349/190", "its own number twice");
  assert.equal(offerFor(`${base} PSA 10 #105988558`).identity_evidence.claims.collector_number, null, "a certificate number");
  assert.equal(offerFor(`${base} #12 #349 PSA 10`).identity_evidence.claims.collector_number, null, "two bare numbers");
  assert.equal(offerFor(`${base} PSA-0021 PSA 10`).identity_evidence.claims.collector_number, null, "no #");
  assert.equal(s.claimsFromTitle("Umbreon V - 2021 Pokémon Sword & Shield #094 - PSA 9 (PSA-0021)").collector_number, "94", "the walkthrough's title");
});

test("a Sword & Shield promo number claims the promo set", () => {
  assert.equal(s.claimsFromTitle("Umbreon V SWSH203 PSA 9 Promo V Heroes Tin Pokémon Card 2022 Single Strike Holo").set_code, "SWSHP");
  const promo = offerFor("Synthetic Japanese Charizard ex SWSH203 Promo PSA 10");
  assert.equal(promo.identity_status, "identity_conflict");
  assert.ok(promo.identity_evidence.conflicting_fields.includes("set_code"));
  assert.equal(s.claimsFromTitle("Charizard ex SV4a SWSH203").set_code, "SV4A", "a named set is kept");
  assert.equal(s.claimsFromTitle("Charizard SWSH 2021 binder").set_code, null, "no promo number");
});

const usd = minor => ({currency: "USD", minor, label: "$" + minor / 100});
test("the headline says when every listing to check in the budget's currency is over it", () => {
  const budget = {minor: 150000, currency: "USD"};
  const over = {total: 2, cheapest: null, check: [{price: usd(220000), overBudget: true}, {price: {currency: "CAD", minor: 350000}, overBudget: false}]};
  assert.equal(hubHeadline(over, budget), "No exact match yet, and every USD listing to check is above your budget of $1,500.00. Check the listings below before buying.");
  const within = {...over, check: [...over.check, {price: usd(35000), overBudget: false}]};
  assert.equal(hubHeadline(within, budget), "No exact match yet. Check the listings below before buying.");
  assert.equal(hubHeadline(over, null), "No exact match yet. Check the listings below before buying.");
  assert.equal(hubHeadline({...over, check: [{price: {currency: "CAD", minor: 350000}, overBudget: false}]}, budget),
    "No exact match yet. Check the listings below before buying.", "nothing in the budget's currency");
});
