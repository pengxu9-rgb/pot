"use client";
import {useEffect,useState} from "react";
import {ArrowUpRight} from "lucide-react";
import {OrderForm,type Recovery} from "./BnsSandboxOrder";
import s from "./OrderTimeline.module.css";
const {eventName,loadOrder,receiptHistory}=require("@/lib/pokemon/sandboxOrderRecovery.cjs");
const {declinedOrders,removeDeclined,outsideOrders,markOutside,orderTimeline}=require("@/lib/pokemon/orderTimeline.cjs");

type Row={key:string;kind:"receipt"|"declined"|"outside";at:number;id?:string;url?:string;bought?:boolean;title:string;via:string;ref:string;total:string;
  status:{label:string;tone:string};next:string};
type Store=Pick<Storage,"getItem"|"setItem">;

// Orders as one list: Buy&Ship receipts, declined attempts and listings opened outside Pot.
// The order still settling keeps its own form above the list (pay, refresh, finish), unchanged.
export default function OrderTimeline({partition,storage}:{partition:string|null;storage?:Store|null}){
  const [state,setState]=useState<{current:Recovery|null;rows:Row[];issue:string}|null>(null);
  const store=():Store|null=>storage!==undefined?storage:typeof window==="undefined"?null:window.sessionStorage;
  function refresh(){
    const db=store();let current:Recovery|null=null,receipts=[],issue="";
    if(partition){
      try{current=loadOrder(db,partition);}catch{issue="This tab could not read the order in progress.";}
      try{receipts=receiptHistory(db,partition);}catch{issue=(issue+" This tab could not read its saved receipts.").trim();}
    }
    const declined=partition?declinedOrders(db,partition):[];
    setState({current,issue,rows:orderTimeline({receipts,declined,outside:outsideOrders(db),currentOrderId:current?.order_id??null})});
  }
  useEffect(()=>{
    refresh();
    if(typeof window==="undefined")return;
    window.addEventListener(eventName,refresh);
    return ()=>window.removeEventListener(eventName,refresh);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[partition,storage]);
  if(!state)return <p role="status" className={s.fine}>Reading this tab’s orders…</p>;
  const {current,rows,issue}=state;
  const act=(change:()=>void)=>{change();refresh();};

  return <div className={s.timeline}>
    <p className={s.lede}>Everything you started from Pot in this tab, newest first.</p>
    {issue&&<p role="status" className={s.notice}>{issue}</p>}
    {current&&partition&&<OrderForm key={current.review} partition={partition} review={current.review} quoteId={current.quote_id} amount={current.grand_total}/>}
    {rows.length>0?<ul className={s.cards}>{rows.map(r=><li key={r.key} className={s.card} data-kind={r.kind}>
      <div className={s.top}>
        <span className={s.who}><strong>{r.title}</strong><small>{r.via}</small><small>{r.ref}</small></span>
        <span className={s.side}><strong className={s.total}>{r.total}</strong><span className={s.status} data-tone={r.status.tone}>{r.status.label}</span></span>
      </div>
      <p className={s.next}>{r.next}</p>
      {r.kind==="outside"&&<div className={s.actions}>
        {!r.bought&&<button type="button" className={s.primary} onClick={()=>act(()=>markOutside(store(),r.id,true))}>Mark as bought</button>}
        {r.url&&<a className={s.secondary} href={r.url} target="_blank" rel="noopener noreferrer">Open listing<ArrowUpRight size={14} aria-hidden="true"/></a>}
        <button type="button" className={s.secondary} onClick={()=>act(()=>markOutside(store(),r.id,null))}>Remove</button>
      </div>}
      {r.kind==="declined"&&partition&&<div className={s.actions}>
        <button type="button" className={s.secondary} onClick={()=>act(()=>removeDeclined(store(),partition,r.at))}>Remove</button>
      </div>}
    </li>)}</ul>:!current&&<div className={s.empty}><h3>No orders yet</h3>
      <p>Orders you place through Buy&amp;Ship appear here. Listings you open on eBay or a store’s site appear too, so you can note whether you bought them.</p></div>}
    {!partition&&<p className={s.fine}>Buy&amp;Ship ordering isn’t open for this account, so only listings you opened elsewhere appear here.</p>}
  </div>;
}
