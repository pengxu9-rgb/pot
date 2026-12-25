"use client";
import {useEffect, useRef, useState} from "react";
import {ArrowLeft, ArrowUpRight} from "lucide-react";
import type {Card} from "@/lib/pokemon/types";
import {CatalogArtwork, CurrentCards} from "../live/LiveCollector";
import {language, type GradedIntent, type ListingTurn} from "./GradedListingSearch";
import useListingProducts, {type Listing, type Product} from "./useListingProducts";
import s from "./ProductResults.module.css";

const {offersLine} = require("@/lib/pokemon/productResults.cjs");
const {englishName} = require("@/lib/pokemon/englishName.cjs");
const usd = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const price = (minor:number) => usd.format(minor / 100);
const clock = new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
const at = (iso:string) => clock.format(new Date(iso));
const places:Record<Listing["source"],string> = {ebay:"eBay",shopify:"the shop’s own site"};

// The first of the sellers' photos that loads.
function SellerPhoto({urls}:{urls:string[]}) {
  const [broken,setBroken] = useState<string[]>([]), url = urls.find(value => !broken.includes(value));
  return url ? <figure className={s.sellerPhoto}><img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={()=>setBroken(previous => [...previous,url])}/><figcaption>Seller’s photo</figcaption></figure> :
    <span className={s.noPhoto}>No picture</span>;
}

function Tile({product,ready,onOpen}:{product:Product;ready:boolean;onOpen:()=>void}) {
  const {card,offers} = product, lowest = offers[0], english = card && englishName(card);
  const photo = <SellerPhoto urls={offers.flatMap(offer => offer.photoUrls?.slice(0,1) || [])}/>;
  return <li className={s.tile}>
    <div className={s.art}>{card ? <CatalogArtwork card={card} lookupReference compactCaption fallback={photo}/> : photo}</div>
    <button type="button" className={s.open} disabled={!ready} onClick={onOpen}>
      <strong>{card ? english || card.name : lowest.title}</strong>
      <span className={s.facts}>{card ? [english && card.name, card.set_name || card.set_code, card.collector_number].filter(Boolean).join(" · ") : "Seller’s own listing"}</span>
      <span className={s.price}>{offers.length > 1 && <small>from </small>}{price(lowest.priceMinor)}</span>
      <span className={s.facts}>{offersLine(offers.length)}</span>
    </button>
  </li>;
}

// A listing whose title names no card Pot knows: everything the seller says, here, and one way out at the end.
function ListingView({listing,back,onBack}:{listing:Listing;back:string;onBack:()=>void}) {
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
        <p className={s.check}>Pot couldn’t tell from the title which card this is, so it can’t compare it with other offers. Check the photos before you buy.</p>
        <a className={s.buy} href={listing.url} target="_blank" rel="noopener noreferrer">Buy for {price(listing.priceMinor)}<ArrowUpRight size={15} aria-hidden="true"/></a>
        <p className={s.fine}>You pay on {places[listing.source]}. It opens in a new tab; Pot stays open.</p>
      </div>
    </div>
  </article>;
}

export default function ProductResults({turn,storesEnabled,ready,needsContext,onPage,onClose,onCard}:{
  turn:ListingTurn;storesEnabled:boolean;ready:boolean;needsContext:boolean;onPage:(offset:number)=>void;onClose:()=>void;onCard:(card:Card,intent:GradedIntent,offers:Listing[])=>void;
}) {
  const {intent} = turn, {products,checkedAt,loading,storesFailed,refreshStores} = useListingProducts(turn,storesEnabled);
  const [opened,setOpened] = useState<Listing|null>(null), region = useRef<HTMLElement>(null), place = useRef(0);
  useEffect(() => { setOpened(null); },[turn.question]);
  const cards = products.filter(product => product.card).length, limit = price(intent.priceMinor);
  const count = `${products.length} ${products.length === 1 ? "result" : "results"}`;
  const again = turn.status === "expired" || turn.status === "error" && turn.retry;
  const back = () => { setOpened(null); requestAnimationFrame(() => { if (region.current) region.current.scrollTop = place.current; }); };
  function open(product:Product) {
    if (product.card) return onCard(product.card,intent,product.offers);
    place.current = region.current?.scrollTop || 0;
    setOpened(product.offers[0]);
    requestAnimationFrame(() => { if (region.current) region.current.scrollTop = 0; });
  }
  return <section ref={region} className={s.results} aria-label="Cards for sale"><div className={s.inner}>
    <p className={s.asked}>{turn.question}</p>
    {opened ? <ListingView key={opened.key} listing={opened} back={count} onBack={back}/> : <>
      <header className={s.head}>
        <h2>{products.length ? cards === products.length ? `${cards} ${cards === 1 ? "card" : "cards"}` : count : loading ? "Finding cards for sale…" : "No cards for sale right now"}</h2>
        <p>{language(intent)} · PSA {intent.grade} · {intent.comparison === "lt" ? "under " + limit : limit + " or less"}. {products.length > 0 && checkedAt && `Prices checked at ${at(checkedAt)}, before delivery and tax. `}<span role="status">{loading ? products.length ? "Checking more shops…" : "Checking the shops…" : ""}</span></p>
      </header>
      {(turn.status === "error" || turn.status === "skipped") && <p className={s.note} role="status">{turn.message}</p>}
      {turn.status === "expired" && <p className={s.note} role="status">Some prices are more than five minutes old and are left out.</p>}
      {storesFailed && <p className={s.note} role="status">Some shops couldn’t be checked. <button type="button" onClick={()=>void refreshStores()}>Try them again</button></p>}
      {products.length > 0 && <CurrentCards cards={products.flatMap(product => product.card ? [product.card] : [])}><ul className={s.grid}>{products.map(product => <Tile key={product.key} product={product} ready={ready} onOpen={()=>open(product)}/>)}</ul></CurrentCards>}
      {!products.length && !loading && !again && <p>Try another grade, a higher price or a card’s name.</p>}
      <div className={s.actions}>
        {again && <button type="button" onClick={()=>onPage(turn.offset)}>Check the prices again</button>}
        {turn.status === "done" && turn.result.nextOffset !== null && <button type="button" disabled={loading} onClick={()=>onPage(turn.result.nextOffset!)}>Show more</button>}
        <button type="button" onClick={onClose}>{turn.status === "searching" ? "Cancel search" : "Back to conversation"}</button>
      </div>
      {needsContext && <p className={s.note} role="status">To change these results, name a grade, a language or a price in US dollars. To ask about one card, go back to the conversation.</p>}
    </>}
  </div></section>;
}
