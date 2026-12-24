"use strict";
// Provider work runs outside the short conversation-store lease. Never replay it after a lost acknowledgement.
// early: the provider work starts once the chat has accepted the check, while that is still being saved (about a second,
// live 2026-12-24). A check that could not be saved stops it.
// onTiming: how long each part took, for the logs: saving the check, the provider work, saving its answer.
async function runCommerce({begin,invoke,finish,signal,early=false,onTiming}){
  if(typeof begin!=='function'||typeof finish!=='function')throw Error('invalid_commerce_request');
  const times={},from=Date.now();
  const timed=(name,work)=>async(...args)=>{const at=Date.now();try{return await work(...args);}finally{times[name]=Date.now()-at;}};
  try{return await run({begin:timed('begin_ms',begin),invoke:timed('markets_ms',invoke),finish:timed('finish_ms',finish),signal,early});}
  finally{try{onTiming?.({...times,duration_ms:Date.now()-from});}catch{/* a log line never decides a check */}}
}
async function run({begin,invoke,finish,signal,early}){
  const unsaved=new AbortController();let started=null;
  const start=early?reservation=>{if(started)return;started=(async()=>invoke(reservation,unsaved.signal))();started.catch(()=>{});}:undefined;
  let reservation;
  try{reservation=await begin(start);}catch(error){unsaved.abort();throw error;}
  let finishing=false;
  try{
    const value=await (started||invoke(reservation));
    if(signal?.aborted)throw Error('cancelled');
    if(reservation){finishing=true;const ack=await finish(reservation,{response:value});if(ack?.accepted===false)throw Error('commerce_reservation_expired');}
    return value;
  }catch(error){
    if(reservation&&!finishing){finishing=true;try{await finish(reservation,{error:error.code||error.message||'commerce_unavailable'});}catch{/* Explicit read recovers a pending event; no provider retry. */}}
    throw error;
  }
}
module.exports={runCommerce};
