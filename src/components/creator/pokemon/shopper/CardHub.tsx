"use client";
import {useEffect,useState,type ReactNode} from "react";
import {ArrowLeft,ArrowUpRight,Bookmark,BookmarkCheck,ChevronDown,ChevronUp,MapPin,RefreshCw} from "lucide-react";
import type {Offer,Research} from "@/lib/pokemon/commerceTypes";
import type {PsaVerification} from "../live/PsaCertificate";
import s from "./CardHub.module.css";
const {cardHubOffers,hubHeadline,hubBuyLine,unquotedReason}=require("@/lib/pokemon/cardHubOffers.cjs");
const {purchaseDestination}=require("@/lib/pokemon/purchaseLink.cjs");
const {photosAllowed}=require("@/lib/pokemon/sourceReadiness.cjs");
const {offerEvidence}=require("@/lib/pokemon/offerEvidence.cjs");
const {disclosures}=require("@/lib/pokemon/shopifyBuying.cjs");

type Money={minor:number;currency:string;label:string};
type Row={id:string;offer:Offer;section:string;platform:string;seller:string;price:Money|null;estimate:(Money&{note:string;siteNote:string})|null;
  match:{tone:"ok"|"check"|"other";text:string;said:string[]};reasons:string[];labels:string[];details:string[];route:{kind:"forwarder"|"store"|"link";label:string};
  fresh:{label:string;stale:boolean};overBudget:boolean;farBelow?:{text:string};doubt?:string};
type Budget={minor:number;currency:string}|null;
type RouteKind=Row["route"]["kind"];

export type CardHubProps={
  identity:ReactNode;
  // known: every offer Pot has for the card, also those outside the filters, so an open one stays open.
  offers:Offer[];known?:Offer[];research?:Research|null;cardId:string;clock:number;
  certificateResults?:Record<string,PsaVerification>;requestedPsaGrade:string;
  gradeLabel:string;shipToLabel:string;budget:Budget;budgetLabel:string;
  watching:boolean;onWatch?:()=>void;onEditTerms?:()=>void;
  // A Watch or un-Watch is being saved: the button says so instead of only dimming.
  watchPending?:boolean;
  // The action the last click asked for. The list confirms it before the save task ends; from then the button shows
  // the result, not the opposite action (it read "Removing…" while adding, walkthrough 2026-12-09).
  watchIntent?:"add"|"remove";
  filterHidden?:number;onShowAll?:()=>void;
  history?:ReactNode;filters?:ReactNode;marketChecks?:ReactNode;notices?:ReactNode;
  // Where other checks put their own summary in the list, under the headline: eBay US title matches, which are not hub
  // rows. Live walkthrough (2026-12-09): eBay sat in its own panel under the list, out of sight of the offer count.
  summarySlot?:(element:HTMLDivElement|null)=>void;
  quotable:(offer:Offer)=>boolean;storeCheckout:boolean;
  onQuote?:(offerId:string)=>void;
  // For a Shopify listing the store may not ship to the shopper: asks Pot to prepare a Buy&Ship request for it. The
  // panel is that request, shown in the open offer and nowhere else; null while there is nothing to show for this
  // listing, so the button to ask is there again (after Cancel, or a read the page let go).
  onAskForwarder?:(offer:Offer)=>void;forwarderPanel?:(offer:Offer,asked:boolean)=>ReactNode;
  // The saved Shopify listing, folded above the list. An open offer never shows it.
  savedChoice?:ReactNode;
  // Opened to review that listing: its panel starts open.
  savedOpen?:boolean;
  // Platforms asked for whose check gave no answer, by name: an empty list says so.
  unchecked?:string[];
  deliveryPreview?:(offer:Offer)=>ReactNode;
  busy:boolean;recheckRequired?:boolean;onRefresh?:()=>void;
  // Called with the list once a check settles, so the Watchlist can keep the last price seen.
  onListed?:(list:{exact:Row[];check:Row[]})=>void;
  // Called when the shopper leaves to buy on the listing's own site, so Orders can ask whether they bought it.
  onOutside?:(offer:Offer,platform:string,url:string)=>void;
  // Called when an offer opens (with what closes it, as All offers does) and when the list shows again (null): the
  // browser's Back takes the same step.
  onOpenOffer?:(close:(()=>void)|null)=>void;
  // The exact-price step for a forwarder offer once it has started; exact: it shows the delivered total, so the estimate steps aside.
  quotePanel?:(offer:Offer,back:()=>void)=>{node:ReactNode;exact:boolean}|null;
};

