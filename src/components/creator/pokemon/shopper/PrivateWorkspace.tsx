"use client";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {ArrowUp, Columns2, Square} from "lucide-react";
import ShopperShell,{ShopperWelcome,shopperStyles,type ShopperView} from "./ShopperShell";
import {GradedListingTurn,useGradedListingSearch} from "./GradedListingSearch";
import ShopperResearch from "./ShopperResearch";
import SellerPrintingPicker from "./SellerPrintingPicker";
import ShopifyGradedListings from "./ShopifyGradedListings";
import type {Card} from "@/lib/pokemon/types";
import type {GradedIntent} from "./GradedListingSearch";
import ShopperOrders from "./ShopperOrders";
import OrderTimeline from "./OrderTimeline";
import {PartnerRequestBanner} from "./PartnerHandoff";
import type {Offer} from "@/lib/pokemon/commerceTypes";
import type useMobileAgent from "./useMobileAgent";
import s from "./PrivateWorkspace.module.css";

const { catalogLanguageQuery } = require("@/lib/pokemon/commerceChat.cjs");
const { requestedGrade } = require("@/lib/pokemon/shopperOfferFilters.cjs");

type Agent=ReturnType<typeof useMobileAgent>;
export type ListingFilters={
  marketSources?:string[];printingEbayOffers?:(card:Card,grade:string,referenceArtwork?:ReactNode,comparisonSlot?:HTMLElement|null,onListings?:(results:import("./EbayInvitePanel").EbayListings|null)=>void)=>ReactNode;allowsGrade?:(grade:string)=>boolean;controls:ReactNode; matches:(offer:Offer)=>boolean; customized:boolean; customGrade:boolean; researchGrade?:string; showAll?:()=>void; selectPsaGrade:(grade:string)=>boolean; showFee:boolean; showShopify:boolean; allowsEbayGrade?:(grade:string)=>boolean;
};
export type WorkspaceProps={
  onMarketResearch:(card:Card,intent?:GradedIntent)=>void;listingFilters?:ListingFilters; offerCount?:number;
  // A Back that only closes a sheet or an offer (backSteps.cjs): the page under it stays the one it was.
  ownBack?:(event:Event)=>boolean;
  agent:Agent; cardHub?:boolean; watchlist?:ReactNode; conversation:ReactNode; dialog:ReactNode; resume:ReactNode;
  input:string; onInput:(text:string)=>void; onSubmit:(text:string)=>void; onStop:()=>void;
  busy:boolean; canAct:boolean; soldEnabled:boolean; canFindSellers:boolean; orderPartition:string|null; ebaySearch:boolean; ebayStandalonePage?:boolean;
};

const { viewFromHash } = require("@/lib/pokemon/shopperSections.cjs") as {viewFromHash:(hash:string,cardHub:boolean)=>ShopperView};

