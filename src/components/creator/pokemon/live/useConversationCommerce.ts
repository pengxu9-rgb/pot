"use client";
import {useCallback,useRef} from "react";
import {pokemonApi as api} from "../../pokemonClient";
import type {Conversation} from "@/lib/pokemon/types";
import type {CommerceTransport} from "@/lib/pokemon/commerceTypes";
// Another request of this shopper held their saved state when the check arrived (409 logical_turn_in_progress). When
// the chat shows the check was never recorded, it is sent again under the same request id, which the server records at
// most once. Live 2026-12-16: the check was dropped, the chat stayed empty, and its link opened a blank page.
export const TURN_BUSY_PAUSE_MS=1500,TURN_BUSY_RETRIES=3;
export const TURN_BUSY_TEXT="Pot is still finishing another check in this chat. Wait a few seconds, then try again.";
const {PAGE_OUTDATED_TEXT}=require("@/lib/pokemon/mobileAgent.cjs");
const turnBusy=(error:unknown)=>(error as {code?:string})?.code==="logical_turn_in_progress";
const pause=(signal?:AbortSignal)=>new Promise<void>(resolve=>{
  const done=()=>{clearTimeout(timer);signal?.removeEventListener("abort",done);resolve();};
  const timer=setTimeout(done,TURN_BUSY_PAUSE_MS);
  if(signal?.aborted)done();else signal?.addEventListener("abort",done,{once:true});
});
// What earlier questions asked for, not in a chat yet: a check takes it along (useMobileAgent).
export type UnsavedWords={unsaved:()=>string[];kept:(words:string[])=>void};
export default function useConversationCommerce(thread:Conversation|null,onConversation:(value:Conversation)=>void,onUnavailable:(made?:string)=>void,onBusyChange?:(busy:boolean)=>void,allowTemporaryComparison=false, marketReadPreview=false,words?:UnsavedWords) {
  const latest=useRef(thread),renderedId=useRef(thread?.id),generation=useRef(0);
  const queue=useRef<Promise<void>>(Promise.resolve()),needsSync=useRef<string|null>(null);
  const busyCount=useRef(0),temporaryComparison=useRef(false);
  // The id of the chat the first seller check is making right now, so Stop can name it.
  const making=useRef<string|null>(null);
  const temporaryAllowed=useRef(allowTemporaryComparison);temporaryAllowed.current=allowTemporaryComparison;
  const callbacks=useRef({onConversation,onUnavailable,onBusyChange,words});callbacks.current={onConversation,onUnavailable,onBusyChange,words};
  if(renderedId.current!==thread?.id){
    renderedId.current=thread?.id;temporaryComparison.current=false;
    if(latest.current?.id!==thread?.id){generation.current++;latest.current=thread;}
  }
  if(thread&&latest.current?.id===thread.id&&thread.version>=latest.current.version)latest.current=thread;
  const transport=useCallback<CommerceTransport>(async<T,>(operation:string,payload:unknown,signal?:AbortSignal)=>{
    if (marketReadPreview) {
      if (operation !== "commerce/research") throw Error("This preview supports listing searches only.");
      return api<T>(operation,{...(payload as Record<string,unknown>),comparison_action:crypto.randomUUID()},signal);
    }
    const requestedId=latest.current?.id,mine=generation.current,previous=queue.current;
    busyCount.current++;callbacks.current.onBusyChange?.(true);
    let release!:()=>void;queue.current=new Promise<void>(resolve=>{release=resolve;});
    await previous;
    let id:string|undefined,fresh="",said:string[]=[],temporaryDispatched=false,dispatched=false,reconciled=false,returned=false,value!:T;
    const current=()=>generation.current===mine&&(latest.current?latest.current.id===id:!!fresh);
    // The chat this check was to make isn't there: the check never reached it, and nothing was asked of a marketplace.
    const neverMade=(error:unknown)=>!!fresh&&!latest.current&&(error as {code?:string})?.code==="chat_not_found";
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
      // The chat list is full: a single independent comparison action. A provider failure cannot trigger a second
      // dispatch or a saved order.
      const alone=async()=>{
        temporaryDispatched=true;
        const result=await api<T>(operation,{...(payload as Record<string,unknown>),comparison_action:crypto.randomUUID()},signal);
        if(generation.current!==mine||latest.current!==null||signal?.aborted)throw Error("The check was stopped.");
        return result;
      };
      if(!active){
        const comparison=temporaryAllowed.current && ["commerce/research","commerce/select","commerce/handoff"].includes(operation);
        if(comparison && temporaryComparison.current)return await alone();
        // A first seller check makes its chat itself, in the save that records it: an empty chat made first kept
        // SNKRDUNK and Mercari waiting 5 seconds (live 2026-12-24). Any other step follows a check, so it has a chat.
        if(operation==="commerce/research"){fresh=crypto.randomUUID();making.current=fresh;}
        else{
          active=await api<Conversation>("chat-create",{},signal);
          if(generation.current!==mine||latest.current?.id!==requestedId)throw Error("The conversation changed. Refresh its current check.");
          temporaryComparison.current=false;latest.current=active;callbacks.current.onConversation(active);
        }
      }
      id=active?.id??fresh;
      if(active&&(active.busy||needsSync.current===id)){await reconcile();active=latest.current!;}
      if(signal?.aborted||!current())throw Error("The check was stopped.");
      const version=active?.version??0;
      const requestId=crypto.randomUUID();said=operation==="commerce/research"?callbacks.current.words?.unsaved()||[]:[];
      for(let tries=0;;tries++){
        dispatched=true;reconciled=false;needsSync.current=id;
        try{value=await api<T>(operation,{...(payload as Record<string,unknown>),conversation:{id,version,request_id:requestId,...(fresh?{create:true}:{}),...(said.length?{lookups:said}:{})}},signal);returned=true;callbacks.current.words?.kept(said);break;}
        catch(error){
          if(fresh&&temporaryAllowed.current&&(error as {code?:string})?.code==="workspace_retention_limit"&&!latest.current){
            if(!current()||signal?.aborted)throw Error("The check was stopped.");
            id=undefined;dispatched=false;needsSync.current=null;making.current=null;temporaryComparison.current=true;
            return await alone();
          }
          if(!turnBusy(error)||tries>=TURN_BUSY_RETRIES||signal?.aborted||!current())throw error;
          await pause(signal);
          if(signal?.aborted||!current())throw Error("The check was stopped.");
          // A chat that moved on, or still holds a pending check, may already have this one: never send it twice.
          try{await reconcile();}catch(unread){if(!neverMade(unread))throw error;}
          if(latest.current&&latest.current.version!==version||fresh&&latest.current)throw error;
        }
      }
      if(!current())throw Error("The conversation changed. Refresh its current check.");
      await reconcile();
      if(signal?.aborted)throw new Error("The check was stopped.");
      return value;
    }catch(error){
      if(operation==="commerce/research" && !dispatched && !temporaryDispatched && error && typeof error==="object")
        Object.assign(error,{sellerResearchNotStarted:true});
      if(dispatched&&!reconciled&&current()){
        try{await reconcile();}catch(unread){
          if(neverMade(unread)){needsSync.current=null;if(error&&typeof error==="object")Object.assign(error,{sellerResearchNotStarted:true});}
          // A chat this check made may be there: the page gets its id, so Refresh opens it.
          else if(current())callbacks.current.onUnavailable(latest.current?undefined:fresh||undefined);
        }
        // The server recorded this check and only its first read-back failed. When the retry above read the chat,
        // the page is in sync: keep the result instead of discarding a recorded check. If the retry failed too, the
        // page is unavailable and nothing may continue from this result, so it still fails as before.
        if(returned&&reconciled&&current()&&!signal?.aborted)return value;
      }else if(id&&current()&&!reconciled){callbacks.current.onUnavailable();}
      // A read that ran out of time is not the caller's Stop: never show the browser's abort text (every caller of
      // this transport displays error messages). The same text as useCommerceFlow, which clears it on Refresh.
      if((error as {name?:string})?.name==="AbortError"&&!signal?.aborted)throw Error("This check could not finish. Refresh before continuing.");
      // An older server doesn't let a check make its chat (see useMobileAgent).
      if((fresh||said.length)&&(error as {code?:string})?.code==="invalid_commerce_request"&&!(payload as {product_urls?:unknown})?.product_urls)throw Object.assign(Error(PAGE_OUTDATED_TEXT),{sellerResearchNotStarted:true});
      if(turnBusy(error))throw Object.assign(Error(TURN_BUSY_TEXT),{code:"logical_turn_in_progress"});
      throw error;
    }finally{if(fresh&&making.current===fresh)making.current=null;release();if(--busyCount.current===0)callbacks.current.onBusyChange?.(false);}
  },[marketReadPreview]);
  // making: the chat a first check is making, for Stop. sync: a chat the page has just read, before it draws again.
  return Object.assign(transport,{making:()=>making.current,sync:(value:Conversation)=>{latest.current=value;},isTemporaryComparison:()=>temporaryAllowed.current && temporaryComparison.current,invalidate:()=>{
    generation.current++;temporaryComparison.current=false;needsSync.current=latest.current?.id??null;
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
