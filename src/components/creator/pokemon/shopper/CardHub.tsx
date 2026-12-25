"use client";
import {useEffect,useId,useRef,useState,type ReactNode} from "react";
import {ArrowUpRight,Bookmark,BookmarkCheck,ChevronDown,ChevronUp,RefreshCw} from "lucide-react";
import type {Offer,Research} from "@/lib/pokemon/commerceTypes";
import type {Card} from "@/lib/pokemon/types";
import type {PsaVerification} from "../live/PsaCertificate";
import type {SoldValue} from "./useSoldReference";
import s from "./CardHub.module.css";
const {cardHubOffers,buyRoutes,forwards,unquotedReason}=require("@/lib/pokemon/cardHubOffers.cjs");
const {purchaseDestination}=require("@/lib/pokemon/purchaseLink.cjs");
const {photosAllowed}=require("@/lib/pokemon/sourceReadiness.cjs");
const {offerEvidence}=require("@/lib/pokemon/offerEvidence.cjs");
const {disclosures}=require("@/lib/pokemon/shopifyBuying.cjs");

// One card's own page: what it is, what it sells for, and every shop's offers for it in one list (product decision,
// 2026-12-25). An offer opens in its row; the page is only left at the Buy button, in a new tab.
type Money={minor:number;currency:string;label:string};
type Row={id:string;offer:Offer;section:string;platform:string;seller:string;price:Money|null;estimate:(Money&{note:string;siteNote:string})|null;
  usd:{minor:number;about:boolean;label:string}|null;grade:string;sure:boolean;
  match:{tone:"ok"|"check"|"other";text:string;said:string[]};reasons:string[];labels:string[];details:string[];quotable:boolean;
  fresh:{label:string;stale:boolean};overBudget:boolean;farBelow?:{text:string};doubt?:string;unclearGrade?:boolean};
type List={exact:Row[];check:Row[];other:Row[];list:Row[];aside:Row[];asked:string;best:{row:Row;named:boolean;unsure:number}|null;converted:boolean;total:number};
type Route={kind:"forwarder"|"store"|"link";label:string;note:string};
type Budget={minor:number;currency:string}|null;
// "10" is PSA 10, "raw" a copy nobody graded, "" any grade.
export type GradePick=string;

export type CardHubProps={
  title:string;facts:string;artwork?:ReactNode;
  // known: every offer Pot has for the card, also those outside the filters: an open one stays open, and what is too cheap
  // is told from all of them.
  offers:Offer[];known?:Offer[];research?:Research|null;cardId:string;card?:Card;clock:number;
  certificateResults?:Record<string,PsaVerification>;requestedPsaGrade:string;ungraded?:boolean;
  onGrade?:(pick:GradePick)=>void;
  // What it sold for, by grade: undefined where Pot has no sold prices at all.
  sold?:{values:SoldValue[]|null;pending:boolean};
  // US dollar rates with their date (usdRates.cjs), to list every currency together.
  rates?:{schema:string;date:string;usd:Record<string,number>};
  shipTo:{country:string;region:string;label:string;onCountry?:(v:string)=>void;onRegion?:(v:string)=>void;askState?:boolean};
  budget:Budget;budgetLabel:string;
  watching:boolean;onWatch?:()=>void;
  // A Watch or un-Watch is being saved: the button says so instead of only dimming.
  watchPending?:boolean;
  // The action the last click asked for. The list confirms it before the save task ends; from then the button shows
  // the result, not the opposite action (it read "Removing…" while adding, walkthrough 2026-12-09).
  watchIntent?:"add"|"remove";
  filterHidden?:number;onShowAll?:()=>void;
  history?:ReactNode;details?:ReactNode;filters?:ReactNode;marketChecks?:ReactNode;notices?:ReactNode;
  // The same card in other sets and versions, looked for only when the shopper asks.
  versions?:{find:()=>Promise<Card[]>;open:(card:Card)=>void;line:(card:Card)=>string};
  quotable:(offer:Offer)=>boolean;storeCheckout:boolean;
  onQuote?:(offerId:string)=>void;
  // For a Shopify listing the store may not ship to the shopper: asks Pot to prepare a Buy&Ship request for it. The
  // panel is that request, shown in the open offer and nowhere else; null while there is nothing to show for this
  // listing, so the button to ask is there again (after Cancel, or a read the page let go).
  onAskForwarder?:(offer:Offer)=>void;forwarderPanel?:(offer:Offer,asked:boolean)=>ReactNode;
  // The saved Shopify listing, folded under the list.
  savedChoice?:ReactNode;
  // Opened to review that listing: its panel starts open.
  savedOpen?:boolean;
  // Shops asked whose check gave no answer, by name: an empty list says so.
  unchecked?:string[];
  deliveryPreview?:(offer:Offer)=>ReactNode;
  // checking: a shop's answer is still to come. busy: Pot is doing anything at all. ebayWaiting: eBay's own check, which runs
  // beside the shops' (EbayInvitePanel.tsx).
  busy:boolean;checking?:boolean;ebayWaiting?:""|"reading"|"old";recheckRequired?:boolean;onRefresh?:()=>void;
  // Called with the list once a check settles, so the Watchlist can keep the last price seen.
  onListed?:(list:{exact:Row[];check:Row[]})=>void;
  // Called when the shopper leaves to buy on the listing's own site, so Orders can ask whether they bought it.
  onOutside?:(offer:Offer,platform:string,url:string)=>void;
  // The exact-price step for a forwarder offer once it has started.
  quotePanel?:(offer:Offer,back:()=>void)=>{node:ReactNode;exact:boolean}|null;
};

