"use strict";
// Live 2026-12-25: the first offer for Umbreon VMAX 215/203 was a slab its own seller calls a proxy, $229 against asks of
// $1,950 and more, with "Store checkout" and no word about it. Titles as sellers write them; the shops are synthetic.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyBuyingUiHarness.cjs");
const {normalizeCatalog, validateShopifyEvidence} = require("../src/lib/pokemon/shopifyCatalog.cjs");
const {soldAsCopy, copyLine, wordingDoubt} = require("../src/lib/pokemon/originalCard.cjs");
const {comparisonAssessment} = require("../src/lib/pokemon/comparisonQuality.cjs");
const {cardHubOffers, hubHeadline, unquotedReason} = require("../src/lib/pokemon/cardHubOffers.cjs");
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
  for (const [title, word] of [[PROXY, "Proxy"], ["Replica Charizard 4/102", "Replica"], ["Mimikyu fan art", "fan art"], ["Umbreon VMAX 215/203 ProxyCard", "Proxy"], ["Umbreon VMAX Proxys x3", "Proxy"], ["Umbreon VMAX P.R.O.X.Y", "P.R.O.X.Y"], ["Charizard Pr0xy 199/165", "Pr0xy"],
    ["Pikachu 025/165 Not Genuine", "Not Genuine"], ["Umbreon VMAX 215/203 - not a real pokemon card", "not a real"], ["Umbreon VMAX (Not Original)", "Not Original"], ["Umbreon VMAX 215/203 non official holo", "non official"], ["Charizard 4/102 isn’t authentic", "isn’t authentic"],
    ["ブラッキーVMAX オリカ", "オリカ"], ["リザードン プロキシ 201/165", "プロキシ"], ["ブラッキーVMAX カスタムカード", "カスタムカード"], ["リザードン 模造品", "模造品"], ["ブラッキーVMAX SA ハンドメイド カード", "ハンドメイド"], ["ブラッキーVMAX 正規品ではありません", "正規品ではありません"], ["喷火龙 高仿 199/165", "高仿"], ["喷火龙 非原版", "非原版"],
    // Not ruled out by a "no" about something else, nor by "free" behind it; a custom case takes nothing from "Proxy".
    ["Mew ex 205/165 No Grade Proxy", "Proxy"], ["Umbreon Proxy Free Shipping", "Proxy"], ["No Returns, Replica Mew ex", "Replica"], ["Authentic? No - Proxy Umbreon VMAX", "Proxy"], ["Charizard 4/102 Proxy in custom case", "Proxy"], ["无PSA 高仿 喷火龙", "高仿"]]) {
    const found = soldAsCopy({title}); assert.deepEqual([found?.word, found?.plain], [word, true], title); assert.match(copyLine(found), /”: not an original card$/, title);
  }
  for (const [title, word] of [["Charizard custom card", "custom"], ["Custom Umbreon VMAX 215/203", "Custom"], ["Handmade Charizard Card with stand", "Handmade"], ["Umbreon VMAX 215/203 PSA 10 style slab", "PSA 10 style"], ["PSA10-Style Slab Umbreon VMAX", "PSA10-Style"], ["Umbreon VMAX Graded Style Slab Card", "Graded Style"]]) {
    const found = soldAsCopy({title}); assert.deepEqual([found?.word, found?.plain], [word, false], title); assert.match(copyLine(found), /”: probably not an original card$/, title);
  }
});

