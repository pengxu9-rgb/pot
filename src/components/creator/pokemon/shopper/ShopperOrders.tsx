"use client";

import { useEffect, useState } from "react";
import type { Money } from "@/lib/pokemon/commerceTypes";
import { OrderForm, type Recovery, type SourceListing } from "./BnsSandboxOrder";
import s from "./ShopperOrders.module.css";

const {eventName,loadOrder,receiptHistory}=require("@/lib/pokemon/sandboxOrderRecovery.cjs");
const {money}=require("@/lib/pokemon/mobileAgent.cjs");

type Summary = {
  order_id:string; quote_id:string; grand_total:Money;
  status:string; checked_at:number; listing?:SourceListing; partner?:{origin:string;requestId:string};
};
const statusLabels:Record<string,string>={CREATED:"Created",IN_PROGRESS:"In progress",COMPLETED:"Completed",CLOSED:"Closed"};
const stamp = new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"});

function SavedReceipt({item}:{item:Summary}) {
  const listing=item.listing;
  const price=money(item.grand_total.subunit_amount,item.grand_total.currency)+" "+item.grand_total.currency;
  return <details className={s.saved}>
    <summary>
      <span className={s.summaryCopy}><strong>{listing?.title || "Buy&Ship sandbox order"}</strong><small>#{item.order_id} · {statusLabels[item.status]}</small></span>
      <strong className={s.amount}>{price}</strong>
    </summary>
    <dl>
      {item.partner && <><div><dt>Requesting app or agent</dt><dd>{item.partner.origin}</dd></div><div><dt>Partner request</dt><dd>{item.partner.requestId}</dd></div></>}
      <div><dt>Checkout provider</dt><dd>Buy&amp;Ship sandbox</dd></div>
      {listing && <div><dt>Selected listing</dt><dd>{listing.source==="snkrdunk"?"SNKRDUNK":"Mercari"} · #{listing.native_id}</dd></div>}
      <div><dt>Quote ID</dt><dd>{item.quote_id}</dd></div>
      <div><dt>Last provider check</dt><dd><time dateTime={new Date(item.checked_at).toISOString()}>{stamp.format(item.checked_at)}</time></dd></div>
    </dl>
  </details>;
}

function TabReceipts({partition}:{partition:string}) {
  const [loaded,setLoaded]=useState(false);
  const [current,setCurrent]=useState<Recovery|null>(null);
  const [history,setHistory]=useState<Summary[]>([]);
  const [issue,setIssue]=useState("");

  useEffect(()=>{
    function refresh(){
      let problem="";
      try {setCurrent(loadOrder(window.sessionStorage,partition));}
      catch {setCurrent(null);problem="This tab could not read the order recovery record.";}
      try {setHistory(receiptHistory(window.sessionStorage,partition));}
      catch {setHistory([]);problem+=" This tab could not read its saved receipt history.";}
      setIssue(problem.trim());
      setLoaded(true);
    }
    refresh();
    window.addEventListener(eventName,refresh);
    return ()=>window.removeEventListener(eventName,refresh);
  },[partition]);

  if(!loaded)return <p role="status" className={s.description}>Reading this tab’s receipts…</p>;
  const archived=history.filter(item=>item.order_id!==current?.order_id);
  return <div className={s.workspace}>
    {issue && <p role="status" className={s.notice}>{issue}</p>}
    {current && <OrderForm key={current.review} partition={partition} review={current.review}
      quoteId={current.quote_id} amount={current.grand_total} lastRead={history.find(item=>item.order_id===current.order_id)}/>}
    {archived.length>0 &&
      <section aria-label="Saved Buy&Ship receipts"><h2>Saved receipts</h2>
        <p className={s.description}>Last status reported by Buy&amp;Ship for orders reviewed in this tab.</p>
        {archived.map(item=><SavedReceipt key={item.order_id} item={item}/>)}
      </section>}
    {!current && !history.length && !issue && <div className={s.blank}><h2>No receipts in this tab yet</h2>
      <p>Choose a seller offer and approve its delivered quote. Your Buy&amp;Ship sandbox order will appear here.</p></div>}
  </div>;
}

export default function ShopperOrders({partition}:{partition:string|null}) {
  if(!partition)return <div className={s.blank}><h2>Sandbox checkout is unavailable</h2>
    <p>This shopper session supports card research. Buy&amp;Ship order receipts are available in an invited checkout session.</p></div>;
  return <TabReceipts key={partition} partition={partition}/>;
}