const COUNTRIES=[["HK","Hong Kong"],["US","United States"],["JP","Japan"],["KR","South Korea"],["SG","Singapore"],["GB","United Kingdom"]];
const unnamed=(row:Row)=>row.unclearGrade?"Grade unclear":"Grade not named";
const dollars=(minor:number)=>"$"+(minor/100).toLocaleString("en-US",{minimumFractionDigits:minor%100?2:0,maximumFractionDigits:2});
const day=(iso:string)=>new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",timeZone:"UTC"}).format(new Date(iso+"T00:00:00Z"));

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
const setAside=(row:Row)=>row.section==="excluded"||row.section==="sold"||!!row.farBelow;
// A shop on Shopify goes by its own name; an unnamed seller by where the listing is.
const seller=(row:Row)=>{const named=!row.seller||row.seller==="Seller not reported"?"":row.seller;return row.offer.source==="shopify"?named||"A shop that didn’t give its name":[named,row.platform].filter((v,i,all)=>v&&all.indexOf(v)===i).join(" · ");};
const sellerPhotos=(row:Row,research:Research|null|undefined,clock:number):string[]=>row.offer.synthetic||!photosAllowed(research,row.offer.source)?[]:
  (offerEvidence(row.offer,clock).listingPhotos||[]).map((photo:{url:string})=>photo.url);
// The shop's own price, beside a converted one or one with a fee in it.
const ownPrice=(row:Row)=>!row.price?"":row.estimate?`${row.price.label} + 3.5% fee`:row.usd?.about||!row.usd?row.price.label:"";
const deliveryText=(row:Row,country:string,label:string)=>["snkrdunk","mercari"].includes(row.offer.source)?country==="JP"?`${row.platform} shows it before you pay`:!forwards(country)?`Pot has no way to send it to ${label} yet`:row.quotable?"Part of Buy&Ship’s price":"Not known: Buy&Ship can’t price this one yet":
  isShopify(row)?country==="US"?"The shop shows it at checkout":`Check at checkout that it ships to ${label}: Pot only looks for shops that ship to the United States`:"eBay shows it before you pay";

function Photo({url,alt,className,onGone}:{url?:string;alt:string;className?:string;onGone?:(url:string)=>void}){
  const [broken,setBroken]=useState("");
  return url&&broken!==url?<img src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" className={className} onError={()=>{setBroken(url);onGone?.(url);}}/>:<span className={(className||"")+" "+s.noPhoto} aria-hidden="true"/>;
}