test("a card is never called a copy for a denial, a warning, a thing beside it or its own name", () => {
  for (const title of ["Umbreon VMAX 215/203 PSA 10", "Charizard 4/102 NOT A PROXY", "Mew ex 205/165 no fakes or proxies", "100% Authentic, not fake/replica", "Real card, no reproduction", "It isn’t a proxy: Umbreon VMAX", "Umbreon VMAX 215/203 Not Proxied", "Umbreon VMAX 215/203 non-proxy", "Umbreon VMAX authentic. Not a copy, replica or proxy",
    "Umbreon VMAX NEVER GRADED, NOT PROXY", "Umbreon VMAX 215/203 not a custom pokemon card", "Charizard ex Genuine Card, beware of fakes", "Umbreon VMAX 215/203 Authentic, I don't sell fakes", "Umbreon VMAX 215/203 we don't sell proxies", "Is it fake? No! Umbreon", "Charizard 4/102 real or fake? PSA authenticated", "Charizard 199/165 anti-counterfeit slab", "Umbreon VMAX NOT A PSA STYLE SLAB",
    "Custom case for Charizard card", "Charizard PSA 10 custom slab label", "handmade display stand + Charizard 199/165", "Umbreon VMAX 215/203 with Fan Art Display Case", "Umbreon VMAX PSA 10 Custom Made Extended Art Magnetic Acrylic Case", "Pikachu PSA 10 custom acrylic one-touch card",
    "Custom Catcher Trainer Card Lost Thunder 171/214", "Bonsly Fake Tears 65/108", "Sableye Fake Out 48/115", "Charizard World Championship 2016 Replica Deck Card", "Pikachu 001/SV-P Fan Art Contest Winner", "Fan Club 9/165", "Charizard Metal Card Celebrations", "Charizard Celebrations reprint 4/102", "PSA AUTHENTIC ALTERED Charizard",
    "Umbreon VMAX 215/203 Slight Print Line Not Genuine Mint", "Charizard 4/102 Non-Original Owner", "Charizard 4/102 not original sleeve", "PSA style grade 9 candidate Charizard",
    "偽物ではありません ピカチュウ", "ブラッキーVMAX 正規品 オリカ・レプリカではございません", "リザードン 偽物なら返金します PSA10", "リザードンex 偽物は扱っておりません", "ブラッキーVMAX PSA10 自作ケース付き", "ピカチュウ 非公式大会 プロモ", "不是假卡 喷火龙", "喷火龙 199/165 正品 非高仿", "喷火龙 正版 假卡包退", "", null]) assert.equal(said(title), null, String(title));
  // A proxy shop's listing that says nothing itself; no other word in a shop's name speaks for its stock.
  for (const shop of ["Synthetic Proxies TCG", "SyntheticProxy", "Proxy Synthetic"]) assert.equal(said("Umbreon VMAX 215/203", shop), shop); assert.equal(copyLine(soldAsCopy({title: "Umbreon", seller: {display_name: "Synthetic Proxies TCG"}})), "Sold by “Synthetic Proxies TCG”: probably not an original card");
  for (const shop of ["No Fakes Synthetic Cards", "Synthetic Custom Cards & Collectibles", "Synthetic Movie Replicas", "Synthetic Card Shop", "No Proxies Synthetic", "プロキシマ合成"]) assert.equal(said("Umbreon VMAX 215/203", shop), null, shop);
});

test("a long or odd title takes no time", () => {
  for (const title of ["custom ".repeat(700), "no fake, fake or fake & ".repeat(200), "偽物".repeat(2000), "custom " + "a ".repeat(2400), "オリカ・".repeat(1200)]) { const at = performance.now(); soldAsCopy({title}); assert.ok(performance.now() - at < 500, title.slice(0, 20)); }
});

test("a word also said of real cards, or a copy denied, only asks to look", () => {
  for (const title of ["Charizard 4/102 NOT A PROXY", "Charizard Celebrations reprint 4/102", "Charizard Metal Card Celebrations", "Altered art Pikachu"]) assert.match(wordingDoubt({title}), /check it’s an original card/, title);
  for (const title of ["Umbreon VMAX 215/203 PSA 10", PROXY]) assert.equal(wordingDoubt({title}), "", title);
  const row = cardHubOffers([listing("Umbreon VMAX 215/203 Evolving Skies English not a proxy", 210000, 4), real], {cardId: UMBREON.card_id, clock: NOW, storeCheckout: true}).check.find(r => r.id === "shopify:4");
  assert.match(row.doubt, /check it’s an original card/); assert.equal(row.route.kind, "store", "it can still be bought");
});

test("the product's word holds for a variant named only by its condition or grade", () => {
  const product = (title, variant) => { const p = shopifyProduct({title, amount: 22900}); p.variants[0].title = variant; return normalizeCatalog({products: [p]}, UMBREON, {now: NOW, cardNames: ["Umbreon VMAX"]}).offers[0]; };
  const name = "Umbreon VMAX 215/203 Evolving Skies English Pokemon Card";
  for (const variant of ["Near Mint", "PSA 10"]) {
    const offer = product(name + " Proxy", variant); assert.equal(offer.title, `${name} Proxy · ${variant}`); assert.deepEqual([comparisonAssessment(offer, UMBREON.card_id, NOW).section, comparisonAssessment(offer, UMBREON.card_id, NOW).reasons[0]], ["excluded", "not_original"]);
    assert.equal(product(name, variant).title, variant, "any other listing keeps its own title");
  }
  assert.equal(product(name + " Proxy", name + " Proxy Near Mint").title, name + " Proxy Near Mint", "said once is enough");
});

