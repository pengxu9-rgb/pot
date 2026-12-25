"use client";
import {useEffect,useState,type ReactNode} from "react";
import s from "./HubQuote.module.css";
const {countdown}=require("@/lib/pokemon/quoteState.cjs");

export type QuoteStep={step:string;title?:string;note?:string;retry?:boolean;watch?:boolean;endsAt?:number;secondsLeft?:number};

// The exact-price step inside the card hub's offer detail. The quote review and
// order form are passed in as children and keep their own controls and checks.
export default function HubQuote({state,busy,onRetry,retryLabel="Get a new price",onWatch,watching,onBack,children}:{
  state:QuoteStep;busy:boolean;onRetry?:()=>void;retryLabel?:string;onWatch?:()=>void;watching?:boolean;onBack?:()=>void;children?:ReactNode;
}){
  const [now,setNow]=useState(()=>Date.now());
  const ticking=state.step==="ready"&&Number.isFinite(state.endsAt);
  useEffect(()=>{
    if(!ticking)return;
    const timer=window.setInterval(()=>setNow(Date.now()),1000);
    return ()=>window.clearInterval(timer);
  },[ticking]);
  const left=ticking?Math.max(0,Math.floor((state.endsAt!-now)/1000)):0;
  // The hold can run out while the shopper reads: the page says so before the provider is asked again.
  const view:QuoteStep=ticking&&left<=0?{step:"expired",title:"This price expired",note:"Prices hold for a short time and may have changed since. Get a new price to continue.",retry:true}:state;

  if(view.step==="getting")return <div className={s.panel} role="status" aria-live="polite">
    <span className={s.label}>{view.title}</span>
    <div className={s.bar} aria-hidden="true"><span/></div>
    <p className={s.note}>{view.note}</p>
  </div>;

  if(view.step==="ready"||view.step==="variant")return <div className={s.panel}>
    <div className={s.head}>
      <span className={s.label}>{view.title}</span>
      {view.step==="ready"&&<span className={s.hold} data-low={left<120} aria-label={`Price holds for ${countdown(left)}`}>Holds {countdown(left)}</span>}
    </div>
    <p className={s.note}>{view.note}</p>
    <div className={s.review}>{children}</div>
  </div>;

  return <div className={s.panel} data-problem={view.step} role="alert">
    <strong className={s.problem}>{view.title}</strong>
    <p className={s.note}>{view.note}</p>
    <div className={s.actions}>
      {view.retry&&onRetry&&<button type="button" className={s.primary} disabled={busy} onClick={onRetry}>{retryLabel}</button>}
      {view.watch&&onWatch&&!watching&&<button type="button" className={view.retry?s.secondary:s.primary} disabled={busy} onClick={onWatch}>Watch this card</button>}
      {onBack&&<button type="button" className={s.secondary} onClick={onBack}>Back to offers</button>}
    </div>
  </div>;
}
