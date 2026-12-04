"use client";
import React from "react";
import type {SoldReference,SoldValue,SaleRead,PricePoint} from "./useSoldReference";
import s from "./SoldReferencePanel.module.css";
const usd=(minor:number)=>"$"+(minor/100).toLocaleString("en-US",{minimumFractionDigits:minor%100?2:0,maximumFractionDigits:2});
const label=(v:SoldValue)=>v.kind==="raw"?"Ungraded":`${v.company} ${v.grade}`;
const windowText=(days:number|null)=>days===null?"":days>=365?`${Math.round(days/365)} ${days>=730?"years":"year"}`:`${days} days`;
const REASON:Record<string,string>={set_not_mapped:"This set isn’t matched to PokeInvest yet.",printing_not_priced_separately:"PokeInvest doesn’t price this printing separately.",printing_ambiguous:"This card has lookalike printings that PokeInvest may not tell apart, so no price is shown.",edition_not_stated:"This record doesn’t identify an edition for sold prices.",catalog_identity_unconfirmed:"This card’s catalog details are still being checked.",catalog_detail_missing:"This card’s catalog details couldn’t be read, so no price is shown.",lookalike_not_priced_separately:"A lookalike printing of this card may be sold under the same price, so no price is shown.",search_incomplete:"PokeInvest returned too many similar cards to be sure of this printing.",name_not_mapped:"Pot couldn’t match this card’s name in PokeInvest.",number_not_supported:"Pot couldn’t match this card number in PokeInvest.",not_found:"PokeInvest has no card matching this exact printing.",no_candidates:"PokeInvest has no card matching this exact printing.",ambiguous:"PokeInvest lists more than one possible match, so no price is shown.",unsupported_language:"Sold prices aren’t available for this language."};
// Which grades to show: ungraded, PSA 10, PSA 9, and the grade the shopper asked for.
function pick(values:SoldValue[],requestedPsaGrade?:string){
 const want=[["raw",null],["slab","PSA:10"],["slab","PSA:9"],...(requestedPsaGrade&&!["9","10"].includes(requestedPsaGrade)?[["slab","PSA:"+requestedPsaGrade]]:[])];
 return want.map(([kind,key])=>values.find(v=>v.kind===kind&&(kind==="raw"||`${v.company}:${v.grade}`===key))).filter(Boolean) as SoldValue[];
}
const editionName=(edition:string)=>edition==="first"?"1st Edition":"Unlimited";

