"use client";
import {useCallback, useEffect, useRef, useState} from "react";
import {flushSync} from "react-dom";
import {pokemonApi} from "../../pokemonClient";
import type {GradedIntent} from "./GradedListingSearch";
import styles from "./PrivateWorkspace.module.css";

type Offer = {variantId:string; title:string; seller:string; priceMinor:number; url:string; printingHint:string};
type Result = {checkedProducts:number; checkedVariants:number; offers:Offer[]; observedAt:string; expiresAt:string};
type View = {scope:string; status:"idle"|"loading"|"ready"|"error"; result?:Result};
const usd = new Intl.NumberFormat("en-US", {style:"currency", currency:"USD"});
const observationTime = new Intl.DateTimeFormat(undefined, {month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"});
const freshnessMs = 60_000;
const deadline = (result:Result) => Math.min(Date.parse(result.expiresAt), Date.parse(result.observedAt) + freshnessMs);

export default function ShopifyGradedListings({intent,onFindPrinting}:{intent:GradedIntent;onFindPrinting:(query:string)=>void}) {
  const {language,grade,priceMinor,comparison} = intent;
  const limit = priceMinor + (comparison==="lte" ? 1 : 0);
  const scope = JSON.stringify([language,grade,limit]);
  const [view,setView] = useState<View>({scope,status:"idle"});
  const [,setClock] = useState(0);
  const active = useRef<AbortController|null>(null);
  const read = useCallback(async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const filters = {language, grader:"PSA", grade, currency:"USD", maxPriceExclusiveMinor:limit};
    setView(current=>({scope,status:"loading",result:current.scope===scope ? current.result : undefined}));
    try {
      const result = await pokemonApi<Result>("commerce/research",{platforms:["shopify"],shopify_graded_search:filters},controller.signal);
      if (controller.signal.aborted) return;
      const received = Date.now();
      const freshUntil = Math.min(deadline(result), received + freshnessMs);
      if (!Number.isFinite(freshUntil) || Date.parse(result.observedAt) > received+30_000) throw Error("Invalid observation time");
      setView({scope,status:"ready",result:{...result,expiresAt:new Date(freshUntil).toISOString()}});
    } catch {
      if (!controller.signal.aborted) setView(current=>({...current,status:"error"}));
    } finally {
      if (active.current===controller) active.current=null;
    }
  },[language,grade,limit,scope]);

  useEffect(()=>{
    void read();
    const cancel = () => {active.current?.abort();active.current=null;};
    const clear = () => {cancel();flushSync(()=>setView({scope,status:"idle"}));};
    const restore = (event:PageTransitionEvent) => {if(event.persisted) clear();};
    window.addEventListener("pagehide",clear);
    window.addEventListener("pageshow",restore);
    return ()=>{
      cancel();
      window.removeEventListener("pagehide",clear);
      window.removeEventListener("pageshow",restore);
    };
  },[read,scope]);

  const result = view.scope===scope ? view.result : undefined;
  useEffect(()=>{
    if (!result) return;
    const expires = deadline(result);
    const check = () => {if (Date.now() >= expires) setClock(Date.now());};
    const timer = window.setTimeout(check,Math.max(0,expires-Date.now()));
    window.document.addEventListener("visibilitychange",check);
    return ()=>{
      window.clearTimeout(timer);
      window.document.removeEventListener("visibilitychange",check);
    };
  },[result]);
  const stale = result && Date.now() >= deadline(result);
  const pending = view.scope!==scope || view.status==="loading";
  return <section className={styles.printingPicker} aria-label="Shopify seller listings">
    <h3>Shopify stores</h3>
    {result && <p role="status">{stale ? "Last seen" : "Checked"} <time dateTime={result.observedAt}>{observationTime.format(Date.parse(result.observedAt))}</time>{stale ? " · Prices and stock may have changed." : ""}</p>}
    {pending && <p role="status">{result ? "Refreshing Shopify prices…" : "Checking current merchant listings…"}</p>}
    {view.scope===scope && view.status==="error" && <p role="status">{result ? "Refresh failed. Showing the last check." : "Shopify’s catalog could not complete this search."}</p>}
    {(!pending || result) && <button type="button" disabled={pending} onClick={()=>void read()}>Refresh Shopify prices</button>}
    {result && <>
      <p>{result.offers.length ? result.offers.length+" matching merchant "+(result.offers.length===1 ? "listing" : "listings") : "No matching merchant listings"} from {result.checkedProducts} catalog products checked. USD item prices exclude delivery and tax.</p>
      <ul>{result.offers.map(offer=><li key={offer.variantId}><details>
        <summary><strong>{offer.title}</strong> · {offer.seller} · {usd.format(offer.priceMinor/100)}</summary>
        <p>{language==="ja"?"Japanese":"English"} · PSA {grade} as described by {offer.seller}. The merchant reported stock when checked. Confirm the printing and the individual copy before choosing a seller.</p>
        {offer.printingHint && <button type="button" onClick={()=>onFindPrinting(offer.printingHint)}>Compare sellers for this printing</button>}
        <a href={offer.url} target="_blank" rel="noopener noreferrer">Original merchant listing ↗</a>
      </details></li>)}</ul>
    </>}
  </section>;
}
