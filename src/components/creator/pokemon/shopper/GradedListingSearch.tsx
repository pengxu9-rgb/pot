"use client";

import {useCallback, useEffect, useRef, useState} from "react";
import {flushSync} from "react-dom";
import styles from "./PrivateWorkspace.module.css";

type Intent = {
  language:"ja"|"en"; grader:"PSA"; grade:string; currency:"USD";
  priceMinor:number; comparison:"lt"|"lte"; priceBasis:"item_ask";
};
type Filters = Pick<Intent,"language"|"grader"|"grade"|"currency"> & {maxPriceExclusiveMinor:number};
type Offer = Pick<Intent,"language"|"grader"|"grade"|"currency"> & {title:string; priceMinor:number; url:string;photoUrls?:string[]};
type Result = {offers:Offer[]; observedAt:string; checked:number; nextOffset:number|null; pageStatus:PageStatus};
type PageStatus = "more"|"end"|"limit"|"unknown";
type Turn = {question:string; intent:Intent; offset:number} & (
  {status:"searching"|"expired"} | {status:"error"; message:string; retry:boolean} | {status:"done"; result:Result}
);
const {parseBroadShoppingIntent,refineBroadShoppingIntent}: {parseBroadShoppingIntent:(value:string)=>Intent|null; refineBroadShoppingIntent:(value:string,previous:Intent)=>Intent|null} = require("@/lib/pokemon/broadShoppingIntent.cjs");
const {listingPhotoUrl} = require("@/lib/pokemon/listingEvidence.cjs");
const usd = new Intl.NumberFormat("en-US", {style:"currency",currency:"USD"});
const language = (intent:Intent) => intent.language === "ja" ? "Japanese" : "English";
const freshness = 5 * 60_000;
const itemLink = /^https:\/\/www\.ebay\.com\/itm\/[0-9]{8,20}$/;

function parseResult(payload:unknown, filters:Filters,offset:number):Result|null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as {mode?:string; filters?:Filters; coverage?:{source:string; exhaustive:boolean; maxListings:number; checkedListings:number; offset:number; nextOffset:number|null; pageStatus:PageStatus}; offers?:Offer[]; observedAt?:string};
  const coverage = data.coverage;
  if (data.mode !== "live" || !data.filters || Object.entries(filters).some(([key,v]) => data.filters?.[key as keyof Filters] !== v) ||
      !coverage || coverage.source !== "ebay_us" || coverage.exhaustive !== false || coverage.maxListings !== 10 ||
      !Number.isSafeInteger(coverage.checkedListings) || coverage.checkedListings < 0 || coverage.checkedListings > coverage.maxListings ||
      !Array.isArray(data.offers) || data.offers.length > coverage.checkedListings || typeof data.observedAt !== "string") return null;
  if (coverage.offset !== offset || !["more","end","limit","unknown"].includes(coverage.pageStatus)) return null;
  if (coverage.pageStatus === "more" ? coverage.nextOffset !== offset + 10 || coverage.nextOffset > 9990 : coverage.nextOffset !== null) return null;
  const observed = Date.parse(data.observedAt);
  if (!Number.isFinite(observed) || observed > Date.now() + 30_000) return null;
  if (!data.offers.every(o => o && o.language === filters.language && o.grade === filters.grade &&
      o.grader === filters.grader && o.currency === "USD" && typeof o.title === "string" && o.title.trim().length > 0 &&
      typeof o.url === "string" && itemLink.test(o.url) && Number.isSafeInteger(o.priceMinor) && o.priceMinor > 0 &&
      o.priceMinor < filters.maxPriceExclusiveMinor && (o.photoUrls === undefined || Array.isArray(o.photoUrls) && o.photoUrls.length <= 8 &&
        o.photoUrls.every(url => listingPhotoUrl(url,"ebay_us")))) || new Set(data.offers.map(o=>o.url)).size !== data.offers.length) return null;
  return {offers:[...data.offers].sort((a,b)=>a.priceMinor-b.priceMinor),observedAt:data.observedAt,checked:coverage.checkedListings,nextOffset:coverage.nextOffset,pageStatus:coverage.pageStatus};
}

