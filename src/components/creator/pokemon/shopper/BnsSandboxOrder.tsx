"use client";
import { useEffect, useRef, useState } from "react";
import type { Money, Offer, Quote, SandboxRecipient } from "@/lib/pokemon/commerceTypes";
import s from "./ShopperOrders.module.css";
import {usePartnerHandoff,type PartnerSelection,type PartnerOrderClaim} from "./PartnerHandoff";

const { money } = require("@/lib/pokemon/mobileAgent.cjs");
const { orderBudgetIssue } = require("@/lib/pokemon/shopperRequest.cjs");
const { validOrderResult } = require("@/lib/pokemon/sandboxOrderContract.cjs");
const {loadOrder, saveOrder, clearOrder, eventName, listingSummary, recordReceipt} = require("@/lib/pokemon/sandboxOrderRecovery.cjs");
const {recordDeclined} = require("@/lib/pokemon/orderTimeline.cjs");
type PaymentProblem = { payment_issue?: "payment_unavailable" | "payment_refused" | "order_lookup_pending"; payment_retry_proof?: string };
type Receipt = PaymentProblem & { order_id: string; quote_id: string; status?: string; grand_total?: Money; receipt_proof: string;
  payment?: {next_action:{type:"redirect_to_url"; url:string; expires_at:string}} };
