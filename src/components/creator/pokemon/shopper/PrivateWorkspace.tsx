"use client";
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from "react";
import {ArrowLeft, ArrowUp, Columns2, Square} from "lucide-react";
import ShopperShell,{ShopperWelcome,shopperStyles,type ShopperView} from "./ShopperShell";
import {useGradedListingSearch} from "./GradedListingSearch";
import ProductResults from "./ProductResults";
import ShopperResearch from "./ShopperResearch";
import SellerPrintingPicker from "./SellerPrintingPicker";
import type {Card} from "@/lib/pokemon/types";
import type {GradedIntent} from "./GradedListingSearch";
import type {Listing} from "./useListingProducts";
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
  marketSources?:string[];printingEbayOffers?:(card:Card,grade:string,referenceArtwork?:ReactNode,comparisonSlot?:HTMLElement|null,onListings?:(results:import("./EbayInvitePanel").EbayListings|null)=>void,othersShown?:boolean)=>ReactNode;allowsGrade?:(grade:string)=>boolean;controls:ReactNode; matches:(offer:Offer)=>boolean; customized:boolean; customGrade:boolean; researchGrade?:string; showAll?:()=>void; anyGrade?:()=>void; selectPsaGrade:(grade:string)=>boolean; showFee:boolean; showShopify:boolean; allowsEbayGrade?:(grade:string)=>boolean;
};
export type WorkspaceProps={
  onMarketResearch:(card:Card,intent?:GradedIntent,seen?:Listing[])=>void;listingFilters?:ListingFilters; offerCount?:number;
  // A Back that only closes a sheet or an offer (backSteps.cjs): the page under it stays the one it was.
  ownBack?:(event:Event)=>boolean;
  // How to close the seller's listing open in the results, or null: the browser's Back does it.
  onListing?:(close:(()=>void)|null)=>void;
  agent:Agent;
  // The open card's own page, shown in place of the page under it, which keeps its place. onCloseCard: back to that page.
  // onLeaveCard: on to another one, with the card's page left in the browser's history.
  // cardWaiting: the card's page is only its waiting page. onBackFromCard: the page's own Back (else onCloseCard).
  cardPage?:ReactNode;cardWaiting?:boolean;onBackFromCard?:()=>void;onCloseCard?:()=>void;onLeaveCard?:()=>void;onPreferences?:()=>void;
  // Conversation history over a card's page; without it, it opens over Find. chosenChats: goes up when one is chosen there.
  onHistory?:()=>void; chosenChats?:number; cardHub?:boolean; watchlist?:ReactNode; conversation:ReactNode; dialog:ReactNode; resume:ReactNode;
  input:string; onInput:(text:string)=>void; onSubmit:(text:string)=>void; onStop:()=>void;
  busy:boolean; canAct:boolean; soldEnabled:boolean; canFindSellers:boolean; orderPartition:string|null; ebaySearch:boolean; ebayStandalonePage?:boolean;
};

const { viewFromHash } = require("@/lib/pokemon/shopperSections.cjs") as {viewFromHash:(hash:string,cardHub:boolean)=>ShopperView};