export function useGradedListingSearch(available:boolean, filterAllows?:(grade:string)=>boolean) {
  const [turn,setTurn] = useState<Turn|null>(null);
  const [needsContext,setNeedsContext] = useState(false);
  const active = useRef<AbortController|null>(null);
  const clear = useCallback(() => {
    active.current?.abort();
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
      active.current?.abort();
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",restore);
    };
  },[clear]);
  useEffect(() => {
    if (turn?.status !== "done") return;
    const deadline = Math.min(Date.now(),Date.parse(turn.result.observedAt)) + freshness;
    const expire = () => setTurn(current => current === turn ? {question:turn.question,intent:turn.intent,offset:turn.offset,status:"expired"} : current);
    const check = () => { if (Date.now() >= deadline) expire(); };
    const timer = window.setTimeout(expire,Math.max(0,deadline-Date.now()));
    document.addEventListener("visibilitychange",check);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange",check); };
  },[turn]);

  async function search(question:string,intent:Intent,offset=0) {
    clear();
    const base = {question,intent,offset};
    const error = (message:string,retry=false) => setTurn({...base,status:"error",message,retry});
    if (!available) return error("Cross-card eBay US search is unavailable in this workspace. You can still look up a card by name in Card explorer.");
    if (filterAllows && !filterAllows(intent.grade)) return error("Your marketplace or grade selection excludes this search. Update the filters in Card explorer and ask again.");
    const {grader,grade,currency} = intent;
    const filters = {language:intent.language,grader,grade,currency,maxPriceExclusiveMinor:intent.priceMinor + (intent.comparison === "lte" ? 1 : 0)};
    if (filters.maxPriceExclusiveMinor > 100_000_000_000) return error("This price exceeds the supported search range. Enter a lower USD amount.");
    const controller = new AbortController();
    active.current = controller;
    setTurn({...base,status:"searching"});
    try {
      const response = await fetch("/api/creator-agent/pokemon-collector/ebay-invite-offers",{
        method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal:controller.signal,
        headers:{"Content-Type":"application/json","X-Collector-Intent":"decision"},
        body:JSON.stringify({query:language(intent)+" PSA "+grade,filters,...(offset ? {offset} : {})}),
      });
      if (controller.signal.aborted) return;
      if ([401,403,404].includes(response.status)) return error("eBay US inventory is unavailable for this session.");
      if (response.status === 429) return error("The eBay US search limit was reached. Try again later.",true);
      if (!response.ok) throw new Error();
      const result = parseResult(await response.json(),filters,offset);
      if (controller.signal.aborted) return;
      if (!result) throw new Error();
      if (Date.parse(result.observedAt) + freshness <= Date.now()) return setTurn({...base,status:"expired"});
      setTurn({...base,status:"done",result});
    } catch {
      if (!controller.signal.aborted) error("Pot couldn’t check current eBay US listings. Try again.",true);
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  function submit(question:string) {
    const intent = parseBroadShoppingIntent(question) || (turn && refineBroadShoppingIntent(question,turn.intent));
    if (!intent) {
      if (!turn) return false;
      setNeedsContext(true);
      return true;
    }
    void search(question,intent);
    return true;
  }
  function readPage(offset:number) {
    if (turn && Number.isInteger(offset) && offset >= 0 && offset <= 9990 && offset % 10 === 0) void search(turn.question,turn.intent,offset);
  }
  return {turn,submit,clear,readPage,needsContext};
}

function ListingPhotos({offer}:{offer:Offer}) {
  const [opened,setOpened] = useState(false);
  const [failed,setFailed] = useState<string[]>([]);
  const photos = offer.photoUrls ?? [];
  return <details className={styles.listingPhotos} onToggle={event=>setOpened(event.currentTarget.open)}>
    <summary>eBay listing photos</summary>
    {opened && <>
      {photos.filter(url=>!failed.includes(url)).map((url,index)=>
        <img key={url} src={url} alt={`eBay listing photo ${index+1}`} referrerPolicy="no-referrer"
          onError={()=>setFailed(previous=>previous.includes(url)?previous:[...previous,url])}/>)}
      {photos.length > failed.length && <small>Photo from this eBay listing. Check the card and slab against the seller’s description.</small>}
    </>}
    <a href={offer.url} target="_blank" rel="noopener noreferrer">View photos on eBay ↗</a>
  </details>;
}

export function GradedListingTurn({turn,onPage,onClose,needsContext}:{turn:Turn;needsContext:boolean;onPage:(offset:number)=>void;onClose:()=>void}) {
  const {intent} = turn;
  const price = usd.format(intent.priceMinor / 100);
  return <section className={styles.inventory} aria-label="Graded seller listings">
    <div className={styles.inventoryInner}>
      <p className={styles.buyer}>{turn.question}</p>
      <h2>{language(intent)} PSA {intent.grade} · {intent.comparison === "lt" ? "under "+price : price+" or less"}</h2>
      {turn.status === "searching" && <p role="status">Checking current eBay US listings…</p>}
      {turn.status === "error" && <p role="alert">{turn.message}</p>}
      {turn.status === "expired" && <p role="status">These listings have expired. Search again for current prices.</p>}
      {turn.status === "done" && <>
        <p role="status">{turn.result.offers.length ? turn.result.offers.length + (turn.result.offers.length === 1 ? " match" : " matches") : "No matches"} among {turn.result.checked} eligible eBay US listings checked.</p>
        <p>Page {turn.offset / 10 + 1} · Up to 10 listings checked at a time. Prices exclude shipping and tax. Language and grade come from the seller.</p>
        <ul>{turn.result.offers.map(o => <li key={o.url}>
          <a href={o.url} target="_blank" rel="noopener noreferrer">{o.title}</a>
          <div className={styles.inventoryPrice}><strong>{usd.format(o.priceMinor / 100)}</strong><small>eBay US</small></div>
          <ListingPhotos key={turn.result.observedAt+o.url} offer={o}/>
        </li>)}</ul>
        <small>Checked <time dateTime={turn.result.observedAt}>{new Date(turn.result.observedAt).toLocaleTimeString()}</time></small>
        <nav aria-label="Listing pages" className={styles.inventoryPages}>
          {turn.offset > 0 && <button className={styles.tool} onClick={()=>onPage(turn.offset-10)}>Previous page</button>}
          {turn.result.nextOffset !== null && <button className={styles.tool} onClick={()=>onPage(turn.result.nextOffset!)}>Check next 10</button>}
        </nav>
        {turn.result.pageStatus === "end" && <small>End of the results returned by eBay US for this search.</small>}
        {turn.result.pageStatus === "limit" && <small>eBay’s search limit has been reached.</small>}
        {turn.result.pageStatus === "unknown" && <small>eBay did not confirm whether more listings are available.</small>}
      </>}
      {(turn.status === "expired" || (turn.status === "error" && turn.retry)) && <button className={styles.tool} onClick={()=>onPage(turn.offset)}>Search again</button>}
      {needsContext && <p role="status">To refine these listings, enter a grade, a language or a USD price limit. Choose Back to conversation to ask about a specific card or quote.</p>}
      <button className={styles.tool} onClick={onClose}>{turn.status === "searching" ? "Cancel search" : "Back to conversation"}</button>
    </div>
  </section>;
}
