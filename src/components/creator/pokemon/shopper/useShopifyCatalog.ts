"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {Offer,Research,CommerceTransport} from "@/lib/pokemon/commerceTypes";
const {validateCommerceResponse}=require("@/lib/pokemon/commerceContract.cjs");
const {TTL}=require("@/lib/pokemon/shopifyCatalog.cjs");
export default function useShopifyCatalog({enabled,transport=pokemonApi}:{enabled:boolean;transport?:CommerceTransport}){
 const [research,setResearch]=useState<Research|null>(null),[pending,setPending]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const flight=useRef<AbortController|null>(null),generation=useRef(0),running=useRef(false),anchor=useRef<{card_id:string;query:string}|null>(null);
 const active=useRef(enabled);active.current=enabled;
 const reset=useCallback(()=>{generation.current++;flight.current?.abort();running.current=false;setPending(false);setResearch(null);setError("");setNotice("");anchor.current=null;},[]);
 async function check(card_id:string,query:string,offer?:Offer){
  if(!active.current||running.current)return;
  const selected=offer?.shopify_catalog;
  if(offer&&(!selected||offer.source!=="shopify"||offer.card_id!==card_id))return;
  const mine=++generation.current,c=new AbortController();flight.current=c;running.current=true;setPending(true);setError("");setNotice("");
  // Release every earlier response before IO, including the prior detail.
  setResearch(null);anchor.current={card_id,query};
  try{
   const result=await transport<Research>("commerce/research",{card_id,query,platforms:["shopify"],...(selected?{shopify_request:{product_id:selected.product_id,variant_id:selected.variant_id,merchant_id:selected.merchant_id}}:{})},c.signal);
   validateCommerceResponse("research",result);
   if(result.mode!=="on_demand_research"||result.card_id!==card_id||result.offers.some(o=>o.source!=="shopify"))throw Error("The Shopify check did not match the current printing.");
   if(selected&&(result.offers.length!==1||['product_id','variant_id','merchant_id'].some(k=>(result.offers[0].shopify_catalog as any)?.[k]!==selected[k as keyof typeof selected])))throw Error("The response did not match the selected merchant and variant. Search again.");
   if(mine===generation.current&&!c.signal.aborted&&active.current){setResearch(result);if(offer){const next=result.offers[0],changed=next.price_minor!==offer.price_minor||next.currency!==offer.currency||next.availability!==offer.availability||JSON.stringify(next.grade)!==JSON.stringify(offer.grade)||next.certificate_number_claim!==offer.certificate_number_claim||JSON.stringify(next.identity_evidence?.claims)!==JSON.stringify(offer.identity_evidence?.claims)||JSON.stringify(next.listing_photos?.map(p=>p.url))!==JSON.stringify(offer.listing_photos?.map(p=>p.url))||JSON.stringify(next.shopify_catalog)!==JSON.stringify(offer.shopify_catalog);setNotice(changed?"This variant’s price, availability or evidence changed. Review the fresh evidence.":"Exact merchant and variant rechecked. This is not a stock reservation or certificate verification.");}}
  }catch(e){if(mine===generation.current&&!c.signal.aborted)setError(e instanceof Error?e.message:"Shopify did not complete this check.");}
  finally{if(mine===generation.current){running.current=false;setPending(false);}}
 }
 function detail(offer:Offer){const a=anchor.current;if(a&&!running.current&&offer.card_id===a.card_id)void check(a.card_id,a.query,offer);}
 useEffect(()=>()=>{generation.current++;flight.current?.abort();},[]);
 useEffect(()=>{if(!enabled)reset();},[enabled,reset]);
 useEffect(()=>{
  if(!research)return;
  const timer=setTimeout(()=>{setResearch(null);setError("Shopify observations expired. Run a fresh check to see current prices and images.");},Math.max(0,Math.min(TTL,Date.parse(research.checked_at)+TTL-Date.now())));
  return()=>clearTimeout(timer);
 },[research]);
 useEffect(()=>{const hidden=()=>{if(document.visibilityState==="hidden")reset();};document.addEventListener("visibilitychange",hidden);return()=>document.removeEventListener("visibilitychange",hidden);},[reset]);
 return {research,pending,error,notice,running,reset,check,detail};
}
