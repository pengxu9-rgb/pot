"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { ArrowLeft, Search } from "lucide-react";
import Link from "next/link";
import EbayOfferDetails from "./EbayOfferDetails";
import type {Card} from "@/lib/pokemon/types";
const { listingPhotoUrl } = require("@/lib/pokemon/listingEvidence.cjs");
const {printingSearch,matchesPrinting}=require("@/lib/pokemon/ebayPrintingMatch.cjs");
import styles from "./EbayInvitePanel.module.css";

const {ebayRetryNotice} = require("@/lib/pokemon/ebayRetryNotice.cjs");
const endpoint = "/api/creator-agent/pokemon-collector/ebay-invite-offers";
const freshnessMs = 5 * 60 * 1000;
// When a page's prices end, by this device's clock as it was read: one that is behind would have kept them longer.
const endOf = (page: Results) => Math.min(Date.now(), Date.parse(page.observedAt)) + freshnessMs;
// Calls `over` once the clock has reached `end`. A sleeping phone or computer stops its timers, not the clock, and doesn't
// always tell the page that it woke: so the clock is looked at every few seconds (last look 2026-12-25).
const lookAgainMs = 10 * 1000;
function atTime(end: number, over: () => void) {
  let timer = 0;
  const stop = () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", look); };
  const wait = () => { timer = window.setTimeout(look, Math.max(0, Math.min(lookAgainMs, end - Date.now()))); };
  function look() {
    window.clearTimeout(timer);
    if (Date.now() >= end) { stop(); over(); } else wait();
  }
  document.addEventListener("visibilitychange", look);
  wait();
  return stop;
}
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const checkedAt = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

type Offer = { title: string; priceMinor: number; url: string; condition?: string; photoUrls?: string[] };
type Results = { mode: "synthetic" | "live"; offers: Offer[]; observedAt: string; page?: {size:number; offset:number; next:number|null} };
type SearchState =
  | { status: "ready" }
  | { status: "searching" }
  | { status: "failed"; message: string }
  | { status: "expired" }
  | { status: "results"; query: string; results: Results };

function listingUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && ["www.ebay.com", "ebay.com"].includes(url.host) &&
        !url.username && !url.password && url.pathname.startsWith("/itm/")) return url.href;
  } catch {
    return undefined;
  }
}

function isOffer(value: unknown): value is Offer {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<Offer>;
  return typeof row.title === "string" && !!row.title && typeof row.priceMinor === "number" &&
    Number.isSafeInteger(row.priceMinor) && row.priceMinor >= 0 && typeof row.url === "string" &&
    (row.condition === undefined || typeof row.condition === "string") &&
    (row.photoUrls === undefined || Array.isArray(row.photoUrls) && row.photoUrls.length <= 8 &&
      row.photoUrls.every(url => listingPhotoUrl(url, "ebay_us")));
}

function parseResults(value: unknown, offset:number): Results | null {
  if (!value || typeof value !== "object") return null;
  const result = value as Partial<Results> & {coverage?:{source:string; maxListings:number; offset:number; nextOffset:number|null; pageStatus:string}};
  if ((result.mode !== "synthetic" && result.mode !== "live") || !Array.isArray(result.offers) ||
      !result.offers.every(isOffer) || typeof result.observedAt !== "string" ||
      !Number.isFinite(Date.parse(result.observedAt))) return null;
  const coverage = result.coverage;
  if (!coverage) return offset === 0 ? {mode:result.mode, offers:result.offers, observedAt:result.observedAt} : null;
  const {maxListings:size, nextOffset:next} = coverage;
  if (coverage.source !== "ebay_us" || !Number.isInteger(size) || size < 1 || size > 10 ||
      coverage.offset !== offset || offset % size !== 0 || offset + size > 10000 ||
      !["more","end","unknown","limit"].includes(coverage.pageStatus) ||
      (coverage.pageStatus === "more" ? next !== offset + size || next + size > 10000 : next !== null)) return null;
  return {mode:result.mode, offers:result.offers, observedAt:result.observedAt, page:{size,offset,next}};
}

function errorMessage(status: number) {
  if (status === 400) return "Enter a Pokémon card name or collector number and try again.";
  if (status === 401 || status === 403 || status === 404) return "This eBay search is unavailable for your account.";
  return "eBay search is temporarily unavailable. Try again in a moment.";
}

