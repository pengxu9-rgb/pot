"use client";
import {useEffect, useRef, useState} from "react";
import {ArrowLeft, ArrowUpRight} from "lucide-react";
import type {Card} from "@/lib/pokemon/types";
import {CatalogArtwork, CurrentCards} from "../live/LiveCollector";
import {language, type GradedIntent, type ListingTurn} from "./GradedListingSearch";
import useListingProducts, {type Listing, type Product} from "./useListingProducts";
import s from "./ProductResults.module.css";

const {offersLine, finishLine} = require("@/lib/pokemon/productResults.cjs");
const {englishName} = require("@/lib/pokemon/englishName.cjs");
const usd = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const price = (minor:number) => usd.format(minor / 100);
const clock = new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"}), day = new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const at = (iso:string) => { const read = new Date(iso); return (read.toDateString() === new Date().toDateString() ? clock : day).format(read); };
const places:Record<Listing["source"],string> = {ebay:"eBay",shopify:"the shop’s own site"};

// The first of the sellers' photos that loads.
function SellerPhoto({urls}:{urls:string[]}) {
  const [broken,setBroken] = useState<string[]>([]), url = urls.find(value => !broken.includes(value));
  return url ? <figure className={s.sellerPhoto}><img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={()=>setBroken(previous => [...previous,url])}/><figcaption>Seller’s photo</figcaption></figure> :
    <span className={s.noPhoto}>No picture</span>;
}

function Tile({product,ready,onOpen,hold}:{product:Product;ready:boolean;onOpen:()=>void;hold:(button:HTMLButtonElement|null)=>void}) {
  const {card,offers} = product, lowest = offers[0], english = card && englishName(card);
  const photo = <SellerPhoto urls={offers.flatMap(offer => offer.photoUrls?.slice(0,1) || [])}/>;
  return <li className={s.tile}>
    <div className={s.art}>{card ? <CatalogArtwork card={card} lookupReference compactCaption fallback={photo}/> : photo}</div>
    <button ref={hold} type="button" className={s.open} aria-disabled={!ready} onClick={()=>{ if (ready) onOpen(); }}>
      <strong>{card ? english || card.name : lowest.title}</strong>
      <span className={s.facts}>{card ? [english && card.name, card.set_name || card.set_code, card.collector_number, finishLine(card)].filter(Boolean).join(" · ") : "Seller’s own listing"}</span>
      <span className={s.price}>{offers.length > 1 && <small>from </small>}{price(lowest.priceMinor)}</span>
      <span className={s.facts}>{offersLine(offers.length)}</span>
    </button>
  </li>;
}

// A listing whose title names no card Pot knows: everything the seller says, here, and one way out at the end.
function ListingView({listing,unread,back,onBack}:{listing:Listing;unread:boolean;back:string;onBack:()=>void}) {
  const top = useRef<HTMLButtonElement>(null);
  const [broken,setBroken] = useState<string[]>([]), photos = (listing.photoUrls || []).filter(url => !broken.includes(url));
  useEffect(() => { top.current?.focus(); },[]);
  return <article className={s.listing} aria-label="Listing">
    <button ref={top} type="button" className={s.back} onClick={onBack}><ArrowLeft size={16} aria-hidden="true"/>{back}</button>
    <div className={s.listingBody}>
      <div className={s.photos}>{photos.length ? photos.map((url,i) => <img key={url} src={url} alt={`Seller’s photo ${i + 1}`} loading={i ? "lazy" : undefined} referrerPolicy="no-referrer" onError={()=>setBroken(previous => [...previous,url])}/>) : <span className={s.noPhoto}>The seller’s photo can’t be shown here.</span>}</div>
      <div className={s.listingFacts}>
        <h3>{listing.title}</h3>
        <p className={s.bigPrice}>{price(listing.priceMinor)}</p>
        <p>{listing.seller ? `Sold by ${listing.seller}.` : "Sold on eBay."} The price is the seller’s at {at(listing.observedAt)}, before delivery and tax.</p>
        <p className={s.check}>{unread ? "Pot couldn’t look up which card this is just now" : "Pot couldn’t tell from the title which card this is"}, so it can’t compare it with other offers. Check the photos before you buy.</p>
        <a className={s.buy} href={listing.url} target="_blank" rel="noopener noreferrer">Buy for {price(listing.priceMinor)}<ArrowUpRight size={15} aria-hidden="true"/></a>
        <p className={s.fine}>You pay on {places[listing.source]}. It opens in a new tab; Pot stays open.</p>
      </div>
    </div>
  </article>;
}

