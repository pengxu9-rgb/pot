"use client";
import {useEffect,useRef,useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import s from "./Live.module.css";

type Result={schema:string;card_id:string;identity_sha256:string;reference:null|{
  provider:"TCGdex"|"Pokémon TCG data"|"Scrydex";native_id:string;thumbnail:string;source_url?:string;
}};
function validProvider(reference:NonNullable<Result["reference"]>) {
  if (reference.provider === "Scrydex") {
    return typeof reference.native_id === "string" && /^mcd[0-9]{2}-[0-9]{1,2}$/.test(reference.native_id) &&
      reference.source_url === "https://scrydex.com/pokemon/cards/pikachu/"+reference.native_id;
  }
  return ["TCGdex","Pokémon TCG data"].includes(reference.provider) && reference.source_url === undefined;
}
export default function ReferenceArtwork({id,identity,name,thumbnail=false}:{id:string;identity:string;name:string;thumbnail?:boolean}) {
  const tile=useRef<HTMLDivElement>(null);
  const [attempt,setAttempt]=useState(0);
  const [result,setResult]=useState<Result["reference"]|undefined>(undefined);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const stop=new AbortController();
    let started=false;
    const load=async()=>{
      if (started || stop.signal.aborted) return;
      started=true;
      try {
        const data=await pokemonApi<Result>("catalog/card",{reference_artwork_card_id:id},stop.signal);
        if (data?.schema!=="pokemon.private-reference-thumbnail.v1" || data.card_id!==id ||
            data.identity_sha256!==identity || (data.reference !== null && (!data.reference ||
              !validProvider(data.reference) ||
              typeof data.reference.thumbnail!=="string" || !/^[A-Za-z0-9+/=]{4,175000}$/.test(data.reference.thumbnail)))) throw Error("invalid reference");
        if (!stop.signal.aborted) setResult(data.reference);
      } catch {if (!stop.signal.aborted) setFailed(true);}
    };
    const element=tile.current;
    if (typeof IntersectionObserver==="undefined" || !element) void load();
    else {
      const observer=new IntersectionObserver(entries=>{
        if (entries.some(entry=>entry.isIntersecting)) {observer.disconnect();void load();}
      });
      observer.observe(element);
      return ()=>{observer.disconnect();stop.abort();};
    }
    return ()=>stop.abort();
  },[id,identity,attempt]);
  return <div ref={tile} data-reference-artwork className={thumbnail?s.thumbnailReference:undefined}>
    <div className={thumbnail?`${s.scan} ${s.thumbnail}`:s.scan}>{result && !failed ? <img src={"data:image/webp;base64,"+result.thumbnail}
      alt={name+" · source-card artwork reference"} onError={()=>setFailed(true)} /> :
      <div className={s.noImage} role="status">{failed ? <>Reference could not load
        <button type="button" onClick={e=>{e.stopPropagation();e.preventDefault();setFailed(false);setResult(undefined);setAttempt(n=>n+1);}}>Retry artwork</button></>
        : result===null ? "No source artwork available" : "Looking up card artwork…"}</div>}</div>
    {!thumbnail && result && !failed && <p className={s.referenceNote}><strong>{result.provider==="Scrydex" ?
      <a href={result.source_url} target="_blank" rel="noopener noreferrer">Scrydex reference</a> :
      result.provider+" reference"}</strong>Finish and edition unverified.{result.provider==="Scrydex" && " Card artwork © Pokémon."}</p>}
  </div>;
}
