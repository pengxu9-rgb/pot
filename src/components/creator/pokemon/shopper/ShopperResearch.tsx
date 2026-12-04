"use client";
import {useEffect, useRef, useState, type ReactNode} from "react";
import {Columns2, Search, X} from "lucide-react";
import {pokemonApi} from "../../pokemonClient";
import type {Card} from "@/lib/pokemon/types";
import {CatalogArtwork, CurrentCards} from "../live/LiveCollector";
import SoldReferencePanel from "./SoldReferencePanel";
import useSoldReference from "./useSoldReference";
import s from "./ShopperResearch.module.css";

const {catalogLanguageQuery} = require("@/lib/pokemon/commerceChat.cjs");
const {variantLabel} = require("@/lib/pokemon/variantLabel.cjs");
type Page = {cards: Card[]; total: number; offset: number; query: string;needs_set_code?:boolean};
type Props = {
  filterControls?:ReactNode; filtersActive?:boolean; previousOffers?:{card:Card;count:number;open:()=>void};
  compare: boolean; ready: boolean; cards: Card[]; soldEnabled: boolean; grade: string;
  onCompare: () => void; onExplore: () => void; onSellers: (card: Card) => void;
};

function identity(card: Card) {
  return [card.language.toUpperCase(), card.set_code, card.collector_number,
    variantLabel(card.card_id.split(":").slice(3).join(":"))].filter(Boolean).join(" · ");
}

function Sales({card,enabled,grade}:{card:Card;enabled:boolean;grade:string}) {
  const {load,reset,forCard}=useSoldReference({enabled});
  useEffect(()=>{
    if (enabled) void load(card.card_id);
    return reset;
  },[card.card_id,enabled,load,reset]);
  const sale=forCard(card.card_id);
  return <div className={s.sales}>
    {enabled ? <><SoldReferencePanel {...sale} requestedPsaGrade={grade} standalone/>
      {sale.error && <button onClick={()=>void load(card.card_id)}>Retry recent sales</button>}</> :
      <p>Recent sold prices are unavailable for this printing in this session.</p>}
  </div>;
}