const useCommitEffect=typeof window==="undefined"?useEffect:useLayoutEffect;
export default function PrivateWorkspace({ownBack,onListing,onMarketResearch,listingFilters,offerCount,agent:a,cardHub=false,watchlist,conversation,dialog,resume,input,onInput,onSubmit,onStop,busy,canAct,soldEnabled,canFindSellers,orderPartition,ebaySearch,ebayStandalonePage=true,cardPage=null,cardWaiting=false,onBackFromCard,onCloseCard,onLeaveCard,onPreferences,onHistory,chosenChats=0}:WorkspaceProps) {
  const [view,setView]=useState<ShopperView>("chat"), [visitedResearch,setVisitedResearch]=useState(false);
  const labels:Record<string,string>={snkrdunk:"SNKRDUNK",mercari:"Mercari",shopify:"Shopify stores",ebay:"eBay US",ebay_us:"eBay US"};
  const markets=listingFilters?.marketSources?.map(id=>labels[id]||id) || [];
  const textarea=useRef<HTMLTextAreaElement>(null);
  const {turn,submit:submitGraded,clear:clearGraded,readPage,needsContext} = useGradedListingSearch(ebaySearch,listingFilters?.allowsEbayGrade);
  const previousThread=useRef(a.thread?.id);
  const acquiringComparisonChat=useRef<GradedIntent|null>(null);
  // A search asked on a card's page opened from another page than Find: its results are on Find.
  const searchedHere=useRef(false);
  useEffect(() => { if(searchedHere.current){searchedHere.current=false;return;} acquiringComparisonChat.current=null;clearGraded(); },[view,ebaySearch,clearGraded]);
  // What the shopper asked on a card's page, answered there while the card stays open. A question about something else
  // closes the card, and Find has the answer.
  const [askedHere,setAskedHere]=useState<{text:string;after:number;card:string}|null>(null);
  // A card opened from the Watchlist is left for Find, as by the menu: stepping back from it would show the Watchlist.
  // With the commit, and so before the page (MobileAgent) takes its own step back from the closed card.
  useCommitEffect(()=>{
    if(!askedHere||cardPage)return;
    setAskedHere(null);
    if(a.card)return;
    clearGraded(); // the answer is under the results of an earlier search
    if(view!=="chat"){onLeaveCard?.();navigate("chat");}
  },[askedHere,cardPage,a.card]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if(previousThread.current===a.thread?.id)return;
    // The first offer check can create the shopper’s first saved chat. Keep the
    // graded search beneath that comparison, also when Back closed it before the check answered, but clear it when changing chats.
    const ownComparison=!previousThread.current && !!a.thread?.id && (a.sheet==="compare" || a.sheet===null) &&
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
  useEffect(()=>{
    const field=textarea.current;
    if(field){field.style.height="auto";field.style.height=Math.min(140,field.scrollHeight)+"px";}
  },[input,view,welcome]);
  // The Watchlist and Orders scroll in the shell's own frame, which a card's page takes over: their place is put back.
  const under=useRef<HTMLDivElement>(null),covered=useRef(false),place=useRef({view,top:0}),onCard=!!cardPage;
  useCommitEffect(()=>{
    covered.current=onCard;
    const frame=under.current?.closest("main");
    if(!onCard&&frame&&place.current.view===view)frame.scrollTop=place.current.top;
  },[onCard]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{
    const frame=under.current?.closest("main");if(!frame)return;
    const keep=()=>{if(!covered.current)place.current={view,top:frame.scrollTop};};
    keep();frame.addEventListener("scroll",keep,{passive:true});
    return()=>frame.removeEventListener("scroll",keep);
  },[view]);
  function navigate(next:ShopperView){
    if(cardPage){if(next===view){onCloseCard?.();return;}onLeaveCard?.();}
    if(next===view)return;
    if(next==="explorer"||next==="compare")setVisitedResearch(true);
    // Fragment navigation preserves the server-owned conversation query and private entry path.
    window.location.hash=next==="chat"?"chat":next;
    setView(next);
  }
  // A chat chosen over a card's page is shown on Find, not under the results or the Watchlist the card came from.
  useCommitEffect(()=>{if(!chosenChats)return;clearGraded();setView("chat");},[chosenChats]);// eslint-disable-line react-hooks/exhaustive-deps
  function searchPartner(query:string){
    if(!canAct)return;
    clearGraded();
    navigate("chat");
    a.flow.setCountry("US");a.flow.setRegion("CA");
    void a.searchCatalog(query);
  }
  // Results are cards from every shop; opening one compares all its offers here (product decision, 2026-12-25).
  const openProduct=(card:Card,intent:GradedIntent,offers:Listing[])=>{acquiringComparisonChat.current=intent;onMarketResearch(card,intent,offers);};
  const marketPicker=()=>{
    const sources=listingFilters?.printingEbayOffers ? [...markets,cardHub?"eBay US":"eBay US (on request)"] : markets;
    return canFindSellers && sources.length>0 &&
    <SellerPrintingPicker sources={sources} ready={canAct} activeCard={a.card} onChoose={card=>onMarketResearch(card)}/>;
  };
  function sendMessage(text: string) {
    const question = text.trim();
    if (!canAct || !question) return;
    if (/^(?:(?:please )?(?:show|view|track|open|check)(?: me)? (?:my |the )?orders?(?: status)?|my orders|order status)[.!?]?$/i.test(question)) {
      onInput("");
      navigate("orders");
      return;
    }
    if (submitGraded(question,!!cardPage&&!cardWaiting)) {
      if(cardPage&&view==="chat")onCloseCard?.();
      else if(cardPage){searchedHere.current=true;navigate("chat");}
      onInput("");
      return;
    }
    // A card still on its way can't be asked about: Find has the answer (re-check 2026-12-25: it was given under the
    // waiting page, or there about the chat's last card).
    if(cardWaiting){clearGraded();navigate("chat");}
    else if(cardPage&&a.card)setAskedHere({text:question,after:a.messages.length,card:a.card.card_id});
    onSubmit(question);
  }
  const replyHere=askedHere&&askedHere.card===a.card?.card_id?a.localTurn?.answer||[...a.messages.slice(askedHere.after)].reverse().find(m=>m.role==="assistant"&&!m.commerce)?.text||(busy?"One moment…":""):"";
  const composer = <form className={s.composer} onSubmit={event => { event.preventDefault(); sendMessage(input); }}>
    <textarea aria-label="Message Pot" ref={textarea} rows={1} placeholder={cardPage&&!cardWaiting ? "Ask about this card…" : welcome ? "Search cards, grades, or sellers…" : "Message Pot…"} value={input} maxLength={2000} disabled={!canAct}
      onChange={event => onInput(event.target.value)} onKeyDown={event => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }
      }}/>
    <button type="submit" aria-label="Send message" disabled={!canAct || !input.trim()}><ArrowUp size={19}/></button>
  </form>;
  return <ShopperShell view={view} busy={busy} cardHub={cardHub} card={!!cardPage} onNavigate={navigate} onNewChat={()=>{if(a.newChat()){if(cardPage)onLeaveCard?.();clearGraded();onInput("");setVisitedResearch(false);navigate("chat");}}}
    onShortlist={()=>cardHub?navigate("watchlist"):a.setSheet("saved")} shortlistLabel={cardHub?"Watchlist":"Shortlist"} onHistory={()=>{if(onHistory){onHistory();return;}navigate("chat");a.setSheet("history");}} onPreferences={()=>onPreferences?onPreferences():a.setSheet("preferences")}>
    {cardPage&&<section className={s.cardPage} aria-label="Card">
      <div className={s.cardScroll} key={a.card?.card_id||"opening"}><div className={s.cardInner}>
        <button type="button" className={s.cardBack} onClick={()=>(onBackFromCard||onCloseCard)?.()}><ArrowLeft size={16} aria-hidden="true"/><span>{turn?turn.question:view==="watchlist"?"Watchlist":view==="orders"?"Orders":"Back"}</span></button>
        {cardPage}
      </div></div>
      <footer className={s.dock}>
        {replyHere&&<div className={s.cardAnswer} role="status"><p>{askedHere!.text}</p><p>{replyHere}</p></div>}
        {busy&&a.pending!=="history"&&<button type="button" className={s.tool} onClick={onStop}><Square size={13}/> Stop this check</button>}
        {composer}
      </footer>
    </section>}
    {/* The page the card was opened from stays as it was, out of sight. */}
    <div ref={under} className={cardPage?s.behind:s.shown} hidden={!!cardPage}>
    <PartnerRequestBanner disabled={!canAct} onSearch={searchPartner}/>
    {view==="chat"&&<section className={shopperStyles.chat} aria-label="Chat with Pot">
      {!turn && resume}
      {welcome?<ShopperWelcome
        examples={[
          { label: "Japanese shiny Pikachu", run: () => { onInput(""); void a.searchCatalog(catalogLanguageQuery("Japanese shiny Pikachu")); } },
          { label: "Japanese PSA 10s under $300", run: () => sendMessage("Japanese PSA 10s under $300") },
        ]} disabled={!canAct}>
        {!cardPage&&composer}
      </ShopperWelcome>:<>{turn ? <ProductResults turn={turn} ready={canFindSellers} needsContext={needsContext} onPage={readPage} onClose={clearGraded} onCard={openProduct} onListing={onListing}
          storesEnabled={!!listingFilters?.marketSources?.includes("shopify") && listingFilters?.allowsGrade?.(turn.intent.grade)!==false}/> : conversation}<footer className={s.dock}>
        {busy&&a.pending!=="history"&&<button type="button" className={s.tool} onClick={onStop}><Square size={13}/> Stop this check</button>}
        {!turn && a.card && <p className={s.context}>{[a.card.name, a.card.set_code, a.card.collector_number].filter(Boolean).join(" · ")}</p>}
        {!cardPage&&composer}
      </footer></>}
      {!welcome && <div className={s.tools}>
        {!turn&&canFindSellers&&(!cardHub||a.card)&&<button disabled={busy&&!(cardHub&&["research","shopify","commerce"].includes(a.pending))} onClick={()=>a.card?a.setSheet("compare"):navigate("offers")}><Columns2 size={15}/> Compare buying options</button>}
        {/* The protected eBay page expects document navigation. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        {ebaySearch&&ebayStandalonePage&&!cardHub&&<a href="/creator/pokemon-collector/ebay">Search eBay US ↗</a>}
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
    </div>
    {dialog}
  </ShopperShell>;
}
