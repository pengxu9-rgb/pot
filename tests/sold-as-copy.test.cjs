"use strict";
// Live 2026-12-25: the first offer for Umbreon VMAX 215/203 was a slab its own seller calls a proxy, $229 against asks of
// $1,950 and more, with "Store checkout" and no word about it. Titles as sellers write them; the shops are synthetic.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {soldAsCopy, copyLine, wordingDoubt} = require("../src/lib/pokemon/originalCard.cjs");
const {comparisonAssessment} = require("../src/lib/pokemon/comparisonQuality.cjs");
const {cardHubOffers, unquotedReason} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {bnsSandboxListingAllowed} = require("../src/lib/pokemon/bnsChatState.cjs");
const {shopifyProduct} = require("./helpers/journey/offers.cjs");
const samples = require("./comparisonQualitySamples.cjs");

const NOW = Date.parse("2026-12-25T00:00:00Z");
const UMBREON = {language: "en", set_code: "SWSH7", collector_number: "215/203", name: "Umbreon VMAX", card_id: "en:SWSH7:215/203:holo", set_name: "Evolving Skies", rarity: "Secret Rare", en: "Umbreon VMAX"};
const PROXY = "Graded PSA Style Umbreon VMAX Evolving Skies 215/203 Holo Secret Rare Pokemon Tcg Slab Eevee Set swsh Proxy";
const listing = (title, amount, n, shop) => {
  const offer = normalizeCatalog({products: [shopifyProduct({title, amount})]}, UMBREON, {now: NOW, cardNames: ["Umbreon VMAX"]}).offers[0];
  return {...offer, offer_id: "shopify:" + n, ...(shop ? {seller: {...offer.seller, display_name: shop}} : {})};
};
const fake = listing(PROXY, 22900, 1), real = listing("Umbreon VMAX 215/203 Evolving Skies English Pokemon TCG", 220000, 2), other = listing("Pokemon Umbreon VMAX 215/203 Evolving Skies Alt Art English", 235000, 3);
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const said = (title, shop) => soldAsCopy({title, seller: {display_name: shop}})?.word ?? null;

test("the seller's own words decide, and the plainest one is quoted", () => {
  for (const [title, word] of [[PROXY, "Proxy"], ["Replica Charizard 4/102", "Replica"], ["Charizard custom card", "custom card"], ["Custom Pokemon Charizard Gold Card", "Custom Pokemon Charizard Gold Card"], ["Mimikyu fan art", "fan art"], ["Pikachu PSA style slab", "PSA style"],
    ["Pikachu 025/165 Not Genuine", "Not Genuine"], ["non-official Pikachu 025/165", "non-official"], ["ブラッキーVMAX オリカ", "オリカ"], ["リザードン プロキシ 201/165", "プロキシ"], ["喷火龙 高仿 199/165", "高仿"], ["Charizard Pr0xy 199/165", "Pr0xy"],
    // Not ruled out by a "no" about something else, nor by "free" behind it.
    ["Mew ex 205/165 No Grade Proxy", "Proxy"], ["Umbreon Proxy Free Shipping", "Proxy"], ["No Returns, Replica Mew ex", "Replica"]]) assert.equal(said(title), word, title);
  for (const title of ["Umbreon VMAX 215/203 PSA 10", "Charizard 4/102 NOT A PROXY", "Mew ex 205/165 no fakes or proxies", "100% Authentic, not fake/replica", "Real card, no reproduction", "It isn’t a proxy: Umbreon VMAX", "Charizard 199/165 anti-counterfeit slab", "偽物ではありません ピカチュウ", "不是假卡 喷火龙",
    "Custom case for Charizard card", "Charizard PSA 10 custom slab label", "handmade display stand + Charizard 199/165", "Fan Club 9/165", "Charizard Metal Card Celebrations", "Charizard Celebrations reprint 4/102", "PSA AUTHENTIC ALTERED Charizard", "", null]) assert.equal(said(title), null, String(title));
  assert.equal(said("Umbreon VMAX 215/203", "Synthetic Proxies TCG"), "Synthetic Proxies TCG"); assert.equal(said("Umbreon VMAX 215/203", "No Fakes Synthetic Cards"), null); assert.equal(said("Umbreon VMAX 215/203", "Synthetic Card Shop"), null);
  assert.equal(copyLine(soldAsCopy(fake)), "The seller’s title says “Proxy”: not an original card");
  assert.equal(copyLine(soldAsCopy({title: "Umbreon", seller: {display_name: "Synthetic Proxies TCG"}})), "Sold by “Synthetic Proxies TCG”: probably not an original card");
});

