"use client";

import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from "react";
import type {Money} from "@/lib/pokemon/commerceTypes";
import styles from "./PartnerHandoff.module.css";
const contract=require("@/lib/pokemon/partnerHandoff.cjs");

type Request={request_id:string;card_id:string;search:string;currency:"USD";limit_minor:number;destination:"US-CA"};
type Binding={quote_id:string;amount_minor:number;marketplace:string;listing_id:string};
type Receipt={order_id:string;status:string};
type Saved={request:Request;binding:Binding|null;receipt:Receipt|null;closed:boolean};
export type PartnerSelection={cardId?:string;source:string;listingId:string;listingUrl:string;quotedUrl:string};
type Basis={quoteId:string;amount:Money;destination?:{country:string;state?:string};selection?:PartnerSelection};
export type PartnerOrderClaim={origin:string;request_id:string;card_id:string;limit_minor:number;
  marketplace:string;listing_id:string;quote_id:string;amount_minor:number};
type Status={quoteId:string;orderId:string;amount?:Money;status?:string};
type Bridge={
  origin:string;pending:Request|null;active:Saved|null;error:string;
  accept:()=>boolean;close:()=>void;
  beforeOrder:(basis:Basis,action:{recovery:boolean;lookup:boolean})=>string|null;
  orderClaim:()=>PartnerOrderClaim|null;
  recordStatus:(value:Status)=>{origin:string;requestId:string}|null;
};
const empty:Bridge={origin:"",pending:null,active:null,error:"",accept:()=>false,close:()=>{},beforeOrder:()=>null,orderClaim:()=>null,recordStatus:()=>null};
const Context=createContext<Bridge>(empty);
export const usePartnerHandoff=()=>useContext(Context);

export function PartnerHandoffProvider({origin,partition,children}:{origin:string;partition:string;children:ReactNode}){
  const [pending,setPending]=useState<Request|null>(null);
  const [saved,setSaved]=useState<Saved|null>(null);
  const [error,setError]=useState("");
  const current=useRef<Saved|null>(null);
  const incoming=useRef<Request|null>(null);
  const ready=useRef(false);
  const verifiedQuote=useRef<string|null>(null);
  const peer=useRef<Window|null>(null);
  const key="pot.web-partner.v1."+partition+"."+origin;

  function persist(next:Saved) {
    try {sessionStorage.setItem(key,JSON.stringify(next));}
    catch {setError("This tab could not save the partner request.");return false;}
    current.current=next;setSaved(next);setError("");return true;
  }
  function send(row:Saved){
    const output=contract.publicResult(row,verifiedQuote.current===row.binding?.quote_id);
    if(output && peer.current && window.opener===peer.current)peer.current.postMessage(output,origin);
  }
  useEffect(()=>{
    function receive(event:MessageEvent){
      const m=contract.inbound(event,window.opener,origin);
      if(!m || !ready.current)return;
      const row=current.current;
      if(m.type==="read"){
        if(row && row.request.request_id===m.request_id && peer.current===event.source && !row.closed)send(row);
        return;
      }
      if(row && !row.closed){
        if(contract.sameRequest(m.request,row.request)){peer.current=event.source as Window;send(row);}
        return;
      }
      if(row?.request.request_id===m.request.request_id || incoming.current && !contract.sameRequest(incoming.current,m.request))return;
      peer.current=event.source as Window;incoming.current=m.request;setPending(m.request);
    }
    try{
      const text=sessionStorage.getItem(key);
      const old=text===null?null:JSON.parse(text);
      if(text!==null&&!contract.validStored(old))throw Error();
      current.current=old;setSaved(old);verifiedQuote.current=null;ready.current=true;
    } catch {setError("This tab could not restore its partner request. Open a fresh shopper tab.");}
    window.addEventListener("message",receive);
    return ()=>{window.removeEventListener("message",receive);ready.current=false;peer.current=null;incoming.current=null;};
  // Each provider is keyed by the authenticated partition and registered origin.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key,origin]);

  function accept(){
    if(!incoming.current || !peer.current || !ready.current)return false;
    const next:Saved={request:incoming.current,binding:null,receipt:null,closed:false};
    if(!persist(next))return false;
    incoming.current=null;setPending(null);send(next);return true;
  }
  function close(){
    if(!ready.current)return;
    const row=current.current;
    if(incoming.current){
      if(!persist({request:incoming.current,binding:null,receipt:null,closed:true}))return;
    }else if(row && !persist({...row,closed:true}))return;
    peer.current=null;incoming.current=null;setPending(null);
  }
  function beforeOrder(basis:Basis,action:{recovery:boolean;lookup:boolean}){
    if(action.lookup)return null;
    if(!ready.current)return "The partner request state could not be checked.";
    if(incoming.current)return "Accept or dismiss the incoming partner request first.";
    const result=contract.prepare(current.current,basis,action);
    if(result.issue)return result.issue;
    if(result.row!==current.current && !persist(result.row))return "Save the partner request before ordering.";
    return null;
  }
  function recordStatus(value:Status){
    const row=current.current;
    if(!row || row.closed)return null;
    const receipt:Receipt|null=contract.validatedReceipt(row.binding,row.receipt,value);
    if(!receipt)return null;
    const next={...row,receipt};
    if(!persist(next))return null;
    verifiedQuote.current=value.quoteId;
    send(next);
    return {origin,requestId:row.request.request_id};
  }
  return <Context.Provider value={{origin,pending,active:saved?.closed?null:saved,error,accept,close,beforeOrder,orderClaim:()=>contract.orderClaim(origin,current.current),recordStatus}}>{children}</Context.Provider>;
}

export function PartnerRequestBanner({onSearch,disabled=false}:{onSearch:(query:string)=>void;disabled?:boolean}){
  const b=usePartnerHandoff();
  const req=b.pending||b.active?.request;
  if(!req)return b.error?<p className={styles.banner} role="status">{b.error}</p>:null;
  const amount=new Intl.NumberFormat("en-US",{style:"currency",currency:req.currency}).format(req.limit_minor/100);
  return <aside className={styles.banner} aria-label="Partner purchase request">
    <strong>{new URL(b.origin).host}</strong>
    <p>{req.card_id} · Up to {amount} delivered to California</p>
    {b.pending?<><p>Your selected listing, delivered total and sandbox order status will be shared with this app.</p>
      <button type="button" disabled={disabled} onClick={()=>{if(b.accept())onSearch(req.search);}}>Accept request and find card</button>
      <button type="button" onClick={b.close}>Decline</button></>:<>
      <p>{b.active?.receipt?"Buy&Ship order "+b.active.receipt.order_id+" · "+b.active.receipt.status:
        b.active?.binding?"Waiting for the selected quote’s order receipt.":"Choose a seller to review its delivered quote."}</p>
      {!b.active?.binding && <button type="button" disabled={disabled} onClick={()=>onSearch(req.search)}>Find requested card</button>}
      <button type="button" onClick={b.close}>End partner sharing</button></>}
    {b.error && <p role="status">{b.error}</p>}
  </aside>;
}