function PriceHistory({points,grade}:{points:PricePoint[];grade:string}) {
 if(!points.length)return <p className={s.muted} role="status">No dated {grade} medians met the minimum of 5 sales in a window of 90 days or less. Try another grade.</p>;
 const first=points[0],last=points[points.length-1];
 const values=points.map(p=>p.price_minor),low=Math.min(...values),high=Math.max(...values);
 const dateSpan=Date.parse(last.date)-Date.parse(first.date);
 return <figure className={s.chart}>
   <figcaption>{grade} · historical weekly medians (USD)</figcaption>
   {points.length>1 && <svg viewBox="0 0 360 100" role="img" aria-label={`${grade} sold-price medians, ${first.date} to ${last.date}, ${usd(low)} to ${usd(high)}`}>
     <text x="1" y={high===low?53:12}>{usd(high)}</text>
     {high!==low&&<text x="1" y="93">{usd(low)}</text>}
     <path d="M 57 94 H 354" fill="none" stroke="currentColor" opacity=".3"/>
     {points.map(p=><circle key={p.date} cx={60+290*(Date.parse(p.date)-Date.parse(first.date))/dateSpan}
       cy={high===low?50:92-84*(p.price_minor-low)/(high-low)} r="2.8"><title>{p.date} · {usd(p.price_minor)} · {p.sales} sales</title></circle>)}
   </svg>}
   <p className={s.chartRange}><span>{first.date} · {usd(first.price_minor)}</span>{points.length>1&&<span>{last.date} · {usd(last.price_minor)}</span>}</p>
   {points.length===1&&<p className={s.muted}>One reported date. A trend needs at least two dates.</p>}
   <details><summary>View {points.length} dated {points.length===1?"median":"medians"}</summary>
     <div className={s.chartTable}><table><thead><tr><th>Date</th><th>Median USD</th><th>Sales</th><th>Window</th></tr></thead>
     <tbody>{[...points].reverse().map(p=><tr key={p.date}><td>{p.date}</td><td>{usd(p.price_minor)}</td><td>{p.sales}</td><td>{p.window_days} days</td></tr>)}</tbody></table></div>
   </details>
 </figure>;
}
export default function SoldReferencePanel({reference,pending,error,requestedPsaGrade,standalone=false,onRead}:{reference:SoldReference|null;pending:boolean;error:string;requestedPsaGrade?:string;standalone?:boolean;onRead?:(options:SaleRead)=>unknown}){
 if(pending&&!reference)return <section className={s.panel} aria-busy="true"><h4>Recent sales</h4><p className={s.muted} role="status">Checking sold prices…</p></section>;
 if(error&&!reference)return <section className={s.panel}><h4>Recent sales</h4><p className={s.muted} role="status">{error}</p></section>;
 if(!reference)return null;
 const credit=<a className={s.credit} href={reference.source.url} target="_blank" rel="noopener noreferrer">{reference.source.attribution}<span className={s.hidden}> (opens in a new tab)</span></a>;
 const choices=reference.edition_choices||[];
 const selectedGrade=reference.history?.grade || (/^(10|[1-9](?:\.5)?)$/.test(requestedPsaGrade||"")?`PSA ${requestedPsaGrade}`:"Ungraded");
 const selector=onRead&&choices.length>0&&<fieldset className={s.controls} disabled={pending}>
   <legend>Edition for sales history</legend>{choices.map(ed=><button key={ed} type="button" aria-pressed={reference.edition===ed} onClick={()=>onRead({edition:ed,history_grade:selectedGrade})}>{editionName(ed)}</button>)}
 </fieldset>;
 const feedback=(pending||error)&&<p className={s.muted} role="status">{pending?"Checking your selection…":error}</p>;
 if(reference.status!=="matched"){
   const reason=reference.reason==="edition_not_stated"&&selector
     ?"Choose an edition for sold prices."
     :REASON[reference.reason||""]||"No sold prices for this exact printing.";
   return <section className={s.panel}><h4>Recent sales</h4><p className={s.muted}>{reason}</p>{selector}{feedback}{credit}</section>;
 }
 const rows=pick(reference.values||[],requestedPsaGrade);
 const gradeControls=onRead&&<fieldset className={s.controls} disabled={pending}><legend>View price history by grade</legend>
   {[...new Set(["Ungraded","PSA 9","PSA 10",selectedGrade])].map(grade=><button type="button" key={grade} aria-pressed={reference.history?.grade===grade} onClick={()=>onRead({...(reference.edition?{edition:reference.edition}:{}),history_grade:grade})}>{grade}</button>)}
 </fieldset>;
 return <section className={s.panel} aria-label="Recent sales for this printing">
  <h4>Recent sales <span>{reference.edition?editionName(reference.edition):"this exact printing"} · USD</span></h4>
  {selector}{feedback}
  {rows.length?<dl className={s.values}>{rows.map(v=>{const asked=!!requestedPsaGrade&&v.kind==="slab"&&v.company==="PSA"&&v.grade===requestedPsaGrade;return <div key={label(v)} className={asked?s.asked:undefined}>
   <dt>{label(v)}{asked&&<span className={s.askedLabel}> · your grade</span>}</dt>
   <dd>{v.enough&&v.median_minor!==null?<><strong>{usd(v.median_minor)}</strong><small>median of {v.sales} sales · {windowText(v.window_days)}</small></>:<small>{v.sales===null?"Sales records disagree, so no price is shown":v.window_days!==null&&v.window_days>90?`Not enough sales in the last 90 days (${v.sales} in the last ${v.window_days>=365&&v.window_days<730?"year":windowText(v.window_days)})`:`Not enough recent sales (${v.sales} in ${windowText(v.window_days)})`}</small>}</dd>
  </div>;})}</dl>:reference.values?<p className={s.muted}>No recent sales for this printing.</p>:onRead&&<button type="button" disabled={pending} onClick={()=>onRead(reference.edition?{edition:reference.edition}:{})}>Check current sales medians</button>}
  {standalone&&gradeControls&&!reference.history?<details className={s.history}><summary>Price history</summary>{gradeControls}</details>:gradeControls}
  {reference.history&&<PriceHistory {...reference.history}/>}
  {(!standalone||reference.history)&&<details className={s.method}><summary>About these prices</summary>
    <p className={s.muted}>Completed sales collected by PokeInvest. {standalone?"Weekly history uses the reported sales windows for the selected grade.":"Seller asks below are not sales. Grade claims in listings aren’t checked."}</p>
  </details>}
  <p className={s.footer}>{credit}{reference.pokeinvest?.page_url&&<a href={reference.pokeinvest.page_url} target="_blank" rel="noopener noreferrer">See the sales<span className={s.hidden}> (opens in a new tab)</span></a>}</p>
 </section>;
}
