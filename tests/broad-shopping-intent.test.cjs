"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {parseBroadShoppingIntent: parse} = require("../src/lib/pokemon/broadShoppingIntent.cjs");

const target = {language:"ja", grader:"PSA", grade:"10", currency:"USD", priceMinor:30000, comparison:"lt", priceBasis:"item_ask"};

test("the actual broad request retains its language, exact grade, item ask and exclusive cap", () => {
  for (const prompt of [
    "give me all the Japanese PSA 10s under $300 in price?",
    "Find Japanese PSA 10 cards below USD 300",
    "Find me a Japanese PSA 10 card under $300",
    "find me Japanese Pokémon cards graded PSA10 for less than 300 US dollars",
    "Show PSA 10 Japanese cards with an asking price under US$300",
    "List Japanese-language PSA 10 listings <$300",
    "Can you show me any Japanese PSA 10 slabs under $300 each?",
    "帮我找所有日版PSA 10卡牌，价格低于300美元",
    "請列出低於300美元的日文版 PSA10 卡牌",
    "日语版PSA10低于＄３００？",
    "有哪些日本語版PSA10小於300美金？",
    "What Japanese PSA 10 cards can I buy for under $300?",
    "Show me Japanese PSA 10s for less than $300, please.",
    "Find me some Japanese PSA 10 cards under $300",
    "Which Japanese PSA 10 cards are under $300?",
    "Show me all Japanese PSA 10 cards on eBay under $300",
    "On eBay, show me Japanese PSA 10s under $300",
    "Show me Japanese PSA Gem Mint 10 cards under $300",
    "Find me Japanese-language PSA-10 cards for less than USD 300.",
    "我想看看日文 PSA10 的卡，价格低于300美元",
    "我想找日版PSA10，单价低于300美元",
    "有没有低于300美元的日版PSA10卡？",
    "帮我找日版 PSA10 卡，低于300美元，不含运费",
    "show me japanese psa 10s under $300 excluding shipping",
  ]) assert.deepEqual(parse(prompt), target, prompt);
});

test("inclusive words, comparison signs and fractional native amounts are preserved", () => {
  for (const prompt of [
    "All Japanese PSA 10 cards for $300 or less",
    "Japanese PSA 10s up to USD 300",
    "Japanese PSA10 priced at or below $300",
    "Japanese PSA10 <=$300", "Japanese PSA10 ≤$300",
    "帮我搜一下300美元以内的日文PSA10",
    "帮我找日版PSA10，300美元以下的卡",
    "给我所有300美元以下的日版PSA10卡", "日版 PSA10 不超过300美金",
    "幫我找日本語版 PSA10 售價在300美元以內的有哪些",
  ]) assert.deepEqual(parse(prompt), {...target, comparison:"lte"}, prompt);
  assert.deepEqual(parse("Find English PSA 8.5 cards selling for under $1,250.05"),
    {...target, language:"en", grade:"8.5", priceMinor:125005});
  assert.deepEqual(parse("列出英文版PSA9，價格不超過12.5美元"),
    {...target, language:"en", grade:"9", comparison:"lte", priceMinor:1250});
  assert.deepEqual(parse("Japanese PSA 10s below USD 0.01"), {...target, priceMinor:1});
});

test("exact cards, geographic sellers, shipping, sale history and unsupported refinements retain their existing handlers", () => {
  for (const prompt of [
    "Give me all the Japanese Pikachu PSA 10s under $300",
    "Find Japanese PSA 10 Charizard #4/102 under $300",
    "Japanese 151 PSA 10s below $300", "Recently sold Japanese PSA 10 cards under $300",
    "Japanese PSA 10 cards under $300 shipped", "Japanese PSA 10s under $300 including delivery",
    "Japanese PSA 10s delivered for under $300", "PSA 10 cards from Japanese sellers under $300",
    "Japanese sellers with PSA 10s under $300", "Japanese PSA 10s on Mercari under $300",
    "show me only the Japanese PSA 10s from the previous results under $300",
    "Japanese PSA 10s under $300 except on eBay", "Japanese PSA 10s on eBay or Mercari under $300",
    "Japanese PSA gem mint 8 cards under $300", "Japanese PSA 10s under $300 including shipping and tax",
    "cheap Japanese PSA 10 cards", "Japanese cards for under $300", "PSA 10s under $300",
    "找300美元以下的日本卖家PSA10", "日版皮卡丘PSA10不超过300美元", "日版PSA10含运费低于300美元",
    "日版PSA10历史成交价低于300美元", "在已收藏的日版PSA10中找300美元以下的",
    "Compare Japanese PSA 9s and 10s under $300", "Japanese PSA 9.5s under $300",
    "Japanese BGS 10s below $300", "Japanese PSA 10s under HK$300",
    "Japanese PSA 10s under $300 CAD", "Japanese PSA 10s under 300", "Japanese PSA 10s over $300",
    "Japanese PSA 10s under $300 or less", "Japanese PSA 10s between $200 and $300",
    "Japanese PSA 10s under $1.001", "Japanese PSA 10s under $0", "Japanese PSA 10s under $3,00",
    null, {}, "", "something else", "Japanese PSA 10s under $90071992547409.95",
  ]) assert.equal(parse(prompt), null, String(prompt));
});

test("brief follow-ups refine a single facet of this inventory search", () => {
  const {refineBroadShoppingIntent:refine} = require("../src/lib/pokemon/broadShoppingIntent.cjs");
  for (const q of ["what about PSA 9?", "改成 PSA9", "PSA9 instead"]) assert.deepEqual(refine(q,target), {...target,grade:"9"});
  assert.deepEqual(refine("English instead",target),{...target,language:"en"});
  assert.deepEqual(refine("up to $250",target),{...target,priceMinor:25000,comparison:"lte"});
  for (const q of ["get a quote", "buy the first one", "cheapest shipped", "under $300 including tax", "PSA9 Pikachu", "not Japanese"]) assert.equal(refine(q,target),null);
});
