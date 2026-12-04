"use client";
import {useCallback,useRef,useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {CommerceTransport} from "@/lib/pokemon/commerceTypes";
export type SoldValue={kind:"raw"|"slab";company:string|null;grade:string|null;enough:boolean;sales:number|null;window_days:number|null;median_minor:number|null;low_minor:number|null;high_minor:number|null;newest_sale:string|null};
export type SaleEdition="first"|"unlimited";
export type SaleRead={edition?:SaleEdition;history_grade?:string};
export type PricePoint={date:string;price_minor:number;sales:number;window_days:number};
export type SoldReference={schema:"pot.sold-reference.v1";card_id:string;status:"matched"|"no_match";reason?:string;edition?:SaleEdition;edition_choices?:SaleEdition[];history?:{grade:string;points:PricePoint[]};checked_at:string;currency:"USD";basis:"completed_sales";rule:{min_sales:number;max_window_days:number};source:{name:string;attribution:string;url:string};pokeinvest?:{id:string;name:string;set:string;page_url:string|null};values?:SoldValue[]};
// Sold-price reference for the card being compared. It lives only in this page's memory, never in chat history.
export default function useSoldReference({enabled,transport=pokemonApi}:{enabled:boolean;transport?:CommerceTransport}){
 const [reference,setReference]=useState<SoldReference|null>(null),[pending,setPending]=useState<string|null>(null),[failure,setFailure]=useState<{card_id:string;message:string}|null>(null);
 const generation=useRef(0),flight=useRef<AbortController|null>(null);
 const reset=useCallback(()=>{generation.current++;flight.current?.abort();flight.current=null;setReference(null);setPending(null);setFailure(null);},[]);
 const load=useCallback(async(card_id:string, options:SaleRead={})=>{
  if(!enabled)return;
  const mine=++generation.current;flight.current?.abort();const c=new AbortController();flight.current=c;
  setReference(prev=>prev?.card_id===card_id?prev:null);setPending(card_id);setFailure(null);
  try{
   const value=await transport<SoldReference>("commerce/reference",{card_id,...options},c.signal);
   if(mine!==generation.current)return;
   if(value?.schema!=="pot.sold-reference.v1"||value.card_id!==card_id||!["matched","no_match"].includes(value.status)||value.currency!=="USD")throw Error("The sold-price check did not match this printing.");
   if(value.edition!==options.edition || (value.status==="matched" && options.history_grade && value.history?.grade!==options.history_grade))throw Error("The sold-price check did not match this selection.");
   setReference(previous=>{
     if(!previous || previous.card_id!==value.card_id || previous.edition!==value.edition || previous.pokeinvest?.id!==value.pokeinvest?.id || value.status!=="matched")return value;
     return {...value,values:value.values??previous.values,history:value.history??previous.history,
       pokeinvest:value.pokeinvest?{...value.pokeinvest,page_url:value.pokeinvest.page_url??previous.pokeinvest?.page_url??null}:undefined};
   });
  }catch(e){if(mine===generation.current&&(e as {name?:string})?.name!=="AbortError"){setReference(prev=>prev?.card_id===card_id?prev:null);const selected=[options.edition==="first"?"1st Edition":options.edition==="unlimited"?"Unlimited":"",options.history_grade].filter(Boolean).join(" · ");
     setFailure({card_id,message:selected?`Could not check ${selected}. Choose it again to retry.`:"Sold prices could not be checked right now."});}}
  finally{if(mine===generation.current){setPending(null);flight.current=null;}}
 },[enabled,transport]);
 // Everything shown belongs to one card: the caller passes the card on screen and gets only that card's state.
 const forCard=useCallback((card_id?:string)=>({reference:reference&&card_id&&reference.card_id===card_id?reference:null,pending:!!card_id&&pending===card_id,error:failure&&card_id&&failure.card_id===card_id?failure.message:"",onRead:card_id?(options:SaleRead)=>load(card_id,options):undefined}),[reference,pending,failure,load]);
 return {forCard,load,reset};
}