function OfferDetail({row,p,photos,onClose}:{row:Row;p:CardHubProps;photos:string[];onClose:()=>void}){
  const [asked,setAsked]=useState(false);
  const link=listingLink(row.offer),checkout=storeLink(row.offer);
  const routes:Route[]=buyRoutes(row,{storeCheckout:p.storeCheckout,country:p.shipTo.country}).filter((route:Route)=>route.kind==="link"?link:route.kind==="store"?checkout:true);
  // Buy&Ship is only spoken of where it delivers.
  const unquoted:string|null=setAside(row)||!forwards(p.shipTo.country)?null:unquotedReason(row);
  const mayAsk=isShopify(row)&&!!row.offer.shopify_catalog&&!setAside(row);
  const request=mayAsk?p.forwarderPanel?.(row.offer,asked)??null:null;
  const panel=row.quotable&&!setAside(row)?p.quotePanel?.(row.offer,onClose)??null:null;
  const cert=row.offer.certificate_number_claim||row.offer.certificate?.number_claim,slab=row.offer.grade?.kind==="slab";
  // Said right above the way to pay, not only in the saved listing's panel (review 2026-12-24).
  const said:string[]=disclosures(row.offer),stock=!!row.offer.shopify_catalog?.stock_photo_disclosed;
  return <div className={s.detail}>
    {photos.length>0&&<div className={s.photos}>{photos.slice(0,2).map((url,i)=><Photo key={url} url={url} alt={`Seller photo ${i+1}`}/>)}</div>}
    <div className={s.detailFacts}>
      <h4>{row.offer.title}</h4>
      <p className={s.fine}>Seller’s title · {row.fresh.label.toLowerCase()}</p>
      {row.farBelow&&<p className={s.match} data-tone="check">{row.farBelow.text}</p>}
      {row.doubt&&<p className={s.match} data-tone="check">{row.doubt}</p>}
      <dl className={s.facts}>
        <div><dt>Grade</dt><dd>{slab?`${row.grade}, the seller says`:row.grade||`${unnamed(row)}. Look at the photo`}</dd></div>
        <div><dt>{setAside(row)&&!row.farBelow?"Why it’s set aside":"Matches this card"}</dt><dd className={s.match} data-tone={row.match.tone}>{row.match.text}{row.details.map(text=><span key={text} className={s.also}>{text}</span>)}</dd></div>
        <div><dt>Seller</dt><dd>{seller(row)}</dd></div>
        {/* Pot reads the seller's text, not the photos (walkthrough 4, 2026-12-09); only a slab claim points at a slab. */}
        {(cert||slab)&&<div><dt>PSA certificate</dt><dd>{cert?`#${cert} · ${row.offer.shopify_catalog?.certificate_varies?"the store says it may differ":"not checked"}`:photos.length&&!stock?"Not in the seller’s text · it may be on the slab in the photos":"Not in the seller’s text"}</dd></div>}
        {!setAside(row)&&<div><dt>Delivery to {p.shipTo.label}</dt><dd>{deliveryText(row,p.shipTo.country,p.shipTo.label)}</dd></div>}
        {row.estimate&&<div><dt>Price</dt><dd>{row.estimate.siteNote}</dd></div>}
      </dl>
      {!setAside(row)&&said.map(text=><p key={text} className={s.match} data-tone="check">{text}</p>)}
      {panel?.node}
      <div className={s.ways}>{routes.map((route,i)=>{
        const first=i===0&&!setAside(row),look=first&&!panel?s.primary:s.secondary;
        if(route.kind==="forwarder")return panel?null:<div key="forwarder">{p.deliveryPreview?.(row.offer)}
          <button type="button" className={look} disabled={p.busy||!p.onQuote} onClick={()=>p.onQuote?.(row.id)}>{route.label}</button>
          <p className={s.fine}>{route.note} Buy&amp;Ship answers in about 20 to 45 seconds.</p></div>;
        const url=route.kind==="store"?checkout!:link!.url;
        return <div key={route.kind}>
          {/* Orders keeps the listing's page, not a one-use checkout link. */}
          <a className={look} href={url} target="_blank" rel="noopener noreferrer" onClick={()=>{if(!setAside(row))p.onOutside?.(row.offer,row.platform,route.kind==="store"?row.offer.url:url);}}>{route.label}<ArrowUpRight size={15} aria-hidden="true"/></a>
          <p className={s.fine}>{route.kind==="link"&&link?.disclosure?link.disclosure+" ":""}{route.note}</p>
          {route.kind==="store"&&link&&<p className={s.fine}><a href={link.url} target="_blank" rel="noopener noreferrer">See the shop’s own page for it<ArrowUpRight size={12} aria-hidden="true"/></a></p>}
        </div>;})}</div>
      {!routes.length&&<p className={s.fine}>This offer can’t be bought from here right now.</p>}
      {unquoted&&<p className={s.fine} role="note">{unquoted}</p>}
      {request||mayAsk&&p.onAskForwarder&&forwards(p.shipTo.country)&&<div className={s.ask}>
        <p className={s.fine}>Shop doesn’t ship to you?</p>
        <button type="button" className={s.secondary} disabled={p.busy} onClick={()=>{setAsked(true);p.onAskForwarder!(row.offer);}}>Ask Buy&amp;Ship to buy it</button>
      </div>}
    </div>
  </div>;
}

