"use client";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {Bell,X} from "lucide-react";
import type {Bookmark,Card} from "@/lib/pokemon/types";
import s from "./Watchlist.module.css";
const {watchRows,readChecks,targetPayload,TARGET_CURRENCIES}=require("@/lib/pokemon/watchlist.cjs");
const {englishName}=require("@/lib/pokemon/englishName.cjs");
const {changePersonal,recordMatches}=require("@/lib/pokemon/personalChange.cjs");
const {budgetMinorFromDraft}=require("@/lib/pokemon/mobileAgent.cjs");

type Price={minor:number;currency:string;platform:string;label:string;check?:true;feeLabel?:string};
type Target={id:string;version:number;condition:unknown;minor:number;currency:string;label:string;grade:string|null};
type Row={id:string;card:Card;target:Target|null;checked:string|null;shown:Price|null;others:Price[];hit:boolean;status:{tone:"hit"|"none";text:string}};
type Alert={id:string;card_id:string;version:number;updatedAt:number;currency:string;threshold_minor:number;condition:unknown};
export type PersonalApi=<T>(operation:string,payload:unknown)=>Promise<T>;

export type WatchlistProps={
  api:PersonalApi;bookmarks:Bookmark[];canMutate:boolean;
  // A card may be opened also while another card's check runs, when nothing can be saved.
  canOpen?:boolean;
  /** The saved cards haven't arrived yet, or couldn't be read: never "Nothing watched yet" then. */
  loading?:boolean;unread?:boolean;canCheck?:boolean;grade:string;defaultCurrency?:string|null;
  art:(card:Card)=>ReactNode;onCheck:(card:Card)=>void;onRemove:(card:Card)=>void;
  storage?:Pick<Storage,"getItem"|"setItem">|null;clock?:number;
};

export function TargetForm({api,row,grade,defaultCurrency,onDone}:{api:PersonalApi;row:Row;grade:string;defaultCurrency:string;onDone:(records:Alert[]|null,error:string|null)=>void}){
  const [amount,setAmount]=useState(row.target?String(row.target.minor/10**(row.target.currency==="JPY"?0:2)):"");
  const [currency,setCurrency]=useState(row.target?.currency||defaultCurrency);
  const [consent,setConsent]=useState(!!row.target);
  const [error,setError]=useState<string|null>(null);
  const [saving,setSaving]=useState(false);
  const flight=useRef(false);
  async function save(e:React.FormEvent){
    e.preventDefault();
    if(flight.current||!consent)return;
    const minor=budgetMinorFromDraft(amount,currency);
    if(minor===null||minor>1000000000){setError("Enter a positive amount in "+currency+".");return;}
    let payload;
    try{payload=targetPayload({id:row.target?.id||crypto.randomUUID(),cardId:row.card.card_id,existing:row.target,minor,currency,grade});}
    catch{setError("Enter a positive amount in "+currency+".");return;}
    flight.current=true;setSaving(true);setError(null);
    const expected={kind:"alert",...payload,card_id:row.card.card_id,condition:payload.condition};
    const result=await changePersonal({api,operation:row.target?"alert-update":"alert-add",listOperation:"alert-list",payload,
      confirmed:(records:Alert[])=>records.some(r=>recordMatches(r,expected))});
    flight.current=false;setSaving(false);
    if(result.confirmed)onDone(result.records,null);
    else{setError(result.error?.message||"The target was not saved.");if(result.records)onDone(result.records,result.error?.message||null);}
  }
  return <form className={s.form} onSubmit={save}>
    <div className={s.formRow}>
      <label>Target price<input inputMode="decimal" value={amount} disabled={saving} onChange={e=>{setAmount(e.target.value);setError(null);}} required/></label>
      <label>Currency<select value={currency} disabled={saving} onChange={e=>{setCurrency(e.target.value);setError(null);}}>
        {TARGET_CURRENCIES.map((c:string)=><option key={c}>{c}</option>)}</select></label>
    </div>
    <p className={s.fine}>Compared with each seller’s asking price in {currency}. Delivery is priced when you get the exact price.</p>
    <label className={s.consent}><input type="checkbox" checked={consent} disabled={saving} onChange={e=>setConsent(e.target.checked)}/>Let Pot watch this price for me</label>
    {error&&<p className={s.error} role="alert">{error}</p>}
    <div className={s.formActions}>
      <button type="submit" className={s.primary} disabled={saving||!consent}>{saving?"Saving…":"Save target"}</button>
      <button type="button" className={s.secondary} disabled={saving} onClick={()=>onDone(null,null)}>Cancel</button>
    </div>
  </form>;
}

