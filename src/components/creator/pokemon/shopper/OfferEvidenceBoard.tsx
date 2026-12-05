"use client";
import React, {useEffect,useLayoutEffect,useRef,useState} from "react";
import type {Offer, Research} from "@/lib/pokemon/commerceTypes";
import type {PsaVerification} from "../live/PsaCertificate";
import s from "./OfferEvidenceBoard.module.css";
const {groupComparableOffers,offerEvidence,listingCoverage,comparableAskStats,canSelectForTarget}=require("@/lib/pokemon/offerEvidence.cjs");
const {priceTags,askPositions}=require("@/lib/pokemon/priceExplanation.cjs");
const {isEbay,purchaseDestination}=require("@/lib/pokemon/purchaseLink.cjs");
const {money}=require("@/lib/pokemon/mobileAgent.cjs");
const {snkrdunkReferenceEstimate}=require("@/lib/pokemon/shopperOfferFilters.cjs");
const {photosAllowed,sourceReadAllowed}=require("@/lib/pokemon/sourceReadiness.cjs");
const {comparisonChannels}=require("@/lib/pokemon/comparisonChannels.cjs");
const {certificateRecordView}=require("@/lib/pokemon/certificateRecordView.cjs");
const {shopifyCoverage}=require("@/lib/pokemon/shopifyCoverage.cjs");
const {shopperOfferDecision}=require("@/lib/pokemon/shopperOfferDecision.cjs");
const {comparisonQuality,comparisonAssessment,qualityOffers}=require("@/lib/pokemon/comparisonQuality.cjs");
const {sellerSummaryView}=require("@/lib/pokemon/sellerEvidence.cjs");
const {mercariManualOfferAllowed,bnsSandboxListingAllowed,bnsSandboxQuotable}=require("@/lib/pokemon/bnsChatState.cjs");
const {likelyMatches,GRADING_WORDS}=require("@/lib/pokemon/likelyMatch.cjs");
const coordinateLabel=(e:any)=>e.catalogCoordinates?.status==="coordinates_match"?"Set and card number match the catalog":e.catalogCoordinates?.status==="conflict"?"Set or card number conflicts with the catalog":"Set and card number not confirmed";
const sourceName=(source:string)=>({shopify:"Shopify stores",snkrdunk:"SNKRDUNK",mercari:"Mercari",ebay_us:"eBay",ebay:"eBay"}[source]||source);
const connectionLabel={not_configured:"Not connected",configured_offline:"Configured · live access off",enabled:"Connection enabled"};
// eBay and Shopify each stay in their own groups: different access terms, and
// Shopify rows must be releasable as one block without moving other channels.
const channelClass=(o:Offer)=>isEbay(o.source)?"ebay":o.source==="shopify"?"shopify":"other";
function isolatedGroups(rows:Offer[],cardId:string,clock:number,options?:{sort:string}){return ["other","ebay","shopify"].flatMap(kind=>groupComparableOffers(rows.filter(o=>channelClass(o)===kind),cardId,clock,options).map((g:Group)=>({...g,key:kind+":"+g.key})));}
const useBrowserLayoutEffect=typeof window==="undefined"?useEffect:useLayoutEffect;
const {absoluteTime:when,relativeTime}=require("@/lib/pokemon/displayTime.cjs");
export type ShopifyRelease={count:number;reason:"expired"|"recheck"|"product"|"closed"|"hidden"|"stopped"};
const releaseMessage:Record<ShopifyRelease["reason"],string>={
  expired:"Shopify prices expired.",
  product:"Refresh Shopify to see the full list again.",
  recheck:"Refresh Shopify to see the other listings again.",
  closed:"Refresh Shopify to see current listings.",
  stopped:"Shopify check stopped.",
  hidden:"Shopify listings were cleared while you were away.",
};
const evidenceName:Record<string,string>={snkr_used_condition:"Exact listing condition field",structured_seller_claim:"Structured seller claim",seller_title_claim:"Listing title",no_grade_claim:"No grade evidence reported",ambiguous_seller_title_claim:"Conflicting or ambiguous title"};
type Group={key:string;label:string;offers:Offer[];comparisonNote:string;priceComparable:boolean;section?:string};
type MarketDecision={
  kind:"recommendation"|"comparison"|"single"|"none";
  title:string;
  reason:string;
  rows:{offerId:string;source:string;price:string|null;label:string;currency?:string}[];
  recommendedOfferId?:string;
};
type Section="all"|"available"|"review"|"excluded"|"sold";
const sectionName:Record<Section,string>={all:"All listings",available:"Comparable",review:"Needs checking",excluded:"Excluded from comparison",sold:"Sold or unavailable"};
function shortGrade(e:any){return e.gradeKind==="raw"?`Raw · ${e.sellerCondition||"condition unknown"}`:e.gradeKind==="slab"?`${e.gradeCompany} ${e.gradeValue}${e.specialLabel?` · ${e.specialLabel.replaceAll("_"," ")}`:""}`:"Grade unknown";}
function gradeClaim(e:any){
  if(e.gradeKind==="unknown")return "Grade unknown";
  if(e.gradeKind==="slab"&&(!e.gradeCompany||!e.gradeValue))return "Grade needs checking";
  return `${shortGrade(e)} · seller claim`;
}
function certificateLabel(label:string){
  if(label==="Number not reported")return "Certificate number missing";
  if(label==="Number claimed · unchecked")return "Certificate unchecked";
  return label;
}
function stockLabel(e:any){
  if(e.availability==="available")return e.freshness==="current"?"In stock when checked":"Last seen in stock";
  return e.availabilityLabel;
}
function printingLabel(e:any){const t=e.identityEvidence?.status==="exact_match"?e.identityEvidence.target:null;return t?[({ja:"Japanese",en:"English","zh-Hans":"Simplified Chinese","zh-Hant":"Traditional Chinese",ko:"Korean",fr:"French",de:"German",es:"Spanish",it:"Italian",pt:"Portuguese"} as Record<string,string>)[t.language]||t.language,t.set_code,t.collector_number,t.finish.replaceAll("_"," "),t.edition.replaceAll("_"," ")].join(" · "):null;}
function platformProductLabel(e:any){const p=e.platformProduct;return p?[`SNKRDUNK #${p.source_product_id}`,p.status==="reported"?`${p.set_code} · ${p.collector_number}`:p.status==="conflict"?"Product fields conflict":"Coordinate not reported"].join(" · "):null;}
function feeEstimate(offer:Offer,enabled:boolean){
  const estimate=snkrdunkReferenceEstimate(offer,enabled);
  if(!estimate)return null;
  return <small className={s.feeEstimate}>
    <span>Est. with fee <b>{money(estimate.estimatedMinor,estimate.currency)}</b></span>
    <span>Includes {money(estimate.feeMinor,estimate.currency)} estimated fee</span>
  </small>;
}
function certState(offer:Offer,record:PsaVerification|undefined,clock:number){
  return certificateRecordView(offer,record,clock);
}
function InlineListingPhoto({src,alt}:{src:string;alt:string}) {
  const [expanded,setExpanded]=useState(false);
  return <button type="button" className={s.inlinePhoto} aria-label={(expanded?"Reduce ":"Enlarge ")+alt}
    aria-pressed={expanded} onClick={()=>setExpanded(current=>!current)}>
    <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer"/>
  </button>;
}
export default function OfferEvidenceBoard({offers,cardId,cardName,selectedId="",busy=false,clock=Date.now(),onSelect,onCertificate,onReadCertificate,onMercariReview,onSandboxQuote,onShopifyDetail,onShopifyProduct,onShopifyChoose,certificateResults={},research,mode,photoDisplayUrl=(url:string)=>url,controls,about,shopifyFirst=false,shopifyReleased=null,shopifyPending=false,onShopifyReadAgain,shopifyBlockHeight,onShopifyVisibleCountChange,shopifyReturnedCount,onShopifyReveal,requestedPsaGrade="",initialSection="all",filteredMarkets=false,showSnkrdunkFeeEstimate=false,cardLayout=false,checkoutEnabled=false,renderDeliveryPreview,referenceArtwork,ebayComparisonSlotRef}:{offers:Offer[];cardId:string;cardName?:string;selectedId?:string;busy?:boolean;clock?:number;onSelect?:(offerId:string)=>void;onCertificate?:(offer:Offer)=>void;onReadCertificate?:(offer:Offer)=>void;onShopifyDetail?:(offer:Offer)=>void;onShopifyProduct?:(offer:Offer)=>void;onShopifyChoose?:(offer:Offer)=>void;onMercariReview?:(offerId:string)=>void;onSandboxQuote?:(offerId:string)=>void;certificateResults?:Record<string,PsaVerification>;research?:Research;mode?:string;photoDisplayUrl?:(url:string)=>string;controls?:React.ReactNode;about?:React.ReactNode;shopifyFirst?:boolean;shopifyReleased?:ShopifyRelease|null;shopifyPending?:boolean;onShopifyReadAgain?:()=>void;shopifyBlockHeight?:{current:number};onShopifyVisibleCountChange?:(count:number)=>void;shopifyReturnedCount?:number;onShopifyReveal?:()=>void;requestedPsaGrade?:string;initialSection?:Section;filteredMarkets?:boolean;showSnkrdunkFeeEstimate?:boolean;cardLayout?:boolean;checkoutEnabled?:boolean;renderDeliveryPreview?:(offer:Offer)=>React.ReactNode;referenceArtwork?:React.ReactNode;ebayComparisonSlotRef?:React.Ref<HTMLDivElement>}){
  const [section,setSection]=useState<Section>(initialSection),[localSource,setSource]=useState("all"),[sort,setSort]=useState("source"),[pins,setPins]=useState<string[]>([]),[revealRequest,setRevealRequest]=useState(0);
  const source=filteredMarkets?"all":localSource;
  const [expandedPhotos,setExpandedPhotos]=useState<Set<string>>(()=>new Set());
  const [thumbnailIndexes,setThumbnailIndexes]=useState<Map<string,number>>(()=>new Map());
  function setPhotoPanel(key:string,open:boolean) {
    setExpandedPhotos(previous=>{
      if(previous.has(key)===open)return previous;
      const next=new Set(previous);
      if(open)next.add(key);else next.delete(key);
      return next;
    });
  }
  const targetOnScreen=useRef(cardId),revealShopify=useRef<{cardId:string;release:ShopifyRelease|null}|null>(null);
  useEffect(()=>{if(targetOnScreen.current!==cardId){targetOnScreen.current=cardId;revealShopify.current=null;setSection("all");setSource("all");setSort("source");setPins([]);}},[cardId]);
  const channelCoverage=comparisonChannels(research);
  const allGroups=isolatedGroups(offers,cardId,clock) as Group[],all=allGroups.flatMap(g=>g.offers),coverage=listingCoverage(offers);
  const quality=comparisonQuality(offers,cardId,clock,certificateResults,requestedPsaGrade);
  const statusOf=(o:Offer)=>comparisonAssessment(o,cardId,clock,certificateResults[o.offer_id],requestedPsaGrade).section as Exclude<Section,"all">;
  const visible=qualityOffers(quality,{section,source,sort},cardId,clock) as Offer[];
  const listingElements=useRef(new Map<string,HTMLElement>());
  function goToListing(id:string){
    const target=listingElements.current.get(id);
    if(target){target.focus({preventScroll:true});target.scrollIntoView({block:"center"});}
  }
  const decision:MarketDecision|null=
    cardLayout?shopperOfferDecision({offers:visible,research,cardId,cardName,requestedPsaGrade,clock,certificateResults,showSnkrdunkFeeEstimate}):null;
  const visiblePhotoPanels=JSON.stringify(visible.map(offer=>JSON.stringify([cardId,offer.offer_id,offer.observed_at])));
  useEffect(()=>{
    const present=new Set<string>(JSON.parse(visiblePhotoPanels));
    setExpandedPhotos(previous=>{
      const retained=new Set([...previous].filter(key=>present.has(key)));
      return retained.size===previous.size ? previous : retained;
    });
    setThumbnailIndexes(previous=>{
      const retained=new Map([...previous].filter(([key])=>present.has(key)));
      return retained.size===previous.size ? previous : retained;
    });
  },[visiblePhotoPanels]);
  const sectionOrder=["available","review","excluded","sold"] as const;
  const sortedGroups=sectionOrder.flatMap(status=>isolatedGroups(visible.filter(o=>statusOf(o)===status),cardId,clock,{sort:status==="available"?sort:"source"})) as Group[];
  sortedGroups.sort((a,b)=>sectionOrder.indexOf(statusOf(a.offers[0]))-sectionOrder.indexOf(statusOf(b.offers[0])));
  // With a PSA grade asked for, a listing that states no grade is not a PSA claim, and most are ungraded cards: shown
  // among the claims, a $2 raw card read as a PSA 10 price (live, 25 Nov). They fold into one group below the claims.
  // Only listings whose seller states no grade at all: a title Pot read a grade from but could not trust ("PSA 10 or
  // PSA 9"), or one with grading words the parser does not read ("PSA GEM MT 10", "SGC 10"), is a claim to check and
  // stays with the claims.
  const gradeAsked=!cardLayout&&!!requestedPsaGrade,statesNoGrade=(o:Offer)=>{if(statusOf(o)==="excluded")return false;const e=offerEvidence(o,clock);return e.gradeKind==="unknown"&&e.gradeEvidence==="no_grade_claim"&&!GRADING_WORDS.test(String(o.title||"").normalize("NFKC"));};
  // Split per listing: one "Grade unknown" group can hold both a "PSA GEM MT 10" title and a bare one. An excluded
  // listing (a different printing named in its title, say) stays under Excluded with its reason, not in the fold.
  const split=sortedGroups.map(g=>gradeAsked?{kept:{...g,offers:g.offers.filter(o=>!statesNoGrade(o))},aside:{...g,key:g.key+":no-grade",offers:g.offers.filter(statesNoGrade)}}:{kept:g,aside:{...g,offers:[]}});
  const groups=split.map(x=>x.kept).filter(g=>g.offers.length>0),asideGroups=split.map(x=>x.aside).filter(g=>g.offers.length>0),asideRows=asideGroups.reduce((n,g)=>n+g.offers.length,0);
  // Once opened for a selected listing the fold stays open for that card; moving the selection out does not snap it
  // shut. The board stays mounted across cards, so the flag is kept per card.
  const asideOpenedFor=useRef<string|null>(null);if(asideGroups.some(g=>g.offers.some(o=>o.offer_id===selectedId)))asideOpenedFor.current=cardId;
  // Listings that only "need checking" get two view-time aids: a caution when the title or price is a warning sign, and a
  // price line-up of the rows that match this card's number in one currency and grade class. Both are labelled unverified.
  const likely=likelyMatches(offers,{cardId,cardName,clock,sectionOf:statusOf}) as {byId:Map<string,{cautions:string[];rank:number|null;lowest:boolean;group:string|null}>;groups:{key:string;currency:string;gradeLabel:string;count:number;minimum_minor:number;maximum_minor:number;cautioned:number;offer_ids:string[]}[]};
  const likelyRow=(id:string)=>offers.find(o=>o.offer_id===id);
  const likelySize=(key:string|null)=>likely.groups.find(g=>g.key===key)?.count||0;
  function canCompareDetails(offer:Offer){
    if(isEbay(offer.source) || offer.card_id!==cardId)return false;
    const section=statusOf(offer),evidence=offerEvidence(offer,clock);
    return (section==="available" || section==="review") && evidence.freshness==="current" && evidence.hasPrice;
  }
  const pinCandidates=pins.map(id=>all.find(o=>o.offer_id===id && (filteredMarkets?canCompareDetails(o):!isEbay(o.source)&&statusOf(o)==="available"))).filter((o):o is Offer=>!!o);
  const pinned=filteredMarkets?pinCandidates.slice(0,2):pinCandidates.reduce<Offer[]>((kept,o)=>kept.length<2&&allGroups.some(g=>g.priceComparable&&[...kept,o].every(v=>g.offers.some(row=>row.offer_id===v.offer_id)))?[...kept,o]:kept,[]);
  const sources=[...new Set(all.map(o=>o.source==="ebay"?"ebay_us":o.source))];
  const selected=all.find(o=>o.offer_id===selectedId),selectionHidden=!!selected&&!visible.some(o=>o.offer_id===selectedId);
  const priorityIds=new Set<string>();
  if(cardLayout && onSandboxQuote && sort==="source" && section==="all"){
    for(const offer of visible){
      const record=certificateResults[offer.offer_id];
      if(statusOf(offer)!=="excluded" && sourceReadAllowed(research,offer.source) &&
        bnsSandboxListingAllowed(offer,cardId,clock,record) && bnsSandboxQuotable(offer,cardId,clock,record)){
        priorityIds.add(offer.offer_id);
      }
    }
  }
  const otherGroups=groups.filter(g=>channelClass(g.offers[0])!=="shopify");
  const quoteGroups=otherGroups.map(g=>({...g,offers:g.offers.filter(o=>priorityIds.has(o.offer_id))})).filter(g=>g.offers.length);
  const restGroups=priorityIds.size?otherGroups.map(g=>({...g,offers:g.offers.filter(o=>!priorityIds.has(o.offer_id))})).filter(g=>g.offers.length):otherGroups;
  const shopGroups=groups.filter(g=>channelClass(g.offers[0])==="shopify"),shopShownRows=shopGroups.reduce((n,g)=>n+g.offers.length,0),asideShopRows=asideGroups.filter(g=>channelClass(g.offers[0])==="shopify").reduce((n,g)=>n+g.offers.length,0),shopRows=shopShownRows+asideShopRows,shopCoverage=shopifyCoverage(visible,cardId,clock);
  const returnedShopify=Math.max(shopRows,shopifyReturnedCount??all.filter(o=>o.source==="shopify").length),hiddenShopify=returnedShopify-shopRows;
  // Released Shopify rows leave a data-free placeholder of the same height, so
  // nothing the reader is looking at moves. Only a count and a pixel height remain.
  const shopBlock=useRef<HTMLElement>(null),otherListings=useRef<HTMLElement>(null),localShopHeight=useRef(0),shopHeight=shopifyBlockHeight||localShopHeight;
  function showShopifyListings(){revealShopify.current={cardId,release:shopifyReleased};setRevealRequest(value=>value+1);setSection("all");if(!filteredMarkets)setSource("shopify");setSort("source");onShopifyReveal?.();}
  // Scroll only after the user asks to reveal this channel. Independent source
  // arrivals keep their existing order and never trigger navigation or IO.
  useBrowserLayoutEffect(()=>{const intent=revealShopify.current;if(!intent)return;if(intent.cardId!==cardId||intent.release!==shopifyReleased||shopifyReleased&&shopifyReleased.reason!=="recheck"||shopifyPending||!returnedShopify){revealShopify.current=null;return;}if(shopRows&&shopBlock.current){revealShopify.current=null;shopBlock.current.scrollIntoView({block:"start",behavior:"auto"});shopBlock.current.focus({preventScroll:true});}},[cardId,shopRows,returnedShopify,section,source,shopifyReleased,shopifyPending,revealRequest]);
  useBrowserLayoutEffect(()=>{onShopifyVisibleCountChange?.(shopRows);},[shopRows,onShopifyVisibleCountChange]);
  useBrowserLayoutEffect(()=>{
    const el=shopBlock.current;if(!shopRows||!el){if(!shopifyReleased&&!shopifyPending)shopHeight.current=0;return;}
    shopHeight.current=el.getBoundingClientRect().height;if(typeof ResizeObserver==="undefined")return;
    // Opened evidence panels change the height; track it until the rows are released.
    const observer=new ResizeObserver(()=>{if(el.isConnected)shopHeight.current=el.getBoundingClientRect().height;});observer.observe(el);return()=>observer.disconnect();
  },[shopRows,shopifyReleased,shopifyPending,shopHeight]);
  const counts=quality.counts;
  const shownKey=all.map(o=>o.offer_id).join("|"),pinKey=pins.join("|"),eligiblePinKey=pinned.map(o=>o.offer_id).join("|");
  // A pin is only an ID. Drop it with its row, so released Shopify IDs are not kept.
  useEffect(()=>{if(pinKey!==eligiblePinKey)setPins(pinned.map(o=>o.offer_id));},[shownKey,pinKey,eligiblePinKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const sameCohort=(rows:Offer[])=>allGroups.some(g=>g.priceComparable&&rows.every(o=>statusOf(o)==="available"&&g.offers.some(v=>v.offer_id===o.offer_id)));
  // A Shopify variant number means nothing to a shopper, so it is shown only where it tells apart two listings from
  // one store (raw and PSA 10, two conditions). SNKRDUNK and Mercari numbers match the seller's page and always show.
  const storeListings=new Map<string,number>();
  for(const o of all)if(o.source==="shopify"){const k=offerEvidence(o,clock).seller.label;storeListings.set(k,(storeListings.get(k)||0)+1);}
  const listingRef=(o:Offer)=>o.source!=="shopify"||(storeListings.get(offerEvidence(o,clock).seller.label)||0)>1?`#${o.native_id}`:"";
  function mayPin(offer:Offer){return pinned.length<2 && (filteredMarkets?canCompareDetails(offer):statusOf(offer)==="available"&&!isEbay(offer.source)&&sameCohort([...pinned,offer]));}
  function togglePin(id:string){const offer=all.find(o=>o.offer_id===id);if(!offer)return;setPins(old=>old.includes(id)?old.filter(key=>key!==id):mayPin(offer)?[...pinned.map(o=>o.offer_id),id]:old);}
  function action(offer:Offer){const e=offerEvidence(offer,clock),canSelect=statusOf(offer)!=="excluded"&&sourceReadAllowed(research,offer.source)&&canSelectForTarget(offer,cardId,clock,certificateResults[offer.offer_id]),label=selectedId===offer.offer_id?"Selected":e.availability==="sold_out"?"Sold":!canSelect?"Unavailable for selection":e.priceComparable?"Select listing":"Select for review";return onSelect&&<button type="button" className={s.choose} disabled={busy||!canSelect} aria-label={`${label}: ${sourceName(offer.source)} listing ${offer.native_id}, ${e.seller.label}`} aria-pressed={selectedId===offer.offer_id} onClick={()=>{if(!busy&&canSelect)onSelect(offer.offer_id);}}>{label}</button>;}
  // A buying-path review records user intent; it never grants legacy selection
  // authority or changes an offer's printing, certificate or comparison status.
  function shopifyChoice(offer:Offer,label="Buying options",direct=false){
    if(offer.source!=="shopify"||!onShopifyChoose)return null;
    const e=offerEvidence(offer,clock),section=statusOf(offer),allowed=offer.card_id===cardId&&!!offer.shopify_catalog&&e.freshness==="current"&&offer.availability==="available"&&section!=="excluded"&&section!=="sold"&&sourceReadAllowed(research,"shopify");
    // A listing older than the 60-second price window stays readable. Its next step is a
    // live re-read of that one variant, after which buying options open as usual.
    const stale=e.freshness==="expired"&&!!onShopifyDetail&&offer.card_id===cardId&&!!offer.shopify_catalog&&section!=="excluded"&&section!=="sold"&&sourceReadAllowed(research,"shopify");
    if(direct&&!allowed&&!stale)return null;
    if(stale)return <button type="button" disabled={busy} onClick={()=>{if(!busy)onShopifyDetail!(offer);}} className={s.choose}>Recheck price</button>;
    return <button type="button" disabled={busy||!allowed} onClick={()=>{if(!busy&&allowed)onShopifyChoose(offer);}} className={s.choose}>{label}</button>;
  }
  const quoteAction=checkoutEnabled?"Buy with Pot":"See delivered price with Buy&Ship";
  function listingActions(offer:Offer) {
    const record=certificateResults[offer.offer_id],status=statusOf(offer);
    const sandboxAction=bnsSandboxQuotable(offer,cardId,clock,record)?quoteAction:"Review Buy&Ship manual handoff";
    return <>
          {onMercariReview&&mercariManualOfferAllowed(offer,cardId,clock,record)&&status!=="excluded"&&<button type="button" className={s.choose} disabled={busy} onClick={()=>onMercariReview(offer.offer_id)}>Check with Buy&Ship HK</button>}
          {onSandboxQuote&&sourceReadAllowed(research,offer.source)&&bnsSandboxListingAllowed(offer,cardId,clock,record)&&status!=="excluded"&&<button type="button" className={s.choose} disabled={busy} aria-label={`${sandboxAction}: ${sourceName(offer.source)} listing ${offer.native_id}`} onClick={()=>onSandboxQuote(offer.offer_id)}>{sandboxAction}</button>}
          {shopifyChoice(offer)}
          {action(offer)}
    </>;
  }
  function renderGroup(group:Group){
    const firstOffer=group.offers[0],ebay=isEbay(firstOffer.source),first=offerEvidence(firstOffer,clock);
    const status=statusOf(firstOffer);
    const stats=ebay||status!=="available"?null:comparableAskStats(group,clock,certificateResults);
    const positions=stats&&stats.listingCount>1?askPositions(group,{clock,certificateResults}):null;
    return <section className={cardLayout?s.gridGroup:s.group} key={group.key} aria-label={(ebay?"eBay listings · ":channelClass(firstOffer)==="shopify"?"Shopify stores listings · ":"Other marketplace listings · ")+group.label}>
      {!cardLayout&&<header className={s.groupHeader}>
        <h4>{gradeClaim(first)}</h4>
        <span>{first.currency||"Currency unknown"} · {first.lotQuantity===null?"Quantity unknown":first.lotLabel}</span>
      </header>}
      {!cardLayout&&stats&&stats.listingCount>1&&<p className={s.stats}>Price range <strong>{money(stats.minimum_minor,stats.currency)}–{money(stats.maximum_minor,stats.currency)}</strong> · median {Number.isInteger(stats.median_minor)?money(stats.median_minor,stats.currency):`about ${money(Math.round(stats.median_minor),stats.currency)}`} · {stats.listingCount} listings / {stats.sellerCount} reported sellers · asking prices, not sales</p>}
      {!cardLayout&&<div className={s.columnLabels} aria-hidden="true"><span>Seller</span><span>Item price</span><span>Card details</span><span>Stock</span><span>Next step</span></div>}
      {group.offers.map(offer=>{
        const e=offerEvidence(offer,clock),record=certificateResults[offer.offer_id],cert=certState(offer,record,clock);
        const summary=sellerSummaryView(offer),photoAccess=photosAllowed(research,offer.source);
        const photos=offer.synthetic||mode==="synthetic_fixture"||!photoAccess?[]:e.listingPhotos||[];
        const photoPanelKey=JSON.stringify([cardId,offer.offer_id,offer.observed_at]);
        const photosExpanded=expandedPhotos.has(photoPanelKey);
        const thumbnailIndex=thumbnailIndexes.get(photoPanelKey)??0;
        const thumbnail=photos[thumbnailIndex];
        const isPinned=pinned.some(o=>o.offer_id===offer.offer_id),identity=(offer as any).identity_evidence;
        const purchase=purchaseDestination(offer),qualification=comparisonAssessment(offer,cardId,clock,record,requestedPsaGrade);
        const versionConflict=qualification.reasons.includes("identity_conflict")||qualification.reasons.includes("title_names_other_printing");
        const wrongVersion=qualification.reasons.includes("target_mismatch");
        const cardMatch=versionConflict?"Card details conflict":wrongVersion?"Different card version":e.identityStatus==="exact_match"?"Catalog details match":"Card version needs checking";
        const topReason=versionConflict||wrongVersion?cardMatch:e.identityStatus==="exact_match"?"Catalog printing matches":
          e.catalogCoordinates?.status==="coordinates_match" || identity?.matched_fields?.includes("set_code")&&identity?.matched_fields?.includes("collector_number")?"Set and number match · printing unconfirmed":cardMatch;
        const issues=qualification.reasons;
        const shopperReason=status==="sold"?"Choose an available listing.":
          versionConflict||wrongVersion?"Choose a different printing.":
          issues.includes("certificate_conflict")?"Check the certificate against the slab.":
          issues.includes("multiple_cards")?"Check how many cards are included.":
          issues.includes("grade_mismatch")?"Choose a listing with your selected grade.":
          e.freshness==="expired"?"Recheck the current price.":
          issues.includes("printing_unverified")?topReason.startsWith("Set and number")?"Set and number match. Check the finish.":"Check the set and number on the card.":
          issues.includes("grade_unknown")?"Check the grade on the slab.":
          issues.includes("raw_condition_unknown")?"Inspect the seller’s condition photos.":
          issues.includes("quantity_unknown")?"Confirm the card quantity.":topReason;
        const sandbox=!!onSandboxQuote&&sourceReadAllowed(research,offer.source)&&status!=="excluded"&&bnsSandboxListingAllowed(offer,cardId,clock,record);
        const canQuote=sandbox&&bnsSandboxQuotable(offer,cardId,clock,record);
        const originalUrl=isEbay(offer.source)?purchase?.url:offer.url;
        const featured=decision?.recommendedOfferId===offer.offer_id;
        const recommended=featured&&decision?.kind==="recommendation";
        const canOpen=!!originalUrl&&!offer.synthetic&&mode!=="synthetic_fixture"&&offer.scope==="listing";
        return <article key={offer.offer_id} data-featured={featured||undefined} data-recommended={recommended||undefined} tabIndex={cardLayout?-1:undefined}
          ref={cardLayout?element=>{if(element)listingElements.current.set(offer.offer_id,element);else listingElements.current.delete(offer.offer_id);}:undefined} className={(cardLayout?s.offerCard:s.offer)+(selectedId===offer.offer_id?" "+s.selected:"")} aria-label={`${sourceName(offer.source)} listing ${offer.native_id}, ${e.seller.label}`}>
        {cardLayout?<><div className={s.cardContent}>
          <div className={s.offerImage}>
            {thumbnail?<button type="button" aria-label={`Review ${sourceName(offer.source)} listing ${offer.native_id}`} aria-expanded={photosExpanded} onClick={()=>setPhotoPanel(photoPanelKey,!photosExpanded)}>
              <img src={offer.source==="shopify"?thumbnail.url:photoDisplayUrl(thumbnail.url)} alt="" loading="lazy" referrerPolicy="no-referrer"
                onError={()=>setThumbnailIndexes(previous=>(previous.get(photoPanelKey)??0)===thumbnailIndex ?
                  new Map(previous).set(photoPanelKey,thumbnailIndex+1) : previous)}/>
            </button>:referenceArtwork?<div className={s.referenceFrame}>{referenceArtwork}</div>:<span>Image unavailable</span>}

          </div>
          <div className={s.cardCopy}>
            <span className={s.imageSource}>{featured&&<strong className={s.recommendedTag}>{recommended?"Recommended":"Inspect first"} · </strong>}{sourceName(offer.source)}{thumbnail?(offer.source==="shopify"?" · Merchant image":" · Listing photo"):referenceArtwork?" · Card reference":""}</span>
          <button type="button" className={s.listingTitleButton} aria-expanded={photosExpanded} onClick={()=>setPhotoPanel(photoPanelKey,!photosExpanded)}>{offer.title}</button>
          <p className={s.cardPrice}>{e.hasPrice?<><strong>{money(offer.price_minor,offer.currency)}</strong> <small>{offer.currency}</small></>:"Price unavailable"}</p>
          {feeEstimate(offer,showSnkrdunkFeeEstimate)}
          {canQuote&&offer===quoteGroups[0]?.offers[0]&&renderDeliveryPreview?.(offer)}
          <p className={s.cardGrade}>{gradeClaim(e)}{e.gradeKind==="slab"&&cert.label!=="Number not reported"&&` · ${certificateLabel(cert.label)}`}</p>
          <p className={versionConflict||wrongVersion?s.dangerText:s.muted}>{recommended?"Lower item price for the same printing and grade.":shopperReason}</p>
          {status==="sold"?<p className={s.dangerText}>{stockLabel(e)}</p>:e.freshness==="expired"&&<p title={when(offer.observed_at)}>{offer.source==="shopify"?"Last seen "+relativeTime(offer.observed_at,clock):"Price check expired"}</p>}
          </div>
        </div>
          <div className={s.cardActions}>
            {canQuote?<button type="button" disabled={busy} className={s.choose} aria-label={`${quoteAction} for ${sourceName(offer.source)} listing ${offer.native_id}`} onClick={()=>{if(!busy)onSandboxQuote?.(offer.offer_id);}}>{checkoutEnabled?quoteAction:"See delivered price"}</button>:
              shopifyChoice(offer,"Buying options",true)}
            {canQuote&&<small className={s.shippingPartner}>{checkoutEnabled?"Review the Buy&Ship delivery quote before ordering":"Cross-border delivery via Buy&Ship"}</small>}
            {canOpen&&<a href={originalUrl} target="_blank" rel={purchase?.affiliate?"sponsored noopener noreferrer":"noopener noreferrer"}>View listing ↗</a>}
            {purchase?.disclosure&&<small className={s.affiliateDisclosure}>{purchase.disclosure}</small>}
          </div>
        </>:<>
        <div className={s.sellerCell}>
          <div className={s.photoThumb}>
            {photos.length?<span>{photos.length} {photos.length===1?"photo":"photos"}</span>:<span>No photo<br/>shown</span>}
          </div>
          <div><button type="button" className={s.listingTitleButton} aria-expanded={photosExpanded}
            onClick={()=>setPhotoPanel(photoPanelKey,!photosExpanded)}>{offer.title}</button><strong className={s.sellerName}>{e.seller.label}</strong><span className={s.platform}>{sourceName(offer.source)}{listingRef(offer)?` · ${listingRef(offer)}`:""}</span></div>
        </div>
        <div className={s.price}>
          <strong>{e.hasPrice?money(offer.price_minor,offer.currency):"Price unavailable"}</strong>
          <span>{offer.currency||"Unknown currency"} · item price</span>
          {feeEstimate(offer,showSnkrdunkFeeEstimate)}
          {(()=>{const p=cert.blocked?null:positions?.get(offer);if(!p)return null;const check=p.tone==="caution"||p.tone==="warning";return <span className={p.tone==="good"?s.lowest:check?s.caution:s.muted} role={check?"note":undefined}>{p.text}</span>;})()}
          {(()=>{const m=likely.byId.get(offer.offer_id);if(!m)return null;return <>
            {m.rank!=null&&<span className={m.lowest?s.likelyLowest:s.muted}>{m.lowest?`Lowest of ${likelySize(m.group)} likely matches`:`#${m.rank} of ${likelySize(m.group)} likely matches by price`} · not verified</span>}
            {m.cautions.length>0&&<span className={s.caution} role="note">Check before buying: {m.cautions.join("; ")}</span>}
          </>;})()}
        </div>
        <div className={s.evidenceCell}>
          <strong>{gradeClaim(e)}</strong>
          {(e.gradeKind!=="raw"||cert.label!=="Number not reported")&&<span className={cert.blocked?s.danger:cert.matched?s.matched:s.warning}>{certificateLabel(cert.label)}</span>}
          <span className={wrongVersion||versionConflict?s.dangerText:e.identityStatus==="exact_match"?s.matchText:s.muted}>{cardMatch}</span>
          {qualification.reasons.includes("grade_mismatch")&&<span className={s.dangerText}>Different grade than requested</span>}
        </div>
        <div className={s.stockCell}>
          <strong className={e.availability==="sold_out"?s.dangerText:undefined}>{stockLabel(e)}</strong>
          <span title={when(offer.observed_at)}>{e.freshness==="current"?`Checked ${relativeTime(offer.observed_at,clock)}`:e.freshness==="expired"?(offer.source==="shopify"?`Checked ${relativeTime(offer.observed_at,clock)} · recheck price`:"Price check expired"):"Check time unknown"}</span>
        </div>
        <div className={s.actions}>
          {(filteredMarkets?canCompareDetails(offer):status==="available"&&!isEbay(offer.source))&&<button type="button" aria-pressed={isPinned} disabled={!isPinned&&!mayPin(offer)} onClick={()=>togglePin(offer.offer_id)}>{isPinned?(filteredMarkets?"Remove from comparison":"Unpin"):(filteredMarkets?"Compare details":"Pin to compare")}</button>}
          {listingActions(offer)}
        </div>
        <ul className={s.why} role="list" aria-label="Why this price">{priceTags(offer,{clock,certificate:cert,photos:{shown:photos.length,hidden:!photoAccess&&!!e.listingPhotos?.length},targetCardId:cardId,reasons:qualification.reasons}).map((t:{kind:string;tone:string;text:string})=><li key={t.kind} className={t.tone==="good"?s.matched:t.tone==="danger"?s.danger:t.tone==="warning"?s.warning:undefined}>{t.text}</li>)}</ul>
        </>}
        <details key={photoPanelKey} open={photosExpanded} className={s.details} onToggle={event=>{
          if(event.target===event.currentTarget)setPhotoPanel(photoPanelKey,event.currentTarget.open);
        }}><summary>{cardLayout?"Details":"Listing details & photos"}{photos.length?` · ${photos.length} ${photos.length===1?"photo":"photos"}`:""}</summary>
        <div className={s.detailsBody}>
          {!cardLayout&&<p className={s.listingTitle}>{offer.title}</p>}
          {cardLayout&&<><p><strong>{e.seller.label}</strong>{listingRef(offer)&&` · ${listingRef(offer)}`}</p><p>{stockLabel(e)} · {e.lotQuantity===null?"Quantity unknown":e.lotLabel}</p></>}
          <p className={s.reputation}>{summary?.lines.length&&summary.completedTransactions!==null?`${summary.completedTransactions} completed transactions reported by the platform`:e.seller.reputationLabel}</p>
          {printingLabel(e)&&<p>Catalog version {printingLabel(e)}</p>}
          {qualification.labels.length>0&&!cardLayout&&<div className={s.qualification}><strong>{!cardLayout&&likely.byId.get(offer.offer_id)?.rank!=null?"Why this listing is only a likely match":"Listing checks"}</strong><ul>{qualification.labels.map((label:string)=><li key={label}>{label}</li>)}</ul><p>{group.comparisonNote}</p></div>}
          {offer.source==="shopify"&&(onShopifyProduct||onShopifyDetail)&&<div className={s.detailActions}>
            {onShopifyDetail&&<button type="button" disabled={busy||e.freshness!=="current"&&e.freshness!=="expired"} onClick={()=>onShopifyDetail(offer)}>{e.freshness==="expired"?"Recheck price & photos":"Check listing & photos"}</button>}
            {onShopifyProduct&&<button type="button" disabled={busy||e.freshness!=="current"} onClick={()=>onShopifyProduct(offer)}>Find other stores</button>}
          </div>}
          {photos.length>0?photosExpanded && <div className={s.gallery}>{photos.map((photo:any,i:number)=><figure key={photo.url}><InlineListingPhoto src={offer.source==="shopify"?photo.url:photoDisplayUrl(photo.url)} alt={`Listing ${offer.native_id} image ${i+1}; physical-copy connection unverified`}/><figcaption>{offer.source==="shopify"?"Merchant image · copy unconfirmed":"Listing image"} {i+1} · {when(photo.observed_at)}</figcaption></figure>)}</div>:<p>{!photoAccess&&e.listingPhotos?.length?"Seller photos are hidden until their display permission is confirmed.":"No photos of this offered copy were extracted."} Catalog artwork is not physical-copy evidence.</p>}
          {photos.length>0&&<p>{offer.source==="shopify"?"Merchant product/variant images. These may be representative; their connection to the exact physical copy is unconfirmed.":"These images were attached to the listing. Confirm they show the offered copy and its slab label."}</p>}{photosExpanded&&photoAccess&&!!offer.shopify_catalog?.product_images.length&&<section aria-label="Shared catalog product images"><strong>Shared catalog product images</strong><p>These belong to the catalog product. The seller and physical-copy connection is unconfirmed; they are not additional photos of this variant.</p><div className={s.gallery}>{offer.shopify_catalog.product_images.map((url,i)=><figure key={url}><InlineListingPhoto src={url} alt={`Catalog product reference ${i+1}; merchant and exact-copy association unconfirmed`}/><figcaption>Catalog reference · seller/copy unconfirmed</figcaption></figure>)}</div></section>}{offer.shopify_catalog&&<p className={s.alert}>{offer.shopify_catalog.stock_photo_disclosed?"Merchant discloses stock photos. ":"Actual-copy photo not confirmed. "}{offer.shopify_catalog.certificate_varies?"Merchant says certificate numbers may vary. ":""}Certificate and card authenticity still need checking.</p>}
          <dl className={s.facts}><div><dt>Stock at last check</dt><dd>{e.availabilityLabel}</dd></div>{platformProductLabel(e)&&<div><dt>Platform product reference</dt><dd>{platformProductLabel(e)}. Product-page fields are discovery evidence. Language, finish, edition and the physical copy still need checking.</dd></div>}{e.catalogCoordinates&&<div><dt>Card details compared</dt><dd>{coordinateLabel(e)}. Not established by this platform product reference: {e.catalogCoordinates.missing_fields.join(", ").replaceAll("_"," ")}. This does not verify the listing printing, grade or physical copy.</dd></div>}{summary&&<div><dt>Seller information from SNKRDUNK</dt><dd>{summary.lines.join(" · ")||"Seller statistics could not be read"}. {!e.seller.identityKey&&"The platform did not share a seller ID. Multiple listings may be from the same seller. "}Reporting period and denominator are not supplied. Platform account checks do not establish card authenticity or identify the seller to Pot. Observed {when(summary.observedAt)} · {summary.evidenceRef}</dd></div>}<div><dt>Grade claim</dt><dd>{evidenceName[e.gradeEvidence]||e.gradeEvidence}{e.sellerCondition?` · ${e.sellerCondition}`:""}</dd></div><div><dt>Card match</dt><dd>{e.identityLabel}{identity?.matched_fields?.length?` · ${identity.matched_fields.join(", ").replaceAll("_"," ")}`:""}{identity?.missing_fields?.length?` · missing: ${identity.missing_fields.join(", ").replaceAll("_"," ")}`:""}{identity?.conflicting_fields?.length?` · conflicts: ${identity.conflicting_fields.join(", ").replaceAll("_"," ")}`:""}</dd></div><div><dt>Certificate</dt><dd>{cert.label}{record?.certificate_number?` · checked #${record.certificate_number}`:e.certificateNumberClaim?` · claimed #${e.certificateNumberClaim}`:""}</dd></div><div><dt>Physical copy</dt><dd>Authenticity not verified. Record matching and photos do not authenticate the card or slab.</dd></div><div><dt>Protection / returns</dt><dd>Not established by this research. Check the listing and the buying service’s terms.</dd></div></dl>
          {e.reviewRequired&&<p className={s.alert}>{e.reviewReasons.map((reason:string)=>reason.replaceAll("_"," ")).join("; ")||e.reviewLabel}</p>}
          <div className={s.detailActions}>{offer.synthetic?<span>Synthetic example · external links and certificate lookup disabled</span>:<>{purchase ?<><a href={purchase.url} target="_blank" rel={purchase.affiliate?"sponsored noopener noreferrer":"noopener noreferrer"}>View on eBay ↗</a>{purchase.disclosure&&<small className={s.affiliateDisclosure}>{purchase.disclosure}</small>}</> : null}{(!purchase || purchase.url!==offer.url)&&<a href={offer.url} target="_blank" rel="noopener noreferrer">Open original listing ↗</a>}{e.seller.profileUrl&&<a href={e.seller.profileUrl} target="_blank" rel="noopener noreferrer">Seller profile ↗</a>}{onReadCertificate&&offer.source!=="shopify"&&offer.grade.company==="PSA"&&<button type="button" disabled={busy||e.freshness!=="current"} onClick={()=>onReadCertificate(offer)}>Read number from listing photos</button>}{onCertificate&&offer.source!=="shopify"&&offer.grade.company==="PSA"&&<button type="button" disabled={busy} onClick={()=>onCertificate(offer)}>Check certificate record</button>}</>}</div>
          {cardLayout&&<div className={s.detailActions}>
            {canCompareDetails(offer)&&<button type="button" aria-pressed={isPinned} disabled={!isPinned&&!mayPin(offer)} onClick={()=>togglePin(offer.offer_id)}>{isPinned?"Remove from comparison":"Compare details"}</button>}
            {!canQuote&&listingActions(offer)}

          </div>}
          {record&&<p>{record.message} Checked {when(record.checked_at)}{record.cached?" · cached":""}. {!e.certificateNumberClaim?"Number entered manually; its connection to this listing is unconfirmed.":""}</p>}
          <details className={s.provenance}><summary>Source and metric details</summary><p>Listing observed {when(offer.observed_at)} · {offer.evidence_ref||"Source reference unavailable"}{e.sourceStatusText?` · source status: ${e.sourceStatusText}`:""}</p>{e.seller.reported&&<p>Seller {offer.seller?.id||e.seller.label} reported {when(e.seller.observedAt)} · {e.seller.evidenceRef}</p>}{e.seller.reputationObservedAt&&<p>Seller metrics reported {when(e.seller.reputationObservedAt)} · {e.seller.reputationEvidenceRef}. Different platform scales are not a shared trust score. Metric period and denominator are not established unless reported by the source.</p>}{identity&&<p>Identity evidence: {identity.evidence_ref} · {identity.basis}. Matches describe reported catalog fields, not physical authentication.</p>}{photos.map((photo:any)=><p key={photo.url}>Photo source: {photo.evidence_ref} · {photo.listing_url}</p>)}</details>
        </div></details>
      </article>;})}
    </section>;}
  const released=shopifyReleased&&shopifyReleased.count>0?shopifyReleased:null,readAgain=onShopifyReadAgain&&<button type="button" disabled={busy||shopifyPending} onClick={onShopifyReadAgain}>{shopifyPending?"Checking Shopify…":"Refresh Shopify"}</button>;
  // A pending read holds the block's last height too, so a recheck never collapses it.
  const holding=!!released||shopifyPending&&shopHeight.current>0;
  const firstOtherSection=!quoteGroups.length&&restGroups.length?statusOf(restGroups[0].offers[0]):null;
  const showOtherListings=otherGroups.length>0&&<button type="button" onClick={()=>{const target=otherListings.current;if(target){target.scrollIntoView({block:"start",behavior:"auto"});target.focus({preventScroll:true});}}}>Show other listings</button>;
  const shopifySection=(shopGroups.length>0||asideShopRows>0||holding)&&<section ref={shopBlock} tabIndex={-1} className={s.section+" "+s.channelBlock+(holding&&shopHeight.current>0?" "+s.held:"")} aria-label="Shopify stores listings" aria-busy={shopifyPending||undefined} style={holding&&shopHeight.current?{minHeight:shopHeight.current}:undefined}>
    {!cardLayout&&<h3 className={s.sectionTitle}>Shopify stores {shopRows>0&&<span>{shopRows} {shopRows===1?"listing":"listings"}{shopCoverage.reportedStores>0&&` · ${shopCoverage.reportedStores} ${shopCoverage.reportedStores===1?"store":"stores"}`}</span>}</h3>}
    {asideShopRows>0&&<p className={s.scopeNote}>{asideShopRows} {asideShopRows===1?"listing states":"listings state"} no grade and {asideShopRows===1?"is":"are"} under Grade not stated below.</p>}{sectionOrder.map(status=>{const inSection=shopGroups.filter(g=>statusOf(g.offers[0])===status);return inSection.length>0&&<section className={cardLayout?s.offerCardSection:s.section} key={status} aria-label={`Shopify stores · ${sectionName[status]}`}>{(!cardLayout||status!=="review")&&<h4>{sectionName[status]} · {inSection.reduce((n,g)=>n+g.offers.length,0)}</h4>}{inSection.map(renderGroup)}</section>;})}
    {shopRows>0&&<details className={s.coverage}><summary>What Shopify shared</summary><p>{shopCoverage.listings} listings · {shopCoverage.reportedStores} reported stores · {shopCoverage.currentAvailable} available when checked.</p><p>{shopCoverage.variantImages} with variant images · {shopCoverage.sharedImagesOnly} with shared reference images only · {shopCoverage.missingImages} without images.</p><p>{shopCoverage.gradeClaims} with slab grade claims · {shopCoverage.certificateNumberClaims} with certificate number claims · {shopCoverage.quantityClaims} with explicit quantity claims.</p><p>{shopCoverage.identityConflicts} with identity conflicts · {shopCoverage.needsReview} need evidence review · {shopCoverage.coordinateClaims} with matching title coordinates · {shopCoverage.exactPrinting} exact printings verified · {shopCoverage.multiStoreCandidateGroups} candidate groups with multiple stores.</p><p>Matching title coordinates are language, set and card number only. Finish, edition and the physical copy remain unverified. Store counts are not trust scores; candidate groups are not best-price recommendations.</p></details>}
    {!released&&shopifyPending&&!shopRows&&<div className={s.released} role="status"><p>Checking Shopify listings…</p>{showOtherListings}</div>}
    {released&&<div className={s.released} role="status">
      <p>{shopifyPending?"Checking Shopify listings…":releaseMessage[released.reason]}</p>
      {readAgain}{showOtherListings}
      {!shopRows&&!shopHeight.current&&Array.from({length:Math.min(released.count,20)},(_,i)=><div key={i} className={s.placeholderRow} aria-hidden="true"/>)}
    </div>}
  </section>;
  const qualitySummary=<section className={s.qualitySummary} aria-label="Comparison quality">
      <p><strong>{counts.available? `${counts.available} comparable`:"No comparable prices yet"}</strong>{counts.review>0&&` · ${counts.review} to check`}{counts.excluded>0&&` · ${counts.excluded} excluded`}{counts.sold>0&&` · ${counts.sold} sold or unavailable`}</p>
      {!cardLayout&&likely.groups.filter(g=>!(gradeAsked&&g.gradeLabel==="No grade stated")).map(g=><div key={g.key} className={s.likelySummary}>
        <p><strong>Likely the same card, not verified:</strong> {g.count} listings ({g.gradeLabel}) from {money(g.minimum_minor,g.currency)} to {money(g.maximum_minor,g.currency)}.{g.cautioned>0&&` ${g.cautioned} left out with a warning.`} They match this card’s number; language, finish and edition are not confirmed.</p>
        <ol aria-label={`Likely matches by price, ${g.gradeLabel}, ${g.currency}`}>{g.offer_ids.map(id=>{const o=likelyRow(id);return o?<li key={id}><strong>{money(o.price_minor,o.currency)}</strong> · {offerEvidence(o,clock).seller.label}{listingRef(o)?<> <span className={s.muted}>{listingRef(o)}</span></>:null}</li>:null;})}</ol>
      </div>)}
      {counts.review>0&&!cardLayout&&<p>{likely.groups.length?"Prices for likely matches are ranked within their own group. Check the card details before comparing them.":"Listings that need checking are shown without a price rank."}</p>}
      {requestedPsaGrade&&<p>Looking for PSA {requestedPsaGrade} · seller claims shown separately</p>}
      {section==="available"&&counts.review>0&&<button type="button" onClick={()=>setSection("review")}>Show listings that need checking</button>}
      {section==="available"&&counts.excluded>0&&<button type="button" onClick={()=>setSection("excluded")}>Show excluded listings</button>}
      {section!=="all"&&section!=="available"&&<button type="button" onClick={()=>setSection("available")}>Show comparable listings</button>}
    </section>;
  const filterOptions=<details className={s.filters}><summary>Filter &amp; sort <span>{sectionName[section]}{!filteredMarkets && ` · ${source==="all"?"All platforms":sourceName(source)}`} · {sort==="price"?"Lowest comparable price":"Default order"}</span></summary><div className={s.controls}>{controls}<label>Show<select aria-label="Offer status filter" value={section} onChange={e=>setSection(e.target.value as Section)}><option value="all">All listings ({all.length})</option>{sectionOrder.map(key=><option key={key} value={key}>{sectionName[key]} ({counts[key]})</option>)}</select></label>{!filteredMarkets&&<label>Marketplace<select aria-label="Marketplace filter" value={source} onChange={e=>setSource(e.target.value)}><option value="all">All platforms</option>{sources.map(v=><option key={v} value={v}>{sourceName(v)}</option>)}</select></label>}<label>Order<select aria-label="Offer sort order" value={sort} onChange={e=>setSort(e.target.value)}><option value="source">Default order</option><option value="price">Lowest comparable price</option></select></label></div></details>;
  return <section className={s.board+(cardLayout?" "+s.cardBoard:"")} aria-label="Seller offer comparison">
    {decision&&<section className={s.decision} aria-label="Marketplace price comparison">
      <h3>{decision.title}</h3>
      <p>{decision.reason}</p>
      {decision.rows.length>0&&<ul className={s.decisionRows}>{decision.rows.map(row=>
        <li key={row.offerId}><button type="button" className={s.marketRow} data-featured={row.offerId===decision.recommendedOfferId||undefined}
          onClick={()=>goToListing(row.offerId)}>
          <span className={s.marketSource}>{row.source}<small>{row.label}</small></span>
          <strong>{row.price??"Price unavailable"}{row.price&&row.currency&&<small className={s.priceCode}> {row.currency}</small>}</strong><span aria-hidden="true">{row.offerId===decision.recommendedOfferId?"Review offer ↓":"↓"}</span><span className={s.srOnly}>Show listing</span>
        </button></li>)}</ul>}
    </section>}
    {cardLayout&&ebayComparisonSlotRef&&<div ref={ebayComparisonSlotRef} className={s.independentComparison}/>}
    <div className={decision?s.priceScope:s.toolbar}>{!decision&&<strong>Item prices</strong>}<span>{showSnkrdunkFeeEstimate?"SNKRDUNK estimates include a 3.5% fee. Shipping and taxes are separate.":decision?"Item prices exclude shipping, taxes and fees.":"Shipping, taxes and fees are separate."}</span></div>
    {returnedShopify>0&&(!cardLayout||hiddenShopify>0)&&<div className={s.sourceShortcut}>
      <section aria-label="Shopify listing visibility" role="status">
        <strong>{returnedShopify} Shopify {returnedShopify===1?"listing":"listings"}</strong>
        {hiddenShopify>0&&<p>{shopRows} shown · {hiddenShopify} hidden by filters</p>}
      </section>
      <button type="button" onClick={showShopifyListings}>Show Shopify listings</button>
    </div>}
    {!cardLayout&&qualitySummary}
    {!cardLayout&&filterOptions}
    {coverage.conflictingListings>0&&<p className={s.alert}>{coverage.conflictingListings} {coverage.conflictingListings===1?"listing has":"listings have"} conflicting details. Check the original listing.</p>}
    {selectionHidden&&<p className={s.alert} role="status">Your selected {sourceName(selected!.source)} listing #{selected!.native_id} is hidden by these filters.</p>}
    {pinned.length>0&&<section className={s.pinned} aria-label="Pinned offer comparison"><header><h3>Compare {pinned.length}/2 offers</h3><button type="button" onClick={()=>setPins([])}>Clear pins</button></header><p>{filteredMarkets?"Compare the seller’s details, then choose an eligible offer for a quote.":"Pinning changes this view only. It does not select an offer for a quote."}</p>{pinned.length===1?<p>Choose one more listing to compare the seller details.</p>:<><p className={s.compareNote}>{sameCohort(pinned)?"Same recorded printing, grade, currency and quantity. Certificate and seller evidence remain separate.":"Each seller’s original price and currency are shown. Check the printing, grade and number of cards before comparing prices."}</p><div className={s.tableScroll}><table><thead><tr><th scope="col">Compare</th>{pinned.map(o=><th scope="col" key={o.offer_id}>{offerEvidence(o,clock).seller.label}<small>{sourceName(o.source)} · #{o.native_id}</small><strong>{money(o.price_minor,o.currency)}</strong>{feeEstimate(o,showSnkrdunkFeeEstimate)}</th>)}</tr></thead><tbody>{[
      ["Grade",(o:Offer)=>shortGrade(offerEvidence(o,clock))+" · seller claim"],
      ["Card match",(o:Offer)=>offerEvidence(o,clock).identityLabel],
      ["Cards in listing",(o:Offer)=>o.listing_quantity==null?"Seller did not specify":String(o.listing_quantity)],
      ["Item currency",(o:Offer)=>o.currency||"Unreported"],
      ["Certificate",(o:Offer)=>certState(o,certificateResults[o.offer_id],clock).label],
      ["Seller record",(o:Offer)=>{const v=sellerSummaryView(o);return v?.lines.length?v.lines.join(" · ")+(!offerEvidence(o,clock).seller.identityKey?" · seller ID not disclosed":""):offerEvidence(o,clock).seller.reputationLabel;}],
      ["Availability",(o:Offer)=>offerEvidence(o,clock).availabilityLabel],
      ["Photos",(o:Offer)=>`${offerEvidence(o,clock).listingPhotos?.length||0} listing ${offerEvidence(o,clock).listingPhotos?.length===1?"photo":"photos"}`],
      ["Checked",(o:Offer)=>when(o.observed_at)],
    ].map(([label,value])=><tr key={String(label)}><th scope="row">{String(label)}</th>{pinned.map(o=><td key={o.offer_id}>{(value as (o:Offer)=>string)(o)}</td>)}</tr>)}<tr><th scope="row">Quote choice</th>{pinned.map(o=><td key={o.offer_id}>{listingActions(o)}</td>)}</tr></tbody></table></div></>}</section>}
    {quoteGroups.length>0&&<section ref={otherListings} tabIndex={-1} className={s.offerCardSection} aria-label="Listings with delivery quotes">
      <h3 className={s.sectionTitle}>Available for a delivery quote</h3>{quoteGroups.map(renderGroup)}
    </section>}
    {shopifyFirst&&shopifySection}
    {sectionOrder.map(status=>{const inSection=restGroups.filter(g=>statusOf(g.offers[0])===status);return inSection.length>0&&<section ref={status===firstOtherSection?otherListings:undefined} tabIndex={status===firstOtherSection?-1:undefined} className={cardLayout?s.offerCardSection:s.section} key={status} aria-label={sectionName[status]}>{(!cardLayout||status!=="review")&&<h3 className={s.sectionTitle}>{sectionName[status]} <span>{inSection.reduce((n,g)=>n+g.offers.length,0)}</span></h3>}{inSection.map(renderGroup)}</section>;})}
    {!shopifyFirst&&shopifySection}
    {groups.length>0&&asideRows>0&&!groups.some(g=>g.offers.some(o=>statusOf(o)!=="excluded"))&&<p className={s.empty}>No PSA {requestedPsaGrade} claims in this view.</p>}
    {!groups.length&&!released&&<p className={s.empty}>{asideRows?`No PSA ${requestedPsaGrade} claims in this view.`:all.length||returnedShopify?"No listings match these filters. Change your filters to see more listings.":cardLayout?"No listings to show. Open Market checks for each marketplace’s result.":"No listings to show yet. Check the sources above for updates."}</p>}
    {asideRows>0&&<details className={s.gradeAside} aria-label="Listings with no grade stated" open={asideOpenedFor.current===cardId||undefined}><summary>Grade not stated · {asideRows} {asideRows===1?"listing":"listings"}</summary><p>You asked for PSA {requestedPsaGrade}. These listings don’t state a grade and many are ungraded cards, so their prices are not PSA {requestedPsaGrade} prices.</p>{asideGroups.map(renderGroup)}</details>}
    {cardLayout&&filterOptions}
    <details className={s.about}><summary>About these prices</summary><div className={s.detailsBody}>
    {cardLayout&&qualitySummary}

    <p>Prices are set by sellers. Shipping, taxes and buying service fees come separately.</p>
    <details className={s.details}><summary>How grades and certificate checks affect comparison</summary><div className={s.detailsBody}><p>Pot ranks single cards together when the card version, language, grade, label and currency match. PSA 10, PSA 9, BGS 10 and raw cards belong to separate groups; their scores are not interchangeable.</p><p>A seller grade claim stays a claim. A PSA lookup checks an existing certificate record, not the current condition or authenticity of the physical card or slab. Matching only the grade does not match the card identity. Missing, expired and mismatched evidence stays visible.</p></div></details>
    {channelCoverage&&<aside className={s.coverage} aria-label="Cross-channel search coverage">{channelCoverage.invalid?<strong>Channel coverage could not be verified</strong>:<><strong>{channelCoverage.synthetic?"OFFLINE EXAMPLE · ":""}{channelCoverage.requested} channels requested · {channelCoverage.completed} completed · {channelCoverage.withListings} channels returned listings</strong><span>{channelCoverage.incomplete>0?`${channelCoverage.incomplete} channels are incomplete. Missing results do not mean no listings exist.`:"Connected-source sample only; this is not an exhaustive web search."}</span><div className={s.connections}>{channelCoverage.rows.map((r:any)=><div key={r.source}><strong>{r.label}</strong><span>{r.method} · {r.state} · {r.listings} listings{r.duration_ms!==null?` · ${(r.duration_ms/1000).toFixed(1)}s`:""}</span><p>{r.message}</p></div>)}</div></>}</aside>}
    {!!research?.marketplace_connections?.length&&<aside className={s.connections} aria-label="Marketplace connections">{research.marketplace_connections.map(connection=><div key={connection.source}><strong>{connection.source==="ebay_us"?"eBay official API (Browse)":"Fanatics Collect"}</strong><span>{connectionLabel[connection.status]}</span><p>{connection.message}</p></div>)}</aside>}
    <div className={s.coverage} aria-label="Returned listing coverage"><strong>{coverage.listings} listings · {coverage.reportedSellerIdentities} reported sellers · {coverage.platforms} {coverage.platforms===1?"platform":"platforms"}</strong><span>Returned sample only{research?.coverage?.search_limit_per_source?` · search requests up to ${research.coverage.search_limit_per_source} results per source`:""}. {coverage.listingsWithoutSellerIdentity>0?`${coverage.listingsWithoutSellerIdentity} listings lack a stable seller ID.`:""}</span>{research&&<span>Checked {when(research.checked_at)}. {research.platforms.filter(p=>!["researched","ok","success","synthetic_fixture"].includes(p.status)).length>0?"Some sources are incomplete; review source status below.":"This is not a whole-market search."}</span>}</div>
    <p className={s.marketNote}>These figures compare seller asking prices. Recent completed sales, when available, appear separately.</p>
    <p className={s.nextStage}><strong>Quotes after you choose</strong> Compare supported quotes only for the same listing, option, quantity, destination and service scope. Purchase-only quotes and delivered totals are different. No order or payment is created here.</p>
    {about}
    </div></details>
  </section>;
}
