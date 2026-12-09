"use strict";

const {gradeChoices} = require("./shopperOfferFilters.cjs");

// Match the complete request. Silently dropping a card name, seller location,
// requested currency, or delivered-price qualifier would change what is being sought.
const number = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?`;
const usd = new RegExp(String.raw`(?:us\$|usd\s*\$?|\$)\s*(${number})|(${number})\s*(?:us dollars?|dollars?|usd|美元|美金)`, "u");
const priceBounds = [
  ["lte", /(?:at or below|no more than|no higher than|at most|up to|不超[过過]|不高[于於]|最多|<=|≤)\s*M/u],
  ["lte", /M\s*(?:or less|or lower|or below|or under|及以下|以下|以[内內])/u],
  ["lt", /(?:less than|lower than|below|under|低[于於]|小[于於]|不到|少[于於]|<)\s*M/u],
];

const englishLanguage = /\b(japanese|english)(?:[- ]language)?\b/u;
const chineseLanguage = /(日版|日文版?|日(?:本)?[语語]版?|英版|英文版?|英[语語]版?)/u;
const gradePattern = /psa\s*[-‐‑]?\s*(?:gem (?:mint|mt) (?=10))?(10|[1-9])(?:\.(0|5))?s?/u;

// L, G and P stand for the one language, exact grade and price bound recognized
// below. All user text has been lowercased before any placeholder is introduced.
const enCard = "(?:(?:pokémon|pokemon|pokémon tcg|pokemon tcg) )?(?:cards?|slabs?|listings?|offers?)";
const enScope = `(?:L (?:${enCard} (?:graded )?)?G(?: ${enCard})?|G L(?: ${enCard})?)`;
const enPrefix = /^(?:please )?(?:(?:can|could|would) you )?(?:(?:give me|show(?: me)?|find(?: me)?|list(?: me)?|look for|search for|are there|what are|what|which) )?(?:(?:all|any)(?: the)? |the |a |an |some )?/u;
const enRequest = new RegExp(`^${enScope} (?:can i (?:get|buy|find) |(?:are|cost) )?(?:for |priced |selling for |with (?:an? |the )?(?:item |asking )?price )?P(?: (?:in price|each|per card))?$`, "u");

const zhPrefix = /^(?:[请請]\s*)?(?:我想|可以|能不能|能否|有没有|有沒有)?(?:[帮幫][我]?|[给給]我)?(?:找出|找找|找|列出|列举|列舉|看看|看一下|看|搜一下|[显顯]示|搜索|搜尋|搜寻|推荐|推薦|有[哪什][些么麼])?/u;
const zhCards = "(?:的?(?:[宝寶]可[梦夢]|[宠寵]物小精[灵靈])?(?:卡牌?|[单單]卡|商品|[挂掛][单單]))";
const zhScope = `(?:L${zhCards}?G${zhCards}?|GL${zhCards}?)`;
const zhPrice = "(?:(?:售价|售價|要价|要價|价格|價格|[单單]价|[单單]價|标价|標價)(?:在|為|为)?|在)?P";
const zhRequest = new RegExp(`^(?:所有的?|全部的?)?(?:${zhScope}[,、]?的?${zhPrice}(?:的卡牌?)?|${zhPrice}的?(?:所有的?|全部的?)?${zhScope})(?:的)?(?:有[哪什][些么麼]|有哪些卡|[吗嗎呢])?$`, "u");

function parseBroadShoppingIntent(input) {
  if (typeof input !== "string" || input.length > 500) return null;
  let text = input.replaceAll("，","、").normalize("NFKC").toLowerCase().trim()
    .replace(/\s+/gu, " ").replace(/[?!.。]+$/u, "").trim();
  // These modifiers explicitly select the supported market or item-price basis.
  // Leave all other words intact to preserve exclusions, names and alternative markets.
  text = text.replace(/(?:,? please)$/u,"").replace(/^on ebay(?: us)?,? /u,"")
    .replace(/ on ebay(?: us)?(?= (?:for |priced )?(?:under|below|less than|at most|up to) |$)/u,"")
    .replace(/ (?:excluding|before) shipping(?: and tax)?$/u,"")
    .replace(/[,、]?不含[运運][费費]$/u,"").trim();
  const amount = usd.exec(text);
  if (!amount) return null;
  const [whole, fraction = ""] = (amount[1] || amount[2]).replaceAll(",", "").split(".");
  const priceMinor = Number(whole + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) return null;
  text = text.slice(0, amount.index) + "M" + text.slice(amount.index + amount[0].length);
  const bound = priceBounds.find(([, pattern]) => pattern.test(text));
  if (!bound) return null;
  text = text.replace(bound[1], "P");
  const gradeMatch = gradePattern.exec(text);
  if (!gradeMatch) return null;
  const grade = gradeMatch[1] + (gradeMatch[2] === "5" ? ".5" : "");
  if (!gradeChoices.includes("PSA:" + grade)) return null;
  text = text.replace(gradePattern, "G");
  const language = englishLanguage.exec(text) || chineseLanguage.exec(text);
  if (!language) return null;
  text = text.slice(0, language.index) + "L" + text.slice(language.index + language[0].length);
  const english = enRequest.test(text.replace(enPrefix, ""));
  const chinese = zhRequest.test(text.replaceAll(" ", "").replace(zhPrefix, ""));
  if (!english && !chinese) return null;
  return {
    language: /^(?:japanese|日)/u.test(language[1]) ? "ja" : "en",
    grader: "PSA", grade, currency: "USD", priceMinor, comparison: bound[0], priceBasis: "item_ask",
  };
}

// A short refinement can only replace one explicit facet of the current broad search.
function refineBroadShoppingIntent(input, previous) {
  if (typeof input !== "string" || input.length > 160 || !previous) return null;
  const phrase = input.normalize("NFKC").trim().toLowerCase().replace(/[?!.。]+$/u,"")
    .replace(/^(?:what about |how about |change (?:it )?to |改成|换成|換成)/u,"").replace(/(?: instead|呢)$/u,"").trim();
  const language = previous.language === "ja" ? "Japanese" : "English";
  const cap = (previous.comparison === "lt" ? "under $" : "up to $") + (previous.priceMinor / 100).toFixed(2);
  if (new RegExp("^" + gradePattern.source + "$","u").test(phrase)) return parseBroadShoppingIntent(language+" "+phrase+" "+cap);
  if (new RegExp("^(?:" + englishLanguage.source + "|" + chineseLanguage.source + ")$","u").test(phrase)) {
    const nextLanguage = /^(japanese|日)/u.test(phrase) ? "Japanese" : "English";
    return parseBroadShoppingIntent(nextLanguage+" PSA "+previous.grade+" "+cap);
  }
  return parseBroadShoppingIntent(language+" PSA "+previous.grade+" "+phrase);
}
// Walkthrough 7 (2026-12-09): "Umbreon VMAX alt art Evolving Skies PSA 9 under $1500" names a card, so it is not a
// broad search, and the "$1500" was dropped without a word: the card's offers read "Budget · Not set". One US dollar
// amount with a bound beside it ("under $1500", "up to 1,500 USD", "$1500 or less", "budget $1500") is the shopper's
// limit for this chat, kept as a typed grade is. Two amounts, another currency, or an amount with no bound give none.
function typedPriceCap(input) {
  if (typeof input !== "string" || input.length > 2000) return null;
  let text = input.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  const amounts = [...text.matchAll(new RegExp(usd.source, "gu"))];
  if (amounts.length !== 1 || /(?:hk|ca|a|au|nz|s|sg|nt)\$|[€£¥₩]|\b(?:hkd|cad|aud|nzd|sgd|eur|gbp|jpy|krw|twd|cny|rmb)\b/u.test(text)) return null;
  const [amount] = amounts;
  const [whole, fraction = ""] = (amount[1] || amount[2]).replaceAll(",", "").split(".");
  const priceMinor = Number(whole + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0 || priceMinor > 1e12) return null;
  text = text.slice(0, amount.index) + "M" + text.slice(amount.index + amount[0].length);
  const bounded = priceBounds.some(([, pattern]) => pattern.test(text)) ||
    /(?:\bbudget(?: is| of)?|\bmax(?:imum)?|预算|預算)\s*:?\s*M/u.test(text) || /M\s*(?:max(?:imum)?|budget)\b/u.test(text);
  return bounded ? {minor: priceMinor, currency: "USD"} : null;
}

module.exports = {parseBroadShoppingIntent,refineBroadShoppingIntent,typedPriceCap};