export default function Watchlist({api,bookmarks,loading=false,unread=false,canMutate,canOpen=canMutate,canCheck=true,grade,defaultCurrency,art,onCheck,onRemove,storage,clock}:WatchlistProps){
  const [alerts,setAlerts]=useState<Alert[]|null>(null);
  const [loadError,setLoadError]=useState<string|null>(null);
  const [editing,setEditing]=useState<string|null>(null);
  const now=clock??Date.now();
  useEffect(()=>{
    let live=true;
    api<Alert[]>("alert-list",{}).then(records=>{if(live)setAlerts(Array.isArray(records)?records:[]);})
      .catch(()=>{if(live){setAlerts([]);setLoadError("Your targets could not be read. Try again in a moment.");}});
    return ()=>{live=false;};
  },[api]);
  const checks=readChecks(storage===undefined?(typeof window==="undefined"?null:window.localStorage):storage,now);
  const rows:Row[]=watchRows({bookmarks,alerts:alerts||[],checks,clock:now});
  const currency=TARGET_CURRENCIES.includes(defaultCurrency)?defaultCurrency as string:"JPY";
  const hits=rows.filter(r=>r.hit);
  // Unwatching a card also drops its target, so no alert outlives the card it watches.
  async function unwatch(r:Row){
    if(r.target){
      try{await api("alert-remove",{id:r.target.id,version:r.target.version});}catch{/* the list below shows what is stored */}
      try{const records=await api<Alert[]>("alert-list",{});if(Array.isArray(records))setAlerts(records);}catch{/* keep the current view */}
    }
    onRemove(r.card);
  }

  // Live check (2026-12-09): the page said "Nothing watched yet" for 3 to 6 seconds before three saved cards arrived.
  if(!rows.length&&loading)return <div className={s.empty} role="status"><Bell size={26} aria-hidden="true"/><p>Reading your Watchlist…</p></div>;
  if(!rows.length&&unread)return <div className={s.empty} role="alert"><Bell size={26} aria-hidden="true"/><p>Your Watchlist could not be read. Reload the page to try again.</p></div>;
  if(!rows.length)return <div className={s.empty}><Bell size={26} aria-hidden="true"/><h3>Nothing watched yet</h3>
    <p>Open a card and tap Watch the price. Set a target and Pot shows when a check finds it at or below your price.</p></div>;

  return <div className={s.watchlist}>
    <p className={s.count}>{rows.length} {rows.length===1?"card":"cards"}</p>
    {loadError&&<p className={s.error} role="alert">{loadError}</p>}
    {hits.map(r=><div key={"hit-"+r.id} className={s.hit} role="status">
      <strong>{r.card.name}{r.target?.grade?` · ${r.target.grade}`:""} reached your target</strong>
      <span>{r.shown!.label} on {r.shown!.platform} at your last check. Your target is {r.target!.label}. Prices move, so check again before buying.</span>
      <button type="button" className={s.primary} disabled={!canOpen||!canCheck} onClick={()=>onCheck(r.card)}>Check now</button>
    </div>)}
    <ul className={s.rows}>
      {rows.map(r=><li key={r.id} className={s.row}>
        <div className={s.rowMain}>
          <div className={s.art}>{art(r.card)}</div>
          <div className={s.who}>
            <strong>{r.card.name}</strong>
            {englishName(r.card)&&<small lang="en">{englishName(r.card)}</small>}
            <small>{r.card.collector_number} · {r.card.set_name||r.card.set_code}{r.target?.grade?` · ${r.target.grade}`:""}</small>
            {/* Walkthrough 3 (2026-12-09): every row said "Set a target" until the alert list arrived. */}
            {alerts===null?<span className={s.status} data-tone="none" role="status">Reading your target…</span>
              :<span className={s.status} data-tone={r.status.tone}>{r.status.text}</span>}
          </div>
          <div className={s.price}>
            {r.shown?<><strong data-hit={r.hit}>{r.shown.label}</strong><small>{r.shown.platform}{r.shown.feeLabel?" · "+r.shown.feeLabel:""}{r.shown.check?" · needs checking":""}</small><small>{r.checked}</small></>:<small>Not checked yet</small>}
          </div>
          <button type="button" className={s.remove} aria-label={`Stop watching ${r.card.name}`} disabled={!canMutate} onClick={()=>void unwatch(r)}><X size={16} aria-hidden="true"/></button>
        </div>
        {r.others.length>0&&<p className={s.fine}>Also {r.others.map(p=>`${p.label}${p.feeLabel?` (${p.feeLabel})`:""} on ${p.platform}${p.check?" (needs checking)":""}`).join(", ")}.</p>}
        {editing===r.id?<TargetForm api={api} row={r} grade={grade} defaultCurrency={currency} onDone={(records,error)=>{if(records)setAlerts(records);if(!error)setEditing(null);}}/>:
          <div className={s.rowActions}>
            <button type="button" className={s.secondary} disabled={!canOpen||!canCheck} onClick={()=>onCheck(r.card)}>Check now</button>
            <button type="button" className={s.secondary} disabled={!canMutate||alerts===null} onClick={()=>setEditing(r.id)}>{r.target?"Edit target":"Set target"}</button>
          </div>}
      </li>)}
    </ul>
    <p className={s.fine}>Pot doesn’t check prices in the background yet. Prices here come from your last check on this device. Check a card to see today’s offers.</p>
  </div>;
}
