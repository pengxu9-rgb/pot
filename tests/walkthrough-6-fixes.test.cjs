"use strict";
// Walkthrough 6 (2026-12-09, live on cert-2a67cc8061b8): Japanese Pikachu ex SAR 132/106 (Super Electric Breaker), PSA 10.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const s = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {validateCommerceResponse} = require("../src/lib/pokemon/commerceContract.cjs");
const {singlePsaGrade, matchesOfferFilters} = require("../src/lib/pokemon/shopperOfferFilters.cjs");
const {rarityLabel} = require("../src/lib/pokemon/rarityLabel.cjs");
const {rarityFirst} = require("../src/lib/pokemon/rarityMark.cjs");
const {card, now, product} = require("./shopifyCatalogSamples.cjs");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");
const src = file => fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper", file), "utf8");

const titled = (title, extra = {}) => {
  const p = product(extra);
  p.title = title;
  for (const v of p.variants) v.title = title;
  return p;
};
const claimFor = (title, extra) => {
  const r = s.normalizeCatalog({products: [titled(title, extra)]}, card, {now});
  validateCommerceResponse("research", r);
  return r.offers[0].certificate_number_claim;
};

test("a certificate number written right after the PSA grade in a Shopify title is the seller's number claim", () => {
  const base = "Synthetic Japanese Charizard ex SV4a 349/190";
  assert.equal(claimFor(`${base} PSA 10 105988558`), "105988558", "the walkthrough's shape");
  assert.equal(claimFor(`${base} PSA 10 #105988558`), "105988558");
  assert.equal(claimFor(`${base} PSA 10 Cert 105988558`), "105988558");
  const r = s.normalizeCatalog({products: [titled(`${base} PSA 10 105988558`)]}, card, {now});
  assert.equal(r.offers[0].certificate.status, "not_checked", "a claim, not a checked certificate");
  assert.equal(r.offers[0].certificate.physical_authenticity, "not_verified");
});

test("other numbers in a title are not read as a certificate", () => {
  const base = "Synthetic Japanese Charizard ex SV4a 349/190";
  assert.equal(claimFor(`${base} PSA 10`), null, "no number");
  assert.equal(claimFor(`105988558 ${base} PSA 10`), null, "not after the grade");
  assert.equal(claimFor(`${base} PSA 10 105988558 105988559`), null, "two numbers");
  assert.equal(claimFor(`${base} PSA 10 1059`), null, "too short");
  assert.equal(claimFor(`${base} BGS 10 105988558`), null, "PSA only");
  assert.equal(claimFor(`${base} PSA 9 or PSA 10 105988558`), null, "an ambiguous grade claim");
  assert.equal(claimFor(`${base} PSA 10 105988558`, {cert: "12345678"}), "12345678", "a certificate option still wins");
});

test("a grade filter of PSA 10 alone keeps the research a PSA 10 search", () => {
  assert.equal(singlePsaGrade(null), "", "no filter");
  assert.equal(singlePsaGrade(["PSA:10"]), "10");
  assert.equal(singlePsaGrade(["PSA:8.5"]), "8.5");
  assert.equal(singlePsaGrade(["PSA:10", "PSA:9"]), null, "two grades");
  assert.equal(singlePsaGrade(["BGS:10"]), null);
  assert.equal(singlePsaGrade([]), null, "nothing ticked");
  // One rule for the grade the listings are for (shopperOfferFilters.cjs requestedGrade): the filter's single PSA grade
  // when the shopper set a Grade filter, "" when it names none, else the chat's.
  const {requestedGrade} = require("../src/lib/pokemon/shopperOfferFilters.cjs");
  assert.equal(requestedGrade({customGrade: true, researchGrade: "9"}, "10"), "9");
  assert.equal(requestedGrade({customGrade: true, researchGrade: ""}, "10"), "", "a filter naming no single PSA grade");
  assert.equal(requestedGrade({customGrade: false, researchGrade: "9"}, "10"), "10");
  assert.equal(requestedGrade(undefined, undefined), undefined, "no filters: the caller's own rule");
  const shopper = src("PrivateShopper.tsx");
  assert.match(shopper, /researchGrade:independentGrade\|\|""/);
  assert.match(shopper, /const independentGrade=singlePsaGrade\(choices\.grades\);/);
  // No call site writes the rule out again.
  for (const file of ["MobileAgent.tsx", "useMobileAgent.ts", "PrivateWorkspace.tsx"])
    assert.doesNotMatch(src(file), /customGrade(?:Filter)?\?(?:listingFilters|customGradeFilter)\.researchGrade(?:\|\||:)/, file);
  // The walkthrough's PSA 10 Shopify copies pass the PSA 10 filter once the search reads them.
  const g = s.gradeClaim("2024 Pikachu ex 132 SV8 Japanese PSA 10 105988558");
  assert.equal(matchesOfferFilters({source: "shopify", grade: g}, {markets: null, grades: ["PSA:10"]}, ["snkrdunk", "shopify"]), true);
});

