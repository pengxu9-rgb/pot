"use strict";
// Interpret only bounded commerce actions. Catalog identity always comes from an explicit card choice.
const SUPPORTED = /https:\/\/(?:jp\.mercari\.com|(?:www\.)?ebay\.com|(?:www\.)?snkrdunk\.com)\/[^\s<>]+/gi;
const {catalogChatRequest}=require('./catalogChatRequest.cjs');
const {gradeRange}=require('./chatGrade.cjs');
function commerceIntent(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) return null;
  const original = value.normalize("NFKC").trim();
  // Complete card questions use the durable chat route. This never starts
  // seller/provider work or chooses a card from an earlier conversation.
  if(catalogChatRequest(original))return {kind:'catalog_request'};
  // A URL path is not a shopper instruction or a grade. Unsupported links
  // stay intact in ordinary chat; supported product links still use research.
  const urls = original.match(SUPPORTED) || [];
  const text = original.replace(SUPPORTED, ' ').trim();
  if (/https?:\/\/|www\./iu.test(text)) return null;
  const grades=[...text.matchAll(/\b(PSA|BGS|CGC|ARS|PGC)\s*(\d+(?:\.\d+)?)/gi)];
  if(grades.some(m=>m[1].toUpperCase()!=="PSA")||new Set(grades.map(m=>m[1].toUpperCase()+":"+m[2])).size>1)return null;
  // Free-form exclusions and competing grade requirements belong to the catalog agent.
  const instruction=text.replace(/\b(cert(?:ificate)?)\s+no\.?\s*(?=[:#-]?\s*\d)/gi,'$1 number ');
  if (/\b(?:not|no|except|avoid|exclude|without|never|instead|rather|don[’']t|do not)\b|不要|不是|排除|除外|ではない|말고|제외/i.test(instruction) || new Set([...text.matchAll(/\bPSA\s*(\d+(?:\.\d+)?)/gi)].map(m=>m[1])).size > 1 || gradeRange(text)) return null;
  const cert = text.match(/\b(?:PSA\s*(?:cert(?:ificate)?\s*(?:number|no\.?|#)?|lookup|check)|cert(?:ificate)?\s*(?:number|no\.?|#)?)\s*[:#-]?\s*(\d{1,20})\b/i);
  if (cert) return { kind: "psa", certificate_number: cert[1] };
  const variant = original.match(/^(?:choose|select|pick)\s+variant\s*#?(\d{1,2})[.!]?$/i);
  if (variant) return { kind: "variant", index: Number(variant[1]) - 1 };
  const select = original.match(/^(?:choose|select|pick)(?:\s+(?:offer|listing|option))?\s*#?(\d{1,2})[.!]?$/i);
  if (select) return { kind: "select", index: Number(select[1]) - 1 };
  if (/\b(?:quote|forward(?:er|ing)?|handoff|ship(?:ping)?)\b/i.test(text) && !urls.length && !/\b(?:find|search|research|offers|listings)\b/i.test(text)) {
    const country = /\b(?:hong kong|HK)\b/i.test(text) ? "HK" : /\b(?:united states|USA|US)\b/i.test(text) ? "US" : /\b(?:singapore|SG)\b/i.test(text) ? "SG" : /\b(?:south korea|korea|KR)\b/i.test(text) ? "KR" : /\b(?:japan|JP)\b/i.test(text) ? "JP" : /\b(?:united kingdom|UK|GB)\b/i.test(text) ? "GB" : null;
    const state = text.match(/\b(?:state|region)\s*[:=]?\s*([A-Za-z]{2})\b/i)?.[1]?.toUpperCase() || null;
    return { kind: "handoff", country, state };
  }
  if (urls.length || /\b(?:price|prices|pricing|offers?|listings?|buy|purchase|mercari|ebay|snkrdunk|refresh)\b|\bPSA\s*\d+/i.test(text)) return { kind: "research", text: original, product_urls: urls };
  return null;
}
function catalogLanguageQuery(text) {
  return String(text).normalize("NFKC").replace(/\bJapanese\b/gi,"ja").replace(/\bEnglish\b/gi,"en");
}
function catalogQuery(text) {
  return catalogLanguageQuery(text).replace(SUPPORTED, " ").replace(/\bPSA\s*\d+(?:\.\d+)?\b/gi, " ")
    .replace(/\b(?:please|can|could|would|you|me|my|find|search|research|show|recommend|suggest|compare|best|current|live|real|time|price|prices|pricing|offers?|sellers?|listings?|buy|purchase|mercari|ebay|snkrdunk|for|on|across|the|a|an|and|from)\b/gi, " ")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}
// The words a shopper wraps around a card when asking about its price ("what's the price history", "has it gone up
// lately?", "is 11100 yen a good deal?"). The catalog search needs every word to match, so they returned no card at
// all (live persona test, 2026-11-13). This query is only a second try after the full one matched nothing: some of
// these words also occur in card names (Team Up, Gust of Wind), and the full query keeps every one of them.
const CONTRACTIONS = /\b(?:what|it|that|i|how|there|who|here)['’](?:s|m|re|ll|d|ve)\b/gi;
const QUESTION_PHRASES = /\b(?:gone|go|going|went)\s+(?:up|down)(?:\s+or\s+(?:up|down))?\b|\b(?:price|prices|cost|value)\s+of\b|\bover\s+time\b|\bright\s+now\b|\bthese\s+days\b|\b(?:under|below|above|around|about|less\s+than|more\s+than)\s+(?=[¥$€£]|\d)/gi;
const QUESTION_WORDS = /\b(?:hi|hey|hello|thanks|thank|ok|okay|so|is|it|its|are|was|were|has|have|had|do|does|did|this|that|which|what|whats|how|much|should|lately|recently|history|historical|trend|trends|trending|cost|costs|worth|good|fair|deal|deals|cheap|cheaper|cheapest|expensive|lowest|highest|budget|looking|tell|know|want|need)\b/gi;
// An asking price or budget ("11100 yen", "¥30,000", "$300", "1万円").
const AMOUNTS = /(?:[¥$€£]\s*\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s*(?:yen|jpy|usd|hkd|dollars?|bucks)\b|\d[\d,]*(?:\.\d+)?\s*(?:万円|万|円))/gi;
// The same question in Japanese or Chinese ("…PSA10 の相場は？", "…多少钱").
const JA_ZH_PRICE_WORDS = /(?:の)?(?:値段|価格|相場)(?:は|って)?|(?:は|って)?いくら(?:ですか|でしょうか)?|(?:的)?(?:价格|价钱|多少钱)/gu;
function questionlessQuery(text) {
  return catalogQuery(String(text).replace(CONTRACTIONS, " ").replace(QUESTION_PHRASES, " ").replace(AMOUNTS, " ").replace(JA_ZH_PRICE_WORDS, " ")
    // "the 173/165 one": the shopper's pointer at a printing already named by its number.
    .replace(/(\d{1,3}\/[a-z0-9-]{1,32})\s+one\b/gi, "$1"))
    .replace(QUESTION_WORDS, " ")
    // Sentence punctuation only: "SV03.5", "Mr. Mime", "Mime Jr." and "173/165" keep their dot and slash.
    .replace(/[?!,;"“”]+/g, " ").replace(/(\p{L}{3,}|\d)\.(?=\s|$)/gu, "$1")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}
// Pot records no price history; a question about one gets the current listings and a plain note saying so.
function asksPriceHistory(text) {
  return typeof text === "string" && /\b(?:price\s+history|history|historical|trends?|trending|over\s+time|(?:gone|go|going|went)\s+(?:up|down)|risen|fallen|price\s+changes?)\b/i.test(text.normalize("NFKC"));
}
// The question must refer to the current card. Another named card or
// listing URL supplies a different subject. Asking about the history of one grade still gets
// the history limitation, without starting a new listing check.
function asksCurrentPriceHistory(value) {
  const text = value.normalize('NFKC').trim();
  if (asksPriceHistory(text)) return !/https?:\/\//iu.test(text) && !questionlessQuery(text);
  return /^(?:(?:这张|這張|呢張)(?:卡)?(?:的|嘅)?(?:价格|價格|價錢|价钱)(?:走势|走勢|趋势|趨勢)(?:如何|怎麼樣|怎么样|點樣)?|(?:このカード|これ)の(?:価格|値段|相場)(?:は|が)(?:上がった|下がった)(?:の|のですか|んですか)?)[?!。]*$/u.test(text);
}
function englishMarketCoordinates(card) {
  const release=String(card.set_name||card.set_code||"").normalize("NFKC").trim();
  const number=String(card.collector_number||"").normalize("NFKC").replace(/\d+/g,digits=>digits.replace(/^0+(?=\d)/,""));
  return {release, number};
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
module.exports = { commerceIntent, catalogLanguageQuery, catalogQuery, questionlessQuery, cardResearchQuery, englishMarketCoordinates, researchGradeFilter, asksPriceHistory, asksCurrentPriceHistory };
