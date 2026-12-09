"use strict";
// What the shopper asked for in one chat, read once per turn on the server and stored with the chat (pot.shopper_request.v1).
// Structural review 2026-12-09, plan step 2: the grade and the price limit had owners in the page, in saved preferences and in
// a query string, and they disagreed (a budget typed in chat showed in the hub but never guarded an order; a yen limit was
// dropped without a word, walkthrough 10). The chat now carries one record; the page and the order check read it.
//
// grade:  null = none typed in this chat (saved preferences apply), "" = the shopper withdrew it, "1".."10" = PSA grade.
// budget: null = none typed in this chat (saved preferences apply), else {minor, currency} in that currency's minor units.
const {keptGrade, typedPsaGrade, gradeRange, withdrawsGrade} = require("./chatGrade.cjs");

const SCHEMA = "pot.shopper_request.v1";
const EMPTY = Object.freeze({schema: SCHEMA, grade: null, budget: null, from_message: null});

const number = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?`;
// Each currency as shoppers write it. A bare "$" is US dollars and a bare "¥" yen, except in Chinese text (below).
const CURRENCIES = [
  ["HKD", String.raw`hk\$|hkd\s*\$?`, String.raw`hkd|hk dollars?|港币|港幣|港元|蚊`],
  ["CAD", String.raw`ca?\$|cad\s*\$?`, String.raw`cad|canadian dollars?`],
  ["AUD", String.raw`au?\$|aud\s*\$?`, String.raw`aud|australian dollars?`],
  ["NZD", String.raw`nz\$|nzd\s*\$?`, String.raw`nzd`],
  ["SGD", String.raw`sg?\$|sgd\s*\$?`, String.raw`sgd|新币|新幣`],
  ["TWD", String.raw`nt\$|twd\s*\$?`, String.raw`twd|台币|台幣`],
  ["USD", String.raw`us\$|usd\s*\$?|\$`, String.raw`us dollars?|dollars?|usd|美元|美金`],
  ["JPY", String.raw`jpy\s*[¥￥]?|[¥￥]`, String.raw`jpy|yen|円|日元|日圓|日圆`],
  ["CNY", String.raw`cny|rmb`, String.raw`cny|rmb|人民币|人民幣|元`],
  ["EUR", String.raw`eur\s*€?|€`, String.raw`eur|euros?`],
  // Not "pounds" (a weight) or "won" (a verb): the code or the sign only.
  ["GBP", String.raw`gbp\s*£?|£`, String.raw`gbp`],
  ["KRW", String.raw`krw\s*₩?|₩`, String.raw`krw|원(?=$|[^\p{Script=Hangul}]|이하|미만|까지|정도|으로)`],
];
// The amount must stand alone: "PSA10，300美元" is not 10,300 (third review).
const AMOUNT = new RegExp(CURRENCIES.map(([code, pre, post]) =>
  String.raw`(?<![a-z])(?<${code}_a>(?:${pre}))\s*(?<${code}_n>${number})|(?<![\d.,/a-z])(?<${code}_m>${number})\s*(?<${code}_b>${post})(?![a-z'’])`).join("|"), "gu");
const tokens = code => { const [, pre, post] = CURRENCIES.find(c => c[0] === code); return new RegExp(String.raw`(?<![a-z])(?:${pre}|${post})(?![a-z'’])`, "gu"); };
// Money Pot does not read, named as such: no limit rather than a guess.
const OTHER = String.raw`mxn|pesos?|mop|patacas?|myr|ringgit|rm(?=\s?\d)|thb|baht|php|idr|rupiah|inr|rupees?|vnd|chf|francs?`;
// Any currency named apart from the amount ("$800 HKD", "$500 MXN"); a code that agrees with the sign is fine ("$500 USD").
const NAMED = new RegExp(String.raw`(?<![a-z])(?:${CURRENCIES.map(([, pre, post]) => `${pre}|${post}`).join("|")}|${OTHER})(?![a-z'’])`, "gu");
// "¥5万", "$1.5k", "$3 grand", "$15 hundred": an amount the parser would read short.
const SCALED = /^\s*(?:[万萬千百亿億]|k(?![a-z])|m(?![a-z])|mil(?:lion)?(?![a-z])|hundred|thousand|grand|bn(?![a-z])|billion|lakh)/u;
// "$1 500", "€1.500", "$1500.999", "$1e3", "$200-300": more of the number, or a range, follows what was read.
const NUMBER_GOES_ON = /^(?:\d|[.,]\d|\s\d{3}(?!\d)|e\d|\s*[-–~〜～到至]\s*\$?\d)/u;
// A place whose money is also "$" or "dollars", written next to it ("HK $800", "$800 Canadian", "港$800").
const PLACE = String.raw`hk|hong ?kong|ca|canad[a-z]*|au|aus|aussie|australi[a-z]*|sg|s|singapor[a-z]*|nz|new ?zealand|kiwi|nt|taiwan[a-z]*|macau|macao|malaysian?|mexican?`;
const PLACE_BEFORE = new RegExp(String.raw`(?:(?<![a-z'’])(?:${PLACE})|港|台|新加坡|加拿大|澳|纽|紐)\s?$`, "u");
const PLACE_AFTER = new RegExp(String.raw`^\s*(?:\(\s*)?(?:dollars?\s+)?(?:${PLACE})(?![a-z])`, "u");
// A floor or an exclusion is no cap: "no less than $500", "not under $500", "at least $500", "over $500".
const NOT_A_CAP = /(?:\b(?:no|not|never|don['’]?t want(?: anything)?)\s+(?:\w+\s+)?(?:less than|lower than|under|below|cheaper than)\s*M|(?<!\b(?:no|not|nothing|anything|any|go|pay|spend)\s)\b(?:at least|over|above|more than|minimum|min|starting at|from)\s*M|M\s*(?:\+|or more|or above|or higher|and up|以上))/u;
const BOUNDS = [
  /(?:at or below|no more than|not more than|nothing more than|no higher than|at most|up to|(?:don['’]?t|do not|won['’]?t|will not|not|never|can['’]?t|cannot)\s+(?:want to\s+)?(?:pay|spend)(?: any)?\s+(?:more than|over)|不超[过過]|不高[于於]|最多|<=|≤)\s*M/u,
  /M\s*(?:or less|or lower|or below|or under|at most|max(?:imum)?|及以下|以下|以[内內]|まで)/u,
  /(?:\b(?:don['’]?t|do not|can['’]?t|cannot|won['’]?t|not|never)\s+(?:go\s+)?over|\b(?:anything|nothing) over|less than|lower than|below|under|低[于於]|小[于於]|不到|少[于於]|<)\s*M/u,
  /(?:\b(?:budget|price limit|limit|cap)(?:['’]s| is| of| at| to| now| is now)?(?: now)?|\b(?:my )?max(?:imum)?(?: is| of)?|预算|預算|予算|上限|예산|최대)\s*:?\s*(?:是|为|為|は)?\s*(?:around |about |roughly |~\s*|約|约)?(?:[改调調降提升]?[成到为為至]\s*)?M/u,
  /M\s*(?:max(?:imum)?|budget|is my (?:max(?:imum)?|limit|budget))\b/u,
  /\b(?:lower|reduce|raise|increase|drop|bring|change|set|cap|keep)\b[^.!?。]{0,24}\b(?:to|at|under)\s*M/u,
  /M\s*(?:이하|미만|까지)/u,
];
const digits = currency => new Intl.NumberFormat("en-US", {style: "currency", currency}).resolvedOptions().maximumFractionDigits;
// A full-width comma separates words ("PSA10，300美元以下" is PSA 10 and US$300), never digit groups.
// "5万円", "50만원", "$1.5k" are written out ("50000円"), so they read at their value (fourth review: the common way to write
// prices in Japan and Korea was dropped).
// "1万5000円" is 15,000 (fifth review); "$800 k" is not $800,000: a "k" is part of the number only when written against it.
const MAN = /(?<![\d.,])(\d{1,8})(?:\.(\d{1,4}))?\s*[万萬만](?:\s*(\d{1,4})(?![\d.,]))?/gu;
const KILO = /(?<![\d.,])(\d{1,9})(?:\.(\d{1,3}))?k(?![a-z\d])/gu;
const words = input => input.replace(/[，、]/gu, ", ").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
const normal = input => input.replace(/[，、]/gu, ", ").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ")
  .replace(MAN, (all, whole, part, rest) => part !== undefined && rest !== undefined ? all :
    String(Number(whole) * 10000 + Number((part || "").padEnd(4, "0")) + Number(rest || 0)))
  .replace(KILO, (all, whole, part = "") => String(Number(whole) * 1000 + Number(part.padEnd(3, "0"))));
const chineseOnly = text => /\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);

// One amount, in one named currency, with a limit word beside it ("under $1500", "¥50,000以下", "budget HK$800"), is the
// shopper's price limit. Anything that could mean another amount, another currency or no cap gives none: a wrong limit
// is worse than none.
function typedBudget(input) {
  if (typeof input !== "string" || input.length > 2000) return null;
  let text = normal(input);
  const found = [...text.matchAll(AMOUNT)];
  if (found.length !== 1) return null;
  const [m] = found, groups = Object.entries(m.groups).filter(([, v]) => v !== undefined);
  let currency = groups[0][0].slice(0, 3);
  const signed = groups.some(([k]) => k.endsWith("_n")), said = m[0].trim();
  const amount = groups.find(([k]) => k.endsWith("_n") || k.endsWith("_m"))[1];
  const before = text.slice(0, m.index), after = text.slice(m.index + m[0].length);
  if (SCALED.test(after) || signed && NUMBER_GOES_ON.test(after)) return null;
  // "1 500 dollars": a short number group just before; a grade or card number there is fine ("PSA 10 $500 max").
  if (!signed && /(?:^|[^\p{L}\d#/])\d{1,3}[\s.,]$/u.test(before) && /^\d{3}(?:\.\d+)?$/u.test(amount) &&
      !/(?:psa|bgs|cgc|grade)\s*\d{1,2}\s$/u.test(before)) return null;
  // "PSA 10,300美元" may be PSA 10 and $300: a grade just before a grouped amount is none.
  if (/(?:psa|bgs|cgc|grade)\s*$/u.test(before) && amount.includes(",")) return null;
  // A bare "$", "¥" or "元" in Chinese text may be local money (HK$, NT$, yuan): none, unless the currency is named.
  if (/^[$¥￥]/u.test(said) || /^\d[\d,.]*\s*元$/u.test(said)) {
    if (currency === "JPY" && /人民币|人民幣|(?<![a-z])(?:rmb|cny)(?![a-z])/u.test(before + after)) currency = "CNY";
    else if (chineseOnly(text) && !tokens(currency).test((before + after).replace(/[$¥￥]/gu, " "))) return null;
  }
  if (currency === "USD" && !/^(?:us\$|usd)/u.test(said) && !/(?:us dollars?|usd|美元|美金)$/u.test(said) &&
      (PLACE_BEFORE.test(before) || PLACE_AFTER.test(after))) return null;
  const rest = (before + " " + after).replace(tokens(currency), " ").replace(currency === "CNY" ? /人民币|人民幣/gu : /$^/u, " ");
  NAMED.lastIndex = 0;
  if (NAMED.test(rest)) return null;
  const [whole, fraction = ""] = amount.replaceAll(",", "").split(".");
  const places = digits(currency);
  if (fraction.length > places) return null;
  const minor = Number(whole + fraction.padEnd(places, "0"));
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > 1e12) return null;
  // The limit words around it, with a code that agrees left out ("¥50000 JPY or less").
  const plain = part => part.replace(tokens(currency), " ").replace(/ {2,}/gu, " ");
  text = plain(before).trimEnd() + " M " + plain(after).trimStart();
  if (NOT_A_CAP.test(text)) return null;
  return BOUNDS.some(pattern => pattern.test(text)) ? {minor, currency} : null;
}

// A price limit the shopper meant but that could not be read safely: an amount with a currency and limit wording, or a
// changed budget. Pot says so and the chat keeps no limit of its own, rather than an older or a wrong one. Grades and
// quantities ("PSA 8 or below", "up to 3 copies") are not prices.
const CURRENCY_AMOUNT = new RegExp(String.raw`(?:[$¥￥€£₩]|(?<![a-z])(?:usd|hkd|jpy|eur|gbp|krw|cad|aud|sgd|nzd|twd|cny|rmb|${OTHER})(?![a-z]))\s*\d[\d,.]*(?:\s*(?:usd|hkd|jpy|eur|gbp|krw|dollars?|yen|円|元|원)(?![a-z]))?|\d[\d,.]*\s*(?:dollars?|yen|euros?|円|元|美元|美金|港币|港幣|日元|원(?=$|[^\p{Script=Hangul}]|이하|미만|까지)|蚊|(?<![a-z])(?:usd|hkd|jpy|eur|gbp|krw|cad|aud|sgd|nzd|twd|cny|rmb|${OTHER})(?![a-z]))`, "u");
// The limit words sit next to the amount: "is it worth more than $1200?" or "sold for over $1000" ask about prices, they set no
// limit (fourth review).
const LIMIT_BEFORE = /(?:(?<![a-z])(?:(?:lower|raise|reduce|increase|change|set|bring|drop|make)\b[^.!?。]{0,20}\b(?:to|at)|(?:my |the )?(?:budget|limit|max)(?:['’]s| is| of)|maximum of|(?:(?:don['’]?t|can['’]?t|not|never) go|anything|nothing|not) over|under|below|less than|up to|at most|no more than|not more than|budget(?: is| of)?(?: now)?|price limit|limit(?: is| of)?|max(?:imum)?(?: budget)?|cap it at)|预算|預算|予算|上限|예산|최대|最多|不超[过過]|低[于於]|不到)\s*:?\s*(?:around |about |~)?$/u;
const LIMIT_AFTER = /^\s*(?:or less|or under|or below|max(?:imum)?\b|budget\b|at most|is my (?:max|limit|budget)|以下|以内|以內|まで|이하|미만|까지)/u;
// "under 1500": a limit word and a price-sized number with no currency. Not a grade or a count ("PSA 9 or below", "under 10 cards").
const BARE_LIMIT = /(?<![a-z])(?:under|below|less than|budget(?: is| of)?|up to|at most|no more than|max(?:imum)?|预算|預算|予算|不超[过過])\s*:?\s*\d{2,}(?![\d,.]*\s*(?:copies|copy|cards?|pieces?|slabs?|packs?|boxes|hp|枚|张|張|个|個|年|%))/u;
const WITHDRAWN = /\b(?:forget|ignore|drop|remove|clear|cancel|no|without(?: a| any)?)\s+(?:the\s+|my\s+|a\s+|any\s+)?(?:budget|price limit|price cap|spending limit|limit)\b(?! order| on (?!price)| per)|不要预算|取消预算|沒有預算|没有预算|予算なし/u;
function limitUnread(input) {
  if (typeof input !== "string" || input.length > 2000 || typedBudget(input)) return false;
  const text = normal(input);
  if (WITHDRAWN.test(text)) return false;
  for (const m of text.matchAll(new RegExp(CURRENCY_AMOUNT.source, "gu"))) {
    const before = text.slice(Math.max(0, m.index - 40), m.index), after = text.slice(m.index + m[0].length);
    if (NOT_A_CAP.test(before + "M" + after)) continue; // "no less than $500", "not under $500": a floor, no limit meant
    if (LIMIT_BEFORE.test(before) || LIMIT_AFTER.test(after)) return true;
  }
  // As written, before "5k" becomes 5000: "under 5k views" is no price.
  return BARE_LIMIT.test(words(input)) && !/\bpop(?:ulation)?\s+(?:under|below|less than)/u.test(words(input));
}
const limitWithdrawn = input => typeof input === "string" && input.length <= 2000 && WITHDRAWN.test(normal(input));
const LIMIT_UNREAD_NOTICE = "I couldn’t read a price limit from that, so this chat has no limit of its own now. Write it with its currency, like “under $800” or “under HK$800”.";

// Every limit in force for an order, in order (the chat's own, then the saved one): the first it fails is the issue. A
// typed limit only ever adds a check; the saved one still applies, so a misread typed limit cannot loosen an order.
function orderBudgetIssue(limits, amount) {
  for (const limit of limits) {
    if (!limit) continue;
    if (limit.currency !== amount.currency) return "order_budget_currency";
    if (amount.minor > limit.minor) return "order_budget_exceeded";
  }
  return "";
}

// The grade this message asks for, given the grade in force before it: a kept PSA grade replaces it; a withdrawal, a range
// or an exclusion clears it (""); anything else leaves it. Same rules as the phone chat's own reading of a message.
function gradeAfter(text, before) {
  const kept = keptGrade(text);
  if (kept) return kept;
  if (typedPsaGrade(text) || gradeRange(text)) {
    if (gradeRange(text) || withdrawsGrade(text, before || "")) return "";
  }
  return undefined;
}

function valid(request) {
  if (!request || typeof request !== "object" || request.schema !== SCHEMA) return false;
  const keys = Object.keys(request).sort().join(",");
  if (keys !== "budget,from_message,grade,schema") return false;
  if (!(request.grade === null || request.grade === "" || /^(?:10|[1-9](?:\.5)?)$/.test(request.grade))) return false;
  if (request.budget !== null && !(request.budget && Object.keys(request.budget).sort().join(",") === "currency,minor" &&
      Number.isSafeInteger(request.budget.minor) && request.budget.minor > 0 && /^[A-Z]{3}$/.test(request.budget.currency))) return false;
  return request.from_message === null || typeof request.from_message === "string" && request.from_message.length <= 64;
}
const current = request => valid(request) ? request : EMPTY;

// One shopper message read into the chat's request. savedGrade is the PSA grade of the saved preferences, the grade in
// force when this chat has none of its own.
function foldShopperRequest(previous, text, {messageId = null, savedGrade = ""} = {}) {
  const before = current(previous);
  const grade = gradeAfter(text, before.grade ?? savedGrade);
  const budget = typedBudget(text), unread = !budget && (limitUnread(text) || limitWithdrawn(text));
  if (grade === undefined && !budget && !(unread && before.budget)) return before;
  return {schema: SCHEMA, grade: grade === undefined ? before.grade : grade, budget: budget || (unread ? null : before.budget), from_message: messageId};
}
// Saved preferences applied in the chat replace what was typed before them, as they do in an open chat.
const afterPreferences = previous => current(previous).budget === null && current(previous).grade === null ? current(previous) :
  {...current(previous), grade: null, budget: null};

// The chat's request; a chat from before it was kept is read back from its messages, as the page used to.
function chatShopperRequest(doc) {
  if (doc?.shopperRequest !== undefined) return current(doc.shopperRequest);
  // As the page read them then: US dollar limits only, and saved preferences applied (their action's own message, followed
  // by a reply that did not fail) replace them.
  let request = EMPTY;
  const messages = Array.isArray(doc?.messages) ? doc.messages : [];
  messages.forEach((m, i) => {
    if (m?.role !== "user" || typeof m.text !== "string" || m.commerce) return;
    if (m.text === "Update my collection preferences.") { if (messages[i + 1]?.role === "assistant" && messages[i + 1].status !== "failed") request = afterPreferences(request); return; }
    const next = foldShopperRequest(request, m.text, {messageId: typeof m.id === "string" ? m.id : null});
    request = next.budget && next.budget.currency !== "USD" ? {...next, budget: request.budget} : next;
  });
  return request;
}

module.exports = {SCHEMA, EMPTY, LIMIT_UNREAD_NOTICE, limitUnread, limitWithdrawn, orderBudgetIssue, chatShopperRequest, typedBudget, gradeAfter, foldShopperRequest, afterPreferences, validShopperRequest: valid, currentShopperRequest: current};
