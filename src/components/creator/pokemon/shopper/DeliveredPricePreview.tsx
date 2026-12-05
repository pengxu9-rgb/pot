"use client";
import {useEffect,useState} from "react";
import type {Money,Offer} from "@/lib/pokemon/commerceTypes";


const {money}=require("@/lib/pokemon/mobileAgent.cjs");
type Destination={country:string;state?:string};
export type DeliveredPreview={card_id:string;offer_id:string;observed_at:string;currency:string;price_minor:number;
  destination:Destination;grand_total:Money;expires_at:string};

export default function DeliveredPricePreview({offer,cardId,destination,conversationId,readPreview}:{
  offer:Offer;cardId:string;destination:Destination;conversationId:string|null;
  readPreview:(payload:unknown,signal:AbortSignal)=>Promise<DeliveredPreview>;
}) {
  const {offer_id,observed_at,price_minor,currency,fresh_until}=offer;
  const {country,state}=destination;
  const key=JSON.stringify([conversationId,cardId,offer_id,observed_at,price_minor,currency,fresh_until,country,state]);
  const [result,setResult]=useState<{key:string;total?:Money;until?:number}|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    let expiry:number|undefined;
    async function read(){
      try {
        const dest=state?{country,state}:{country};
        const reply=await readPreview({
          card_id:cardId,offer_id,expected_observed_at:observed_at,expected_price_minor:price_minor,currency,destination:dest,
          ...(conversationId?{conversation_id:conversationId}:{comparison_action:window.crypto.randomUUID()}),
        },controller.signal);
        if(controller.signal.aborted)return;
        const until=Math.min(Date.parse(reply.expires_at),Date.parse(fresh_until||""));
        const total=reply.grand_total;
        if(reply.card_id!==cardId||reply.offer_id!==offer_id||reply.observed_at!==observed_at||
          reply.price_minor!==price_minor||reply.currency!==currency||reply.destination?.country!==country||
          reply.destination.state!==state||!Number.isFinite(until)||until<=Date.now()||
          !total||!Number.isSafeInteger(total.subunit_amount)||total.subunit_amount<0||!/^[A-Z]{3}$/.test(total.currency)){
          setResult({key});return;
        }
        setResult({key,total,until});
        expiry=window.setTimeout(()=>setResult({key}),until-Date.now());
      } catch {
        if(!controller.signal.aborted)setResult({key});
      }
    }
    // Allow quick filter changes and development effect remounts to settle before using a provider read.
    const start=window.setTimeout(()=>void read(),200);
    return ()=>{window.clearTimeout(start);window.clearTimeout(expiry);controller.abort();};
  },[key,cardId,offer_id,observed_at,price_minor,currency,fresh_until,country,state,conversationId,readPreview]);

  const destinationLabel=state?`${state}, ${country}`:country;
  if(result?.key!==key)return <small role="status">Checking delivery to {destinationLabel}…</small>;
  if(!result.total||!result.until||result.until<=Date.now())return null;
  return <small role="status"><strong>{money(result.total.subunit_amount,result.total.currency)} {result.total.currency}</strong> delivered to {destinationLabel}</small>;
}
