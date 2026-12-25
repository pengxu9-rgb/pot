"use client";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {pokemonApi} from "../../pokemonClient";
import s from "./Live.module.css";

type Result={schema:string;card_id:string;identity_sha256:string;reference:null|{
  provider:"TCGdex"|"Pokémon TCG data"|"Scrydex";native_id:string;thumbnail:string;source_url?:string;
}};
export type ReferenceRead = {
  controller: AbortController;
  value: Promise<Result["reference"]>;
  readers: number;
};

function validProvider(reference:NonNullable<Result["reference"]>) {
  if (reference.provider === "Scrydex") {
    return typeof reference.native_id === "string" && /^mcd[0-9]{2}-[0-9]{1,2}$/.test(reference.native_id) &&
      reference.source_url === "https://scrydex.com/pokemon/cards/pikachu/"+reference.native_id;
  }
  return ["TCGdex","Pokémon TCG data"].includes(reference.provider) && reference.source_url === undefined;
}
async function fetchReference(id:string, identity:string, signal:AbortSignal) {
  const data=await pokemonApi<Result>("catalog/card",{reference_artwork_card_id:id},signal);
  if (data?.schema!=="pokemon.private-reference-thumbnail.v1" || data.card_id!==id ||
      data.identity_sha256!==identity || (data.reference !== null && (!data.reference ||
        !validProvider(data.reference) ||
        typeof data.reference.thumbnail!=="string" || !/^[A-Za-z0-9+/=]{4,175000}$/.test(data.reference.thumbnail)))) throw Error("invalid reference");
  return data.reference;
}

export default function ReferenceArtwork({id,identity,name,referenceReads,thumbnail=false,compactCaption=false,fallback}:{
  id:string;identity:string;name:string;referenceReads?:Map<string,ReferenceRead>;thumbnail?:boolean;compactCaption?:boolean;fallback?:ReactNode;
}) {
  const tile=useRef<HTMLDivElement>(null);
  const [attempt,setAttempt]=useState(0);
  const [result,setResult]=useState<Result["reference"]|undefined>(undefined);
  const [failed,setFailed]=useState(false);
  const key=id+"|"+identity;
  const activeRead=useRef<ReferenceRead|null>(null);
  useEffect(()=>{
    let stopped=false;
    const load=async()=>{
      if (activeRead.current || stopped) return;
      let read=referenceReads?.get(key);
      if (!read) {
        const controller=new AbortController();
        read={controller,value:fetchReference(id,identity,controller.signal),readers:0};
        referenceReads?.set(key,read);
      }
      read.readers++;
      activeRead.current=read;
      try {
        const value=await read.value;
        if (!stopped) setResult(value);
      } catch {
        if (referenceReads?.get(key)===read) referenceReads.delete(key);
        if (!stopped) setFailed(true);
      }
    };
    const element=tile.current;
    let observer:IntersectionObserver|undefined;
    if (typeof IntersectionObserver==="undefined" || !element) void load();
    else {
      observer=new IntersectionObserver(entries=>{
        if (entries.some(entry=>entry.isIntersecting)) {observer?.disconnect();void load();}
      });
      observer.observe(element);
    }
    return ()=>{
      stopped=true;
      observer?.disconnect();
      const read=activeRead.current;
      activeRead.current=null;
      if (read && --read.readers===0) {
        read.controller.abort();
        if (referenceReads?.get(key)===read) referenceReads.delete(key);
      }
    };
  },[id,identity,key,attempt,referenceReads]);
  const credit = result && !failed && <small className={s.imageCredit}>{result.provider === "Scrydex"
    ? <><a href={result.source_url} target="_blank" rel="noopener noreferrer">Scrydex reference</a> · Card artwork © Pokémon.</>
    : result.provider + " reference"}</small>;
  if (fallback && (failed || result===null)) return fallback;
  return <div ref={tile} data-reference-artwork className={thumbnail?s.thumbnailReference:undefined}>
    <div className={thumbnail ? `${s.scan} ${s.thumbnail}` : compactCaption ? `${s.scan} ${s.compactScan}` : s.scan}>{result && !failed ? <img src={"data:image/webp;base64,"+result.thumbnail}
      alt={name+" · reference art"} onError={()=>{
        if (activeRead.current && referenceReads?.get(key)===activeRead.current) referenceReads.delete(key);
        setFailed(true);
      }} /> :
      <div className={s.noImage} role="status">{failed ? <>Reference could not load
        <button type="button" onClick={e=>{e.stopPropagation();e.preventDefault();setFailed(false);setResult(undefined);setAttempt(n=>n+1);}}>Retry artwork</button></>
        : result===null ? "No source artwork available" : "Looking up card artwork…"}</div>}
      {compactCaption && !thumbnail && credit}
    </div>
    {(!compactCaption || thumbnail) && (!thumbnail || result?.provider === "Scrydex") && credit}
  </div>;
}
