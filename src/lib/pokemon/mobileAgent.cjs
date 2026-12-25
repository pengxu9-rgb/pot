"use strict";
const { commerceIntent, catalogLanguageQuery, catalogQuery, questionlessQuery, cardResearchQuery, researchGradeFilter, asksPriceHistory, asksCurrentPriceHistory } = require("./commerceChat.cjs");
const { catalogChatRequest } = require("./catalogChatRequest.cjs");
const requestRecord = require("./shopperRequest.cjs");
const { marksAltArt, askedFirst } = require("./rarityMark.cjs");
const { namesPrinting, namesOne, refines, narrow, aboutChoices, withoutGradeOrPrice, asksForCard, onlyTerms, rulesOut, asksNoLimit, corrected, putsRight, askedAgain, searchWords, finishFirst, readWords } = require("./cardWords.cjs");
function catalogSearchCommand(value){
  if(typeof value!=="string")return null;
  const text=value.normalize("NFKC").trim();
  // A fully specified vintage printing may have two editions. Show both choices.
  // Other questions retain their existing conversational interpretation.
  const title = text.replace(/^(?:please )?(?:find|show me|search for) +/i, "");
  if (/^(?:english|en) [\p{L}\p{M}’'‐-]+(?: +[\p{L}\p{M}’'‐-]+){0,5} (?:team rocket|base5) [0-9]{1,3}\/[0-9]{1,3}$/iu.test(title) &&
      !/\b(?:not|except|without|exclude|avoid|or|and|instead|price|offers?|buy|compare)\b/i.test(text))
    return {query:catalogLanguageQuery(title)};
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
// The saved preference's PSA grade (shopperRequest.cjs savedPsaGrade).
function nativePsaGrade(preferences){return requestRecord.savedPsaGrade(preferences);}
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
  // A check recorded before its grade was kept with it runs at the chat's grade.
  const grade=requestRecord.chatGrade(conversation.shopper_request,conversation.workspace?.result?.preferences);
  const legacyGrade=grade&&researchGradeFilter('PSA '+grade)===grade?grade:"";
  for(const message of [...conversation.messages].reverse()){
    if(message.local)continue; // A turn the page answered itself leaves the research as it was.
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
// The grade a seller check of cardId runs at: a card chosen from a printing choice keeps the grade asked with it, the
// card already being checked keeps its check's grade, and any other card is checked at the chat's grade.
function gradeForResearch({cardId,draft,currentCardId,researchCardId,currentGrade,preferences,restored=false,request=null}){
  if(draft?.cards.some(card=>card.card_id===cardId))return draft.grade;
  if(currentCardId===cardId&&(researchCardId===cardId||restored))return currentGrade;
  return requestRecord.chatGrade(request,preferences);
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
function previewScope({browsingBeta = false, readOnlyOffers = false, readOnlySources = [], shopifyEnabled = false, bnsSandboxPreview = false, bnsSandboxOrders = false} = {}) {
  if (readOnlyOffers) {
    const names = [...new Set([...readOnlySources, ...(shopifyEnabled ? ["shopify"] : [])].map(v => CHANNEL_NAMES[v] || v))];
    return `Private preview · Item prices from ${names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names.at(-1) : names[0] || "approved channels"} · ${bnsSandboxPreview && bnsSandboxOrders ? "Cross-border checkout via Buy&Ship" : bnsSandboxPreview ? "Delivery quotes via Buy&Ship" : "No quotes or orders yet"}`;
  }
  return browsingBeta ? "Seller offers and BNS quotes off · Orders and payments disabled" : "Orders and payments disabled";
}
// A check stopped or interrupted on the page keeps running on the server and leaves the conversation busy until it
// records its result. Re-read the conversation until it settles, a bounded number of times, instead of leaving the
// shopper on "still settling" until a manual refresh (live persona test, 2026-11-13). Reads are quota-exempt and
// never cancel anything. Returns the settled conversation, or null when it stayed busy, the page moved on, or three
// reads in a row failed (one failed read left the page waiting for good, review of 2026-12-25).
// 60 reads 1.5 s apart cover the 75 s a pending check may stay recorded (commerceHistory).
async function settleConversation({ read, isCurrent, sleep, intervalMs = 1500, attempts = 60 }) {
  let failed = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await sleep(intervalMs);
    if (!isCurrent()) return null;
    let value;
    try { value = await read(); failed = 0; } catch { if (++failed >= 3) return null; }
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
const PAGE_OUTDATED_TEXT = "Pot has changed since this page was opened. Reload the page, then try again.";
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
function recordsOwnTurn(before, text, {acceptedOnly = false} = {}) {
  const known = new Set((before?.messages || []).map(message => message.id)), sent = String(text).trim();
  return value => {
    if (before?.id && (value?.id !== before.id || !(value.version > before.version))) return false;
    return (value?.messages || []).some((message, i, messages) => {
      if (known.has(message.id) || message.role !== "user" || message.commerce || message.text !== sent) return false;
      const reply = messages[i + 1];
      return !!reply && !known.has(reply.id) && reply.role === "assistant" && !reply.commerce &&
        (reply.status === "accepted" || (!acceptedOnly && reply.status === "failed")) && !!reply.text?.trim();
    });
  };
}
// A research question that names the card already on screen by its collector number and nothing else ("is 11100 yen
// a good price for the 173/165?") is about that card. Every remaining word must be that card's own number, set code,
// language or name; a bare "the other one", a name alone or any other word goes to the catalog search instead.
// Pot keeps no price history of its own. Compare buying options does show recent sold prices where a source has them,
// so the note points there rather than saying no past prices exist (live persona rerun, 2026-11-26).
const PRICE_HISTORY_NOTE = priceHistoryNote();
const { typedPsaGrade, withoutPsaGrade, keptGrade, withdrawsGrade, gradeRange, otherGrade, staysGraded, NEGATION } = require("./chatGrade.cjs");
const { messageLanguage, chatLanguage, localize } = require("./replyLanguage.cjs");
// A message that only changes the grade ("PSA 9", "actually PSA 9 instead", "go with PSA 9", "改成PSA 9", "PSA9にして",
// "PSA 9 instead of 10"): the grade, or "". Anything that also names a card or asks something else is not only that.
const GRADE_ONLY = /^(?:(?:actually|ok(?:ay)?|then|now|please|instead|rather|make\s+it|switch\s+to|change\s+(?:it\s+)?to|show(?:\s+me)?|check|try|use|go\s+with|what\s+about|how\s+about|i\s+want|i'?d\s+like|just|only)[\s,]+)*(?:a\s+)?psa\s*([-−]?\d{1,2}(?:\.\d+)?)(?:[\s,]+(?:instead(?:\s+of\s+(?:psa\s*)?\d{1,2}(?:\.5)?)?|please|then|copies|copy|only|cards?|one|listings?|is\s+fine|is\s+ok(?:ay)?|works))*\s*[.!?]*$/iu;
const GRADE_ONLY_CJK = /^(?:改成|换成|換成|换|換|要|看|看看|只要|只看|那|就)?\s*psa\s*([-−]?\d{1,2}(?:\.\d+)?)\s*(?:的|吧|呢|就行|就好|的吧|で|に|にして|ください|がいい|のみ|だけ|でお願い(?:します)?)*\s*[。！？!?]*$/iu;
// Undefined means this was not a standalone grade request. An empty string means
// the shopper requested a grade outside the range or increments the filter supports.
function requestedStandaloneGrade(text) {
  const value = String(text ?? "").normalize("NFKC").trim();
  const match = GRADE_ONLY.exec(value) || GRADE_ONLY_CJK.exec(value);
  if (!match) return undefined;
  const grade = Number(match[1]);
  return /^(?:\d{1,2})(?:\.[05]0*)?$/u.test(match[1]) && grade >= 1 && grade <= 10 ? String(grade) : "";
}
function gradeOnlyChange(text) {
  return requestedStandaloneGrade(text) || "";
}
const INVALID_GRADE_NOTICE = "Choose a PSA grade from 1 to 10 in whole or half steps, such as PSA 8.5.";
const BUY_AND_ALERT_LIMITS = "Pot can't buy a card for you, take payment, track prices or send alerts.";
// Requests Pot cannot do yet: price alerts or tracking, and buying on the shopper's behalf. They get a plain answer
// instead of a catalog search: a search for "track this price" or "buy this one" matched unrelated card names
// (Treasure Tracker; Cottonee for "I to one") in the live persona test, 2026-11-26. Narrow on purpose: a card search
// ("I want to buy a PSA 10 Pikachu"), advice ("should I buy this?"), a sort ("order them by price"), shipment tracking,
// a pasted listing link and a "no orders" instruction are not these requests.
const ALERT_ASK = /\btrack(?:ing)?\s+(?:the\s+|this\s+|its\s+|that\s+|my\s+)?(?:prices?|it|this|that)\b(?!\s+down)|\bprice\s+(?:alerts?|tracking|tracker|watch)\b|\bkeep\s+track\s+of\s+(?:the\s+|its\s+)?prices?\b|(?<![a-z])(?:alert|notify)\s+me\b|\bset\s+(?:up\s+)?(?:an?\s+)?(?:price\s+)?alert\b|\bremind\s+me\s+(?:when|if)\b|\b(?:let\s+me\s+know|tell\s+me)\s+(?:when|if)\s+(?:it|the\s+price|prices?)\s+(?:drops?|falls?|goes\s+(?:down|below|under)|gets?\s+cheaper)\b|\bwhen\s+(?:it|the\s+price)\s+(?:drops?|falls?)\s+(?:below|under|to)\b|\bkeep\s+an\s+eye\s+on\s+(?:it|this|that|the\s+price)\b|\bwatch\s+(?:it|this|that)(?:\s+card)?\s+for\s+me\b|(?:降价|降價|降到|跌到|便宜了|便宜到)[^。！？]{0,12}(?:告诉|告訴|通知|提醒)|盯(?:一下|着|著|住)|(?:追踪|追蹤|跟踪|跟蹤|监控|監控)(?:一下)?(?:价格|價格|价钱|價錢|这张|這張)|(?:价格|價格)(?:追踪|追蹤|跟踪|跟蹤|监控|監控|提醒)|アラート|値下がり(?:したら|時)|安くなったら(?:教えて|通知|知らせて)|価格を?(?:追跡|ウォッチ)/iu;
const ALERT_TRIGGER = /[补補到][货貨]|(?:如果|一旦|一)有[货貨]|有[货貨](?:的?[时時]候|[时時就便再後后了]|嗰陣)|返[货貨]|重新上架|平咗|平啲|跌[價价咗]|降[价價]|[降跌涨漲升]到|便宜[了到]|[低高][于於过過]|跌[破穿]/u;
const NOTIFY_SHOPPER = /通知我|提醒我|話[俾畀]我知/u;
const BUY_ASK = /\b(?:buy|purchase)\s+(?:it|this|that|these|them|this\s+one|that\s+one)\s+for\s+me\b|\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:buy|purchase|order|get)\s+(?:it|this|that|these|them|this\s+one|that\s+one|one)\b|\bplease\s+(?:buy|purchase|order)\b|\bi\s+(?:want|would\s+like|'d\s+like)\s+to\s+(?:buy|purchase|order)\s+(?:it|this|that|these|them|this\s+one|that\s+one)\b|\bbuy\s+me\s+(?:it|this|that|one)\b|\bget\s+(?:it|this|that|this\s+one|that\s+one)\s+for\s+me\b|\b(?:buy|purchase|order)\s+(?:\S+\s+){0,3}for\s+me\b|\bplace\s+(?:an?\s+|the\s+|my\s+)?order\b|\b(?:go\s+to|proceed\s+to)\s+checkout\b|\badd\s+(?:it|this|that)\s+to\s+(?:my\s+)?cart\b|(?:帮我|幫我)(?:买|買|购买|購買|下单|下單|拍下)|(?:给我|給我)(?:买|買|下单|下單)|我要(?:买|買)(?:这|這|那|它)|代购|代購|これ(?:を)?(?:買いたい|購入したい|買います)|買って(?:ください|ほしい|くれ|もらえ)|注文して(?:ください|ほしい)?/iu;
// Advice and comparison questions about buying ("should I buy this?", "买这张划算吗") are questions, not purchases.
const BUY_QUESTION = /\b(?:should|worth|would\s+you\s+buy|is\s+it\s+(?:a\s+)?good)\b|划算|值得|值不值|吗|嗎|哪张|哪張|哪个|哪個|哪家|比较好|比較好|建议|建議|べき|お得/iu;
const PASTED_URL = /https?:\/\/|www\./iu;
// The full answers, where seller listings, Recent sales and Store checkout all show.
const UNSUPPORTED_TEXT = Object.freeze({alerts: unsupportedAnswer("alerts"), buying: unsupportedAnswer("buying"), buying_and_alerts: unsupportedAnswer("buying_and_alerts")});
// Where seller listings are off (catalog browsing only), the answers cannot point at them.
const UNSUPPORTED_TEXT_NO_LISTINGS = Object.freeze({
  buying_and_alerts: BUY_AND_ALERT_LIMITS,
  alerts: "Pot can't track prices or send alerts yet, and seller listings are off in this preview.",
  buying: "Pot can't buy a card for you yet, and seller listings are off in this preview. No orders or payments happen here.",
});
// Only use the selected printing when the shopper points to it and names no
// other card, price or seller. More specific questions keep their own scope.
// Walkthrough 9 (2026-12-09): after "Giratina V alt art Lost Origin", the shopper asked "Which one is the alt art?" and
// the catalog's generic refusal came back ("couldn't use … to narrow"). The card data names an alternate art only for
// English Sword & Shield VMAX secret rares (isAltArt). The answer says which cards shown those are, and otherwise says
// plainly that the data does not mark it: Giratina V 185/196 (full art) and 186/196 (alt art) both read "Ultra Rare".
const ALT_ART_WORDS = /\balt(?:ernate|ernative)?[\s-]*(?:full[\s-]*)?arts?\b/iu;
const ALT_ART_QUESTION = /^(?:(?:ok|so|and|but),?\s+)?(?:which|what|where|is\s+there|are\s+there|is\s+any|are\s+any)\b/iu;
const PLAIN_RARITY = /^(?:common|uncommon|rare|holo rare(?: .*)?|rare holo(?: .*)?|double rare|promo|none)$/iu;
const cardLabel = card => [card.name, card.collector_number].filter(Boolean).join(" ");
// Groups of cards of one rarity that may hold an alternate art the data doesn't mark. A rainbow or gold printing says
// what it is, so it is never one.
function unmarkedAltArts(cards) {
  const byRarity = new Map();
  for (const card of cards) if (!marksAltArt(card) && typeof card?.rarity === "string" && !PLAIN_RARITY.test(card.rarity.trim()) && !/(?:^|_)(?:rainbow|gold)(?:_|$)/u.test(String(card.variant || "")))
    byRarity.set(card.rarity.trim(), [...(byRarity.get(card.rarity.trim()) || []), card]);
  return [...byRarity].filter(([, items]) => items.length > 1);
}
function altArtAnswer(text, cards) {
  if (typeof text !== "string" || !Array.isArray(cards) || !cards.length) return null;
  const value = text.normalize("NFKC").trim();
  if (value.length > 80 || /\d/u.test(value) || !ALT_ART_WORDS.test(value) || !ALT_ART_QUESTION.test(value)) return null;
  const list = items => items.length < 3 ? items.join(" and ") : items.slice(0, -1).join(", ") + " and " + items.at(-1);
  const named = cards.filter(marksAltArt);
  const look = unmarkedAltArts(cards).map(([rarity, items]) => `${list(items.map(cardLabel))} are ${items.length === 2 ? "both" : "all"} listed as “${rarity}”`);
  const parts = [];
  if (named.length) parts.push(`The alternate art ${named.length === 1 ? "here is" : "cards here are"} ${list(named.map(cardLabel))}.`);
  if (look.length) parts.push(`Pot’s card data doesn’t mark which of ${named.length ? "the others" : "these"} is an alternate art: ${look.join("; ")}.`);
  else if (!named.length) parts.push("Pot’s card data doesn’t mark an alternate art among these cards.");
  parts.push("Compare the reference art on each card, or open Compare buying options: sellers’ titles often say “Alt Art”.");
  return parts.join(" ");
}

const BUYING_ADVICE = "For this printing, compare listings in the same grade and check the seller’s photos and description before deciding.";
function currentPrintingReminder(text) {
  return /^(?:(?:提醒我(?:一下)?[, ]*)?(?:这张|這張)(?:卡)?是(?:哪一版|哪个版本|哪個版本)|(?:呢張)(?:卡)?係邊(?:一)?版|(?:remind me[, ]+)?(?:which|what) (?:set|printing|version) (?:is this(?: card)?|this (?:is|was)(?: from)?)|このカードはどの版(?:ですか)?)[?!.。]*$/iu.test(text.normalize('NFKC').trim());
}
function buyingAdviceAboutCard(text) {
  return /^(?:should i buy (?:it|this|that)(?: (?:one|card))?|would you buy (?:it|this|that)(?: (?:one|card))?|is (?:it|this(?: card)?|that(?: card)?) worth buying|(?:这张|這張|呢張)(?:卡)?(?:值得买|值得買|抵買)(?:吗|嗎|呀)?|(?:これ|このカード)(?:を|は)?買うべき(?:ですか)?)[?？!.。]*$/iu.test(text.normalize('NFKC').trim());
}
function unsupportedAsk(text) {
  const raw = String(text ?? "").normalize("NFKC");
  // A pasted listing link is a product to check; a complete card question goes to the catalog as before.
  if (PASTED_URL.test(raw) || catalogChatRequest(raw)) return null;
  if (NEGATION.test(raw)) return null;
  const alerts = ALERT_ASK.test(raw) || raw.split(/[。！？!?;；\n]/u).some(part => ALERT_TRIGGER.test(part) && NOTIFY_SHOPPER.test(part));
  // A polite delegation can end in 嗎 or start with “would you”. Restrict
  // the exception to a complete request so it cannot swallow buying advice.
  const delegates = /^(?:would you (?:please )?(?:buy|purchase|order) (?:it|this|that)(?: one)? for me|(?:也)?(?:可[以否]|能不能|可不可以|可唔可以|能否|能)(?:請|请)?你?(?:帮我|幫我)(?:买|買)(?:这张|這張|那张|那張|呢張)(?:卡)?(?:吗|嗎)?)[?？!.。]*$/iu;
  const buyClauses = alerts ? raw.split(/\s+and\s+|[,，;；。!?！？]|並且|并且|同時|同时/iu) : [raw];
  const buying = buyClauses.some(part => BUY_ASK.test(part) && (delegates.test(part.trim()) || !BUY_QUESTION.test(part)));
  if (alerts && buying) return "buying_and_alerts";
  if (alerts) return "alerts";
  return buying ? "buying" : null;
}
// The answer to such a request. The page shows it beside the shopper's message; neither is sent or saved. It names
// only what this page shows: Recent sales needs the sold-price reference, Store checkout needs Shopify buying.
function unsupportedAnswer(kind, {listings = true, sold = true, buyingOptions = true, testQuotes = false} = {}) {
  if (listings && testQuotes && (kind === "buying" || kind === "buying_and_alerts")) {
    const quote = "Select an eligible SNKRDUNK or Mercari offer in seller listings to review a Buy&Ship test quote in Pot.";
    return kind === "buying" ? quote : quote + " Price alerts are unavailable.";
  }
  if (kind === "buying_and_alerts") {
    return listings ? BUY_AND_ALERT_LIMITS + " Compare buying options shows current seller asks." : BUY_AND_ALERT_LIMITS;
  }
  if (!listings) return UNSUPPORTED_TEXT_NO_LISTINGS[kind];
  if (kind === "alerts") return "Pot can't track prices or send alerts yet. To see where a card stands today, choose it and then Compare buying options: you'll see current seller asks" + (sold ? " and, where available, recent sold prices." : ".");
  return "Pot can't buy a card for you or take payment yet. To buy, open the listing on the seller's own page: in Compare buying options it's under Listing details & photos, Open original listing." +
    (buyingOptions ? " For a Shopify store, an offer marked Store checkout opens the store’s own checkout." : "");
}
function priceHistoryNote({listings = true, sold = true} = {}) {
  if (listings && sold) return "Open Recent sales in the seller listings. Choose the edition if prompted, then a grade to see its historical sale prices from PokeInvest where available.";
  return "Pot doesn't keep its own price history yet." + (listings ? " Compare buying options shows current seller asks." : "");
}
function gradeNotice(grade, listings = true) {
  return "I asked the catalog for the card without the grade: it lists card printings, not graded copies." +
    (listings ? " When you choose a card, Compare buying options looks for PSA " + grade + " copies." : "");
}
// The latest accepted answer in a chat showed at least one card.
function answerHasCards(conversation) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "assistant" && m.status === "accepted") return Array.isArray(m.cards) && m.cards.length > 0;
  }
  return false;
}
// A grade change with the card's seller listings on screen: they are checked again at that grade.
function gradeFilteredNotice(grade) {
  return "The seller listings for this card are now filtered to PSA " + grade + " claims.";
}
function gradeOnlyNotice(grade, {listings = true, started = false} = {}) {
  return "Got it: PSA " + grade + "." + (listings && started ? " When you choose a card, Compare buying options looks for PSA " + grade + " copies."
    : started ? " Seller listings are off in this preview." : " Which card or character are you looking for?");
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
  return typeof message === "string" && /still settling|whether your last check has finished/.test(message) ? "" : message;
}
// What a short answer about the cards on the page means ("alt art", "which one is the SAR?", "the second one", "第一张"):
// the cards to leave there, best match first (null: all of them, as they are), and what Pot says beside them. Null when
// the message says anything more. whole: these are all the cards the question found.
function pickChoice(value, cards, {whole = true} = {}) {
  const about = Array.isArray(cards) && cards.length ? aboutChoices(value) : null;
  if (!about) return null;
  if (about.place !== undefined) {
    if (about.bare && (cards.length < about.place || cards.some(card => Number(String(card.collector_number).split("/")[0]) === about.place))) return null;
    const card = cards.at(about.place > 0 ? about.place - 1 : about.place);
    return card ? {cards: [card], said: "", place: true} : {cards: null, said: NOT_AMONG_SHOWN};
  }
  const {looks, words, plain} = about, meant = plain ? cards : whole ? narrow(cards, words) : [];
  if (!meant.length) return null; // its language, set or number is another card's: the search answers that
  const found = meant.map(card => ({card, how: looks.carried(card)})).filter(({how}) => how > 0).sort((a, b) => b.how - a.how).map(({card}) => card);
  if (!found.length) return {cards: plain ? null : meant, said: `None of these cards is marked “${looks.said.join(" ")}” in Pot’s card data.`};
  const unsure = looks.altArt ? unmarkedAltArts(meant).flatMap(([, items]) => items).map(cardLabel) : [];
  return {cards: found, said: unsure.length ? `Pot’s card data doesn’t say whether these are alternate arts too: ${[...new Set(unsure)].join(", ")}.` : ""};
}
// The chat's latest question to the catalog agent and the cards its answer showed, or null. A reply that only narrowed
// it ("Japanese") is read with the question it answered.
function lastCatalogTurn(messages) {
  const turns = (messages || []).filter(m => !m.commerce && !m.local);
  const at = turns.findLastIndex(m => m.role === "assistant" && m.status === "accepted");
  if (at < 1 || turns[at - 1].role !== "user") return null;
  const asked = turns.slice(0, at).filter(m => m.role === "user").map(m => m.text), said = [];
  do said.unshift(asked.pop()); while (asked.length && refines(said[0]));
  return {text: said.join(", "), cards: turns[at].cards || []};
}
// The cards of a search in the order to show: the shopper's words first (rarityMark.cjs), the finish they named above all.
const hasNumber = (card, n) => String(card.collector_number).split("/")[0].replace(/^0+/u, "") === String(Number(n));
const inAskedOrder = (cards, text, hint) => {
  const ordered = finishFirst(askedFirst(cards, text), readWords(text));
  return hint ? [...ordered.filter(card => hasNumber(card, hint)), ...ordered.filter(card => !hasNumber(card, hint))] : ordered;
};
const ONLY_JA_EN = "Pot’s catalog has Japanese and English cards only.";
const asksForeign = text => readWords(text).foreign;
const NOT_LEFT_OUT = "Pot’s search can’t leave cards out, so some of these may be ones you didn’t want.";
// "no limit": a typed limit guards an order too, so only another limit or the saved preferences change it (shopperRequest.cjs).
const limitHolds = (typed, saved) => typed ? `Your ${money(typed.minor, typed.currency)} price limit still holds in this chat. A new one, such as “under $500”, replaces it.`
  : saved ? `Your saved price limit of ${money(saved.minor, saved.currency)} still holds. You can change it in Shopping preferences.` : "Got it: no price limit is set.";
const LIMIT_KEPT = "Got it. Compare buying options uses that price limit.";
const ANY_GRADE = "Got it: no PSA grade. Compare buying options shows listings of every grade.";
const NOT_AMONG_SHOWN = "None of the cards shown match that. Choose one of them, or type the card’s name and number.";
// The search looked at every card with that number, in every set.
const NOT_IN_CATALOG = "I couldn’t find that card in Pot’s catalog. Check the name and the number printed at the bottom of the card.";
module.exports = { staysGraded, asksNoLimit, corrected, putsRight, askedAgain, limitHolds, rulesOut, NOT_LEFT_OUT, inAskedOrder, hasNumber, asksForCard, onlyTerms, searchWords, asksForeign, otherGrade, ONLY_JA_EN, LIMIT_KEPT, ANY_GRADE, pickChoice, withoutGradeOrPrice, lastCatalogTurn, namesPrinting, namesOne, refines, narrow, NOT_AMONG_SHOWN, NOT_IN_CATALOG, gradeFilteredNotice, altArtAnswer, answerHasCards, messageLanguage, chatLanguage, localize, typedPsaGrade, withoutPsaGrade, keptGrade, INVALID_GRADE_NOTICE, requestedStandaloneGrade, gradeOnlyChange, unsupportedAsk, unsupportedAnswer, priceHistoryNote, BUYING_ADVICE, buyingAdviceAboutCard, currentPrintingReminder, withdrawsGrade, gradeRange, UNSUPPORTED_TEXT, UNSUPPORTED_TEXT_NO_LISTINGS, gradeNotice, gradeOnlyNotice, relaxedNamesPrinting, boundedTurn, recordsOwnTurn, abortableSleep, TURN_TIMEOUT_TEXT, TURN_NOT_RECORDED_TEXT, PAGE_OUTDATED_TEXT, clearSettling, settleConversation, refersToCard, asksPriceHistory, asksCurrentPriceHistory, questionlessQuery, PRICE_HISTORY_NOTE, WELCOME_RESEARCH, previewScope, researchResumeContext, researchShortcutCard, catalogSearchCommand, savedBudget, hasBudget, budgetFormDraft, budgetMinorFromDraft, nativePsaGrade, requestedResearchGrade, gradeForResearch, urlsForResearch, mutationReady, visibleOffers, money, selectionRequest, sameEvidence, commerceIntent, catalogQuery, cardResearchQuery };
