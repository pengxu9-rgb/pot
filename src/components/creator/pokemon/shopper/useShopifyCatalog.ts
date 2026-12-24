"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {Offer,Research,CommerceTransport} from "@/lib/pokemon/commerceTypes";
import type {ShopifyRelease} from "./OfferEvidenceBoard";
const {validateCommerceResponse}=require("@/lib/pokemon/commerceContract.cjs");
type ReadState="never"|"paused"|"reading"|"interrupted"|"complete"|"failed";
const isHidden=()=>typeof document!=="undefined"&&document.visibilityState==="hidden";
export default function useShopifyCatalog({enabled,transport=pokemonApi}:{enabled:boolean;transport?:CommerceTransport}){
 const [research,setResearch]=useState<Research|null>(null),[released,setReleased]=useState<ShopifyRelease|null>(null),[pending,setPending]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 // Attempt feedback survives a content release, including a first read with no rows.
 const [readState,setReadState]=useState<ReadState>("never"),[hidden,setHidden]=useState(isHidden);
 const displayed=useRef<Research|null>(null),flight=useRef<AbortController|null>(null),generation=useRef(0),running=useRef(false),anchor=useRef<{card_id:string;query:string}|null>(null);
 const active=useRef(enabled);active.current=enabled;
 const checks=useRef(0),exact=useRef(new WeakSet<Offer>());
 // Only scalar feedback, a row count and measured height survive a release.
 const blockHeight=useRef(0);
 const shown=useRef(0),inflight=useRef(0),releasedRef=useRef<ShopifyRelease|null>(null);
 const [tick,setTick]=useState(0);
 function show(value:Research|null){displayed.current=value;shown.current=value?.offers.length||0;setResearch(value);}
 function markReleased(value:ShopifyRelease|null){releasedRef.current=value;setReleased(value);}
 // A row under single-variant recheck still counts until its response settles.
 function rowsOnScreen(){return shown.current+inflight.current+(["recheck","product"].includes(releasedRef.current?.reason||"")?releasedRef.current!.count:0);}
 // A plain reset starts over. A reason keeps a data-free placeholder so the
 // comparison does not collapse under the reader; "Read again" fetches anew.
 const reset=useCallback((reason?:ShopifyRelease["reason"])=>{
  const interrupted=running.current,rows=rowsOnScreen();
  generation.current++;flight.current?.abort();flight.current=null;running.current=false;
  setPending(false);inflight.current=0;show(null);setError("");setNotice("");
  if(!reason){anchor.current=null;blockHeight.current=0;markReleased(null);setReadState("never");}
  else{if(interrupted)setReadState("interrupted");if(rows)markReleased({count:rows,reason});}
 },[]); // eslint-disable-line react-hooks/exhaustive-deps
 // Stopping a refresh keeps the prices already visible. Closing the view clears them.
 const release=useCallback((reason:ShopifyRelease["reason"])=>{if(reason==="stopped"&&running.current&&displayed.current)abortRead();else reset(reason);},[reset]); // eslint-disable-line react-hooks/exhaustive-deps
 // Cancel the pending read without replacing the last completed response.
 function abortRead(){generation.current++;flight.current?.abort();flight.current=null;running.current=false;setPending(false);setReadState("interrupted");}
 async function check(card_id:string,query:string,offer?:Offer,productRead=false){
  if(!active.current)return;
  // No read starts from a background tab. A completed view remains readable.
  if(isHidden()){if(running.current&&displayed.current)abortRead();else if(running.current||!displayed.current)reset("hidden");setHidden(true);setReadState(state=>state==="never"?"paused":state);return;}
  if(running.current)return;
  const oldOfferId=offer?.offer_id,selected=offer?.shopify_catalog?{product_id:offer.shopify_catalog.product_id,variant_id:offer.shopify_catalog.variant_id,merchant_id:offer.shopify_catalog.merchant_id}:undefined;
  if(offer&&(!selected||offer.source!=="shopify"||offer.card_id!==card_id||!displayed.current?.offers.some(o=>o.offer_id===oldOfferId&&o.shopify_catalog?.product_id===selected.product_id&&o.shopify_catalog?.merchant_id===selected.merchant_id&&o.shopify_catalog?.variant_id===selected.variant_id)))return;
  // "Find other stores" replaces the whole list, so it still needs a current row. A re-read of one exact variant may start from a stale row.
  if(offer&&productRead&&!(Date.parse(offer.fresh_until||"")>Date.now()))return;
  const merge=!!offer&&!productRead,prior=merge?displayed.current:null;
  checks.current++;
  const mine=++generation.current,c=new AbortController();flight.current=c;running.current=true;setPending(true);setReadState("reading");setError("");setNotice("");
  // Refreshing the same search keeps its prices visible until the replacement arrives.
  const sameList=!productRead&&displayed.current?.card_id===card_id&&anchor.current?.query===query;
  const rows=rowsOnScreen();if(!merge&&!sameList)show(null);if(anchor.current?.card_id!==card_id)blockHeight.current=0;anchor.current={card_id,query};
  if(productRead&&rows)markReleased({count:rows,reason:"product"});inflight.current=0;
  if(productRead)offer=undefined;
  try{
   const result=await transport<Research>("commerce/research",{card_id,query,platforms:["shopify"],...(selected?productRead?{shopify_product_request:{product_id:selected.product_id}}:{shopify_request:{product_id:selected.product_id,variant_id:selected.variant_id,merchant_id:selected.merchant_id}}:{})},c.signal);
   if(mine!==generation.current||c.signal.aborted||!active.current)return;
   if(isHidden()){setHidden(true);if(displayed.current)setReadState("interrupted");else reset("hidden");return;}
   validateCommerceResponse("research",result);
   if(result.mode!=="on_demand_research"||result.card_id!==card_id||result.offers.some(o=>o.source!=="shopify"))throw Error("The Shopify check did not match the current printing.");
   if(productRead&&selected&&result.offers.some(o=>o.shopify_catalog?.product_id!==selected.product_id))throw Error("The product check returned a different catalog product.");
   if(selected&&!productRead&&(result.offers.length!==1||['product_id','variant_id','merchant_id'].some(k=>(result.offers[0].shopify_catalog as any)?.[k]!==selected[k as keyof typeof selected])))throw Error("The response did not match the selected merchant and variant. Search again.");
   // The list a re-read belongs to may have been released while the request was out. Never bring it back.
   if(merge&&displayed.current!==prior){setReadState("interrupted");return;}
   if(mine===generation.current&&!c.signal.aborted&&active.current){inflight.current=0;if(merge)exact.current.add(result.offers[0]);show(merge?{...prior!,offers:prior!.offers.map(o=>o.offer_id===oldOfferId?result.offers[0]:o)}:result);setReadState("complete");if(!offer||productRead)markReleased(null);if(productRead){const stores=new Set(result.offers.map(o=>o.shopify_catalog!.merchant_id)),other=[...stores].filter(id=>id!==selected?.merchant_id).length;setNotice(`${stores.size} reported ${stores.size===1?"store":"stores"} returned; ${other} other ${other===1?"store":"stores"} in this response. Review each printing, grade, quantity and image source separately.`);}if(offer&&!productRead){const next=result.offers[0],changed=next.price_minor!==offer.price_minor||next.currency!==offer.currency||next.availability!==offer.availability||JSON.stringify(next.grade)!==JSON.stringify(offer.grade)||next.certificate_number_claim!==offer.certificate_number_claim||JSON.stringify(next.identity_evidence?.claims)!==JSON.stringify(offer.identity_evidence?.claims)||JSON.stringify(next.listing_photos?.map(p=>p.url))!==JSON.stringify(offer.listing_photos?.map(p=>p.url))||JSON.stringify(next.shopify_catalog)!==JSON.stringify(offer.shopify_catalog);setNotice(changed?"This variant’s price, availability or evidence changed. Review the fresh evidence.":"Exact merchant and variant rechecked. This is not a stock reservation or certificate verification.");}}
  }catch(e){
   if(mine===generation.current&&!c.signal.aborted){
    if(isHidden()){setHidden(true);if(displayed.current)setReadState("interrupted");else reset("hidden");return;}
    if(merge){
     // The list stays; only this recheck failed. Say so next to the rows rather than replacing them with an error.
     if((e as {name?:string})?.name==="AbortError")setReadState("interrupted");
     else{setReadState("complete");if(displayed.current===prior)setNotice("That listing could not be rechecked. Its earlier price is still shown; try again, or use Refresh all for a new list.");}
     return;
    }
    if(sameList&&displayed.current){setNotice("Shopify’s refresh failed. Its previous prices are still shown.");}
    if(inflight.current){const n=rowsOnScreen();inflight.current=0;markReleased({count:n,reason:"recheck"});}
    if((e as {name?:string})?.name==="AbortError")setReadState("interrupted");
    else{setReadState("failed");setError(e instanceof Error?e.message:"Shopify did not complete this check.");}
   }
  }finally{if(mine===generation.current){flight.current=null;inflight.current=0;running.current=false;setPending(false);}}
 }
 // Pot's exact read of a listing on screen (a choice, a recheck, a confirmed change) is the newest it knows: the row
 // shows it. Before, a confirmed new price sat beside a price box and a checkout button with the old one
 // (review 2026-12-24). While that read is still current it also beats a newer search row, since the search index can lag
 // the listing (see useShopifyChoice): Refresh brought the old price back. Not a newer exact read, nor a row that says
 // the listing isn't available.
 const adopt=useCallback((offer:Offer)=>{
  const list=displayed.current,e=offer.shopify_catalog,at=Date.parse(offer.observed_at);if(!list||!e||list.card_id!==offer.card_id)return;
  const same=(o:Offer)=>o.offer_id===offer.offer_id&&o.shopify_catalog?.product_id===e.product_id&&o.shopify_catalog?.merchant_id===e.merchant_id&&o.shopify_catalog?.variant_id===e.variant_id;
  const current=Date.parse(offer.fresh_until||"")>Date.now();
  const beaten=(o:Offer)=>o!==offer&&same(o)&&(!(Date.parse(o.observed_at)>at)||current&&o.availability==="available"&&!exact.current.has(o));
  if(list.offers.some(beaten))show({...list,offers:list.offers.map(o=>beaten(o)?offer:o)});
 },[]); // eslint-disable-line react-hooks/exhaustive-deps
 function product(offer:Offer){const a=anchor.current;if(a&&!running.current&&offer.card_id===a.card_id)void check(a.card_id,a.query,offer,true);}
 function detail(offer:Offer){const a=anchor.current;if(a&&!running.current&&offer.card_id===a.card_id)void check(a.card_id,a.query,offer);}
 useEffect(()=>{active.current=enabled;return()=>{active.current=false;generation.current++;flight.current?.abort();displayed.current=null;anchor.current=null;shown.current=0;inflight.current=0;releasedRef.current=null;blockHeight.current=0;running.current=false;};},[enabled]);
 useEffect(()=>{if(!enabled)reset();},[enabled,reset]);
 // The board reads the clock when it renders. Render again when the next row leaves its 60-second price window,
 // and then once a minute, so a stale row shows its age and "Recheck price" without waiting for an unrelated update.
 useEffect(()=>{
  if(!research)return;
  const now=Date.now(),next=research.offers.map(o=>Date.parse(o.fresh_until||"")).filter(t=>Number.isFinite(t)&&t>now).sort((a,b)=>a-b)[0];
  const timer=setTimeout(()=>setTick(n=>n+1),Math.max(250,Math.min(60000,next===undefined?60000:next-now+50)));
  return()=>clearTimeout(timer);
 },[research,tick]);
 useEffect(()=>{
  const visibility=()=>{
   const value=isHidden();setHidden(value);
   if(value){
    if(running.current&&displayed.current)abortRead();
    else if(running.current||!displayed.current)reset("hidden");
   }else setTick(n=>n+1);
  };
  const leavePage=()=>reset();
  const resumePage=(event:PageTransitionEvent)=>{if(event.persisted)leavePage();visibility();};
  visibility();
  document.addEventListener("visibilitychange",visibility);
  window.addEventListener("focus",visibility);
  window.addEventListener("pagehide",leavePage);
  window.addEventListener("pageshow",resumePage);
  return()=>{
   document.removeEventListener("visibilitychange",visibility);
   window.removeEventListener("focus",visibility);
   window.removeEventListener("pagehide",leavePage);
   window.removeEventListener("pageshow",resumePage);
  };
 },[reset]);
 // The card the last check was for, also after its rows were released, and how many checks were started.
 const readFor=useCallback(()=>anchor.current?.card_id??null,[]),started=useCallback(()=>checks.current,[]);
 return {research,released,pending,error,notice,readState,hidden,running,blockHeight,reset,release,check,adopt,readFor,started,detail,product,tick};
}