export default function ProductResults({turn,storesEnabled,ready,waiting,needsContext,onPage,onClose,onCard,onListing}:{
  turn:ListingTurn;storesEnabled:boolean;ready:boolean;waiting?:boolean;needsContext:boolean;onPage:(offset:number)=>void;onClose:()=>void;onCard:(card:Card,intent:GradedIntent,offers:Listing[])=>void;onListing?:(close:(()=>void)|null)=>void;
}) {
  const {intent} = turn, {products,checkedAt,loading,next,dropped,shopsOld,forget,renew,unread,readAgain,storesFailed,refreshStores} = useListingProducts(turn,storesEnabled);
  // The listing itself stays with the results: when its price runs out, it leaves this page with them.
  const [opened,setOpened] = useState(""), region = useRef<HTMLElement>(null), head = useRef<HTMLHeadingElement>(null), place = useRef(0), tiles = useRef(new Map<string,HTMLButtonElement>());
  const shown = opened ? products.find(product => product.key === opened && !product.card) : undefined, viewing = !!shown;
  useEffect(() => {
    if (!opened || viewing) return;
    setOpened("");
    // The listing took the focus with it. Someone writing a message keeps theirs.
    const on = document.activeElement;
    if (!on || on === document.body || region.current?.contains(on)) head.current?.focus({preventScroll:true});
  },[opened,viewing]);
  const cards = products.filter(product => product.card).length, limit = price(intent.priceMinor);
  const count = `${products.length} ${products.length === 1 ? "result" : "results"}`;
  const old = dropped || turn.status === "expired", retry = turn.status === "error" && turn.retry;
  const more = next !== null && (turn.status === "done" || turn.status === "expired" || retry);
  const found = products.length ? cards === products.length ? `${cards} ${cards === 1 ? "card" : "cards"}` : count : "No cards for sale right now", again = old || shopsOld;
  const back = () => { const key = opened; setOpened(""); requestAnimationFrame(() => { if (region.current) region.current.scrollTop = place.current; tiles.current.get(key)?.focus({preventScroll:true}); }); };
  // The browser's Back closes it too (backSteps.cjs).
  const close = useRef(back); close.current = back;
  useEffect(() => { if (!viewing) return; onListing?.(() => close.current()); return () => onListing?.(null); },[viewing]); // eslint-disable-line react-hooks/exhaustive-deps
  function open(product:Product) {
    if (product.card) return onCard(product.card,intent,product.offers);
    place.current = region.current?.scrollTop || 0;
    setOpened(product.key);
    requestAnimationFrame(() => { if (region.current) region.current.scrollTop = 0; });
  }
  return <section ref={region} className={s.results} aria-label="Cards for sale"><div className={s.inner}>
    <p className={s.asked}>{turn.question}</p>
    {shown ? <ListingView key={shown.key} listing={shown.offers[0]} unread={!!shown.unread} back={count} onBack={back}/> : <>
      <header className={s.head}>
        <h2 ref={head} tabIndex={-1}>{products.length || !loading ? found : "Finding cards for sale…"}</h2>
        <p>{language(intent)} · PSA {intent.grade}, as the sellers say · {intent.comparison === "lt" ? "under " + limit : limit + " or less"}. {products.length > 0 && checkedAt && `Prices checked at ${at(checkedAt)}, before delivery and tax. `}<span role="status">{loading ? products.length ? "Checking more shops…" : "Checking the shops…" : <span className={s.heard}>{found}</span>}</span></p>
      </header>
      {(turn.status === "error" || turn.status === "skipped") && <p className={s.note} role="status">{turn.message}</p>}
      {old && turn.status !== "searching" && <p className={s.note} role="status">Some prices are more than five minutes old and are left out.</p>}
      {storesFailed && <p className={s.note} role="status">Some shops couldn’t be checked. <button type="button" onClick={()=>void refreshStores()}>Try them again</button></p>}
      {unread > 0 && <p className={s.note} role="status">Pot couldn’t look up the card for {unread === 1 ? "one listing" : `${unread} listings`} just now, so {unread === 1 ? "it stands" : "they stand"} alone. <button type="button" onClick={readAgain}>Look again</button></p>}
      {waiting && products.length > 0 && <p className={s.note} role="status">Pot is finishing the last check. The cards open again when it’s done.</p>}
      {products.length > 0 && <CurrentCards cards={products.flatMap(product => product.card ? [product.card] : []).sort((a,b) => a.card_id < b.card_id ? -1 : 1)}><ul className={s.grid}>{products.map(product => <Tile key={product.key} product={product} ready={ready} onOpen={()=>open(product)} hold={button => { if (button) tiles.current.set(product.key,button); else tiles.current.delete(product.key); }}/>)}</ul></CurrentCards>}
      {!products.length && !loading && !old && !retry && <p>Try another grade, a higher price or a card’s name.</p>}
      <div className={s.actions}>
        {(again || more && retry) && turn.status !== "searching" && <button type="button" disabled={loading} onClick={()=>{ head.current?.focus({preventScroll:true}); if (again) forget(); else renew(); if (more && (old || retry)) onPage(next); }}>{again ? "Check the prices again" : "Try again"}</button>}
        {more && !old && !retry && <button type="button" disabled={loading} onClick={()=>onPage(next)}>Show more</button>}
        <button type="button" onClick={onClose}>{turn.status === "searching" ? "Cancel search" : "Back to conversation"}</button>
      </div>
    </>}
    {needsContext && <p className={s.note} role="status">To change these results, name a grade, a language or a price in US dollars. To ask about one card, go back to the conversation.</p>}
  </div></section>;
}