export type SourceListing = Pick<Offer,"native_id" | "title"> & {source:"snkrdunk"|"mercari"};
export type Recovery = PaymentProblem & {comparison_checkout?:true;conversation_id?:string;partner_claim?:PartnerOrderClaim;listing?:SourceListing;review: string; quote_id: string; grand_total: Money; order_id?: string; receipt_proof?: string};
const messages: Record<string, string> = {
  partner_connection_disabled: "Partner checkout is disabled for this release.",
  partner_request_claimed: "This partner request is already bound to another reviewed quote. Reopen the original order in its shopper tab.",
  partner_claim_unavailable: "Pot could not verify the shared partner request. Retry this same quote.",
  order_budget_exceeded: "The delivered total exceeds this conversation’s current budget. Choose another quote or update your shopping preferences.",
  order_budget_currency: "The delivered quote and the conversation budget use different currencies. Review your budget currency before placing this order.",
  order_brief_unavailable: "The original buying brief could not be verified. Reopen the original chat and request a new quote. If a previous attempt has an unknown outcome, recover that attempt first.",
  order_read_unavailable: "Buy&Ship has not confirmed an existing order for this quote. Check the order outcome before starting another quote.",
  order_scope_unavailable: "Ordering is unavailable for this account.",
  order_review_invalid: "This order review could not be verified. Check the order with Buy&Ship before trying another quote.",
  order_conflict: "An order already exists with different details. Check the existing order with Buy&Ship.",
  order_rejected: "Buy&Ship declined this order.",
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

export default function BnsSandboxOrder({partition, review, recipient, quote, selectionExpiresAt, clock, title, listing, partnerSelection, independentCheckout,conversationId,buyerBudget,savedBudget}:{
  independentCheckout?:boolean;conversationId?:string;buyerBudget?:Money;savedBudget?:Money; partition:string; review: string; recipient: SandboxRecipient; quote: Quote["buyship"]; selectionExpiresAt?: string; clock: number; title: string; listing?:Pick<Offer,"native_id" | "source" | "title">; partnerSelection?:PartnerSelection;
}) {
  if (!quote.destination || !["US","HK"].includes(quote.destination.country)) return null;
  const expiresAt = Math.min(Date.parse(quote.expires_at), selectionExpiresAt ? Date.parse(selectionExpiresAt) : Infinity);
  return <OrderForm key={review} partition={partition} review={review} quoteId={quote.quote_id} amount={quote.grand_total}
    fresh={{title,independentCheckout,conversationId,buyerBudget,savedBudget,listing:listingSummary(listing),partnerSelection,recipient,destination:quote.destination,variant:quote.variant_key,expiresAt,clock}}/>;
}

type Fresh = {independentCheckout?:boolean;buyerBudget?:Money;savedBudget?:Money;conversationId?:string;partnerSelection?:PartnerSelection;title:string;listing?:SourceListing;recipient:SandboxRecipient;destination:{country:string;state?:string};variant?:string;expiresAt:number;clock:number};
export function OrderForm({partition,review,quoteId,amount,fresh,lastRead}:{
  partition:string;review:string;quoteId:string;amount:Money;fresh?:Fresh;lastRead?:{status:string;checked_at:number;partner?:{origin:string;requestId:string}};
}) {
  const {row,ready}=useStoredOrder(partition);
  const partner=usePartnerHandoff();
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
  // The chat's own limit, then the saved one, as the server checks them: a typed limit only tightens.
  const budgetIssue = !saved && fresh ? orderBudgetIssue([fresh.buyerBudget, fresh.savedBudget].map(b => b && {minor: b.subunit_amount, currency: b.currency}),
    {minor: amount.subunit_amount, currency: amount.currency}) : "";
  const selectedListing=saved?.listing ?? fresh?.listing;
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

  async function submit(retryPayment = false, openCheckout = false) {
    if (lock.current || !ready || terminal) return;
    let previous:Recovery|null;
    const basis:Recovery={review,quote_id:quoteId,grand_total:amount};
    try {
      try { previous=loadOrder(window.sessionStorage,partition); }
      catch (error) { if (!memory) throw error; previous=memory; }
      if (previous && previous.review!==review) { setMessage("Return to the shopper home to recover the previous order first.");return; }
      if (memory) previous=memory;
      const conversationId=previous ? previous.conversation_id : fresh?.conversationId;
      if(conversationId)basis.conversation_id=conversationId;
      else if(previous ? previous.comparison_checkout : fresh?.independentCheckout)basis.comparison_checkout=true;
      const listing = previous?.listing ?? fresh?.listing;
      if (listing) basis.listing=listing;
      if (!previous && (!fresh || !confirmed || stale || budgetIssue || Date.now()>=fresh.expiresAt)) return;
      if (retryPayment && (conflict || !previous?.order_id || !previous?.payment_retry_proof || previous.payment_issue !== "payment_unavailable")) return;
      const issue=partner.beforeOrder({quoteId,amount,destination:fresh?.destination,selection:fresh?.partnerSelection},
        {recovery:!!previous,lookup:!!previous?.order_id && !retryPayment});
      if (issue) {setMessage(issue);return;}
      const claim=previous?.partner_claim ?? ((!previous?.order_id || retryPayment) ? partner.orderClaim?.() : null);
      if (claim) basis.partner_claim=claim;
      if (!previous) {
        saveOrder(window.sessionStorage,partition,basis);
        window.dispatchEvent(new Event(eventName));
      }
    } catch { setMessage("This tab cannot keep an order recovery record. The request was not sent.");return; }
    lock.current = true;
    setPending(true);setMessage("");
    const lookup=!!previous?.order_id && !retryPayment;
    try {
      const operation = lookup ? "sandbox-order-status" : "sandbox-order";
      const orderPayload = lookup ? {review,order_id:previous!.order_id,receipt_proof:previous!.receipt_proof}
        : retryPayment ? {review,confirmed:true,order_id:previous!.order_id,payment_retry_proof:previous!.payment_retry_proof}
        : {review,confirmed:true,...(previous ? {retry:true} : {})};
      const payload={...orderPayload,...(basis.comparison_checkout ? {comparison_checkout:true}:{}),...(basis.conversation_id ? {conversation_id:basis.conversation_id}:{}),
        ...(!lookup && basis.partner_claim ? {partner_claim:basis.partner_claim}:{})};
      const response = await fetch("/api/creator-agent/pokemon-collector/commerce/" + operation, {
        method:"POST", cache:"no-store", redirect:"error", credentials:"same-origin",
        headers:{"Content-Type":"application/json", "X-Collector-Intent":"decision"},
        body:JSON.stringify(payload), signal:AbortSignal.timeout(45000),
      });
      const value = await response.json();
      const checkoutBlocked = response.headers?.get("X-Pot-Checkout-Blocked");
      if (!response.ok && typeof value?.error==="string" && Object.hasOwn(messages,value.error)) {
        setMessage(messages[value.error]);
        if(!previous && ["order_budget_exceeded","order_budget_currency","order_brief_unavailable"].includes(value.error)){
          retire();setConfirmed(false);
        }
        if(value.error==="partner_request_claimed" && !previous?.order_id) {
          setTerminal(true);retire();return;
        }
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
          // No order exists after a refusal, so nothing was charged; Orders keeps the attempt so the shopper sees what happened.
          if (value.error==="order_rejected") {
            try { if (recordDeclined(window.sessionStorage,partition,{title:fresh?.title,total:amount,listing:basis.listing})) window.dispatchEvent(new Event(eventName)); }
            catch { /* Orders simply won't list this attempt. */ }
          }
        }
        return;
      }
      if (!response.ok || !validOrderResult(value) || value.quote_id !== quoteId ||
          previous?.order_id && value.order_id !== previous.order_id || value.grand_total && (value.grand_total.currency !== amount.currency ||
          value.grand_total.subunit_amount !== amount.subunit_amount)) throw Error();
      const next:Recovery={...basis,order_id:value.order_id,receipt_proof:value.receipt_proof};
      if (value.payment_issue || (!checkoutBlocked && !value.payment && value.status==="CREATED" && previous?.payment_issue && previous.payment_issue!=="order_lookup_pending")) {
        next.payment_issue=value.payment_issue ?? previous!.payment_issue;
        if (next.payment_issue==="payment_unavailable") next.payment_retry_proof=value.payment_retry_proof ?? previous?.payment_retry_proof;
      }
      setConflict(false);setReceipt(value);setMemory(next);
      try {
        saveOrder(window.sessionStorage,partition,next);
      } catch {
        setMessage("Keep this tab open and record the order ID. The receipt could not be saved for reload.");
        return;
      }
      try {
        const association=partner.recordStatus({quoteId:value.quote_id,orderId:value.order_id,amount:value.grand_total,status:value.status});
        recordReceipt(window.sessionStorage,partition,value,next,association);
        if (checkoutBlocked && (!value.status || value.status==="CREATED"))
          setMessage(messages[checkoutBlocked] ?? "Review the original buying brief before continuing payment.");
        else if (openCheckout) {
          const latest=value.payment?.next_action;
          if (!latest || Date.parse(latest.expires_at)<=Date.now()) {
            setMessage("A current payment link is unavailable for this order.");
          } else {
            // Re-read the buyer's current brief before leaving Pot, even if another tab lowered it.
            const link=window.document.createElement("a");
            link.href=latest.url;
            link.rel="noreferrer";
            link.referrerPolicy="no-referrer";
            link.click();
          }
        } else if (lookup) setMessage("Order status refreshed.");
      } catch {
        setMessage("The current receipt is available. This tab could not update its order history.");
      } finally { window.dispatchEvent(new Event(eventName)); }
    } catch {
      setMessage(lookup ? "Status refresh was unavailable. Try reading this order again." :
        "The order result is unknown. Retry this same quote to recover the order if Buy&Ship created it.");
    } finally { lock.current = false;setPending(false); }
  }

  if (other) return <p role="status" className={s.notice}>Return to the shopper home to recover your previous order before confirming another quote.</p>;
  return <section className={s.review} aria-label="Buy&Ship order">
    <span className={s.eyebrow}>BUY&amp;SHIP</span>
    <h3>{receipt ? "Order receipt" : saved ? "Resume your order" : "Review your order"}</h3>
    {(fresh || selectedListing) && <p><strong>{selectedListing?.title ?? fresh?.title}</strong> · Quantity 1</p>}
    <dl>{lastRead?.partner && <><div><dt>Requesting app or agent</dt><dd>{lastRead.partner.origin}</dd></div><div><dt>Partner request</dt><dd>{lastRead.partner.requestId}</dd></div></>}
      {selectedListing && <div><dt>Selected listing</dt><dd>{selectedListing.source==="snkrdunk" ? "SNKRDUNK" : "Mercari"} · #{selectedListing.native_id}</dd></div>}
      <div className={s.total}><dt>{saved && !receipt?.grand_total ? "Previously reviewed total" : "Delivered total"}</dt><dd>{total}</dd></div>
      {knownOrderId && <><div><dt>Order ID</dt><dd>{knownOrderId}</dd></div>
        <div><dt>{!receipt?.status && lastRead ? "Last reported status" : "Status"}</dt><dd>{receipt?.status ?? lastRead?.status ?? "Awaiting status verification"}</dd></div></>}
      <div><dt>Quote ID</dt><dd>{quoteId}</dd></div></dl>
    {!saved && fresh && <>
      <h4>Ship to</h4>
      <p>{fresh.recipient.recipient_name}<br/>{fresh.recipient.address_line1}<br/>
        {[fresh.recipient.city,fresh.recipient.state].filter(Boolean).join(", ")} {fresh.recipient.postal_code}<br/>
        {fresh.recipient.country} · {fresh.recipient.phone_number}<br/>{fresh.recipient.email}</p>
      {!terminal && <label className={s.variant}><input type="checkbox" checked={confirmed}
        disabled={pending || stale || !!budgetIssue || !ready} onChange={event=>setConfirmed(event.target.checked)}/>
        <span>I confirm this order for {total}, shipped to the recipient above.</span></label>}
      {budgetIssue && <p role="status" className={s.notice}>{messages[budgetIssue]}</p>}
      {stale && !terminal && <p>Quote or listing selection expired. Request a fresh quote to continue.</p>}
    </>}
    {saved && !receipt && !pending && !message && <p>{statusCheck ? "Read back this order to see its current status." :
      "A submission was started in this tab. Use the original quote to recover its outcome."}</p>}
    {!ready && <p role="status">Tab recovery storage must be available before placing an order.</p>}
    {action && expiry > Math.max(time,Date.now()) && <button type="button" disabled={pending || !ready || conflict}
      onClick={()=>void submit(false,true)}>Continue to payment</button>}
    {action && expiry <= Math.max(time,Date.now()) && <p>The payment link expired. Refresh the order status.</p>}
    {issue==="order_lookup_pending" && <p>Refresh the order status to verify the receipt for this quote.</p>}
    {issue==="payment_refused" && <p>Buy&amp;Ship created this order but could not open checkout. Contact Buy&amp;Ship with the order ID.</p>}
    {!conflict && issue==="payment_unavailable" && <button type="button" disabled={pending || !ready} onClick={()=>void submit(true)}>Retry payment link for this order</button>}
    {message && <p role="status" className={s.notice}>{message}</p>}
    <button type="button" onClick={()=>void submit()} disabled={!ready || pending || terminal || (!saved && (stale || !!budgetIssue || !confirmed))}>
      {pending ? "Checking with Buy&Ship…" : statusCheck ? "Refresh order status" : saved ? "Retry this order" : "Place order"}
    </button>
    {receipt?.status && receipt.grand_total && !pending && <div className={s.finish}>
      <p>Keep this review open to refresh the order. Finishing closes recovery in this tab.</p>
      <button type="button" onClick={()=>{retire();setReceipt(null);setMemory(null);setConfirmed(false);setTerminal(true);}}>Finish order review</button>
    </div>}
  </section>;
}
