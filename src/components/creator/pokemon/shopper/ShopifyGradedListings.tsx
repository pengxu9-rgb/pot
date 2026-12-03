"use client";
import {useEffect, useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {GradedIntent} from "./GradedListingSearch";
import styles from "./PrivateWorkspace.module.css";

type Offer = {variantId:string; title:string; seller:string; priceMinor:number; url:string; printingHint:string};
type Result = {checkedProducts:number; checkedVariants:number; offers:Offer[]; observedAt:string; expiresAt:string};
type View = {status:"loading"|"error"|"expired"} | {status:"ready"; result:Result};
const usd = new Intl.NumberFormat("en-US",{style:"currency", currency:"USD"});

export default function ShopifyGradedListings({intent,onFindPrinting}:{intent:GradedIntent;onFindPrinting:(query:string)=>void}) {
  const {language,grade,priceMinor,comparison} = intent;
  const [attempt,setAttempt] = useState(0);
  const [view,setView] = useState<View>({status:"loading"});
  useEffect(()=>{
    const controller = new AbortController();
    let timer:ReturnType<typeof setTimeout> | undefined;
    const filters = {language, grader:"PSA", grade, currency:"USD", maxPriceExclusiveMinor:priceMinor + (comparison==="lte" ? 1 : 0)};
    setView({status:"loading"});
    void pokemonApi<Result>("commerce/research",{platforms:["shopify"],shopify_graded_search:filters},controller.signal)
      .then(result=>{
        if (controller.signal.aborted) return;
        const remaining = Date.parse(result.expiresAt)-Date.now();
        if (!Number.isFinite(remaining) || remaining<=0) { setView({status:"expired"});return; }
        setView({status:"ready",result});
        timer = setTimeout(()=>setView({status:"expired"}),Math.min(remaining,60_000));
      }).catch(()=>{if (!controller.signal.aborted) setView({status:"error"});});
    return ()=>{controller.abort();clearTimeout(timer);};
  },[language,grade,priceMinor,comparison,attempt]);
  return <section className={styles.printingPicker} aria-label="Shopify seller listings">
    <h3>Shopify stores</h3>
    {view.status==="loading" && <p role="status">Checking current merchant listings…</p>}
    {view.status==="error" && <p role="status">Shopify’s catalog could not complete this search.</p>}
    {view.status==="expired" && <p role="status">These prices have expired.</p>}
    {(view.status==="error" || view.status==="expired") && <button type="button" onClick={()=>setAttempt(n=>n+1)}>Refresh Shopify prices</button>}
    {view.status==="ready" && <>
      <p role="status">{view.result.offers.length ? "Showing "+view.result.offers.length+" matching merchant listings" : "No matching merchant listings"} from {view.result.checkedProducts} catalog products checked. USD item prices exclude delivery and tax.</p>
      <ul>{view.result.offers.map(offer=><li key={offer.variantId}><details>
        <summary><strong>{offer.title}</strong> · {offer.seller} · {usd.format(offer.priceMinor/100)}</summary>
        <p>{language==="ja"?"Japanese":"English"} · PSA {grade} as described by {offer.seller}. The merchant reports stock. Confirm the printing and the individual copy before choosing a seller.</p>
        {offer.printingHint && <button type="button" onClick={()=>onFindPrinting(offer.printingHint)}>Compare sellers for this printing</button>}
        <a href={offer.url} target="_blank" rel="noopener noreferrer">Original merchant listing ↗</a>
      </details></li>)}</ul>
    </>}
  </section>;
}