const ROUTE_TEXT:Record<RouteKind,{title:string;note:(row:Row,shipTo:string)=>string}>={
  forwarder:{title:"Buy&Ship buys it for you",note:row=>`Buy&Ship buys from ${row.platform} and ships to you.`},
  store:{title:"Check out on the store ↗",// Pot asks Shopify for stores that ship to the United States (shopifyCatalogServer.cjs), wherever the shopper is.
    note:(_row,shipTo)=>`Opens the store’s own checkout with one of this item. ${shipTo.startsWith("United States")?"Check there that it ships to you.":`Check there that it ships to ${shipTo}: Pot only looks for stores that ship to the United States.`}`},
  link:{title:"Buy on the listing’s site ↗",note:row=>`You finish on ${row.platform}. Pot can’t see orders placed there.`},
};

function listingLink(offer:Offer){
  const ebay=purchaseDestination(offer);
  if(ebay)return {url:ebay.url as string,disclosure:ebay.disclosure as string|null};
  return /^https:\/\//.test(offer.url||"")?{url:offer.url,disclosure:null}:null;
}

// The store's checkout link for this listing. Shopify gave it with the listing and Pot checked it is for this variant,
// one unit (shopifyCatalog.cjs merchantCheckoutUrl). Like the listing's own link it opens at any time: the store shows
// its current price and stock before the shopper pays.
const storeLink=(offer:Offer)=>offer.source==="shopify"&&offer.shopify_catalog?.checkout_url||null;
const isShopify=(row:Row)=>row.offer.source==="shopify";

// A set-aside or sold listing is never offered to buy through Pot (cardHubOffers.cjs buyRoute); its listing stays one tap away.
const setAside=(row:Row)=>row.section==="excluded"||row.section==="sold";
// A sold row is the asked card; any other set-aside row doesn't fit the search, for the reason shown above.
const isCopy=(row:Row)=>row.section==="excluded"&&row.reasons.includes("not_original");
const asideNote=(row:Row)=>isCopy(row)?`Pot won’t open its checkout or ask Buy&Ship for it. It opens on ${row.platform}.`:row.section==="sold"?`It’s sold or unavailable. It opens on ${row.platform}.`:`It doesn’t fit your search, for the reason above. It opens on ${row.platform}.`;

function routesFor(row:Row,{quotable,storeCheckout}:{quotable:boolean;storeCheckout:boolean}):RouteKind[]{
  const list:RouteKind[]=[];
  if(quotable&&!setAside(row))list.push("forwarder");
  if(row.route.kind==="store"&&storeCheckout&&storeLink(row.offer))list.push("store");
  // The listing itself is always linked under the title, so beside a store checkout it is no second way to buy.
  if(listingLink(row.offer)&&!list.includes("store"))list.push("link");
  return list;
}

function OfferRow({row,onOpen,accent}:{row:Row;onOpen:()=>void;accent?:boolean}){
  return <li><button type="button" className={s.row} onClick={onOpen} aria-label={`${row.platform} offer, ${row.estimate?.label||row.price?.label||"price not reported"}. Open details`}>
    <span className={s.rowTop}>
      <span className={s.rowWho}>
        <span className={s.platform}>{row.platform}</span>
        <span className={s.seller}>{row.seller}</span>
      </span>
      <span className={s.rowPrice}>
        <strong className={accent?s.best:undefined}>{row.estimate?`~${row.estimate.label}`:row.price?.label||"Price not reported"}</strong>
        {row.estimate&&row.price&&<small>with 3.5% fee · {row.price.label} item</small>}
      </span>
    </span>
    <span className={s.match} data-tone={row.match.tone}>{row.match.text}</span>
    {row.farBelow&&<span className={s.match} data-tone="check">{row.farBelow.text}</span>}
    {row.doubt&&<span className={s.match} data-tone="check">{row.doubt}</span>}
    <span className={s.rowFoot}>
      <span className={s.route} data-kind={row.route.kind}>{row.route.label}</span>
      {row.overBudget&&<span className={s.over}>Over budget</span>}
      <span className={s.fresh} data-stale={row.fresh.stale}>{row.fresh.label}{row.fresh.stale?" · recheck":""}</span>
    </span>
  </button></li>;
}

