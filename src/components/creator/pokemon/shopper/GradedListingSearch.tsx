"use client";

import {useCallback, useEffect, useRef, useState} from "react";
import {flushSync} from "react-dom";

export type GradedIntent = {
  language:"ja"|"en"; grader:"PSA"; grade:string; currency:"USD";
  priceMinor:number; comparison:"lt"|"lte"; priceBasis:"item_ask";
};
type Filters = Pick<GradedIntent,"language"|"grader"|"grade"|"currency"> & {maxPriceExclusiveMinor:number};
type Offer = Pick<GradedIntent,"language"|"grader"|"grade"|"currency"> & {title:string; priceMinor:number; url:string;photoUrls?:string[]};
type Result = {offers:Offer[]; observedAt:string; checked:number; pageSize:number; nextOffset:number|null; pageStatus:PageStatus};
type PageStatus = "more"|"end"|"limit"|"unknown";
export type ListingTurn = {question:string; intent:GradedIntent; ebayOnly:boolean; offset:number} & (
  {status:"searching"|"expired"} | {status:"skipped";message:string} | {status:"error"; message:string; retry:boolean} | {status:"done"; result:Result}
);
const {parseBroadShoppingIntent,refineBroadShoppingIntent}: {parseBroadShoppingIntent:(value:string)=>GradedIntent|null; refineBroadShoppingIntent:(value:string,previous:GradedIntent)=>GradedIntent|null} = require("@/lib/pokemon/broadShoppingIntent.cjs");
const {ebayRetryNotice} = require("@/lib/pokemon/ebayRetryNotice.cjs");
const {listingPhotoUrl} = require("@/lib/pokemon/listingEvidence.cjs");
export const language = (intent:GradedIntent) => intent.language === "ja" ? "Japanese" : "English";
const freshness = 5 * 60_000;
const itemLink = /^https:\/\/www\.ebay\.com\/itm\/[0-9]{8,20}$/;

function parseResult(payload:unknown, filters:Filters,offset:number):Result|null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as {mode?:string; filters?:Filters; coverage?:{source:string; exhaustive:boolean; maxListings:number; checkedListings:number; offset:number; nextOffset:number|null; pageStatus:PageStatus}; offers?:Offer[]; observedAt?:string};
  const coverage = data.coverage;
  if (data.mode !== "live" || !data.filters || Object.entries(filters).some(([key,v]) => data.filters?.[key as keyof Filters] !== v) ||
      !coverage || coverage.source !== "ebay_us" || coverage.exhaustive !== false || !Number.isInteger(coverage.maxListings) || coverage.maxListings < 1 || coverage.maxListings > 10 ||
      !Number.isSafeInteger(coverage.checkedListings) || coverage.checkedListings < 0 || coverage.checkedListings > coverage.maxListings ||
      !Array.isArray(data.offers) || data.offers.length > coverage.checkedListings || typeof data.observedAt !== "string") return null;
  if (coverage.offset !== offset || offset % coverage.maxListings !== 0 || offset + coverage.maxListings > 10000 || !["more","end","limit","unknown"].includes(coverage.pageStatus)) return null;
  if (coverage.pageStatus === "more" ? coverage.nextOffset !== offset + coverage.maxListings || coverage.nextOffset + coverage.maxListings > 10000 : coverage.nextOffset !== null) return null;
  const observed = Date.parse(data.observedAt);
  if (!Number.isFinite(observed) || observed > Date.now() + 30_000) return null;
  if (!data.offers.every(o => o && o.language === filters.language && o.grade === filters.grade &&
      o.grader === filters.grader && o.currency === "USD" && typeof o.title === "string" && o.title.trim().length > 0 &&
      typeof o.url === "string" && itemLink.test(o.url) && Number.isSafeInteger(o.priceMinor) && o.priceMinor > 0 &&
      o.priceMinor < filters.maxPriceExclusiveMinor && (o.photoUrls === undefined || Array.isArray(o.photoUrls) && o.photoUrls.length <= 8 &&
        o.photoUrls.every(url => listingPhotoUrl(url,"ebay_us")))) || new Set(data.offers.map(o=>o.url)).size !== data.offers.length) return null;
  // Five minutes by the shopper's own clock, which may be behind: never counted from a moment still to come.
  return {offers:[...data.offers].sort((a,b)=>a.priceMinor-b.priceMinor),observedAt:new Date(Math.min(observed,Date.now())).toISOString(),checked:coverage.checkedListings,pageSize:coverage.maxListings,nextOffset:coverage.nextOffset,pageStatus:coverage.pageStatus};
}

