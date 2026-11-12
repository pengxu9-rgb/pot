'use strict';
// Fixed-host server-only Firestore ledger. No SDK/credential-file access, auto
// initialization, global history scan, raw account IDs or provider-body logging.
const {createHash,randomUUID}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {identityKeyId,checkedIdentityRecord,IDENTITY_SCHEMA}=require('./ebayDeletion.cjs');
const {boundedJSON,metadataToken,getObjectBackendIdentity}=require('./googleObjectBackend.cjs');
const CONTROL='potEbayDeletionControl/head',WORKER='potEbayDeletionWorker/status';
const RECEIPTS='potEbayDeletionReceipts/',IDENTITIES='potEbayDeletionIdentities/',JOBS='potEbayDeletionJobs/';
const REVIEW_DECISIONS='potEbayDeletionReviewDecisions/';
const PROGRESS='potEbayDeletionProgress/',GATE='ebay-deletion/v1/control/restore-gate.json',STONE_ROOT='ebay-deletion/v1/tombstones/',FS_REPLAY='ebay-deletion/v1/tasks/state-progress/firestore-replay.json';
const FIRESTORE_REPLAY_SCHEMA='pot.ebay-firestore-replay.v2';
const REVIEW_INVALIDATION_SCHEMA='pot.ebay-firestore-review-invalidation.v1';
const SCHEMAS={control:'pot.ebay-firestore-control.v1',receipt:'pot.ebay-firestore-receipt.v1',identity:'pot.ebay-firestore-identity.v1',job:'pot.ebay-firestore-job.v1',health:'pot.ebay-firestore-health.v1',review:'pot.ebay-firestore-review.v1'};
const KINDS=['userId','username','eiasToken'],HEX=/^[a-f0-9]{64}$/,MAX_TIME=4102444800000,NEVER=Number.MAX_SAFE_INTEGER;
const stores=new WeakMap(),ledgers=new WeakMap(),progressIdentities=new WeakMap(),exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const getFirestoreDeletionIdentity=ledger=>ledgers.get(ledger)||null;
const getFirestoreProgressIdentity=adapter=>progressIdentities.get(adapter)||null;
const integer=v=>Number.isSafeInteger(v)&&v>=0,time=v=>integer(v)&&v<=MAX_TIME;
const stamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
function fail(reason,transient=false){throw Object.assign(new Error('state_unavailable'),{code:'state_unavailable',reason,transient});}
function storeBinding(resource){return createHash('sha256').update(JSON.stringify(['pot.ebay-firestore-store.v1',resource])).digest('hex');}
function encodeValue(v){
 if(v===null)return {nullValue:null};if(typeof v==='string'&&Buffer.byteLength(v)<=16384)return {stringValue:v};
 if(typeof v==='boolean')return {booleanValue:v};if(Number.isSafeInteger(v))return {integerValue:String(v)};
 if(Array.isArray(v)&&v.length<=4096)return {arrayValue:{values:v.map(encodeValue)}};
 if(v&&typeof v==='object'&&!Array.isArray(v))return {mapValue:{fields:encodeFields(v)}};fail('firestore_value_invalid');
}
function encodeFields(v){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length>64)fail('firestore_value_invalid');
 return Object.fromEntries(Object.entries(v).map(([k,x])=>{if(!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k))fail('firestore_value_invalid');return [k,encodeValue(x)];}));
}
function decodeValue(v,depth=0){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==1||depth>8)fail('firestore_value_invalid');
 if(Object.hasOwn(v,'nullValue')&&(v.nullValue===null||v.nullValue==='NULL_VALUE'))return null;
 if(typeof v.stringValue==='string'&&Buffer.byteLength(v.stringValue)<=16384)return v.stringValue;
 if(typeof v.booleanValue==='boolean')return v.booleanValue;
 if(typeof v.integerValue==='string'&&/^-?(?:0|[1-9][0-9]*)$/.test(v.integerValue)&&Number.isSafeInteger(Number(v.integerValue)))return Number(v.integerValue);
 if(exact(v.arrayValue,[]))return [];
 if(exact(v.arrayValue,['values'])&&Array.isArray(v.arrayValue.values)&&v.arrayValue.values.length<=4096)return v.arrayValue.values.map(x=>decodeValue(x,depth+1));
 if(exact(v.mapValue,[]))return {};
 if(exact(v.mapValue,['fields']))return decodeFields(v.mapValue.fields,depth+1);fail('firestore_value_invalid');
}
function decodeFields(fields,depth=0){
 if(!fields||typeof fields!=='object'||Array.isArray(fields)||Object.keys(fields).length>64||depth>8)fail('firestore_value_invalid');
 return Object.fromEntries(Object.entries(fields).map(([k,v])=>{if(!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k))fail('firestore_value_invalid');return [k,decodeValue(v,depth)];}));
}
function pathValid(path){return path===CONTROL||path===WORKER||/^(?:potEbayDeletionReceipts|potEbayDeletionJobs|potEbayDeletionProgress|potEbayDeletionReviewDecisions)\/[a-f0-9]{64}$/.test(path)||/^potEbayDeletionIdentities\/[a-f0-9]{64}\.(?:userId|username|eiasToken)\.[a-f0-9]{64}$/.test(path);}
function createFirestoreRestBackend({projectId='pivota-prod',databaseId='pot-ebay-deletion',fetchImpl=fetch,getToken=metadataToken(),ioMs=4000}={}){
 if(projectId!=='pivota-prod'||databaseId!=='pot-ebay-deletion'||typeof fetchImpl!=='function'||typeof getToken!=='function'||!Number.isSafeInteger(ioMs)||ioMs<10||ioMs>10000)fail('firestore_configuration');
 const resource=`projects/${projectId}/databases/${databaseId}`,base='https://firestore.googleapis.com/v1/'+resource+'/documents',binding=storeBinding(resource);
 const full=path=>{if(!pathValid(path))fail('firestore_path_invalid');return resource+'/documents/'+path;};
 const tokenValid=t=>typeof t==='string'&&t.length>0&&t.length<=8192&&Buffer.from(t,'base64').toString('base64')===t;
 async function call(action,body,deadline){
  const remaining=Math.min(ioMs,(deadline??Date.now()+ioMs)-Date.now());if(!Number.isFinite(remaining)||remaining<=0)fail('firestore_deadline');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),remaining);
  try{
   const auth=await getToken(controller.signal);controller.signal.throwIfAborted();
   const response=await fetchImpl(base+':'+action,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},body:JSON.stringify(body),signal:controller.signal,redirect:'error'});
   const data=await boundedJSON(response,1048576);controller.signal.throwIfAborted();
   if(!response.ok){if([409,412,429,500,502,503,504].includes(response.status))fail('firestore_conflict',true);fail('firestore_transport');}
   return data;
  }catch(error){if(error?.code==='state_unavailable')throw error;fail(controller.signal.aborted?'firestore_deadline':'firestore_transport',true);}
  finally{clearTimeout(timer);}
 }
 function document(v){
  if(!v||typeof v!=='object'||Object.keys(v).some(k=>!['name','fields','createTime','updateTime'].includes(k))||typeof v.name!=='string'||!v.name.startsWith(resource+'/documents/')||!stamp(v.updateTime)||v.createTime!==undefined&&!stamp(v.createTime))fail('firestore_document_invalid');
  const path=v.name.slice((resource+'/documents/').length);full(path);return {path,updateTime:v.updateTime,value:decodeFields(v.fields||{})};
 }
 const backend={
  resource,binding,
  async namespaceEmpty({deadline}={}){
   const v=await call('listCollectionIds',{pageSize:1},deadline);
   if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['collectionIds','nextPageToken'].includes(k)))fail('firestore_namespace_invalid');
   const ids=Object.hasOwn(v,'collectionIds')?v.collectionIds:[],next=Object.hasOwn(v,'nextPageToken')?v.nextPageToken:'';
   if(!Array.isArray(ids)||ids.length>1||ids.some(id=>typeof id!=='string'||!id||Buffer.byteLength(id)>1500||/[\x00-\x1f\x7f/]/.test(id))||typeof next!=='string'||next.length>8192||/[\x00-\x1f\x7f]/.test(next))fail('firestore_namespace_invalid');
   if(next&&ids.length===0)fail('firestore_namespace_incomplete');
   return {empty:ids.length===0&&!next,emptinessCheckAtomic:false};
  },
  async begin({readOnly=false,deadline}={}){const v=await call('beginTransaction',{options:readOnly?{readOnly:{}}:{readWrite:{}}},deadline);if(!exact(v,['transaction'])||!tokenValid(v.transaction))fail('firestore_transaction_invalid');return v.transaction;},
  async getMany(paths,{transaction,deadline}={}){
   if(!Array.isArray(paths)||paths.length>100||new Set(paths).size!==paths.length||!tokenValid(transaction))fail('firestore_request_invalid');if(paths.length===0)return new Map();
   const names=paths.map(full),v=await call('batchGet',{documents:names,transaction},deadline);if(!Array.isArray(v)||v.length!==paths.length)fail('firestore_batch_incomplete');const rows=new Map();
   for(const item of v){
    if(!item||typeof item!=='object'||Object.keys(item).some(k=>!['found','missing','readTime','transaction'].includes(k))||Object.hasOwn(item,'found')===Object.hasOwn(item,'missing')||item.readTime!==undefined&&!stamp(item.readTime)||item.transaction!==undefined&&item.transaction!==transaction)fail('firestore_batch_invalid');
    const row=item.found?document(item.found):null,name=row?full(row.path):item.missing;
    if(!names.includes(name)||rows.has(name))fail('firestore_batch_invalid');rows.set(name,row);
   }
   if(rows.size!==paths.length)fail('firestore_batch_incomplete');return new Map(paths.map(path=>[path,rows.get(full(path))]));
  },
  async commit(transaction,writes,{deadline}={}){
   if(!tokenValid(transaction)||!Array.isArray(writes)||writes.length<1||writes.length>100||new Set(writes.map(w=>w.path)).size!==writes.length)fail('firestore_request_invalid');
   const encoded=writes.map(w=>({update:{name:full(w.path),fields:encodeFields(w.value)},currentDocument:w.updateTime?(stamp(w.updateTime)?{updateTime:w.updateTime}:fail('firestore_request_invalid')):{exists:false}}));
   const v=await call('commit',{transaction,writes:encoded},deadline);
   if(!v||!stamp(v.commitTime)||!Array.isArray(v.writeResults)||v.writeResults.length!==writes.length||v.writeResults.some(r=>!r||!stamp(r.updateTime)))fail('firestore_commit_unknown',true);
   return {commitTime:v.commitTime,updateTimes:v.writeResults.map(r=>r.updateTime)};
  },
  async rollback(transaction,{deadline}={}){if(!tokenValid(transaction))fail('firestore_request_invalid');await call('rollback',{transaction},deadline);},
  async query({collection,where,limit=100,transaction,deadline}={}){
   if(![JOBS.slice(0,-1),RECEIPTS.slice(0,-1)].includes(collection)||!Number.isSafeInteger(limit)||limit<1||limit>100||transaction!==undefined&&!tokenValid(transaction))fail('firestore_request_invalid');
   const jobQuery=collection===JOBS.slice(0,-1),filter=where?.fieldFilter,field=jobQuery?filter?.field?.fieldPath:'sequence';
   const numeric=f=>exact(f,['field','op','value'])&&exact(f.field,['fieldPath'])&&exact(f.value,['integerValue'])&&typeof f.value.integerValue==='string'&&/^(?:0|[1-9][0-9]*)$/.test(f.value.integerValue)&&integer(Number(f.value.integerValue));
   if(jobQuery){if(!['runnableAt','reviewAt'].includes(field)||!exact(where,['fieldFilter'])||!numeric(filter)||filter.op!=='LESS_THAN_OR_EQUAL')fail('firestore_request_invalid');}
   else{const c=where?.compositeFilter;if(!exact(where,['compositeFilter'])||!exact(c,['op','filters'])||c.op!=='AND'||!Array.isArray(c.filters)||c.filters.length!==2||c.filters.some(f=>!exact(f,['fieldFilter'])||!numeric(f.fieldFilter)||f.fieldFilter.field.fieldPath!=='sequence')||c.filters[0].fieldFilter.op!=='GREATER_THAN'||c.filters[1].fieldFilter.op!=='LESS_THAN_OR_EQUAL')fail('firestore_request_invalid');}
   const orderBy=[{field:{fieldPath:field},direction:'ASCENDING'},{field:{fieldPath:'__name__'},direction:'ASCENDING'}];
   const v=await call('runQuery',{structuredQuery:{from:[{collectionId:collection}],...(where?{where}:{}),orderBy,limit},...(transaction?{transaction}:{})},deadline);
   if(!Array.isArray(v)||v.length>limit+1)fail('firestore_query_invalid');const rows=[],seen=new Set();
   for(const item of v){if(!item||Object.keys(item).some(k=>!['document','readTime','transaction','skippedResults','done'].includes(k))||item.readTime!==undefined&&!stamp(item.readTime)||item.transaction!==undefined&&item.transaction!==transaction||item.skippedResults!==undefined&&item.skippedResults!==0||item.done!==undefined&&typeof item.done!=='boolean')fail('firestore_query_invalid');if(!item.document)continue;const row=document(item.document);if(!row.path.startsWith(collection+'/')||seen.has(row.path))fail('firestore_query_invalid');seen.add(row.path);rows.push(row);}
   if(rows.length>limit)fail('firestore_query_invalid');return rows;
  },
 };
 Object.freeze(backend);stores.set(backend,Object.freeze({resource,binding}));return backend;
}
function createFirestoreDeletion({backend,hashKey,now=Date.now,maxAttempts=3}={}){
 const scope=stores.get(backend);if(!scope||typeof now!=='function'||!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>5)fail('firestore_configuration');
 const keyId=identityKeyId(hashKey),common={identitySchema:IDENTITY_SCHEMA,identityKeyId:keyId,storeBinding:scope.binding};
 const budget=deadline=>{if(!time(now())||deadline!==undefined&&(!Number.isFinite(deadline)||now()>=deadline))fail('firestore_deadline');};
 const bound=(v,schema)=>v?.schema===schema&&v.identitySchema===IDENTITY_SCHEMA&&v.identityKeyId===keyId&&v.storeBinding===scope.binding;
 const typed=v=>{if(!v||typeof v!=='object'||Array.isArray(v)||!Object.hasOwn(v,'userId')||Object.keys(v).some(k=>!KINDS.includes(k))||Object.values(v).some(x=>typeof x!=='string'||!HEX.test(x)))fail('firestore_identity_invalid');return Object.fromEntries(KINDS.filter(k=>Object.hasOwn(v,k)).map(k=>[k,v[k]]));};
 const identityPath=(kind,hash)=>{if(!KINDS.includes(kind)||typeof hash!=='string'||!HEX.test(hash))fail('firestore_identity_invalid');return IDENTITIES+keyId+'.'+kind+'.'+hash;};
 function checkControl(row){const v=row?.value;if(!row||!stamp(row.updateTime)||!exact(v,['schema',...Object.keys(common),'epoch','restoreEpoch','mode'])||!bound(v,SCHEMAS.control)||!integer(v.epoch)||!integer(v.restoreEpoch)||!['open','closed','replay'].includes(v.mode))fail('firestore_control_unavailable');return row;}
 const proof=row=>({identityKeyId:keyId,storeBinding:scope.binding,controlUpdateTime:row.updateTime,epoch:row.value.epoch,restoreEpoch:row.value.restoreEpoch,mode:row.value.mode});
 const sameProof=(a,b)=>exact(a,Object.keys(b))&&Object.keys(b).every(k=>a[k]===b[k]);
 const sameRestore=(a,b)=>['identityKeyId','storeBinding','restoreEpoch','mode'].every(key=>a[key]===b[key]);
 function checkReceipt(row,id){const v=row?.value;if(!row||!exact(v,['schema',...Object.keys(common),'id','identityHashes','eventDate','receivedAt','sequence'])||!bound(v,SCHEMAS.receipt)||v.id!==id||!HEX.test(id)||!time(v.receivedAt)||!integer(v.sequence)||v.sequence<1||typeof v.eventDate!=='string'||!Number.isFinite(Date.parse(v.eventDate)))fail('firestore_receipt_invalid');typed(v.identityHashes);return v;}
 function checkIndex(row,kind,hash){const v=row?.value;if(!row||!exact(v,['schema',...Object.keys(common),'kind','hash','userIdHash','receiptId'])||!bound(v,SCHEMAS.identity)||v.kind!==kind||v.hash!==hash||!HEX.test(v.userIdHash)||!HEX.test(v.receiptId)||kind==='userId'&&v.userIdHash!==hash)fail('firestore_index_invalid');return v;}
 const metadataEqual=(a,b)=>a.id===b.id&&a.eventDate===b.eventDate&&JSON.stringify(typed(a.identityHashes))===JSON.stringify(typed(b.identityHashes));
 const jobFields=['schema',...Object.keys(common),'id','identityHashes','eventDate','receivedAt','status','attempts','runnableAt','reviewAt','owner','leaseUntil','lastOwner','lastOutcome','result'];
 const validResult=v=>v===null||exact(v,['scanned','changed','removed','unresolved'])&&Object.values(v).every(integer);
 function checkJob(row,id){const v=row?.value;if(!row||!exact(v,jobFields)||!bound(v,SCHEMAS.job)||v.id!==id||!HEX.test(id)||!time(v.receivedAt)||typeof v.eventDate!=='string'||!Number.isFinite(Date.parse(v.eventDate))||!integer(v.attempts)||!integer(v.runnableAt)||!integer(v.reviewAt)||(v.status==='awaiting_review'?!time(v.reviewAt):v.reviewAt!==NEVER)||!validResult(v.result)||!['pending','working','processed_current_scope','awaiting_review'].includes(v.status)||!(v.owner===null||uuid(v.owner))||!(v.lastOwner===null||uuid(v.lastOwner))||(v.lastOwner===null?v.lastOutcome!==null:!['retry','continue','processed_current_scope','awaiting_review'].includes(v.lastOutcome))||!time(v.leaseUntil)||v.status==='working'&&(!uuid(v.owner)||v.leaseUntil<=0||v.runnableAt!==v.leaseUntil)||v.status!=='working'&&(v.owner!==null||v.leaseUntil!==0))fail('firestore_job_invalid');typed(v.identityHashes);return v;}
 const jobView=v=>({...v,identities:Object.values(v.identityHashes).sort(),createdAt:v.receivedAt,nextAt:v.runnableAt});
 async function transaction(operation,{readOnly=false,deadline}={}){
  for(let attempt=0;attempt<maxAttempts;attempt++){
   budget(deadline);let token;
   try{token=await backend.begin({readOnly,deadline});const plan=await operation({get:paths=>backend.getMany(paths,{transaction:token,deadline}),query:options=>backend.query({...options,transaction:token,deadline})});budget(deadline);
    if(readOnly||!plan.writes?.length){await backend.rollback(token,{deadline});budget(deadline);return plan.result;}
    const committed=await backend.commit(token,plan.writes,{deadline});budget(deadline);return plan.after?plan.after(committed):plan.result;
   }catch(error){if(token)try{await backend.rollback(token,{deadline});}catch{}if(!readOnly&&error.transient===true&&attempt<maxAttempts-1)continue;throw error;}
  }
  fail('firestore_transaction_failed');
 }
 async function verifyIndices(tx,indices,maxEpoch){
  const receiptIds=[...new Set(indices.map(v=>v.receiptId))],receipts=new Map();
  for(let at=0;at<receiptIds.length;at+=50){const chunk=receiptIds.slice(at,at+50),rows=await tx.get(chunk.map(id=>RECEIPTS+id));for(const id of chunk){const receipt=checkReceipt(rows.get(RECEIPTS+id),id);if(receipt.sequence>maxEpoch)fail('firestore_receipt_invalid');receipts.set(id,receipt);}}
  for(const index of indices){const receipt=receipts.get(index.receiptId);if(receipt.identityHashes[index.kind]!==index.hash||receipt.identityHashes.userId!==index.userIdHash)fail('firestore_index_membership_invalid');}
 }
 const bootstrapControlValue=({mode='open'}={})=>{if(!['open','closed','replay'].includes(mode))fail('firestore_configuration');return {schema:SCHEMAS.control,...common,epoch:0,restoreEpoch:0,mode};};
 async function inspectAdmin({deadline}={}){
  return transaction(async tx=>{const row=(await tx.get([CONTROL])).get(CONTROL);return {result:row?checkControl(row):null};},{readOnly:true,deadline});
 }
 async function bootstrapClosed({maintenanceConfirmed=false,noConcurrentWritersConfirmed=false,deadline}={}){
  if(maintenanceConfirmed!==true||noConcurrentWritersConfirmed!==true)fail('firestore_maintenance_required');
  const value=bootstrapControlValue({mode:'closed'});
  const existing=await inspectAdmin({deadline});
  if(existing){if(!isDeepStrictEqual(existing.value,value))fail('firestore_bootstrap_conflict');return {created:false,control:existing,proof:proof(existing),emptinessCheckAtomic:false};}
  const empty=await backend.namespaceEmpty({deadline});if(empty.empty!==true)fail('firestore_namespace_not_empty');
  // Collection metadata is not an ACID emptiness predicate. The separate
  // operator assertion above requires initialization before writers start.
  return transaction(async tx=>{
   const row=(await tx.get([CONTROL])).get(CONTROL);
   if(row){checkControl(row);if(!isDeepStrictEqual(row.value,value))fail('firestore_bootstrap_conflict');return {result:{created:false,control:row,proof:proof(row),emptinessCheckAtomic:false}};}
   return {writes:[{path:CONTROL,value}],after:c=>{const control={value,updateTime:c.updateTimes[0]};return {created:true,control,proof:proof(control),emptinessCheckAtomic:false};}};
  },{deadline});
 }
 async function control({deadline}={}){return transaction(async tx=>({result:checkControl((await tx.get([CONTROL])).get(CONTROL))}),{readOnly:true,deadline});}
 async function healthProof(options){return proof(await control(options));}
 async function assertControl(before,options){const after=await healthProof(options);if(!sameProof(before,after))fail('firestore_control_changed');return after;}
 async function setMode({expectedProof,mode,maintenanceConfirmed=false,deadline}={}){
  if(maintenanceConfirmed!==true||!['open','closed','replay'].includes(mode))fail('firestore_maintenance_required');
  return transaction(async tx=>{const head=checkControl((await tx.get([CONTROL])).get(CONTROL));if(!sameProof(expectedProof,proof(head))||!Number.isSafeInteger(head.value.restoreEpoch+1))fail('firestore_control_changed');const next={...head.value,mode,restoreEpoch:head.value.restoreEpoch+1};return {writes:[{path:CONTROL,value:next,updateTime:head.updateTime}],after:c=>({changed:true,proof:proof({value:next,updateTime:c.updateTimes[0]})})};},{deadline});
 }
 async function accept(notification,{deadline}={}){
  budget(deadline);checkedIdentityRecord(notification,hashKey);const hashes=typed(notification.identityHashes);
  if(!HEX.test(notification.id)||JSON.stringify([...Object.values(hashes)].sort())!==JSON.stringify([...notification.identities].sort())||typeof notification.eventDate!=='string'||!Number.isFinite(Date.parse(notification.eventDate)))fail('firestore_notification_invalid');
  const desired={schema:SCHEMAS.receipt,...common,id:notification.id,identityHashes:hashes,eventDate:notification.eventDate,receivedAt:now()},paths=KINDS.filter(k=>hashes[k]).map(k=>identityPath(k,hashes[k]));
  return transaction(async tx=>{
   const rows=await tx.get([CONTROL,RECEIPTS+desired.id,JOBS+desired.id,...paths]),head=checkControl(rows.get(CONTROL)),old=rows.get(RECEIPTS+desired.id),existing=[];
   for(const kind of KINDS.filter(k=>hashes[k])){const row=rows.get(identityPath(kind,hashes[kind]));if(row)existing.push(checkIndex(row,kind,hashes[kind]));}
   await verifyIndices(tx,existing,head.value.epoch);
   if(old){const receipt=checkReceipt(old,desired.id),job=checkJob(rows.get(JOBS+desired.id),desired.id);if(!metadataEqual(receipt,desired)||!metadataEqual(job,receipt)||job.receivedAt!==receipt.receivedAt||paths.some(p=>!rows.get(p)))fail('firestore_duplicate_conflict');return {result:{accepted:true,duplicate:true,receiptId:desired.id,epoch:head.value.epoch}};}
   if(rows.get(JOBS+desired.id)||!Number.isSafeInteger(head.value.epoch+1))fail('firestore_duplicate_conflict');
   const receipt={...desired,sequence:head.value.epoch+1};
   const job={schema:SCHEMAS.job,...common,id:desired.id,identityHashes:hashes,eventDate:desired.eventDate,receivedAt:desired.receivedAt,status:'pending',attempts:0,runnableAt:desired.receivedAt,reviewAt:NEVER,owner:null,leaseUntil:0,lastOwner:null,lastOutcome:null,result:null};
   const writes=[{path:RECEIPTS+desired.id,value:receipt},{path:JOBS+desired.id,value:job},{path:CONTROL,value:{...head.value,epoch:receipt.sequence},updateTime:head.updateTime}];
   for(const kind of KINDS.filter(k=>hashes[k]))if(!rows.get(identityPath(kind,hashes[kind])))writes.push({path:identityPath(kind,hashes[kind]),value:{schema:SCHEMAS.identity,...common,kind,hash:hashes[kind],userIdHash:hashes.userId,receiptId:desired.id}});
   return {writes,result:{accepted:true,duplicate:false,receiptId:desired.id,epoch:head.value.epoch+1}};
  },{deadline});
 }
 async function lookup(queries,{deadline}={}){
  if(!Array.isArray(queries)||queries.length>4096||queries.some(q=>!exact(q,['kind','hash'])))fail('firestore_lookup_invalid');const paths=queries.map(q=>identityPath(q.kind,q.hash));if(new Set(paths).size!==paths.length)fail('firestore_lookup_invalid');
  return transaction(async tx=>{
   const head=checkControl((await tx.get([CONTROL])).get(CONTROL));if(head.value.mode!=='open')fail('firestore_restore_blocked');const matches=[];
   for(let at=0;at<paths.length;at+=50){const chunk=paths.slice(at,at+50),rows=await tx.get(chunk);for(let n=0;n<chunk.length;n++){const query=queries[at+n],row=rows.get(chunk[n]);if(row)matches.push(checkIndex(row,query.kind,query.hash));}}
   await verifyIndices(tx,matches,head.value.epoch);return {result:{control:head,proof:proof(head),matches:matches.map(({kind,hash,userIdHash,receiptId})=>({kind,hash,userIdHash,receiptId})),deleted:matches.map(({kind,hash})=>({kind,hash})),hasHistory:head.value.epoch>0}};
  },{readOnly:true,deadline});
 }
 async function pending({limit=100,deadline}={}){
  const instant=now();budget(deadline);return transaction(async tx=>{const head=checkControl((await tx.get([CONTROL])).get(CONTROL));if(head.value.mode!=='open')fail('firestore_restore_blocked');const rows=await tx.query({collection:JOBS.slice(0,-1),where:{fieldFilter:{field:{fieldPath:'runnableAt'},op:'LESS_THAN_OR_EQUAL',value:{integerValue:String(instant)}}},limit});const jobs=rows.map(row=>jobView(checkJob(row,row.path.slice(JOBS.length))));if(jobs.some(j=>j.runnableAt>instant||!['pending','working'].includes(j.status)))fail('firestore_query_invalid');return {result:{jobs,hasMore:rows.length===limit}};},{readOnly:true,deadline});
 }
 async function reviewBacklog({limit=1,deadline}={}){
  const instant=now();budget(deadline);return transaction(async tx=>{checkControl((await tx.get([CONTROL])).get(CONTROL));const rows=await tx.query({collection:JOBS.slice(0,-1),where:{fieldFilter:{field:{fieldPath:'reviewAt'},op:'LESS_THAN_OR_EQUAL',value:{integerValue:String(instant)}}},limit});const jobs=rows.map(row=>jobView(checkJob(row,row.path.slice(JOBS.length))));if(jobs.some(j=>j.status!=='awaiting_review'||j.reviewAt>instant))fail('firestore_query_invalid');return {result:{jobs,hasMore:rows.length===limit}};},{readOnly:true,deadline});
 }
 function reviewTarget(rows,id){
  const head=checkControl(rows.get(CONTROL)),jobRow=rows.get(JOBS+id),receiptRow=rows.get(RECEIPTS+id);
  const job=checkJob(jobRow,id),receipt=checkReceipt(receiptRow,id);
  if(!metadataEqual(job,receipt)||job.receivedAt!==receipt.receivedAt||receipt.sequence>head.value.epoch)fail('firestore_review_target_invalid');
  return {head,job,jobRow,receipt,receiptRow};
 }
 async function inspectReview(id,{deadline}={}){
  if(typeof id!=='string'||!HEX.test(id))fail('firestore_review_request_invalid');
  return transaction(async tx=>{
   const {head,job,jobRow,receipt,receiptRow}=reviewTarget(await tx.get([CONTROL,JOBS+id,RECEIPTS+id]),id);
   return {result:{id,status:job.status,jobUpdateTime:jobRow.updateTime,receiptUpdateTime:receiptRow.updateTime,receiptSequence:receipt.sequence,proof:proof(head)}};
  },{readOnly:true,deadline});
 }
 const reviewInvalidationPath=decisionId=>REVIEW_DECISIONS+createHash('sha256').update(JSON.stringify([REVIEW_INVALIDATION_SCHEMA,decisionId])).digest('hex');
 async function resolveCurrentScope({id,expectedProof,expectedJobUpdateTime,expectedReceiptUpdateTime,gateGeneration,evidenceSha256,requestSha256,targetAbsentFromCurrentManagedScopeConfirmed,deadline}={}){
  if([id,evidenceSha256,requestSha256].some(v=>typeof v!=='string'||!HEX.test(v))||!stamp(expectedJobUpdateTime)||!stamp(expectedReceiptUpdateTime)||
     typeof gateGeneration!=='string'||!/^[1-9][0-9]{0,31}$/.test(gateGeneration)||!integer(expectedProof?.restoreEpoch)||!integer(expectedProof.epoch)||targetAbsentFromCurrentManagedScopeConfirmed!==true)
   fail('firestore_review_request_invalid');
  const decisionId=createHash('sha256').update(JSON.stringify([SCHEMAS.review,id,expectedProof.restoreEpoch])).digest('hex');
  const decisionPath=REVIEW_DECISIONS+decisionId,invalidationPath=reviewInvalidationPath(decisionId),reviewedAt=now(),attemptId=randomUUID();
  return transaction(async tx=>{
   const rows=await tx.get([CONTROL,JOBS+id,RECEIPTS+id,decisionPath,invalidationPath]);
   const {head,job,jobRow,receipt,receiptRow}=reviewTarget(rows,id);
   const currentProof=proof(head);
   if(currentProof.mode!=='open'||!sameRestore(expectedProof,currentProof)||currentProof.epoch<expectedProof.epoch)fail('firestore_control_changed');
   if(receiptRow.updateTime!==expectedReceiptUpdateTime)fail('firestore_review_conflict');
   if(rows.get(invalidationPath))fail('firestore_review_conflict');
   const decision={schema:SCHEMAS.review,...common,id,scope:'structured-managed-state-v1',targetAbsentFromCurrentManagedScopeConfirmed:true,
    receiptSequence:receipt.sequence,receiptUpdateTime:expectedReceiptUpdateTime,priorJobUpdateTime:expectedJobUpdateTime,
    proof:expectedProof,gateGeneration,evidenceSha256,requestSha256,externalCopies:'unverified',physicalErasureVerified:false};
   const result={status:'processed_current_scope',decisionId,currentScopeOnly:true,complete:false};
   const oldRow=rows.get(decisionPath),old=oldRow?.value;
   if(old){
    if(job.status!==result.status||!time(old.reviewedAt)||!uuid(old.attemptId)||
       !isDeepStrictEqual(old,{...decision,reviewedAt:old.reviewedAt,attemptId:old.attemptId}))fail('firestore_review_conflict');
    // On a lost commit response, do not assume an independently updated job
    // belongs to the old disposition. Only matching write times can supply a
    // rollback precondition for this reconciled result.
    const ownership=old.attemptId===attemptId&&oldRow.updateTime===jobRow.updateTime?
     {attemptId,jobUpdateTime:jobRow.updateTime,decisionUpdateTime:oldRow.updateTime}:null;
    return {result:{...result,reconciled:true,ownership}};
   }
   if(!sameProof(expectedProof,currentProof))fail('firestore_control_changed');
   if(job.status!=='awaiting_review'||jobRow.updateTime!==expectedJobUpdateTime)fail('firestore_review_conflict');
   // Keep the prior worker outcome and the receipt/index untouched. Existing
   // receiver versions can still acknowledge an exact repeat notification.
   const next={...job,status:result.status,reviewAt:NEVER};
   return {writes:[{path:JOBS+id,value:next,updateTime:jobRow.updateTime},{path:decisionPath,value:{...decision,reviewedAt,attemptId}}],
    after:c=>({...result,reconciled:false,ownership:{attemptId,jobUpdateTime:c.updateTimes[0],decisionUpdateTime:c.updateTimes[1]}})};
  },{deadline});
 }
 async function invalidateCurrentScope({id,decisionId,requestSha256,attemptId,jobUpdateTime,decisionUpdateTime,deadline}={}){
  if([id,decisionId,requestSha256].some(v=>typeof v!=='string'||!HEX.test(v))||!uuid(attemptId)||!stamp(jobUpdateTime)||!stamp(decisionUpdateTime))
   fail('firestore_review_request_invalid');
  const decisionPath=REVIEW_DECISIONS+decisionId;
  const invalidationPath=reviewInvalidationPath(decisionId);
  const reopenedAt=now();
  return transaction(async tx=>{
   const rows=await tx.get([CONTROL,JOBS+id,RECEIPTS+id,decisionPath,invalidationPath]);
   const {job,jobRow,receiptRow}=reviewTarget(rows,id),decision=rows.get(decisionPath);
   if(!decision||decision.updateTime!==decisionUpdateTime||!bound(decision.value,SCHEMAS.review)||decision.value.id!==id||
      decision.value.requestSha256!==requestSha256||decision.value.attemptId!==attemptId||
      decision.value.receiptUpdateTime!==receiptRow.updateTime)fail('firestore_review_conflict');
   const record={schema:REVIEW_INVALIDATION_SCHEMA,...common,id,decisionId,requestSha256,attemptId,jobUpdateTime,decisionUpdateTime,
    reason:'cross_store_postcondition_unverified'};
   const old=rows.get(invalidationPath)?.value;
   if(old){
    if(job.status!=='awaiting_review'||!time(old.reopenedAt)||!isDeepStrictEqual(old,{...record,reopenedAt:old.reopenedAt}))fail('firestore_review_conflict');
    return {result:true};
   }
   if(job.status!=='processed_current_scope'||jobRow.updateTime!==jobUpdateTime)fail('firestore_review_conflict');
   const next={...job,status:'awaiting_review',reviewAt:reopenedAt};
   return {writes:[{path:JOBS+id,value:next,updateTime:jobRow.updateTime},{path:invalidationPath,value:{...record,reopenedAt}}],result:true};
  },{deadline});
 }
 async function reopenReviewAfterReplay(receipt,{expectedProof,deadline}={}){
  const id=receipt?.id;
  if(typeof id!=='string'||!HEX.test(id)||expectedProof?.mode!=='replay')fail('firestore_review_request_invalid');
  return transaction(async tx=>{
   const {head,job,jobRow,receipt:currentReceipt}=reviewTarget(await tx.get([CONTROL,JOBS+id,RECEIPTS+id]),id);
   const currentProof=proof(head);
   if(!sameRestore(currentProof,expectedProof))fail('firestore_control_changed');
   if(!isDeepStrictEqual(currentReceipt,receipt))fail('firestore_review_conflict');
   if(job.status!=='processed_current_scope')return {result:false};
   // Previous decisions stay durable. The restored scope requires fresh
   // evidence at the next OPEN restore epoch.
   const next={...job,status:'awaiting_review',reviewAt:now()};
   return {writes:[{path:JOBS+id,value:next,updateTime:jobRow.updateTime}],result:true};
  },{deadline});
 }
 async function claim(id,{owner=randomUUID(),leaseMs=300000,deadline}={}){
  if(!HEX.test(id)||!uuid(owner)||!Number.isSafeInteger(leaseMs)||leaseMs<10000||leaseMs>300000)fail('firestore_claim_invalid');
  return transaction(async tx=>{
   const rows=await tx.get([CONTROL,JOBS+id,RECEIPTS+id]);const head=checkControl(rows.get(CONTROL));if(head.value.mode!=='open')fail('firestore_restore_blocked');const row=rows.get(JOBS+id),job=checkJob(row,id),receipt=checkReceipt(rows.get(RECEIPTS+id),id);if(!metadataEqual(job,receipt)||job.receivedAt!==receipt.receivedAt)fail('firestore_job_invalid');
   const instant=now();if(job.status==='working'&&job.owner===owner&&job.leaseUntil>instant)return {result:{id,owner,leaseUntil:job.leaseUntil,updateTime:row.updateTime,job:jobView(job)}};
   if(!['pending','working'].includes(job.status)||job.runnableAt>instant)return {result:null};if(!time(instant+leaseMs))fail('firestore_claim_invalid');
   const next={...job,status:'working',owner,leaseUntil:instant+leaseMs,runnableAt:instant+leaseMs};
   return {writes:[{path:JOBS+id,value:next,updateTime:row.updateTime}],after:c=>({id,owner,leaseUntil:next.leaseUntil,updateTime:c.updateTimes[0],job:jobView(next)})};
  },{deadline});
 }
 async function finish(claimed,{outcome,result=null,deadline}={}){
  if(!claimed||!HEX.test(claimed.id)||!uuid(claimed.owner)||!stamp(claimed.updateTime)||!['retry','continue','processed_current_scope','awaiting_review'].includes(outcome))fail('firestore_finish_invalid');
  if(!validResult(result))fail('firestore_result_invalid');
  const finishedAt=now();
  return transaction(async tx=>{
   const rows=await tx.get([CONTROL,JOBS+claimed.id,RECEIPTS+claimed.id]);const head=checkControl(rows.get(CONTROL));if(!['retry','continue'].includes(outcome)&&head.value.mode!=='open')fail('firestore_restore_blocked');const row=rows.get(JOBS+claimed.id),job=checkJob(row,claimed.id),receipt=checkReceipt(rows.get(RECEIPTS+claimed.id),claimed.id);if(!metadataEqual(job,receipt)||job.receivedAt!==receipt.receivedAt)fail('firestore_job_invalid');
   const status=['retry','continue'].includes(outcome)?'pending':outcome;
   if(job.lastOwner===claimed.owner&&job.lastOutcome===outcome&&job.status===status&&JSON.stringify(job.result)===JSON.stringify(result))return {result:{status,currentScopeOnly:true,complete:false}};
   if(job.owner!==claimed.owner||job.status!=='working'||row.updateTime!==claimed.updateTime||job.leaseUntil<=now())fail('firestore_lease_conflict');
   const attempts=job.attempts+(outcome==='retry'?1:0),runnableAt=outcome==='continue'?finishedAt+1000:outcome==='retry'?finishedAt+Math.min(3600000,1000*2**Math.min(attempts,12)):NEVER;
   const next={...job,status,owner:null,leaseUntil:0,lastOwner:claimed.owner,lastOutcome:outcome,result,attempts,runnableAt,reviewAt:outcome==='awaiting_review'?finishedAt:NEVER};
   return {writes:[{path:JOBS+claimed.id,value:next,updateTime:row.updateTime}],result:{status,currentScopeOnly:true,complete:false}};
  },{deadline});
 }
 async function receiptsPage({cursor=0,targetEpoch,limit=100,maintenanceConfirmed=false,deadline}={}){
  if(maintenanceConfirmed!==true||!integer(cursor)||!Number.isSafeInteger(limit)||limit<1||limit>100||targetEpoch!==undefined&&!integer(targetEpoch))fail('firestore_maintenance_required');
  return transaction(async tx=>{
   const head=checkControl((await tx.get([CONTROL])).get(CONTROL));if(!['closed','replay'].includes(head.value.mode))fail('firestore_restore_blocked');const target=targetEpoch??head.value.epoch;if(target>head.value.epoch||cursor>target)fail('firestore_replay_range_invalid');
   const where={compositeFilter:{op:'AND',filters:[{fieldFilter:{field:{fieldPath:'sequence'},op:'GREATER_THAN',value:{integerValue:String(cursor)}}},{fieldFilter:{field:{fieldPath:'sequence'},op:'LESS_THAN_OR_EQUAL',value:{integerValue:String(target)}}}]}};
   const rows=target===cursor?[]:await tx.query({collection:RECEIPTS.slice(0,-1),where,limit}),items=rows.map(row=>checkReceipt(row,row.path.slice(RECEIPTS.length)));
   if(items.length!==Math.min(limit,target-cursor)||items.some((r,n)=>r.sequence!==cursor+n+1))fail('firestore_replay_sequence_gap');const next=cursor+items.length;
   return {result:{items,cursor:next,hasMore:next<target,proof:proof(head),targetEpoch:target}};
  },{readOnly:true,deadline});
 }
 async function health({maxAgeMs=900000,deadline}={}){if(!Number.isSafeInteger(maxAgeMs)||maxAgeMs<1||maxAgeMs>86400000)fail('firestore_health_invalid');return transaction(async tx=>{
  const rows=await tx.get([CONTROL,WORKER]),head=checkControl(rows.get(CONTROL)),observed=rows.get(WORKER),v=observed?.value,p=proof(head),age=now()-v?.completedAt,old=v?.proof;
  const liveProof=exact(old,Object.keys(p))&&old.identityKeyId===p.identityKeyId&&old.storeBinding===p.storeBinding&&old.mode===p.mode&&old.restoreEpoch===p.restoreEpoch&&integer(old.epoch)&&old.epoch<=p.epoch&&stamp(old.controlUpdateTime);
  return {result:{ok:!!(head.value.mode==='open'&&exact(v,['schema',...Object.keys(common),'status','completedAt','proof'])&&bound(v,SCHEMAS.health)&&v.status==='scan_completed'&&liveProof&&time(v.completedAt)&&Number.isFinite(age)&&age>=0&&age<maxAgeMs),observed,proof:p}};
 },{readOnly:true,deadline});}
 async function recordHealth({proof:expected,status='scan_completed',observed,deadline}={}){
  if(!['scan_completed','scan_failed'].includes(status))fail('firestore_health_invalid');const completedAt=now();
  return transaction(async tx=>{const rows=await tx.get([CONTROL,WORKER]),head=checkControl(rows.get(CONTROL)),current=rows.get(WORKER);
   if(status==='scan_completed'&&!sameProof(expected,proof(head)))fail('firestore_control_changed');
   const value={schema:SCHEMAS.health,...common,status,completedAt,proof:status==='scan_completed'?expected:null};
   if(current&&isDeepStrictEqual(current.value,value))return {result:{updated:true,reconciled:true}};
   if(status==='scan_completed'&&(current?.updateTime??null)!==(observed?.updateTime??null))fail('firestore_health_superseded');
   if(status==='scan_failed'&&(!observed||current?.updateTime!==observed.updateTime))return {result:{updated:false}};
   return {writes:[{path:WORKER,value,...(current?{updateTime:current.updateTime}:{})}],result:{updated:true}};
  },{deadline});
 }
 function progressBackend(gcsQueue){
  const queueIdentity=getObjectBackendIdentity(gcsQueue);if(!queueIdentity||queueIdentity.provider!=='gcs')fail('firestore_progress_backend_invalid');
  const queueBinding=queueIdentity.identitySha256;
  const logicalPath=name=>{
   if(typeof name!=='string'||!(name===FS_REPLAY||/^ebay-deletion\/v1\/tombstones\/[a-f0-9]{64}\.json$/.test(name)||/^ebay-deletion\/v1\/tasks\/state-progress\/scoped\/[a-f0-9]{64}\/[a-f0-9]{64}\.json$/.test(name)))fail('firestore_progress_path_invalid');
   return PROGRESS+createHash('sha256').update(name).digest('hex');
  };
  const token=v=>v===null||typeof v==='string'&&v.length>0&&v.length<=8192&&!/[\x00-\x1f\x7f]/.test(v);
  const managed=/^beta-v1\/owners\/[a-f0-9]{64}\/(?:chats|workspaces|bookmarks|collection_items|price_alerts)\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/;
  function validValue(name,value){
   if(name===FS_REPLAY){
    const p=value?.proof;
    if(!exact(value,['schema','identityKeyId','storeBinding','proof','gateGeneration','cursor','targetEpoch','sweepId'])||!['pot.ebay-firestore-replay.v1',FIRESTORE_REPLAY_SCHEMA].includes(value.schema)||value.identityKeyId!==keyId||value.storeBinding!==scope.binding||!exact(p,['identityKeyId','storeBinding','controlUpdateTime','epoch','restoreEpoch','mode'])||p.identityKeyId!==keyId||p.storeBinding!==scope.binding||!stamp(p.controlUpdateTime)||!integer(p.epoch)||!integer(p.restoreEpoch)||!['open','closed','replay'].includes(p.mode)||typeof value.gateGeneration!=='string'||!/^[1-9][0-9]{0,31}$/.test(value.gateGeneration)||!integer(value.cursor)||!integer(value.targetEpoch)||value.cursor>value.targetEpoch||value.targetEpoch>p.epoch||!uuid(value.sweepId))fail('firestore_progress_value_invalid');return;
   }
   if(name.startsWith(STONE_ROOT)){
    if(!exact(value,['identitySchema','identityKeyId','identities']))fail('firestore_progress_value_invalid');checkedIdentityRecord(value,hashKey);return;
   }
   const fields=['schema','jobId','identitySchema','identityKeyId','identities','prefix','mode','gateGeneration','backendBinding','replaySweepId','cursor','nextCursor','names','index','loaded','completed','owner','leaseUntil','scanned','changed','removed','unresolved'];
   const match=/\/scoped\/([a-f0-9]{64})\/([a-f0-9]{64})\.json$/.exec(name);
   if(!exact(value,fields)||value.schema!=='pot.ebay-state-progress.v2'||value.jobId!==match[2]||value.backendBinding!==match[1]||value.prefix!=='beta-v1/owners/'||!['ordinary','replay'].includes(value.mode)||(value.mode==='ordinary'?value.replaySweepId!==null:!uuid(value.replaySweepId))||typeof value.gateGeneration!=='string'||!/^[1-9][0-9]{0,31}$/.test(value.gateGeneration)||!token(value.cursor)||!token(value.nextCursor)||!Array.isArray(value.names)||value.names.length>200||new Set(value.names).size!==value.names.length||value.names.some(n=>typeof n!=='string'||!managed.test(n))||!integer(value.index)||value.index>value.names.length||typeof value.loaded!=='boolean'||typeof value.completed!=='boolean'||!(value.owner===null||uuid(value.owner))||!time(value.leaseUntil)||['scanned','changed','removed','unresolved'].some(k=>!integer(value[k]))||!value.loaded&&(value.names.length!==0||value.index!==0||value.nextCursor!==null)||value.completed&&(value.loaded||value.cursor!==null))fail('firestore_progress_value_invalid');
   checkedIdentityRecord(value,hashKey);
  }
  function checkedRow(row,name){
   const v=row?.value;if(!row||!exact(v,['schema','identityKeyId','storeBinding','queueBinding','logicalName','value'])||v.schema!=='pot.ebay-firestore-progress.v1'||v.identityKeyId!==keyId||v.storeBinding!==scope.binding||v.queueBinding!==queueBinding||v.logicalName!==name)fail('firestore_progress_binding_invalid');validValue(name,v.value);return v.value;
  }
  const conflict=()=>{throw Object.assign(new Error('state_version_conflict'),{code:'state_version_conflict',reason:'firestore_progress_cas'});};
  const adapter=Object.freeze({
   async read(name,deadline){
    if(name===GATE)return gcsQueue.read(GATE,deadline);const path=logicalPath(name);
    return transaction(async tx=>{const rows=await tx.get([CONTROL,path]);checkControl(rows.get(CONTROL));const row=rows.get(path);return {result:row?{value:checkedRow(row,name),generation:row.updateTime}:null};},{readOnly:true,deadline});
   },
   async write(name,value,expected,deadline){
    const path=logicalPath(name);validValue(name,value);if(expected!=='0'&&!stamp(expected))fail('firestore_progress_cas');
    return transaction(async tx=>{
     const paths=[CONTROL,path],id=name.startsWith(STONE_ROOT)?name.slice(STONE_ROOT.length,-5):null;if(id)paths.push(RECEIPTS+id);
     const rows=await tx.get(paths);checkControl(rows.get(CONTROL));const row=rows.get(path);if(row)checkedRow(row,name);
     if(expected==='0'?!!row:!row||row.updateTime!==expected)conflict();
     if(id){const receipt=checkReceipt(rows.get(RECEIPTS+id),id);if(JSON.stringify(Object.values(receipt.identityHashes).sort())!==JSON.stringify([...value.identities].sort()))fail('firestore_progress_value_invalid');}
     const stored={schema:'pot.ebay-firestore-progress.v1',identityKeyId:keyId,storeBinding:scope.binding,queueBinding,logicalName:name,value:structuredClone(value)};
     return {writes:[{path,value:stored,...(row?{updateTime:row.updateTime}:{})}],after:c=>c.updateTimes[0]};
    },{deadline});
   },
  });
  const identity={schema:'pot.ebay-firestore-progress-backend.v1',provider:'firestore-progress',resource:scope.resource,storeBinding:scope.binding,queueBinding,bucket:queueIdentity.bucket};
  progressIdentities.set(adapter,Object.freeze({...identity,identitySha256:createHash('sha256').update(JSON.stringify(['pot.ebay-firestore-progress-backend.v1',scope.binding,queueBinding,keyId])).digest('hex')}));return adapter;
 }
 const ledger=Object.freeze({accept,lookup,pending,reviewBacklog,inspectReview,resolveCurrentScope,invalidateCurrentScope,reopenReviewAfterReplay,claim,finish,control,healthProof,assertControl,setMode,health,recordHealth,receiptsPage,progressBackend,bootstrapControlValue,inspectAdmin,bootstrapClosed,namespaceEmpty:options=>backend.namespaceEmpty(options),binding:scope.binding,resource:scope.resource});
 ledgers.set(ledger,Object.freeze({schema:'pot.ebay-firestore-ledger-identity.v1',resource:scope.resource,storeBinding:scope.binding,identityKeyId:keyId}));return ledger;
}
module.exports={createFirestoreRestBackend,createFirestoreDeletion,getFirestoreDeletionIdentity,getFirestoreProgressIdentity,encodeFields,decodeFields,storeBinding,CONTROL,WORKER,RECEIPTS,IDENTITIES,JOBS,PROGRESS,REVIEW_DECISIONS,FIRESTORE_REPLAY_SCHEMA,SCHEMAS,MAX_TIME,NEVER};
