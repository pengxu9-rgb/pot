'use strict';
// Independent authority is deliberately outside the restorable task bucket.
// This detects queue rollback only while this head/ledger remain independently
// preserved. It is not protection against rollback of both authorities.
const {createHash,randomUUID}=require('node:crypto');
const {identityKeyId,checkedIdentityRecord}=require('./ebayDeletion.cjs');
const {getObjectBackendIdentity}=require('./googleObjectBackend.cjs');
const HEAD='ebay-deletion-authority/v1/control/head.json';
const RECEIPTS='ebay-deletion-authority/v1/receipts/';
const HEAD_SCHEMA='pot.ebay-deletion-authority-head.v1';
const RECEIPT_SCHEMA='pot.ebay-deletion-authority-receipt.v1';
const ROOT='ebay-deletion/v1/tombstones/';
const TASKS='ebay-deletion/v1/tasks/';
const LEASE_MS=30000,MAX_TIME=4102444800000,MAX_COUNT=1000000;
const READ_CONCURRENCY=16;
const ZERO='0'.repeat(64),HEX=/^[a-f0-9]{64}$/,GEN=/^[1-9][0-9]{0,31}$/;
const RECEIPT_FIELDS=['id','identitySchema','identityKeyId','identities','eventDate','receivedAt'];
const HEAD_FIELDS=['schema','identityKeyId','queueBinding','authorityBinding','count','digest','state','pending','owner','leaseUntil'];
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const time=v=>Number.isSafeInteger(v)&&v>=0&&v<=MAX_TIME;
const generation=v=>typeof v==='string'&&GEN.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
function fail(reason){throw Object.assign(new Error('state_unavailable'),{code:'state_unavailable',reason});}
function checkedStone(v,key){
 if(!exact(v,['identitySchema','identityKeyId','identities']))fail('deletion_authority_receipt_invalid');
 try{checkedIdentityRecord(v,key);}catch{fail('deletion_authority_receipt_invalid');}
 if(JSON.stringify(v.identities)!==JSON.stringify([...v.identities].sort()))fail('deletion_authority_receipt_invalid');
 return v;
}
function receiptValue(v,key){
 if(!exact(v,RECEIPT_FIELDS)||!HEX.test(v.id)||!time(v.receivedAt)||typeof v.eventDate!=='string'||
   !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(v.eventDate)||!Number.isFinite(Date.parse(v.eventDate)))fail('deletion_authority_receipt_invalid');
 checkedStone({identitySchema:v.identitySchema,identityKeyId:v.identityKeyId,identities:v.identities},key);
 return v;
}
const sameReceipt=(a,b)=>RECEIPT_FIELDS.every(k=>JSON.stringify(a[k])===JSON.stringify(b[k]));
const sameNotification=(a,b)=>a.id===b.id&&a.identitySchema===b.identitySchema&&a.identityKeyId===b.identityKeyId&&a.eventDate===b.eventDate&&JSON.stringify(a.identities)===JSON.stringify(b.identities);
function leafHash(id,value,key){
 if(typeof id!=='string'||!HEX.test(id))fail('deletion_authority_receipt_invalid');
 const stone=checkedStone(value,key);
 return createHash('sha256').update(JSON.stringify(['pot.ebay-authority-leaf.v1',id,stone.identitySchema,stone.identityKeyId,stone.identities])).digest('hex');
}
function xorDigest(a,b){
 if(!HEX.test(a)||!HEX.test(b))fail('deletion_authority_proof_invalid');
 const x=Buffer.from(a,'hex'),y=Buffer.from(b,'hex');for(let n=0;n<x.length;n++)x[n]^=y[n];return x.toString('hex');
}
function proof(rows,key){
 if(!Array.isArray(rows)||rows.length>MAX_COUNT)fail('deletion_authority_proof_invalid');
 let digest=ZERO;const ids=new Set();
 for(const row of rows){
  if(!exact(row,['id','identitySchema','identityKeyId','identities'])||ids.has(row.id))fail('deletion_authority_proof_invalid');
  ids.add(row.id);digest=xorDigest(digest,leafHash(row.id,{identitySchema:row.identitySchema,identityKeyId:row.identityKeyId,identities:row.identities},key));
 }
 return {count:rows.length,digest};
}
function backendBindings(queue,authority){
 const q=getObjectBackendIdentity(queue),a=getObjectBackendIdentity(authority);
 if(!q||!a||q.provider!=='gcs'||a.provider!=='gcs'||q.bucket===a.bucket||q.identitySha256===a.identitySha256)fail('deletion_authority_backend_invalid');
 return {queueBinding:q.identitySha256,authorityBinding:a.identitySha256};
}
// Every lane runs one object read at a time. A first failure stops admission of
// new work; all already admitted reads settle before any result is returned.
// Callers retain the same shared deadline and post-read control observations.
async function boundedReads(values,read,{concurrency=READ_CONCURRENCY,budget=()=>{}}={}){
 if(!Array.isArray(values)||typeof read!=='function'||typeof budget!=='function'||
   !Number.isSafeInteger(concurrency)||concurrency<1||concurrency>READ_CONCURRENCY)fail('deletion_authority_configuration');
 const results=new Array(values.length);let next=0,failed=false,failure;
 const check=()=>{if(failed)throw failure;budget();};
 const lane=async()=>{
  while(!failed){
   try{
    check();if(next>=values.length)return;const index=next++;
    results[index]=await read(values[index],index,check);check();
   }catch(error){if(!failed){failed=true;failure=error;}return;}
  }
 };
 await Promise.all(Array.from({length:Math.min(concurrency,values.length)},lane));
 if(failed)throw failure;budget();return results;
}
function createDeletionAuthority({queue,authority,hashKey,now=Date.now,persistQueue,maxPages=5,maxRecords=1000,readConcurrency=READ_CONCURRENCY}){
 const bindings=backendBindings(queue,authority),keyId=identityKeyId(hashKey);
 if(typeof now!=='function'||!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>10||!Number.isSafeInteger(maxRecords)||maxRecords<1||maxRecords>2000||
   !Number.isSafeInteger(readConcurrency)||readConcurrency<1||readConcurrency>READ_CONCURRENCY)fail('deletion_authority_configuration');
 if(persistQueue!==undefined&&typeof persistQueue!=='function')fail('deletion_authority_configuration');
 const persist=persistQueue||((receipt,{deadline})=>require('./ebayNotificationFence.cjs').withNotificationFence({queue,hashKey,notification:receipt,receiptReceivedAt:receipt.receivedAt,now,deadline,
  // A queue-only rollback may restore an old or fabricated pending fence.
  // Neither a receiver nor a worker may turn it into a new trusted task.
  beforeClaim:async pending=>{const enrolled=await ledger(pending.id,deadline);if(!enrolled||!sameReceipt(enrolled,pending))fail('deletion_authority_unenrolled_pending');await queueReceipt(enrolled,deadline);}}));
 const stableValue=(count=0,digest=ZERO)=>({schema:HEAD_SCHEMA,identityKeyId:keyId,...bindings,count,digest,state:'stable',pending:null,owner:null,leaseUntil:0});
 function checkedHead(v){
  if(!exact(v,HEAD_FIELDS)||v.schema!==HEAD_SCHEMA||v.identityKeyId!==keyId||v.queueBinding!==bindings.queueBinding||v.authorityBinding!==bindings.authorityBinding||
    !Number.isSafeInteger(v.count)||v.count<0||v.count>MAX_COUNT||!HEX.test(v.digest)||v.count===0&&v.digest!==ZERO)fail('deletion_authority_head_invalid');
  if(v.state==='stable'){
   if(v.pending!==null||v.owner!==null||v.leaseUntil!==0)fail('deletion_authority_head_invalid');
  }else{
   if(v.state!=='writing'||!exact(v.pending,['receipt','append'])||typeof v.pending.append!=='boolean'||!uuid(v.owner)||!time(v.leaseUntil)||
      v.pending.append&&v.count===MAX_COUNT)fail('deletion_authority_head_invalid');
   receiptValue(v.pending.receipt,hashKey);
   if(v.leaseUntil<=v.pending.receipt.receivedAt)fail('deletion_authority_head_invalid');
  }
  return v;
 }
 const budget=deadline=>{if(deadline!==undefined&&(!Number.isFinite(deadline)||now()>=deadline))fail('deletion_authority_deadline');};
 async function readHead(deadline){
  budget(deadline);let r;try{r=await authority.read(HEAD,deadline);}catch{fail('deletion_authority_unavailable');}budget(deadline);
  if(!r||!generation(r.generation))fail('deletion_authority_unavailable');checkedHead(r.value);return r;
 }
 async function readStable({deadline}={}){const r=await readHead(deadline);if(r.value.state!=='stable')fail('deletion_authority_busy');return r;}
 async function assertStable(before,{deadline}={}){
  if(!before||!generation(before.generation))fail('deletion_authority_head_invalid');checkedHead(before.value);
  if(before.value.state!=='stable')fail('deletion_authority_busy');
  const after=await readStable({deadline});if(after.generation!==before.generation)fail('deletion_authority_changed');return after;
 }
 async function assertProof(rows,before,{deadline}={}){
  if(!Array.isArray(rows)||rows.length>maxRecords)fail('deletion_authority_scan_bound');
  const snapshot=structuredClone(rows),p=proof(snapshot,hashKey);checkedHead(before?.value);
  if(p.count!==before.value.count||p.digest!==before.value.digest)fail('deletion_authority_queue_mismatch');
  // XOR/count is an inexpensive rollback check, not an authenticated multiset
  // commitment. A chosen balanced set of replacements can collide by GF(2)
  // linear algebra. Every unique queue ID must independently match its exact
  // immutable authority receipt; count then establishes complete membership.
  await boundedReads(snapshot,async(row,_index,check)=>{
   const receipt=await ledger(row.id,deadline);check();
   if(!receipt||receipt.identitySchema!==row.identitySchema||receipt.identityKeyId!==row.identityKeyId||
     JSON.stringify(receipt.identities)!==JSON.stringify(row.identities))fail('deletion_authority_membership_invalid');
   // A suppression stone alone cannot prove that the durable physical-erasure
   // task survived a queue rollback. Never renew health or read admission for
   // an authority receipt whose original matching task is absent/corrupt.
   if(!(await queueReceipt(receipt,deadline,{check})).complete)fail('deletion_authority_queue_incomplete');
  },{concurrency:readConcurrency,budget:()=>budget(deadline)});
  return assertStable(before,{deadline});
 }
 async function gate(deadline,modes=['open','closed','replay']){return require('./ebayDeletionStore.cjs').requireGate(queue,modes,deadline,hashKey);}
 function makeReceipt(v,receivedAt){
  return receiptValue({id:v.id,identitySchema:v.identitySchema,identityKeyId:v.identityKeyId,identities:Array.isArray(v.identities)?[...v.identities].sort():v.identities,eventDate:v.eventDate,receivedAt},hashKey);
 }
 async function ledger(id,deadline){
  budget(deadline);const row=await authority.read(RECEIPTS+id+'.json',deadline);budget(deadline);if(!row)return null;
  if(!generation(row.generation)||!exact(row.value,['schema','receipt'])||row.value.schema!==RECEIPT_SCHEMA)fail('deletion_authority_receipt_invalid');
  receiptValue(row.value.receipt,hashKey);if(row.value.receipt.id!==id)fail('deletion_authority_receipt_invalid');return row.value.receipt;
 }
 async function queueReceipt(receipt,deadline,{mustBeAbsent=false,check=()=>budget(deadline)}={}){
  check();const task=await queue.read(TASKS+receipt.id+'.json',deadline);check();
  const stone=await queue.read(ROOT+receipt.id+'.json',deadline);check();
  if(mustBeAbsent&&(task||stone))fail('deletion_authority_legacy_receipt');
  if(task){
   const v=task.value;
   if(!v||!sameNotification(v,receipt)||v.createdAt!==receipt.receivedAt)fail('deletion_authority_queue_conflict');
   try{checkedIdentityRecord(v,hashKey);}catch{fail('deletion_authority_queue_conflict');}
  }
  if(stone){checkedStone(stone.value,hashKey);if(JSON.stringify(stone.value.identities)!==JSON.stringify(receipt.identities))fail('deletion_authority_queue_conflict');}
  return {complete:!!task&&!!stone};
 }
 async function commit(row,pending,deadline){
  budget(deadline);const instant=now();if(!time(instant)||instant>MAX_TIME-LEASE_MS||instant<pending.receipt.receivedAt)fail('deletion_authority_clock');
  // Validate before publishing writing: a known conflicting duplicate cannot
  // poison the global head with a receipt that can never be repaired.
  await gate(deadline);await queueReceipt(pending.receipt,deadline);
  const prior=await ledger(pending.receipt.id,deadline);
  if(prior&&!sameReceipt(prior,pending.receipt)||!pending.append&&!prior)fail('deletion_authority_receipt_conflict');
  const writing={...row.value,state:'writing',pending,owner:randomUUID(),leaseUntil:instant+LEASE_MS};checkedHead(writing);
  let generation;
  try{generation=await authority.write(HEAD,writing,row.generation,deadline);}
  catch(error){const seen=await readHead(deadline);if(JSON.stringify(seen.value)!==JSON.stringify(writing))throw error;generation=seen.generation;}
  if(!prior){
   try{await authority.write(RECEIPTS+pending.receipt.id+'.json',{schema:RECEIPT_SCHEMA,receipt:pending.receipt},'0',deadline);}
   catch(error){const seen=await ledger(pending.receipt.id,deadline);if(!seen||!sameReceipt(seen,pending.receipt))throw error;}
  }
  await persist(pending.receipt,{deadline});
  const complete=await queueReceipt(pending.receipt,deadline);if(!complete.complete)fail('deletion_authority_queue_incomplete');
  const expected=stableValue(row.value.count+(pending.append?1:0),pending.append?xorDigest(row.value.digest,leafHash(pending.receipt.id,{identitySchema:pending.receipt.identitySchema,identityKeyId:pending.receipt.identityKeyId,identities:pending.receipt.identities},hashKey)):row.value.digest);
  try{await authority.write(HEAD,expected,generation,deadline);}
  catch(error){const seen=await readStable({deadline});if(seen.generation===generation||JSON.stringify(seen.value)!==JSON.stringify(expected))throw error;}
  return {recovered:true};
 }
 async function accept(notification,{deadline}={}){
  // This entry point is for the already-signature-verified receiver only.
  const instant=now();if(!time(instant)||instant>MAX_TIME-LEASE_MS)fail('deletion_authority_clock');
  const desired=makeReceipt(notification,instant);
  for(let turn=0;turn<2;turn++){
   const row=await readHead(deadline);
   if(row.value.state==='writing'){
    if(!sameNotification(row.value.pending.receipt,desired)&&row.value.leaseUntil>now())fail('deletion_authority_busy');
    if(row.value.pending.receipt.id===desired.id&&!sameNotification(row.value.pending.receipt,desired))fail('deletion_authority_receipt_conflict');
    // Even the same notification never steals an active authority lease.
    if(row.value.leaseUntil>now())fail('deletion_authority_busy');
    await commit(row,row.value.pending,deadline);
    if(sameNotification(row.value.pending.receipt,desired))return {recovered:true};
    continue;
   }
   const old=await ledger(desired.id,deadline);
   if(old&&!sameNotification(old,desired))fail('deletion_authority_receipt_conflict');
   const receipt=old||desired;
   await queueReceipt(receipt,deadline,{mustBeAbsent:!old});
   if(old&&(await queueReceipt(old,deadline)).complete){await assertStable(row,{deadline});return {recovered:false};}
   return commit(row,{receipt,append:!old},deadline);
  }
  fail('deletion_authority_busy');
 }
 async function recover({deadline}={}){
  await gate(deadline);const row=await readHead(deadline);
  if(row.value.state==='stable'){
   budget(deadline);const fenceModule=require('./ebayNotificationFence.cjs'),fence=await queue.read(fenceModule.FENCE,deadline);
   if(!fence||!generation(fence.generation))fail('deletion_authority_queue_mismatch');fenceModule.validateFence(fence.value,hashKey);
   if(fence.value.state==='stable')return {recovered:false};
   if(fence.value.leaseUntil>now())fail('deletion_authority_busy');
   const receipt=await ledger(fence.value.pending.id,deadline);
   if(!receipt||!sameReceipt(receipt,fence.value.pending))fail('deletion_authority_unenrolled_pending');
   return commit(row,{receipt,append:false},deadline);
  }
  if(row.value.leaseUntil>now())fail('deletion_authority_busy');
  return commit(row,row.value.pending,deadline);
 }
 async function ensureReceipt(job,{deadline}={}){
  const desired=makeReceipt(job,job.createdAt);await gate(deadline);
  let row=await readHead(deadline);
  if(row.value.state==='writing'){
   if(row.value.leaseUntil>now())fail('deletion_authority_busy');
   await commit(row,row.value.pending,deadline);row=await readStable({deadline});
  }
  const old=await ledger(desired.id,deadline);
  if(!old||!sameReceipt(old,desired))fail('deletion_authority_unenrolled_task');
  if((await queueReceipt(old,deadline)).complete){await assertStable(row,{deadline});return {recovered:false};}
  return commit(row,{receipt:old,append:false},deadline);
 }
 async function restoreQueue({maintenanceConfirmed=false,deadline}={}){
  if(maintenanceConfirmed!==true)fail('deletion_maintenance_required');
  const beforeGate=await gate(deadline,['closed','replay']),before=await readStable({deadline});
  let cursor=null;const cursors=new Set(),seen=new Set(),receipts=[];
  for(let page=0;page<maxPages;page++){
   budget(deadline);const p=await authority.listPage(RECEIPTS,cursor||undefined,deadline);
   if(!p||!Array.isArray(p.names)||p.names.length>200||new Set(p.names).size!==p.names.length)fail('deletion_authority_scan_invalid');
   for(const name of p.names){
    const match=typeof name==='string'&&new RegExp('^'+RECEIPTS+'([a-f0-9]{64})\\.json$').exec(name);
    if(!match||seen.has(match[1])||seen.size>=maxRecords)fail('deletion_authority_scan_bound');
    seen.add(match[1]);const receipt=await ledger(match[1],deadline);if(!receipt)fail('deletion_authority_receipt_invalid');receipts.push(receipt);
   }
   cursor=p.cursor??null;if(cursor===null)break;
   if(typeof cursor!=='string'||!cursor||cursor.length>8192||/[\x00-\x1f\x7f]/.test(cursor)||cursors.has(cursor)||page===maxPages-1)fail('deletion_authority_scan_bound');cursors.add(cursor);
  }
  const ledgerProof=proof(receipts.map(({id,identitySchema,identityKeyId,identities})=>({id,identitySchema,identityKeyId,identities})),hashKey);
  if(ledgerProof.count!==before.value.count||ledgerProof.digest!==before.value.digest)fail('deletion_authority_ledger_mismatch');
  await assertStable(before,{deadline});
  if((await gate(deadline,['closed','replay'])).generation!==beforeGate.generation)fail('deletion_restore_gate_changed');
  let repaired=0;
  for(const receipt of receipts){
   const head=await readStable({deadline});
   if(head.value.count!==ledgerProof.count||head.value.digest!==ledgerProof.digest)fail('deletion_authority_changed');
   if((await gate(deadline,['closed','replay'])).generation!==beforeGate.generation)fail('deletion_restore_gate_changed');
   if(!(await queueReceipt(receipt,deadline)).complete){await commit(head,{receipt,append:false},deadline);repaired++;}
  }
  const after=await readStable({deadline});
  if(after.value.count!==ledgerProof.count||after.value.digest!==ledgerProof.digest||(await gate(deadline,['closed','replay'])).generation!==beforeGate.generation)fail('deletion_authority_changed');
  // Rebuilding known missing IDs cannot silently accept extra queue records.
  // The gate remains closed; this proof is followed by normal deletion replay
  // and a separate reviewed reopening, never by an automatic success marker.
  const fenceModule=require('./ebayNotificationFence.cjs'),queueFence=await fenceModule.readStableFence(queue,hashKey,deadline);
  const queueRows=[],queueIds=new Set(),queueCursors=new Set();let queueCursor=null;
  for(let page=0;page<maxPages;page++){
   budget(deadline);const p=await queue.listPage(ROOT,queueCursor||undefined,deadline);
   if(!p||!Array.isArray(p.names)||p.names.length>200||new Set(p.names).size!==p.names.length)fail('deletion_authority_scan_invalid');
   for(const name of p.names){
    const match=typeof name==='string'&&new RegExp('^'+ROOT+'([a-f0-9]{64})\\.json$').exec(name);
    if(!match||queueIds.has(match[1])||queueIds.size>=maxRecords)fail('deletion_authority_scan_bound');
    queueIds.add(match[1]);const stone=await queue.read(name,deadline);
    if(!stone||!generation(stone.generation))fail('deletion_authority_queue_mismatch');
    checkedStone(stone.value,hashKey);queueRows.push({id:match[1],...stone.value});
   }
   queueCursor=p.cursor??null;if(queueCursor===null)break;
   if(typeof queueCursor!=='string'||!queueCursor||queueCursor.length>8192||/[\x00-\x1f\x7f]/.test(queueCursor)||queueCursors.has(queueCursor)||page===maxPages-1)fail('deletion_authority_scan_bound');queueCursors.add(queueCursor);
  }
  await assertProof(queueRows,after,{deadline});
  await fenceModule.assertStableFence(queue,hashKey,queueFence,deadline);
  if((await gate(deadline,['closed','replay'])).generation!==beforeGate.generation)fail('deletion_restore_gate_changed');
  return {queueRebuilt:true,repaired,reviewRequired:true,complete:false,gateReopened:false};
 }
 return Object.freeze({accept,ensureReceipt,recover,readStable,assertStable,assertProof,restoreQueue,stableValue,validateHead:checkedHead,bindings:Object.freeze({...bindings})});
}
module.exports={HEAD,RECEIPTS,HEAD_SCHEMA,RECEIPT_SCHEMA,LEASE_MS,MAX_TIME,MAX_COUNT,ZERO,READ_CONCURRENCY,boundedReads,leafHash,xorDigest,proof,backendBindings,createDeletionAuthority};