// autoSearch: search once when the panel opens for a printing (the card hub), instead of waiting for "Search eBay".
// Live walkthrough (2026-12-08): eBay was the one platform the hub checked only on request.
// othersShown: the hub already shows an eBay listing of this card, from the search it was opened from.
// onListings: the card hub lists the listings as its own rows (ebayHubOffers.cjs); this panel then only searches, says
// how the search went and pages. 2026-12-09: list them in Pot with their buying options, not as a summary line.
export type EbayListings = Results;
// waiting: whether eBay's prices are still to come ("reading"), or some are too old and off the list ("old"); null once
// this panel is gone.
export type OnEbayListings = (results:Results|null,waiting:""|"reading"|"old"|null)=>void;
export function PrintingEbayOffers({card,grade="",standalonePage=false,referenceArtwork,comparisonSlot,autoSearch=false,onListings,othersShown=false}:{card:Card;grade?:string;standalonePage?:boolean;referenceArtwork?:ReactNode;comparisonSlot?:HTMLElement|null;autoSearch?:boolean;onListings?:OnEbayListings;othersShown?:boolean}) {
  const target=printingSearch(card,grade);
  if(!target)return null;
  return <EbayInvitePanel key={card.card_id+"|"+target.query} mode="live" printing={target} standalonePage={standalonePage} referenceArtwork={referenceArtwork} comparisonSlot={comparisonSlot} autoSearch={autoSearch} onListings={onListings} othersShown={othersShown}/>;
}

