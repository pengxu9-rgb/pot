"use client";
import {useEffect,useRef,useState} from "react";
import s from "./MobileAgent.module.css";

const SLOW_MS=8000;
// The page of a card on its way (MobileAgent.tsx `opening`). It takes the focus, and it never leaves the shopper
// waiting without a word: a problem is said here with a way to try again, and so is a wait that grows long.
export default function OpeningCard({name,problem,waiting,onRetry}:{name?:string;problem?:string;waiting?:string;onRetry?:()=>void}){
  const line=useRef<HTMLParagraphElement>(null),[slow,setSlow]=useState(false),[tries,setTries]=useState(0);
  useEffect(()=>{line.current?.focus({preventScroll:true});},[]);
  useEffect(()=>{setSlow(false);const timer=window.setTimeout(()=>setSlow(true),SLOW_MS);return()=>window.clearTimeout(timer);},[problem,waiting,name,tries]);
  return <div className={s.hubNotice}>
    <p ref={line} tabIndex={-1} role="status">{problem?`${name||"This card"} couldn’t open yet.`:`Opening ${name||"the card"}…`}{!problem&&waiting?" "+waiting:""}</p>
    {problem?<p role="alert">{problem}</p>:slow&&<p role="status">This is taking longer than usual.</p>}
    {(problem||slow)&&onRetry&&<button type="button" className={s.secondary} onClick={()=>{setTries(n=>n+1);onRetry();}}>Try again</button>}
  </div>;
}
