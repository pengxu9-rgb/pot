"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {cardHubOffers, buyRoutes, hubQuotable, unquotedReason} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {fromEuro} = require("../src/lib/pokemon/usdRates.cjs");
const {cardId, clock, listing, candidate} = require("./comparisonQualitySamples.cjs");
const {readiness} = require("./sourceReadinessSamples.cjs");

// A shopper asks for a PSA 10 Japanese Charizard ex SAR (SV4a 349/190). These are labeled synthetic listings shaped like
// what the four channels return for that card. One dollar is 150 yen here.
const rates = fromEuro("2026-11-02", {EUR: 1, USD: 1, JPY: 150, HKD: 7.8});
const snkr = listing("snkr-152k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/1?slide=right", price_minor: 152000, currency: "JPY"});
const snkrHigh = listing("snkr-171k", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/2", price_minor: 171000, currency: "JPY"});
const mercariCheck = Object.assign(candidate("mercari-139k"), {price_minor: 139000});
const shopify = listing("shop-1049", {source: "shopify", url: "https://kanto-breaks.example/products/charizard", price_minor: 104900, currency: "USD"});
const ebay = listing("ebay-1035", {source: "ebay_us", url: "https://www.ebay.com/itm/1", price_minor: 103500, currency: "USD"});
const psa9 = listing("snkr-psa9", {source: "snkrdunk", price_minor: 62000, grade: {kind: "slab", company: "PSA", value: "9", certificate_verified: false}});
const raw = (id, price_minor, extra = {}) => listing(id, {source: "ebay_us", price_minor, currency: "USD", grade: {kind: "raw", company: null, value: null}, ...extra});
const usd = (id, price_minor, extra = {}) => listing(id, {source: "ebay_us", url: `https://www.ebay.com/itm/${id}`, price_minor, currency: "USD", ...extra});
const snkrAt = (id, price_minor) => listing(id, {source: "snkrdunk", url: "https://snkrdunk.com/apparels/" + id, price_minor, currency: "JPY"});
const offers = [snkrHigh, ebay, mercariCheck, psa9, shopify, snkr];
const quotable = offer => offer.source === "snkrdunk" || offer.source === "mercari";
const read = (list, options = {}) => cardHubOffers(list, {cardId, clock, requestedPsaGrade: "10", quotable, rates, ...options});
const ids = rows => rows.map(r => r.id), by = (r, id) => [...r.list, ...r.aside].find(x => x.id === id);

test("one list for every shop, cheapest first in US dollars; another grade is set aside with its reason", () => {
  const r = read(offers);
  // ¥139,000 = $927; $1,035; $1,049; ¥152,000 with the 3.5% fee = ¥157,320 = $1,049 and a bit less; ¥171,000 = $1,180.
  assert.deepEqual(ids(r.list), ["mercari-139k", "ebay-1035", "snkr-152k", "shop-1049", "snkr-171k"]);
  assert.deepEqual(ids(r.aside), ["snkr-psa9"]);
  assert.equal(by(r, "snkr-psa9").match.text, "PSA 9 copy; you’re looking at PSA 10");
  assert.equal(new Set(ids([...r.list, ...r.aside])).size, r.total, "each listing is on the page once"); assert.equal(r.total, 6);
  assert.deepEqual([by(r, "snkr-152k").usd, by(r, "ebay-1035").usd], [{minor: 104880, about: true, label: "about $1,049"}, {minor: 103500, about: false, label: "$1,035.00"}]);
  assert.equal(r.converted, true); assert.equal(read([ebay, shopify]).converted, false);
});

test("a price in a currency Pot has no rate for comes last, and is never the best", () => {
  const odd = listing("odd", {price_minor: 100, currency: "SEK"}), r = read([odd, ebay]);
  assert.deepEqual(ids(r.list), ["ebay-1035", "odd"]); assert.equal(by(r, "odd").usd, null); assert.equal(r.best.row.id, "ebay-1035");
  assert.equal(read([odd]).best, null); assert.equal(read([snkr], {rates: undefined}).best, null, "no rates at all: the list still stands");
  assert.deepEqual(ids(read(offers, {rates: undefined}).list), ["ebay-1035", "shop-1049", "mercari-139k", "snkr-152k", "snkr-171k"]);
});

test("the best offer is the cheapest whose seller names this printing and the grade asked for", () => {
  const r = read(offers);
  assert.equal(r.best.row.id, "ebay-1035", "¥139,000 on Mercari is cheaper, but its listing doesn’t name the card well enough");
  assert.deepEqual([r.best.named, r.best.unsure, r.asked], [true, 1, "PSA 10"]);
  assert.equal(read([mercariCheck]).best, null);
  // Its title settles it: the card's own number and set in the seller's words.
  const named = {...mercariCheck, title: "リザードンex SV4a 349/190 PSA10 シャイニートレジャーex"};
  const card = {card_id: cardId, language: "ja", name: "リザードンex", set_code: "SV4a", set_name: "Shiny Treasure ex", collector_number: "349/190", finish: "holo"};
  assert.equal(read([named, ebay], {card}).best.row.id, "mercari-139k"); assert.equal(read([named, ebay], {card}).best.unsure, 0);
});

test("a copy with no grade named is the best only when nobody names the grade, and the page is told", () => {
  const unnamed = usd("unnamed", 60000, {grade: {kind: "unknown", company: null, value: null}, title: "SYNTHETIC Japanese Charizard ex SV4a 349/190"});
  const both = read([unnamed, ebay]); assert.equal(both.best.row.id, "ebay-1035"); assert.equal(both.best.named, true);
  const alone = read([unnamed]); assert.equal(alone.best.row.id, "unnamed"); assert.equal(alone.best.named, false);
  const any = read([unnamed, ebay, psa9], {requestedPsaGrade: ""}); assert.equal(any.best.named, true); assert.equal(any.asked, "");
});

test("asked for ungraded: slabs are set aside, and a seller naming no grade counts as ungraded", () => {
  const unnamed = usd("unnamed", 17254, {grade: {kind: "unknown", company: null, value: null}, title: "SYNTHETIC Japanese Charizard ex SV4a 349/190"});
  const r = read([raw("raw", 30000), unnamed, ebay, psa9], {requestedPsaGrade: "", ungraded: true});
  assert.deepEqual(ids(r.list), ["unnamed", "raw"]); assert.deepEqual(ids(r.aside).sort(), ["ebay-1035", "snkr-psa9"]);
  assert.equal(by(r, "ebay-1035").match.text, "PSA 10 copy; you’re looking at ungraded ones");
  assert.deepEqual([r.asked, r.best.row.id, r.best.named], ["Ungraded", "unnamed", true]);
});

test("an ask at half the others or less is set aside, whatever currency the others ask in", () => {
  // Live 2026-12-25: two shops asked $47 for an Umbreon SNKRDUNK's sellers asked ¥80,000 for, and neither was marked.
  const r = read([usd("cheap-1", 4700), usd("cheap-2", 4700), snkr, snkrHigh, listing("mercari-150k", {price_minor: 150000})]);
  assert.deepEqual(ids(r.aside), ["cheap-1", "cheap-2"]); assert.equal(by(r, "cheap-1").farBelow.text, "Far below 3 other asks · check it’s genuine and the same card");
  assert.equal(r.best.row.id, "mercari-150k");
  assert.deepEqual(read([usd("cheap", 4700), snkr]).aside, [], "one other ask is no market");
});

test("an ask at half of what the card sells for, or less, is set aside even with nothing to compare it to", () => {
  const cheap = usd("cheap", 4700), sold = {"PSA 10": 100000}, r = read([cheap, usd("fair", 60000)], {sold});
  assert.deepEqual(ids(r.aside), ["cheap"]); assert.equal(by(r, "cheap").farBelow.text, "Far below what PSA 10 copies sell for ($1,000) · check it’s genuine and the same card");
  assert.deepEqual(ids(read([cheap]).aside), [], "without sold prices nothing says so");
  // The sold price is this grade's: a copy naming no grade isn't held to a slab's.
  const unnamed = usd("unnamed", 4700, {grade: {kind: "unknown", company: null, value: null}, title: "SYNTHETIC Japanese Charizard ex SV4a 349/190"});
  assert.deepEqual(read([unnamed], {sold}).aside, []);
  assert.deepEqual(ids(read([unnamed], {sold: {Ungraded: 100000}, ungraded: true, requestedPsaGrade: ""}).aside), ["unnamed"]);
  // With no grade picked each copy still has its own grade's price (review 2026-12-25: $47 was "Best offer" beside "Sold for $1,000").
  const any = read([cheap, usd("fair", 60000), raw("raw", 30000)], {sold: {...sold, Ungraded: 50000}, requestedPsaGrade: ""});
  assert.deepEqual([ids(any.aside), any.best.row.id], [["cheap"], "raw"]);
});

test("where Pot knows what it sells for, a fair ask stays however much the others ask", () => {
  // Review 2026-12-25: a $1,200 copy of a card that sells for $1,250 was set aside under one shop's three dear ones.
  const dear = [250000, 260000, 270000].map((price, i) => usd("dear-" + i, price)), r = read([usd("fair", 120000), ...dear], {sold: {"PSA 10": 125000}});
  assert.deepEqual([r.aside, r.best.row.id, r.best.unsure], [[], "fair", 0]);
});

test("three listings of one seller are one opinion of the price", () => {
  const seller = {...usd("x", 1).seller, id: "one-shop"}, same = [250000, 260000, 270000].map((price, i) => usd("same-" + i, price, {seller}));
  assert.deepEqual(read([usd("low", 120000), ...same]).aside, []);
  assert.deepEqual(ids(read([usd("low", 120000), ...same, usd("b", 260000), usd("c", 260000)]).aside), ["low"]);
});

test("a yen ask is held to yen ones: prices in Japan are often well under those abroad", () => {
  const abroad = [16500, 17000, 17500, 18000].map((price, i) => usd("us-" + i, price)), japan = snkrAt("japan", 12000), r = read([japan, ...abroad]);
  assert.deepEqual([r.aside, r.best.row.id, by(r, "japan").quotable, by(r, "japan").doubt], [[], "japan", true, ""]);
  const others = [30000, 31000, 32000].map((price, i) => snkrAt("jp-" + i, price)); assert.deepEqual(ids(read([japan, ...others, ...abroad]).aside), ["japan"]);
  assert.match(by(read([snkrAt("fake", 3000), ...abroad]), "fake").doubt, /^Much cheaper than the other 4 asks/, "a sixth of them is no market gap");
});

test("one much cheaper than the few others there are stays in the list, never as the best offer", () => {
  const few = read([usd("low", 60000), usd("a", 172000), usd("b", 175000)]);
  assert.deepEqual([ids(few.list), few.best.row.id, few.best.unsure], [["low", "a", "b"], "a", 1]); assert.equal(by(few, "low").doubt, "Much cheaper than the other 2 asks · check it’s genuine and the same card");
  const one = read([usd("low", 4700), usd("a", 172000)]); assert.equal(one.best.row.id, "a"); assert.equal(by(one, "low").doubt, "Much cheaper than the other ask · check it’s genuine and the same card");
  assert.equal(read([usd("low", 80000), usd("a", 172000)]).best.row.id, "low", "one dear ask says little");
  // Copies naming no grade say nothing about a PSA 10's price.
  const unnamed = [55000, 58000, 60000, 64000].map((price, i) => usd("unnamed-" + i, price, {grade: {kind: "unknown", company: null, value: null}, title: "SYNTHETIC Japanese Charizard ex SV4a 349/190"}));
  assert.equal(read([usd("low", 60000), usd("a", 172000), usd("b", 175000), ...unnamed]).best.row.id, "a");
});

test("eBay listings matched by title are held to each other", () => {
  const title = (id, price) => { const o = usd(id, price, {ebay_title_match: true}); delete o.identity_evidence; o.identity_status = "unverified_candidate"; return o; };
  const r = read([title("cheap", 4900), ...[170000, 172000, 175000, 179000].map((price, i) => title("e" + i, price))]);
  assert.deepEqual([ids(r.aside), r.best.row.id], [["cheap"], "e0"]);
});

test("a price of $0 is no price", () => {
  const r = read([usd("free", 0), usd("a", 172000), usd("b", 175000)]);
  assert.deepEqual([ids(r.aside), r.best.row.id, by(r, "free").farBelow.text], [["free"], "a", "Its price says $0, which can’t be right"]);
  assert.deepEqual(ways(by(r, "free")), [["link", "See it on eBay"]]);
});

test("a printing that shares its set and number is the best only when its seller says which one it is", () => {
  const card = (card_id, name, set_code, set_name, collector_number, language) => ({card_id, language, name, set_code, set_name, collector_number, finish: "holo"});
  const plain = (id, title, price) => ({...usd(id, price), title, card_id: undefined, identity_evidence: undefined, identity_status: "unverified_candidate"});
  const mirror = card("ja:SV2a:025/165:reverse_masterball", "ピカチュウ", "SV2a", "ポケモンカード151", "025/165", "ja");
  const r = read([plain("plain", "Pikachu 025/165 SV2a Japanese PSA 10", 100000), plain("mirror", "Pikachu 025/165 SV2a Master Ball Mirror Japanese PSA 10", 160000)], {card: mirror, cardId: mirror.card_id});
  assert.deepEqual([r.best.row.id, r.best.unsure, by(r, "plain").doubt], ["mirror", 1, "The seller’s title doesn’t say it’s the Master Ball mirror · look at the photo"]);
  const first = card("en:BASE1:4/102:holo_1st_edition", "Charizard", "BASE1", "Base Set", "4/102", "en");
  const c = read([plain("any", "Charizard 4/102 Base Set Holo PSA 10", 2500000), plain("first", "Charizard 4/102 Base Set 1st Edition Holo PSA 10", 4000000)], {card: first, cardId: first.card_id});
  assert.deepEqual([c.best.row.id, by(c, "any").doubt], ["first", "The seller’s title doesn’t say it’s 1st Edition · look at the photo"]);
  const common = {...first, card_id: "en:BASE1:4/102:holo"}; assert.equal(by(read([plain("any", "Charizard 4/102 Base Set Holo PSA 10", 2500000)], {card: common, cardId: common.card_id}), "any").doubt, "", "an ordinary printing needs no word for it");
});

// One listing of a card whose set and number another printing shares, read by its title alone.
const titled = (id, title, price, extra = {}) => ({...usd(id, price, extra), title, card_id: undefined, identity_evidence: undefined, identity_status: "unverified_candidate"});
const printing = (card_id, name, set_name) => { const [language, set_code, collector_number, finish] = card_id.split(":"); return {card_id, language, name, set_code, set_name, collector_number, finish}; };
const BASE = kind => printing("en:BASE1:4/102:holo_" + kind, "Charizard", "Base Set"), SV2A = kind => printing("ja:SV2a:025/165:" + kind, "ピカチュウ", "ポケモンカード151");
const doubtOf = (card, title) => by(read([titled("x", title, 100000)], {card, cardId: card.card_id}), "x")?.doubt;

test("a special printing is known in the words sellers use for it", () => {
  // Re-check 2026-12-25: a "1st Ed" copy at $40,000 was passed over for one at $43,000.
  for (const words of ["1st Edition Holo", "1st Ed Holo", "First Ed. Holo", "1stEdition Holo", "1st-Edition", "Non Holo 1st Edition", "No Reserve 1st Edition"]) assert.equal(doubtOf(BASE("1st_edition"), `Charizard 4/102 Base Set ${words} PSA 10`), "", words);
  for (const words of ["Shadowless", "Shadowless, not 1st Edition"]) assert.equal(doubtOf(BASE("shadowless"), `Charizard 4/102 Base Set ${words} PSA 10`), "", words);
  const named = {reverse_masterball: ["Master Ball Mirror", "マスターボールミラー"], reverse_pokeball: ["Poke Ball Mirror", "Monster Ball Reverse", "モンスターボール ミラー"], reverse: ["Reverse Holo", "Rev Holo", "RH", "ミラー"], cosmos_holo: ["Cosmos Holo", "Cosmos Foil", "Cosmos"]};
  for (const [finish, all] of Object.entries(named)) {
    for (const words of all) assert.equal(doubtOf(SV2A(finish), `Pikachu 025/165 SV2a Japanese ${words} PSA 10`), "", finish + ": " + words);
    assert.match(doubtOf(SV2A(finish), "Pikachu 025/165 SV2a Japanese PSA 10"), /^The seller’s title doesn’t say it’s /, finish);
  }
  assert.match(doubtOf(BASE("shadowless"), "Charizard 4/102 Base Set Holo PSA 10"), /doesn’t say it’s Shadowless/);
});

test("a title that denies the special printing is not one", () => {
  // Re-check 2026-12-25: "Not 1st Edition" at $300 was the best 1st Edition offer.
  for (const words of ["Not 1st Edition", "Non-1st Edition", "NOT a 1st Edition", "Not Shadowless or 1st Edition", "初版ではない"]) assert.equal(doubtOf(BASE("1st_edition"), `Charizard 4/102 Base Set Holo ${words} PSA 10`), "The seller’s title says it isn’t 1st Edition", words);
  assert.equal(doubtOf(BASE("shadowless"), "Charizard 4/102 Base Set Not Shadowless PSA 10"), "The seller’s title says it isn’t Shadowless");
  assert.equal(doubtOf(SV2A("reverse"), "Pikachu 025/165 SV2a Japanese Non-Reverse PSA 10"), "The seller’s title says it isn’t the reverse holo");
  assert.equal(doubtOf(SV2A("reverse_masterball"), "Pikachu 025/165 SV2a Japanese Reverse Holo (Not Master Ball) PSA 10"), "The seller’s title says it isn’t the Master Ball mirror");
  for (const [finish, words] of [["1st_edition", "1st Edition or Unlimited"], ["1st_edition", "1st Edition / Unlimited"]]) assert.equal(doubtOf(BASE(finish), `Charizard 4/102 Base Set Holo ${words} PSA 10`), "The seller’s title names more than one version · look at the photo", words);
  assert.equal(doubtOf(BASE("1st_edition"), "Charizard 4/102 Base Set Unlimited, never 1st Edition PSA 10"), "The seller’s title says it isn’t 1st Edition");
  assert.equal(doubtOf(SV2A("reverse"), "Pikachu 025/165 SV2a Reverse Holo or Holo PSA 10"), "The seller’s title names more than one version · look at the photo");
  assert.equal(doubtOf(BASE("shadowless"), "Charizard 4/102 Base Set Shadowless Unlimited PSA 10"), "", "a Shadowless one is no 1st Edition");
  const card = BASE("1st_edition"), r = read([titled("not", "Charizard 4/102 Base Set Holo Not 1st Edition PSA 10", 300000), titled("first", "Charizard 4/102 Base Set 1st Edition PSA 10", 500000)], {card, cardId: card.card_id});
  assert.deepEqual([r.best.row.id, r.best.unsure], ["first", 1]);
});

test("a ball mirror is never the best offer for the plain reverse holo", () => {
  for (const words of ["マスターボール ミラー", "モンスターボール ミラー", "Poke Ball Mirror"]) assert.equal(doubtOf(SV2A("reverse"), `ピカチュウ 025/165 SV2a ${words} PSA 10`), "The seller’s title names a Poké Ball or Master Ball mirror", words);
  const ball = printing("ja:SV2a:165/165:reverse", "モンスターボール", "ポケモンカード151"); assert.equal(doubtOf(ball, "Poke Ball Reverse Holo 165/165 SV2a Japanese PSA 10"), "", "a card that is itself a ball");
  assert.equal(doubtOf(SV2A("reverse_pokeball"), "Pikachu 025/165 SV2a Japanese Reverse Holo PSA 10"), "The seller’s title doesn’t say it’s the Poké Ball mirror · look at the photo", "nor the other way round");
});

test("a title that speaks of a grade Pot can’t read is never the best ungraded offer", () => {
  // Re-check 2026-12-25: "PSA 7 No Reserve" was "the cheapest whose seller names no grade".
  const grade = {kind: "unknown", company: null, value: null}, plain = "Charizard ex SV4a 349/190", ask = (words, extra) => ({...usd("x", 80000), grade, title: `${plain} ${words}`, ...extra});
  for (const options of [{ungraded: true, requestedPsaGrade: ""}, {requestedPsaGrade: "10"}, {requestedPsaGrade: ""}]) {
    for (const words of ["PSA 7 No Reserve", "PSA-9", "TAG 9", "SGC 10", "Graded Slab"]) {
      const r = read([ask(words), {...usd("nm", 100000), grade, title: plain + " Near Mint"}], options);
      assert.equal(r.best.row.id, "nm", words); assert.equal(by(r, "x").doubt, "The title speaks of grading · look at the photo for the grade"); assert.equal(by(r, "x").unclearGrade, true);
    }
    for (const words of ["Near Mint", "ungraded", "not graded"]) assert.equal(read([ask(words)], options).best.row.id, "x", words);
  }
  assert.equal(by(read([ask("", {seller_condition: "Graded"})]), "x").unclearGrade, true, "eBay’s own word for it"); assert.equal(by(read([ask("PSA 10 candidate", {seller_condition: "Ungraded"})]), "x").unclearGrade, false);
  // Nor does its price say what an ungraded copy costs.
  const raws = read([raw("low", 40000), ...[90000, 95000, 99000].map((price, i) => ({...usd("slab-" + i, price), grade, title: plain + " PSA-9"}))], {ungraded: true, requestedPsaGrade: ""}); assert.equal(raws.best.row.id, "low");
});

test("a mystery pack, a lot, an empty case or a damaged copy is never the best offer", () => {
  const said = (words, price = 60000) => ({...usd("odd", price), title: `SYNTHETIC Japanese Charizard ex SV4a 349/190 ${words}`});
  for (const [words, doubt] of [["Mystery Slab Pack PSA 10", /several cards or a choice/], ["choose your card PSA 10", /several cards or a choice/], ["PSA 10 empty slab", /may not mean the card itself/]]) {
    const r = read([said(words), usd("a", 100000)]); assert.equal(r.best.row.id, "a", words); assert.match(by(r, "odd").doubt, doubt);
  }
  for (const words of ["PSA 10 deposit", "PSA 10 raffle", "PSA 10 break spot", "PSA 10 playmat", "PSA 10 slab keychain"]) assert.equal(read([said(words), usd("a", 100000)]).best.row.id, "a", words);
  const grade = {kind: "raw", company: null, value: null}, r = read([{...said("creased"), grade}, raw("fine", 70000)], {ungraded: true, requestedPsaGrade: ""});
  assert.deepEqual([r.best.row.id, by(r, "odd").doubt], ["fine", "The title mentions damage · read the listing first"]);
  assert.equal(read([said("PSA 10 small scratch on case"), usd("a", 100000)]).best.row.id, "odd", "a grade already says what state the card is in");
});

test("an honest title doesn't lose the best offer for words it denies", () => {
  // Last look 2026-12-25: "No Whitening" and 傷なし were read as damage, "Raw, PSA ready" as a grade, a free sticker as the card.
  const grade = {kind: "unknown", company: null, value: null}, best = (words, extra = {}) => read([{...usd("odd", 60000), grade, title: `Charizard ex SV4a 349/190 ${words}`, ...extra}, {...usd("a", 100000, {grade}), title: "Charizard ex SV4a 349/190"}], {ungraded: true, requestedPsaGrade: ""}).best.row.id;
  for (const words of ["Near Mint - No Creases or Scratches", "No Whitening", "not damaged", "美品 傷なし", "傷・折れなし", "無傷", "Raw PSA Ready", "RAW - never graded", "PSA 10 worthy", "Pack Fresh Pristine", "鑑定推奨 美品"]) assert.equal(best(words), "odd", words);
  for (const words of ["no creases, bent corner", "no major creases", "目立った傷なし", "傷あり", "No Reserve small dent", "Pristine 10", "PSA-9 ready to ship", "鑑定済み"]) assert.equal(best(words), "a", words);
  const slab = words => read([{...usd("odd", 60000), title: `Charizard ex SV4a 349/190 ${words}`}, usd("a", 100000)]).best.row.id;
  for (const words of ["PSA 10 w/ Free Sticker", "PSA 10 Slab, Display Case Included"]) assert.equal(slab(words), "odd", words);
  for (const words of ["PSA 10 Sticker", "PSA 10 Display Case", "PSA 10 empty slab w/ free sticker"]) assert.equal(slab(words), "a", words);
});

test("what the filters hide still says what is too cheap", () => {
  // Re-check 2026-12-25: with eBay and SNKRDUNK unticked a $40 copy was the best offer, and the Watchlist kept its price.
  const cheap = [usd("cheap-1", 4000), usd("cheap-2", 4500)], hidden = [usd("e1", 32500), usd("e2", 35900), snkrAt("s1", 45000)], r = read(cheap, {known: [...cheap, ...hidden]});
  assert.deepEqual([ids(r.list), ids(r.aside), r.best, r.total], [[], ["cheap-1", "cheap-2"], null, 2]);
  const some = read([...cheap, hidden[0]], {known: [...cheap, ...hidden]}); assert.deepEqual([some.best.row.id, some.total], ["e1", 3]);
});

test("those set aside say nothing about the price of the rest", () => {
  // Re-check 2026-12-25: beside two asks of $47, $400 was the best offer of a card others asked $1,000 for.
  const r = read([usd("f1", 4700), usd("f2", 4700), usd("mid", 40000), usd("a", 100000), usd("b", 100000)]);
  assert.deepEqual([ids(r.aside), r.best.row.id], [["f1", "f2"], "a"]); assert.match(by(r, "mid").doubt, /^Much cheaper than the other 2 asks ·/);
  const zero = read([usd("free-1", 0), usd("free-2", 0), usd("low", 60000), usd("a", 172000), usd("b", 175000)]); assert.equal(zero.best.row.id, "a", "nor does $0"); assert.match(by(zero, "low").doubt, /the other 2 asks/);
});

test("a few dear sellers never set the fair copies aside", () => {
  const titleOnly = (id, price) => titled(id, "Charizard ex SV4a 349/190 Japanese PSA 10", price, {ebay_title_match: true});
  const fair = [usd("a", 27700), usd("b", 28900), usd("c", 31000)], dear = [snkrAt("d1", 150000), snkrAt("d2", 190000)];
  assert.deepEqual([read([...fair, ...dear]).aside, read([...fair, ...dear]).best.row.id], [[], "a"]);
  const two = read([...fair.slice(0, 2), ...dear]); assert.deepEqual([two.aside, two.best.row.id, two.best.unsure], [[], "a", 0], "two that agree are no fluke");
  // eBay's title matches can speak for a price, never alone against a checked one.
  const three = [usd("a", 27700), snkrAt("d1", 150000), snkrAt("d2", 190000), snkrAt("d3", 200000)]; assert.deepEqual(ids(read(three).aside), ["a"]);
  assert.deepEqual(read([...three, ...[27000, 28000, 32500, 35900].map((price, i) => titleOnly("t" + i, price))]).aside, []);
  const against = read([usd("a", 27700), ...[90000, 95000, 99000].map((price, i) => titleOnly("t" + i, price))]); assert.deepEqual([against.aside, by(against, "a").doubt, against.best.row.id], [[], "", "a"]);
  const check = titled("shop", "Charizard ex SV4a 349/190 Japanese PSA 10", 27700), beside = read([check, ...[90000, 95000, 99000].map((price, i) => titleOnly("t" + i, price))]);
  assert.deepEqual(beside.aside, [], "one that needs a check is marked by them, not set aside"); assert.match(by(beside, "shop").doubt, /^Much cheaper than the other 3 asks/);
});

test("copies at a tenth of what others ask are never the best, however many they are", () => {
  const fakes = [4700, 4800, 4900, 4900].map((price, i) => usd("fake-" + i, price)), r = read([...fakes, usd("a", 170000), usd("b", 172000)]);
  assert.deepEqual([r.aside, r.best.row.id, r.best.unsure], [[], "a", 4]); assert.equal(by(r, "fake-0").doubt, "Much cheaper than 2 other asks · check it’s genuine and the same card");
  const one = read([...fakes.slice(0, 2), usd("a", 100000)]); assert.equal(one.best.row.id, "a"); assert.match(by(one, "fake-1").doubt, /^Much cheaper than another ask ·/);
  assert.equal(read([100, 120, 150, 1200, 1500].map((price, i) => usd("common-" + i, price))).best.row.id, "common-0", "a common card has its dreamers");
});

test("a market in Japan that agrees with itself is not emptied by American sales", () => {
  const japan = [7000, 7100, 7200, 7300].map((price, i) => snkrAt("jp-" + i, price)), sold = {"PSA 10": 10500}, r = read(japan, {sold});
  assert.deepEqual([r.list.length, r.aside.length, r.best], [4, 0, null]); assert.equal(by(r, "jp-0").doubt, "Far below what PSA 10 copies sell for ($105), though others ask about the same in yen · check it’s genuine and the same card");
  assert.deepEqual(ids(read(japan.slice(0, 3), {sold}).aside), ["jp-0", "jp-1", "jp-2"], "two others are no market");
  assert.deepEqual(ids(read([usd("us", 4700), ...japan], {sold}).aside), ["us"], "a dollar ask has no such excuse"); assert.deepEqual(ids(read([snkrAt("fake", 700), ...japan], {sold}).aside), ["fake"]);
  // Last look 2026-12-25: ¥7,000 beside three of ¥12,500 stayed, "as the other asks in yen are".
  const lone = read([snkrAt("lone", 7000), ...[12400, 12500, 12600].map((price, i) => snkrAt("jp-" + i, price))], {sold}); assert.deepEqual([ids(lone.aside), lone.best.row.id], [["lone"], "jp-0"]);
});

test("a shop never speaks for its own price", () => {
  // Last look 2026-12-25: a shop that listed its $200 copy twice had the best offer beside two of $1,329 and $1,399.
  const shop = (id, price, host) => usd(id, price, {source: "shopify", url: `https://${host}.example/products/${id}`}), fair = [shop("a", 132900, "one"), shop("b", 139900, "two")];
  for (const more of [[], [shop("c2", 21000, "cheap")], [shop("c2", 21000, "cheap"), shop("c3", 22000, "cheap")]]) {
    const r = read([shop("c1", 20000, "cheap"), ...more, ...fair]); assert.deepEqual([r.best.row.id, r.best.unsure], ["a", 1 + more.length]); assert.match(by(r, "c1").doubt, /^Much cheaper than the other 2 asks ·/);
  }
  assert.equal(read([shop("c1", 40000, "cheap"), shop("c2", 41000, "other"), ...fair]).best.row.id, "c1", "another shop does");
  assert.equal(read([snkrAt("y1", 7000), ...[7100, 7200, 7300].map((price, i) => ({...snkrAt("y" + (i + 2), price), seller: snkrAt("y1", 1).seller}))], {sold: {"PSA 10": 10500}}).list.length, 0, "nor one seller's four listings for a market");
});

test("as many asks at a quarter of the others keep a warning, but a common card's dreamers don't give it one", () => {
  // Last look 2026-12-25: beside $95 and $98, two at $5 were the best offer without a word.
  const at = (...prices) => read(prices.map((price, i) => usd("n" + i, price * 100)));
  for (const prices of [[150, 155, 1000, 1050], [5, 5.5, 95, 98], [150, 155, 160, 1000, 1010, 1020]]) { const r = at(...prices), fair = prices.findIndex(price => price > 90 && price !== 150 && price !== 155 && price !== 160); assert.equal(r.best.row.id, "n" + fair, prices.join()); assert.match(by(r, "n0").doubt || by(r, "n0").farBelow.text, /other [23] asks|[23] other asks/); }
  assert.equal(at(150, 152, 155, 160, 1000, 1010, 1020).best.row.id, "n0", "more sellers ask about this than ask the others’ price"); assert.equal(at(1, 1.5, 5, 6).best.row.id, "n0");
});

test("a shop is one seller however Pot found it, and sellers without a name are one each", () => {
  const at = (id, price, seller) => usd(id, price, {source: "shopify", url: `https://${seller === "dear" ? "" : "www."}dear.example/products/${id}`, seller: {...usd("x", 1).seller, id: seller === "dear" ? "7" : null, display_name: "Dear Cards"}});
  const r = read([usd("fair", 120000), at("d1", 250000, "dear"), at("d2", 260000, "tile"), at("d3", 270000, "tile"), usd("b", 260000)]);
  assert.deepEqual(r.aside, []); assert.match(by(r, "fair").doubt, /the other 2 asks/);
  assert.deepEqual(ids(read([usd("low", 60000, {seller: null}), ...[200000, 210000, 220000].map((price, i) => usd("n" + i, price, {seller: null}))]).aside), ["low"]);
});

test("a warning that was there stays, and yen asks are counted as such", () => {
  const card = SV2A("reverse_masterball"), r = read([titled("plain", "Pikachu 025/165 SV2a Japanese PSA 10", 20000), titled("a", "Pikachu 025/165 SV2a Master Ball Mirror PSA 10", 160000), titled("b", "Pikachu 025/165 SV2a Master Ball Mirror PSA 10", 165000)], {card, cardId: card.card_id});
  assert.equal(by(r, "plain").doubt, "The seller’s title doesn’t say it’s the Master Ball mirror · look at the photo"); assert.equal(by(r, "plain").low, true);
  const yen = read([snkrAt("low", 5000), snkrAt("a", 15000), snkrAt("b", 16000), usd("us-1", 9000), usd("us-2", 9500)]);
  assert.equal(by(yen, "low").doubt, "Much cheaper than the other 2 asks in yen · check it’s genuine and the same card");
});

test("a rounded price never contradicts the line beside it", () => {
  const about = {...snkrAt("about", 152046)}; const row = by(read([about], {budget: {minor: 104900, currency: "USD"}}), "about"); // ¥157,368 with the fee: $1,049.12
  assert.deepEqual([row.usd.label, row.overBudget], ["about $1,049", false]); assert.equal(by(read([about], {budget: {minor: 104800, currency: "USD"}}), "about").overBudget, true);
  assert.match(by(read([usd("cent", 60)], {sold: {"PSA 10": 149}}), "cent").farBelow.text, /sell for \(\$1\.49\)/);
  assert.equal(by(read([listing("free", {price_minor: 0, currency: "JPY"})]), "free").usd.label, "about $0");
});

test("one its shop may no longer have is never the best offer", () => {
  const r = read([usd("maybe", 100000, {availability: "unknown", listing_status: "unknown"}), usd("a", 172000)]);
  assert.deepEqual([r.best.row.id, by(r, "maybe").doubt], ["a", "The shop doesn’t say whether it’s still for sale"]);
});

test("with no grade asked for, a copy is held only to asks in its own grade", () => {
  const slabs = [100000, 110000, 120000].map((price, i) => usd("slab-" + i, price));
  assert.deepEqual(read([...slabs, raw("raw", 20000)], {requestedPsaGrade: ""}).aside, []);
  assert.deepEqual(ids(read([...slabs, usd("slab-cheap", 20000)], {requestedPsaGrade: ""}).aside), ["slab-cheap"]);
});

test("a limit counts in its own currency, and in dollars for a shop that asks in another", () => {
  const over = (budget, list = offers) => ids(read(list, {budget}).list.filter(r => r.overBudget));
  assert.deepEqual(over({minor: 104000, currency: "USD"}), ["snkr-152k", "shop-1049", "snkr-171k"]);
  assert.deepEqual(over({minor: 155000, currency: "JPY"}), ["ebay-1035", "snkr-152k", "shop-1049", "snkr-171k"], "SNKRDUNK’s fee counts, and ¥155,000 is $1,033");
  assert.deepEqual(over({minor: 500000, currency: "HKD"}, [ebay]), ["ebay-1035"], "HK$5,000 is $641"); assert.deepEqual(over({minor: 100, currency: "SEK"}, [ebay]), [], "no rate, no claim");
  assert.deepEqual(over(null), []);
});

test("each row names its shop, its freshness and SNKRDUNK's fee", () => {
  const r = read(offers), row = by(r, "snkr-152k");
  assert.equal(row.platform, "SNKRDUNK"); assert.equal(row.fresh.label, "Checked just now"); assert.equal(row.price.label, "¥152,000");
  assert.equal(row.estimate.label, "¥157,320"); assert.match(row.estimate.note, /delivery is priced in the quote/);
  assert.equal(row.estimate.siteNote, "About ¥157,320 with SNKRDUNK’s 3.5% fee (¥5,320), as in the list");
  assert.match(row.match.text, /^Matches /); assert.equal(by(r, "mercari-139k").match.tone, "check"); assert.deepEqual([row.grade, by(r, "snkr-psa9").grade], ["PSA 10", "PSA 9"]);
  assert.equal(by(read(offers, {clock: clock + 3 * 3600000}), "snkr-152k").fresh.stale, true);
});

test("the list never edits the offers it is given", () => {
  const before = JSON.stringify(offers); read(offers); assert.equal(JSON.stringify(offers), before);
});

// How to buy one offer, by where the shopper is: every way, the best one first.
const ways = (row, options) => buyRoutes(row, {storeCheckout: true, country: "HK", ...options}).map(route => [route.kind, route.label]);
test("SNKRDUNK and Mercari go through Buy&Ship where it delivers, and are bought directly inside Japan", () => {
  const r = read(offers), snkrdunk = by(r, "snkr-152k"), mercari = by(r, "mercari-139k");
  for (const country of ["HK", "US"]) assert.deepEqual(ways(snkrdunk, {country}), [["forwarder", "Buy&Ship buys it for me"], ["link", "See it on SNKRDUNK"]]);
  for (const country of ["KR", "SG", "GB"]) assert.deepEqual(ways(snkrdunk, {country}), [["link", "See it on SNKRDUNK"]], country + ": Buy&Ship doesn’t deliver there");
  assert.deepEqual(ways(snkrdunk, {country: "JP"}), [["link", "Buy for ¥152,000"]], "the shop’s own price, in its own currency");
  assert.deepEqual(ways(mercari, {country: "JP"}), [["link", "Buy for ¥139,000"]]);
  assert.match(buyRoutes(mercari, {country: "HK"})[1].note, /sells inside Japan only/);
  assert.deepEqual(ways(by(read(offers, {quotable: () => false}), "snkr-152k")), [["link", "See it on SNKRDUNK"]], "no exact price to be had now");
});

test("a shop on Shopify opens its checkout where it gave a link; eBay and the rest open the listing", () => {
  const linked = {...shopify, shopify_catalog: {checkout_url: "https://kanto-breaks.example/cart/1:1"}};
  assert.deepEqual(ways(read([linked]).list[0]), [["store", "Buy for $1,049.00"]]);
  assert.deepEqual(ways(read([linked]).list[0], {storeCheckout: false}), [["link", "Buy for $1,049.00"]], "buying from Shopify is off");
  assert.deepEqual(ways(read([shopify]).list[0]), [["link", "Buy for $1,049.00"]]);
  assert.match(buyRoutes(read([shopify]).list[0], {storeCheckout: true})[0].note, /the shop’s own site/);
  assert.deepEqual(ways(read([ebay]).list[0]), [["link", "Buy for $1,035.00"]]);
  assert.deepEqual(ways(read([{...ebay, price_minor: null}]).list[0]), [["link", "Buy on eBay"]]);
  assert.deepEqual(ways(read([{...ebay, url: "javascript:alert(1)"}]).aside[0]), [], "only a web address is ever opened");
  assert.deepEqual(ways({...read([ebay]).list[0], offer: {...ebay, url: "http://www.ebay.com/itm/1"}}), []);
});

test("one set aside, sold or far below the rest is only ever shown where it is listed", () => {
  const linked = {...shopify, offer_id: "far", price_minor: 9000, shopify_catalog: {checkout_url: "https://kanto-breaks.example/cart/1:1"}};
  const sold = listing("sold", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/5", availability: "sold_out", listing_status: "sold_out"});
  const r = read([linked, ebay, snkr, snkrHigh, psa9, sold]);
  assert.deepEqual(ids(r.aside).sort(), ["far", "snkr-psa9", "sold"]);
  for (const [id, name] of [["far", "Shopify"], ["snkr-psa9", "SNKRDUNK"], ["sold", "SNKRDUNK"]]) for (const country of ["HK", "JP"])
    assert.deepEqual(ways(by(r, id), {country}), [["link", "See it on " + name]], id);
});

// Live walkthrough (2026-12-08): the quote route, and the reason an offer has no quote.
const enabled = () => ({mode: "on_demand_research", source_readiness: readiness().map(r => r.source === "ebay_us" ? r :
  {...r, status: "enabled", method: "crawl", listing_read_enabled: true, blocker: null, photo_display: "authorized_only"})});

test("the Buy&Ship route reads the offer and the session, never whether a request is running", () => {
  const session = {sandboxReview: true, ready: true, research: enabled(), cardId, clock};
  assert.equal(hubQuotable(snkr, session), true);
  assert.equal(hubQuotable(snkr, {...session, pending: "handoff", busy: true}), true, "a running quote keeps its route");
  assert.equal(hubQuotable(snkr, {...session, ready: false}), false);
  assert.equal(hubQuotable(snkr, {...session, sandboxReview: false}), false);
  assert.equal(hubQuotable(snkr, {...session, research: {mode: "on_demand_research"}}), false, "a source not reported as read is never quoted");
  const stale = listing("snkr-stale", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/9", fresh_until: "2026-11-02T23:59:59Z"});
  assert.equal(hubQuotable(stale, session), false, "a listing whose check has gone stale is not quoted");
  assert.equal(hubQuotable(shopify, session), false);
});

test("an unquoted SNKRDUNK or Mercari offer says why; a quoted one and other shops say nothing", () => {
  const stale = listing("snkr-stale", {source: "snkrdunk", url: "https://snkrdunk.com/apparels/9", fresh_until: "2026-11-02T23:59:59Z"});
  const r = read([...offers, stale], {quotable: offer => offer.offer_id === "snkr-152k"});
  assert.equal(unquotedReason(by(r, "snkr-152k")), null);
  assert.match(unquotedReason(by(r, "mercari-139k")), /only about listings it can match to your card, and this one needs a check \(.+\)/);
  assert.match(unquotedReason(by(r, "snkr-psa9")), /isn’t the printing or grade you asked for/);
  assert.match(unquotedReason(by(r, "snkr-stale")), /checked too long ago\. Check prices again/);
  assert.equal(unquotedReason(by(r, "shop-1049")), null); assert.equal(unquotedReason(by(r, "ebay-1035")), null);
  assert.match(unquotedReason(by(read(offers, {quotable: () => false}), "snkr-152k")), /can’t be asked about this listing right now/);
});
