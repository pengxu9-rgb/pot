"use strict";
// One shopper request per chat (structural review 2026-12-09, plan step 2): the server reads the grade and the price limit
// from the shopper's own words, keeps them with the chat, and the page and the order check read that record.
const test = require("node:test"), assert = require("node:assert/strict");
const R = require("../src/lib/pokemon/shopperRequest.cjs");
const {assertBudget, reviewBinding} = require("../src/lib/pokemon/shopperOrderBudget.cjs");

test("a price limit in any common currency, in that currency's own units (walkthrough 10: ¥50,000 was dropped)", () => {
  const cases = {
    "Japanese Charizard ex SAR from 151 PSA 10 under ¥50,000": {minor: 50000, currency: "JPY"},
    "ピカチュウ 50000円以下": {minor: 50000, currency: "JPY"},
    "皮卡丘 预算 800港币": {minor: 80000, currency: "HKD"},
    "Pikachu under ¥300 人民币": {minor: 30000, currency: "CNY"},
    "Umbreon under €200": {minor: 20000, currency: "EUR"},
    "Mew no more than ₩300,000": {minor: 300000, currency: "KRW"},
    "Pikachu under A$40": {minor: 4000, currency: "AUD"},
    "PSA 10 Charizard 201/165 under $3,000": {minor: 300000, currency: "USD"},
  };
  for (const [text, budget] of Object.entries(cases)) assert.deepEqual(R.typedBudget(text), budget, text);
  assert.deepEqual(R.typedBudget("100,000원 이하"), {minor: 100000, currency: "KRW"});
  assert.deepEqual(R.typedBudget("PSA 10 won't sell under $500"), {minor: 50000, currency: "USD"}, "\"won't\" is no currency");
  for (const text of ["under ¥50,000.5", "Charizard ¥50,000", "between ¥1000 and ¥2000", "Pikachu under 500"])
    assert.equal(R.typedBudget(text), null, text);
  // pot#117 review: an amount whose currency the text contradicts or scales is no limit, never a wrong one. "$800 HKD"
  // read as US$800 would let an order through at about 7.8 times the shopper's limit.
  for (const text of ["under $800 HKD", "under $800hkd", "under $800 (HKD)", "under $1500 CAD", "budget $50 SGD", "under 500 dollars HKD",
    "不超过¥5万", "港币800元以下", "美金500元以下", "预算¥500",
    // Second review: a dollar place named apart from the "$", more of the number after it, a weight.
    "under $800 Canadian", "under $800 (HK)", "under 800 dollars Canadian", "HK $800 or less", "S $300 or below", "港$800以下",
    "under $1 500", "under $2 000 total", "under $1.500", "under €1.500,00", "under $1500.999", "under $1,5000", "under $3 grand",
    "under $1e3", "booster box under 5 pounds",
    // Third review: a comma-joined grade or card number, a floor or a range, money Pot does not read, "$" in Chinese text.
    "皮卡丘 PSA10，800元以下", "no less than $500", "not under $500", "budget $200-300", "under $2-3k", "under $15 hundred",
    "under $5000 MXN", "under $500 Macau", "想搵PSA10皮卡丘，$800以下"])
    assert.equal(R.typedBudget(text), null, text);
  assert.deepEqual(R.typedBudget("Charizard's PSA 10 under $500"), {minor: 50000, currency: "USD"});
  assert.deepEqual(R.typedBudget("under 800 US dollars"), {minor: 80000, currency: "USD"});
  for (const [text, minor, currency = "USD"] of [["帮我找日版PSA10，300美元以下的卡", 30000], ["Pikachu 025/165，500美元以内", 50000],
    ["PSA 10s under $300", 30000], ["can I get a Charizard PSA 10 under $500", 50000], ["looking for 90s Charizard under $500", 50000],
    ["under $500 USD", 50000], ["¥50000 JPY or less", 50000, "JPY"], ["under €500 EUR", 50000, "EUR"], ["lower it to $1000", 100000],
    ["change my budget to $1000", 100000], ["$1000 at most", 100000], ["nothing over $1000", 100000], ["预算改成1000美元", 100000],
    ["PSA 10 $500 max", 50000], ["Mew no more than ₩300,000", 300000, "KRW"]])
    assert.deepEqual(R.typedBudget(text), {minor, currency}, text);
  for (const text of ["PSA 8 or below", "PSA 9以下", "up to 3 copies", "no more than 3 cards", "3枚まで", "最多3张", "2016年まで", "PSA 10s under $300"])
    assert.equal(R.limitUnread(text), false, text);
  for (const text of ["forget the budget", "no budget", "不要预算"]) assert.equal(R.limitWithdrawn(text), true, text);
  // Fourth review: 万/만/k amounts read at their value; a card number before the price is fine; more ways to state a cap.
  for (const [text, minor, currency = "USD"] of [["ブラッキー VMAX HR PSA 10 5万円以下", 50000, "JPY"], ["3万円まで", 30000, "JPY"],
    ["리자몽 PSA 10 50万원 이하", 500000, "KRW"], ["예산 50만원 이하", 500000, "KRW"], ["under $1.5k", 150000], ["Umbreon VMAX 215 $1500 max", 150000],
    ["ピカチュウ 151 5000円以下", 5000, "JPY"], ["I don't want to pay more than $500", 50000], ["Nothing more than $800 please", 80000],
    ["My budget is around $1200", 120000], ["under ¥5万", 50000, "JPY"]])
    assert.deepEqual(R.typedBudget(text), {minor, currency}, text);
  // A grade just before a grouped amount may be PSA 10 and $300: none, and Pot says so.
  for (const text of ["月亮伊布 PSA 10,300美元以下", "Umbreon PSA 9,500 USD or less"]) {
    assert.equal(R.typedBudget(text), null, text); assert.equal(R.limitUnread(text), true, text);
  }
  // Questions about prices set no limit and clear none.
  for (const text of ["Is it worth over $1000?", "Umbreon VMAX alt art Evolving Skies PSA 9, is it worth more than $1200?",
    "sold for over $1000 last week", "Any listing lower than the $900 one?", "What's the max price paid for Umbreon PSA 10, around $3000?",
    "Kalos cap Pikachu PSA 10 $500", "Show me PSA 10 Charizard over $500", "Is there no limit on quantity?", "cancel my limit order"]) {
    assert.equal(R.limitUnread(text), false, text); assert.equal(R.limitWithdrawn(text), false, text);
    const before = R.foldShopperRequest(R.EMPTY, "Umbreon PSA 9 under $1500");
    assert.deepEqual(R.foldShopperRequest(before, text).budget, before.budget, text);
  }
});