export default function ShopperResearch({filterControls,filtersActive,previousOffers,compare,ready,cards,soldEnabled,grade,onCompare,onExplore,onSellers}:Props) {
  const [query,setQuery]=useState(""), [result,setResult]=useState<Page|null>(null);
  const [submitted,setSubmitted]=useState(""), [pending,setPending]=useState(false), [error,setError]=useState("");
  const [chosen,setChosen]=useState<Card[]>([]), [inspected,setInspected]=useState<Card|null>(null);
  const flight=useRef<AbortController|null>(null);
  useEffect(()=>()=>flight.current?.abort(),[]);
  async function search(text:string,offset=0) {
    const q=text.trim();
    if(!ready || !q)return;
    flight.current?.abort();
    const controller=new AbortController();
    flight.current=controller;
    setSubmitted(q);setError("");setResult(null);setInspected(null);setPending(true);
    try {
      const page=await pokemonApi<Page>("catalog/search",{q:catalogLanguageQuery(q),offset,printing_lookup:true},controller.signal);
      if(!controller.signal.aborted)setResult(page);
    } catch(e) {
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:"The card search could not be completed.");
    } finally {if(!controller.signal.aborted)setPending(false);}
  }
  function toggle(card:Card) {
    setChosen(previous=>previous.some(c=>c.card_id===card.card_id)
      ? previous.filter(c=>c.card_id!==card.card_id) : previous.length<2 ? [...previous,card] : previous);
  }
  const visible=result?.cards ?? (submitted?[]:cards);
  const artworkCards=compare?chosen:visible;
  return <section className={s.workspace} aria-label={compare?"Compare catalog printings":"Explore the card catalog"}>
    <h2>{compare?"Compare cards":"Card explorer"}</h2>
    {compare ? <>
      {chosen.length<2 && <p className={s.help}>Choose {chosen.length?"one more printing":"two printings"} in Card explorer to compare their identity and recent sales. <button onClick={onExplore}>Find a printing →</button></p>}
      <CurrentCards cards={artworkCards}><div className={s.pair}>{chosen.map(card=><article key={card.card_id} className={s.detail}>
        <div className={s.heading}><span>{card.set_name||card.set_code}</span><button aria-label={"Remove "+card.name+" "+card.collector_number+" from comparison"} onClick={()=>toggle(card)}><X size={16}/></button></div>
        <div className={s.identity}><div className={s.art}><CatalogArtwork card={card} lookupReference/></div><div><h3>{card.name}</h3><p>{identity(card)}</p>{card.rarity&&<small>{card.rarity}</small>}</div></div>
        <Sales card={card} enabled={soldEnabled&&ready} grade={grade}/>
        <button className={s.secondary} disabled={!ready} onClick={()=>onSellers(card)}>Find seller listings</button>
      </article>)}</div></CurrentCards>
    </> : <>
      <form className={s.search} onSubmit={event=>{event.preventDefault();void search(query);}}>
        <Search size={18} aria-hidden="true"/><input aria-label="Search the card catalog" type="search" placeholder="Card name or set and collector number" value={query} maxLength={200} onChange={event=>setQuery(event.target.value)}/>
        <button disabled={!ready||!query.trim()} type="submit">Search</button>
      </form>
      {filterControls && <div className={s.filters}>{filterControls}</div>}
      {previousOffers ? <button className={s.matchCount} onClick={previousOffers.open}>
        {previousOffers.count} matching seller {previousOffers.count===1?"listing":"listings"} for {previousOffers.card.name} {previousOffers.card.collector_number} →
      </button> : filtersActive && <p className={s.help}>Choose a printing to check seller listings against these filters.</p>}
      {pending&&<p className={s.help} role="status">Searching the catalog…</p>}
      {error&&<p className={s.help} role="alert">{error} <button onClick={()=>void search(submitted)}>Retry search</button></p>}
      {result&&<p className={s.help} role="status">{result.needs_set_code ? "This name has many printings. Add the set code before the number." : <>{result.total?result.total.toLocaleString()+" matching printings":"No matching printings"} for “{submitted}”. {!result.total && /^\d+\/\d+$/.test(submitted) && "Add the set code before the collector number."}</>}</p>}
      {!submitted&&!cards.length&&<p className={s.help}>Search by card name or by set and collector number, such as SV4a 236/190. Cards from this chat and your shortlist also appear here.</p>}
      <CurrentCards cards={artworkCards}><div className={s.grid}>{visible.map(card=>{
        const selected=chosen.some(c=>c.card_id===card.card_id);
        return <article className={s.tile} key={card.card_id}><div className={s.identity}><div className={s.art}><CatalogArtwork card={card} lookupReference/></div><button aria-expanded={inspected?.card_id===card.card_id} onClick={()=>setInspected(inspected?.card_id===card.card_id?null:card)}><strong>{card.name}</strong><small>{identity(card)}</small></button></div>
        <div className={s.row}><button className={s.secondary} disabled={!ready} onClick={()=>onSellers(card)}>Find sellers</button>
        <button aria-pressed={selected} disabled={!selected&&chosen.length===2} onClick={()=>toggle(card)}><Columns2 size={15}/>{selected?"Added":"Compare"}</button></div>
        {inspected?.card_id===card.card_id&&<div className={s.inspect}><h3>{card.set_name||card.set_code}</h3>{card.rarity&&<small>{card.rarity}</small>}<Sales card={card} enabled={soldEnabled&&ready} grade={grade}/></div>}</article>;
      })}</div></CurrentCards>
      {result&&(result.offset>0||result.total>result.cards.length)&&<nav className={s.row} aria-label="Catalog result pages">
        {!!result.offset&&<button onClick={()=>void search(submitted,Math.max(0,result.offset-12))}>Previous</button>}
        {result.offset+result.cards.length<result.total&&result.cards.length>0&&<button onClick={()=>void search(submitted,result.offset+result.cards.length)}>Next</button>}
      </nav>}
      {chosen.length>0&&<button className={s.primary} onClick={onCompare}>Compare selected printings ({chosen.length}/2)</button>}
    </>}
  </section>;
}