function OfferRow({row,p,open,best,asked,onToggle,hold}:{row:Row;p:CardHubProps;open:boolean;best:boolean;asked:string;onToggle:()=>void;hold?:(node:HTMLButtonElement|null)=>void}){
  const id=useId(),photos=sellerPhotos(row,p.research,p.clock);
  // One line on what is unusual about it; the rest is a tap away. The row's grade already says when none is named.
  const note=(row.farBelow?.text||(row.section==="excluded"||row.section==="sold"?row.match.text:row.doubt||(!row.usd?row.price?"Pot has no exchange rate for this price":"The listing gives no price":"")||(!row.sure?row.match.text:asked&&!p.ungraded&&!row.grade?"Look at the photo for the grade":""))||"").replace(row.grade?"":" · the seller’s text names no grade","");
  return <li className={s.item} data-open={open||undefined}>
    <button ref={hold} type="button" className={s.row} aria-expanded={open} aria-controls={open?id:undefined} onClick={onToggle}>
      <Photo url={photos[0]} alt="" className={s.thumb}/>
      <span className={s.rowWhat}>
        <span className={s.rowGrade} data-unnamed={!row.grade||undefined}>{row.grade||unnamed(row)}{best&&<em>Best</em>}</span>{" "}
        {note&&<><span className={s.rowNote}>{note}</span>{" "}</>}
        <span className={s.fine}>{seller(row)}{row.fresh.stale&&!setAside(row)?" · "+row.fresh.label.toLowerCase():""}</span>{" "}
      </span>
      <span className={s.rowPrice}><strong>{row.usd?.label||row.price?.label||"No price"}</strong>{" "}
        {row.usd&&ownPrice(row)&&<small>{ownPrice(row)}</small>}{row.overBudget&&<small className={s.over}> Over your limit</small>}</span>
      {open?<ChevronUp size={16} aria-hidden="true"/>:<ChevronDown size={16} aria-hidden="true"/>}
    </button>
    {open&&<div id={id}><OfferDetail row={row} p={p} photos={photos} onClose={onToggle}/></div>}
  </li>;
}

function Grades({p,asked}:{p:CardHubProps;asked:string}){
  const picks=["10","9",...(p.requestedPsaGrade&&!["10","9"].includes(p.requestedPsaGrade)?[p.requestedPsaGrade]:[]),"raw"];
  const now=p.ungraded?"raw":p.requestedPsaGrade;
  return <div className={s.grades} role="group" aria-label="Grade">{picks.map(pick=>{
    const value=p.sold?.values?.find(v=>pick==="raw"?v.kind==="raw":v.kind==="slab"&&v.company==="PSA"&&v.grade===pick);
    const line=!p.sold?"":p.sold.values?value?.enough&&value.median_minor!==null?`Sold for ${dollars(value.median_minor)}`:"Too few sales":p.sold.pending?"Checking sales…":"";
    return <button type="button" key={pick} aria-pressed={now===pick} disabled={!p.onGrade} onClick={()=>p.onGrade?.(now===pick?"":pick)}>
      <strong>{pick==="raw"?"Ungraded":`PSA ${pick}`}</strong>{line&&<> <small>{line}</small></>}</button>;})}
    {!asked&&<p className={s.fine}>Pick a grade to compare the same thing.</p>}
  </div>;
}