test("each message folds into the chat's request: the latest grade and limit win; a withdrawal clears the grade", () => {
  const steps = [
    ["Umbreon VMAX alt art Evolving Skies PSA 9 under $1500", "9", {minor: 150000, currency: "USD"}],
    ["What about the Umbreon V 189/203?", "9", {minor: 150000, currency: "USD"}],
    ["actually PSA 10", "10", {minor: 150000, currency: "USD"}],
    ["not PSA 10 please", "", {minor: 150000, currency: "USD"}],
    ["up to ¥200,000", "", {minor: 200000, currency: "JPY"}],
  ];
  let r = R.EMPTY;
  for (const [text, grade, budget] of steps) {
    r = R.foldShopperRequest(r, text, {messageId: "m"});
    assert.equal(r.grade, grade, text); assert.deepEqual(r.budget, budget, text); assert.ok(R.validShopperRequest(r));
  }
  assert.deepEqual(R.afterPreferences(r), {...R.EMPTY, from_message: "m"}, "saved preferences applied in the chat replace both");
  assert.equal(R.foldShopperRequest(R.EMPTY, "not PSA 9", {savedGrade: "9"}).grade, "", "a withdrawal of the saved grade");
  assert.equal(R.currentShopperRequest({schema: R.SCHEMA, grade: "11", budget: null, from_message: null}), R.EMPTY, "a bad record is none");
  // A new limit that cannot be read replaces the old one with none, never keeps a looser one (second review).
  const usd = R.foldShopperRequest(R.EMPTY, "Umbreon PSA 9 under $1500");
  for (const text of ["actually under $800 HKD", "make it under $2-3k", "ok under $1.2 million", "PSA 10 under 1500"]) {
    assert.equal(R.foldShopperRequest(usd, text).budget, null, text); assert.equal(R.limitUnread(text), true, text);
  }
  for (const text of ["Umbreon VMAX 215/203", "What about the Umbreon V 189/203?", "Pikachu $20"]) {
    assert.deepEqual(R.foldShopperRequest(usd, text).budget, usd.budget, text); assert.equal(R.limitUnread(text), false, text);
  }
});

