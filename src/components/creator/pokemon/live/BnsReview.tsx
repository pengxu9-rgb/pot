"use client";
import {useEffect, useRef, useState} from "react";
import type {Handoff,Offer} from "@/lib/pokemon/commerceTypes";
import s from "./BnsReview.module.css";
const {handoffView}=require("@/lib/pokemon/bnsChatState.cjs");
const {money}=require("@/lib/pokemon/mobileAgent.cjs");
const {sellerView}=require("@/lib/pokemon/sellerEvidence.cjs");
const {offerEvidence}=require("@/lib/pokemon/offerEvidence.cjs");
const amount=(m?:{currency:string;subunit_amount:number}|null)=>m?`${money(m.subunit_amount,m.currency)} ${m.currency}`:"Not reported";
const when=(v:string)=>new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short"}).format(new Date(v));
const fees:Record<string,string>={items:"Item",supplier_fee:"Supplier fee",local_shipping:"Local shipping · seller to BNS warehouse",international_shipping:"International shipping",duties:"Duties",bns_service_fee:"Buy&Ship service fee"};
const deliveryFees=new Set(["international_shipping","duties"]);
export default function BnsReview({receipt,selectedOffer,selectionExpiresAt,clock=Date.now(),variantKey="",variantExpired=false,onChooseVariant,onContinue,onRefresh,onFinalCheck,pending=false,allowManual=false,country="HK",region="",manualMercariHandoff=false,bnsSandboxPreview=false,sandboxOrderAvailable=false}:{receipt:Handoff;selectedOffer?:Offer;selectionExpiresAt?:string;clock?:number;variantKey?:string;variantExpired?:boolean;onChooseVariant?:(index:number)=>void;onContinue?:()=>void;onRefresh?:()=>void;onFinalCheck?:()=>void;pending?:boolean;allowManual?:boolean;country?:string;region?:string;manualMercariHandoff?:boolean;bnsSandboxPreview?:boolean;sandboxOrderAvailable?:boolean}){
  const [copied,setCopied]=useState(false),view=handoffView(receipt,clock,selectionExpiresAt),provider=receipt.provider_result,quote=receipt.quote;
  const totalRef=useRef<HTMLElementTagNameMap["dd"]>(null);
  const displayedQuote=bnsSandboxPreview&&view.kind==="quote"?quote?.buyship.quote_id:null;
  useEffect(()=>{
    if(displayedQuote) totalRef.current?.focus();
  },[displayedQuote]);
  const selectedEvidence=selectedOffer?offerEvidence(selectedOffer,clock):null;
  const mercariManual=manualMercariHandoff&&view.kind==="manual";
  const selectedGrade=selectedEvidence?.gradeKind==="slab"?`${selectedEvidence.gradeCompany} ${selectedEvidence.gradeValue}${selectedEvidence.specialLabel?` · ${selectedEvidence.specialLabel.replaceAll("_"," ")}`:""} · seller claim`:selectedEvidence?.gradeKind==="raw"?`Raw · ${selectedEvidence.sellerCondition||"condition not reported"}`:"Grade unknown";
  async function copy(){if(receipt.mode==="synthetic_fixture")return;try{await navigator.clipboard.writeText(receipt.product_url);setCopied(true);}catch{setCopied(false);}}
  return <section className={s.review} aria-label="Forwarder review" data-review-state={view.kind}>
    {receipt.mode==="synthetic_fixture"&&<p className={s.notice}><strong>Offline example.</strong> Sample data, no marketplace or provider contacted.</p>}
    <h3 className={view.kind==="quote"&&bnsSandboxPreview?s.screenReader:undefined}>{view.title}</h3>
    {bnsSandboxPreview&&<p className={s.testLabel} data-sandbox-label="">{sandboxOrderAvailable?"Buy&Ship sandbox test quote.":"Buy&Ship sandbox · test quote, not a real price. No order or payment is made."}</p>}
    {view.kind!=="quote"&&<p role="status">{view.message}</p>}
    {selectedOffer&&<div aria-label="Selected seller listing"><strong>{selectedOffer.title}</strong><p>{sellerView(selectedOffer).label} · {selectedOffer.source} · #{selectedOffer.native_id}<br/>Grade: {selectedGrade}</p>{mercariManual&&<p>Mercari item price <strong>{money(selectedOffer.price_minor,selectedOffer.currency)}</strong><br/>{selectedEvidence?.availabilityLabel}</p>}</div>}
    {view.kind==="variant"&&<div className={s.variants}>
      <p>These are options within the selected seller listing. They do not resolve an ambiguous catalog printing.</p>
      {provider?.details.variants?.map((v,i)=><label key={v.variant_key} className={s.variant}><input type="radio" name="bns-option" checked={variantKey===v.variant_key} disabled={pending||variantExpired||v.availability!=="in_stock"} onChange={()=>onChooseVariant?.(i)}/><span><strong>Option {i+1}</strong><span>{Object.entries(v.options).map(([k,value])=>`${k}: ${value}`).join(" · ")||"No option label supplied"}</span><small>{v.availability==="in_stock"?"Provider reports in stock":v.availability==="out_of_stock"?"Out of stock":"Stock unknown"}</small><b>{amount(v.price)}</b></span></label>)}
      {variantExpired?<p className={s.notice}>These choices expired. Recheck the listing before choosing again.</p>:<p>Choosing an option does not request a quote. Continue explicitly to check its current price and stock.</p>}
      <button type="button" disabled={pending||!variantKey||variantExpired} onClick={onContinue}>{pending?"Checking…":"Check quote for this option"}</button>
      {variantExpired&&onRefresh&&<button type="button" disabled={pending} onClick={onRefresh}>Research and choose again</button>}
    </div>}
    {provider&&<div className={s.hints}>
      {provider.reason_codes.length>0&&<p>{provider.reason_codes.map(r=>r.replaceAll("_"," ").toLowerCase()).join(" · ")}</p>}
      {provider.details.supported_currencies&&<p>Supported account currencies: {provider.details.supported_currencies.join(", ")}</p>}
      {provider.details.field_errors?.map(e=><p key={e.field}>{e.message}</p>)}
      {view.canRetry&&<button type="button" disabled={pending} onClick={onContinue}>Retry quote check</button>}
    </div>}
    {view.kind==="quote"&&quote&&<div className={s.quote}>
      <dl><div className={s.total}><dt>{Object.hasOwn(quote.buyship.components,"supplier_fee")?"Quoted delivered total":"Quote total"}</dt><dd ref={totalRef} tabIndex={-1} aria-label={`${Object.hasOwn(quote.buyship.components,"supplier_fee")?"Quoted delivered total":"Quote total"} ${amount(quote.buyship.grand_total)}`}>{amount(quote.buyship.grand_total)}</dd></div></dl>
      {quote.buyship.destination&&<p>Destination: {quote.buyship.destination.country}{quote.buyship.destination.state?` · ${quote.buyship.destination.state}`:""} · quantity one</p>}
      {!!Object.keys(quote.buyship.variant_options||{}).length&&<p>Quoted option: {Object.entries(quote.buyship.variant_options||{}).map(([k,v])=>`${k}: ${v}`).join(" · ")}</p>}
      <p>Expires {when(quote.buyship.expires_at)}{selectionExpiresAt&&Date.parse(selectionExpiresAt)<Date.parse(quote.buyship.expires_at)?<><br/>Recheck selection by {when(selectionExpiresAt)}</>:null}</p>
      {!Object.hasOwn(quote.buyship.components,"supplier_fee")&&<p className={s.notice}>This earlier quote omits the supplier fee breakdown. Request a fresh quote for the delivered total.</p>}
      {quote.buyship.resolve_price_differs_from_observation&&<p className={s.notice}>Item price changed from {amount(quote.listing?.ask)} to {amount(quote.buyship.resolve_price)}.</p>}
      {quote.listing?.ask&&quote.buyship.resolve_price&&quote.listing.ask.currency!==quote.buyship.resolve_price.currency&&<p className={s.notice}>The currencies differ. These amounts are not a savings comparison.</p>}
      <details className={s.breakdown}><summary>Price breakdown</summary>
        <dl><div><dt>Marketplace asking price</dt><dd>{amount(quote.listing?.ask)}</dd></div><div><dt>BNS-resolved item ask</dt><dd>{amount(quote.buyship.resolve_price)}</dd></div>
          <div><dt>Unit price in account currency</dt><dd>{amount(quote.buyship.unit_price)}</dd></div></dl>
        <h4>Item and service fees</h4><dl>{Object.entries(quote.buyship.components).filter(([name])=>!deliveryFees.has(name)).map(([name,m])=><div key={name}><dt>{fees[name]||name.replaceAll("_"," ")}</dt><dd>{amount(m)}</dd></div>)}</dl>
        <h4>International delivery</h4><dl>{Object.entries(quote.buyship.components).filter(([name])=>deliveryFees.has(name)).map(([name,m])=><div key={name}><dt>{fees[name]}</dt><dd>{amount(m)}</dd></div>)}</dl>
        <p>Quoted {when(quote.buyship.quoted_at)}</p>
        {quote.buyship.variant_key&&<p>Provider option reference: {quote.buyship.variant_key}</p>}
        <details><summary>Quote reference</summary><small>{quote.buyship.quote_id}</small></details>
      </details>
      <p className={s.limit}>Seller identity, card authenticity and grade remain unverified.</p>
    </div>}
    {view.kind==="expired"&&onRefresh&&<button type="button" disabled={pending} onClick={onRefresh}>Research and choose again</button>}
    {receipt.mode==="synthetic_fixture"&&receipt.review_id&&onFinalCheck&&(view.kind==="manual"||view.kind==="quote")&&<button type="button" disabled={pending} onClick={onFinalCheck}>Recheck this example listing</button>}
    {receipt.mode==="synthetic_fixture"?<p className={s.link}>Example listing · outbound URL actions are disabled.</p>:(!manualMercariHandoff||mercariManual)&&<details className={s.link} open={mercariManual||bnsSandboxPreview&&view.kind==="manual"||undefined}><summary>Selected listing URL</summary><input aria-label="Selected product URL" readOnly value={receipt.product_url}/><button type="button" onClick={()=>void copy()}>{copied?"Link copied":"Copy listing URL"}</button></details>}
    {view.kind==="manual"&&<><p>Requested destination: {country}{country==="US"?` · ${region||"state required"}`:""} · quantity one</p><p>No provider quote is available. Stock, destination support and product eligibility are not established by this URL handoff.</p></>}
    {view.kind==="manual"&&allowManual&&receipt.mode!=="synthetic_fixture"&&country==="HK"&&receipt.forwarder.id==="buyship"&&<p>Copy this listing URL, open the Buy&Ship request form and paste it there. Opening the form does not submit a request or confirm a price.</p>}
    {view.kind==="manual"&&allowManual&&receipt.mode!=="synthetic_fixture"&&country==="HK"&&receipt.forwarder.id==="buyship"&&<a className={s.manualEntry} href="https://www.buyandship.today/account/v2020/buyforyou/new/" target="_blank" rel="noopener noreferrer">Open Buy&Ship request entry ↗</a>}
    {view.kind==="manual"&&allowManual&&receipt.mode!=="synthetic_fixture"&&country==="US"&&receipt.forwarder.id==="buyship"&&<><p>Copy this exact listing URL for Buy&Ship Global. Its confirmed guest entry and quote-return flow are pending. This link opens the general website; it does not pass your listing or destination, request a quote or submit an order. Confirm the exact listing and US delivery eligibility there.</p><a className={s.manualEntry} href="https://global.buynship.com/" target="_blank" rel="noopener noreferrer">Open Buy&Ship Global website ↗</a></>}
    {!sandboxOrderAvailable&&<p className={s.limit}>Orders and payments are disabled. A refusal or unavailable response is not provider acceptance.</p>}
  </section>;
}
