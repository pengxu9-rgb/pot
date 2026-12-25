"use client";
import {useEffect,useLayoutEffect,useRef,useState,type ComponentType} from "react";
import {flushSync} from "react-dom";
import type {WorkspaceProps, ListingFilters} from "./PrivateWorkspace";
import Link from "next/link";
import {ArrowUp,ArrowUpRight,ArrowRight,Bookmark,BookmarkCheck,Check,ChevronDown,Clock3,Columns2,Heart,MessageCircle,Plus,RefreshCw,Search,Settings2,ShieldCheck,Sparkles,X,Square} from "lucide-react";
import type {Research} from "@/lib/pokemon/commerceTypes";
import type {Card,ChatMessage} from "@/lib/pokemon/types";
import {CurrentCards,CatalogArtwork} from "../live/LiveCollector";
import PsaCertificate from "../live/PsaCertificate";
import CertificateEvidence from "../live/CertificateEvidence";
import BnsReview from "../live/BnsReview";
import BnsSandboxOrder, {BnsSandboxResume} from "./BnsSandboxOrder";
import DeliveredPricePreview from "./DeliveredPricePreview";
import BnsSandboxDestination from "./BnsSandboxDestination";
import useMobileAgent from "./useMobileAgent";
import type {GradedIntent} from "./GradedListingSearch";
const {gradedOfferScope}=require("@/lib/pokemon/gradedOfferScope.cjs");
const {printingSearch}=require("@/lib/pokemon/ebayPrintingMatch.cjs");
const {lastCheckFrom,writeCheck}=require("@/lib/pokemon/watchlist.cjs");
const {recordOutside}=require("@/lib/pokemon/orderTimeline.cjs");
const {createBackSteps}=require("@/lib/pokemon/backSteps.cjs");
// The server renders this page too, and has no commit.
const useCommitEffect=typeof window==="undefined"?useEffect:useLayoutEffect;
const {rarityLabel,isAltArt}=require("@/lib/pokemon/rarityLabel.cjs");
const {quoteState}=require("@/lib/pokemon/quoteState.cjs");
import OfferEvidenceBoard from "./OfferEvidenceBoard";
import CardHub,{type CardHubProps} from "./CardHub";
import OpeningCard from "./OpeningCard";
import Watchlist from "./Watchlist";
import HubQuote from "./HubQuote";
import SoldReferencePanel from "./SoldReferencePanel";
import PrivateDecisionReview from "./PrivateDecisionReview";
import OfferJourney from "./OfferJourney";
import useShopifyChoice from "./useShopifyChoice";
import ShopifyBuyingPaths from "./ShopifyBuyingPaths";
import s from "./MobileAgent.module.css";
const {money,mutationReady,hasBudget,budgetFormDraft,budgetMinorFromDraft,visibleOffers,WELCOME_RESEARCH,previewScope,localize}=require("@/lib/pokemon/mobileAgent.cjs");
const {comparisonChannels}=require("@/lib/pokemon/comparisonChannels.cjs");
const {handoffView,mercariManualHandoffAvailable,bnsSandboxAvailable,bnsSandboxListingAllowed,bnsSandboxDestination}=require("@/lib/pokemon/bnsChatState.cjs");
const {sellerView}=require("@/lib/pokemon/sellerEvidence.cjs");
const {sourceReadAllowed}=require("@/lib/pokemon/sourceReadiness.cjs");
const {hubQuotable:hubQuotableOffer,hubHasQuotableOffer}=require("@/lib/pokemon/cardHubOffers.cjs");
const {requestedGrade}=require("@/lib/pokemon/shopperOfferFilters.cjs");
const {ebayHubOffers}=require("@/lib/pokemon/ebayHubOffers.cjs");
const {seenHubOffers,withSeen,ebayEnds,stillShown}=require("@/lib/pokemon/seenHubOffers.cjs");
import type {Listing} from "./useListingProducts";
import type {EbayListings} from "./EbayInvitePanel";
const {englishName}=require("@/lib/pokemon/englishName.cjs");
const {comparisonRecords,canChooseComparison}=require("@/lib/pokemon/comparisonRecords.cjs");
const {mergeResearch,currencyForView}=require("@/lib/pokemon/shopifyCatalog.cjs");
const {shopifyCoverage}=require("@/lib/pokemon/shopifyCoverage.cjs");
const sourceName=(v:string)=>({shopify:"Shopify stores",snkrdunk:"SNKRDUNK",mercari:"Mercari",ebay_us:"eBay",ebay:"eBay"}[v]||v);
const {absoluteTime:time}=require("@/lib/pokemon/displayTime.cjs");
const {variantLabel}=require("@/lib/pokemon/variantLabel.cjs");
// A stored status code ("quote_ready_for_review") as a sentence: "Quote ready for review".
const sentence=(code:string)=>{const t=String(code||"").replaceAll("_"," ");return t.charAt(0).toUpperCase()+t.slice(1);};
const SAVED_STATUSES=["ok","success","researched","partial"];
// Durable history holds only the primary channels. Shopify results are display-only and never saved.
function savedListingsText(c:import("@/lib/pokemon/commerceTypes").CommerceSummary){const names=[...new Set((c.platforms||[]).filter(p=>p.source!=="shopify"&&SAVED_STATUSES.includes(p.status)).map(p=>sourceName(p.source)))];return `${c.offer_count} ${c.offer_count===1?"listing":"listings"}${names.length?" from "+names.join(", "):""} saved to history.`;}
function Avatar({small=false}:{small?:boolean}){return <span className={small?s.dotSmall:s.dot} aria-hidden="true"><span/><span/><span/></span>;}
const busyText:Record<string,string>={agent:"Your catalog agent is thinking…",catalog:"Finding exact catalog printings…",research:"Checking seller listings…",shopify:"Checking Shopify listings…",handoff:"Rechecking the selected URL…",select:"Recording your listing choice…",save:"Checking your saved cards…",preferences:"Updating your brief…",history:"Reading the current conversation…"};
export default function MobileAgent({Workspace,listingFilters,marketReadPreview=false,browsingBeta=false,readOnlyOffers=false,readOnlySources=["snkrdunk"],shopifyEnabled=false,shopifyBuyingEnabled=false,soldReferenceEnabled=false,manualMercariHandoff=false,bnsSandboxPreview=false,bnsSandboxOrders=false,invitedCheckout=false,orderPartition=null,ebayInviteOffersAvailable=false,ebayStandalonePage=true,cardHub=false,rates}:{Workspace?:ComponentType<WorkspaceProps>;listingFilters?:ListingFilters;marketReadPreview?:boolean;browsingBeta?:boolean;readOnlyOffers?:boolean;readOnlySources?:string[];shopifyEnabled?:boolean;shopifyBuyingEnabled?:boolean;soldReferenceEnabled?:boolean;manualMercariHandoff?:boolean;bnsSandboxPreview?:boolean;bnsSandboxOrders?:boolean;invitedCheckout?:boolean;orderPartition?:string|null;ebayInviteOffersAvailable?:boolean;ebayStandalonePage?:boolean;cardHub?:boolean;rates?:CardHubProps["rates"]}){
  const a=useMobileAgent({selectedMarketSources:listingFilters?.marketSources,customGradeFilter:listingFilters?.customGrade?listingFilters:undefined,marketReadPreview,browsingBeta,readOnlyOffers,readOnlySources,shopifyEnabled,shopifyBuyingEnabled,soldReferenceEnabled,manualMercariHandoff,bnsSandboxPreview}),[comparisonCurrency,setComparisonCurrency]=useState("all"),[input,setInput]=useState(""),[budgetDraft,setBudgetDraft]=useState(""),[currencyDraft,setCurrencyDraft]=useState(""),[gradeDraft,setGradeDraft]=useState(""),[countryDraft,setCountryDraft]=useState("HK"),[regionDraft,setRegionDraft]=useState("");
  const shopifyChoice=useShopifyChoice({enabled:shopifyBuyingEnabled&&shopifyEnabled&&a.ready,conversationId:a.thread?.id,madeHere:a.madeHere,cardId:a.card?.card_id,offers:a.shopify?.research?.offers||[],requestedGrade:requestedGrade(listingFilters,a.flow.grade),certificateResults:a.flow.certificateResults});
  useEffect(()=>{if(shopifyBuyingEnabled&&a.sheet!=="compare")shopifyChoice.release();},[shopifyBuyingEnabled,a.sheet,shopifyChoice?.release]);
  function stopChecks(){if(shopifyBuyingEnabled)shopifyChoice.release();void a.stop();}
  const currentMarketCheck=a.requestedMarkets?.cardId===a.card?.card_id ? a.requestedMarkets : null;
  const selectedSources:string[]=a.selectedSources ?? [...(readOnlyOffers?readOnlySources:["mercari","snkrdunk","ebay_us"]).map(id=>id==="ebay"?"ebay_us":id),...(shopifyEnabled?["shopify"]:[])];
  const requestedChannels=currentMarketCheck?.sources ?? selectedSources;
  const changedMarkets=!!currentMarketCheck && (requestedChannels.length!==selectedSources.length || selectedSources.some(id=>!requestedChannels.includes(id)));
  const canReadShopify=selectedSources.includes("shopify");
  const combined:Research|null=shopifyEnabled?mergeResearch(a.flow.research,a.shopify.research,a.card?.card_id,{requestedSources:requestedChannels.filter(id=>id!=="shopify"),primaryPending:!!a.flow.pending,primaryError:a.flow.error,primaryNotStarted:a.flow.researchNotStarted,shopifyPending:a.shopify.pending,shopifyError:a.shopify.error}):a.flow.research;
  // The search the open card was found with. In the hub its grade and price mark offers and hide none: a card's page
  // lists every platform's offers for it.
  const searched=a.gradedOfferSearch?.cardId===a.card?.card_id ? a.gradedOfferSearch?.intent : undefined;
  // The offers behind the tile the shopper opened, there at once while the card's own check runs. In this page only, each
  // eBay listing for the five minutes it may be shown, and gone when the page is left.
  const [seen,setSeen]=useState<{cardId:string;offers:Listing[]}|null>(null);
  useEffect(()=>{
    if(!seen)return;
    const until:number=ebayEnds(seen.offers),drop=()=>flushSync(()=>setSeen(null));
    // A timer may fire a moment early: the listings go by it, not by the clock.
    const go=(now:number)=>setSeen(current=>current===seen?{...seen,offers:stillShown(seen.offers,now)}:current),look=()=>{if(Date.now()>=until)go(Date.now());};
    const timer=Number.isFinite(until)?window.setTimeout(()=>go(Math.max(Date.now(),until)),Math.max(0,until-Date.now())):0;
    document.addEventListener("visibilitychange",look);window.addEventListener("pagehide",drop);
    return()=>{window.clearTimeout(timer);document.removeEventListener("visibilitychange",look);window.removeEventListener("pagehide",drop);};
  },[seen]);
  const seenHere=cardHub&&searched&&seen?.cardId===a.card?.card_id?seen:null;
  // The card hub lists the eBay US listings it read for this printing as rows of their own (2026-12-09), and before that
  // the ones the shopper came from.
  // A card opens as a page of its own in the workspace (its address: backSteps.cjs), not in a sheet over it. A sheet
  // opened from that page lies over it, and closing it shows the card again.
  const hub=cardHub&&!!Workspace&&!!listingFilters&&a.sheet==="compare"&&!!a.card,hubListsOffers=hub;
  const [over,setOver]=useState<"preferences"|"history"|null>(null),panel=hub?over:a.sheet;
  const closePanel=()=>hub?setOver(null):a.setSheet(null);
  useEffect(()=>{if(!hub)setOver(null);},[hub]);
  // Only copies nobody graded: a choice on this card's page (a PSA grade is the chat's own, f.grade).
  const [ungradedFor,setUngradedFor]=useState("");
  const [ebayListings,setEbayListings]=useState<{cardId:string;results:EbayListings}|null>(null),[ebaySaid,setEbaySaid]=useState<{search:string;waiting:""|"reading"|"old"}|null>(null);
  // The same offers while the same listings are shown (kept by the listings read, not rebuilt on every render).
  const ebayRows=useRef<{from:typeof ebayListings;seen:typeof seen;card:Card|null;offers:Research["offers"]}>({from:null,seen:null,card:null,offers:[]});
  if(ebayRows.current.from!==ebayListings||ebayRows.current.card!==a.card||ebayRows.current.seen!==seenHere)ebayRows.current={from:ebayListings,seen:seenHere,card:a.card,
    offers:withSeen(ebayListings&&ebayListings.cardId===a.card?.card_id?ebayHubOffers(ebayListings.results,a.card):[],seenHubOffers(seenHere,a.card))};
  const ebayOffers=ebayRows.current.offers;
  const everyOffer=(hubListsOffers&&ebayOffers.length?withSeen(combined?.offers||[],ebayOffers):combined?.offers||[]) as Research["offers"];
  const filteredOffers=everyOffer.filter(offer=>!listingFilters || listingFilters.matches(offer));
  // Offers the user's own filters hide: the hub says so instead of "no offers yet" (walkthrough 6, 2026-12-09).
  const filterHidden=listingFilters?.customized&&!filteredOffers.length?(combined?.offers.length||0)+(hubListsOffers?ebayOffers.length:0):0;
  // The search's shop offers this card's own check didn't find again.
  const carriedShopify=hubListsOffers?ebayOffers.filter(offer=>offer.source==="shopify"&&!combined?.offers.some(known=>known.offer_id===offer.offer_id)).length:0;
  const scope=cardHub ? undefined : searched;
  const manualEbay=!scope && !!listingFilters?.printingEbayOffers;
  // Before eBay's own check of this card and grade has said anything, it is still to come.
  const ebaySearch:string=hub&&manualEbay&&a.card?printingSearch(a.card,listingFilters?.researchGrade||a.flow.grade)?.query||"":"",ebayWaiting=!ebaySearch?"":ebaySaid?.search===ebaySearch?ebaySaid.waiting:"reading";
  const [expandedScope,setExpandedScope]=useState<typeof a.gradedOfferSearch>(null);
  const showNeedsCheck=!!scope && expandedScope===a.gradedOfferSearch;
  const needsCheck=scope ? filteredOffers.filter(offer=>gradedOfferScope(offer,a.card,scope)==="needs_check") : [];
  const matchingOffers=scope ? filteredOffers.filter(offer=>{
    const status=gradedOfferScope(offer,a.card,scope);
    return status==="matching" || showNeedsCheck && status==="needs_check";
  }) : filteredOffers;
  const shopChoice=shopifyChoice?.result?.choice;
  const inFilters=(offer:import("@/lib/pokemon/commerceTypes").Offer)=>(!listingFilters || listingFilters.matches(offer)) && (!scope || (status=>status==="matching" || showNeedsCheck && status==="needs_check")(gradedOfferScope(offer,a.card,scope)));
  const choicePanel:{show:boolean;filteredOut:"other_card"|"filters"|"not_listed"|null;refreshable:boolean;justRead:boolean}=require("@/lib/pokemon/shopifyChoicePanel.cjs").choicePanelView({choice:shopChoice,cardId:a.card?.card_id,filtered:!!scope || !!listingFilters?.customized,
    showShopify:listingFilters?.showShopify!==false,offers:combined?.offers||[],matchingOffers,freshOffer:shopifyChoice?.lastRead||shopifyChoice?.result?.offer||null,freshIsRead:shopifyChoice?.lastReadSource==="read",freshJustRead:shopifyChoice?.lastReadSource==="server",inFilters,
    pending:shopifyChoice?.pending,error:shopifyChoice?.error,busy:shopifyChoice?.result?.busy});
  // "Review selected Shopify offer" opens the list at that listing's panel.
  const [reviewSaved,setReviewSaved]=useState(false);
  useEffect(()=>{if(a.sheet!=="compare")setReviewSaved(false);},[a.sheet]);
  // One saved Shopify choice, one place at a time: the whole panel above a list, or its Buy&Ship request inside the open
  // offer it is for.
  const choiceView=(offer?:import("@/lib/pokemon/commerceTypes").Offer)=>shopifyBuyingEnabled&&choicePanel.show?<ShopifyBuyingPaths key={"to:"+a.flow.country+a.flow.region} shipTo={{country:a.flow.country,state:a.flow.region}} controller={shopifyChoice} filteredOut={choicePanel.filteredOut} refreshable={choicePanel.refreshable} justRead={choicePanel.justRead} savedCard={savedCard} disabled={!!a.pending||!a.ready}
    {...(offer?{listing:offer.shopify_catalog?.variant_id,onAskAgain:()=>void shopifyChoice.choose(offer)}:{})}/>:null;
  const savedCard:string|null=choicePanel.filteredOut==="other_card"?require("@/lib/pokemon/shopifyChoicePanel.cjs").savedCardLabel(shopChoice,[...a.cards,...a.bookmarks.map(b=>b.card)],a.card):null;
  const filteredSelection=!!a.flow.chosen && ((!!listingFilters && !listingFilters.matches(a.flow.chosen)) || (!!scope && !matchingOffers.some(o=>o.offer_id===a.flow.chosen!.offer_id)));
  const allCurrencies:string[]=[...new Set<string>(combined?.offers.map((o:import("@/lib/pokemon/commerceTypes").Offer)=>o.currency||"unreported")||[])];
  const effectiveComparisonCurrency:string=currencyForView(comparisonCurrency,allCurrencies);
  useEffect(()=>{if(shopifyEnabled&&effectiveComparisonCurrency!==comparisonCurrency)setComparisonCurrency(effectiveComparisonCurrency);},[shopifyEnabled,effectiveComparisonCurrency,comparisonCurrency]);
  const f=shopifyEnabled?{...a.flow,research:combined,rows:effectiveComparisonCurrency==="all"?allCurrencies.flatMap(c=>visibleOffers(combined?.offers||[],a.flow.grade,c)):visibleOffers(combined?.offers||[],a.flow.grade,effectiveComparisonCurrency)}:a.flow;
  const dialog=useRef<HTMLDialogElement>(null),end=useRef<HTMLDivElement>(null),composer=useRef<HTMLInputElement>(null),transcript=useRef<HTMLDivElement>(null),follow=useRef(true),busy=!!a.pending||!!(shopifyBuyingEnabled&&shopifyChoice?.working),
    currencies=[...new Set(f.research?.offers.map(o=>o.currency||"unreported")||[])],latestEvent=[...a.messages].reverse().find(m=>m.commerce),currentIds=new Set(a.thread?.workspace?.result?.candidate_cards.map(c=>c.card_id)||[]),
    result=a.thread?.workspace?.result,feedbackAllowed=!!result?.recommendation&&!result.discovery?.comparison,
    reviewTitle=f.receipt?handoffView(f.receipt,f.clock,f.selection?.expires_at).title:"Forwarder review";
  const listingClock=Date.now();
  const syntheticResearch=f.research?.mode==="synthetic_fixture"||!!f.research?.offers.length&&f.research.offers.every(o=>o.synthetic===true);
  const availableForwarders=f.research?.forwarders.filter(p=>p.quote_available||p.manual_handoff_available)||[];
  const priceOnly=readOnlyOffers||!!f.research&&(syntheticResearch||availableForwarders.length===0);
  const mercariReview=manualMercariHandoff&&readOnlyOffers&&mercariManualHandoffAvailable(a.flow.research);
  const mercariReceipt=mercariReview&&f.chosen?.source==="mercari"&&f.receipt?.product_url===f.chosen.url;
  // Private-beta Buy&Ship sandbox quote preview: a per-listing test quote; offers stay read-only otherwise.
  const sandboxMode=bnsSandboxPreview&&readOnlyOffers&&!manualMercariHandoff,sandboxReview=sandboxMode&&bnsSandboxAvailable(a.flow.research);
  const hasSandboxOffer=sandboxReview && hubHasQuotableOffer(matchingOffers,{research:a.flow.research,cardId:a.card?.card_id,clock:listingClock,
    certificateResults:f.certificateResults,requestedPsaGrade:requestedGrade(listingFilters,f.grade)});
  const sandboxReceipt=sandboxReview&&!!f.chosen&&["snkrdunk","mercari"].includes(f.chosen.source)&&f.receipt?.product_url===f.chosen.url;
  const checkoutEnabled=!!(bnsSandboxOrders && orderPartition && (!a.temporaryComparison || invitedCheckout));
  const orderReview=!filteredSelection && checkoutEnabled && sandboxReceipt && f.receipt?.mode==="on_demand_research" &&
    f.receipt.status==="quote_ready_for_review" && f.receipt.forwarder.id==="buyship" && f.receipt.sandbox_order_recipient && f.receipt.sandbox_order_review;

  const ebayBrowseOnly=browsingBeta&&readOnlySources.length===1&&readOnlySources[0]==="ebay_us";
  const canMutate=mutationReady({ready:a.ready,pending:busy,conversationBusy:a.thread?.busy,bookmarkUnverified:a.bookmarkUnverified});
  const [shownShopifyCount,setShownShopifyCount]=useState<number|null>(null);
  const liveShopify:Research|null=shopifyEnabled?a.shopify?.research||null:null,shopifyReleased=shopifyEnabled?a.shopify?.released||null:null;
  const returnedShopifyStores=shopifyCoverage(liveShopify?.offers||[],a.card?.card_id,f.clock).reportedStores;
  // The offer board reports how many Shopify rows it shows; the card hub lists every matching row, so on the hub that
  // is the count (journey harness, 2026-12-09: the hub showed 5 Shopify rows under "Shopify stores 5 listings · 0 shown").
  const returnedShopifyCount=liveShopify?.offers.length||0,visibleShopifyCount=liveShopify?Math.min(returnedShopifyCount,hubListsOffers?matchingOffers.filter(o=>o.source==="shopify").length:shownShopifyCount??0):0;
  useEffect(()=>{if(!liveShopify)setShownShopifyCount(null);},[liveShopify]);
  // Channels keep the order they answered in: a later channel is appended below
  // rows already on screen, never inserted above them.
  const arrival=useRef<{card:string;first:"shopify"|"primary"}|null>(null),primaryHere=!!a.card&&a.flow.research?.card_id===a.card.card_id,shopifyHere=!!a.card&&liveShopify?.card_id===a.card.card_id;
  if(!primaryHere&&!shopifyHere){if(!shopifyReleased)arrival.current=null;}else if(arrival.current?.card!==a.card!.card_id)arrival.current={card:a.card!.card_id,first:shopifyHere&&!primaryHere?"shopify":"primary"};
  const channelRows:any[]=comparisonChannels(f.research)?.rows||[];
  // Closing the sheet clears the Shopify rows by design. Whatever opens the card hub again, they are read again (for the
  // card Pot last read them for; a page left and restored, or a refresh without Shopify, starts over), so the
  // hub is whole (live 2026-12-08: 21 offers became 4; live 2026-12-24: 15 became 7 from "View listings", as only the
  // card's own button read them again, and two suspiciously cheap offers lost their warning and came first). At most once
  // per opening, and never after a check in it: a check that failed is for the shopper to try again.
  // checksBefore: how many had been started when it opened, counted by the hook itself, so a check answered before the
  // page drew again still counts.
  const checksBefore=useRef(0),hubOpen=hub&&shopifyEnabled,checksNow=():number=>a.shopify?.started?.()??0;
  useEffect(()=>{
    if(!hubOpen){checksBefore.current=checksNow();return;}
    if(checksNow()===checksBefore.current&&!a.shopify.research&&a.shopify.readFor?.()===a.card?.card_id&&canMutate&&canReadShopify&&!a.shopify.hidden)readShopifyAgain();
  });
  // Pot's exact read of the chosen listing replaces its search row, also in a list read again after it.
  const readOffer=shopifyChoice?.result?.offer;
  useEffect(()=>{if(readOffer)a.shopify?.adopt?.(readOffer);},[readOffer,a.shopify?.research,a.shopify?.adopt]);
  function readShopifyAgain(){if(a.card&&canMutate&&canReadShopify&&!a.shopify.hidden)void a.shopify.check(a.card.card_id,require("@/lib/pokemon/commerceChat.cjs").cardResearchQuery(a.card,(()=>{const g=requestedGrade(listingFilters,f.grade);return g?`PSA ${g}`:"";})()));}
  function channelState(source:string):{text:string;detail?:string;note?:string;tone?:"ok"|"warn"}{
    const row=channelRows.find(r=>r.source===source),seconds=row?.duration_ms!=null?` · ${(row.duration_ms/1000).toFixed(1)}s`:"",count=(n:number)=>`${n} ${n===1?"listing":"listings"}`;
    if(source==="shopify"){
      if(a.shopify.hidden)return {text:"Return to this tab to check Shopify.",tone:"warn"};
      if(a.shopify.pending)return {text:"Checking…"};
      if(liveShopify)return {
        text:count(returnedShopifyCount)+(visibleShopifyCount===returnedShopifyCount?"":` · ${visibleShopifyCount} shown`)+(carriedShopify?` · ${carriedShopify} more from your search`:""),
        detail:`${returnedShopifyStores} ${returnedShopifyStores===1?"store":"stores"} reported${seconds}. Recheck the price before buying.`,
        tone:"ok",
      };
      if(a.shopify.error)return {text:"Couldn’t load listings",detail:a.shopify.error,tone:"warn"};
      if(a.shopify.readState==="paused")return {text:canMutate?"Ready to check":"Check not started"};
      if(a.shopify.readState==="interrupted")return {text:"Check interrupted",tone:"warn"};
      if(shopifyReleased)return {text:shopifyReleased.reason==="expired"?"Prices expired":"Refresh needed",tone:"warn"};
      if(a.shopify.readState==="failed")return {text:"Check failed",tone:"warn"};
      if(a.shopify.readState==="complete")return {text:"Refresh needed",tone:"warn"};
      return {text:"Not checked yet"};
    }
    if(!row?.requested)return a.flow.pending?{text:"Checking…"}:a.flow.error?{text:a.flow.researchNotStarted?"Check not started":"Check unavailable",detail:a.flow.error,tone:"warn"}:{text:"Not checked yet"};
    if(row.state==="Check in progress")return {text:"Checking…"};
    if(!row.success && !row.listings){
      if(row.reason_code==="robots_unavailable")return {text:"Couldn’t check this marketplace",detail:row.message,tone:"warn"};
      if(row.reason_code==="http_429")return {text:"Marketplace request limit reached",detail:row.message,tone:"warn"};
      if(row.reason_code==="http_403")return {text:"Marketplace declined this check",detail:row.message,tone:"warn"};
    }
    if(row.state==="Results returned")return {text:count(row.listings),detail:row.message,tone:"ok"};
    if(row.state==="Partial result")return {text:`${count(row.listings)} · incomplete check`,detail:row.message,tone:"warn"};
    if(row.state==="No listing evidence")return {text:"No listings found in this check"};
    // No listing could be tied to this card. Neither note claims that a search ran, because for some sources none
    // does; the backend's full reason stays in the tooltip. A search page that could not be read keeps "Didn’t respond".
    if(row.state==="No matching listings")return {text:"No matching listings",detail:row.message,note:"No listing here could be matched to this card."};
    if(row.state==="No listings shown")return {text:"No listings shown",detail:row.message,note:"No listing could be read for this card here. That does not prove none exist."};
    return {text:row.state==="Check unavailable"?"Didn’t respond":row.state,detail:row.message,note:row.state==="Check unavailable"?"Refresh selected marketplaces to try again.":undefined,tone:"warn"};
  }
  useEffect(()=>{if(panel)dialog.current?.showModal();else dialog.current?.close();},[panel]);
  // The browser's Back closes a sheet, then a card's page, before it leaves the page (backSteps.cjs).
  // A seller's listing open in the search results is a step of its own (ProductResults.tsx), under any sheet.
  const [listingOpen,setListingOpen]=useState(false),closeListing=useRef<(()=>void)|null>(null);
  const onListing=useRef((close:(()=>void)|null)=>{closeListing.current=close;setListingOpen(!!close);}).current;
  // A card on its way: its address was opened (a reload, a link, Back or Forward), or it was tapped while another
  // card's check still ran. Its page is there at once and opens as soon as Pot can read it.
  // failed: Pot could not read it, and the shopper can have it tried again.
  const [opening,setOpening]=useState<{id:string;card?:Card;intent?:GradedIntent;offers?:Listing[];failed?:boolean}|null>(null),openingNow=useRef(opening);openingNow.current=opening;
  const layers=!a.sheet&&!opening?listingOpen?1:0:hub&&over?2:1;
  const stepTo=useRef<(layer:number)=>void>(()=>{});stepTo.current=layer=>{setOver(null);if(layer)return;if(opening||a.sheet){setOpening(null);a.setSheet(null);}else closeListing.current?.();};
  const backSteps=useRef<{update:(layers:number,card?:string)=>void;listen:()=>()=>void;owns:(event:Event)=>boolean;release:()=>void;toFind:()=>void;back:()=>void}|null>(null);
  const openAt=useRef<(id:string)=>void>(()=>{});openAt.current=id=>{
    if(!cardHub||!Workspace||hub&&a.card!.card_id===id)return;
    if(checking&&a.card?.card_id===id){setOpening(null);a.setSheet("compare");}else setOpening({id}); // one whose own check still runs is there already
  };
  const ownBack=useRef((event:Event)=>!!backSteps.current?.owns(event)).current;
  // In the commit itself: the address is read before a Back can land.
  useCommitEffect(()=>{backSteps.current=createBackSteps(typeof window==="undefined"?null:window,(layer:number)=>stepTo.current(layer),(id:string)=>openAt.current(id));return backSteps.current!.listen();},[]);
  useCommitEffect(()=>{backSteps.current?.update(layers,opening?.id||(hub?a.card!.card_id:""));});
  useEffect(()=>{
    // Whatever keeps it from opening now is said on its page, with a way to try again (OpeningCard.tsx).
    if(!opening||opening.failed||!canMutate)return;
    const {id,card,intent,offers}=opening;
    if(card){setOpening(null);researchMarketCard(card,intent,offers);return;}
    if(a.card?.card_id===id){setOpening(null);a.setSheet("compare");return;}
    void a.openCard(id,()=>openingNow.current===opening).then(result=>{if(openingNow.current===opening)setOpening(result==="failed"?{...opening,failed:true}:null);});
  },[opening,canMutate]);// eslint-disable-line react-hooks/exhaustive-deps
  function tryOpeningAgain(){if(!opening)return;setOpening({...opening,failed:false});if(!canMutate)void a.refreshConversation();}
  const openingPage=()=>{
    const settling=/still settling/.test(a.error),problem=a.pending||settling||canMutate&&!opening!.failed?"":
      a.error||(opening!.failed?"Pot couldn’t read this card.":a.bookmarkUnverified?"Pot couldn’t confirm your saved cards.":"");
    return <OpeningCard key={opening!.id} name={opening!.card&&(englishName(opening!.card)||opening!.card.name)} problem={problem}
      waiting={settling||a.thread?.busy?"Your last check is still finishing.":undefined} onRetry={a.pending?undefined:tryOpeningAgain}/>;
  };
  function closeCard(){setOpening(null);a.setSheet(null);}
  function stepBack(){backSteps.current?.back();closeCard();}
  // On to another page of Pot from a card's: its place in the history stays, to come back to.
  function leaveCard(){backSteps.current?.release();setOver(null);closeCard();}
  // The page a card was opened from gets the focus back, where it was.
  const opener=useRef<Element|null>(null),cardShown=hub||!!opening;
  useCommitEffect(()=>{if(!cardShown)return;opener.current=document.activeElement;return()=>{const from=opener.current as HTMLElement|null;opener.current=null;if(from&&from!==document.body&&from.isConnected)window.setTimeout(()=>{if(from.isConnected)from.focus({preventScroll:true});},0);};},[cardShown]);
  useEffect(()=>{if(follow.current)end.current?.scrollIntoView({behavior:"smooth",block:"end"});},[a.messages.length,a.draft,a.pending,a.localTurn,a.notice]);
  useEffect(()=>{if(panel==="preferences"){const draft=budgetFormDraft(a.budget,a.budgetCurrency);setBudgetDraft(draft.amount);setCurrencyDraft(draft.currency);setGradeDraft(a.gradePreference);setCountryDraft(f.country);setRegionDraft(f.region);}},[panel,a.budget,a.budgetCurrency,a.gradePreference,f.country,f.region]);
  // Walkthrough 9 (2026-12-09): a reopened chat restores its card but not its offers (prices expire), and its hub
  // opened on "0 offers · No offers yet for this card" until Check offers was pressed. Opening it checks once.
  const autoChecked=useRef("");
  const restoredEmpty=hub&&a.restoredResearchAnchor&&!f.research?.offers.length&&!a.shopify.research&&!busy&&canMutate;
  useEffect(()=>{if(restoredEmpty&&a.card&&autoChecked.current!==a.card.card_id){autoChecked.current=a.card.card_id;void researchSellerListings(a.card);}},[restoredEmpty]);// eslint-disable-line react-hooks/exhaustive-deps
  // A check running for one card never keeps the shopper from opening another.
  const checking=cardHub&&["research","shopify","commerce"].includes(a.pending);
  function researchSellerListings(card:Card,urls?:string[]){
    return a.researchCard(card,urls,searched?.grade ?? (requestedGrade(listingFilters,undefined)),undefined,a.gradedOfferSearch?.cardId===card.card_id?searched:undefined);
  }
  const [quoteAsked,setQuoteAsked]=useState<{offer:string;card:string}|null>(null);
  const typedAtSearch=useRef("null"); // the chat's limit when a card was opened from a search
  function researchMarketCard(card:Card,intent?:GradedIntent,offers?:Listing[]){
    // Filters set since the search may hide its offers; the card opens all the same and says so.
    if(intent&&card.language!==intent.language)return;
    // Another card's check still running gives way to the card the shopper wants now.
    if(!canMutate){setOpening({id:card.card_id,card,intent,offers});if(checking)stopChecks();return;}
    setSeen(offers?.length?{cardId:card.card_id,offers}:null);
    typedAtSearch.current=JSON.stringify(a.typedBudget??null);
    // Begin from the catalog printing. eBay titles/IDs and a previous seller URL
    // never become the identity or destination for a Buy&Ship selection.
    void a.researchCard(card,[],intent?.grade ?? (requestedGrade(listingFilters,undefined)),undefined,intent);
  }
  // The card whose check is running opens again as it is; any other one takes its place.
  function openCardPage(card:Card,urls?:string[]){
    if(checking&&a.card?.card_id===card.card_id)a.setSheet("compare");
    else if(checking||!canMutate)researchMarketCard(card); // its page says what holds it up
    else void researchSellerListings(card,urls);
  }
  function startNewChat(){if(a.newChat())setInput("");}
  // The conversations lie over a card's page as preferences do. Choosing one leaves the card for Find, which shows it.
  const [chosenChats,setChosenChats]=useState(0);
  const openHistory=()=>hub?setOver("history"):a.setSheet("history");
  function pickChat(id:string){if(hub){backSteps.current?.toFind();setChosenChats(n=>n+1);}a.resume(id);}
  async function submit(text:string){if(!text.trim()||!canMutate)return;setInput("");follow.current=true;await a.send(text);}
  function product(card:Card,message?:ChatMessage,draft=false){
    const saved=a.bookmarks.some(b=>b.card.card_id===card.card_id),current=message?.id===a.latestCatalogMessage?.id&&currentIds.has(card.card_id),
      reasons=message?.reasons?.[card.card_id]||[],blockers=message?.blockers?.[card.card_id]||[],variant=card.card_id.split(":").slice(3).join(":"),sameAnchor=a.card?.card_id===card.card_id&&!!f.research;
    return <article className={s.product} key={card.card_id}>
      <div className={s.productTop}><span>{!cardHub&&<Sparkles size={13}/>}{cardHub?"":draft?(a.draft?.catalogOnly?"Catalog search result":"Catalog printing choice"):"Catalog recommendation"}</span><button aria-label={`${saved?"Remove":cardHub?"Watch":"Save"} ${card.name} ${card.collector_number} ${saved?"from":"to"} ${cardHub?"Watchlist":"shortlist"}`} title={cardHub?(saved?"In your Watchlist":"Watch"):undefined} aria-pressed={saved} disabled={!canMutate} onClick={()=>void a.saveCard(card,message?.id)}>{cardHub?(saved?<BookmarkCheck size={18}/>:<Bookmark size={18}/>):<Heart size={18} fill={saved?"currentColor":"none"}/>}</button></div>
      <div className={s.productBody}><div className={s.catalogArtwork}><CatalogArtwork card={card}/></div><div className={s.productInfo}><span className={s.eyebrow}>{card.language==="ja"?"JAPANESE":card.language==="en"?"ENGLISH":card.language.toUpperCase()}</span><h2>{card.name}</h2>{englishName(card)&&<span lang="en" className={s.englishName}>{englishName(card)}</span>}<p>{card.set_name||card.set_code}<br/>{card.set_code} · {card.collector_number}</p><small>{rarityLabel(card)}</small><span className={s.grade}>Printing: {variantLabel(variant)}</span></div></div>
      {reasons.length>0&&<div className={s.reasons}>{reasons.slice(0,3).map((reason,i)=><p key={i}><Check size={13}/>{reason}</p>)}</div>}
      {(blockers.length>0||card.title_review||card.identity_review)&&<div className={s.evidenceNotice}><strong>Catalog evidence needs review</strong><p>{result?.next_step?.prompt||"Inspect the record before confirming a catalog target."}</p>{blockers.length>0&&<details><summary>Recorded limitations</summary>{blockers.map(v=><p key={v}>{v.replaceAll("_"," ")}</p>)}</details>}</div>}
      {current&&feedbackAllowed&&<div className={s.cardActions}><button disabled={!canMutate} onClick={()=>void a.catalogAction({type:"feedback",card_id:card.card_id,reaction:"like"})}>More like this</button><button disabled={!canMutate} onClick={()=>void a.catalogAction({type:"feedback",card_id:card.card_id,reaction:"dismiss"})}>Dismiss</button><label><input type="checkbox" checked={a.compareIds.includes(card.card_id)} disabled={!canMutate} onChange={()=>a.toggleCompare(card.card_id)}/>Compare card</label></div>}
      {!cardHub&&current&&message?.selectionAllowed&&!blockers.length&&<button className={s.catalogTarget} disabled={!canMutate||a.thread?.target?.card_id===card.card_id} onClick={()=>void a.catalogAction({type:"select",card_id:card.card_id})}>{a.thread?.target?.card_id===card.card_id?"Current catalog target":"Set catalog target"}</button>}
      {browsingBeta&&!readOnlyOffers&&<button className={s.secondary+" "+s.sellerAccess} disabled={busy} onClick={()=>a.setSheet("offers")}><Columns2 size={16}/>Why seller offers are off</button>}
      {(!browsingBeta||readOnlyOffers)&&<button className={s.compareButton} disabled={!checking&&(sameAnchor||cardHub?busy:!canMutate)} onClick={()=>sameAnchor?a.setSheet("compare"):openCardPage(card)}><Columns2 size={16}/>Compare buying options<ArrowRight size={16}/></button>}
      {/* With card pages on, these are on the card's own page. */}
      {!cardHub&&current&&!result?.recommendation&&!result?.discovery?.comparison&&<Link href={"/creator/pokemon-collector/card/"+encodeURIComponent(card.card_id)+(a.thread?"?conversation="+encodeURIComponent(a.thread.id):"")}>Open current catalog details and credits</Link>}
      {!cardHub&&draft&&a.draft?.catalogOnly&&<Link href={"/creator/pokemon-collector/card/"+encodeURIComponent(card.card_id)}>Open catalog details and credits</Link>}
    </article>;
  }
  function comparison(m:ChatMessage){if(!m.comparison)return null;return <section className={s.catalogComparison} aria-label="Catalog card comparison"><h3>Recorded card differences</h3><p>Catalog evidence only. No seller price or physical-copy comparison.</p>{(["left","right"] as const).map(side=>{const records:(Card&{variant:string})[]=comparisonRecords(m.comparison,side);return <div key={side}><h4>Option {side==="left"?"A":"B"}</h4>{records.map(record=><article key={record.card_id}><strong>{record.name}</strong><p>{record.set_code} · {record.language} · {record.collector_number}</p><p>Source version: {record.variant}. Physical edition unverified.</p><small>Rarity and illustrator are not supplied by this comparison.</small><button disabled={!canMutate||m.id!==a.latestCatalogMessage?.id||!!m.comparisonNeedsRefresh||!canChooseComparison(m.comparison,side,record.card_id)} onClick={()=>void a.catalogAction({type:"choose_comparison",side,card_id:record.card_id})}>Inspect this record</button></article>)}{!records.length&&<p>No usable catalog records supplied for this side. Refresh or refine the comparison.</p>}{m.comparison?.[side]?.records_truncated&&<p>Results truncated. Refine this side before choosing.</p>}</div>;})}<p>{m.comparison.artwork?.scope}</p><p>{m.comparison.next_question}</p>{m.comparisonNeedsRefresh&&<p>Preferences changed. Refresh the catalog comparison before choosing a side.</p>}</section>;}
  const conversation=<div ref={transcript} className={s.transcript} role="log" aria-label="Shopping conversation" aria-live="polite" onScroll={()=>{const el=transcript.current;if(el)follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<100;}}>
        {!Workspace&&<div className={s.dayLabel}>YOUR NEXT FIND · PRIVATE AGENT CHAT</div>}
        {shopifyBuyingEnabled&&shopifyChoice?.result?.choice&&<div className={s.evidenceNotice}><strong>Saved Shopify listing</strong><p>Check the latest price and photos before you choose.</p><button className={s.secondary} disabled={busy} onClick={()=>{setReviewSaved(true);a.setSheet("compare");}}>Review selected Shopify offer</button></div>}
        {!a.ready&&!a.error&&!a.messages.length&&!a.draft&&<div className={s.evidenceNotice} role="status"><strong>{a.restoringConversation?"Opening your conversation…":"Connecting to Pot…"}</strong><p>{a.restoringConversation?"Loading your saved messages. You can continue here when they are ready.":"Loading your catalog session."}</p></div>}
        {!Workspace&&a.ready&&!busy&&!a.error&&!a.thread?.busy&&!a.restoringConversation&&!a.messages.length&&!a.draft&&<div className={s.welcome}><Avatar/><h2>What would you<br/>love to collect?</h2><p>Start with a character, artist, or an exact printing. {readOnlyOffers?"I’ll confirm the exact printing, then line up seller listings with their evidence.":browsingBeta?"I’ll explain recorded catalog evidence and help you save cards.":"I’ll explain the recorded evidence and help you review seller listings."}</p><button disabled={!canMutate} onClick={()=>void submit("Recommend Japanese Pikachu cards")}><Sparkles size={16}/>Recommend Japanese Pikachu cards<ArrowUpRight size={16}/></button>{(!browsingBeta||readOnlyOffers)&&<button disabled={!canMutate} onClick={()=>void submit(WELCOME_RESEARCH.text)}><Search size={16}/>{WELCOME_RESEARCH.label}<ArrowUpRight size={16}/></button>}<small>{readOnlyOffers?"Seller asks are not completed sales or an investment valuation. History is retained for 30 days.":browsingBeta?"Catalog records are not seller offers or investment valuations. History is retained for 30 days.":"Seller asks are not completed sales or an investment valuation."}</small></div>}
        {a.messages.map(m=><div key={m.id} className={m.role==="user"?s.userMessage:s.agentMessage}>
          {m.role==="assistant"&&<div className={s.messageByline}><Avatar small/><span>Pot</span><small>{m.commerce?"Action event":"Catalog agent"}</small></div>}
          <p className={m.status==="failed"?s.failedMessage:undefined}>{m.text}</p>
          {m.commerce&&<div className={s.historyEvent}><span>{time(m.commerce.recorded_at)}</span><strong>{sentence(m.commerce.status)}</strong>{m.commerce.offer_count!==undefined&&<p>{savedListingsText(m.commerce)}{shopifyEnabled&&<> {m.id===latestEvent?.id&&liveShopify&&liveShopify.card_id===m.commerce.card_id?`${visibleShopifyCount} Shopify stores ${visibleShopifyCount===1?"listing":"listings"} shown live, not saved${visibleShopifyCount===returnedShopifyCount?"":` (${returnedShopifyCount} returned before filters)`}.`:"Refresh for current Shopify prices."}</>}</p>}<small>{m.commerce.status==="pending"?"Checking listings…":"Past check · refresh for current prices"}</small>{m.id===latestEvent?.id&&f.research?<button disabled={busy} onClick={()=>a.setSheet(f.receipt?"handoff":"compare")}>View listings<ArrowRight size={13}/></button>:m.commerce.card_id&&m.commerce.status!=="pending"?<button disabled={!canMutate} onClick={()=>void a.historicalResearch(m.commerce!.card_id!)}>Check again<RefreshCw size={13}/></button>:null}</div>}
          {m.coverage?.matched_catalog_records!==undefined&&<p className={s.coverageNote}>Showing {m.cards?.length||0} of {m.coverage.matched_catalog_records.toLocaleString()} matching catalog records.</p>}
          {m.cards?.map(c=>product(c,m))}{comparison(m)}
        </div>)}
        {a.draft&&<section className={s.printingChoice} aria-label={a.draft.catalogOnly?"Catalog search results":"Choose catalog printing"}><span className={s.eyebrow}>{a.draft.catalogOnly?"CATALOG SEARCH RESULTS":"CURRENT PRINTING CHOICE"}</span><p>{a.draft.text}</p><p>{a.draft.catalogOnly?"Catalog lookup only. These are source records, not seller listings. Saving rechecks the record with the catalog agent. Searching does not select a target or purchase.":"Choose the catalog record that anchors this research. This does not save a target or verify any seller listing."}</p>{a.draft.catalogOnly&&<p>Showing {a.draft.cards.length} of {a.draft.total??a.draft.cards.length} matching catalog records. Check the language, number and source variant.</p>}{a.draft.cards.map(c=>product(c,undefined,true))}{!a.draft.catalogOnly&&(a.draft.total??0)>a.draft.cards.length&&<p>Showing {a.draft.cards.length} of {a.draft.total} printings. Add the set or the card’s number to see fewer.</p>}{a.draft.relaxed&&<p>No catalog record matched every word of your message. Showing records for “{a.draft.relaxed}”: choose one, or clarify the printing.</p>}{!a.draft.cards.length&&<p>No catalog match was returned. Ask the agent to clarify the printing.</p>}</section>}
        {a.compareIds.length>0&&<button className={s.secondary} disabled={!canMutate||a.compareIds.length!==2} onClick={()=>void a.catalogAction({type:"compare",left_card_id:a.compareIds[0],right_card_id:a.compareIds[1]})}>Compare {a.compareIds.length}/2 catalog cards</button>}
        {Object.keys(a.feedback).length>0&&<details className={s.feedbackHistory}><summary>Your collecting feedback</summary>{Object.entries(a.feedback).map(([id,reaction])=><p key={id}><span>{reaction==="dismiss"?"Dismissed":"Liked"}: {a.cards.find(c=>c.card_id===id)?.name||id}</span><button disabled={!canMutate||!feedbackAllowed} onClick={()=>void a.catalogAction({type:"feedback",card_id:id,reaction:"clear"})}>Undo</button></p>)}</details>}
        {a.restoredResearchAnchor&&a.card&&<section className={s.evidenceNotice} aria-label="Restored research printing"><strong>{a.card.name} · {a.card.collector_number}</strong><p>Check this card for current seller listings.</p><button className={s.secondary} disabled={!canMutate} onClick={()=>void researchSellerListings(a.card!)}>Check fresh listings</button></section>}
        {a.thread?.target&&<p className={s.evidenceNotice}>Catalog target: {a.thread.target.catalog_target.name}. Physical card, seller price and availability remain unverified.</p>}
        {a.sending&&(a.pending==="agent"||a.pending==="catalog")&&(a.thread?.messages.length??0)<=a.sending.after&&<div className={s.userMessage} data-sending=""><p>{a.sending.text}</p></div>}
        {busy&&<div className={s.typing} role="status"><Avatar small/><span>{busyText[a.pending]||"Checking…"}</span></div>}
        {a.localTurn&&!busy&&<><div className={s.userMessage}><p>{a.localTurn.asked}</p></div><div className={s.agentMessage}><div className={s.messageByline}><Avatar small/><span>Pot</span><small>{localize("Not saved to this chat",a.localTurn.lang)}</small></div><p>{a.localTurn.answer}</p></div></>}
        {a.notice&&!busy&&<p className={s.evidenceNotice} role="status">{a.notice}</p>}
        {a.thread?.busy&&!busy&&<div className={s.evidenceNotice}>An earlier check is still pending. <button onClick={()=>void a.refreshConversation()}>Refresh conversation</button></div>}
        {a.error&&!a.sheet&&<div className={s.error} role="alert">{a.error}<button className={s.secondary} disabled={busy} onClick={()=>void a.refreshConversation()}>{a.thread?"Refresh conversation":"Try again"}</button></div>}
        <div ref={end}/>
      </div>;
  const channelStrip=a.sheet==="compare"&&(requestedChannels.length>0 || selectedSources.length>0)&&<section className={s.channelStrip} aria-label="Channel status"><ul aria-live="polite">{requestedChannels.map(source=>{const state=channelState(source);return <li key={source} className={state.tone==="ok"?s.channelOk:state.tone==="warn"?s.channelWarn:undefined}><strong>{sourceName(source)}</strong><span className={s.channelText}><span title={state.detail}>{state.text}</span>{state.note&&<small className={s.channelNote}>{state.note}</small>}{source==="shopify"&&canReadShopify&&!a.shopify.pending&&!liveShopify&&<button className={s.secondary} disabled={busy||!canMutate||a.shopify.hidden} onClick={readShopifyAgain}>Refresh Shopify</button>}</span></li>;})}</ul><button className={s.channelRefresh} aria-label={busy?"Stop this check":"Refresh live offers"} disabled={!busy&&(!canMutate||!selectedSources.length)} onClick={()=>busy?stopChecks():void researchSellerListings(a.card!)}>{busy?<Square size={14}/>:<RefreshCw size={14}/>}{busy?"Stop this check":changedMarkets?"Check selected marketplaces":"Refresh selected marketplaces"}</button></section>;
  // One price limit for the hub, the recommendation and the order check: the one typed in this chat (kept with the chat
  // by the server), else the saved one. The order check read only the saved one (structural review, 2026-12-09).
  // The limit an order is held to: the chat's own, unless the saved one in the same currency is lower (a typed limit only
  // tightens; the order check holds both).
  const savedLimit=hasBudget(a.budget,a.budgetCurrency)?{minor:a.budget!,currency:a.budgetCurrency!}:null;
  const chatLimitShown=!!a.typedBudget&&!(savedLimit&&savedLimit.currency===a.typedBudget.currency&&savedLimit.minor<a.typedBudget.minor);
  // The price limit of the search the card was opened from is the one the shopper has in mind, until they type another. A
  // lower saved one tightens it, as it does the chat's.
  const searchLimit=cardHub&&searched&&!(a.typedBudget&&JSON.stringify(a.typedBudget)!==typedAtSearch.current)?{minor:searched.priceMinor,currency:"USD"}:null;
  const savedTighter=!!searchLimit&&savedLimit?.currency==="USD"&&savedLimit.minor<searchLimit.minor;
  const hubBudget=searchLimit?savedTighter?savedLimit:searchLimit:chatLimitShown?a.typedBudget:savedLimit??a.typedBudget;
  const decisionReview=a.sheet==="compare"&&a.card&&!scope&&!listingFilters?.customized&&browsingBeta&&readOnlyOffers&&!ebayBrowseOnly&&a.ready&&!syntheticResearch&&<PrivateDecisionReview
            card={a.card} research={f.research} requestedSources={requestedChannels} clock={listingClock} grade={f.grade}
            budgetMinor={hubBudget?.minor??null} currency={hubBudget?.currency??null} destination={f.country} busy={busy}
            needsRefresh={!!f.recheckRequired} saved={a.bookmarks.some(bookmark=>bookmark.card.card_id===a.card?.card_id)}
            onSave={canMutate?()=>void a.saveCard(a.card!):undefined}/>;
  const saleRead=soldReferenceEnabled&&a.sheet==="compare"&&a.card?a.soldReference.forCard(a.card.card_id):null;
  const saleHistory=saleRead&&<SoldReferencePanel {...saleRead} requestedPsaGrade={requestedGrade(listingFilters,f.grade)}/>;
  const ebaySection=useRef<HTMLDivElement>(null);
  const [ebayComparisonSlot,setEbayComparisonSlot]=useState<HTMLDivElement|null>(null);
  const destinationDetails=useRef<HTMLDetailsElement>(null);
  const previewDestination=bnsSandboxDestination(f.country,f.region);
  const quoteReady=!!previewDestination;
  function requestSandboxQuote(id:string){
    if(listingFilters&&!quoteReady&&destinationDetails.current){
      destinationDetails.current.open=true;
      destinationDetails.current.querySelector<HTMLElement>(f.country==="US"?"input":"select")?.focus();
      return;
    }
    void a.prepareHandoff(id);
  }
  // Of the platforms the last check asked: only those the shopper still wants (review 2026-12-24).
  const sourcesNeedingReview=requestedChannels.filter(source=>selectedSources.includes(source)&&channelState(source).tone==="warn");
  // The stores a shopper can check out at are missing from the list: it says so where the offers are, not only in the
  // folded list of platforms (review 2026-12-24: a failed Shopify check read as "no offers").
  const shopifyGap=shopifyEnabled&&!busy&&!liveShopify&&checksNow()!==checksBefore.current&&sourcesNeedingReview.includes("shopify");
  const sourceChecks=useRef<HTMLDetailsElement>(null);
  function showSourceChecks(){
    const target=sourceChecks.current;
    if(target){target.open=true;target.querySelector("summary")?.focus();target.scrollIntoView({block:"start"});}
  }
  function showEbay(){
    const target=ebaySection.current;
    if(target){target.focus({preventScroll:true});target.scrollIntoView({block:"start"});}
  }
  const quoteDestination=<BnsSandboxDestination className={s.destinationFields} country={f.country} region={f.region} busy={busy} onCountry={f.setCountry} onRegion={f.setRegion}/>;
  // The card hub replaces the seller-listing board in the private shopper: one ranked list, a buy route per offer.
  const shipToLabel=({HK:"Hong Kong",US:"United States",KR:"South Korea",SG:"Singapore",JP:"Japan",GB:"United Kingdom"} as Record<string,string>)[f.country]||f.country;
  // Not gated on canMutate: that is false while any request runs, which took the Buy&Ship route away mid-quote.
  const hubQuotable=(offer:import("@/lib/pokemon/commerceTypes").Offer)=>hubQuotableOffer(offer,{sandboxReview,ready:a.ready,research:a.flow.research,
    cardId:a.card?.card_id,clock:listingClock,certificateResult:f.certificateResults[offer.offer_id]});
  const cardIdentity=a.card&&<div className={s.compareIdentity+(listingFilters&&a.sheet==="compare"?" "+s.compactIdentity:"")}><div className={s.miniArtwork}>{syntheticResearch?<div className={s.noArtwork}>No artwork<span>Synthetic fixture</span></div>:<CatalogArtwork card={a.card} thumbnail={!!listingFilters&&a.sheet==="compare"}/>}</div><div>{listingFilters&&a.sheet==="compare"?<h2>{a.card.name}</h2>:<h3>{a.card.name}</h3>}{englishName(a.card)&&<span lang="en" className={s.englishName}>{englishName(a.card)}</span>}<p>{a.card.collector_number} · {a.card.set_name||a.card.set_code}</p><span className={s.grade}>{a.card.language==="ja"?"Japanese":a.card.language==="en"?"English":a.card.language}</span> <span className={s.grade}>{variantLabel(a.card.card_id.split(":")[3])}</span>{isAltArt(a.card)&&<> <span className={s.grade}>Alt art</span></>}</div></div>;
  // The Buy&Ship quote review with its order form, shown in the forwarder sheet or, with the card hub, inside the offer detail.
  const sandboxReviewPanel=(stay:boolean)=>!(f.receipt&&f.chosen&&a.card)?null:<BnsReview key={f.receipt!.product_url} receipt={f.receipt!} selectedOffer={f.chosen!} selectionExpiresAt={f.selection?.expires_at} clock={f.clock} variantKey={f.variantKey} variantExpired={f.variantExpired} onChooseVariant={f.pickVariant} onContinue={()=>void a.prepareHandoff(f.chosen!.offer_id,stay)} onRefresh={()=>void researchSellerListings(a.card!)} pending={busy} allowManual country={f.country} region={f.region} bnsSandboxPreview sandboxOrderAvailable={!!orderReview}>
            {orderReview && f.receipt!.quote && f.receipt!.sandbox_order_recipient && <BnsSandboxOrder independentCheckout={a.temporaryComparison} conversationId={a.thread?.id} buyerBudget={a.typedBudget?{subunit_amount:a.typedBudget.minor,currency:a.typedBudget.currency}:undefined} savedBudget={savedLimit?{subunit_amount:savedLimit.minor,currency:savedLimit.currency}:undefined} recipient={f.receipt!.sandbox_order_recipient} key={orderReview} partition={orderPartition!} review={orderReview} quote={f.receipt!.quote.buyship}
              selectionExpiresAt={f.selection?.expires_at} clock={f.clock} title={f.chosen!.title} listing={f.chosen!} partnerSelection={{cardId:f.research?.card_id===a.card!.card_id && f.selection?.offer.offer_id===f.chosen!.offer_id && f.chosen!.identity_evidence?.status!=="conflict" ? a.card!.card_id : undefined,source:f.chosen!.source,listingId:f.chosen!.native_id,listingUrl:f.chosen!.url,quotedUrl:f.receipt!.product_url}}/>}</BnsReview>;
  const watchlist=cardHub?<Watchlist api={a.personalApi} bookmarks={a.bookmarks} loading={!a.bookmarksLoaded&&!a.error} unread={!a.bookmarksLoaded&&!!a.error} canMutate={canMutate} canOpen={canMutate||checking||!busy} canCheck={!browsingBeta||readOnlyOffers} grade={f.grade} defaultCurrency={a.budgetCurrency}
    art={card=><CatalogArtwork card={card}/>} onCheck={card=>openCardPage(card,[])} onRemove={card=>void a.saveCard(card)}/>:null;
  const sheet=<dialog ref={dialog} className={s.sheet+(panel==="compare"?" "+s.comparisonSheet:"")} onClose={closePanel} onClick={e=>{if(e.target===dialog.current)closePanel();}} aria-label={panel==="offers"?"Seller offer access":panel==="compare"?"Compare seller listings":panel==="history"?"Conversation history":panel==="preferences"?"Shopping preferences":panel==="saved"?(cardHub?"Your Watchlist":"Your shortlist"):panel==="certificate-evidence"?"Certificate number evidence":panel==="psa"?"PSA certificate lookup":"Forwarder review"}>
      <div className={s.sheetHandle}/><header className={s.sheetHeader}>{listingFilters&&panel==="compare"&&a.card?cardIdentity:<div>{panel!=="compare"&&<span className={s.eyebrow}>YOUR PRIVATE WORKSPACE</span>}<h2>{panel==="offers"?"Seller offers are off":panel==="compare"?"Seller listings":panel==="history"?"Your conversations":panel==="preferences"?"Your collecting brief":panel==="saved"?(cardHub?"Your Watchlist":"Your shortlist"):panel==="certificate-evidence"?"Read certificate number":panel==="psa"?"PSA record lookup":reviewTitle}</h2></div>}<button className={s.iconButton} aria-label="Close panel" onClick={closePanel}><X size={20}/></button></header>
      <div className={s.sheetContent}>
        {panel==="offers"&&<OfferJourney browsingBeta={browsingBeta} research={browsingBeta?null:f.research} selection={f.selection} receipt={f.receipt} clock={f.clock}/>}
        {busy&&panel!=="compare"&&<button className={s.stop} onClick={stopChecks}>Stop this check</button>}
        {panel==="history"&&<div className={s.history}>{a.history.length?a.history.map(h=><button key={h.id} disabled={busy||h.unavailable} onClick={()=>pickChat(h.id)}><MessageCircle size={18}/><span><strong>{h.title}</strong><small>{h.unavailable?"Please try again later":time(h.updatedAt)}</small></span><ArrowRight size={16}/></button>):<div className={s.empty}><h3>Your next conversation starts here.</h3><p>{browsingBeta?"Your catalog conversations and saved cards are private to your account and retained for 30 days.":"Catalog turns and listing-check summaries are saved. Live prices, options and quote handles need a fresh check."}</p></div>}</div>}
        {panel==="saved"&&cardHub&&watchlist}
        {panel==="saved"&&!cardHub&&<div className={s.shortlist}>{a.bookmarks.length?a.bookmarks.map(b=><article key={b.id}><div className={s.savedArtwork}><CatalogArtwork card={b.card}/></div><div><h3>{b.card.name}</h3><p>{b.card.collector_number} · {b.card.set_name||b.card.set_code}</p>{(!browsingBeta||readOnlyOffers)&&<button disabled={!canMutate} onClick={()=>void researchSellerListings(b.card,[])}>Compare buying options<ArrowRight size={14}/></button>}</div><button className={s.iconButton} aria-label={`Remove ${b.card.name} from shortlist`} disabled={!canMutate} onClick={()=>void a.saveCard(b.card)}><X size={17}/></button></article>):<div className={s.empty}><Heart size={28}/><h3>Room for your next find.</h3><p>Save catalog records with the heart. Saving is separate from taste feedback and target confirmation.</p></div>}</div>}
        {panel==="preferences"&&<form className={s.preferences} onSubmit={e=>{e.preventDefault();if(!canMutate)return;const value=budgetMinorFromDraft(budgetDraft,currencyDraft);if(value===null){a.setError("Enter a positive budget in the selected currency’s exact units, within the supported limit. Extra nonzero decimal places cannot be rounded.");return;}void a.updatePreferences(value,currencyDraft,gradeDraft,countryDraft,regionDraft,!!Workspace);}}>
          <label>{Workspace?"Budget including delivery":"Card budget"} <input aria-label={Workspace?"Budget including delivery":"Card budget"} placeholder="Enter amount" type="number" step="any" min="0" value={budgetDraft} disabled={busy} onChange={e=>setBudgetDraft(e.target.value)} required/></label><label>Budget currency<select aria-label="Budget currency" value={currencyDraft} disabled={!canMutate} required onChange={e=>setCurrencyDraft(e.target.value)}><option value="" disabled>Choose currency</option>{[...new Set([...(a.budgetCurrency?[a.budgetCurrency]:[]),"JPY","USD","HKD","KRW"])].map(v=><option key={v}>{v}</option>)}</select></label><p>{Workspace&&bnsSandboxOrders?"Includes delivery.":readOnlyOffers?sandboxMode?"Eligible listings include a delivery quote.":"Seller asking prices are checked on available research channels. See each channel’s connection and evidence status. BNS quotes, shipping and certificate lookups remain disabled.":browsingBeta?"Budget and grade are collecting preferences. This beta does not check seller prices, delivered costs or PSA certificates.":"Enter the amount in your selected currency. Seller asking prices, provider quotes and final shipping are reviewed separately."}</p>
          <label>Grade preference<select aria-label="Seller grade preference" value={gradeDraft} disabled={busy} onChange={e=>setGradeDraft(e.target.value)}><option value="">Any grade · clear previous preference</option><option>PSA 10</option><option>PSA 9</option>{a.gradePreference&&!["PSA 10","PSA 9"].includes(a.gradePreference)&&<option>{a.gradePreference}</option>}</select></label>
          <label>Deliver to<select aria-label="Destination country" value={countryDraft} disabled={busy} onChange={e=>setCountryDraft(e.target.value)}>{[["HK","Hong Kong"],["US","United States"],["KR","South Korea"],["SG","Singapore"],["JP","Japan"],["GB","United Kingdom"]].map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>{countryDraft==="US"&&<label>US state<input value={regionDraft} maxLength={2} pattern="[A-Z]{2}" required onChange={e=>setRegionDraft(e.target.value.toUpperCase())}/></label>}
          <p>{a.thread?.workspace?(browsingBeta?"Apply sends these preferences to the catalog agent. Your saved cards stay in place; review the catalog options before setting a target again.":"Apply sends these preferences to the catalog agent. It clears the active listing and quote choices."):Workspace?"Apply to save these preferences in this chat.":"Ask a collecting question first. Preferences can then be sent to the catalog agent."}</p><button className={s.primary} disabled={!canMutate||(!Workspace&&!a.thread?.workspace)||!budgetDraft.trim()||!currencyDraft}>Apply collecting brief<ArrowRight size={16}/></button>
        </form>}
        {panel==="certificate-evidence"&&a.certificateEvidenceOffer&&a.card&&<CertificateEvidence offer={a.certificateEvidenceOffer} cardId={a.card.card_id} transport={a.transport} onBusyChange={a.setPsaPending} onUseNumber={priceOnly?undefined:a.useCertificateNumber}/>}
        {panel==="psa"&&!priceOnly&&<PsaCertificate onBusyChange={a.setPsaPending} onStop={stopChecks} transport={a.transport} key={a.certificate+f.bindingKey} initialCertificate={a.certificate} offerId={a.certificateOfferId||(!f.selectionExpired?f.selection?.offer.offer_id:undefined)} autoStart={!!a.certificate&&!a.certificateOfferId} onResult={result=>{const id=a.certificateOfferId||f.selection?.offer.offer_id;if(id)f.recordCertificateResult(id,result);}}/>}
        {panel==="psa"&&priceOnly&&<div className={s.evidenceNotice} role="status"><strong>PSA lookup unavailable</strong><p>This check supports price research only. Seller grade claims have not been verified with PSA.</p><button className={s.secondary} onClick={()=>a.setSheet("compare")}>Back to listing review</button></div>}
        {panel==="compare"&&listingFilters&&<div className={s.offerFilterBar}>{listingFilters.controls}
          {!selectedSources.length&&!manualEbay&&<p role="status">Select a marketplace to check seller listings.</p>}{changedMarkets&&selectedSources.length>0&&<p role="status">Refresh to check the current marketplace selection.</p>}{f.research&&matchingOffers.length!==f.research.offers.length&&<p role="status">{matchingOffers.length} of {f.research.offers.length} listings match your filters.</p>}
        </div>}
        {(panel==="compare"||panel==="handoff")&&filteredSelection&&<p className={s.evidenceNotice} role="status">The selected seller is outside your current filters. <button onClick={()=>a.setSheet("compare")}>Review seller listings</button></p>}
        {panel==="compare"&&choiceView()}
        {(panel==="compare"||panel==="handoff")&&a.card&&<>{!(listingFilters&&panel==="compare")&&cardIdentity}
          {panel==="compare"&&listingFilters&&<div className={s.offerTools}>
            {channelStrip&&<button type="button" onClick={showSourceChecks}>Market checks{sourcesNeedingReview.length>0&&` · ${sourcesNeedingReview.length} to review`}</button>}
            {manualEbay&&selectedSources.length>0&&<button type="button" onClick={showEbay}>eBay US</button>}
            {saleRead&&<details><summary>Price history</summary>
              {saleRead.reference||saleRead.pending||saleRead.error?saleHistory:
                <button type="button" className={s.secondary} onClick={()=>saleRead.onRead?.({history_grade:"Ungraded"})}>Check sold prices</button>}
            </details>}
            {hasSandboxOffer&&<details ref={destinationDetails}><summary>{quoteReady?`Ship to ${f.country}${f.country==="US"?" · "+f.region:""}`:"Set quote destination"}</summary>{quoteDestination}</details>}
          </div>}
          {!listingFilters&&channelStrip}
          {!listingFilters&&decisionReview}
          {panel==="compare" && a.temporaryComparison && !invitedCheckout && <div className={s.evidenceNotice}>
            <strong>This comparison is available for this visit</strong>
            <p>Your saved chats are full. Listing comparisons stay on this screen.</p>
            {shopifyBuyingEnabled&&<button type="button" disabled={busy} onClick={()=>a.setSheet("history")}>Open an existing chat for saved buying options</button>}
          </div>}
          {panel==="compare" && scope && <section className={s.evidenceNotice} aria-label="Graded search price and language">
            <strong>{scope.language==="ja"?"Japanese":"English"} PSA {scope.grade} · {scope.comparison==="lt"?"under":"at most"} {money(scope.priceMinor,"USD")} item ask</strong>
            <p>{matchingOffers.length-(showNeedsCheck?needsCheck.length:0)} listings report the requested language, grade and a single-card USD price. Delivery is priced separately.</p>
            {needsCheck.length>0 && <button type="button" aria-pressed={showNeedsCheck} onClick={()=>setExpandedScope(showNeedsCheck?null:a.gradedOfferSearch)}>
              {showNeedsCheck?"Hide":"Show"} {needsCheck.length} additional listings needing a language, quantity or currency check</button>}
            {showNeedsCheck && <p>Additional listings keep their seller currency. Their language, single-card quantity or USD price still needs checking.</p>}
          </section>}
          {panel==="compare"&&!(manualEbay&&!selectedSources.length)&&(f.research?<>{f.recheckRequired&&<div className={s.evidenceNotice} role="alert">Refresh listings before choosing. The price or availability may have changed.</div>}{!listingFilters&&hasSandboxOffer&&quoteDestination}<OfferEvidenceBoard renderDeliveryPreview={invitedCheckout && checkoutEnabled && previewDestination && (a.thread?.id || a.temporaryComparison) ?
              offer=><DeliveredPricePreview readPreview={a.readQuotePreview} offer={offer} cardId={a.card!.card_id} destination={previewDestination} conversationId={a.temporaryComparison?null:a.thread!.id}/> : undefined}
            checkoutEnabled={checkoutEnabled} cardLayout={!!listingFilters} ebayComparisonSlotRef={manualEbay?setEbayComparisonSlot:undefined} referenceArtwork={listingFilters&&!syntheticResearch?<CatalogArtwork card={a.card} thumbnail/>:undefined} cardName={a.card?.name} research={f.research} mode={f.research.mode} clock={listingClock} filteredMarkets={!!listingFilters} showSnkrdunkFeeEstimate={listingFilters?.showFee} offers={matchingOffers.filter(o=>effectiveComparisonCurrency==="all"&&shopifyEnabled||(o.currency||"unreported")===(shopifyEnabled?effectiveComparisonCurrency:f.currency))} requestedPsaGrade={requestedGrade(listingFilters,f.grade)} cardId={a.card.card_id} selectedId={f.chosen?.offer_id} busy={busy||f.recheckRequired} onSelect={readOnlyOffers?undefined:id=>void f.selectOffer(id)} onMercariReview={mercariReview&&canMutate?id=>void a.prepareHandoff(id):undefined} onSandboxQuote={sandboxReview&&canMutate?requestSandboxQuote:undefined} onCertificate={priceOnly?undefined:a.openCertificate} onReadCertificate={ebayBrowseOnly?undefined:a.openCertificateEvidence} onShopifyDetail={shopifyEnabled?a.shopify.detail:undefined} onShopifyProduct={shopifyEnabled?a.shopify.product:undefined} onShopifyChoose={shopifyBuyingEnabled&&canMutate&&!!a.thread?.id&&!a.shopify.hidden?offer=>shopifyChoice.choose(offer):undefined} certificateResults={f.certificateResults} controls={<>{!listingFilters&&<label>Seller grade claim<select aria-label="Seller grade filter" value={f.grade} disabled={busy} onChange={e=>f.setGrade(e.target.value)}><option value="">All grades</option><option value="10">PSA 10</option>{f.grade&&!["9","10"].includes(f.grade)&&<option value={f.grade}>PSA {f.grade} claim</option>}<option value="9">PSA 9</option></select></label>}<label>Currency<select aria-label="Offer currency" value={shopifyEnabled?effectiveComparisonCurrency:f.currency} disabled={busy} onChange={e=>shopifyEnabled?setComparisonCurrency(e.target.value):f.setCurrency(e.target.value)}>{shopifyEnabled&&<option value="all">All currencies</option>}{currencies.map(v=><option key={v} value={v}>{v==="unreported"?"Unreported":v}</option>)}</select></label></>} about={<>{/* Context and limits, after the listings they explain. */}<OfferJourney research={f.research} selection={filteredSelection?null:f.selection} receipt={filteredSelection?null:f.receipt} sandboxOrders={!!(hasSandboxOffer && bnsSandboxOrders && orderPartition)} clock={f.clock}/><p className={s.scopeNote}>The card image is for reference. Open a listing to see the seller’s photos and card details.</p><p className={s.scopeNote}>Checked {time(f.research.checked_at)}.</p><div className={s.sourceDetails}>{f.research.platforms.map(p=><div key={p.source}><strong>{sourceName(p.source)}<span>{p.status.replaceAll("_"," ")}</span></strong><p>{p.message}</p></div>)}</div><p className={s.scopeNote}>Compare prices for the same card version, grade and currency. Check the seller’s details before buying.</p>{priceOnly&&<div className={s.evidenceNotice} role="status"><strong>{syntheticResearch?"Example listings":"Buying and verification"}</strong><p>{mercariReview?"Check eligible Mercari listings with Buy&Ship Hong Kong. Pot keeps seller prices separate from any price or shipping information you get from Buy&Ship.":hasSandboxOffer?"Check delivered prices on eligible listings.":shopifyBuyingEnabled?"Review buying options for a Shopify listing before continuing. PSA certificate lookup is unavailable here.":"Buying and PSA certificate lookup are unavailable here."}</p></div>}{shopifyEnabled&&<p>Shopify results use the US search catalog. Check the seller’s delivery options. Shopify prices are current for 60 seconds; listings stay on screen for 10 minutes and a price is rechecked before buying.</p>}</>} shopifyFirst={arrival.current?.first==="shopify"} shopifyReleased={listingFilters?.customized ? undefined : shopifyReleased} shopifyPending={shopifyEnabled&&a.shopify.pending} onShopifyReadAgain={canReadShopify&&!a.shopify.hidden?readShopifyAgain:undefined} shopifyBlockHeight={shopifyEnabled?a.shopify.blockHeight:undefined} onShopifyVisibleCountChange={shopifyEnabled?setShownShopifyCount:undefined} shopifyReturnedCount={shopifyEnabled?(listingFilters?.customized ? matchingOffers.filter(o=>o.source==="shopify").length : returnedShopifyCount):undefined} onShopifyReveal={shopifyEnabled && listingFilters?.showShopify!==false?()=>setComparisonCurrency("all"):undefined}/>
            {!listingFilters&&saleHistory}
            {shopifyEnabled&&a.shopify.notice&&<p className={s.shopifyNotice} role="status">{a.shopify.notice}</p>}
            {!listingFilters&&!f.research.offers.length&&!shopifyReleased?.count&&<div className={s.empty}><h3>No listings found in this check</h3><p>Refresh listings to try again.</p></div>}
            {!priceOnly&&<><h3>2 · Review purchase quote and delivery</h3><p>Choose a listing first, then confirm its option and destination. Item asking prices above exclude shipping and provider fees. BNS purchase amounts and final shipping are reviewed separately.</p><div className={s.destinationFields}><label>Buying path<select aria-label="Buying path" disabled={busy} value={f.forwarder} onChange={e=>f.setForwarder(e.target.value)}>{f.research.forwarders.map(p=><option key={p.id} value={p.id} disabled={!p.quote_available&&!p.manual_handoff_available}>{p.label}{p.quote_available?" · quote preview":" · manual URL"}</option>)}</select></label><label>Destination<select aria-label="Listing-check destination" disabled={busy} value={f.country} onChange={e=>f.setCountry(e.target.value)}>{[["HK","Hong Kong"],["US","United States"],["KR","South Korea"],["SG","Singapore"],["JP","Japan"],["GB","United Kingdom"]].map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>{f.country==="US"&&<label>US state<input aria-label="Listing-check US state" value={f.region} maxLength={2} onChange={e=>f.setRegion(e.target.value.toUpperCase())}/></label>}</div>
            {!f.research.forwarders.find(p=>p.id===f.forwarder)?.quote_available&&<p className={s.evidenceNotice}>A provider quote is unavailable in this preview. You can request an informational URL handoff.</p>}
            {f.selection&&<p className={s.scopeNote}>{f.selectionExpired?"Selection expired. Research and choose again.":`Selection must be rechecked by ${time(f.selection.expires_at)}.`}</p>}
            <button className={s.secondary} disabled={busy} onClick={()=>a.setSheet("psa")}>Look up a PSA certificate record</button></>}
          </>:shopifyEnabled&&!listingFilters?.customized&&shopifyReleased?.count?<OfferEvidenceBoard offers={[]} cardId={a.card.card_id} clock={listingClock} busy={busy} shopifyReleased={listingFilters?.customized ? undefined : shopifyReleased} shopifyPending={a.shopify.pending} shopifyBlockHeight={a.shopify.blockHeight} onShopifyReadAgain={!canReadShopify||a.shopify.hidden?undefined:readShopifyAgain} onShopifyVisibleCountChange={setShownShopifyCount}/>:<div className={s.empty} hidden={manualEbay&&!selectedSources.length}><RefreshCw size={28}/><h3>{busy?"Checking seller listings…":"Ready to check listings"}</h3>{!busy&&<button className={s.secondary} disabled={!selectedSources.length} onClick={()=>void researchSellerListings(a.card!)}>Refresh listings</button>}</div>)}
          {panel==="compare"&&manualEbay&&<>
            {(!f.research || !selectedSources.length)&&<div ref={setEbayComparisonSlot}/>}
            <div ref={ebaySection} tabIndex={-1}>{listingFilters?.printingEbayOffers?.(a.card,f.grade,<CatalogArtwork card={a.card} thumbnail/>,
              !selectedSources.length||effectiveComparisonCurrency==="all"||effectiveComparisonCurrency==="USD"?ebayComparisonSlot:null,
              undefined,false)}</div>
          </>}
          {listingFilters&&channelStrip&&<details ref={sourceChecks} className={s.marketDisclosure}><summary>Marketplace results and refresh</summary>{channelStrip}</details>}
          {listingFilters&&decisionReview&&<details className={s.marketDisclosure}><summary>Card match and recommendation</summary>{decisionReview}</details>}
          {f.finalChecked&&<p role="status">Example listing rechecked. This is a simulation: no reservation, order, payment, or live provider call.</p>}{panel==="handoff"&&!filteredSelection&&!priceOnly&&f.receipt&&<BnsReview onFinalCheck={()=>void f.finalRecheck()} receipt={f.receipt} selectedOffer={f.chosen} region={f.region} selectionExpiresAt={f.selection?.expires_at} clock={f.clock} variantKey={f.variantKey} variantExpired={f.variantExpired} onChooseVariant={f.pickVariant} onContinue={()=>void a.prepareHandoff()} onRefresh={()=>void researchSellerListings(a.card!)} pending={busy} allowManual={!!f.research?.forwarders.find(p=>p.id===f.forwarder)?.manual_handoff_available} country={f.country}/>}
          {panel==="handoff"&&!filteredSelection&&mercariReceipt&&f.receipt&&<><BnsReview key={f.receipt.product_url} receipt={f.receipt} selectedOffer={f.chosen} selectionExpiresAt={f.selection?.expires_at} clock={f.clock} allowManual country="HK" manualMercariHandoff onRefresh={()=>void researchSellerListings(a.card!)} pending={busy}/><button type="button" className={s.secondary} onClick={()=>a.setSheet("compare")}>Back to listings</button></>}
          {panel==="handoff"&&!filteredSelection&&sandboxReceipt&&f.receipt&&f.chosen&&<>{sandboxReviewPanel(false)}
            <button type="button" className={s.secondary} onClick={()=>a.setSheet("compare")}>Back to listings</button></>}
          {panel==="handoff"&&sandboxReview&&!sandboxReceipt&&<div className={s.evidenceNotice} role="status"><strong>{busy?"Checking delivered price…":"Quote unavailable"}</strong><button className={s.secondary} onClick={()=>a.setSheet("compare")}>Back to listings</button></div>}
          {panel==="handoff"&&priceOnly&&!mercariReceipt&&!sandboxReview&&<div className={s.evidenceNotice} role="status"><strong>Buying service unavailable</strong><p>This check supports price research only. Provider quotes and URL handoff are unavailable.</p><button className={s.secondary} onClick={()=>a.setSheet("compare")}>Back to listing review</button></div>}
        </>}
        {panel==="compare"&&!a.card&&<div className={s.empty}><h3>Choose a card first</h3><p>Ask Pot for a card or enter its set and card number.</p></div>}
        {/* A sheet over a card's page says its own errors; the card's stay with the card. */}
        {a.error&&!(hub&&a.error===f.error)&&<div className={s.error} role="alert">{a.error}</div>}
      </div>
      {panel==="compare"&&!filteredSelection&&f.research&&(!readOnlyOffers||f.chosen)&&!(priceOnly&&shopifyBuyingEnabled&&(!!shopifyChoice?.result?.choice||!!shopifyChoice?.pending))&&<footer className={s.sheetFooter+(priceOnly?" "+s.priceOnlyFooter:"")}><div><span>{readOnlyOffers?"Read-only seller observations":f.chosen?"Selected item ask · before delivery":"Choose a seller listing"}</span><strong>{f.chosen?money(f.chosen.price_minor,f.chosen.currency):readOnlyOffers?"Compare item asks":"No selection"}</strong>{f.chosen&&<small className={s.selectedListing}>{sourceName(f.chosen.source)} · {sellerView(f.chosen).label} · {f.chosen.grade.company||"Raw / unknown"} {f.chosen.grade.value||""} · #{f.chosen.native_id}</small>}</div>{priceOnly?<>{f.chosen&&<div className={s.selectedReview}><strong role="status">{f.selectionExpired?"Selection expired · refresh listings":f.selection?mercariReceipt?"Listing checked for Buy&Ship HK":sandboxReceipt?"Ready for a delivery quote":"Selected for price review":"Listing marked for review"}</strong><label>Listing link<input aria-label="Listing link" readOnly value={f.chosen.url}/></label></div>}</>:<><button className={s.primary} disabled={busy||!f.chosen||!sourceReadAllowed(f.research,f.chosen?.source)||f.selectionExpired||!f.forwarder} onClick={()=>void a.prepareHandoff()}>{busy?"Checking…":f.research.forwarders.find(p=>p.id===f.forwarder)?.quote_available?"Check BNS quote":"Prepare URL handoff"}<ArrowRight size={16}/></button><p>The original observation is rechecked. No order or payment is created.</p></>}</footer>}
    </dialog>;
  // The card's own page: its best offer, every shop's offers in one list, past sales and other versions.
  const hubGrade:string=hub?requestedGrade(listingFilters,f.grade):"",ungraded=hub&&!hubGrade&&!listingFilters?.customGrade&&ungradedFor===a.card!.card_id;
  // Another grade shows at once from what Pot has, and is asked of every shop.
  function checkGrade(grade:string,card=a.card){if(card&&canMutate){setQuoteAsked(null);void a.researchCard(card,card.card_id===a.card?.card_id?undefined:[],grade,undefined,searched&&card.card_id===a.card?.card_id?{...searched,grade}:undefined);}}
  // The offer whose exact price was last asked for. A failed request lets go of its listing, and its reason would
  // otherwise show only at the end of the page, far from the button that was pressed.
  const quoteFailed=(id?:string)=>!!quoteAsked&&quoteAsked.card===a.card?.card_id&&(!id||quoteAsked.offer===id)&&!f.pending&&!f.chosen&&!!f.error;
  function pickGrade(pick:string){if(!canMutate)return;setUngradedFor(pick==="raw"?a.card!.card_id:"");listingFilters?.anyGrade?.();checkGrade(pick==="raw"?"":pick);}
  const versionLine=(card:Card)=>[englishName(card)&&card.name,rarityLabel(card)==="Rarity unreported"?"":rarityLabel(card),variantLabel(card.card_id.split(":")[3])].filter(Boolean).join(" · ");
  // Sales of its 1st Edition, picked under "What it sold for", say nothing about a card that isn't one.
  const soldValues=saleRead?.reference?.status==="matched"&&(saleRead.reference.edition!=="first"||a.card?.card_id.endsWith("_1st_edition"))?saleRead.reference.values??null:null;
  const cardPage=!hub||opening&&opening.id!==a.card!.card_id?opening?openingPage():null:<>
    <CardHub title={englishName(a.card)||a.card!.name} facts={[englishName(a.card)&&a.card!.name,a.card!.set_name?`${a.card!.set_name} (${a.card!.set_code})`:a.card!.set_code,a.card!.collector_number,rarityLabel(a.card)==="Rarity unreported"?"":rarityLabel(a.card),a.card!.language==="ja"?"Japanese":a.card!.language==="en"?"English":a.card!.language,variantLabel(a.card!.card_id.split(":")[3])].filter(Boolean).join(" · ")}
      artwork={syntheticResearch?<div>No artwork</div>:<CatalogArtwork card={a.card!} compactCaption/>} rates={rates}
      offers={matchingOffers} known={everyOffer} filterHidden={filterHidden} onShowAll={listingFilters?.showAll} research={f.research} cardId={a.card!.card_id} card={a.card!} clock={listingClock} certificateResults={f.certificateResults}
      requestedPsaGrade={hubGrade} ungraded={ungraded} onGrade={canMutate?pickGrade:undefined} sold={saleRead?{values:soldValues,pending:!!saleRead.pending}:undefined}
      shipTo={{country:f.country,region:f.region,label:shipToLabel,onCountry:f.setCountry,onRegion:f.setRegion,askState:f.country==="US"&&hasSandboxOffer}}
      budget={hubBudget} budgetLabel={searchLimit?money(hubBudget!.minor,"USD")+(savedTighter?" · saved, lower than this search’s":" · this search"):hubBudget?money(hubBudget.minor,hubBudget.currency)+(chatLimitShown?" · this chat"+(savedLimit&&savedLimit.currency!==a.typedBudget!.currency?" · saved "+money(savedLimit.minor,savedLimit.currency)+" also applies":""):a.typedBudget?" · saved, lower than this chat’s":""):"Not set"}
      // A page load of its own, as live: the router ignores the card's entry on the way back (backSteps.cjs).
      details={<a href={"/creator/pokemon-collector/card/"+encodeURIComponent(a.card!.card_id)+(a.thread?"?conversation="+encodeURIComponent(a.thread.id):"")}>Card details and picture credits</a>}
      versions={{find:()=>a.otherVersions(a.card!),open:card=>{setUngradedFor(ungraded?card.card_id:"");checkGrade(hubGrade,card);},line:versionLine}}
      watching={a.bookmarks.some(b=>b.card.card_id===a.card!.card_id)} watchPending={a.pending==="save"} watchIntent={a.watchIntent?.cardId===a.card!.card_id?(a.watchIntent.add?"add":"remove"):undefined} onWatch={canMutate?()=>void a.saveCard(a.card!):undefined}
      history={saleRead?(saleRead.reference||saleRead.pending||saleRead.error?saleHistory:<button type="button" className={s.secondary} onClick={()=>saleRead.onRead?.({history_grade:"Ungraded"})}>Check sold prices</button>):undefined}
      filters={listingFilters?.controls} marketChecks={channelStrip||undefined}
      savedOpen={reviewSaved} unchecked={sourcesNeedingReview.map(sourceName)}
      notices={<>{busy&&<p role="status">Checking every shop…</p>}{shopifyGap&&<div role="status" className={s.hubNotice}><p>Shopify’s {matchingOffers.some(offer=>offer.source==="shopify")?"other ":""}offers aren’t in this list. {a.shopify.error||"The check didn’t finish."}</p><button type="button" className={s.secondary} disabled={!canMutate} onClick={readShopifyAgain}>Check Shopify again</button></div>}{shopifyEnabled&&canReadShopify&&!!liveShopify&&a.shopify.notice&&<p role="status">{a.shopify.notice}</p>}{hasSandboxOffer&&!quoteReady&&f.country!=="JP"&&<p role="status">{f.country==="US"?"Add your state above to get an exact price from Buy&Ship.":"Buy&Ship’s exact prices are for Hong Kong and the United States for now."}</p>}
        {/* eBay's own check, and its next pages. Its offers are rows of the list. */}
        {manualEbay&&listingFilters?.printingEbayOffers?.(a.card!,f.grade,undefined,null,(results,waiting)=>{setEbayListings(results&&a.card?{cardId:a.card.card_id,results}:null);setEbaySaid(waiting===null?null:{search:ebaySearch,waiting});},ebayOffers.some(offer=>offer.source==="ebay_us"))}</>}
      quotable={hubQuotable} storeCheckout={shopifyBuyingEnabled}
      savedChoice={shopChoice||shopifyChoice?.error&&shopifyChoice.errorAction!=="select"?choiceView():undefined}
      onAskForwarder={shopifyBuyingEnabled&&canMutate&&a.thread?.id&&!a.shopify.hidden?offer=>void shopifyChoice.choose(offer):undefined}
      forwarderPanel={(offer,asked)=>{
        const variant=offer.shopify_catalog?.variant_id;
        return !!variant&&(shopChoice?.variant_id===variant||!!shopifyChoice?.error&&shopifyChoice.errorListing===variant||
          asked&&(shopifyChoice?.pending==="select"||!!shopifyChoice?.result?.busy))?choiceView(offer):null;
      }}
      onQuote={quoteReady?id=>{setQuoteAsked({offer:id,card:a.card!.card_id});void a.prepareHandoff(id,true);}:undefined}
      deliveryPreview={invitedCheckout && checkoutEnabled && previewDestination && (a.thread?.id || a.temporaryComparison) ?
        offer=><DeliveredPricePreview readPreview={a.readQuotePreview} offer={offer} cardId={a.card!.card_id} destination={previewDestination} conversationId={a.temporaryComparison?null:a.thread!.id}/> : undefined}
      busy={busy} checking={checking} ebayWaiting={ebayWaiting} recheckRequired={f.recheckRequired} onRefresh={selectedSources.length&&(canMutate||busy)?()=>checkGrade(hubGrade):undefined}
      quotePanel={(offer,back)=>{
        const state=quoteFailed(offer.offer_id)?{step:"failed",title:"No exact price this time",note:f.error,retry:true}:quoteState({offerId:offer.offer_id,chosenId:f.chosen?.offer_id,pending:f.pending,receipt:f.receipt,error:f.error,clock:f.clock,
          selectionExpiresAt:f.selection?.expires_at,productUrl:offer.url});
        if(state.step==="estimate")return null;
        const watching=a.bookmarks.some(b=>b.card.card_id===a.card!.card_id);
        return {exact:state.step==="ready"||state.step==="variant",node:<HubQuote state={state} busy={busy} watching={watching} onBack={back}
          {...(f.recheckRequired?{retryLabel:"Check prices again",onRetry:()=>checkGrade(hubGrade)}:{onRetry:quoteReady?()=>void a.prepareHandoff(offer.offer_id,true):undefined})} onWatch={canMutate?()=>void a.saveCard(a.card!):undefined}>
          {sandboxReviewPanel(true)}</HubQuote>};
      }}
      onOutside={(offer,platform,url)=>{try{recordOutside(window.sessionStorage,{offer,platform,url,card:a.card});}catch{/* Orders simply won't ask about this one. */}}}
      onListed={list=>{const now=Date.now(),check=lastCheckFrom(list,a.card!.card_id,now);if(!check)return;try{writeCheck(window.localStorage,check,now);}catch{/* storage blocked: the Watchlist shows no last price */}}}/>
    {a.temporaryComparison&&!invitedCheckout&&<div className={s.evidenceNotice}>
      <strong>This comparison is available for this visit</strong>
      <p>Your saved chats are full. Offers stay on this page.</p>
      {shopifyBuyingEnabled&&<button type="button" disabled={busy} onClick={openHistory}>Open an existing chat for saved buying options</button>}
    </div>}
    {filteredSelection&&<p className={s.evidenceNotice} role="status">The offer you chose is outside your current filters.</p>}
    {a.error&&!((quoteFailed()||!!f.chosen&&!f.receipt)&&a.error===f.error)&&<div className={s.error} role="alert">{a.error}{!a.ready&&!busy&&<button className={s.secondary} onClick={()=>void a.refreshConversation()}>Try again</button>}</div>}
  </>;
  if(Workspace)return <CurrentCards cards={a.cards}><Workspace ownBack={ownBack} onListing={onListing} onMarketResearch={researchMarketCard} listingFilters={listingFilters} offerCount={combined?.card_id===a.card?.card_id && combined ? matchingOffers.length : undefined} agent={a} cardHub={cardHub} watchlist={watchlist} conversation={conversation} dialog={sheet}
    cardPage={cardPage} cardWaiting={!!opening&&!(hub&&opening.id===a.card!.card_id)} onBackFromCard={stepBack} onCloseCard={closeCard} onLeaveCard={leaveCard} onPreferences={()=>hub?setOver("preferences"):a.setSheet("preferences")} onHistory={hub?()=>setOver("history"):undefined} chosenChats={chosenChats}
    resume={bnsSandboxOrders && orderPartition && !a.sheet ? <BnsSandboxResume key={orderPartition} partition={orderPartition}/> : null}
    input={input} onInput={setInput} onSubmit={text=>void submit(text)} onStop={stopChecks} busy={busy} canAct={canMutate}
    soldEnabled={soldReferenceEnabled} canFindSellers={!browsingBeta||readOnlyOffers} orderPartition={bnsSandboxOrders?orderPartition:null}
    ebaySearch={ebayInviteOffersAvailable} ebayStandalonePage={ebayStandalonePage}/></CurrentCards>;
  return <CurrentCards cards={a.cards}><main className={s.stage}>
    <aside className={s.intro}><Link href="/creator/pokemon-collector/shopper" className={s.wordmark}><Avatar/>pivota<span> / </span>Pot</Link><div><span className={s.eyebrow}>YOUR COLLECTING COMPANION</span><h1>A great card.<br/>A little guidance.</h1><p>Tell Pot what you collect.<br/>Explore recorded card evidence.<br/>{readOnlyOffers?"Compare seller item prices.":browsingBeta?"Save and compare catalog cards.":"Review seller listings and costs."}</p><div className={s.introRule}/><small>{readOnlyOffers?"PRIVATE PREVIEW":browsingBeta?"INVITE-ONLY BROWSING BETA":"PRIVATE STAGING"}<br/>{readOnlyOffers?"Invite only · 30-day history":browsingBeta?"30-day history · purchases disabled":"One conversation · you choose each next step"}</small></div><span className={s.introBottom}>The next find is a conversation away. <ArrowUpRight size={16}/></span></aside>
    <section className={s.phone} aria-label="Mobile shopping agent">
      <header className={s.header}><button className={s.iconButton} aria-label="Start a new chat" disabled={busy} onClick={startNewChat}><Plus size={20}/></button><div className={s.agentIdentity}><Avatar/><div><strong>Pot<span> / cards</span></strong><small>{readOnlyOffers?"Your collecting companion · private preview":browsingBeta?"Your collecting companion · browsing beta":"Your collecting and shopping agent"}</small></div></div><div className={s.headerTools}><button className={s.iconButton} aria-label="Conversation history" disabled={busy} onClick={()=>a.setSheet("history")}><Clock3 size={19}/></button><button className={s.iconButton} aria-label="Shopping preferences" disabled={busy} onClick={()=>a.setSheet("preferences")}><Settings2 size={19}/></button></div></header>
      {bnsSandboxOrders && orderPartition && !a.sheet && <BnsSandboxResume key={orderPartition} partition={orderPartition}/>}
      <div className={s.brief}><span className={s.connected}><i/>{a.ready?"Connected":"Connecting"}</span><button disabled={busy} onClick={()=>a.setSheet("preferences")}>{a.gradeBrief}<ChevronDown size={12}/></button><button disabled={busy} onClick={()=>a.setSheet("preferences")}>{a.thread?.workspace&&hasBudget(a.budget,a.budgetCurrency)?`Budget ${money(a.budget,a.budgetCurrency)}`:"Set collecting preferences"}</button></div>
      {/* The protected search page expects a document GET without a Next flight query. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      {ebayInviteOffersAvailable&&ebayStandalonePage&&<a href="/creator/pokemon-collector/ebay" className={s.ebayInviteLink}>Search eBay US <ArrowRight size={15} aria-hidden="true"/></a>}
      {conversation}
      <footer className={s.composerArea}>
        {busy&&a.pending!=="history"&&<button className={s.stop} onClick={stopChecks}><Square size={12}/>Stop this check</button>}
        <div className={s.suggestions}>{browsingBeta&&!readOnlyOffers&&<button disabled={busy} onClick={()=>a.setSheet("offers")}>Why seller offers are off</button>}<button disabled={busy||!a.ready} onClick={()=>void submit("Recommend Japanese Pikachu cards")}>Recommend cards</button>{browsingBeta&&!readOnlyOffers&&<button disabled={busy||!a.ready} onClick={()=>{setInput("Search catalog Latias ja CP2 018/027");composer.current?.focus();}}>Search exact catalog</button>}{(!browsingBeta||readOnlyOffers)&&<><button disabled={busy||!a.card} onClick={()=>a.setSheet("compare")}>Seller listings</button><button disabled={busy||!a.ready} onClick={()=>void a.researchPsa10()}>Find PSA 10 claims</button></>}</div>
        <form className={s.composer} onSubmit={e=>{e.preventDefault();void submit(input);}}><input aria-label="Message Pot" ref={composer} value={input} onChange={e=>setInput(e.target.value)} maxLength={2000} disabled={busy||!a.ready||a.bookmarkUnverified||a.thread?.busy} placeholder="Ask Pot about a card…"/><button aria-label="Send message" disabled={busy||!a.ready||!input.trim()||a.bookmarkUnverified||a.thread?.busy}><ArrowUp size={20}/></button></form>
        <div className={s.previewNote+(browsingBeta?" "+s.betaPreviewNote:"")}><span>{previewScope({browsingBeta,readOnlyOffers,readOnlySources,shopifyEnabled,bnsSandboxPreview:sandboxMode,bnsSandboxOrders})}</span>{f.research&&<button disabled={busy} onClick={()=>a.card&&void researchSellerListings(a.card)}><RefreshCw size={12}/>Refresh listings</button>}</div>
        <nav className={s.bottomNav} aria-label="Shopping navigation"><button aria-current={!a.sheet?"page":undefined} onClick={()=>{a.setSheet(null);composer.current?.focus();}}><MessageCircle size={19}/><span>Chat</span></button>{(!browsingBeta||readOnlyOffers)&&<button onClick={()=>a.setSheet("compare")}><Columns2 size={19}/><span>Listings</span></button>}<button onClick={()=>a.setSheet("saved")}><Bookmark size={19}/><span>Shortlist{a.bookmarks.length?` · ${a.bookmarks.length}`:""}</span></button></nav>
      </footer>
    </section>
    <aside className={s.contextRail}><div className={s.briefCard}><span className={s.eyebrow}>ONE COLLECTING CONVERSATION</span><h2>A clearer next find.</h2><div><Check size={15}/><span>Catalog recommendations with reasons</span></div><div><Check size={15}/><span>{readOnlyOffers?"Seller item prices, each listing separate":browsingBeta?"Preferences and saved catalog cards":"Explicit seller and listing-option choices"}</span></div><div><Check size={15}/><span>{browsingBeta?"Private account history · retained for 30 days":"Item prices first · quotes after selection"}</span></div><button onClick={()=>a.setSheet("history")}>Resume a conversation<ArrowRight size={14}/></button></div><div className={s.steps}><div><span>01</span><p><strong>Explore the evidence</strong>Choose a catalog printing for research.</p></div><div><span>02</span><p><strong>{readOnlyOffers?"Compare item prices":browsingBeta?"Compare catalog records":"Review seller claims"}</strong>{browsingBeta&&!readOnlyOffers?"Keep language, printing and artwork evidence in context.":"Keep grade, currency and stock in context."}</p></div><div><span>03</span><p><strong>{readOnlyOffers?"Open the listing":browsingBeta?"Save your next find":"Review the next step"}</strong>{readOnlyOffers?"Check the seller’s own page before you decide.":browsingBeta?"Keep a shortlist and return to your conversation.":"Quote, option choice, refusal or manual URL."}</p></div></div><p className={s.railNote}><ShieldCheck size={16}/>You stay in control of each next step.</p>{(!browsingBeta||readOnlyOffers)&&<Link className={s.classicLink} href="/creator/pokemon-collector">Open collector details<ArrowUpRight size={12}/></Link>}</aside>
    {sheet}
  </main></CurrentCards>;
}