function OfferDetail({row,research,clock,quotable,storeCheckout,onBack,onQuote,onAskForwarder,forwarderPanel,onOutside,quotePanel,deliveryPreview,busy,shipToLabel,onEditTerms}:{
  row:Row;research?:Research|null;clock:number;quotable:boolean;storeCheckout:boolean;onBack:()=>void;
  onQuote?:(id:string)=>void;onAskForwarder?:(offer:Offer)=>void;forwarderPanel?:(offer:Offer,asked:boolean)=>ReactNode;onOutside?:(offer:Offer,platform:string,url:string)=>void;quotePanel?:CardHubProps["quotePanel"];deliveryPreview?:(offer:Offer)=>ReactNode;busy:boolean;
  shipToLabel:string;onEditTerms?:()=>void;
}){
  const routes=routesFor(row,{quotable,storeCheckout});
  const [picked,setPicked]=useState<RouteKind|null>(null);
  const route=picked&&routes.includes(picked)?picked:routes[0];
  // A set-aside row's link note already says why there is no price through Pot.
  const unquoted:string|null=quotable||setAside(row)?null:unquotedReason(row);
  const link=listingLink(row.offer);
  const checkout=storeLink(row.offer);
  const [asked,setAsked]=useState(false);
  const mayAsk=isShopify(row)&&!!row.offer.shopify_catalog&&!setAside(row);
  const request=mayAsk?forwarderPanel?.(row.offer,asked)??null:null;
  const panel=route==="forwarder"?quotePanel?.(row.offer,onBack)??null:null;
  const e=offerEvidence(row.offer,clock);
  const photos:{url:string}[]=row.offer.synthetic||!photosAllowed(research,row.offer.source)?[]:(e.listingPhotos||[]).slice(0,2);
  const grade=row.offer.grade;
  const gradeText=grade?.kind==="slab"&&grade.company&&grade.value?`${grade.company} ${grade.value} · seller claim`:grade?.kind==="raw"?"Ungraded":"Grade not reported";
  const cert=row.offer.certificate_number_claim||row.offer.certificate?.number_claim;
  // Said right above the way to pay, not only in the saved listing's panel (review 2026-12-24).
  const said:string[]=disclosures(row.offer),stock=!!row.offer.shopify_catalog?.stock_photo_disclosed;
  return <section className={s.detail} aria-label={`${row.platform} offer`}>
    <button type="button" className={s.back} onClick={onBack}><ArrowLeft size={16} aria-hidden="true"/>All offers</button>
    {/* Wide screens: the listing on the left, how to buy and the price on the right. Live walkthrough (2026-12-09): the
        detail sat in the 340px side column with the rest of the sheet empty. */}
    <div className={s.detailBody}><div className={s.detailMain}>
    {photos.length>0&&<div className={s.photos}>{photos.map((p,i)=><img key={p.url} src={p.url} alt={`Seller photo ${i+1}`} loading="lazy" referrerPolicy="no-referrer"/>)}</div>}
    <div className={s.detailHead}>
      <span className={s.rowWho}><span className={s.platform}>{row.platform}</span><span className={s.seller}>{row.seller}</span></span>
      <h3>{row.offer.title}</h3>
      <p className={s.fine}>Seller’s title · {row.fresh.label.toLowerCase()}{link&&<> · <a href={link.url} target="_blank" rel="noopener noreferrer">See listing<ArrowUpRight size={12} aria-hidden="true"/></a></>}</p>
    </div>
    <div className={s.why}>
      <h4>{setAside(row)?"Why it’s set aside":"Why this is your card"}</h4>
      <p className={s.match} data-tone={row.match.tone}>{row.match.text}</p>
      {row.farBelow&&<p className={s.match} data-tone="check">{row.farBelow.text}</p>}
      {row.doubt&&<p className={s.match} data-tone="check">{row.doubt}</p>}
      {row.details.map(r=><p key={r} className={s.fine}>{r}</p>)}
    </div>
    <dl className={s.facts}>
      <div><dt>Grade</dt><dd>{gradeText}</dd></div>
      {/* Walkthrough 4 (2026-12-09): the slab photo showed a readable certificate while this said "Not in the listing".
          Pot reads the seller's text, not the photos. Only a slab claim points at a slab: walkthrough 5 showed an ungraded
          "Condition: A-" copy told to look for one. */}
      <div><dt>PSA certificate</dt><dd>{cert?`#${cert} · ${row.offer.shopify_catalog?.certificate_varies?"the store says it may differ":"not checked"}`:photos.length&&!stock&&grade?.kind==="slab"?"Not in the seller’s text · it may be on the slab in the photos":"Not in the seller’s text"}</dd></div>
    </dl>
    </div><div className={s.detailBuy}>

    <fieldset className={s.routes}>
      <legend>How you buy</legend>
      {routes.length?routes.map(kind=><label key={kind} className={s.routeOption} data-on={kind===route}>
        <input type="radio" name={`route-${row.id}`} checked={kind===route} onChange={()=>setPicked(kind)}/>
        <span><strong>{kind==="link"&&setAside(row)?"See the listing ↗":kind==="link"&&row.offer.source.startsWith("ebay")?"Buy on eBay ↗":kind==="link"&&isShopify(row)?"View on the store ↗":ROUTE_TEXT[kind].title}</strong><small>{kind==="link"&&setAside(row)?asideNote(row):kind==="link"&&isShopify(row)?(checkout?"Opens the listing’s own page.":"Opens the listing’s own page. Pot has no checkout link for this one."):ROUTE_TEXT[kind].note(row,shipToLabel)}</small></span>
      </label>):<p className={s.fine}>This offer can’t be bought through Pot right now.</p>}
      {unquoted&&<p className={s.fine} role="note">{unquoted}</p>}
    </fieldset>

    <div className={s.shipTo}>
      <span><small>Ship to</small><strong>{shipToLabel}</strong></span>
      {onEditTerms&&<button type="button" onClick={onEditTerms}>Change</button>}
    </div>

    <div className={s.priceBox}>
      {!panel?.exact&&<>
        <span className={s.priceLabel}>{route==="forwarder"?"Estimated price":"Item price"}</span>
        <strong className={s.priceBig}>{row.estimate&&route==="forwarder"?`~${row.estimate.label}`:row.price?.label||"Price not reported"}</strong>
        {route==="forwarder"&&row.estimate&&<p className={s.fine}>{row.estimate.note}.</p>}
        {route!=="forwarder"&&row.estimate&&<p className={s.fine}>{row.estimate.siteNote}.</p>}
        {route==="forwarder"&&!panel&&deliveryPreview?.(row.offer)}
      </>}
      {route==="forwarder"&&panel?.node}
      {route==="forwarder"&&!panel&&<>
        <button type="button" className={s.primary} disabled={busy||!onQuote} onClick={()=>onQuote?.(row.id)}>Get exact price</button>
        <p className={s.fine}>Buy&amp;Ship answers in about 20 to 45 seconds. The exact price holds about 15 minutes and includes every fee you pay.</p>
      </>}
      {route!=="forwarder"&&said.map(text=><p key={text} className={s.match} data-tone="check">{text}</p>)}
      {route==="store"&&checkout&&<>
        {/* Orders keeps the listing's page, not the one-use checkout link. */}
        <a className={s.primary} href={checkout} target="_blank" rel="noopener noreferrer" onClick={()=>onOutside?.(row.offer,row.platform,row.offer.url)}>Check out on the store<ArrowUpRight size={15} aria-hidden="true"/></a>
        <p className={s.fine}>{row.fresh.stale?`Pot read this price a while ago (${row.fresh.label.toLowerCase()}). `:""}The store shows the final price and delivery before you pay. Pot can’t see orders placed there.</p>
      </>}
      {route==="link"&&link&&<>
        <a className={s.primary} href={link.url} target="_blank" rel="noopener noreferrer" onClick={()=>{if(!setAside(row))onOutside?.(row.offer,row.platform,link.url);}}>{setAside(row)?`See listing on ${row.platform}`:row.offer.source.startsWith("ebay")?"Buy on eBay":isShopify(row)?"View on the store":`Buy on ${row.platform}`}<ArrowUpRight size={15} aria-hidden="true"/></a>
        <p className={s.fine}>{link.disclosure?link.disclosure+" ":""}The site shows the final price, including delivery.</p>
      </>}
      {request||mayAsk&&onAskForwarder&&<div className={s.ask}>
        <p className={s.fine}>Store doesn’t ship to you?</p>
        <button type="button" className={s.secondary} disabled={busy} onClick={()=>{setAsked(true);onAskForwarder(row.offer);}}>Ask Buy&amp;Ship to buy it</button>
      </div>}
    </div>
    </div></div>
  </section>;
}