test("a word also said of real cards, or a copy denied, only asks to look", () => {
  for (const title of ["Charizard 4/102 NOT A PROXY", "Charizard Celebrations reprint 4/102", "Charizard Metal Card Celebrations", "Altered art Pikachu"]) assert.match(wordingDoubt({title}), /check it’s an original card/, title);
  for (const title of ["Umbreon VMAX 215/203 PSA 10", PROXY]) assert.equal(wordingDoubt({title}), "", title);
  const row = cardHubOffers([listing("Umbreon VMAX 215/203 Evolving Skies English not a proxy", 210000, 4), real], {cardId: UMBREON.card_id, clock: NOW, storeCheckout: true}).check.find(r => r.id === "shopify:4");
  assert.match(row.doubt, /check it’s an original card/); assert.equal(row.route.kind, "store", "it can still be bought");
});

test("a listing sold as a proxy is set aside for that reason, whatever else it is, and is nobody's price", () => {
  assert.deepEqual([comparisonAssessment(fake, UMBREON.card_id, NOW).section, comparisonAssessment(fake, UMBREON.card_id, NOW).reasons[0]], ["excluded", "not_original"]);
  assert.equal(comparisonAssessment({...fake, availability: "sold_out"}, UMBREON.card_id, NOW).reasons[0], "not_original"); assert.equal(comparisonAssessment(real, UMBREON.card_id, NOW).section, "review");
  const list = cardHubOffers([fake, real, other], {cardId: UMBREON.card_id, clock: NOW, storeCheckout: true, quotable: () => true});
  assert.deepEqual([list.exact, list.check, list.other].map(rows => rows.map(r => r.id)), [[], ["shopify:2", "shopify:3"], ["shopify:1"]]);
  assert.equal(list.other[0].route.label, "See listing ↗"); assert.ok(list.check.every(r => r.route.kind === "store" && !r.doubt));
  // A Mercari or SNKRDUNK listing gets no Buy&Ship price either, and says why.
  const mercari = {...samples.listing("m-psa10"), title: "ピカチュウ 173/165 SV2a PSA10 レプリカ"};
  assert.equal(bnsSandboxListingAllowed(samples.listing("m-psa10"), samples.cardId, samples.clock), true); assert.equal(bnsSandboxListingAllowed(mercari, samples.cardId, samples.clock), false);
  const {canSelectForTarget} = require("../src/lib/pokemon/offerEvidence.cjs");
  assert.deepEqual([canSelectForTarget(samples.listing("m-psa10"), samples.cardId, samples.clock), canSelectForTarget(mercari, samples.cardId, samples.clock)], [true, false], "nor through the chat or a saved step");
  assert.match(unquotedReason(cardHubOffers([mercari], {cardId: samples.cardId, clock: samples.clock}).other[0]), /by the seller’s own words it isn’t an original card/);
});

test("the offer list shows it last and folded, with the seller's word, and no way to buy it through Pot", () => {
  const asked = [], h = harness("CardHub.tsx", {identity: null, offers: [fake, real, other], cardId: UMBREON.card_id, clock: NOW, requestedPsaGrade: "", gradeLabel: "Any", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false,
    onWatch: () => {}, onEditTerms: () => {}, quotable: () => true, storeCheckout: true, onQuote: () => {}, onAskForwarder: o => asked.push(o.offer_id), busy: false});
  assert.doesNotMatch(text(h.html), /\$229/, "folded"); assert.match(text(h.html), /3 offers .*store’s checkout for 2 of these\. The other one opens on the seller’s own site\./);
  h.find(n => n.type === "button" && n.props["aria-expanded"] === false)[0].props.onClick(); h.update({});
  const page = text(h.html); assert.match(page, /Other printings, grades and proxies · 1/); assert.match(page, /\$229\.00 The seller’s title says “Proxy”: not an original card See listing ↗/); assert.equal((page.match(/Store checkout/g) || []).length, 2);
  h.find(n => typeof n.props?.onOpen === "function" && n.props.row?.id === "shopify:1")[0].props.onOpen(); h.update({});
  const detail = text(h.html); assert.match(detail, /Why it’s set aside The seller’s title says “Proxy”: not an original card/); assert.match(detail, /See the listing ↗ Pot won’t open its checkout or ask Buy&amp;Ship for it\. It opens on Shopify\./);
  assert.doesNotMatch(detail, /Why this is your card|Check out on the store|Ask Buy&amp;Ship to buy it|Get exact price|doesn’t fit your search/);
});

test("a listing that only asks to look says so in the list and on its own screen, and keeps its checkout", () => {
  const h = harness("CardHub.tsx", {identity: null, offers: [listing("Umbreon VMAX 215/203 Evolving Skies English, not a proxy", 210000, 4)], cardId: UMBREON.card_id, clock: NOW, requestedPsaGrade: "", gradeLabel: "Any", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false,
    onWatch: () => {}, onEditTerms: () => {}, quotable: () => false, storeCheckout: true, onQuote: () => {}, onAskForwarder: () => {}, busy: false});
  assert.match(text(h.html), /The title has a word sellers use for copies · check it’s an original card Store checkout ↗/);
  h.find(n => typeof n.props?.onOpen === "function")[0].props.onOpen(); h.update({});
  assert.match(text(h.html), /Why this is your card .*The title has a word sellers use for copies · check it’s an original card .*Check out on the store ↗/);
});