export function useGradedListingSearch(available:boolean, filterAllows?:(grade:string)=>boolean) {
  const [turn,setTurn] = useState<ListingTurn|null>(null);
  const [needsContext,setNeedsContext] = useState(false);
  const active = useRef<{controller:AbortController; key:string}|null>(null);
  const clear = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
    setTurn(null);
    setNeedsContext(false);
  },[]);
  useEffect(() => {
    const hide = () => flushSync(clear);
    const restore = (e:PageTransitionEvent) => { if (e.persisted) hide(); };
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",restore);
    return () => {
      active.current?.controller.abort();
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",restore);
    };
  },[clear]);
  useEffect(() => {
    if (turn?.status !== "done") return;
    const deadline = Date.parse(turn.result.observedAt) + freshness;
    const expire = () => setTurn(current => current === turn ? {question:turn.question,intent:turn.intent,offset:turn.offset,ebayOnly:turn.ebayOnly,status:"expired"} : current);
    const check = () => { if (Date.now() >= deadline) expire(); };
    const timer = window.setTimeout(expire,Math.max(0,deadline-Date.now()));
    document.addEventListener("visibilitychange",check);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange",check); };
  },[turn]);

  async function search(question:string,intent:GradedIntent,offset=0,ebayOnly=false) {
    const gradeAllowed = !filterAllows || filterAllows(intent.grade);
    const key = JSON.stringify([intent.language, intent.grader, intent.grade, intent.currency,
      intent.priceMinor, intent.comparison, offset, ebayOnly]);
    if (available && gradeAllowed && active.current?.key === key && !active.current.controller.signal.aborted) return;
    clear();
    const base = {question,intent,offset,ebayOnly};
    const error = (message:string,retry=false) => setTurn({...base,status:"error",message,retry});
    if (!available) return setTurn({...base,status:"skipped",message:"eBay US inventory search is unavailable in this workspace."});
    if (!gradeAllowed) return setTurn({...base,status:"skipped",message:"eBay US was skipped for the current marketplace and grade choices."});
    const {grader,grade,currency} = intent;
    const filters = {language:intent.language,grader,grade,currency,maxPriceExclusiveMinor:intent.priceMinor + (intent.comparison === "lte" ? 1 : 0)};
    if (filters.maxPriceExclusiveMinor > 100_000_000_000) return error("This price exceeds the supported search range. Enter a lower USD amount.");
    const controller = new AbortController();
    active.current = {controller,key};
    setTurn({...base,status:"searching"});
    try {
      const response = await fetch("/api/creator-agent/pokemon-collector/ebay-invite-offers",{
        method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal:controller.signal,
        headers:{"Content-Type":"application/json","X-Collector-Intent":"decision"},
        body:JSON.stringify({query:language(intent)+" PSA "+grade,filters,...(offset ? {offset} : {})}),
      });
      if (controller.signal.aborted) return;
      if ([401,403,404].includes(response.status)) return error("eBay US inventory is unavailable for this session.");
      if (response.status === 429) {
        const message = await ebayRetryNotice(response);
        if (!controller.signal.aborted) error(message,true);
        return;
      }
      if (!response.ok) throw new Error();
      const result = parseResult(await response.json(),filters,offset);
      if (controller.signal.aborted) return;
      if (!result) throw new Error();
      if (Date.parse(result.observedAt) + freshness <= Date.now()) return setTurn({...base,status:"expired"});
      setTurn({...base,status:"done",result});
    } catch {
      if (!controller.signal.aborted) error("Pot couldn’t check current eBay US listings. Try again.",true);
    } finally {
      if (active.current?.controller === controller) active.current = null;
    }
  }
  // onCard: asked on a card's own page. Only a new search is for the results; anything else is about the card.
  function submit(question:string,onCard=false) {
    const initial = parseBroadShoppingIntent(question);
    const intent = initial || (!onCard && turn && refineBroadShoppingIntent(question,turn.intent));
    if (!intent) {
      if (!turn || onCard) return false;
      if (/\d+\/[0-9]+|^(?:find|search|compare|look up|show)(?: me)? (?:sellers? |offers? |cards? )?(?:for )?[A-Z][a-z]+/.test(question) ||
          /(?:查|搜|找).*(?:卡号|卡號|皮卡丘|喷火龙|噴火龍)/u.test(question)) { clear();return false; }
      setNeedsContext(true);
      return true;
    }
    void search(question,intent,0,/\bon ebay\b/i.test(question) || (!initial && !!turn?.ebayOnly));
    return true;
  }
  // One more page of this search, or one whose prices ran out. The results page keeps the pages read (useListingProducts.ts).
  function readPage(offset:number) {
    if (!turn || turn.status === "searching" || turn.status === "skipped" || turn.status === "error" && !turn.retry) return;
    if (Number.isInteger(offset) && offset >= 0 && offset < 10000)
      void search(turn.question,turn.intent,offset,turn.ebayOnly);
  }
  return {turn,submit,clear,readPage,needsContext};
}
