"use strict";
// What the shopper asked for in one chat, read once per turn on the server and stored with the chat (pot.shopper_request.v1).
// Structural review 2026-12-09, plan step 2: the grade and the price limit had owners in the page, in saved preferences and in
// a query string, and they disagreed (a budget typed in chat showed in the hub but never guarded an order; a yen limit was
// dropped without a word, walkthrough 10). The chat now carries one record; the page and the order check read it.
//
// grade:  null = none typed in this chat (saved preferences apply), "" = the shopper withdrew it, "1".."10" = PSA grade.
// budget: null = none typed in this chat (saved preferences apply), else {minor, currency} in that currency's minor units.
// language: the card language the shopper named for the card they are looking for ("ja", "en"), or null.
// qualifiers: what the shopper said about the printing beside its name: an alternate art, a rarity mark ("SAR").
// Language and qualifiers belong to one card question: a new question replaces them, a follow-up keeps them (pot.shopper_request.v2).
const {keptGrade, typedPsaGrade, gradeRange, withdrawsGrade, otherGrade} = require("./chatGrade.cjs");
const {namedMarks, MARK_NAMES} = require("./rarityMark.cjs");

const SCHEMA = "pot.shopper_request.v2";
const V1 = "pot.shopper_request.v1";
const NO_QUALIFIERS = Object.freeze({alt_art: false, rarity_mark: null});
const EMPTY = Object.freeze({schema: SCHEMA, grade: null, budget: null, language: null, qualifiers: NO_QUALIFIERS, from_message: null});

