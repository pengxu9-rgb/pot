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
// Each currency as shoppers write it. "$" alone is US dollars; "¥" alone is yen unless the text names renminbi.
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
  ["KRW", String.raw`krw\s*₩?|₩`, String.raw`krw|원(?!\p{Script=Hangul})`],
];
const AMOUNT = new RegExp(CURRENCIES.map(([code, pre, post]) =>
  String.raw`(?<![a-z])(?<${code}_a>(?:${pre}))\s*(?<${code}_n>${number})|(?<![\d.,])(?<${code}_m>${number})\s*(?<${code}_b>${post})(?![a-z'’])`).join("|"), "gu");
// Any currency named anywhere else in the text: "$800 HKD" is not US$800 (pot#117 review).
const NAMED = new RegExp(String.raw`(?<![a-z])(?:${CURRENCIES.map(([, pre, post]) => `${pre}|${post}`).join("|")})(?![a-z'’])`, "gu");
// "¥5万", "$1.5k", "$3 grand": an amount the parser would read short.
const SCALED = /^\s*(?:[万萬千亿億]|k(?![a-z])|m(?![a-z])|mil(?:lion)?(?![a-z])|thousand|grand|bn(?![a-z])|billion|lakh)/u;
// "$1 500", "€1.500", "$1500.999", "$1e3": more of the number follows what was read.
const NUMBER_GOES_ON = /^(?:\d|[.,]\d|\s\d{3}(?!\d)|e\d)/u;
// A place whose money is also "$" or "dollars", named anywhere ("HK $800", "$800 Canadian"): not US dollars.
const DOLLAR_PLACE = /(?<![a-z'’])(?:hk|hong ?kong|ca|can|canad[a-z]*|au|aus|aussie|australi[a-z]*|sg|s|sing|singapor[a-z]*|nz|new ?zealand|kiwi|nt|taiwan[a-z]*)(?![a-z])|港|台|新加坡|加拿大|澳|纽|紐/u;
// The shopper meant a price limit: a limit word with a number beside it, read or not.
const LIMIT_WORDS = String.raw`(?:under|below|less than|lower than|up to|at most|no more than|no higher than|max(?:imum)?|budget(?: is| of)?|预算|預算|予算|最多|不超[过過]|低[于於]|不到)`;
const CURRENCY_MARK = String.raw`(?:(?:us|hk|ca|au|nz|sg|nt|[sac])?\s?[$¥￥€£₩]|(?:usd|hkd|jpy|eur|gbp|krw|cad|aud|sgd|nzd|twd|cny|rmb)\s?)`;
const MEANT_LIMIT = new RegExp(String.raw`(?<![a-z])${LIMIT_WORDS}\s*:?\s*${CURRENCY_MARK}?\s*\d|\d[\d,.]*\s*[^\s\d]{0,6}\s*(?:以下|以内|以內|まで|이하|미만|or less|or under|or below)`, "u");
const BOUNDS = [
  /(?:at or below|no more than|no higher than|at most|up to|不超[过過]|不高[于於]|最多|<=|≤)\s*M/u,
  /M\s*(?:or less|or lower|or below|or under|及以下|以下|以[内內]|まで)/u,
  /(?:less than|lower than|below|under|低[于於]|小[于於]|不到|少[于於]|<)\s*M/u,
  /(?:\bbudget(?: is| of)?|\bmax(?:imum)?|预算|預算|予算)\s*:?\s*M/u,
  /M\s*(?:max(?:imum)?|budget)\b/u,
  /M\s*(?:이하|미만|까지)/u,
];
const digits = currency => new Intl.NumberFormat("en-US", {style: "currency", currency}).resolvedOptions().maximumFractionDigits;

// One amount, in one named currency, with a limit word beside it ("under $1500", "¥50,000以下", "budget HK$800"), is the
// shopper's price limit. Two amounts, an amount with no currency, or one with no limit word give none.
function typedBudget(input) {
  if (typeof input !== "string" || input.length > 2000) return null;
  let text = input.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  const found = [...text.matchAll(AMOUNT)];
  if (found.length !== 1) return null;
  const [m] = found, groups = Object.entries(m.groups).filter(([, v]) => v !== undefined);
  let currency = groups[0][0].slice(0, 3);
  const amount = groups.find(([k]) => k.endsWith("_n") || k.endsWith("_m"))[1];
  const rest = text.slice(0, m.index) + " " + text.slice(m.index + m[0].length), after = text.slice(m.index + m[0].length);
  if (SCALED.test(after) || /\d[\s.,]?$/u.test(text.slice(0, m.index))) return null;
  if ((groups.some(([k]) => k.endsWith("_n"))) && NUMBER_GOES_ON.test(after)) return null;
  if (currency === "USD" && !/^(?:us\$|usd)/u.test(m[0].trim()) && !/(?:us dollars?|usd|美元|美金)$/u.test(m[0].trim()) && DOLLAR_PLACE.test(text)) return null;
  // A bare "¥" in Chinese text with no kana may be yuan or yen: none. Renminbi named with it is yuan.
  if (currency === "JPY" && /^[¥￥]/u.test(m[0].trim())) {
    if (/人民币|人民幣|(?<![a-z])(?:rmb|cny)(?![a-z])/u.test(rest)) currency = "CNY";
    else if (/\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return null;
  }
  if (currency !== "CNY" || !/[¥￥]/u.test(m[0])) { NAMED.lastIndex = 0; if (NAMED.test(rest)) return null; }
  const [whole, fraction = ""] = amount.replaceAll(",", "").split(".");
  const places = digits(currency);
  if (fraction.length > places) return null;
  const minor = Number(whole + fraction.padEnd(places, "0"));
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > 1e12) return null;
  text = text.slice(0, m.index) + "M" + text.slice(m.index + m[0].length);
  return BOUNDS.some(pattern => pattern.test(text)) ? {minor, currency} : null;
}

// A price limit the shopper wrote that could not be read safely ("under $800 Canadian", "under 1500"): Pot says so and
// the chat keeps no limit of its own, rather than an older one or a wrong one (pot#117 review).
function limitUnread(input) {
  if (typeof input !== "string" || input.length > 2000 || typedBudget(input)) return false;
  return MEANT_LIMIT.test(input.normalize("NFKC").toLowerCase().replace(/\s+/gu, " "));
}
const LIMIT_UNREAD_NOTICE = "I couldn’t read a price limit from that, so this chat has no limit of its own now. Write it with its currency, like “under $800” or “under HK$800”.";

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
  const budget = typedBudget(text), unread = !budget && limitUnread(text);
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

module.exports = {SCHEMA, EMPTY, LIMIT_UNREAD_NOTICE, limitUnread, chatShopperRequest, typedBudget, gradeAfter, foldShopperRequest, afterPreferences, validShopperRequest: valid, currentShopperRequest: current};
