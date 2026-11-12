'use strict';
// A single durable CAS epoch brackets every notification's task/tombstone writes.
// This module never initializes the control object: creation is an operator action.
const {randomUUID}=require('node:crypto');
const {identityKeyId,checkedIdentityRecord}=require('./ebayDeletion.cjs');
const FENCE='ebay-deletion/v1/control/notification-fence.json';
const SCHEMA='pot.ebay-notification-fence.v1';
const LEASE_MS=30000,MAX_TIME=4102444800000;
const fields=['schema','identityKeyId','state','pending','owner','leaseUntil'];
const pendingFields=['id','identitySchema','identityKeyId','identities','eventDate','receivedAt'];
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
const time=value=>Number.isSafeInteger(value)&&value>=0&&value<=MAX_TIME;
function unavailable(reason){throw Object.assign(new Error('state_unavailable'),{code:'state_unavailable',reason});}
function pendingValid(value,hashKey){
 if(!exact(value,pendingFields)||typeof value.id!=='string'||!/^[a-f0-9]{64}$/.test(value.id)||
   typeof value.eventDate!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.eventDate)||
   !Number.isFinite(Date.parse(value.eventDate))||!time(value.receivedAt))return false;
 try{checkedIdentityRecord(value,hashKey);return true;}catch{return false;}
}
function validateFence(value,hashKey){
 let keyId;try{keyId=identityKeyId(hashKey);}catch{unavailable('deletion_notification_fence_invalid');}
 if(!exact(value,fields)||value.schema!==SCHEMA||value.identityKeyId!==keyId||
   (value.state==='stable'?value.pending!==null||value.owner!==null||value.leaseUntil!==0:
    value.state!=='writing'||!pendingValid(value.pending,hashKey)||!uuid(value.owner)||
    !time(value.leaseUntil)||value.leaseUntil<=value.pending.receivedAt))unavailable('deletion_notification_fence_invalid');
 return value;
}
function stableFenceValue(hashKey){return {schema:SCHEMA,identityKeyId:identityKeyId(hashKey),state:'stable',pending:null,owner:null,leaseUntil:0};}
async function readFence(queue,hashKey,deadline){
 let row;try{row=await queue.read(FENCE,deadline);}catch{unavailable('deletion_notification_fence_unavailable');}
 if(!row)unavailable('deletion_notification_fence_unavailable');
 validateFence(row.value,hashKey);
 if(typeof row.generation!=='string'||!(/^[1-9]\d{0,31}$/).test(row.generation))unavailable('deletion_notification_fence_invalid');
 return row;
}
async function readStableFence(queue,hashKey,deadline){
 const row=await readFence(queue,hashKey,deadline);
 if(row.value.state!=='stable')unavailable('deletion_notification_fence_busy');
 return row;
}
async function assertStableFence(queue,hashKey,before,deadline){
 const after=await readStableFence(queue,hashKey,deadline);
 if(after.generation!==before.generation)unavailable('deletion_notification_fence_changed');
 return after;
}
const samePending=(a,b)=>a.id===b.id&&a.identitySchema===b.identitySchema&&a.identityKeyId===b.identityKeyId&&
 a.eventDate===b.eventDate&&JSON.stringify(a.identities)===JSON.stringify(b.identities);
