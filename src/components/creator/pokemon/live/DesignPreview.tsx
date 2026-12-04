"use client";
import {useCallback,useRef,useState} from "react";
import CommercePanel from "./CommercePanel";
import styles from "./CommercePanel.module.css";
import type {CommerceTransport} from "@/lib/pokemon/commerceTypes";
const sample=require("../../../../../tests/commerceSamples.cjs");
const scenarios=["Variant then quote","Changed variant then quote","Quote expired","Refused","Unavailable","Manual URL handoff"];
export default function DesignPreview(){
  const [scenario,setScenario]=useState(scenarios[0]),[slow,setSlow]=useState(false),[generation,setGeneration]=useState(0),[calls,setCalls]=useState<string[]>([]);
  const steps=useRef(0),config=useRef({scenario,slow});config.current={scenario,slow};
  const transport=useCallback<CommerceTransport>(async<T,>(operation:string,payload:unknown,signal?:AbortSignal)=>{
    const c=config.current;setCalls(p=>[...p,operation]);
    if(c.slow)await new Promise(r=>setTimeout(r,1500));
    if(signal?.aborted)throw Error("Example stopped");
    if(operation==="commerce/research"){steps.current=0;const r=sample.research();r.checked_at=new Date().toISOString();r.forwarders[0].quote_available=c.scenario!=="Manual URL handoff";return structuredClone(r) as T;}
    if(operation==="commerce/select"){const s=sample.selection();s.expires_at=new Date(Date.now()+600000).toISOString();return s as T;}
    if(operation!=="commerce/handoff")throw Error("PSA lookup disabled in offline examples.");
    steps.current++;
    if(c.scenario==="Manual URL handoff"){const h=sample.handoff();delete h.provider_result;h.status="manual_handoff_required";h.message="Manual URL handoff only. No provider contacted.";return h as T;}
    if(c.scenario==="Refused"||c.scenario==="Unavailable"){const h=sample.handoff();h.status="manual_handoff_required";h.provider_result=sample.refusal(c.scenario==="Refused"?"product_not_eligible":"merchant_unreachable",{});return h as T;}
    if(c.scenario.startsWith("Variant")&&steps.current===1||c.scenario.startsWith("Changed")&&steps.current<=2){const h=sample.handoff();if(steps.current===2){h.provider_result=sample.refusal("variant_changed",{variants:sample.variants()});h.provider_result.details.variants[0].price.subunit_amount=2100;}return h as T;}
    const h=sample.preview(),now=Date.now();h.quote.buyship.quoted_at=new Date(now-(c.scenario==="Quote expired"?1200000:1000)).toISOString();h.quote.buyship.expires_at=new Date(now+(c.scenario==="Quote expired"?-1000:600000)).toISOString();return h as T;
  },[]);
  transport.cancel=async()=>{setCalls(p=>[...p,"conversation/recovery"]);if(config.current.slow)await new Promise(r=>setTimeout(r,1500));};
  return <main className={styles.researchPage} style={{maxWidth:720,margin:"0 auto",padding:"24px 16px 56px",color:"#f2f4f6",fontFamily:"system-ui, -apple-system, sans-serif",background:"#111419",minHeight:"100dvh"}}><header><strong style={{fontSize:30}}>Pot</strong><p role="note" style={{padding:16,background:"#1d1a14",border:"1px solid rgba(243, 204, 132, 0.4)",color:"#f3cc84",borderRadius:10,marginBottom:16}}><strong>Offline design examples</strong><br/>Sample data only. No marketplace or provider calls. Orders and payments disabled. This page is available only on this computer.</p></header><label>Example state <select aria-label="Example state" value={scenario} onChange={e=>{setScenario(e.target.value);steps.current=0;setGeneration(n=>n+1);setCalls([]);}} style={{minHeight:44,maxWidth:"100%",background:"#181c23",color:"#f2f4f6",border:"1px solid #323a48",borderRadius:10,padding:"8px 12px"}}>{scenarios.map(v=><option key={v}>{v}</option>)}</select></label><p><label><input type="checkbox" checked={slow} onChange={e=>setSlow(e.target.checked)}/> Delay example responses to test context changes</label></p><CommercePanel key={generation} cardId="ja:SV2A:173/165:holo" cardName="Pikachu · Japanese SV2A 173/165 holo" initialQuery="Pikachu 173/165 PSA10" transport={transport}/><details><summary>Offline check log</summary><p>No HTTP or provider requests occur in this injected transport. This log tests the shared controls; conversation storage is covered separately.</p><output aria-label="Operation log">{calls.join(" → ")||"No checks yet"}</output></details></main>;
}