export default function CardHub(p:CardHubProps){
  const [openId,setOpenId]=useState<string|null>(null);
  const [showOther,setShowOther]=useState(false);
  // Open when the shopper came to review it; from then on only they open or close it.
  const [savedShown,setSavedShown]=useState(!!p.savedOpen);
  const adding=p.watchIntent?p.watchIntent==="add":!p.watching;
  const settling=!!p.watchPending&&(p.watchIntent?(adding?!p.watching:p.watching):true);
  const terms={cardId:p.cardId,clock:p.clock,certificateResults:p.certificateResults||{},
    requestedPsaGrade:p.requestedPsaGrade,budget:p.budget,quotable:p.quotable,storeCheckout:p.storeCheckout};
  const list=cardHubOffers(p.offers,terms);
  const all:Row[]=[...list.exact,...list.check,...list.other];
  // An open offer stays open when Pot's newer read of it no longer fits the search: a price that rose past the budget
  // closed it under the shopper, without a word (review 2026-12-24).
  // Built among the others, so a price far below them still says so.
  const rowOf=(id:string):Row|undefined=>{const known=cardHubOffers(p.known||[],terms);return [...known.exact,...known.check,...known.other].find(r=>r.id===id);};
  const open=openId?all.find(r=>r.id===openId)||rowOf(openId):undefined;
  const cheapestId=list.cheapest?.id;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{p.onOpenOffer?.(open?()=>setOpenId(null):null);return ()=>p.onOpenOffer?.(null);},[open?.id]);
  const snkrRead=p.offers.filter(o=>o.source==="snkrdunk"&&o.scope==="listing").length;
  // Runs when a check settles: keyed on what the offers say, since the caller builds a new array each render.
  const listedKey=p.busy?"":p.cardId+"|"+p.offers.map(o=>`${o.offer_id}:${o.price_minor}:${o.observed_at}`).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{if(listedKey&&p.offers.length)p.onListed?.(list);},[listedKey]);

  const buyLine:string|null=p.busy?null:hubBuyLine(list);

  if(open)return <div className={s.frame}><div className={s.hub+" "+s.solo}><OfferDetail key={open.id} row={open} research={p.research} clock={p.clock} quotable={p.quotable(open.offer)} storeCheckout={p.storeCheckout}
    onBack={()=>setOpenId(null)} onQuote={p.onQuote} onAskForwarder={p.onAskForwarder} forwarderPanel={p.forwarderPanel} onOutside={p.onOutside} quotePanel={p.quotePanel} deliveryPreview={p.deliveryPreview} busy={p.busy}
    shipToLabel={p.shipToLabel} onEditTerms={p.onEditTerms}/></div></div>;

  return <div className={s.frame}><div className={s.hub}>
    <div className={s.side}>
      {p.identity}
      <div className={s.terms} role="group" aria-label="Your terms">
        {[["Grade",p.gradeLabel],["Ship to",p.shipToLabel],["Budget",p.budgetLabel]].map(([k,v])=>
          <button type="button" key={k} onClick={p.onEditTerms} disabled={!p.onEditTerms}><small>{k}</small><strong>{v}</strong></button>)}
      </div>
      <div className={s.actions}>
        <button type="button" className={p.watching?s.watching:s.watch} aria-pressed={p.watching} aria-busy={settling||undefined} disabled={!p.onWatch||p.watchPending} onClick={p.onWatch}>
          {p.watching?<BookmarkCheck size={16} aria-hidden="true"/>:<Bookmark size={16} aria-hidden="true"/>}
          {settling?(adding?"Adding to Watchlist…":"Removing…"):p.watching?"In your Watchlist":"Watch"}
        </button>
        {p.onRefresh&&<button type="button" className={s.secondary} disabled={p.busy} onClick={p.onRefresh}><RefreshCw size={15} aria-hidden="true"/>Refresh offers</button>}
      </div>
      {p.history&&<section className={s.history} aria-label="Price history">{p.history}</section>}
    </div>

    <section className={s.list} aria-labelledby="card-hub-offers">
      {/* The filters come first: the eBay range and the notes below them come and go with the filter, and moved the open
          Grades menu from under the pointer (walkthrough 6, 2026-12-09). */}
      {p.filters&&<details className={s.disclosure}><summary>Filter platforms and grades</summary>{p.filters}</details>}
      <h3 id="card-hub-offers">{list.total} {list.total===1?"offer":"offers"}</h3>
      <p className={s.headline}>{!list.total&&p.filterHidden?`Your filters hide all ${p.filterHidden} offers.`:hubHeadline(list,p.budget)}</p>
      {buyLine&&<p className={s.buyLine}>{buyLine}</p>}
      {p.savedChoice&&<details className={s.disclosure} open={savedShown} onToggle={e=>setSavedShown(e.currentTarget.open)}><summary>Your saved Shopify listing</summary>{p.savedChoice}</details>}
      {p.summarySlot&&<div ref={p.summarySlot} className={s.summary}/>}
      {list.currencies.length>1&&<p className={s.fine}>Prices are shown in each seller’s currency and ranked within it. <MapPin size={12} aria-hidden="true"/> Delivered totals come with the exact price.</p>}
      {/* Pot reads a few SNKRDUNK copies per check, in the order the product page lists them, not the cheapest first.
          Walkthrough 3 (2026-12-09): the cheapest PSA 10 shown was ¥190,000 against $200 to $359 on eBay. */}
      {snkrRead>0&&<p className={s.fine}>Pot read {snkrRead} SNKRDUNK {snkrRead===1?"listing":"listings"}, not every one: a cheaper copy may be listed there.</p>}
      {p.recheckRequired&&<p className={s.alert} role="alert">Refresh offers before choosing. A price or availability may have changed.</p>}
      {p.notices}
      {list.exact.length>0&&<><h4 className={s.group}>Exact match · {list.exact.length}</h4>
        <ul className={s.rows}>{list.exact.map((r:Row)=><OfferRow key={r.id} row={r} accent={r.id===cheapestId} onOpen={()=>setOpenId(r.id)}/>)}</ul></>}
      {list.check.length>0&&<><h4 className={s.group}>Needs checking · {list.check.length}</h4>
        <ul className={s.rows} data-check="">{list.check.map((r:Row)=><OfferRow key={r.id} row={r} onOpen={()=>setOpenId(r.id)}/>)}</ul></>}
      {list.other.length>0&&<>
        <button type="button" className={s.fold} aria-expanded={showOther} onClick={()=>setShowOther(v=>!v)}>
          {list.other.some(isCopy)?"Other printings, grades and proxies":"Other printings and grades"} · {list.other.length}{showOther?<ChevronUp size={15} aria-hidden="true"/>:<ChevronDown size={15} aria-hidden="true"/>}
        </button>
        {showOther&&<ul className={s.rows}>{list.other.map((r:Row)=><OfferRow key={r.id} row={r} onOpen={()=>setOpenId(r.id)}/>)}</ul>}
      </>}
      {!list.total&&!!p.filterHidden&&<div className={s.empty}><p>Nothing here matches the platforms and grades you chose.</p>{p.onShowAll&&<button type="button" className={s.secondary} onClick={p.onShowAll}>Show all platforms and grades</button>}</div>}
      {!list.total&&!p.filterHidden&&<div className={s.empty}><p>{!p.busy&&p.unchecked?.length?`Pot couldn’t check ${p.unchecked.join(", ")}, so there may be offers it hasn’t seen.`:"No offers yet for this card."}</p>{p.onRefresh&&<button type="button" className={s.secondary} disabled={p.busy} onClick={p.onRefresh}>Check offers</button>}</div>}
      {p.marketChecks&&<details className={s.disclosure}><summary>Which platforms were checked</summary>{p.marketChecks}</details>}
    </section>
  </div></div>;
}
