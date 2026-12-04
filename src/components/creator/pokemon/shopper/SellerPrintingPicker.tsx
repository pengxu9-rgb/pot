"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import type {Card} from "@/lib/pokemon/types";
import {pokemonApi} from "../../pokemonClient";
import styles from "./PrivateWorkspace.module.css";
const {variantLabel}=require("@/lib/pokemon/variantLabel.cjs");
const {catalogLanguageQuery}=require("@/lib/pokemon/commerceChat.cjs");
type Page={cards:Card[];total:number;offset:number;needs_set_code?:boolean};
export default function SellerPrintingPicker({language,sources,ready,onChoose,activeCard,seed}:{
  language?:"ja"|"en";sources:string[];ready:boolean;onChoose:(card:Card)=>void;activeCard?:Card|null;seed?:{query:string};
}) {
  const [text,setText]=useState(""),[page,setPage]=useState<Page|null>(null);
  const [pending,setPending]=useState(false),[error,setError]=useState("");
  const running=useRef<AbortController|null>(null),lastQuery=useRef("");
  useEffect(()=>()=>running.current?.abort(),[]);
  const search=useCallback(async(value:string,offset=0)=>{
    if (!ready || !value.trim()) return;
    running.current?.abort();
    const stop=new AbortController();running.current=stop;
    const term=catalogLanguageQuery(value.trim());
    const query=language && !term.toLowerCase().startsWith(language+" ") ? language+" "+term : term;
    lastQuery.current=value.trim();setPending(true);setPage(null);setError("");
    try {
      const result=await pokemonApi<Page>("catalog/search",{q:query,offset,printing_lookup:true},stop.signal);
      if (!stop.signal.aborted) setPage({...result,cards:result.cards.filter(c=>!language||c.language===language)});
    } catch {
      if (!stop.signal.aborted) setError("Couldn’t load the card catalog. Try your search again.");
    } finally {if (!stop.signal.aborted) setPending(false);}
  },[ready,language]);
  const consumed=useRef<typeof seed>(undefined),region=useRef<HTMLElement>(null),field=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!ready || !seed || consumed.current===seed) return;
    consumed.current=seed;
    if(seed.query){setText(seed.query);void search(seed.query);}
    else field.current?.focus();
    region.current?.scrollIntoView?.({block:"nearest"});
  },[seed,ready,search]);
  const current=activeCard && (!language || activeCard.language===language) ? activeCard : null;
  const cards=page?.cards ?? (!pending&&!error&&current?[current]:[]);
  return <section ref={region} className={styles.printingPicker} aria-label="Compare marketplace offers">
    <h3>Compare marketplace offers</h3>
    <p>{sources.join(" · ")}. Choose a printing to check current seller listings.</p>
    <form onSubmit={event=>{event.preventDefault();void search(text);}}>
      <label>Card name or set and number<input ref={field} type="search" value={text} maxLength={180} placeholder="Pikachu or SV4a 236/190"
        onChange={event=>setText(event.target.value)}/></label>
      <button type="submit" disabled={!ready || !text.trim()}>Find printings</button>
    </form>
    {!page && !pending && !error && !current && <button type="button" disabled={!ready} onClick={()=>{
      const example=language==="en"?"Pikachu 025/165":"Pikachu SV4a 236/190";
      setText(example);void search(example);
    }}>Look up {language==="en"?"Pikachu 025/165":"Pikachu SV4a 236/190"} →</button>}
    {pending&&<small role="status">Finding catalog printings…</small>}
    {error&&<small role="alert">{error}</small>}
    {page&&!cards.length&&<small role="status">{page.needs_set_code?"This name has many printings. Add the set code before the number.":"No matching printings. Try a card name or a set and number."}</small>}
    {cards.length>0&&<ul>{cards.map(card=><li key={card.card_id}>
      <button type="button" disabled={!ready} onClick={()=>onChoose(card)}>
        <strong>{card.name}</strong><span>{card.language.toUpperCase()} · {card.set_code} {card.collector_number} · {variantLabel(card.card_id.split(":").slice(3).join(":"))}</span>
        <span>Compare offers →</span>
      </button>
    </li>)}</ul>}
    {page&&(page.offset>0||page.offset+12<page.total)&&<nav aria-label="Printing pages">
      {page.offset>0&&<button onClick={()=>void search(lastQuery.current,Math.max(0,page.offset-12))}>Previous printings</button>}
      {page.offset+12<page.total&&<button onClick={()=>void search(lastQuery.current,page.offset+12)}>More printings</button>}
    </nav>}
  </section>;
}
