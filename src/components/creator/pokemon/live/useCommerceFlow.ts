"use client";
import {useEffect,useRef,useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {CommerceTransport,Research,Selection,Handoff,Offer,VariantChoice} from "@/lib/pokemon/commerceTypes";
import type {PsaVerification} from "./PsaCertificate";
const {validateCommerceResponse}=require("@/lib/pokemon/commerceContract.cjs");
const {sourceReadAllowed}=require("@/lib/pokemon/sourceReadiness.cjs");
const {visibleOffers}=require("@/lib/pokemon/mobileAgent.cjs");
const {offerEvidence,canSelectForTarget,certificateBlocksSelection}=require("@/lib/pokemon/offerEvidence.cjs");
const {variantScope,chooseVariant,variantKeyFor}=require("@/lib/pokemon/bnsVariantChoice.cjs");
const {selectionMatches,handoffMatches,finalRecheckMatches,mercariManualHandoffAvailable,mercariManualOfferAllowed,bnsSandboxAvailable,bnsSandboxListingAllowed,bnsSandboxDestination,bnsSandboxSelectionMatches,bnsSandboxHandoffMatches}=require("@/lib/pokemon/bnsChatState.cjs");
const STOPPED_ERROR="The check was stopped. Refresh before continuing.",CHECK_UNFINISHED="This check could not finish. Refresh before continuing.";
export default function useCommerceFlow({transport=pokemonApi,canStart=()=>true,manualMercariHandoff=false,bnsSandboxPreview=false}:{transport?:CommerceTransport;canStart?:()=>boolean;manualMercariHandoff?:boolean;bnsSandboxPreview?:boolean}={}) {
  const config=useRef({transport,canStart});config.current={transport,canStart};
  const [research,setResearch]=useState<Research|null>(null),[selection,setSelection]=useState<Selection|null>(null),[receipt,setReceipt]=useState<Handoff|null>(null),
    [selectedOfferId,setSelectedOfferId]=useState(""),[grade,setGradeState]=useState(""),[currency,setCurrencyState]=useState("JPY"),
    [country,setCountryState]=useState("HK"),[region,setRegionState]=useState(""),[forwarder,setForwarderState]=useState(""),
    [variantChoice,setVariantChoice]=useState<VariantChoice|null>(null),[pending,setPending]=useState(""),[error,setError]=useState(""),[clock,setClock]=useState(Date.now()),[receivedAt,setReceivedAt]=useState(0),[certificateResults,setCertificateResults]=useState<Record<string,PsaVerification>>({}),[recheckRequired,setRecheckRequired]=useState(false),[finalChecked,setFinalChecked]=useState(false);
  const [researchNotStarted,setResearchNotStarted]=useState(false);
  const flight=useRef<AbortController|null>(null),generation=useRef(0),running=useRef(false),unread=useRef(false);
  const rows:Offer[]=visibleOffers(research?.offers||[],grade,currency),
    chosen=(manualMercariHandoff||bnsSandboxPreview?research?.offers:rows)?.find(o=>o.offer_id===selectedOfferId),
    selectionExpired=!!selection&&Date.parse(selection.expires_at)<=clock,
    scope=variantScope(selection?.selection_id||"",forwarder,country,region),
    variantExpired=!!receipt?.provider_result?.details.variants?.length&&receivedAt+300000<=clock,
    variantKey:string=variantExpired?"":variantKeyFor(receipt?.provider_result,variantChoice,scope)||"";
  useEffect(()=>()=>{generation.current++;flight.current?.abort();},[]);
  useEffect(()=>{
    const deadlines=[...(research?.offers.map(o=>o.fresh_until?Date.parse(o.fresh_until):0)||[]),...Object.values(certificateResults).map(r=>r.expires_at?Date.parse(r.expires_at):0),selection?Date.parse(selection.expires_at):0,receipt?.quote?Date.parse(receipt.quote.buyship.expires_at):0,receipt?.provider_result?.details.variants?.length?receivedAt+300000:0].filter(t=>t>Date.now());
    if(!deadlines.length)return;
    const timer=setTimeout(()=>setClock(Date.now()),Math.max(1,Math.min(...deadlines)-Date.now()+5));return()=>clearTimeout(timer);
  },[selection,receipt,receivedAt,clock,research,certificateResults]);
  function invalidateSelection(){setFinalChecked(false);setSelection(null);setReceipt(null);setVariantChoice(null);setReceivedAt(0);setError("");}
  function reset(){setResearchNotStarted(false);generation.current++;flight.current?.abort();running.current=false;setPending("");setResearch(null);setCertificateResults({});setSelectedOfferId("");setRecheckRequired(false);invalidateSelection();}
  function dropUnread(){if(unread.current)setResearch(null);unread.current=false;}
  function stop(){dropUnread();generation.current++;flight.current?.abort();running.current=false;setPending("");invalidateSelection();if(pending==="select"||pending==="handoff"||pending==="recheck-handoff"){setSelectedOfferId("");setRecheckRequired(true);}setError(STOPPED_ERROR);}
  function clearStoppedError(){setError(current=>current===STOPPED_ERROR||current===CHECK_UNFINISHED?"":current);}
  function contextChanged(){dropUnread();generation.current++;flight.current?.abort();running.current=false;setPending("");invalidateSelection();if(pending==="select"||pending==="handoff"||pending==="recheck-handoff"){setSelectedOfferId("");setRecheckRequired(true);}}
  function setGrade(value:string){if(value!==grade){contextChanged();setGradeState(value);setSelectedOfferId("");}}
  function setCurrency(value:string){if(value!==currency){contextChanged();setCurrencyState(value);setSelectedOfferId("");}}
  function setCountry(value:string){if(value!==country){contextChanged();setCountryState(value);setRegionState("");}}
  function setRegion(value:string){if(value!==region){contextChanged();setRegionState(value);}}
  function setForwarder(value:string){if(value!==forwarder){contextChanged();setForwarderState(value);}}
  function chooseOffer(id:string){if(running.current)return;const offer=rows.find(o=>o.offer_id===id);if(!offer||!research||!sourceReadAllowed(research,offer.source)||!canSelectForTarget(offer,research.card_id,Date.now(),certificateResults[id]))return;setSelectedOfferId(id);if(id!==selectedOfferId)invalidateSelection();}
  async function task(kind:string,work:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
    if(running.current||!config.current.canStart())return;
    running.current=true;const c=new AbortController(),mine=++generation.current;flight.current=c;setPending(kind);setError("");
    const current=()=>mine===generation.current&&!c.signal.aborted;
    try{await work(c.signal,current);}catch(e){if(current()){if(kind==="research")setResearchNotStarted((e as {sellerResearchNotStarted?:boolean})?.sellerResearchNotStarted===true);invalidateSelection();if(kind==="select"||kind==="handoff"||kind==="recheck-handoff"){setSelectedOfferId("");setRecheckRequired(true);}setError(e instanceof Error&&e.name!=="AbortError"?e.message:CHECK_UNFINISHED);}}
    finally{if(mine===generation.current){running.current=false;setPending("");setClock(Date.now());}}
  }
  async function researchOffers(payload:{card_id:string;query:string;platforms:string[];product_urls?:string[]}){
    if(running.current||!config.current.canStart())return;
    setResearchNotStarted(false);setResearch(null);setCertificateResults({});setSelectedOfferId("");invalidateSelection();
    await task("research",async(signal,current)=>{
      // The listings show as they come in; the buttons wait until the chat has been read back (0.5 s, live 2026-12-24). A
      // check that ends before that, by Stop or a failed read, takes them away again, as nothing may go on from it.
      const fits=(value:Research)=>{validateCommerceResponse("research",value);if(value.card_id!==payload.card_id)throw Error("The research did not match this catalog printing.");return value;};
      let result:Research;
      try{result=fits(await config.current.transport<Research>("commerce/research",payload,signal,value=>{fits(value);if(current()){unread.current=true;setResearch(value);}}));}
      catch(error){if(current())dropUnread();throw error;}
      if(!current())return;unread.current=false;setResearch(result);setRecheckRequired(false);setForwarderState(result.forwarders.find(p=>p.id==="buyship"&&(p.quote_available||p.manual_handoff_available))?.id||result.forwarders.find(p=>p.quote_available||p.manual_handoff_available)?.id||"");
      const currencies=[...new Set(result.offers.map(o=>o.currency||"unreported"))];if(!currencies.includes(currency))setCurrencyState(currencies[0]||"JPY");
    });
  }
  async function selectOffer(id=selectedOfferId){
    if(running.current||!config.current.canStart())return;
    if(recheckRequired){setError("Refresh listing research before choosing again.");return;}
    const offer=rows.find(o=>o.offer_id===id);if(!research||!offer){setError("Choose an exact listing from the current comparison.");return;}
    if(!sourceReadAllowed(research,offer.source)){invalidateSelection();setError("This source is not active. Captured offers remain visible, but selection and BNS checks need approved source access.");return;}
    if(!canSelectForTarget(offer,research.card_id,Date.now(),certificateResults[id])){setError("This observation is sold, unavailable, expired or needs review. It cannot be selected.");return;}
    setSelectedOfferId(id);invalidateSelection();
    await task("select",async(signal,current)=>{
      const value=await config.current.transport<Selection>("commerce/select",{card_id:research.card_id,offer_id:offer.offer_id,expected_observed_at:offer.observed_at,expected_price_minor:offer.price_minor,currency:offer.currency},signal);
      validateCommerceResponse("select",value);if(!selectionMatches(value,offer))throw Error("The selected listing changed. Research it again.");if(current())setSelection(value);
    });
  }
  function pickVariant(index:number){
    if(pending||selectionExpired||variantExpired)return;
    const next=chooseVariant(receipt?.provider_result,index,scope);
    if(!next){setError("Choose a current in-stock option from the provider response.");return;}
    setVariantChoice(next);setError("");
  }
  // A per-listing request (listingId) exists only in the two private-beta modes: the manual Mercari URL, or the
  // Buy&Ship sandbox quote preview. Every other mode continues the listing chosen with Select.
  async function prepareHandoff(listingId?:string, onStarted?:()=>void){
    if(running.current||!config.current.canStart())return;
    if(recheckRequired){setError("Refresh listing research before continuing.");return;}
    const perListing=listingId!==undefined;
    if(perListing!==(manualMercariHandoff||bnsSandboxPreview))return;
    const manual=perListing&&manualMercariHandoff,sandbox=perListing&&!manualMercariHandoff;
    const listing=perListing?research?.offers.find(o=>o.offer_id===listingId):chosen;
    if(!research||!listing){setError("Choose an exact listing before continuing.");return;}
    if(!sourceReadAllowed(research,listing.source)){invalidateSelection();setError("This source is not active. Refresh before continuing.");return;}
    const eligible=manual
      ? mercariManualHandoffAvailable(research)&&mercariManualOfferAllowed(listing,research.card_id,Date.now(),certificateResults[listing.offer_id])
      : sandbox
        ? bnsSandboxAvailable(research)&&bnsSandboxListingAllowed(listing,research.card_id,Date.now(),certificateResults[listing.offer_id])
        : canSelectForTarget(listing,research.card_id,Date.now(),certificateResults[listing.offer_id]);
    if(!eligible){invalidateSelection();setError(manual?"Refresh this Mercari listing before continuing to Buy&Ship.":sandbox?"Refresh this listing before requesting a Buy&Ship sandbox quote.":"This listing needs fresh, available evidence without a grading or certificate conflict before handoff.");return;}
    const sandboxDestination=sandbox?bnsSandboxDestination(country,region):null;
    if(sandbox&&!sandboxDestination){setError(country==="US"?"Add a two-letter US state before requesting a Buy&Ship sandbox quote.":"Choose Hong Kong or the United States for a Buy&Ship sandbox quote.");return;}
    const forwarderId=perListing?"buyship":forwarder;
    const destination=manual?{country:"HK"}:sandbox?sandboxDestination:{country,...(country==="US"?{state:region}:{})};
    const path=research.forwarders.find(p=>p.id===forwarderId);
    if(!path||!path.quote_available&&!path.manual_handoff_available){setError("Choose a buying path available for this check.");return;}
    if(destination.country==="US"&&!/^[A-Z]{2}$/.test(region)){setError("Add a two-letter US state before continuing.");return;}
    if(selectionExpired&&(!perListing||selectedOfferId===listing.offer_id)){setError("This selection expired. Refresh the research and choose the listing again.");return;}
    // Listing options belong to the listing (and destination) they were returned for. A sandbox request for another
    // listing starts fresh; one for the same listing must use a current option.
    const optionsApply=!sandbox||selectedOfferId===listing.offer_id&&receipt?.product_url===listing.url;
    if(variantExpired&&optionsApply){invalidateSelection();setError("The listing options expired. Choose the listing again before requesting another preview.");return;}
    if(optionsApply&&receipt?.provider_result?.details.variants?.length&&!variantKey){setError("Choose an in-stock listing option before requesting another preview.");return;}
    const mercariCardId=manual?research.card_id:undefined;
    const matchesSelection=(value:Selection|null)=>sandbox?bnsSandboxSelectionMatches(value,listing,research.card_id,Date.now()):selectionMatches(value,listing,Date.now(),mercariCardId);
    const retained=matchesSelection(selection)?selection:null,key=manual?"":sandbox&&!optionsApply?"":variantKey;
    if(perListing){setSelectedOfferId(listing.offer_id);setSelection(retained);}
    setReceipt(null);setVariantChoice(null);setReceivedAt(0);
    await task("handoff",async(signal,current)=>{
      onStarted?.();
      let selected=retained;
      if(!selected){
        selected=await config.current.transport<Selection>("commerce/select",{card_id:research.card_id,offer_id:listing.offer_id,expected_observed_at:listing.observed_at,expected_price_minor:listing.price_minor,currency:listing.currency},signal);
        validateCommerceResponse("select",selected);if(!matchesSelection(selected))throw Error("The listing evidence changed. Research it again.");
        if(!current())return;setSelection(selected);
      }
      const result=await config.current.transport<Handoff>("commerce/handoff",{selection_id:selected.selection_id,forwarder:forwarderId,destination,...(key?{variant_key:key}:{})},signal);
      validateCommerceResponse("handoff",result);if((result.quote||result.provider_result?.status==="variant_selection_required")&&!path.quote_available)throw Error("This buying path did not offer a quote capability. Refresh before continuing.");
      const matched=sandbox
        ? bnsSandboxHandoffMatches(result,listing,research.card_id,destination,key,selected.expires_at,Date.now(),selected.selection_id)
        : handoffMatches(result,listing,research.card_id,forwarderId,destination,key,selected.expires_at,Date.now(),manual?selected.selection_id:undefined);
      if(!matched)throw Error("The handoff did not match this listing and destination. Research and choose again.");
      if(current()){setReceipt(result);setReceivedAt(Date.now());}
    });
  }
  async function finalRecheck(){
    if(running.current||!config.current.canStart()||recheckRequired||!chosen||!selection||!receipt?.review_id||receipt.mode!=="synthetic_fixture")return;
    const review=receipt.review_id,selected=selection,offer=chosen;setFinalChecked(false);
    await task("recheck-handoff",async(signal,current)=>{
      const result=await config.current.transport<any>("commerce/recheck-handoff",{selection_id:selected.selection_id,review_id:review,forwarder,destination:{country,...(country==="US"?{state:region}:{})}},signal);
      if(!finalRecheckMatches(result,offer,selected.expires_at))throw Error("The listing changed. Research and choose it again.");
      if(current()){setFinalChecked(true);setReceipt(null);setSelection(null);}
    });
  }
  function recordCertificateResult(offerId:string,result:PsaVerification){
    const offer=research?.offers.find(o=>o.offer_id===offerId);if(!offer||offer.grade.company!=="PSA")return;
    const claim=offer.certificate?.number_claim||offer.certificate_number_claim;
    if(claim&&claim!==result.certificate_number)return;
    setCertificateResults(previous=>({...previous,[offerId]:result}));
    if(certificateBlocksSelection(result)&&selectedOfferId===offerId){setSelectedOfferId("");invalidateSelection();}
  }
  const bindingKey=JSON.stringify([research?.card_id,selectedOfferId,selection?.selection_id,selectionExpired,country,region,forwarder,grade,currency]);
  return {research,researchNotStarted,selection,receipt,selectedOfferId,chosen,rows,grade,currency,country,region,forwarder,pending,error,clock,selectionExpired,variantExpired,variantKey,running,bindingKey,
    certificateResults,recheckRequired,finalChecked,finalRecheck,recordCertificateResult,setGrade,setCurrency,setCountry,setRegion,setForwarder,setError,chooseOffer,researchOffers,selectOffer,pickVariant,prepareHandoff,reset,stop,clearStoppedError,invalidateSelection};
}