const number = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?`;
// Each currency as shoppers write it. A bare "$" is US dollars and a bare "¥" yen, except in Chinese text (below).
const CURRENCIES = [
  ["HKD", String.raw`hk\$|hkd\s*\$?`, String.raw`hkd|hk dollars?|hong kong dollars?|港币|港幣|港元|蚊`],
  ["CAD", String.raw`ca?\$|cad\s*\$?`, String.raw`cad|canadian dollars?`],
  ["AUD", String.raw`au?\$|aud\s*\$?`, String.raw`aud|australian dollars?`],
  ["NZD", String.raw`nz\$|nzd\s*\$?`, String.raw`nzd`],
  ["SGD", String.raw`sg?\$|sgd\s*\$?`, String.raw`sgd|新币|新幣`],
  ["TWD", String.raw`nt\$|twd\s*\$?`, String.raw`twd|台币|台幣`],
  ["USD", String.raw`us\$|usd\s*\$?|\$`, String.raw`us dollars?|dollars?|usd|美元|美金`],
  ["JPY", String.raw`jpy\s*[¥￥]?|[¥￥]`, String.raw`jpy|yen|円|日元|日圓|日圆`],
  ["CNY", String.raw`cny|rmb`, String.raw`cny|rmb|(?:chinese )?yuan|人民币|人民幣|元`],
  ["EUR", String.raw`eur\s*€?|€`, String.raw`eur|euros?`],
  // Not "pounds" (a weight) or "won" (a verb): the code or the sign only.
  ["GBP", String.raw`gbp\s*£?|£`, String.raw`gbp`],
  ["KRW", String.raw`krw\s*₩?|₩`, String.raw`krw|원(?=$|[^\p{Script=Hangul}]|이하|미만|까지|정도|으로)`],
];
// The amount must stand alone: "PSA10，300美元" is not 10,300 (third review).
const AMOUNT = new RegExp(CURRENCIES.map(([code, pre, post]) =>
  String.raw`(?<![a-z])(?<${code}_a>(?:${pre}))\s*(?<${code}_n>${number})|(?<![\d.,/a-z万萬만千])(?<${code}_m>${number})\s*(?<${code}_b>${post})(?![a-z'’])`).join("|"), "gu");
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
const PLACE_AFTER = new RegExp(String.raw`^\s*,?\s*(?:\(\s*)?(?:in\s+)?(?:dollars?\s+)?(?:${PLACE})(?![a-z])`, "u");
// Only a limit word right beside the amount makes a limit (pot#117, after six reviews: free wording in four languages is
// for the chat model, slice 2). Anything else typed leaves the chat's limit as it is.
const LIMIT_BEFORE = /(?:(?<![a-z])(?:under|below|less than|up to|at most|no more than|not more than|max(?:imum)?(?: of)?|price limit(?: of| is)?|budget(?: of| is)?(?: now)?)|(?:预算|預算)(?:是|为|為)?|予算|不超[过過]|最多|低[于於]|예산|최대)\s*:?\s*$/u;
const LIMIT_AFTER = /^\s*(?:or less|or under|or below|max(?:imum)?(?![a-z])|at most|以下|以[内內]|まで|未満|이하|이내|미만|까지)/u;
// "no less than $500", "not under $500": a floor; "$500+", "$500 or more": a floor.
// "nothing under $100", "avoid anything below $100", "不低于500美元": a floor or an exclusion, no cap.
const NEGATED = /(?:(?<![a-z])(?:no|not|never|nothing|none|avoid|without|isn['’]?t|don['’]?t(?: \w+){0,2}|no \w+)\s+(?:\w+\s+)?$|不$|不要$|別$|别$)/u;
const EXCLUDED_AFTER = /^\s*(?:的|の|은|는|을|를)?\s*(?:不要|别|別|除外|じゃない|以外|말고|빼고|제외)/u;
const FLOOR_AFTER = /^\s*(?:\+(?!\s*(?:shipping|ship|tax|postage))|or more|or above|or higher|and up|以上)/u;
const digits = currency => new Intl.NumberFormat("en-US", {style: "currency", currency}).resolvedOptions().maximumFractionDigits;
// A full-width comma separates words ("PSA10，300美元以下" is PSA 10 and US$300), never digit groups. "5万円", "1万5000円",
// "50만원" and "$1.5k" are written out, so they read at their value; a "k" counts only against the number ("$800 k" is not).
// "151 만원" is set 151 and ₩10,000, not ₩1,510,000: 万/만 count only against the digits. "1万5" (15,000) and "1万5000" are
// both said; a tail of fewer than four digits is left unread (no limit).
const MAN = /(?<![\d.,])(\d{1,8})(?:\.(\d{1,4}))?[万萬만](?:\s*(\d{1,4})(?![\d.,]))?/gu;
const KILO = /(?<![\d.,])(\d{1,9})(?:\.(\d{1,3}))?k(?![a-z\d])/gu;
const normal = input => input.replace(/[，、]/gu, ", ").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ")
  .replace(MAN, (all, whole, part, rest) => part !== undefined && rest !== undefined || rest !== undefined && rest.length < 4 ? all :
    String(Number(whole) * 10000 + Number((part || "").padEnd(4, "0")) + Number(rest || 0)))
  .replace(KILO, (all, whole, part = "") => String(Number(whole) * 1000 + Number(part.padEnd(3, "0"))));
const chineseOnly = text => /\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);

// One amount, in one named currency, with a limit word right beside it ("under $1500", "¥50,000以下", "budget HK$800",
// "50만원 이하"), is the shopper's price limit. Anything that could mean another amount, another currency or a floor gives
// none: a wrong limit is worse than none.
function typedBudget(input) {
  if (typeof input !== "string" || input.length > 2000) return null;
  const text = normal(input);
  const found = [...text.matchAll(AMOUNT)];
  if (found.length !== 1) return null;
  const [m] = found, groups = Object.entries(m.groups).filter(([, v]) => v !== undefined);
  let currency = groups[0][0].slice(0, 3);
  const signed = groups.some(([k]) => k.endsWith("_n")), said = m[0].trim();
  const amount = groups.find(([k]) => k.endsWith("_n") || k.endsWith("_m"))[1];
  const before = text.slice(0, m.index), after = text.slice(m.index + m[0].length);
  if (SCALED.test(after) || signed && NUMBER_GOES_ON.test(after)) return null;
  // "1 500 dollars": a short number group just before; a grade or card number there is fine ("PSA 10 300美元以下").
  if (!signed && /(?:^|[^\p{L}\d#/])\d{1,3}[\s.,]$/u.test(before) && /^\d{3}(?:\.\d+)?$/u.test(amount) &&
      !/(?:psa|bgs|cgc|grade)\s*\d{1,2}\s$/u.test(before)) return null;
  // "PSA 10,300美元" may be PSA 10 and $300: a grade just before a grouped amount is none.
  if (/(?:psa|bgs|cgc|grade)\s*$/u.test(before) && amount.includes(",")) return null;
  // A bare "$", "¥" or "元" in Chinese text may be local money (HK$, NT$, yuan): none, unless the currency is named.
  if (/^[$¥￥]/u.test(said) || /^\d[\d,.]*\s*元$/u.test(said)) {
    if (currency === "JPY" && /人民币|人民幣|(?<![a-z])(?:rmb|cny|yuan)(?![a-z])/u.test(before + after)) currency = "CNY";
    else if (chineseOnly(text) && !tokens(currency).test((before + after).replace(/[$¥￥]/gu, " "))) return null;
  }
  if (currency === "USD" && !/^(?:us\$|usd)/u.test(said) && !/(?:us dollars?|usd|美元|美金)$/u.test(said) &&
      (PLACE_BEFORE.test(before) || PLACE_AFTER.test(after))) return null;
  const rest = (before + " " + after).replace(tokens(currency), " ").replace(currency === "CNY" ? /人民币|人民幣|(?<![a-z])(?:chinese )?yuan(?![a-z])/gu : /$^/u, " ");
  NAMED.lastIndex = 0;
  if (NAMED.test(rest)) return null;
  const [whole, fraction = ""] = amount.replaceAll(",", "").split(".");
  const places = digits(currency);
  if (fraction.length > places) return null;
  const minor = Number(whole + fraction.padEnd(places, "0"));
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > 1e12) return null;
  // The limit word beside it, with a code that agrees left out ("¥50000 JPY or less", "under 800 US dollars").
  const plain = part => part.replace(tokens(currency), " ").replace(/ {2,}/gu, " ");
  const near = plain(before).trimEnd(), far = plain(after);
  const word = near.match(LIMIT_BEFORE);
  if (word && NEGATED.test(near.slice(0, word.index))) return null;
  if (FLOOR_AFTER.test(far) || EXCLUDED_AFTER.test(far.replace(LIMIT_AFTER, ""))) return null;
  if (/不要\s*$/u.test(near.replace(/\s*$/u, "").slice(0, word ? word.index : undefined))) return null;
  return word || LIMIT_AFTER.test(far) ? {minor, currency} : null;
}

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
  // "raw", "BGS 9.5", "any grade": the PSA grade asked for before is not this copy's.
  if (otherGrade(text)) return "";
  if (typedPsaGrade(text) || gradeRange(text)) {
    if (gradeRange(text) || withdrawsGrade(text, before || "")) return "";
  }
  return undefined;
}

// The card language and printing qualifiers named in one message. A language or qualifier said with "not", "no", "without"
// or "except" just before it is not asked for; both languages at once is neither. Wrong is worse than none: these only order
// the cards shown, never remove one.
const NOT_BEFORE = /(?:(?<![a-z])(?:not|no|non|without|except|other than|instead of)(?:\s+(?:the|a|an|any))?\s*-?\s*$|(?:不要|不是|别|別|除了|以外の?|じゃない)\s*$)/u;
const JA = /(?<![a-z])(?:japanese|jp|jpn)(?![a-z])|日本語版?|日版|日文版?|日本版/gu;
const EN = /(?<![a-z])(?:english|eng)(?![a-z])|英語版?|英语版?|英版|英文版?/gu;
const ALT_ART = /(?<![a-z])alt(?:ernate|ernative)?[\s-]*(?:full[\s-]*)?arts?(?![a-z])/gu;
const said = (text, pattern) => [...text.matchAll(pattern)].some(m => !NOT_BEFORE.test(text.slice(0, m.index)));
const denied = (text, pattern) => [...text.matchAll(pattern)].some(m => NOT_BEFORE.test(text.slice(0, m.index)));
function cardLanguage(input) {
  if (typeof input !== "string" || input.length > 2000) return null;
  const text = input.normalize("NFKC").toLowerCase();
  const ja = said(text, JA), en = said(text, EN);
  return ja && !en && !denied(text, JA) ? "ja" : en && !ja && !denied(text, EN) ? "en" : null;
}
function printingQualifiers(input) {
  if (typeof input !== "string" || input.length > 2000) return NO_QUALIFIERS;
  const text = input.normalize("NFKC").toLowerCase();
  const marks = namedMarks(input);
  // The mark as typed: "not the SAR" names one, but not as wanted.
  const mark = marks.length === 1 && !denied(text, new RegExp(`(?<![a-z0-9])${marks[0].toLowerCase()}(?![a-z0-9])`, "gu")) ? marks[0] : null;
  return {alt_art: said(text, ALT_ART) && !denied(text, ALT_ART), rarity_mark: mark};
}

function valid(request) {
  if (!request || typeof request !== "object" || request.schema !== SCHEMA) return false;
  const keys = Object.keys(request).sort().join(",");
  if (keys !== "budget,from_message,grade,language,qualifiers,schema") return false;
  if (!(request.language === null || request.language === "ja" || request.language === "en")) return false;
  const q = request.qualifiers;
  if (!q || typeof q !== "object" || Object.keys(q).sort().join(",") !== "alt_art,rarity_mark" || typeof q.alt_art !== "boolean" ||
      !(q.rarity_mark === null || MARK_NAMES.includes(q.rarity_mark))) return false;
  if (!(request.grade === null || request.grade === "" || /^(?:10|[1-9](?:\.5)?)$/.test(request.grade))) return false;
  if (request.budget !== null && !(request.budget && Object.keys(request.budget).sort().join(",") === "currency,minor" &&
      Number.isSafeInteger(request.budget.minor) && request.budget.minor > 0 && /^[A-Z]{3}$/.test(request.budget.currency))) return false;
  return request.from_message === null || typeof request.from_message === "string" && request.from_message.length <= 64;
}
// A v1 record (pot#117) holds grade and budget only; read it with no language or qualifiers.
function current(request) {
  if (valid(request)) return request;
  if (request?.schema === V1) {
    const upgraded = {...request, schema: SCHEMA, language: null, qualifiers: NO_QUALIFIERS};
    if (valid(upgraded) && Object.keys(request).length === 4) return upgraded;
  }
  return EMPTY;
}

// One shopper message read into the chat's request. savedGrade is the PSA grade of the saved preferences, the grade in
// force when this chat has none of its own. fresh: the message starts a new card question (the catalog's "ask"), so the
// language and qualifiers are this message's alone; a follow-up keeps the question's and adds its own.
function foldShopperRequest(previous, text, {messageId = null, savedGrade = "", fresh = false} = {}) {
  const before = current(previous);
  const grade = gradeAfter(text, before.grade ?? savedGrade);
  const budget = typedBudget(text);
  const language = cardLanguage(text), named = printingQualifiers(text);
  const next = {schema: SCHEMA, grade: grade === undefined ? before.grade : grade, budget: budget || before.budget,
    language: fresh ? language : language ?? before.language,
    qualifiers: fresh ? named : {alt_art: before.qualifiers.alt_art || named.alt_art, rarity_mark: named.rarity_mark ?? before.qualifiers.rarity_mark},
    from_message: before.from_message};
  const sameQuestion = next.language === before.language && JSON.stringify(next.qualifiers) === JSON.stringify(before.qualifiers);
  if (grade === undefined && !budget && sameQuestion) return before;
  return {...next, from_message: messageId};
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
  // The page never read a language or qualifier from these chats: none.
  return {...request, language: null, qualifiers: NO_QUALIFIERS};
}

// The saved preference's PSA grade ("9", "8.5"), or "" when the preference names no PSA grade.
function savedPsaGrade(preferences) {
  if (preferences?.grade_company !== "PSA") return "";
  const value = preferences.grade_value;
  return typeof value === "string" ? value : Number.isFinite(value) ? String(value) : "";
}

// The grade this chat shops at, the one place it is chosen (structural review 2026-12-09, step 2): the grade the
// shopper typed in this chat (shopper_request.grade, "" when they asked for any grade), else the saved preference's
// PSA grade, else "" (any grade). A grade typed in one message is that message's (keptGrade); a seller check already
// open keeps the grade it was run at (gradeForResearch).
function chatGrade(request, preferences) {
  return current(request).grade ?? savedPsaGrade(preferences);
}

module.exports = {SCHEMA, EMPTY, savedPsaGrade, chatGrade, NO_QUALIFIERS, cardLanguage, printingQualifiers, orderBudgetIssue, chatShopperRequest, typedBudget, gradeAfter, foldShopperRequest, afterPreferences, validShopperRequest: valid, currentShopperRequest: current};