export default function EbayInvitePanel({mode,printing,standalonePage=false,referenceArtwork,comparisonSlot,autoSearch=false,onListings,othersShown=false}:{mode:Results["mode"];printing?:ReturnType<typeof printingSearch>;standalonePage?:boolean;referenceArtwork?:ReactNode;comparisonSlot?:HTMLElement|null;autoSearch?:boolean;onListings?:OnEbayListings;othersShown?:boolean}) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ status: "ready" });
  const request = useRef<AbortController | null>(null), wanted = useRef(0);
  const panel = useRef<HTMLElement | null>(null);
  const searching = state.status === "searching";
  // In the card hub the summary under the headline carries the result; the full grid opens from it. Live check
  // (2026-12-09): the grid also sat under the hub, and under an open offer, repeating the summary.
  const [listed, setListed] = useState(!autoSearch);
  const collapsed = autoSearch && !listed && state.status === "results";

  useEffect(() => {
    const clear = () => {
      request.current?.abort();
      request.current = null;
      flushSync(() => {
        setQuery("");
        setState({ status: "ready" });
      });
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    return () => {
      request.current?.abort();
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  useEffect(() => {
    if (state.status !== "results") return;
    return atTime(endOf(state.results), () => setState((current) => current === state ? { status: "expired" } : current));
  }, [state]);

  // The hub's rows follow this search: every page read, each until its own five minutes are up, however long the next read
  // takes or if it fails (reviews 2026-12-25: they outlived it, and the next page took the cheaper ones off the list).
  // Kept in this panel only; the page being left empties it. ended: the pages whose time is up and that weren't read again.
  const pages = useRef(new Map<number, { page: Results; end: number }>()), ended = useRef(new Set<number>()), stop = useRef<(() => void) | null>(null);
  const status = useRef<SearchState["status"]>("ready"), asked = useRef(false), [someEnded, setSomeEnded] = useState(false);
  const showPages = () => {
    stop.current?.();
    stop.current = null;
    for (const [offset, { end }] of pages.current) if (end <= Date.now()) { pages.current.delete(offset); ended.current.add(offset); }
    setSomeEnded(ended.current.size > 0);
    const kept = [...pages.current.values()].sort((a, b) => a.end - b.end);
    const reading = status.current === "searching" || status.current === "ready" && autoSearch && !asked.current;
    // Together they are as old as the oldest of them.
    onListings?.(kept.length ? { ...kept[0].page, offers: kept.flatMap(({ page }) => page.offers) } : null,
      reading ? "reading" : status.current === "ready" || status.current === "expired" || ended.current.size ? "old" : "");
    if (kept.length) stop.current = atTime(kept[0].end, showPages);
  };
  useEffect(() => {
    if (!onListings) return;
    status.current = state.status;
    if (state.status === "ready") { pages.current.clear(); ended.current.clear(); }
    if (state.status === "results") {
      const offset = state.results.page?.offset ?? 0;
      if (offset) ended.current.delete(offset); else ended.current.clear(); // from the first page on again
      pages.current.set(offset, { page: state.results, end: endOf(state.results) });
    }
    showPages();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stop.current?.(); onListings?.(null, null); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // One search per opened printing panel (it is keyed by card and query). A page coming back from the back/forward
  // cache is cleared above and waits for the shopper.
  useEffect(() => {
    if (autoSearch && printing?.query) void readPage(printing.query, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The first page that ended is read again, or else the one that failed, not the first: the hub still shows the others.
    await readPage(printing?.query ?? query.trim(), !onListings ? 0 : ended.current.size ? Math.min(...ended.current) : state.status === "failed" ? wanted.current : 0);
  }

  async function readPage(term:string, offset:number) {
    if (!term || request.current) return;
    wanted.current = offset;
    asked.current = true;
    const controller = new AbortController();
    request.current = controller;
    setState({ status: "searching" });

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Collector-Intent": "decision" },
        body: JSON.stringify({ query: term, ...(offset ? {offset} : {}) }),
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const message = response.status === 429 ? await ebayRetryNotice(response) : errorMessage(response.status);
        if (!controller.signal.aborted) setState({status:"failed", message});
        return;
      }
      const results = parseResults(await response.json(),offset);
      if (controller.signal.aborted) return;
      if (results?.mode === mode) {
        if (Date.parse(results.observedAt) + freshnessMs <= Date.now()) {
          setState({status:"expired"});
          return;
        }
        const visible=printing?{...results,offers:results.offers.filter(offer=>matchesPrinting(printing,offer.title))}:results;
        setState({status:"results",query:term,results:visible});
      }
      else setState({ status: "failed", message: errorMessage(502) });
    } catch {
      if (!controller.signal.aborted) setState({ status: "failed", message: errorMessage(502) });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  const responseContent=<>
    {searching && <p className={styles.message} role="status">Searching eBay US…</p>}
    {state.status==="failed" && <p className={`${styles.message} ${styles.error}`} role="alert">{state.message}</p>}
    {state.status==="expired" && <p className={styles.message} role="status">Search again for current listings.</p>}
    {state.status==="results" && <OfferResults query={state.query} results={state.results} printing={!!printing} referenceArtwork={referenceArtwork}/>}
    {state.status === "results" && state.results.page && <nav aria-label="eBay result pages">
      {state.results.page.offset > 0 && <button type="button" onClick={() => void readPage(state.query, state.results.page!.offset - state.results.page!.size)}>Previous listings</button>}
      {state.results.page.next !== null && <button type="button" onClick={() => void readPage(state.query, state.results.page!.next!)}>Check more listings</button>}
    </nav>}
  </>;
  if (printing && onListings) return <section ref={panel} tabIndex={-1} className={styles.printingResults} aria-label="eBay US search for the selected printing">
    {searching && <p className={styles.message} role="status">Checking eBay US…</p>}
    {state.status==="failed" && <p className={`${styles.message} ${styles.error}`} role="alert">{state.message}</p>}
    {state.status==="expired" && <p className={styles.message} role="status">eBay US prices are more than 5 minutes old. Check again for current listings.</p>}
    {state.status==="results" && someEnded && <p className={styles.message} role="status">Some eBay US prices were more than 5 minutes old, so they left the list. Check again for current listings.</p>}
    {state.status==="results" && !state.results.offers.length && <p className={styles.message} role="status">eBay US: no {othersShown?"other ":""}listing title in this check names this card’s set, number{printing.grade?" and grade":""}.</p>}
    {(state.status==="failed"||state.status==="expired"||state.status==="ready"||state.status==="results"&&someEnded)&&<form className={styles.form} method="post" onSubmit={search}>
      <div className={styles.formRow}><button type="submit" disabled={searching}>{state.status==="failed"?"Retry eBay listings":state.status==="ready"?"Check eBay listings":"Check eBay again"}</button></div>
    </form>}
    {state.status === "results" && state.results.page && state.results.page.next !== null && <nav aria-label="eBay result pages">
      {state.results.page.next !== null && <button type="button" onClick={() => void readPage(state.query, state.results.page!.next!)}>Check more eBay listings</button>}
    </nav>}
  </section>;
  if (printing) return <section ref={panel} tabIndex={-1} className={`${styles.results} ${styles.printingResults}`} aria-label="eBay US listings for the selected printing">
    {comparisonSlot && mode==="live" && state.status==="results" && createPortal(
      <EbayComparison results={state.results} listed={autoSearch?!collapsed:undefined} onReview={()=>{
        if(collapsed){flushSync(()=>setListed(true));panel.current?.focus();panel.current?.scrollIntoView({block:"start"});}
        else if(autoSearch)setListed(false);
        else{panel.current?.focus();panel.current?.scrollIntoView({block:"start"});}
      }}/>,comparisonSlot)}
    {!collapsed&&<>
    <h3>eBay US</h3>
    {state.status==="ready"&&<p className={styles.resultMeta}>Not checked yet</p>}
    {/* Searched on open: the button is only for a retry or an expired check, not beside results already shown
        (live walkthrough 2026-12-09). */}
    {!(autoSearch&&(state.status==="results"||searching))&&<form className={styles.form} method="post" onSubmit={search}>
      <div className={styles.formRow}><button type="submit" disabled={searching}>{searching?"Checking eBay US…":state.status==="failed"?"Retry eBay listings":state.status==="expired"?"Check eBay again":"Check eBay listings"}</button></div>
    </form>}
    {responseContent}
    {state.status==="results" && standalonePage && <a className={styles.back} href="/creator/pokemon-collector/ebay">Search eBay US manually</a>}
    </>}
  </section>;
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <span className={styles.brand}>
          <span className={styles.mark} aria-hidden="true">P</span>
          Pot
        </span>
        <Link className={styles.back} href="/creator/pokemon-collector/shopper" prefetch={false}>
          <ArrowLeft size={16} aria-hidden="true" /> Back to Pot
        </Link>
      </header>

      <section className={styles.panel} aria-labelledby="ebay-search-heading">
        <div className={styles.intro}>
          <h1 id="ebay-search-heading">Search eBay US</h1>
          {mode === "synthetic" && <p className={styles.synthetic}>Synthetic test data</p>}
          <p>Find Pokémon card listings and see their asking prices in USD. Check shipping and current availability on eBay.</p>
        </div>
        {mode==="live"&&<Link className={styles.back} href="/creator/pokemon-collector/shopper#offers" prefetch={false}>Compare sellers in Pot</Link>}
        <form className={styles.form} method="post" onSubmit={search}>
          <label htmlFor="ebay-card-query">Pokémon card</label>
          <div className={styles.formRow}>
            <input id="ebay-card-query" type="search" name="query" value={query}
              onChange={(event) => setQuery(event.target.value)} placeholder="Pikachu 025/165"
              autoComplete="off" spellCheck={false} maxLength={120} disabled={searching} required />
            <button type="submit" disabled={searching || !query.trim()}>
              <Search size={17} aria-hidden="true" /> {searching ? "Searching…" : "Search eBay"}
            </button>
          </div>
        </form>
        {responseContent}
      </section>
    </main>
  );
}

function EbayComparison({results,onReview,listed}:{results:Results;onReview:()=>void;listed?:boolean}) {
  const prices=results.offers.filter(row=>listingUrl(row.url)&&row.priceMinor>0).map(row=>row.priceMinor);
  const low=Math.min(...prices), high=Math.max(...prices);
  return <section className={styles.comparison} aria-label="eBay US candidate item prices">
    <strong>eBay US</strong>
    {prices.length>0 ? <>
      <span className={styles.askRange}>{usd.format(low/100)}{low!==high && `–${usd.format(high/100)}`} USD</span>
      <small>{prices.length} {prices.length===1?"listing":"listings"} matched by title · item {prices.length===1?"price":"prices"} · finish and edition unverified</small>
      <button type="button" aria-expanded={listed} onClick={onReview}>{listed?"Hide eBay listings":"See eBay listings"}</button>
    </> : <small>No matching listing with a public price in this check.</small>}
  </section>;
}

function OfferResults({ query, results, printing=false, referenceArtwork }: { query: string; results: Results; printing?:boolean; referenceArtwork?:ReactNode }) {
  const { offers, mode, observedAt } = results;
  const synthetic = mode === "synthetic";

  return (
    <section className={styles.results} aria-labelledby="ebay-offers-heading">
      <h2 id="ebay-offers-heading">Results for “{query}”</h2>
      <p className={styles.resultMeta} role="status">
        {offers.length ? `${offers.length} ${printing?"candidate ":""}${offers.length === 1 ? "listing" : "listings"}` :
          printing?"No seller title in this search matched the selected card’s details.":"No listings found. Try adding a set name or collector number."}
        {!synthetic && offers.length > 0 && <> · Checked <time dateTime={observedAt}>{checkedAt.format(new Date(observedAt))} UTC</time></>}
      </p>
      {/* Walkthrough 3 (2026-12-09): a listing titled "#205/165" showed the gold 208/165 in its photo. Pot matches eBay
          listings by the seller's title only. */}
      {printing && offers.length > 0 && <p className={styles.resultMeta} role="note">Matched by the seller’s title only. Check each photo before buying: a photo can show a different printing.</p>}
      {offers.length > 0 && <ul className={printing?styles.printingGrid:styles.list}>
        {offers.map((offer, index) => {
          const url = synthetic ? undefined : listingUrl(offer.url);
          return (
            <li key={`${index}:${offer.url}`} className={printing&&url?styles.printingCard:styles.offer}>
              <div className={styles.offerDetails}>
                {url ? <EbayOfferDetails key={observedAt+url} offer={{...offer,url}} description={offer.condition} featured={printing} referenceArtwork={referenceArtwork} matchReason={printing?"The seller title matches the card name, set and number.":"Returned by your eBay search. Check the card number and printing."}/> :
                  <><h3>{offer.title}</h3>{offer.condition&&<p>{offer.condition}</p>}</>}
              </div>
              {(!printing||!url)&&<div className={styles.price}>
                <strong>{usd.format(offer.priceMinor / 100)}</strong>
                <span>USD item price</span>
              </div>}
            </li>
          );
        })}
      </ul>}
    </section>
  );
}
