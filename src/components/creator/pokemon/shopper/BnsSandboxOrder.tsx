"use client";
import { useEffect, useRef, useState } from "react";
import type { Money, Quote, SandboxRecipient } from "@/lib/pokemon/commerceTypes";
import s from "../live/BnsReview.module.css";

const { money } = require("@/lib/pokemon/mobileAgent.cjs");
const { validOrderResult } = require("@/lib/pokemon/sandboxOrderContract.cjs");
const {loadOrder, saveOrder, clearOrder, eventName} = require("@/lib/pokemon/sandboxOrderRecovery.cjs");
type PaymentProblem = { payment_issue?: "payment_unavailable" | "payment_refused" | "order_lookup_pending"; payment_retry_proof?: string };
type Receipt = PaymentProblem & { order_id: string; quote_id: string; status?: string; grand_total?: Money; receipt_proof: string;
  payment?: {next_action:{type:"redirect_to_url"; url:string; expires_at:string}} };
type Recovery = PaymentProblem & {review: string; quote_id: string; grand_total: Money; order_id?: string; receipt_proof?: string};
const messages: Record<string, string> = {
  order_scope_unavailable: "Sandbox ordering is unavailable for this account.",
  order_review_invalid: "This sandbox review could not be verified. Check the order with Buy&Ship before trying another quote.",
  order_conflict: "An order already exists with different details. Check the existing order with Buy&Ship.",
  order_rejected: "Buy&Ship declined this sandbox order.",
  order_rate_limited: "Buy&Ship is rate limiting requests. Wait before trying again.",
  quote_expired: "The quote expired. Request a new quote and review its total.",
};
function useStoredOrder(partition: string) {
  const [row,setRow]=useState<Recovery|null>(null);
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    function read() {
      try { setRow(loadOrder(window.sessionStorage,partition));setReady(true); }
      catch { setReady(false); }
    }
    read();window.addEventListener(eventName,read);
    return ()=>window.removeEventListener(eventName,read);
  },[partition]);
  return {row,ready};
}

export function BnsSandboxResume({partition}:{partition:string}) {
  const {row}=useStoredOrder(partition);
  if (!row) return null;
  return <OrderForm key={row.review} partition={partition} review={row.review} quoteId={row.quote_id} amount={row.grand_total}/>;
}

export default function BnsSandboxOrder({partition, review, recipient, quote, selectionExpiresAt, clock, title}:{
  partition:string; review: string; recipient: SandboxRecipient; quote: Quote["buyship"]; selectionExpiresAt?: string; clock: number; title: string;
}) {
  if (!quote.destination || !["US","HK"].includes(quote.destination.country)) return null;
  const expiresAt = Math.min(Date.parse(quote.expires_at), selectionExpiresAt ? Date.parse(selectionExpiresAt) : Infinity);
  return <OrderForm key={review} partition={partition} review={review} quoteId={quote.quote_id} amount={quote.grand_total}
    fresh={{title,recipient,destination:quote.destination,variant:quote.variant_key,expiresAt,clock}}/>;
}