export default function PrivateWorkspace({ownBack,onMarketResearch,listingFilters,offerCount,agent:a,cardHub=false,watchlist,conversation,dialog,resume,input,onInput,onSubmit,onStop,busy,canAct,soldEnabled,canFindSellers,orderPartition,ebaySearch,ebayStandalonePage=true}:WorkspaceProps) {
  const [view,setView]=useState<ShopperView>("chat"), [visitedResearch,setVisitedResearch]=useState(false);
  const labels:Record<string,string>={snkrdunk:"SNKRDUNK",mercari:"Mercari",shopify:"Shopify stores",ebay:"eBay US",ebay_us:"eBay US"};
  const markets=listingFilters?.marketSources?.map(id=>labels[id]||id) || [];
  const [printingSeed,setPrintingSeed]=useState<{query:string;scope:string}|null>(null);
  const textarea=useRef<HTMLTextAreaElement>(null);
  const {turn,submit:submitGraded,clear:clearGraded,readPage,needsContext} = useGradedListingSearch(ebaySearch,listingFilters?.allowsEbayGrade);
  const previousThread=useRef(a.thread?.id);
  const acquiringComparisonChat=useRef<GradedIntent|null>(null);
  useEffect(() => { acquiringComparisonChat.current=null;clearGraded(); },[view,ebaySearch,clearGraded]);
  useEffect(() => {
    if(previousThread.current===a.thread?.id)return;
    // The first offer check can create the shopper’s first saved chat. Keep the
    // graded search beneath that comparison, but clear it when changing chats.
    const ownComparison=!previousThread.current && !!a.thread?.id && a.sheet==="compare" &&
      !!turn && acquiringComparisonChat.current===turn.intent && a.gradedOfferSearch?.intent===turn.intent;
    previousThread.current=a.thread?.id;
    acquiringComparisonChat.current=null;
    if(!ownComparison)clearGraded();
  },[a.thread?.id,a.sheet,a.gradedOfferSearch,turn,clearGraded]);
  useEffect(() => {
    if (a.sheet && a.sheet!=="compare" && a.sheet!=="handoff") clearGraded();
  },[a.sheet,clearGraded]);
  const welcome=!turn&&a.ready&&!busy&&!a.error&&!a.thread?.busy&&!a.restoringConversation&&!a.messages.length&&!a.draft&&!a.notice&&!a.localTurn;
  useEffect(()=>{
    function sync(event?:Event){
      if(event?.type==="popstate"&&ownBack?.(event))return;
      // Its address may already have been replaced by such a step.
      if(event?.type==="hashchange"&&(event as HashChangeEvent).newURL!==window.location.href)return;
      const next=viewFromHash(window.location.hash,cardHub);
      if(next==="explorer"||next==="compare")setVisitedResearch(true);
      setView(next);
    }
    sync();
    window.addEventListener("hashchange",sync);
    window.addEventListener("popstate",sync);
    return ()=>{window.removeEventListener("hashchange",sync);window.removeEventListener("popstate",sync);};
  },[cardHub,ownBack]);
  // Another chat opened from any section shows in the chat, as its address says; no page load does that any more.
  useEffect(()=>{if(a.restoringConversation)setView(viewFromHash(window.location.hash,cardHub));},[a.restoringConversation,cardHub]);
  useEffect(()=>{
    const field=textarea.current;
    if(field){field.style.height="auto";field.style.height=Math.min(140,field.scrollHeight)+"px";}
  },[input,view,welcome]);
  function navigate(next:ShopperView){
    if(next===view)return;
    if(next==="explorer"||next==="compare")setVisitedResearch(true);
    // Fragment navigation preserves the server-owned conversation query and private entry path.
    window.location.hash=next==="chat"?"chat":next;
    setView(next);
  }
  function searchPartner(query:string){
    if(!canAct)return;
    clearGraded();
    navigate("chat");
    a.flow.setCountry("US");a.flow.setRegion("CA");
    void a.searchCatalog(query);
  }
  const broadScope=turn ? JSON.stringify([turn.intent.language,turn.intent.grader,turn.intent.grade,turn.intent.currency,turn.intent.priceMinor,turn.intent.comparison]) : "";
  const marketPicker=(intent?:GradedIntent)=>{
    const sources=!intent && listingFilters?.printingEbayOffers ? [...markets,cardHub?"eBay US":"eBay US (on request)"] : markets;
    return canFindSellers && sources.length>0 && (!intent || listingFilters?.allowsGrade?.(intent.grade)!==false) &&
    <SellerPrintingPicker key={intent?.language||"all"} language={intent?.language} seed={intent && printingSeed?.scope===broadScope?printingSeed:undefined} sources={sources} ready={canAct} activeCard={a.card}
      onChoose={card=>{acquiringComparisonChat.current=intent||null;onMarketResearch(card,intent);}}/>;
  };
  function sendMessage(text: string) {
    const question = text.trim();
    if (!canAct || !question) return;
    if (/^(?:(?:please )?(?:show|view|track|open|check)(?: me)? (?:my |the )?orders?(?: status)?|my orders|order status)[.!?]?$/i.test(question)) {
      onInput("");
      navigate("orders");
      return;
    }
    if (submitGraded(question)) {
      onInput("");
      return;
    }
    onSubmit(question);
  }
  const composer = <form className={s.composer} onSubmit={event => { event.preventDefault(); sendMessage(input); }}>
    <textarea aria-label="Message Pot" ref={textarea} rows={1} placeholder={welcome ? "Search cards, grades, or sellers…" : "Message Pot…"} value={input} maxLength={2000} disabled={!canAct}
      onChange={event => onInput(event.target.value)} onKeyDown={event => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }
      }}/>
    <button type="submit" aria-label="Send message" disabled={!canAct || !input.trim()}><ArrowUp size={19}/></button>
  </form>;
  return <ShopperShell view={view} busy={busy} cardHub={cardHub} onNavigate={navigate} onNewChat={()=>{if(a.newChat()){clearGraded();onInput("");setVisitedResearch(false);navigate("chat");}}}
    onShortlist={()=>cardHub?navigate("watchlist"):a.setSheet("saved")} shortlistLabel={cardHub?"Watchlist":"Shortlist"} onHistory={()=>{navigate("chat");a.setSheet("history");}} onPreferences={()=>a.setSheet("preferences")}>
    <PartnerRequestBanner disabled={!canAct} onSearch={searchPartner}/>
    {view==="chat"&&<section className={shopperStyles.chat} aria-label="Chat with Pot">
      {!turn && resume}
      {welcome?<ShopperWelcome
        examples={[
          { label: "Japanese shiny Pikachu", run: () => { onInput(""); void a.searchCatalog(catalogLanguageQuery("Japanese shiny Pikachu")); } },
          { label: "Japanese PSA 10s under $300", run: () => sendMessage("Japanese PSA 10s under $300") },
        ]} disabled={!canAct}>
        {composer}
      </ShopperWelcome>:<>{turn ? <GradedListingTurn onFindPrinting={markets.length && listingFilters?.allowsGrade?.(turn.intent.grade)!==false ? ()=>setPrintingSeed({query:"",scope:broadScope}) : undefined} broadMarketResults={listingFilters?.marketSources?.includes("shopify") && listingFilters?.allowsGrade?.(turn.intent.grade)!==false ?
          <ShopifyGradedListings key={broadScope} intent={turn.intent} onFindPrinting={query=>setPrintingSeed({query,scope:broadScope})}/> : undefined}
          marketplacePicker={marketPicker(turn.intent)} turn={turn} needsContext={needsContext} onPage={readPage} onClose={clearGraded}/> : conversation}<footer className={s.dock}>
        {busy&&a.pending!=="history"&&<button type="button" className={s.tool} onClick={onStop}><Square size={13}/> Stop this check</button>}
        {!turn && a.card && <p className={s.context}>{[a.card.name, a.card.set_code, a.card.collector_number].filter(Boolean).join(" · ")}</p>}
        {composer}
      </footer></>}
      {!welcome && <div className={s.tools}>
        {!turn&&canFindSellers&&<button disabled={busy} onClick={()=>a.card?a.setSheet("compare"):navigate("offers")}><Columns2 size={15}/> Compare buying options</button>}
        {/* The protected eBay page expects document navigation. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        {ebaySearch&&ebayStandalonePage&&<a href="/creator/pokemon-collector/ebay">Search eBay US ↗</a>}
      </div>}
    </section>}
    {visitedResearch&&<div hidden={view!=="explorer"&&view!=="compare"} key={a.thread?.id||"new"}>
      <ShopperResearch compare={view==="compare"} ready={canAct} cards={a.cards} soldEnabled={soldEnabled} grade={a.flow.grade}
        filterControls={listingFilters?.controls} filtersActive={listingFilters?.customized}
        previousOffers={a.card && offerCount!==undefined ? {card:a.card,open:()=>a.setSheet("compare")} : undefined}
        onCompare={()=>navigate("compare")} onExplore={()=>navigate("explorer")} onSellers={card=>void a.researchCard(card,undefined,requestedGrade(listingFilters,undefined))}/>
    </div>}
    {view==="offers"&&<section className={shopperStyles.workspace} aria-label="Seller offers">
      <h2 className={shopperStyles.workspaceTitle}>Seller offers</h2>
      {listingFilters?.controls}
      {marketPicker() || <p role="status">{canFindSellers?"Choose a marketplace to check offers for a catalog printing.":"Seller checks are unavailable in this workspace."}</p>}
      {ebaySearch&&ebayStandalonePage&&<a href="/creator/pokemon-collector/ebay">Search eBay US listings</a>}
    </section>}
    {view==="watchlist"&&cardHub&&<section className={shopperStyles.workspace}><h2 className={shopperStyles.workspaceTitle}>Watchlist</h2>{watchlist}</section>}
    {view==="orders"&&<section className={shopperStyles.workspace}><h2 className={shopperStyles.workspaceTitle}>Orders</h2>{cardHub?<OrderTimeline partition={orderPartition}/>:<ShopperOrders partition={orderPartition}/>}</section>}
    {dialog}
  </ShopperShell>;
}
