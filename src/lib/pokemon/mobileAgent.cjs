"use strict";
const { commerceIntent, catalogQuery, questionlessQuery, cardResearchQuery, researchGradeFilter, asksPriceHistory } = require("./commerceChat.cjs");
function catalogSearchCommand(value){
  if(typeof value!=="string")return null;
  const text=value.normalize("NFKC").trim();
  if(!/^search catalog(?:\s|$)/i.test(text))return null;
  const help="Use Search catalog, then the card name, ja or en, set code and catalog number. Example: Search catalog Latias ja CP2 018/027.";
  const query=text.replace(/^search catalog\s*/i,"");
  // This explicit lookup cannot reinterpret marketplace, payment or exclusion
  // requests as catalog identity. Ordinary chat keeps its existing route.
  if(!query||query.length>200||/[\r\n<>\\]|https?:|www\./i.test(query)||/\b(?:PSA|BGS|CGC|ARS)\s*\d/i.test(query)||
    /\b(?:offers?|listings?|buy|purchase|checkout|pay|payments?|quote|shipping|handoff|PSA|BGS|CGC|ARS|not|except|exclude|without|avoid)\b|不要|不是|排除|除外|ではない|말고|제외/i.test(query))return{error:help};
  const match=query.match(/^(.+?)\s+(ja|en)\s+([a-z0-9.\-]{1,32})\s+(\d{1,3}\/[a-z0-9\-]{1,32})$/i);
  if(!match||!/[\p{L}]/u.test(match[1])||!/^[\p{L}\p{M}\p{N} '’.,():&+!・◇\-]+$/u.test(match[1]))return{error:help};
  // These are literal catalog titles, not a request to place an order.
  if(/\border\b/i.test(match[1])&&!/^(?:Order Pad|Boxed Order)$/i.test(match[1]))return{error:help};
  return{query:[match[1].trim(),match[2].toLowerCase(),match[3].toUpperCase(),match[4].toUpperCase()].join(" ")};
}
function mutationReady({ready,pending=false,conversationBusy=false,bookmarkUnverified=false}){
  return ready===true&&!pending&&!conversationBusy&&!bookmarkUnverified;
}
function savedBudget(preferences){
  return {budget:Number.isSafeInteger(preferences?.budget_minor)&&preferences.budget_minor>0&&preferences.budget_minor<=1e12?preferences.budget_minor:null,
    currency:typeof preferences?.currency==='string'&&/^[A-Z]{3}$/.test(preferences.currency)?preferences.currency:null};
}
function hasBudget(budget,currency){return Number.isSafeInteger(budget)&&budget>0&&budget<=1e12&&typeof currency==='string'&&/^[A-Z]{3}$/.test(currency);}
function budgetFormDraft(budget,currency){
  const complete=hasBudget(budget,currency),digits=complete?new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits:0;
  const raw=complete?String(budget).padStart(digits+1,'0'):'';
  return {amount:complete?(digits?`${raw.slice(0,-digits)}.${raw.slice(-digits)}`.replace(/\.?0+$/,''):raw):'',currency:typeof currency==='string'&&/^[A-Z]{3}$/.test(currency)?currency:''};
}
function budgetMinorFromDraft(text,currency){
  if(typeof text!=='string'||text.length>64||typeof currency!=='string'||!/^[A-Z]{3}$/.test(currency))return null;
  const match=text.trim().match(/^(\d*)(?:\.(\d*))?$/);if(!match||!((match[1]||'')+(match[2]||'')))return null;
  const digits=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits,fraction=match[2]||'';
  // Additional zeroes are exact; never round away a nonzero minor-unit fraction.
  if(/[1-9]/.test(fraction.slice(digits)))return null;
  const minor=BigInt(match[1]||'0')*10n**BigInt(digits)+BigInt(fraction.slice(0,digits).padEnd(digits,'0')||'0');
  return minor>0n&&minor<=1000000000000n?Number(minor):null;
}
function nativePsaGrade(preferences){return preferences?.grade_company==='PSA'&&typeof preferences.grade_value==='string'?preferences.grade_value:'';}
function requestedResearchGrade(text,preferences){return text.normalize('NFKC').match(/\bPSA\s*(\d+(?:\.\d+)?)\b/i)?.[1]??nativePsaGrade(preferences);}
function researchShortcutCard({activeCard,researchCardId,draft,message,targetId,workspace}){
  if(workspace&&(workspace.needs_reconfirmation||workspace.busy||!workspace.result))return null;
  // A newer unresolved/ambiguous draft must never borrow an older chat card.
  if(draft)return Array.isArray(draft.cards)&&draft.cards.length===1?draft.cards[0]:null;
  const result=workspace?.result;
  if(!result||!Array.isArray(result.candidate_cards)||message?.role!=='assistant'||message.status!=='accepted'||message.commerce||
      !Number.isInteger(workspace.version)||message.workspaceVersion!==workspace.version||
      typeof result.catalog_revision!=='string'||!/^[a-f0-9]{64}$/.test(result.catalog_revision)||message.catalogRevision!==result.catalog_revision||!Array.isArray(message.cards))return null;
  const current=result.candidate_cards.filter(c=>message.cards.some(v=>v.card_id===c.card_id));
  if(targetId)return current.find(c=>c.card_id===targetId)||null;
  if(result.candidate_cards.length===1)return current[0]||null;
  return activeCard&&researchCardId===activeCard.card_id?current.find(c=>c.card_id===activeCard.card_id)||null:null;
}
// Resume a catalog research anchor only. Nothing here restores seller data,
// selection handles, URLs, certificate results or purchase authority.
function researchResumeContext(conversation){
  if(!conversation||conversation.busy||conversation.requiresRestart||!Array.isArray(conversation.messages))return null;
  const validId=id=>typeof id==="string"&&id.length<=240&&/^[a-z]{2}:[^:\s/\\?#]{1,80}:[A-Za-z0-9/._-]{1,80}:[^:\s/\\?#]{1,80}$/.test(id);
  const grade=nativePsaGrade(conversation.workspace?.result?.preferences);
  const legacyGrade=grade&&researchGradeFilter('PSA '+grade)===grade?grade:"";
  for(const message of [...conversation.messages].reverse()){
    if(!message.commerce)break; // A newer catalog turn invalidates earlier research intent.
    const c=message.commerce;if(c.operation!=="research")continue;
    if(message.role!=="assistant"||!["accepted","failed"].includes(message.status)||c.schema!=="pokemon.chat-commerce-summary.v1"||c.actor!=="user_action"||c.requires_refresh!==true||!["researched","failed","interrupted"].includes(c.status)||!validId(c.card_id))return null;
    const resume=conversation.research_resume;
    if(resume!==undefined&&(resume?.event_id!==message.id||resume.card_id!==c.card_id||typeof resume.grade_filter!=="string"||resume.grade_filter!==""&&researchGradeFilter('PSA '+resume.grade_filter)!==resume.grade_filter))return null;
    return {cardId:c.card_id,grade:resume?.grade_filter??legacyGrade};
  }
  const w=conversation.workspace,t=conversation.target;
  return !w?.busy&&w?.needs_reconfirmation===false&&t?.transaction_ready===false&&validId(t.card_id)&&w.saved_decision?.card_id===t.card_id&&w.result?.selected_catalog_target?.card_id===t.card_id?{cardId:t.card_id,grade:legacyGrade}:null;
}
function gradeForResearch({cardId,draft,currentCardId,researchCardId,currentGrade,preferences,restored=false,typedGrade=""}){
  if(draft?.cards.some(card=>card.card_id===cardId))return draft.grade;
  if(currentCardId===cardId&&(researchCardId===cardId||restored))return currentGrade;
  // A grade the shopper typed in this chat is newer than the saved preference.
  return typedGrade||nativePsaGrade(preferences);
}
function urlsForResearch({cardId,explicit,draft,active}){
  if(Array.isArray(explicit))return [...explicit];
  if(draft?.cards.some(card=>card.card_id===cardId))return [...(draft.product_urls||[])];
  return active?.cardId===cardId?[...active.urls]:[];
}
function visibleOffers(offers, grade, currency) {
  return offers.filter(o => o.scope === "listing" && (o.currency || "unreported") === currency &&
    (o.price_minor === null || Number.isSafeInteger(o.price_minor) && o.price_minor >= 0) &&
    (!grade || o.grade?.company?.toUpperCase() === "PSA" && o.grade.value === grade || o.grade?.review_required===true || o.grade?.review_reasons?.length>0));
}
function money(amount, currency) {
  if (!Number.isSafeInteger(amount) || !currency) return "Price unavailable";
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency });
  return format.format(amount / 10 ** format.resolvedOptions().maximumFractionDigits);
}
function selectionRequest(cardId, offer) {
  return { card_id: cardId, offer_id: offer.offer_id, expected_observed_at: offer.observed_at,
    expected_price_minor: offer.price_minor, currency: offer.currency };
}
function sameEvidence(a, b) {
  return a.url === b.url && a.source === b.source && a.price_minor === b.price_minor &&
    a.currency === b.currency && a.grade?.company === b.grade?.company && a.grade?.value === b.grade?.value;
}
// The first-screen research example must resolve to a catalog printing and
// return listings on every connected channel. Verified live 2026-11-01; re-run
// it on staging before each release (README, "Release smoke").
const WELCOME_RESEARCH = Object.freeze({label:"Find Charizard ex 349/190 PSA 10 listings", text:"Find Charizard ex SV4a 349/190 PSA 10 offers"});
const CHANNEL_NAMES = {snkrdunk:"SNKRDUNK", mercari:"Mercari", ebay:"eBay", ebay_us:"eBay", shopify:"Shopify stores"};
// The one capability statement on the page. Keep every other surface free of scope claims.
function previewScope({browsingBeta = false, readOnlyOffers = false, readOnlySources = [], shopifyEnabled = false, bnsSandboxPreview = false} = {}) {
  if (readOnlyOffers) {
    const names = [...new Set([...readOnlySources, ...(shopifyEnabled ? ["shopify"] : [])].map(v => CHANNEL_NAMES[v] || v))];
    return `Private preview · Item prices from ${names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names.at(-1) : names[0] || "approved channels"} · ${bnsSandboxPreview ? "Buy&Ship sandbox test quotes · No orders or payments" : "No quotes or orders yet"}`;
  }
  return browsingBeta ? "Seller offers and BNS quotes off · Orders and payments disabled" : "Orders and payments disabled";
}
// A check stopped or interrupted on the page keeps running on the server and leaves the conversation busy until it
// records its result. Re-read the conversation until it settles, a bounded number of times, instead of leaving the
// shopper on "still settling" until a manual refresh (live persona test, 2026-11-13). Reads are quota-exempt and
// never cancel anything. Returns the settled conversation, or null when it stayed busy, the page moved on, or a read
// failed.
// 60 reads 1.5 s apart cover the 75 s a pending check may stay recorded (commerceHistory).
async function settleConversation({ read, isCurrent, sleep, intervalMs = 1500, attempts = 60 }) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    await sleep(intervalMs);
    if (!isCurrent()) return null;
    let value;
    try { value = await read(); } catch { return null; }
    if (!isCurrent()) return null;
    if (value && !value.busy) return value;
  }
  return null;
}
// A chat turn's reply can be complete at both Pot servers and still never reach the page: on 2026-11-17 chat-send
// answered 200 in 4.1 s at the entry and app services, and the page stayed "thinking" for minutes with no further
// request, until a reload showed the recorded answer. The page then waited on that one fetch with no limit. The server
// records a turn before it answers, and a chat read waits on the server behind the running turn, so a read sent while
// the reply is outstanding returns the recorded answer. Wait for the reply; after recoverAfterMs, also read the chat
// until it shows a newer, settled version that `accept` confirms is this turn's own (another tab can write the same
// chat, and a rejected send writes nothing); end the wait at deadlineMs either way (the app proxy ends a turn by 42 s,
// about 50 s with the beta quota admission). The reply's own error ends the turn; a recovery read's error does not.
const TURN_TIMEOUT_TEXT = "This reply is taking too long to arrive. Refresh the conversation to see it.";
const TURN_NOT_RECORDED_TEXT = "Your message did not reach Pot. Send it again.";
function abortableSleep(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const done = () => { signal?.removeEventListener("abort", stop); resolve(); };
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(done, milliseconds);
    signal?.addEventListener("abort", stop, { once: true });
  });
}
async function boundedTurn({ send, read = null, sinceVersion = 0, accept = () => true, signal, sleep = abortableSleep,
  recoverAfterMs = 12000, intervalMs = 3000, readLimitMs = 10000, deadlineMs = 60000 }) {
  if (signal?.aborted) throw signal.reason;
  const own = new AbortController(), relay = () => own.abort(signal.reason);
  signal?.addEventListener("abort", relay, { once: true });
  try {
    const reply = Promise.resolve().then(() => send(own.signal));
    // The limit is its own timer: a recovery read that stalls too cannot extend it.
    const deadline = sleep(deadlineMs, own.signal).then(() => {
      throw Object.assign(new Error(TURN_TIMEOUT_TEXT), { code: "catalog_timeout" });
    });
    const recovered = !read ? new Promise(() => {}) : (async () => {
      await sleep(recoverAfterMs, own.signal);
      for (;;) {
        // Each read has its own limit: one read that stalls too must not stop the polling.
        const one = new AbortController(), stop = () => one.abort(own.signal.reason);
        own.signal.addEventListener("abort", stop, { once: true });
        sleep(readLimitMs, one.signal).then(() => one.abort(), () => {});
        try {
          const value = await read(one.signal);
          if (value && !value.busy && value.version > sinceVersion && accept(value)) return value;
        } catch (error) { if (own.signal.aborted) throw error; }
        finally { one.abort(); own.signal.removeEventListener("abort", stop); }
        await sleep(intervalMs, own.signal);
      }
    })();
    // The losers are cancelled below; never leave their rejections unhandled.
    for (const p of [reply, deadline, recovered]) p.catch(() => {});
    return await Promise.race([reply, recovered, deadline]);
  } finally {
    own.abort();
    signal?.removeEventListener("abort", relay);
  }
}
// A recovered chat is this turn's own only if it holds, after the messages the page already had, the user message the
// page sent (the server stores it trimmed) followed by an answer. A failed answer is shown as the normal reply would be.
function recordsOwnTurn(before, text) {
  const known = new Set((before?.messages || []).map(message => message.id)), sent = String(text).trim();
  return value => {
    const fresh = (value?.messages || []).filter(message => !known.has(message.id));
    const own = fresh.findIndex(message => message.role === "user" && !message.commerce && message.text === sent);
    return own >= 0 && fresh.slice(own + 1).some(message => message.role === "assistant");
  };
}
// A research question that names the card already on screen by its collector number and nothing else ("is 11100 yen
// a good price for the 173/165?") is about that card. Every remaining word must be that card's own number, set code,
// language or name; a bare "the other one", a name alone or any other word goes to the catalog search instead.
const PRICE_HISTORY_NOTE = "Pot doesn't record price history yet. Current seller listings are the closest guide.";
// A PSA grade typed in a chat message ("PSA 9", "psa10", "推荐psa10的皮卡丘"). Latin-letter lookarounds, not \b, so a
// grade written against CJK text is still found. Only PSA: it is the one scale seller listings are compared on here.
const TYPED_GRADE = /(?<![a-z])psa\s*(\d{1,2}(?:\.5)?)(?![\d.])/giu;
function typedPsaGrade(text) {
  const grades = [...String(text ?? "").normalize("NFKC").matchAll(TYPED_GRADE)].map(m => m[1]);
  // Two different grades ("PSA 9 or 10") are a choice the shopper still has to make: none is applied.
  return grades.length && new Set(grades).size === 1 && Number(grades[0]) >= 1 && Number(grades[0]) <= 10 ? grades[0] : "";
}
// The message without its PSA grade, for the catalog agent: the catalog lists card printings, not graded copies, and
// stops at a grade it cannot verify. The grade is kept by Pot for the seller-listing check instead.
function withoutPsaGrade(text) {
  return String(text ?? "").normalize("NFKC").replace(TYPED_GRADE, " ").replace(/\s+([,，、.。!?！？])/gu, "$1")
    // No space is left between Chinese or Japanese characters where the grade was ("以内的PSA 9日版" → "以内的日版").
    .replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu, "")
    .replace(/\s+/g, " ").replace(/^[\s,，、]+|[\s,，、]+$/gu, "").trim();
}
// A message that only changes the grade ("PSA 9", "actually PSA 9 instead", "改成PSA 9", "PSA9にして"): the grade,
// or "". Anything that also names a card or asks something else is not only a grade change.
const GRADE_ONLY = /^(?:(?:actually|ok(?:ay)?|then|now|please|instead|rather|make\s+it|switch\s+to|change\s+(?:it\s+)?to|show(?:\s+me)?|try|what\s+about|how\s+about|i\s+want|i'?d\s+like|just|only)[\s,]+)*(?:a\s+)?psa\s*(\d{1,2}(?:\.5)?)(?:[\s,]+(?:instead|please|then|copies|copy|only|cards?|one|listings?))*\s*[.!?]*$/iu;
const GRADE_ONLY_CJK = /^(?:改成|换成|换|要|看|看看|只要|那)?\s*psa\s*(\d{1,2}(?:\.5)?)\s*(?:的|吧|呢|で|に|にして|ください|がいい)?\s*[。！？!?]*$/iu;
function gradeOnlyChange(text) {
  const value = String(text ?? "").normalize("NFKC").trim(), grade = (GRADE_ONLY.exec(value) || GRADE_ONLY_CJK.exec(value))?.[1];
  return grade && Number(grade) >= 1 && Number(grade) <= 10 ? grade : "";
}
// Requests Pot cannot do yet: price alerts or tracking, and buying on the shopper's behalf. They get a plain answer
// instead of a catalog search: a search for "track this price" or "buy this one" matched unrelated card names
// (Treasure Tracker; Cottonee for "I to one") in the live persona test, 2026-11-26. "I want to buy a PSA 10 Pikachu"
// names a card to find and is not one of these: buying is matched only with a pointer at a card ("this", "it") or
// "for me".
const ALERT_ASK = /(?<![a-z])(?:track(?:ing)?|alerts?|notify|notifications?|remind(?:er)?|watch\s*list)(?![a-z])|\blet\s+me\s+know\s+when\b|\bwhen\s+(?:it|the\s+price|prices?)\s+(?:drops?|falls?|goes\s+(?:down|below|under))\b|提醒|通知|盯(?:一下|着|住)|追踪|跟踪|监控|アラート|お知らせ|値下がり(?:したら|時)|追跡|ウォッチ/iu;
const BUY_ASK = /\b(?:buy|purchase|order)\s+(?:it|this|that|these|them|this\s+one|that\s+one)\b|\b(?:buy|purchase|order)\s+(?:\S+\s+){0,4}for\s+me\b|\bplace\s+(?:an?\s+|the\s+|my\s+)?order\b|\bcheck\s*out\b|\bbuy\s+now\b|\badd\s+(?:it|this|that)\s+to\s+(?:my\s+)?cart\b|帮我(?:买|购买|下单)|我要买(?:这|那|它)|买(?:这|那)(?:张|个|一张)|下单|これ(?:を)?(?:買|購入)|買って|注文して/iu;
const UNSUPPORTED_TEXT = Object.freeze({
  alerts: "Pot can't track prices or send alerts yet. To see where a card stands today, choose it and then Find seller listings: you'll see current seller asks and, where available, recent sold prices.",
  buying: "Pot can't buy a card for you yet, and no orders or payments happen here. Under Find seller listings, each listing links to the seller's own page, where you can buy it yourself.",
});
function unsupportedAsk(text) {
  const value = String(text ?? "").normalize("NFKC");
  return ALERT_ASK.test(value) ? "alerts" : BUY_ASK.test(value) ? "buying" : null;
}
// The answer shown for such a request, naming what was asked: the message is not sent anywhere, so it is not in the chat.
function unsupportedNotice(kind, text) {
  const asked = Array.from(String(text ?? "").trim()).slice(0, 80).join("");
  return "“" + asked + "”: " + UNSUPPORTED_TEXT[kind];
}
function gradeNotice(grade) {
  return "I asked the catalog for the card without the grade: it lists card printings, not graded copies. When you choose a card, Find seller listings looks for PSA " + grade + " copies.";
}
// A catalog search that matched nothing in full is tried once more without the question's own words. That second try
// is used only when it still names a printing by its collector number ("173/165"): without one, it matched any card
// sharing a leftover word, so the question goes to the catalog agent instead.
function relaxedNamesPrinting(query) {
  return /\d{1,3}\s*\/\s*[a-z0-9-]{1,32}/iu.test(String(query ?? ""));
}
function refersToCard(query, card) {
  if (!card || typeof query !== "string") return false;
  const own = new Set([card.collector_number, card.set_code, card.language, ...String(card.name || "").split(/\s+/)]
    .filter(Boolean).map((t) => String(t).normalize("NFKC").toLowerCase()));
  const words = query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const number = String(card.collector_number || "").normalize("NFKC").toLowerCase();
  return !!number && words.includes(number) && words.every((w) => own.has(w));
}
// When the conversation settles, only the "still settling" message goes; any other error stays for the shopper.
function clearSettling(message) {
  return typeof message === "string" && /still settling/.test(message) ? "" : message;
}
module.exports = { typedPsaGrade, withoutPsaGrade, gradeOnlyChange, unsupportedAsk, unsupportedNotice, UNSUPPORTED_TEXT, gradeNotice, relaxedNamesPrinting, boundedTurn, recordsOwnTurn, abortableSleep, TURN_TIMEOUT_TEXT, TURN_NOT_RECORDED_TEXT, clearSettling, settleConversation, refersToCard, asksPriceHistory, questionlessQuery, PRICE_HISTORY_NOTE, WELCOME_RESEARCH, previewScope, researchResumeContext, researchShortcutCard, catalogSearchCommand, savedBudget, hasBudget, budgetFormDraft, budgetMinorFromDraft, nativePsaGrade, requestedResearchGrade, gradeForResearch, urlsForResearch, mutationReady, visibleOffers, money, selectionRequest, sameEvidence, commerceIntent, catalogQuery, cardResearchQuery };