type Fresh = {title:string;recipient:SandboxRecipient;destination:{country:string;state?:string};variant?:string;expiresAt:number;clock:number};
export function OrderForm({partition,review,quoteId,amount,fresh}:{
  partition:string;review:string;quoteId:string;amount:Money;fresh?:Fresh;
}) {
  const {row,ready}=useStoredOrder(partition);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [message, setMessage] = useState("");
  const [memory, setMemory] = useState<Recovery | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const lock = useRef(false);
  const [conflict,setConflict]=useState(false);
  const total = money(amount.subunit_amount, amount.currency) + " " + amount.currency;
  const stale = !fresh || !Number.isFinite(fresh.expiresAt) || fresh.clock >= fresh.expiresAt;
  const other = !!row && row.review !== review;
  const saved = !other ? (memory ?? row) : null;
  const statusCheck = !!saved?.order_id;
  const action = receipt?.payment?.next_action;
  const expiry = action ? Date.parse(action.expires_at) : 0;
  const [time,setTime] = useState(Date.now);
  useEffect(() => {
    if (!expiry) return;
    const remaining = expiry - Date.now();
    if (remaining <= 0) { setTime(Date.now()); return; }
    const timer = window.setTimeout(() => setTime(Date.now()), Math.min(remaining + 1, 2147483647));
    return () => window.clearTimeout(timer);
  },[expiry]);
  const issue = saved?.payment_issue;
  const knownOrderId = receipt?.order_id ?? saved?.order_id;
  function retire(){
    try { clearOrder(window.sessionStorage,partition,review);window.dispatchEvent(new Event(eventName)); }
    catch { setMessage("This tab could not update its order recovery record."); }
  }

  async function submit(retryPayment = false) {
    if (lock.current || !ready || terminal) return;
    let previous:Recovery|null;
    const basis:Recovery={review,quote_id:quoteId,grand_total:amount};
    try {
      try { previous=loadOrder(window.sessionStorage,partition); }
      catch (error) { if (!memory) throw error; previous=memory; }
      if (previous && previous.review!==review) { setMessage("Return to the shopper home to recover the previous order first.");return; }
      if (memory) previous=memory;
      if (!previous) {
        if (!fresh || !confirmed || stale || Date.now()>=fresh.expiresAt) return;
        saveOrder(window.sessionStorage,partition,basis);
        window.dispatchEvent(new Event(eventName));
      }
    } catch { setMessage("This tab cannot keep an order recovery record. The request was not sent.");return; }
    lock.current = true;
    setPending(true);setMessage("");
    if (retryPayment && (conflict || !previous?.order_id || !previous?.payment_retry_proof || previous.payment_issue !== "payment_unavailable")) {
      lock.current=false;setPending(false);return;
    }
    const lookup=!!previous?.order_id && !retryPayment;
    try {
      const operation = lookup ? "sandbox-order-status" : "sandbox-order";
      const payload = lookup ? {review,order_id:previous!.order_id,receipt_proof:previous!.receipt_proof}
        : retryPayment ? {review,confirmed:true,order_id:previous!.order_id,payment_retry_proof:previous!.payment_retry_proof}
        : {review,confirmed:true,...(previous ? {retry:true} : {})};
      const response = await fetch("/api/creator-agent/pokemon-collector/commerce/" + operation, {
        method:"POST", cache:"no-store", redirect:"error", credentials:"same-origin",
        headers:{"Content-Type":"application/json", "X-Collector-Intent":"decision"},
        body:JSON.stringify(payload), signal:AbortSignal.timeout(45000),
      });
      const value = await response.json();
      if (!response.ok && typeof value?.error==="string" && Object.hasOwn(messages,value.error)) {
        setMessage(messages[value.error]);
        if (value.error==="order_conflict" || value.error==="order_review_invalid") {
          setConflict(true);setReceipt(null);
          if (previous?.order_id) {
            const readOnly={...basis,order_id:previous.order_id,receipt_proof:previous.receipt_proof};
            setMemory(readOnly);
            try {saveOrder(window.sessionStorage,partition,readOnly);window.dispatchEvent(new Event(eventName));} catch { /* In-memory receipt remains read-only. */ }
          } else setTerminal(true);
        }
        if (!previous?.order_id && !lookup && (value.error==="order_rejected" || value.error==="quote_expired")) {
          setTerminal(true);retire();
        }
        return;
      }
      if (!response.ok || !validOrderResult(value) || value.quote_id !== quoteId ||
          previous?.order_id && value.order_id !== previous.order_id || value.grand_total && (value.grand_total.currency !== amount.currency ||
          value.grand_total.subunit_amount !== amount.subunit_amount)) throw Error();
      const next:Recovery={...basis,order_id:value.order_id,receipt_proof:value.receipt_proof};
      if (value.payment_issue || (!value.payment && value.status==="CREATED" && previous?.payment_issue && previous.payment_issue!=="order_lookup_pending")) {
        next.payment_issue=value.payment_issue ?? previous!.payment_issue;
        if (next.payment_issue==="payment_unavailable") next.payment_retry_proof=value.payment_retry_proof ?? previous?.payment_retry_proof;
      }
      setConflict(false);setReceipt(value);setMemory(next);
      try {
        saveOrder(window.sessionStorage,partition,next);
        window.dispatchEvent(new Event(eventName));
      } catch {
        setMessage("Keep this tab open and record the order ID. The receipt could not be saved for reload.");
        return;
      }
      if (lookup) setMessage("Order status refreshed.");
    } catch {
      setMessage(lookup ? "Status refresh was unavailable. Try reading this order again." :
        "The order result is unknown. Retry this same quote to recover the order if Buy&Ship created it.");
    } finally { lock.current = false;setPending(false); }
  }

  if (other) return <p role="status" className={s.notice}>Return to the shopper home to recover your previous sandbox order before confirming another quote.</p>;
  return <section className={s.review} aria-label="Sandbox order">
    <span className={s.eyebrow}>BUY&amp;SHIP SANDBOX</span>
    <h3>{receipt ? "Sandbox order receipt" : saved ? "Resume your sandbox order" : "Review your test order"}</h3>
    {fresh && <p><strong>{fresh.title}</strong> · Quantity 1{fresh.variant && <> · Option {fresh.variant}</>}</p>}
    <dl><div className={s.total}><dt>{saved && !receipt?.grand_total ? "Previously reviewed total" : "Delivered total"}</dt><dd>{total}</dd></div>
      {knownOrderId && <><div><dt>Order ID</dt><dd>{knownOrderId}</dd></div>
        <div><dt>Status</dt><dd>{receipt?.status ?? "Awaiting status verification"}</dd></div></>}
      <div><dt>Quote ID</dt><dd>{quoteId}</dd></div></dl>
    {!saved && fresh && <>
      <h4>Test recipient</h4>
      <p>{fresh.recipient.recipient_name}<br/>{fresh.recipient.address_line1}<br/>
        {[fresh.recipient.city,fresh.recipient.state].filter(Boolean).join(", ")} {fresh.recipient.postal_code}<br/>
        {fresh.recipient.country} · {fresh.recipient.phone_number}<br/>{fresh.recipient.email}</p>
      {!terminal && <label className={s.variant}><input type="checkbox" checked={confirmed}
        disabled={pending || stale || !ready} onChange={event=>setConfirmed(event.target.checked)}/>
        <span>I confirm this sandbox order for {total} using the test recipient above.</span></label>}
      {stale && !terminal && <p>Quote or listing selection expired. Request a fresh quote to continue.</p>}
    </>}
    {saved && !receipt && !pending && !message && <p>{statusCheck ? "Read back this order to see its current status." :
      "A submission was started in this tab. Use the original quote to recover its outcome."}</p>}
    {!ready && <p role="status">Tab recovery storage must be available before placing a sandbox order.</p>}
    {action && expiry > Math.max(time,Date.now()) && <p><a href={action.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
      onClick={event=>{if(Date.now()>=expiry){event.preventDefault();setTime(Date.now());}}}>Open test checkout</a></p>}
    {action && expiry <= Math.max(time,Date.now()) && <p>The payment link expired. Refresh the order status.</p>}
    {issue==="order_lookup_pending" && <p>Refresh the order status to verify the receipt for this quote.</p>}
    {issue==="payment_refused" && <p>Buy&amp;Ship created this order but could not open checkout. Contact Buy&amp;Ship with the order ID.</p>}
    {!conflict && issue==="payment_unavailable" && <button type="button" disabled={pending || !ready} onClick={()=>void submit(true)}>Retry payment link for this order</button>}
    {message && <p role="status" className={s.notice}>{message}</p>}
    <button type="button" onClick={()=>void submit()} disabled={!ready || pending || terminal || (!saved && (stale || !confirmed))}>
      {pending ? "Checking with Buy&Ship…" : statusCheck ? "Refresh order status" : saved ? "Retry same sandbox order" : "Place sandbox order"}
    </button>
    {receipt && !pending && <button type="button" onClick={()=>{retire();setReceipt(null);setMemory(null);setConfirmed(false);setTerminal(true);}}>Finish order review</button>}
  </section>;
}
