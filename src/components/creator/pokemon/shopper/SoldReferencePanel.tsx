"use client";
import React from "react";
import type {SoldReference,SoldValue} from "./useSoldReference";
import s from "./SoldReferencePanel.module.css";
const usd=(minor:number)=>"$"+(minor/100).toLocaleString("en-US",{minimumFractionDigits:minor%100?2:0,maximumFractionDigits:2});
const label=(v:SoldValue)=>v.kind==="raw"?"Ungraded":`${v.company} ${v.grade}`;
const windowText=(days:number|null)=>days===null?"":days>=365?`${Math.round(days/365)} ${days>=730?"years":"year"}`:`${days} days`;
const REASON:Record<string,string>={set_not_mapped:"This set isn’t matched to PokeInvest yet.",printing_not_priced_separately:"PokeInvest doesn’t price this printing separately.",printing_ambiguous:"This card has lookalike printings that PokeInvest may not tell apart, so no price is shown.",edition_not_stated:"This record doesn’t say which edition it is, and editions sell for very different prices.",catalog_identity_unconfirmed:"This card’s catalog details are still being checked.",catalog_detail_missing:"This card’s catalog details couldn’t be read, so no price is shown.",lookalike_not_priced_separately:"A lookalike printing of this card may be sold under the same price, so no price is shown.",search_incomplete:"PokeInvest returned too many similar cards to be sure of this printing.",name_not_mapped:"Pot couldn’t match this card’s name in PokeInvest.",number_not_supported:"Pot couldn’t match this card number in PokeInvest.",not_found:"PokeInvest has no card matching this exact printing.",no_candidates:"PokeInvest has no card matching this exact printing.",ambiguous:"PokeInvest lists more than one possible match, so no price is shown.",unsupported_language:"Sold prices aren’t available for this language."};
// Which grades to show: ungraded, PSA 10, PSA 9, and the grade the shopper asked for.
function pick(values:SoldValue[],requestedPsaGrade?:string){
 const want=[["raw",null],["slab","PSA:10"],["slab","PSA:9"],...(requestedPsaGrade&&!["9","10"].includes(requestedPsaGrade)?[["slab","PSA:"+requestedPsaGrade]]:[])];
 return want.map(([kind,key])=>values.find(v=>v.kind===kind&&(kind==="raw"||`${v.company}:${v.grade}`===key))).filter(Boolean) as SoldValue[];
}
export default function SoldReferencePanel({reference,pending,error,requestedPsaGrade,standalone=false}:{reference:SoldReference|null;pending:boolean;error:string;requestedPsaGrade?:string;standalone?:boolean}){
 if(pending&&!reference)return <section className={s.panel} aria-busy="true"><h4>Recent sales</h4><p className={s.muted} role="status">Checking sold prices…</p></section>;
 if(error)return <section className={s.panel}><h4>Recent sales</h4><p className={s.muted} role="status">{error}</p></section>;
 if(!reference)return null;
 const credit=<a className={s.credit} href={reference.source.url} target="_blank" rel="noopener noreferrer">{reference.source.attribution}<span className={s.hidden}> (opens in a new tab)</span></a>;
 if(reference.status!=="matched")return <section className={s.panel}><h4>Recent sales</h4><p className={s.muted}>{REASON[reference.reason||""]||"No sold prices for this exact printing."}</p>{credit}</section>;
 const rows=pick(reference.values||[],requestedPsaGrade);
 return <section className={s.panel} aria-label="Recent sales for this printing">
  <h4>Recent sales <span>this exact printing · USD</span></h4>
  {rows.length?<dl className={s.values}>{rows.map(v=>{const asked=!!requestedPsaGrade&&v.kind==="slab"&&v.company==="PSA"&&v.grade===requestedPsaGrade;return <div key={label(v)} className={asked?s.asked:undefined}>
   <dt>{label(v)}{asked&&<span className={s.askedLabel}> · your grade</span>}</dt>
   <dd>{v.enough&&v.median_minor!==null?<><strong>{usd(v.median_minor)}</strong><small>median of {v.sales} sales · {windowText(v.window_days)}</small></>:<small>{v.sales===null?"Sales records disagree, so no price is shown":v.window_days!==null&&v.window_days>90?`Not enough sales in the last 90 days (${v.sales} in the last ${v.window_days>=365&&v.window_days<730?"year":windowText(v.window_days)})`:`Not enough recent sales (${v.sales} in ${windowText(v.window_days)})`}</small>}</dd>
  </div>;})}</dl>:<p className={s.muted}>No recent sales for this printing.</p>}
  <p className={s.muted}>Completed sales collected by PokeInvest. {standalone?"These are summaries for the reported sales windows. A dated price trend is unavailable.":"Seller asks below are not sales. Grade claims in listings aren’t checked."}</p>
  <p className={s.footer}>{credit}{reference.pokeinvest?.page_url&&<a href={reference.pokeinvest.page_url} target="_blank" rel="noopener noreferrer">See the sales<span className={s.hidden}> (opens in a new tab)</span></a>}</p>
 </section>;
}
