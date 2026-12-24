"use strict";
const {createHash,randomUUID}=require('node:crypto');
const fs=require('node:fs/promises'),path=require('node:path');
const contract=require('./shopifyBuying.cjs');
const {SCHEMA,AUTHORITY_MS,uuid,digest,integer,timestamp,cardId,exact,validateRequest,validateReference,validateResponse,eligibleOffer,fingerprint,warnings}=contract;
const {productId,variantId,merchantId}=require('./shopifyCatalog.cjs');
const {validateCommerceResponse}=require('./commerceContract.cjs');
const RECORD='pokemon.shopify-choice-reference.v1',RECORD_RETENTION_MS=30*86400000,OPERATION_MS=40000;
const fail=code=>{throw Object.assign(Error(code),{code});};
const iso=ms=>new Date(ms).toISOString();
const copy=v=>structuredClone(v);
const noBns=async()=>({status:'unavailable',code:'provider_unavailable',message:'BNS quotes are not enabled for this Shopify choice.'});
function enabled(env=process.env){
 const flag=env.POKEMON_SHOPIFY_BUYING_ENABLED;
 if(flag===undefined||flag==='false')return false;
 if(flag!=='true'||!require('./shopifyCatalogServer.cjs').enabled(env))fail('invalid_shopify_buying_configuration');
 return true;
}
const nullableKeys=['choice_id','card_id','product_id','variant_id','merchant_id','fingerprint','candidate_fingerprint','observed_at','selected_at','expires_at'];
function validateStored(value,conversation){
 const keys=['schema','id','conversation_id','version','retention_expires_at','expiresAt','operation_id','operation_expires_at',...nullableKeys];
 if(!exact(value,keys)||value.schema!==RECORD||!uuid(value.id)||value.id!==conversation||value.conversation_id!==conversation||!integer(value.version)||!timestamp(value.retention_expires_at)||!Number.isFinite(value.expiresAt)||Date.parse(value.retention_expires_at)!==value.expiresAt||!(value.operation_id===null&&value.operation_expires_at===null||uuid(value.operation_id)&&timestamp(value.operation_expires_at)))fail('shopify_choice_state_unavailable');
 if(value.choice_id===null){if(nullableKeys.some(k=>value[k]!==null))fail('shopify_choice_state_unavailable');}
 else validateReference(reference(value));
 return value;
}
function reference(record){
 if(!record?.choice_id)return null;
 return Object.fromEntries(['choice_id','version','conversation_id','card_id','product_id','variant_id','merchant_id','fingerprint','candidate_fingerprint','observed_at','selected_at','expires_at','retention_expires_at'].map(k=>[k,record[k]]));
}
function empty(conversation,version,retention){
 return {schema:RECORD,id:conversation,conversation_id:conversation,version,retention_expires_at:iso(retention),expiresAt:retention,operation_id:null,operation_expires_at:null,...Object.fromEntries(nullableKeys.map(k=>[k,null]))};
}
function withdrawReference(record){
 validateStored(record,record?.conversation_id);
 // Keep the generation-visible version, including an already empty record.
 // Deleting it would let an older null/version-zero selection publish again.
 return empty(record.conversation_id,record.version+1,record.expiresAt);
}
function isWithdrawal(previous,next,id){
 try{
  validateStored(previous,id);validateStored(next,id);
  const expected=withdrawReference(previous);
  return Object.keys(expected).every(k=>next[k]===expected[k]);
 }catch{return false;}
}
function sameChoice(record,request){return (record?.choice_id??null)===request.choice_id&&(record?.version??0)===request.version;}
// A listing the hub sets aside (another printing, a title naming another rarity, a multi-card lot, a grade other than the
// one asked for) gets no choice, checkout link or Buy&Ship details. The hub's own assessment decides, on the fresh read.
// The grade is the page's: without one (an older page), every reason but the grade still applies. Certificate record
// lookups stay with the page, which refuses those rows itself (2026-12-10: the server refused identity conflicts only).
function refuseSetAside(offer,cardId,now,requestedGrade=''){
 // A sold or unavailable listing never gets here: eligibleOffer refuses it first (shopify_choice_offer_unavailable).
 if(require('./comparisonQuality.cjs').comparisonAssessment(offer,cardId,now,undefined,requestedGrade).section==='excluded')fail('shopify_choice_set_aside');
}
function exactTriple(offer,target){
 const e=offer?.shopify_catalog;
 if(offer?.card_id!==target.card_id||offer.source!=='shopify'||e?.product_id!==target.product_id||e?.variant_id!==target.variant_id||e?.merchant_id!==target.merchant_id)fail('shopify_choice_identity_changed');
}
function createFileStore({directory}){
 const root=path.resolve(directory);
 const file=(owner,kind,id)=>{
  if(!/^[a-f0-9]{64}$/.test(owner)||!['chats','shopify_choices'].includes(kind)||!uuid(id))fail('invalid_shopify_choice_request');
  return path.join(root,owner,kind,id+'.json');
 };
 return {
  async get(owner,kind,id){try{return JSON.parse(await fs.readFile(file(owner,kind,id),'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}},
  async put(owner,kind,id,value){
   if(kind!=='shopify_choices')fail('invalid_shopify_choice_request');validateStored(value,id);
   const target=file(owner,kind,id),temporary=target+'.'+randomUUID()+'.tmp';
   await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
   try{await fs.writeFile(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});await fs.rename(temporary,target);}finally{await fs.rm(temporary,{force:true});}
  },
  async delete(owner,kind,id){if(kind!=='shopify_choices')fail('invalid_shopify_choice_request');await fs.rm(file(owner,kind,id),{force:true});},
 };
}
// transaction: a step that may write. reading: one that only reads the saved choice; it falls back to a locked step itself
// when the read finds something to clear away.
function createService({authenticate,store,transaction,reading,getCard,readOffer,quoteBns=noBns,now=Date.now,randomId=randomUUID,isEnabled=enabled}){
 if(!authenticate||!store||!getCard||!readOffer)throw Error('invalid_shopify_choice_configuration');
 const localLocks=new Set();
 transaction=transaction||(async(owner,_conversation,work)=>{
  if(localLocks.has(owner))fail('logical_turn_in_progress');localLocks.add(owner);
  try{return await work();}finally{localLocks.delete(owner);}
 });
 reading=reading||transaction;
 async function owner(context){
  let principal;try{principal=await authenticate(context);}catch{fail('collector_caller_denied');}
  if(typeof principal?.id!=='string'||!principal.id||principal.id.length>200)fail('collector_caller_denied');
  return createHash('sha256').update(principal.id).digest('hex');
 }
 async function state(owner,conversation,work,options={},turn=transaction){
  if(!isEnabled())fail('shopify_buying_disabled');
  return turn(owner,conversation,async()=>{
   options.signal?.throwIfAborted();
   const doc=await store.get(owner,'chats',conversation);
   if(!doc||doc.id!==conversation||!Number.isFinite(doc.expiresAt)||doc.expiresAt<=now())fail('chat_not_found');
   if(doc.pending||doc.commercePending)fail('logical_turn_in_progress');
   const raw=await store.get(owner,'shopify_choices',conversation);
   let record=raw?validateStored(raw,conversation):null;
   if(record?.choice_id&&Date.parse(record.selected_at)>now())fail('shopify_choice_state_unavailable');
   if(record&&record.expiresAt<=now()){await store.delete(owner,'shopify_choices',conversation);record=null;}
   return work(doc,record);
  },options);
 }
 function response(record,status,extra={}){
  return validateResponse({schema:SCHEMA,status,version:record?.version??0,busy:!!record?.operation_id&&Date.parse(record.operation_expires_at)>now(),choice:reference(record),...extra});
 }
 // Asked on every opened chat, and every few seconds while a check runs in it. That the chat is gone, or has a check
 // running, is an answer like any other: thrown inside the step, it would be asked again under the lock.
 async function current(user,conversation,options){
  const refused=['chat_not_found','logical_turn_in_progress'];
  const seen=await state(user,conversation,(_doc,record)=>response(record,!record?.choice_id?'empty':Date.parse(record.expires_at)<=now()?'expired':'needs_recheck'),options,
   (owner,id,step,rest)=>reading(owner,id,async()=>{try{return await step();}catch(error){if(refused.includes(error?.code))return {refused:error.code};throw error;}},rest));
  if(seen.refused)fail(seen.refused);
  return seen;
 }
 async function fresh(target,signal){
  if(!isEnabled())fail('shopify_buying_disabled');
  signal?.throwIfAborted();const result=await getCard(target.card_id,signal),card=result?.card||result;
  if(card?.card_id!==target.card_id)fail('shopify_choice_identity_changed');
  if(!isEnabled())fail('shopify_buying_disabled');
  const research=await readOffer({card_id:target.card_id,query:require('./commerceChat.cjs').cardResearchQuery(card),platforms:['shopify'],shopify_request:{product_id:target.product_id,variant_id:target.variant_id,merchant_id:target.merchant_id}},{card,signal});
  signal?.throwIfAborted();validateCommerceResponse('research',research);
  if(research.card_id!==target.card_id||research.offers.length!==1)fail('shopify_choice_identity_changed');
  const offer=research.offers[0];exactTriple(offer,target);eligibleOffer(offer,now());
  return {offer,fingerprint:await fingerprint(offer)};
 }
 async function invoke(context,payload,options={}){
  if(!isEnabled())fail('shopify_buying_disabled');
  const request=validateRequest(payload),user=await owner(context),conversation=request.conversation_id;
  if(request.action==='current')return current(user,conversation,options);
  if(request.action==='clear')return state(user,conversation,async(doc,record)=>{
   if(!sameChoice(record,request))fail('shopify_choice_version_conflict');
   const tombstone=empty(conversation,(record?.version??0)+1,Math.min(doc.expiresAt,now()+RECORD_RETENTION_MS));
   await store.put(user,'shopify_choices',conversation,tombstone);return response(tombstone,'empty');
  },options);
  // This record reservation is not an owner lease. Network work runs after the
  // short transaction completes, and clear may supersede it at any point.
  const reservation=await state(user,conversation,async(doc,record)=>{
   if(!sameChoice(record,request))fail('shopify_choice_version_conflict');
   if(record?.operation_id&&Date.parse(record.operation_expires_at)>now())fail('shopify_choice_busy');
   if(request.action!=='select'&&(!record?.choice_id||Date.parse(record.expires_at)<=now()))fail('shopify_choice_expired');
   const next=copy(record||empty(conversation,0,Math.min(doc.expiresAt,now()+RECORD_RETENTION_MS)));
   next.version++;next.operation_id=randomId();next.operation_expires_at=iso(Math.min(now()+OPERATION_MS,options.deadline||Infinity));
   if(Date.parse(next.operation_expires_at)<=now())fail('shopify_choice_expired');
   await store.put(user,'shopify_choices',conversation,next);
   return {record:next,conversationVersion:doc.version,target:request.action==='select'?request:next,operation:next.operation_id};
  },options);
  // Only reads: the last step below checks the same again under the lock, where it counts.
  const stillCurrent=()=>state(user,conversation,(doc,record)=>{
   if(record?.operation_id!==reservation.operation||record.version!==reservation.record.version||doc.version!==reservation.conversationVersion||Date.parse(record.operation_expires_at)<=now())fail('shopify_choice_version_conflict');
   return record;
  },options,reading);
  try{
   const result=await fresh(reservation.target,options.signal);await stillCurrent();
   if(contract.BUYING_ACTIONS.includes(request.action))refuseSetAside(result.offer,reservation.target.card_id,now(),request.requested_grade);
   const previous=reservation.record,confirm=request.action==='confirm';
   const needsConfirm=request.action==='select'?result.fingerprint!==request.expected_fingerprint:confirm?result.fingerprint!==request.expected_fingerprint:result.fingerprint!==previous.fingerprint||previous.candidate_fingerprint!==null;
   let direct,bns;
   if(!needsConfirm&&request.action==='direct'){
    const candidate=result.offer.shopify_catalog.checkout_url,validate=require('./shopifyCatalog.cjs').merchantCheckoutUrl;
    const url=typeof validate==='function'?validate(candidate,result.offer.seller?.url,previous.variant_id):null;
    direct={status:url?'ready':'unavailable',checkout_url:url||null};
   }
   if(!needsConfirm&&request.action==='bns'){
    await stillCurrent();options.signal?.throwIfAborted();
    bns=await quoteBns({card_id:previous.card_id,offer:copy(result.offer),destination:copy(request.destination),...(request.variant_key?{variant_key:request.variant_key}:{}),signal:options.signal,deadline:options.deadline});
    options.signal?.throwIfAborted();
    contract.validateBns(bns,result.offer,request.destination);
   }
   // Awaited here, so a last step that fails still releases the reservation below (review 2026-12-24).
   return await state(user,conversation,async(doc,record)=>{
    if(record?.operation_id!==reservation.operation||record.version!==previous.version||doc.version!==reservation.conversationVersion||Date.parse(record.operation_expires_at)<=now())fail('shopify_choice_version_conflict');
    if(request.action!=='select'&&Date.parse(record.expires_at)<=now())fail('shopify_choice_expired');
    eligibleOffer(result.offer,now());
    const next=copy(record);next.version++;next.operation_id=null;next.operation_expires_at=null;
    if(request.action==='select'){
     for(const key of ['card_id','product_id','variant_id','merchant_id'])next[key]=request[key];
     const selectedAt=now();
     next.choice_id=randomId();next.selected_at=iso(selectedAt);next.expires_at=iso(Math.min(selectedAt+AUTHORITY_MS,doc.expiresAt));
     next.fingerprint=request.expected_fingerprint;
    }
    next.observed_at=result.offer.observed_at;
    next.candidate_fingerprint=needsConfirm?result.fingerprint:null;
    if(confirm&&!needsConfirm)next.fingerprint=result.fingerprint;
    let status=needsConfirm?'needs_confirmation':'selected';
    if(direct)status=direct.status==='ready'?'direct_ready':'direct_unavailable';
    if(bns)status=bns.status==='manual'?'bns_manual':'bns_unavailable';
    const value=response(next,status,{offer:result.offer,warnings:warnings(result.offer),...(direct?{direct}:{}),...(bns?{bns}:{})});
    await store.put(user,'shopify_choices',conversation,next);return value;
   },options);
  }catch(error){
   // A failed request cannot extend authority or restore a superseded choice. Up to 12 s where the request has the time
   // left: this step waits its turn too, and skipping it leaves the choice busy until the reservation runs out.
   const time=Math.max(6000,Math.min(12000,(options.deadline||0)+6000-now()));
   try{await state(user,conversation,async(_doc,record)=>{
    if(record?.operation_id!==reservation.operation)return;
    const next={...record,version:record.version+1,operation_id:null,operation_expires_at:null};await store.put(user,'shopify_choices',conversation,next);
   },{signal:AbortSignal.timeout(time),deadline:now()+time});}catch{/* The finite reservation expires; no replay or provider retry. */}
   throw error;
  }
 }
 return {invoke};
}
module.exports={enabled,createService,createFileStore,validateStored,reference,withdrawReference,isWithdrawal,RECORD_RETENTION_MS,OPERATION_MS};
