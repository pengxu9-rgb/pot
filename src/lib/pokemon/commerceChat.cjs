"use strict";
// Interpret only bounded commerce actions. Catalog identity always comes from an explicit card choice.
const SUPPORTED = /https:\/\/(?:jp\.mercari\.com|(?:www\.)?ebay\.com|(?:www\.)?snkrdunk\.com)\/[^\s<>]+/gi;
const {catalogChatRequest}=require('./catalogChatRequest.cjs');
function commerceIntent(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) return null;
  const text = value.normalize("NFKC").trim();
  // Complete card questions use the durable chat route. This never starts
  // seller/provider work or chooses a card from an earlier conversation.
  if(catalogChatRequest(text))return {kind:'catalog_request'};
  const grades=[...text.matchAll(/\b(PSA|BGS|CGC|ARS|PGC)\s*(\d+(?:\.\d+)?)/gi)];
  if(grades.some(m=>m[1].toUpperCase()!=="PSA")||new Set(grades.map(m=>m[1].toUpperCase()+":"+m[2])).size>1)return null;
  // Free-form exclusions and competing grade requirements belong to the catalog agent.
  const instruction=text.replace(/\b(cert(?:ificate)?)\s+no\.?\s*(?=[:#-]?\s*\d)/gi,'$1 number ');
  if (/\b(?:not|no|except|avoid|exclude|without|never|instead|rather|don[’']t|do not)\b|不要|不是|排除|除外|ではない|말고|제외/i.test(instruction) || new Set([...text.matchAll(/\bPSA\s*(\d+(?:\.\d+)?)/gi)].map(m=>m[1])).size > 1 || /\bPSA\s*\d+\s*(?:or|vs\.?|versus|\/)\s*(?:PSA\s*)?\d+/i.test(text)) return null;
  const cert = text.match(/\b(?:PSA\s*(?:cert(?:ificate)?\s*(?:number|no\.?|#)?|lookup|check)|cert(?:ificate)?\s*(?:number|no\.?|#)?)\s*[:#-]?\s*(\d{1,20})\b/i);
  if (cert) return { kind: "psa", certificate_number: cert[1] };
  const variant = text.match(/^(?:choose|select|pick)\s+variant\s*#?(\d{1,2})[.!]?$/i);
  if (variant) return { kind: "variant", index: Number(variant[1]) - 1 };
  const select = text.match(/^(?:choose|select|pick)(?:\s+(?:offer|listing|option))?\s*#?(\d{1,2})[.!]?$/i);
  if (select) return { kind: "select", index: Number(select[1]) - 1 };
  const urls = text.match(SUPPORTED) || [];
  if (/\b(?:quote|forward(?:er|ing)?|handoff|ship(?:ping)?)\b/i.test(text) && !urls.length && !/\b(?:find|search|research|offers|listings)\b/i.test(text)) {
    const country = /\b(?:hong kong|HK)\b/i.test(text) ? "HK" : /\b(?:united states|USA|US)\b/i.test(text) ? "US" : /\b(?:singapore|SG)\b/i.test(text) ? "SG" : /\b(?:south korea|korea|KR)\b/i.test(text) ? "KR" : /\b(?:japan|JP)\b/i.test(text) ? "JP" : /\b(?:united kingdom|UK|GB)\b/i.test(text) ? "GB" : null;
    const state = text.match(/\b(?:state|region)\s*[:=]?\s*([A-Za-z]{2})\b/i)?.[1]?.toUpperCase() || null;
    return { kind: "handoff", country, state };
  }
  if (urls.length || /\b(?:price|prices|pricing|offers?|listings?|buy|purchase|mercari|ebay|snkrdunk|refresh)\b|\bPSA\s*\d+/i.test(text)) return { kind: "research", text, product_urls: urls };
  return null;
}
// Words a shopper wraps around a card when asking about its price ("has the price gone up lately?", "which listing
// is the best deal?"). None is part of a card's identity, and the catalog search needs every remaining word to match,
// so one of them left in returned no card at all (live persona test, 2026-11-13).
const QUESTION_WORDS = /\b(?:hi|hey|hello|thanks|thank|ok|okay|so|is|it|its|it's|are|was|were|be|been|has|have|had|do|does|did|i|i'm|im|we|this|that|these|those|one|ones|which|what|whats|what's|how|much|many|any|other|should|look|at|go|goes|going|gone|up|down|lately|recently|recent|now|today|history|historical|trend|trends|trending|over|past|last|week|weeks|month|months|year|years|cost|costs|worth|value|good|fair|deal|deals|cheap|cheaper|cheapest|expensive|lowest|highest|better|of|to|in|or|vs|versus|about|lately|still|ever|selling|sell|sells|sold|rate|market|right|under|below|above|less|more|than|within|budget|around)\b/gi;
// An asking price or budget the shopper quotes ("11100 yen", "¥30,000", "$300").
const AMOUNTS = /(?:[¥$€£]\s*\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s*(?:yen|円|jpy|usd|hkd|dollars?|bucks)\b)/gi;
function catalogQuery(text) {
  return String(text).replace(SUPPORTED, " ").replace(/\bPSA\s*\d+(?:\.\d+)?\b/gi, " ").replace(AMOUNTS, " ")
    .replace(/\b(?:please|can|could|would|you|me|my|find|search|research|show|recommend|suggest|compare|best|current|live|real|time|price|prices|pricing|offers?|sellers?|listings?|buy|purchase|mercari|ebay|snkrdunk|for|on|across|the|a|an|and|from)\b/gi, " ")
    .replace(QUESTION_WORDS, " ")
    // Sentence punctuation only: "SV03.5", "Mr. Mime" and "173/165" keep their dot and slash.
    .replace(/[?!,;"“”]+/g, " ").replace(/\.+\s*$/, " ")
    .replace(/\bJapanese\b/gi,"ja").replace(/\bEnglish\b/gi,"en")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}
// Pot records no price history; a question about one gets the current listings and a plain note saying so.
function asksPriceHistory(text) {
  return typeof text === "string" && /\b(?:price\s+history|history|historical|trend(?:s|ing)?|over\s+time|gone\s+(?:up|down)|go(?:ne|ing)?\s+up|go(?:ne|ing)?\s+down|lately|recently)\b|推移|履歴|価格の変化/i.test(text.normalize("NFKC"));
}
function cardResearchQuery(card, text = "") {
  const grade = String(text).match(/\bPSA\s*(\d+(?:\.\d+)?)\b/i);
  return [card.name.replace(" · synthetic example", ""), card.set_code, card.collector_number, grade ? "PSA " + grade[1] : ""].filter(Boolean).join(" ").slice(0, 240);
}
// A saved filter is the user's query intent, never a seller's grade evidence.
function researchGradeFilter(query){
  if(typeof query!=="string")return "";
  const claims=[...query.matchAll(/\b(PSA|BGS|CGC|ARS)\s*(\d+(?:\.\d+)?)/gi)];
  if(!claims.length||claims.some(c=>c[1].toUpperCase()!=="PSA")||new Set(claims.map(c=>c[2])).size!==1)return "";
  const grade=claims[0][2];return /^\d{1,2}(?:\.\d)?$/.test(grade)&&Number(grade)>0&&Number(grade)<=10?grade:"";
}
module.exports = { commerceIntent, catalogQuery, cardResearchQuery, researchGradeFilter, asksPriceHistory };
