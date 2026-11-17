"use client";
import {useCallback,useRef} from "react";
import {pokemonApi as api} from "../../pokemonClient";
import type {Conversation} from "@/lib/pokemon/types";
import type {CommerceTransport} from "@/lib/pokemon/commerceTypes";
export default function useConversationCommerce(thread:Conversation|null,onConversation:(value:Conversation)=>void,onUnavailable:()=>void,onBusyChange?:(busy:boolean)=>void) {
  const latest=useRef(thread),renderedId=useRef(thread?.id),generation=useRef(0);
  const queue=useRef<Promise<void>>(Promise.resolve()),needsSync=useRef<string|null>(null);
  const busyCount=useRef(0);
  const callbacks=useRef({onConversation,onUnavailable,onBusyChange});callbacks.current={onConversation,onUnavailable,onBusyChange};
  if(renderedId.current!==thread?.id){
    renderedId.current=thread?.id;
    if(latest.current?.id!==thread?.id){generation.current++;latest.current=thread;}
  }
  if(thread&&latest.current?.id===thread.id&&thread.version>=latest.current.version)latest.current=thread;
  const transport=useCallback<CommerceTransport>(async<T,>(operation:string,payload:unknown,signal?:AbortSignal)=>{
    const requestedId=latest.current?.id,mine=generation.current,previous=queue.current;
    busyCount.current++;callbacks.current.onBusyChange?.(true);
    let release!:()=>void;queue.current=new Promise<void>(resolve=>{release=resolve;});
    await previous;
    let id:string|undefined,dispatched=false,reconciled=false,returned=false,value!:T;
    const current=()=>generation.current===mine&&latest.current?.id===id;
    // Recovery outlives a closed panel's signal. Reading state never cancels
    // another turn; subsequent admissions wait for this bounded recovery.
    const reconcile=async()=>{
      const c=new AbortController(),timer=setTimeout(()=>c.abort(),8000);
      try{
        const value=await api<Conversation>("chat-get",{id},c.signal);
        if(!current())throw Error("The conversation changed. Refresh its current check.");
        if(value.id!==id||value.version<(latest.current?.version??0))throw Error("Refresh the current conversation before continuing.");
        latest.current=value;callbacks.current.onConversation(value);
        if(value.busy)throw Error("The previous check is still settling on the server. This chat updates when it finishes, or refresh it.");
        needsSync.current=null;reconciled=true;
      }finally{clearTimeout(timer);}
    };
    try{
      if(signal?.aborted)throw Error("The check was stopped.");
      if(generation.current!==mine||latest.current?.id!==requestedId)throw Error("The conversation changed. Refresh its current check.");
      let active=latest.current;
      if(!active){active=await api<Conversation>("chat-create",{},signal);if(generation.current!==mine||latest.current?.id!==requestedId)throw Error("The conversation changed. Refresh its current check.");latest.current=active;callbacks.current.onConversation(active);}
      id=active.id;
      if(active.busy||needsSync.current===id){await reconcile();active=latest.current!;}
      if(signal?.aborted||!current())throw Error("The check was stopped.");
      dispatched=true;reconciled=false;needsSync.current=id;
      value=await api<T>(operation,{...(payload as Record<string,unknown>),conversation:{id,version:active.version,request_id:crypto.randomUUID()}},signal);returned=true;
      if(!current())throw Error("The conversation changed. Refresh its current check.");
      await reconcile();
      if(signal?.aborted)throw new Error("The check was stopped.");
      return value;
    }catch(error){
      if(dispatched&&!reconciled&&current()){
        try{await reconcile();}catch{if(current())callbacks.current.onUnavailable();}
        // The server recorded this check and only its first read-back failed. When the retry above read the chat,
        // the page is in sync: keep the result instead of discarding a recorded check. If the retry failed too, the
        // page is unavailable and nothing may continue from this result, so it still fails as before.
        if(returned&&reconciled&&current()&&!signal?.aborted)return value;
      }else if(id&&current()&&!reconciled){callbacks.current.onUnavailable();}
      // A read that ran out of time is not the caller's Stop: never show the browser's abort text (every caller of
      // this transport displays error messages). The same text as useCommerceFlow, which clears it on Refresh.
      if((error as {name?:string})?.name==="AbortError"&&!signal?.aborted)throw Error("This check could not finish. Refresh before continuing.");
      throw error;
    }finally{release();if(--busyCount.current===0)callbacks.current.onBusyChange?.(false);}
  },[]);
  return Object.assign(transport,{invalidate:()=>{
    generation.current++;needsSync.current=latest.current?.id??null;
  },cancel:()=>{
    const active=latest.current;if(!active)return Promise.resolve();
    const mine=++generation.current,id=active.id;needsSync.current=id;
    busyCount.current++;callbacks.current.onBusyChange?.(true);
    const task=(async()=>{
      const c=new AbortController(),timer=setTimeout(()=>c.abort(),8000);
      const current=()=>generation.current===mine&&latest.current?.id===id;
      try{
        await api("chat-cancel",{id},c.signal);
        const value=await api<Conversation>("chat-get",{id},c.signal);
        if(current()){
          if(value.id!==id||value.version<(latest.current?.version??0))throw Error("Refresh the current conversation before continuing.");
          latest.current=value;callbacks.current.onConversation(value);
          if(value.busy)throw Error("The check is still settling on the server. This chat updates when it finishes, or refresh it.");
          needsSync.current=null;
        }
      }catch(error){if(current())callbacks.current.onUnavailable();throw error;}
      finally{clearTimeout(timer);if(--busyCount.current===0)callbacks.current.onBusyChange?.(false);}
    })();
    // Stop starts immediately. Later admissions wait for Stop and the old IO.
    queue.current=Promise.all([queue.current,task.catch(()=>{})]).then(()=>{});
    return task;
  }});
}