test("the graded searches of eBay and Shopify leave copies out", () => {
  const {conflictingTitle} = require("../src/lib/pokemon/ebayInventoryFilters.cjs"), filters = {language: "en", grader: "PSA", grade: "10", currency: "USD", maxPriceExclusiveMinor: 300000};
  assert.equal(conflictingTitle("Umbreon VMAX 215/203 PSA 10", filters), false); for (const title of ["Umbreon VMAX 215/203 PSA 10 Proxy", "Umbreon VMAX 215/203 PSA 10 Style"]) assert.equal(conflictingTitle(title, filters), true, title);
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

test("with only a copy found, the headline sends nobody to it", () => {
  const hub = rows => hubHeadline(cardHubOffers(rows, {cardId: UMBREON.card_id, clock: NOW, storeCheckout: true}), null);
  assert.equal(hub([fake]), "No offer for this card yet. The listings below are set aside, and each one says why."); assert.equal(hub([fake, real]), "No exact match yet. Check the listings below before buying.");
});

test("a listing that only asks to look says so in the list and on its own screen, and keeps its checkout", () => {
  const h = harness("CardHub.tsx", {identity: null, offers: [listing("Umbreon VMAX 215/203 Evolving Skies English, not a proxy", 210000, 4)], cardId: UMBREON.card_id, clock: NOW, requestedPsaGrade: "", gradeLabel: "Any", shipToLabel: "Hong Kong", budget: null, budgetLabel: "Not set", watching: false,
    onWatch: () => {}, onEditTerms: () => {}, quotable: () => false, storeCheckout: true, onQuote: () => {}, onAskForwarder: () => {}, busy: false});
  assert.match(text(h.html), /The title has a word sellers use for copies · check it’s an original card Store checkout ↗/);
  h.find(n => typeof n.props?.onOpen === "function")[0].props.onOpen(); h.update({});
  assert.match(text(h.html), /Why this is your card .*The title has a word sellers use for copies · check it’s an original card .*Check out on the store ↗/);
});

// Second review of pot#151: "レプリカ", 28 spaces and a name took four seconds, and each space more doubled it. A title is a stranger's text.
test("no title holds up the page or the server", () => {
  for (const title of ["レプリカ" + " ".repeat(60) + "リザードン", "レプリカ" + "\u3000".repeat(500) + "リザードン", "オリカ・".repeat(200), "no fake, " + "fake, ".repeat(150), "custom " + "a ".repeat(480), "not a " + "copy or ".repeat(120), "no " + "custom card, ".repeat(75) + "x"]) {
    const began = performance.now(); soldAsCopy({title}); assert.ok(performance.now() - began < 500, title.slice(0, 20));
  }
});
test("the second review's titles, both ways", () => {
  for (const title of ["Umbreon VMAX 215/203 Proxy Slab", "Fake Charizard VMAX Rainbow Slab", "Mew ex Proxy Orders Welcome", "ブラッキーVMAX オリカ 返品不可", "Not a reprint, Proxy - Charizard 4/102", "No PSA Proxy Umbreon VMAX", "Rayquaza VMAX Proxy Toploader Included", "ピカチュウ ファンメイドカード", "喷火龙 高仿 假卡包退", "Custom Pokemon Proxy Card Bundle - Pick Your Card", "Handmade Charizard Proxy Card Display Gift", "Custom Charizard Base Set Card Gift for Him", "P R O X Y Umbreon VMAX 215/203", "Umbreon VMAX 215/203 Faux Graded Slab"]) assert.ok(soldAsCopy({title}), title);
  for (const title of ["Pikachu PR [XY-P 208]", "Charizard ex SAR 201/165 Approx PSA 9 grade", "Umbreon VMAX HR 095/069 S6a Japanese US Customs Paid", "Iono 269/193 - custom offers welcome", "ポケモンセンターオリジナル カード ピカチュウ プロモ", "ピカチュウ 複製原画展 記念プロモ カード", "Not a copy, replica or proxy: Umbreon", "リザードンex 偽物なら返金します", "ゲンガー 074/071 PSA10 偽物・レプリカなし", "Sylveon ex 156/131 with handmade thank you card", "ポケモンカード レックウザVMAX SA 偽物でしたら返金します", "ゲッコウガ 旧裏 本物保証 レプリカ一切なし", "Mewtwo ex 231/182 SIR + free custom token", "World Championships 2010 Luxray GL LV.X facsimile signature deck card"]) assert.equal(soldAsCopy({title}), null, title);
});
// Shopify groups shops under one product, and a shop of copies names its product, not each card.
test("a product called a proxy: its options are set aside in the product's name, a full title of its own only warns", () => {
  const product = shopifyProduct({title: "Umbreon VMAX 215/203 Evolving Skies Proxy", amount: 22900}), read = variant => normalizeCatalog({products: [{...product, variants: [{...product.variants[0], title: variant}]}]}, UMBREON, {now: NOW, cardNames: ["Umbreon VMAX"]}).offers[0];
  const option = read("Near Mint"), own = read("Umbreon VMAX 215/203 Evolving Skies English card"), said = read("Umbreon VMAX 215/203 Evolving Skies Proxy card");
  assert.match(option.title, /Proxy · Near Mint$/); assert.equal(copyLine(soldAsCopy(option)), "This product is listed as “Proxy”: not an original card");
  assert.equal(own.title, "Umbreon VMAX 215/203 Evolving Skies English card"); assert.equal(soldAsCopy(own), null); assert.equal(wordingDoubt(own), "The product is listed as “Proxy” · check it’s an original card");
  assert.equal(said.shopify_catalog.listed_as, undefined); assert.equal(copyLine(soldAsCopy(said)), "The seller’s title says “Proxy”: not an original card");
  for (const offer of [option, own, said]) assert.doesNotThrow(() => validateShopifyEvidence(offer));
  for (const listed_as of ["", " ", 7, "x".repeat(1001), null]) assert.throws(() => validateShopifyEvidence({...own, shopify_catalog: {...own.shopify_catalog, listed_as}}));
});