function checkedTask(row,job,hashKey){
 if(!row)return;
 checkedIdentityRecord(row.value,hashKey);
 if(row.value.id!==job.id||row.value.eventDate!==job.eventDate||JSON.stringify(row.value.identities)!==JSON.stringify(job.identities))
  unavailable('deletion_notification_fence_conflict');
}
async function checkReceipt(queue,hashKey,job,deadline){
 checkedTask(await queue.read('ebay-deletion/v1/tasks/'+job.id+'.json',deadline),job,hashKey);
 const old=await queue.read('ebay-deletion/v1/tombstones/'+job.id+'.json',deadline);
 if(old){
  checkedIdentityRecord(old.value,hashKey);
  if(Object.keys(old.value).sort().join(',')!=='identities,identityKeyId,identitySchema'||
    JSON.stringify(old.value.identities)!==JSON.stringify(job.identities))unavailable('deletion_notification_fence_conflict');
 }
}
async function persistReceipt(queue,hashKey,pending,deadline){
 const {receivedAt,...job}=pending,name='ebay-deletion/v1/tasks/'+job.id+'.json';
 try{await queue.write(name,{...job,status:'pending',attempts:0,nextAt:receivedAt,createdAt:receivedAt},'0',deadline);}
 catch(error){const old=await queue.read(name,deadline);if(!old)throw error;checkedTask(old,job,hashKey);}
 await require('./ebayDeletionStore.cjs').tombstone(queue,job,deadline);
}
async function commitPending({queue,hashKey,row,pending,instant,persist,beforeClaim,deadline}){
 // Validate immutable receipt data against this captured fence generation.
 await beforeClaim(pending);
 const writing={schema:SCHEMA,identityKeyId:identityKeyId(hashKey),state:'writing',pending,
   owner:randomUUID(),leaseUntil:instant+LEASE_MS};
 validateFence(writing,hashKey);
 let generation;
 try{generation=await queue.write(FENCE,writing,row.generation,deadline);}
 catch(error){
  const observed=await readFence(queue,hashKey,deadline);
  if(observed.value.state!=='writing'||observed.value.owner!==writing.owner||
    observed.value.leaseUntil!==writing.leaseUntil||observed.value.pending.receivedAt!==pending.receivedAt||
    !samePending(observed.value.pending,pending))throw error;
  generation=observed.generation;
 }
 await persist(pending);
 try{await queue.write(FENCE,stableFenceValue(hashKey),generation,deadline);}
 catch(error){
  // A lost commit acknowledgement is safe only after the receipt is durable
  // and a new stable generation is positively observed.
  const observed=await readStableFence(queue,hashKey,deadline);
  if(observed.generation===generation)throw error;
 }
}
async function withNotificationFence({queue,hashKey,notification,persist=job=>persistReceipt(queue,hashKey,job,deadline),
 beforeClaim=job=>checkReceipt(queue,hashKey,job,deadline),now=Date.now,deadline,receiptReceivedAt}){
 const instant=now(),receivedAt=receiptReceivedAt===undefined?instant:receiptReceivedAt;
 if(!time(instant)||instant>MAX_TIME-LEASE_MS||!time(receivedAt)||receivedAt>instant||
   typeof persist!=='function'||typeof beforeClaim!=='function')unavailable('deletion_notification_fence_invalid');
 const desired={id:notification.id,identitySchema:notification.identitySchema,identityKeyId:notification.identityKeyId,
   identities:notification.identities,eventDate:notification.eventDate,receivedAt};
 if(!pendingValid(desired,hashKey))unavailable('deletion_notification_fence_invalid');
 // At most one abandoned predecessor plus this request. An expired lease never
 // discards its pending receipt; another verified request repairs it first.
 for(let turn=0;turn<2;turn++){
  const row=await readFence(queue,hashKey,deadline),instant=now();
  if(!time(instant)||instant>MAX_TIME-LEASE_MS)unavailable('deletion_notification_fence_invalid');
  let pending=desired;
  if(row.value.state==='writing'){
   pending=row.value.pending;
   if(pending.id===desired.id&&!samePending(pending,desired))unavailable('deletion_notification_fence_conflict');
   if(!samePending(pending,desired)&&row.value.leaseUntil>instant)unavailable('deletion_notification_fence_busy');
  }
  // Validate immutable existing receipt data before claiming this generation.
  // A concurrent receiver invalidates the CAS; a known conflicting duplicate
  // therefore cannot poison the global control object with an unrepairable job.
  // CAS serializes receivers across replicas. A stale owner's late operations
  // can only repeat this same immutable pending task/tombstone, never a new one.
  await commitPending({queue,hashKey,row,pending,instant,persist,beforeClaim,deadline});
  if(samePending(pending,desired))return;
 }
 unavailable('deletion_notification_fence_busy');
}
async function recoverExpiredFence({queue,hashKey,now=Date.now,deadline}){
 await require('./ebayDeletionStore.cjs').requireGate(queue,['open','closed','replay'],deadline,hashKey);
 const row=await readFence(queue,hashKey,deadline),instant=now();
 if(!time(instant)||instant>MAX_TIME-LEASE_MS)unavailable('deletion_notification_fence_invalid');
 if(row.value.state==='stable')return {recovered:false};
 if(row.value.leaseUntil>instant)unavailable('deletion_notification_fence_busy');
 // One captured expired receipt only. Renewed/foreign ownership loses CAS;
 // a worker never steals a live lease or follows an unbounded repair chain.
 await commitPending({queue,hashKey,row,pending:row.value.pending,instant,deadline,
  beforeClaim:job=>checkReceipt(queue,hashKey,job,deadline),persist:job=>persistReceipt(queue,hashKey,job,deadline)});
 return {recovered:true};
}
async function ensureFencedReceipt({queue,hashKey,job,now=Date.now,deadline}){
 const pending={id:job.id,identitySchema:job.identitySchema,identityKeyId:job.identityKeyId,identities:job.identities,
  eventDate:job.eventDate,receivedAt:job.createdAt};
 if(!pendingValid(pending,hashKey))unavailable('deletion_notification_fence_invalid');
 const row=await queue.read('ebay-deletion/v1/tombstones/'+job.id+'.json',deadline);
 if(row){
  checkedIdentityRecord(row.value,hashKey);
  if(Object.keys(row.value).sort().join(',')!=='identities,identityKeyId,identitySchema'||
    JSON.stringify(row.value.identities)!==JSON.stringify(job.identities))unavailable('deletion_notification_fence_conflict');
  return {recovered:false};
 }
 await require('./ebayDeletionStore.cjs').requireGate(queue,['open','closed','replay'],deadline,hashKey);
 await withNotificationFence({queue,hashKey,notification:job,now,deadline});
 return {recovered:true};
}
module.exports={FENCE,SCHEMA,LEASE_MS,MAX_TIME,validateFence,readStableFence,assertStableFence,stableFenceValue,withNotificationFence,recoverExpiredFence,ensureFencedReceipt};
