"use strict";
// Turns the phone chat answers from what it already shows, without the catalog: a grade change ("actually PSA 9"),
// "which one is the alt art?", a request Pot cannot do yet, a price-history or buying-advice question about the card on
// screen. They used to stay on the page only: gone after a reload (walkthrough 10, W10-3), and a grade typed this way was
// the page's alone (structural review 2026-12-09, step 2). The page now sends the shopper's words and the answer it shows;
// the server keeps them only when the words are that kind of turn and the answer is one the page gives for them (under any
// of its switches), so a chat never holds an answer Pot did not write. A lookup (the page's own catalog search, whose
// choices are not kept) is read into the shopper request and adds no message.
const shared = require("./mobileAgent.cjs");
const {foldShopperRequest, currentShopperRequest} = require("./shopperRequest.cjs");
const {keptGrade} = require("./chatGrade.cjs");
const {asksCurrentPriceHistory} = require("./commerceChat.cjs");
const {messageLanguage, chatLanguage, localize} = require("./replyLanguage.cjs");

const KINDS = Object.freeze(["lookup", "grade", "alt_art", "unsupported", "price_history", "buying_advice"]);
const BOOLS = [false, true];
const SWITCHES = BOOLS.flatMap(listings => BOOLS.flatMap(sold => BOOLS.flatMap(buyingOptions =>
  BOOLS.map(testQuotes => ({listings, sold, buyingOptions, testQuotes})))));
// The cards the shopper is looking at: those of the latest answer that showed any.
const shownCards = messages => [...(messages || [])].reverse().find(m => m?.role === "assistant" && !m.local && m.cards?.length)?.cards || [];

// The grade the words ask for: "" for one Pot cannot filter by (PSA 11), null for none.
function typedGrade(text) {
  const standalone = shared.requestedStandaloneGrade(text);
  return standalone === undefined ? keptGrade(text) || null : standalone;
}

function answers(kind, text, messages) {
  if (kind === "alt_art") { const answer = shared.altArtAnswer(text, shownCards(messages)); return answer ? [answer] : []; }
  if (kind === "unsupported") { const ask = shared.unsupportedAsk(text); return ask ? SWITCHES.map(s => shared.unsupportedAnswer(ask, s)) : []; }
  if (kind === "price_history") return asksCurrentPriceHistory(text) ? SWITCHES.map(s => shared.priceHistoryNote(s)) : [];
  if (kind === "buying_advice") return shared.buyingAdviceAboutCard(text) ? [shared.BUYING_ADVICE] : [];
  if (kind === "grade") {
    const grade = typedGrade(text);
    if (grade === "") return [shared.INVALID_GRADE_NOTICE];
    return grade ? [...BOOLS.flatMap(listings => BOOLS.map(started => shared.gradeOnlyNotice(grade, {listings, started}))),
      shared.gradeFilteredNotice(grade)] : [];
  }
  return [];
}

// Text naming eBay is never kept in a chat: the eBay deletion worker's seal refuses any chat text naming it, by the same
// test as here (ebayStateProvenance.cjs explicitEbay, which the worker image owns). Such a turn still sets the chat's
// grade and limit; its words and answer show beside it, unsaved, as before.
function keepsText(text) {
  if (typeof text !== "string") return false;
  const value = text.normalize("NFKC");
  if (/ebay/iu.test(value)) return false;
  for (const link of value.match(/(?:https?:)?\/\/[^\s<>"']+/gu) || []) {
    try { if (/ebay/iu.test(new URL(link.startsWith("//") ? "https:" + link : link).hostname)) return false; } catch { /* not a link */ }
  }
  return true;
}

// The chat's shopper request after this turn, or null when the turn is not one Pot answers this way.
function record(kind, text, answer, {messages = [], request, savedGrade = "", messageId = null} = {}) {
  if (!KINDS.includes(kind) || typeof text !== "string") return null;
  if (kind === "lookup") return {request: foldShopperRequest(request, text, {messageId: null, savedGrade, fresh: true})};
  if (!answers(kind, text, messages).includes(answer)) return null;
  const folded = foldShopperRequest(request, text, {messageId, savedGrade});
  if (kind !== "grade") return {request: folded};
  // A grade Pot cannot filter by changes nothing; any other is the chat's grade from now on, as the page applies it.
  const grade = typedGrade(text);
  if (grade === "") return {request: currentShopperRequest(request)};
  return {request: folded.grade === grade ? folded : {...folded, grade, from_message: messageId}};
}

// The messages the turn adds to the chat: the shopper's words and Pot's answer, in the shopper's language, as a catalog
// turn writes them; none for a lookup.
function turnMessages(kind, text, answer, {messages = [], ids, time}) {
  if (kind === "lookup" || !keepsText(text) || !keepsText(answer)) return [];
  const asked = {id: ids[0], role: "user", status: "submitted", text, language: messageLanguage(text, chatLanguage(messages)), local: kind, createdAt: time};
  return [asked, {id: ids[1], role: "assistant", status: "accepted", text: localize(answer, chatLanguage([...messages, asked])), local: kind,
    createdAt: time, cards: [], reasons: {}, comparison: null}];
}

module.exports = {KINDS, record, turnMessages, typedGrade, shownCards, keepsText};
