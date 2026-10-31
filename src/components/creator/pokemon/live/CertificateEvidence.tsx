"use client";
import {useEffect,useState} from "react";
import type {Offer,CommerceTransport} from "@/lib/pokemon/commerceTypes";
import s from "./CommercePanel.module.css";
const {validateCommerceResponse}=require("@/lib/pokemon/commerceContract.cjs");
const {officialCertificateUrl}=require("@/lib/pokemon/certificateEvidence.cjs");
export default function CertificateEvidence({offer,cardId,transport,onBusyChange,onUseNumber}:{offer:Offer;cardId:string;transport:CommerceTransport;onBusyChange?:(busy:boolean)=>void;onUseNumber?:(number:string)=>void}){
 const [result,setResult]=useState<any>(null),[error,setError]=useState(""),[pending,setPending]=useState(false),[confirmed,setConfirmed]=useState(false);
 useEffect(()=>{onBusyChange?.(true);setPending(true);setResult(null);setError("");setConfirmed(false);const c=new AbortController();
  void transport<any>('commerce/read-certificate',{card_id:cardId,offer_id:offer.offer_id,expected_observed_at:offer.observed_at,expected_price_minor:offer.price_minor,currency:offer.currency},c.signal)
   .then(value=>{validateCommerceResponse('read-certificate',value);if(value.offer.offer_id!==offer.offer_id||value.offer.url!==offer.url||value.offer.observed_at!==offer.observed_at||value.offer.price_minor!==offer.price_minor||value.offer.currency!==offer.currency)throw Error('The listing changed. Refresh its evidence.');if(!c.signal.aborted)setResult(value.evidence);})
   .catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'Certificate number could not be read.');})
   .finally(()=>{if(!c.signal.aborted){setPending(false);onBusyChange?.(false);}});
  return()=>{c.abort();onBusyChange?.(false);};
 },[offer.offer_id,cardId,transport]); // The retained handle changes on refresh.
 const numbers:string[]=[...new Set<string>((result?.candidates||[]).map((v:any)=>v.number))];
 const expired=!!result&&Date.parse(result.expires_at)<=Date.now();
 return <section className={s.certificate} aria-label="Certificate number evidence">
  <h3>Read the certificate number</h3><p>Listing #{offer.native_id}. This reads seller claims and up to two attached listing photos. It does not query PSA or verify the card.</p>
  {pending&&<p role="status">Reading this listing’s photos… No PSA query is used.</p>}
  {error&&<p role="alert">{error}</p>}
  {result&&<><p role="status">{result.status==='number_conflict'?'Conflicting numbers found. Review the listing before any lookup.':numbers.length?'Candidate number found · confirm it against the slab label.':result.status==='ocr_busy'?'Another image reading is running. Return to this listing and try later.':'No reliable number was read. Open the listing photos or enter its number manually in the official PSA tool.'}</p>
   {numbers.map(number=><div key={number}><label>Unconfirmed certificate number<input aria-label="Unconfirmed certificate number" readOnly value={number}/></label><p>{result.candidates.filter((c:any)=>c.number===number).some((c:any)=>c.basis==='photo_ocr')?'Read from listing photo · OCR candidate':'Seller-reported number'}</p><a href={officialCertificateUrl(number)} target="_blank" rel="noopener noreferrer">Open official PSA record ↗</a></div>)}
   {expired&&<p role="alert">This listing observation expired. Refresh before continuing.</p>}
   {numbers.length===1&&result.status==='candidate_found'&&!expired&&onUseNumber&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I checked this number against the listing label.</label><button disabled={!confirmed} onClick={()=>{if(Date.parse(result.expires_at)<=Date.now()){setError('Refresh this listing before continuing.');return;}onUseNumber(numbers[0]);}}>Use this number for a separate PSA lookup</button></>}
   <p>PSA API queries used: 0. These candidates do not change the seller grade or authenticate the physical copy.</p></>}
  <a href="https://www.psacard.com/cert" target="_blank" rel="noopener noreferrer">Open official manual verification ↗</a>
 </section>;
}