test("the server keeps the request with the chat and returns it; saved preferences applied in the chat clear it", async () => {
  const {createBackend} = require("./helpers/journey/backend.cjs");
  const scenes = require("./helpers/journey/scenes.cjs");
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()});
  const call = (route, payload) => backend.fetch(`/api/creator-agent/pokemon-collector/${route}`, {method: "POST", body: JSON.stringify(payload)}).then(r => r.json());
  let chat = await call("chat-create", {});
  assert.deepEqual(chat.shopper_request, R.EMPTY);
  chat = await call("chat-send", {id: chat.id, version: chat.version, text: "Umbreon VMAX alt art Evolving Skies PSA 9 under ¥200,000"});
  assert.deepEqual([chat.shopper_request.grade, chat.shopper_request.budget], ["9", {minor: 200000, currency: "JPY"}]);
  assert.equal(chat.shopper_request.from_message, chat.messages.find(m => m.role === "user").id, "it names the message it came from");
  const unread = await call("chat-send", {id: chat.id, version: chat.version, text: "Umbreon VMAX alt art Evolving Skies under $800 Canadian"});
  assert.equal(unread.shopper_request.budget, null, "an unreadable limit leaves none");
  assert.ok(unread.messages.at(-1).text.startsWith(R.LIMIT_UNREAD_NOTICE), "and Pot says so");
  chat = await call("chat-send", {id: unread.id, version: unread.version, text: "Umbreon VMAX alt art Evolving Skies under ¥200,000"});
  chat = await call("chat-get", {id: chat.id});
  assert.deepEqual(chat.shopper_request.budget, {minor: 200000, currency: "JPY"}, "kept with the chat");
  chat = await call("chat-action", {id: chat.id, version: chat.version, action: {type: "preferences", preferences: {grade_company: "PSA", grade_value: "10", budget_minor: null, currency: "USD", destination: "HK"}}});
  assert.deepEqual([chat.shopper_request.grade, chat.shopper_request.budget], [null, null]);
});

test("the chat's own limit guards an order, as the hub shows it; otherwise the saved one (structural review)", () => {
  const review = "hello." + "q".repeat(43);
  const binding = reviewBinding({sandbox_order_review: review, quote: {buyship: {quote_id: "0baedd69-3ec3-4720-badc-ab55c26424cc", grand_total: {currency: "USD", subunit_amount: 18405}}}});
  const doc = request => ({workspaceId: "active", shopperRequest: request, messages: [{status: "accepted", commerce: {status: "quote_ready_for_review"}, commerceInternal: {orderBudget: binding}}]});
  const saved = (budget_minor, currency = "USD") => ({result: {preferences: {budget_minor, currency}}});
  const typed = (minor, currency = "USD") => ({...R.EMPTY, budget: {minor, currency}});
  assert.throws(() => assertBudget(doc(typed(15000)), saved(null), review), /order_budget_exceeded/, "no saved budget, typed $150");
  assert.throws(() => assertBudget(doc(typed(15000)), saved(99999), review), /order_budget_exceeded/, "the typed limit is newer");
  // A typed limit only tightens: the saved one still applies (third review: a misread typed limit let a $5,000 order
  // through a $300 saved budget).
  assert.throws(() => assertBudget(doc(typed(20000)), saved(10000), review), /order_budget_exceeded/, "the saved one still applies");
  assert.throws(() => assertBudget(doc(typed(1030000)), saved(15000), review), /order_budget_exceeded/, "a misread typed limit cannot loosen");
  assert.doesNotThrow(() => assertBudget(doc(typed(20000)), saved(30000), review));
  assert.throws(() => assertBudget(doc(typed(50000, "JPY")), saved(null), review), /order_budget_currency/);
  assert.throws(() => assertBudget(doc(R.EMPTY), saved(15000), review), /order_budget_exceeded/, "none typed: the saved one");
  assert.doesNotThrow(() => assertBudget({...doc(undefined), messages: doc(undefined).messages}, saved(null), review), "neither");
  assert.throws(() => assertBudget(doc(R.EMPTY), {result: {preferences: {budget_minor: 5000, currency: null}}}, review), /order_budget_currency/,
    "a saved limit with no currency still refuses, as before");
  // A chat from before the request was kept reads its limit back from its messages (pot#117 review).
  const legacy = {...doc(undefined), messages: [{role: "user", id: "u1", text: "Gengar PSA 9 under $150"}, ...doc(undefined).messages]};
  delete legacy.shopperRequest;
  assert.throws(() => assertBudget(legacy, saved(null), review), /order_budget_exceeded/);
  assert.deepEqual(R.chatShopperRequest(legacy).budget, {minor: 15000, currency: "USD"});
  // As the page read them then: saved preferences applied (in any language) replace it; only US dollar limits.
  const old = (...messages) => R.chatShopperRequest({messages}).budget;
  assert.equal(old({role: "user", text: "皮卡丘 1500美元以下"}, {role: "user", text: "Update my collection preferences."}, {role: "assistant", status: "accepted", text: "已更新你的偏好。"}), null);
  assert.deepEqual(old({role: "user", text: "Gengar under $300"}, {role: "user", text: "Update my collection preferences."}, {role: "assistant", status: "failed", text: "This turn could not finish."}),
    {minor: 30000, currency: "USD"}, "preferences that failed to apply replace nothing");
  assert.equal(old({role: "user", text: "ピカチュウ 50000円以下"}), null, "the page never showed a yen limit then");
});

test("the stored chat may carry its request (durable store whitelist)", () => {
  const src = require("node:fs").readFileSync(require.resolve("../src/lib/pokemon/ebayStateProvenance.cjs"), "utf8");
  assert.match(src, /'researchResume','shopperRequest'/);
});