test("when the user's filters hide every offer the hub says so and offers to show them all", () => {
  let shown = 0;
  const h = harness("CardHub.tsx", {identity: null, offers: [], cardId, clock, requestedPsaGrade: "", gradeLabel: "Your filter",
    shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false, onWatch() {}, onEditTerms() {},
    quotable: () => false, storeCheckout: true, onQuote() {}, onStoreCheckout() {}, busy: false, onRefresh() {},
    filterHidden: 21, onShowAll: () => shown++});
  const page = h.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(page, /Your filters hide all 21 offers\./);
  assert.match(page, /Nothing here matches the platforms and grades you chose\./);
  assert.doesNotMatch(page, /No offers yet for this card|No offers in this check yet/);
  h.find(n => n.type === "button" && /Show all platforms and grades/.test(JSON.stringify(n.props.children)))[0].props.onClick();
  assert.equal(shown, 1);
  const empty = harness("CardHub.tsx", {identity: null, offers: [], cardId, clock, requestedPsaGrade: "10", gradeLabel: "PSA 10",
    shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false, onWatch() {}, onEditTerms() {},
    quotable: () => false, storeCheckout: true, onQuote() {}, onStoreCheckout() {}, busy: false, onRefresh() {}});
  assert.match(empty.html, /No offers yet for this card/, "an empty check still says so");
  assert.match(src("MobileAgent.tsx"), /filterHidden=\{filterHidden\} onShowAll=\{listingFilters\?\.showAll\}/);
  assert.match(src("PrivateShopper.tsx"), /showAll:\(\)=>setChoices\(defaultOfferFilters\(\)\)/);
  void listing;
});

test("Escape closes an open filter menu without closing the hub, wherever focus is", () => {
  const filters = src("ShopperOfferFilters.tsx");
  assert.match(filters, /document\.addEventListener\("keydown",escape,true\);/);
  assert.match(filters, /document\.removeEventListener\("keydown",escape,true\);/);
  assert.doesNotMatch(filters, /root\.current\?\.addEventListener\("keydown",escape\)/);
  assert.match(filters, /event\.preventDefault\(\);event\.stopPropagation\(\);/);
});

test("Japanese Scarlet & Violet cards stored with a bare code read and sort like named ones", () => {
  const sv8 = (n, rarity) => ({card_id: "ja:SV8:" + n + ":holo", language: "ja", set_code: "SV8", collector_number: n, rarity});
  assert.equal(rarityLabel(sv8("132/106", "SAR")), "SAR · Special Art Rare");
  assert.equal(rarityLabel(sv8("122/106", "SR")), "SR · Super Rare");
  assert.equal(rarityLabel(sv8("033/106", "RR")), "RR · Double Rare");
  assert.equal(rarityLabel(sv8("136/106", "UR")), "UR · gold");
  assert.equal(rarityLabel(sv8("100/106", "AR")), "AR · Art Rare");
  assert.equal(rarityLabel(sv8("001/106", "C")), "C", "other codes as stored");
  assert.equal(rarityLabel({...sv8("132/106", "SAR"), language: "en", card_id: "en:SV8:132/106:holo"}), "SAR", "Japanese only");
  const cards = [sv8("033/106", "RR"), sv8("122/106", "SR"), sv8("132/106", "SAR")];
  assert.equal(rarityFirst(cards, "Pikachu ex SAR Super Electric Breaker PSA 10, Japanese")[0].collector_number, "132/106");
  assert.equal(rarityFirst(cards, "Pikachu ex SR")[0].collector_number, "122/106");
});
