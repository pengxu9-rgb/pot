"use client";
import {useCallback,useRef,useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {CommerceTransport} from "@/lib/pokemon/commerceTypes";
export type SoldValue={kind:"raw"|"slab";company:string|null;grade:string|null;enough:boolean;sales:number|null;window_days:number|null;median_minor:number|null;low_minor:number|null;high_minor:number|null;newest_sale:string|null};
export type SoldReference={schema:"pot.sold-reference.v1";card_id:string;status:"matched"|"no_match";reason?:string;checked_at:string;currency:"USD";basis:"completed_sales";rule:{min_sales:number;max_window_days:number};source:{name:string;attribution:string;url:string};pokeinvest?:{id:string;name:string;set:string;page_url:string|null};values?:SoldValue[]};
// Sold-price reference for the card being compared. It lives only in this page's memory, never in chat history.
export default function useSoldReference({enabled,transport=pokemonApi}:{enabled:boolean;transport?:CommerceTransport}){
 const [reference,setReference]=useState<SoldReference|null>(null),[pending,setPending]=useState<string|null>(null),[failure,setFailure]=useState<{card_id:string;message:string}|null>(null);
 const generation=useRef(0),flight=useRef<AbortController|null>(null);
 const reset=useCallback(()=>{generation.current++;flight.current?.abort();flight.current=null;setReference(null);setPending(null);setFailure(null);},[]);
 const load=useCallback(async(card_id:string)=>{
  if(!enabled)return;
  const mine=++generation.current;flight.current?.abort();const c=new AbortController();flight.current=c;
  setReference(prev=>prev?.card_id===card_id?prev:null);setPending(card_id);setFailure(null);
  try{
   const value=await transport<SoldReference>("commerce/reference",{card_id},c.signal);
   if(mine!==generation.current)return;
   if(value?.schema!=="pot.sold-reference.v1"||value.card_id!==card_id||!["matched","no_match"].includes(value.status)||value.currency!=="USD")throw Error("The sold-price check did not match this printing.");
   setReference(value);
  }catch(e){if(mine===generation.current&&(e as {name?:string})?.name!=="AbortError"){setReference(null);setFailure({card_id,message:"Sold prices could not be checked right now."});}}
  finally{if(mine===generation.current){setPending(null);flight.current=null;}}
 },[enabled,transport]);
 // Everything shown belongs to one card: the caller passes the card on screen and gets only that card's state.
 const forCard=useCallback((card_id?:string)=>({reference:reference&&card_id&&reference.card_id===card_id?reference:null,pending:!!card_id&&pending===card_id,error:failure&&card_id&&failure.card_id===card_id?failure.message:""}),[reference,pending,failure]);
 return {forCard,load,reset};
}