export function Versions({versions,busy}:{versions:NonNullable<CardHubProps["versions"]>;busy:boolean}){
  const [read,setRead]=useState<{state:"idle"|"loading"|"failed"}|{state:"ready";cards:Card[]}>({state:"idle"}),here=useRef(true);
  useEffect(()=>{here.current=true;return()=>{here.current=false;};},[]);
  const find=()=>{setRead({state:"loading"});versions.find().then(cards=>{if(here.current)setRead({state:"ready",cards});},()=>{if(here.current)setRead({state:"failed"});});};
  return <section className={s.box} aria-label="Other versions"><h3>Other versions</h3>
    {read.state==="ready"?read.cards.length?<ul className={s.versions}>{read.cards.map(card=><li key={card.card_id}><button type="button" disabled={busy} onClick={()=>versions.open(card)}><strong>{card.set_name||card.set_code} · {card.collector_number}</strong> <span className={s.fine}>{versions.line(card)}</span></button></li>)}</ul>:<p className={s.fine}>Pot knows no other version of this card.</p>:
      <><p className={s.fine}>{read.state==="failed"?"Pot couldn’t look them up just now.":"The same card in other sets and rarities."}</p>
        <button type="button" className={s.secondary} disabled={read.state==="loading"} onClick={find}>{read.state==="loading"?"Looking…":read.state==="failed"?"Try again":"Show other versions"}</button></>}
  </section>;
}

export default function CardHub(p:CardHubProps){
  const [openId,setOpenId]=useState<string|null>(null),[showAside,setShowAside]=useState(false),[picture,setPicture]=useState(""),[missing,setMissing]=useState<string[]>([]);
  // Open when the shopper came to review it; from then on only they open or close it.
  const [savedShown,setSavedShown]=useState(!!p.savedOpen);
  const heading=useRef<HTMLHeadingElement>(null),rows=useRef(new Map<string,HTMLButtonElement>());
  const adding=p.watchIntent?p.watchIntent==="add":!p.watching;
  const settling=!!p.watchPending&&(p.watchIntent?(adding?!p.watching:p.watching):true);
  // What it sells for by grade, whichever grade is asked for: each offer is held to its own.
  const sold=Object.fromEntries((p.sold?.values||[]).filter(v=>v.enough&&v.median_minor).map(v=>[v.kind==="raw"?"Ungraded":`${v.company} ${v.grade}`,v.median_minor]));
  const terms={known:p.known,cardId:p.cardId,card:p.card,clock:p.clock,certificateResults:p.certificateResults||{},requestedPsaGrade:p.requestedPsaGrade,ungraded:p.ungraded,rates:p.rates,
    sold,budget:p.budget,quotable:p.quotable};
  const list:List=cardHubOffers(p.offers,terms),{asked,best}=list;
  // An open offer stays open when Pot's newer read of it no longer fits the search: a price that rose past the budget
  // closed it under the shopper, without a word (review 2026-12-24).
  const stray:Row|undefined=openId&&![...list.list,...list.aside].some(r=>r.id===openId)?(()=>{const known:List=cardHubOffers(p.known||[],{...terms,known:undefined});return [...known.list,...known.aside].find(r=>r.id===openId);})():undefined;
  // The saved listing's request stands in its own offer while that one is open, not a second time under the list.
  const openRow=openId?[...list.list,...list.aside].find(r=>r.id===openId)||stray:undefined,requestOpen=!!openRow&&!!p.forwarderPanel?.(openRow.offer,false);
  const asideShown=showAside||list.aside.some(r=>r.id===openId);
  const snkrRead=p.offers.filter(o=>o.source==="snkrdunk"&&o.scope==="listing").length;
  // Until every shop and eBay have answered and the sold prices are in, a fake may still look like the best one there is: it is
  // the best so far, and no last price for the Watchlist (last look 2026-12-25).
  const soFar=!!p.checking||!!p.sold?.pending||!!p.ebayWaiting;
  // Runs when a check settles, with the sold prices that may set an offer aside: keyed on what they say, since the caller
  // builds a new array each render.
  const listedKey=p.busy||soFar?"":p.cardId+"|"+JSON.stringify(sold)+"|"+[p.offers,p.known||[]].map(all=>all.map(o=>`${o.offer_id}:${o.price_minor}:${o.observed_at}`).join("|")).join("||");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{if(listedKey&&p.offers.length)p.onListed?.(list);},[listedKey]);
  // Another card's page starts from its top, with nothing open; the page that opens takes the focus.
  useEffect(()=>{setOpenId(null);setShowAside(false);setPicture("");heading.current?.focus();},[p.cardId]);
  const pictures=[...new Set(list.list.flatMap(row=>sellerPhotos(row,p.research,p.clock).slice(0,1)))].filter(url=>!missing.includes(url)).slice(0,3),shown=pictures.includes(picture)?picture:"";
  const toggle=(id:string)=>setOpenId(current=>current===id?null:id);
  // "Best" on a row is only for the grade asked for: one that names no grade is shown above as what there is.
  const row=(r:Row)=><OfferRow key={r.id} row={r} p={p} open={r.id===openId} best={!!best?.named&&r===best.row} asked={asked} onToggle={()=>toggle(r.id)} hold={node=>{if(node)rows.current.set(r.id,node);else rows.current.delete(r.id);}}/>;
  // To the offer's own row, wherever it is in the list.
  function see(id:string){setOpenId(id);const target=rows.current.get(id);target?.focus({preventScroll:true});target?.scrollIntoView({behavior:"smooth",block:"start"});}
  const watch=<button type="button" className={p.watching?s.watching:s.secondary} aria-pressed={p.watching} aria-busy={settling||undefined} disabled={!p.onWatch||p.watchPending} onClick={p.onWatch}>
    {p.watching?<BookmarkCheck size={16} aria-hidden="true"/>:<Bookmark size={16} aria-hidden="true"/>}
    {settling?(adding?"Adding to Watchlist…":"Removing…"):p.watching?"In your Watchlist":"Watch the price"}</button>;
  const inWords=p.ungraded?"ungraded":asked;
  const why=!best?"":!best.named?"The cheapest one that doesn’t name a grade. Look at its photo first.":!asked?`The cheapest one Pot found: ${best.row.grade||"its grade isn’t named"}.`:p.ungraded?best.row.grade?"The cheapest ungraded copy.":"The cheapest whose seller names no grade.":`The cheapest whose seller says ${asked}.`;

  return <div className={s.frame}><div className={s.hub}>
    <div className={s.top}>
      <div className={s.pictures}>
        <div className={s.art}>{shown?<Photo url={shown} alt="Seller’s photo"/>:p.artwork}</div>
        {pictures.length>0&&<div className={s.thumbs} role="group" aria-label="Pictures">
          <button type="button" aria-pressed={!shown} onClick={()=>setPicture("")}>Card art</button>
          {pictures.map((url,i)=><button type="button" key={url} aria-pressed={shown===url} aria-label={`Seller’s photo ${i+1}`} onClick={()=>setPicture(url)}><Photo url={url} alt="" onGone={gone=>setMissing(all=>all.includes(gone)?all:[...all,gone])}/></button>)}
        </div>}
        <p className={s.fine}>{pictures.length?"Card art, then sellers’ own photos.":"Card art. Sellers’ copies may look different."}</p>
      </div>
      <div className={s.about}>
        <h2 ref={heading} tabIndex={-1}>{p.title}</h2>
        <p className={s.identity}>{p.facts}</p>
        <Grades p={p} asked={asked}/>
        <section className={s.best} aria-label="Best offer">
          <h3>{best?best.named?`Best ${asked?inWords+" ":""}offer${soFar?" so far":""}`:`No ${inWords} offer ${list.list.some(r=>r.grade===asked)?"Pot is sure about":"right now"}`:p.busy||p.ebayWaiting==="reading"?"Looking for offers…":list.list.length?`No ${asked?inWords+" ":""}offer Pot is sure about`:"No offers right now"}</h3>
          {best&&<><p className={s.bestPrice}><strong>{best.row.usd!.label}</strong>{ownPrice(best.row)&&<small> {ownPrice(best.row)}</small>}</p>
            <p>{why} {seller(best.row)}.</p>
            {soFar&&<p className={s.fine}>{p.checking?"Pot is still checking shops":p.ebayWaiting==="reading"?"Pot is still checking eBay":p.sold?.pending?"Pot is still checking what it sells for":"eBay’s prices need a new check"}, so this can change.</p>}
            {best.row.fresh.stale&&!p.recheckRequired&&<p className={s.match} data-tone="check">{best.row.fresh.label}. Check prices again before you buy.</p>}
            {best.unsure>0&&<p className={s.fine}>{best.unsure===1?"A cheaper one is in the list, with something to check first: its row says what.":`${best.unsure} cheaper ones are in the list, with something to check first: their rows say what.`}</p>}
            {best.row.overBudget&&<p className={s.match} data-tone="check">That’s above your limit of {p.budgetLabel}.</p>}</>}
          {!best&&!p.busy&&list.list.length>0&&<p>Each offer below has something to check first: its row says what.</p>}
          <div className={s.actions}>{best&&<button type="button" className={s.primary} onClick={()=>see(best.row.id)}>See this offer</button>}{watch}</div>
        </section>
        <div className={s.terms}>
          <label>Deliver to <select value={p.shipTo.country} disabled={p.busy||!p.shipTo.onCountry} onChange={e=>p.shipTo.onCountry?.(e.target.value)}>{COUNTRIES.map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
          {p.shipTo.askState&&<label>State <input aria-label="US state" placeholder="CA" value={p.shipTo.region} maxLength={2} disabled={p.busy} onChange={e=>p.shipTo.onRegion?.(e.target.value.toUpperCase().replace(/[^A-Z]/g,""))}/></label>}
          {p.budget&&<span>Your limit: {p.budgetLabel}</span>}
        </div>
      </div>
    </div>

    <section className={s.list} aria-labelledby="card-hub-offers">
      <div className={s.listHead}><h3 id="card-hub-offers">{p.busy&&!list.list.length?"Offers":`${list.list.length} ${list.list.length===1?"offer":"offers"}`}</h3>
        {p.onRefresh&&<button type="button" className={s.quiet} disabled={p.busy} onClick={p.onRefresh}><RefreshCw size={15} aria-hidden="true"/>Check prices again</button>}</div>
      {/* Above every line that comes and goes with a filter: under the list, an open filter menu moved away from under the
          pointer when its choice shortened the list (walkthrough 6, 2026-12-09). */}
      {(p.filters||p.marketChecks)&&<details className={s.disclosure}><summary>Shops and filters</summary>
        {/* Pot reads a few SNKRDUNK copies per check, in the order the product page lists them, not the cheapest first.
            Walkthrough 3 (2026-12-09): the cheapest PSA 10 shown was ¥190,000 against $200 to $359 on eBay. */}
        {snkrRead>0&&<p className={s.fine}>Pot read {snkrRead} SNKRDUNK {snkrRead===1?"listing":"listings"}, not every one: a cheaper copy may be listed there.</p>}
        {p.marketChecks}{p.filters}</details>}
      {list.list.length>0&&<p className={s.fine}>Cheapest first, all shops together, shown in US dollars, before delivery.{list.converted&&p.rates&&` “About” prices are converted at the European Central Bank’s rates of ${day(p.rates.date)}; the shop charges its own currency.`}</p>}
      {p.recheckRequired&&<p className={s.alert} role="alert">Check prices again before choosing. A price or availability may have changed.</p>}
      {p.notices}
      {list.list.length>0&&<ul className={s.rows}>{list.list.map(row)}</ul>}
      {stray&&<><p className={s.fine}>Your filters leave this one out:</p><ul className={s.rows}>{row(stray)}</ul></>}
      {!list.total&&!!p.filterHidden&&<div className={s.empty}><p>Your filters hide all {p.filterHidden} offers.</p>{p.onShowAll&&<button type="button" className={s.secondary} onClick={p.onShowAll}>Show all shops and grades</button>}</div>}
      {!list.list.length&&!p.filterHidden&&!p.busy&&<div className={s.empty}><p>{p.unchecked?.length?`Pot couldn’t check ${p.unchecked.join(", ")}, so there may be offers it hasn’t seen.`:"No offers for this card right now."}</p></div>}
      {list.aside.length>0&&<div className={s.aside}>
        <button type="button" className={s.quiet} aria-expanded={asideShown} onClick={()=>{if(asideShown){setShowAside(false);if(list.aside.some(r=>r.id===openId))setOpenId(null);}else setShowAside(true);}}>
          {list.aside.length} set aside, and why{asideShown?<ChevronUp size={15} aria-hidden="true"/>:<ChevronDown size={15} aria-hidden="true"/>}</button>
        {asideShown&&<ul className={s.rows}>{list.aside.map(row)}</ul>}
      </div>}
      {p.savedChoice&&!requestOpen&&<details className={s.disclosure} open={savedShown} onToggle={e=>setSavedShown(e.currentTarget.open)}><summary>Your saved listing</summary>{p.savedChoice}</details>}
    </section>

    <div className={s.more}>
      {p.history&&<section className={s.box} aria-label="What it sold for"><h3>What it sold for</h3>{p.history}</section>}
      {p.versions&&<Versions key={p.cardId} versions={p.versions} busy={p.busy}/>}
    </div>
    {p.details&&<p className={s.fine}>{p.details}</p>}
  </div></div>;
}
