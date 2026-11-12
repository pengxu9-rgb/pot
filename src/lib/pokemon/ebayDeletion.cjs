'use strict';
// Server-only. Credentials and unverified payloads never enter persistence/logs.
const {createHash,createHmac,createPublicKey,verify,randomUUID,timingSafeEqual}=require('node:crypto');
const {boundedJSON}=require('./googleObjectBackend.cjs');
const PATH='/api/ebay/marketplace-account-deletion';
const IDENTITY_SCHEMA='pot.ebay-account-identities.v2';
const IDENTITY_KINDS=new Set(['userId','username','eiasToken']);
const fail=code=>{throw Object.assign(new Error(code),{code});};
const text=v=>typeof v==='string'&&v.length>0&&v.length<=2048&&!/[\x00-\x1f\x7f]/.test(v);
const timestamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)&&Number.isFinite(Date.parse(v));
const digest=v=>createHash('sha256').update(v).digest('hex');
function workerConfiguration(env=process.env){
  if(typeof env.EBAY_DELETION_HASH_KEY!=='string'||Buffer.byteLength(env.EBAY_DELETION_HASH_KEY)<32||
    !/^[a-z0-9-]{3,63}$/.test(env.EBAY_DELETION_QUEUE_BUCKET||''))fail('deletion_configuration');
  return {hashKey:env.EBAY_DELETION_HASH_KEY,bucket:env.EBAY_DELETION_QUEUE_BUCKET};
}
function configuration(env=process.env){
  let u;try{u=new URL(env.EBAY_DELETION_ENDPOINT);}catch{fail('deletion_configuration');}
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||![PATH,PATH+'/'].includes(u.pathname)||
    u.href!==env.EBAY_DELETION_ENDPOINT||u.hostname==='localhost'||!u.hostname.includes('.')||/^\d[\d.]+$/.test(u.hostname)||u.hostname.includes(':')||
    !/^[A-Za-z0-9_-]{32,80}$/.test(env.EBAY_DELETION_VERIFICATION_TOKEN||'')||
    typeof env.EBAY_DELETION_HASH_KEY!=='string'||Buffer.byteLength(env.EBAY_DELETION_HASH_KEY)<32||
    !/^[a-z0-9-]{3,63}$/.test(env.EBAY_DELETION_QUEUE_BUCKET||''))fail('deletion_configuration');
  return {endpoint:u.href,verificationToken:env.EBAY_DELETION_VERIFICATION_TOKEN,hashKey:env.EBAY_DELETION_HASH_KEY,bucket:env.EBAY_DELETION_QUEUE_BUCKET};
}
function challenge(code,c){if(!text(code)||code.length>512)fail('deletion_bad_challenge');return {challengeResponse:digest(code+c.verificationToken+c.endpoint)};}
function decode64(v,max){
  if(typeof v!=='string'||!v||v.length>max||v.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(v))fail('deletion_signature');
  const b=Buffer.from(v,'base64');if(b.toString('base64')!==v)fail('deletion_signature');return b;
}
function signatureHeader(v){
  let h;try{h=JSON.parse(decode64(v,8192).toString('utf8'));}catch{fail('deletion_signature');}
  if(!h||!text(h.kid)||!/^[A-Za-z0-9_-]{1,200}$/.test(h.kid)||h.alg!==undefined&&h.alg!=='ecdsa'||h.digest!==undefined&&h.digest!=='SHA1')fail('deletion_signature');
  return {kid:h.kid,signature:decode64(h.signature,2048)};
}
function createPublicKeyProvider({clientId,clientSecret,networkEnabled=false,fetchImpl=fetch,now=Date.now}={}){
  const cache=new Map(),pending=new Map();let token;
  async function json(url,options){
    try{const r=await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(4000)});
      if(!r.ok){await r.body?.cancel();fail('deletion_key_unavailable');}return await boundedJSON(r,32768);
    }catch{fail('deletion_key_unavailable');}
  }
  async function load(kid){
    if(!networkEnabled||!text(clientId)||!text(clientSecret))fail('deletion_key_unavailable');
    if(!token||token.until<=now()){
      const d=await json('https://api.ebay.com/identity/v1/oauth2/token',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(clientId+':'+clientSecret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope'});
      if(!text(d.access_token)||!Number.isFinite(d.expires_in)||d.expires_in<=60)fail('deletion_key_unavailable');
      token={value:d.access_token,until:now()+(d.expires_in-60)*1000};
    }
    const d=await json('https://api.ebay.com/commerce/notification/v1/public_key/'+encodeURIComponent(kid),{headers:{Authorization:'Bearer '+token.value}});
    if(d.algorithm!=='ECDSA'||d.digest!=='SHA1'||typeof d.key!=='string')fail('deletion_key_unavailable');
    let key;try{key=createPublicKey(d.key.replace('-----BEGIN PUBLIC KEY-----','-----BEGIN PUBLIC KEY-----\n').replace('-----END PUBLIC KEY-----','\n-----END PUBLIC KEY-----'));}catch{fail('deletion_key_unavailable');}
    if(key.asymmetricKeyType!=='ec')fail('deletion_key_unavailable');
    if(cache.size>=100)cache.delete(cache.keys().next().value);cache.set(kid,{key,until:now()+3600000});return key;
  }
  return async kid=>{
    if(!/^[A-Za-z0-9_-]{1,200}$/.test(kid))fail('deletion_signature');
    const hit=cache.get(kid);if(hit&&hit.until>now())return hit.key;
    if(pending.has(kid))return pending.get(kid);if(pending.size>=8)fail('deletion_key_unavailable');
    const p=load(kid);pending.set(kid,p);try{return await p;}finally{pending.delete(kid);}
  };
}
function identityHash(v,key,kind='userId'){
  if(!IDENTITY_KINDS.has(kind)||!text(v))fail('deletion_identity_kind');
  return createHmac('sha256',key).update('ebay-account-v2\0'+kind+'\0'+v).digest('hex');
}
function identityKeyId(key){
  if(!(typeof key==='string'||Buffer.isBuffer(key))||Buffer.byteLength(key)<32)fail('deletion_hash_key');
  return createHmac('sha256',key).update('pot.ebay-account-key-binding.v1').digest('hex');
}
function checkedIdentityRecord(value,key){
  if(value?.identitySchema!==IDENTITY_SCHEMA)fail('deletion_identity_schema');
  if(typeof value.identityKeyId!=='string'||!/^[a-f0-9]{64}$/.test(value.identityKeyId))fail('deletion_identity_key');
  if(key!==undefined&&!timingSafeEqual(Buffer.from(value.identityKeyId,'hex'),Buffer.from(identityKeyId(key),'hex')))fail('deletion_identity_key');
  const ids=value.identities;
  if(!Array.isArray(ids)||ids.length<1||ids.length>3||new Set(ids).size!==ids.length||
    ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))fail('deletion_identities');
  return ids;
}
function notification(raw,key,{includeIdentityHashes=false}={}){
  let v;try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{fail('deletion_payload');}
  const n=v?.notification,d=n?.data;
  if(v?.metadata?.topic!=='MARKETPLACE_ACCOUNT_DELETION'||v.metadata.schemaVersion!=='1.0'||v.metadata.deprecated===true||
    !text(n?.notificationId)||!timestamp(n.eventDate)||!timestamp(n.publishDate)||!Number.isInteger(n.publishAttemptCount)||n.publishAttemptCount<1||!d||!text(d.userId)||['username','eiasToken'].some(k=>d[k]!==undefined&&!text(d[k])))fail('deletion_payload');
  const identities=[...new Set(['userId','username','eiasToken'].filter(k=>text(d[k])).map(k=>identityHash(d[k],key,k)))].sort();
  const result={id:digest(n.notificationId),identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(key),identities,eventDate:n.eventDate};
  if(includeIdentityHashes)result.identityHashes=Object.fromEntries(['userId','username','eiasToken'].filter(k=>text(d[k])).map(k=>[k,identityHash(d[k],key,k)]));
  return result;
}
function createReceiver({config,backend,getKey,commitNotification,includeIdentityHashes=false,now=Date.now,alert=()=>{}}){
  if(commitNotification!==undefined&&typeof commitNotification!=='function')fail('deletion_configuration');
  async function accept(raw,header){
    const h=signatureHeader(header),key=await getKey(h.kid);let valid=false;
    try{valid=key.asymmetricKeyType==='ec'&&verify('sha1',raw,key,h.signature);}catch{}
    if(!valid)fail('deletion_signature');
    const n=notification(raw,config.hashKey,{includeIdentityHashes});
    if(!commitNotification)await require('./ebayDeletionStore.cjs').requireGate(backend,['open','closed','replay'],undefined,config.hashKey);
    if(commitNotification)await commitNotification(n);
    else await require('./ebayNotificationFence.cjs').withNotificationFence({queue:backend,hashKey:config.hashKey,notification:n,now});
  }
  return async(req,res)=>{
    const send=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(body===undefined?undefined:JSON.stringify(body));};
    let u;try{u=new URL(req.url,'http://internal.invalid');}catch{send(400,{error:'invalid_request'});return;}
    if(![PATH,PATH+'/'].includes(u.pathname)){send(404,{error:'not_found'});return;}
    try{
      if(req.method==='GET'){
        if([...u.searchParams.keys()].some(k=>k!=='challenge_code')||u.searchParams.getAll('challenge_code').length!==1)fail('deletion_bad_challenge');
        // Exact subscribed endpoint, independent of proxy Host / Forwarded headers.
        send(200,challenge(u.searchParams.get('challenge_code'),config));return;
      }
      if(req.method!=='POST'){res.setHeader('Allow','GET, POST');send(405,{error:'method_not_allowed'});return;}
      if(u.search||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding']&&req.headers['content-encoding']!=='identity')fail('deletion_payload');
      if(req.rawHeaders?.filter((v,i)=>i%2===0&&v.toLowerCase()==='x-ebay-signature').length!==1)fail('deletion_signature');
      signatureHeader(req.headers['x-ebay-signature']);
      const parts=[];let size=0;for await(const p of req){size+=p.length;if(size>65536)fail('deletion_payload');parts.push(p);}
      await accept(Buffer.concat(parts),req.headers['x-ebay-signature']);send(204);
    }catch(e){const status=e.code==='deletion_signature'?412:['deletion_payload','deletion_bad_challenge'].includes(e.code)?400:503;
      if(status===503)alert({event:'ebay_deletion_receive_failed',severity:'ERROR'});send(status,{error:status===503?'temporarily_unavailable':'invalid_notification'});}
  };
}
function redactDocument(doc,identities,key,{hasHistory=false,trustImmutableUserId=false}={}){
  const wanted=new Set(identities);let removed=0,unresolved=0;
  const matches=(kind,v)=>text(v)&&wanted.has(identityHash(v,key,kind));
  const containers=new Set(['offers','listings','offer','listing','selected_offer']);
  const fields=new Set(['source','platform','seller_native_id','seller','offer_id','native_id','title','url','scope',
    'price_minor','currency','availability','observed_at','fresh_until','grade','identity_status','synthetic',
    'purchase_link','listing_photos','identity_evidence','source_status_text','seller_condition','evidence_ref',
    'certificate_number_claim','authenticity_verified','physical_authenticity_verified','certificate',
    'listing_status','listing_quantity','platform_product_reference','coverage']);
  const nestedFields=new Set([...fields,'id','userId','eiasToken','username','display_name','reputation',
    'rating','value','scale','review_count','positive_feedback_percent','feedback_score','company',
    'certificate_verified','kind','evidence','review_required','review_reasons','special_label','number_claim',
    'physical_authenticity','status','role','image_sha256','sha256','width','height']);
  function unknownNested(v){
    if(!v||typeof v!=='object')return false;
    if(Array.isArray(v))return v.some(unknownNested);
    return Object.keys(v).some(k=>!nestedFields.has(k))||Object.values(v).some(unknownNested);
  }
  function nestedSource(v){
    if(!v||typeof v!=='object')return false;
    if(Array.isArray(v))return v.some(nestedSource);
    if(Object.hasOwn(v,'source')||Object.hasOwn(v,'platform'))return true;
    return Object.values(v).some(nestedSource);
  }
  function visit(v,container='',root=false){
    if(Array.isArray(v))return v.map(a=>visit(a,container)).filter(a=>a!==undefined);
    if(!v||typeof v!=='object')return v;
    const sources=[v.source,v.platform].filter(a=>a!==undefined&&a!==null);
    const ebay=sources.some(a=>['ebay','ebay_us'].includes(a));
    const ambiguousEbay=sources.some(a=>typeof a==='string'&&/ebay/i.test(a.normalize('NFKC'))&&!['ebay','ebay_us'].includes(a));
    const typed=[['userId',v.seller?.userId],['eiasToken',v.seller?.eiasToken],['username',v.seller?.username]].filter(([,a])=>a!=null);
    const strong=trustImmutableUserId&&text(v.seller?.userId);
    const untyped=!strong&&[v.seller_native_id,v.seller?.id].some(a=>a!=null);
    const hasMatch=strong?matches('userId',v.seller.userId):typed.some(([kind,a])=>matches(kind,a));
    const coherent=sources.every(a=>['ebay','ebay_us'].includes(a))&&(strong?hasMatch:typed.length>0&&!untyped&&typed.every(([kind,a])=>matches(kind,a)));
    // A legacy generic seller.id has no identity kind. Never infer a stable ID
    // from a username/EIAS hash collision; unresolved lineage requires review.
    if(ambiguousEbay&&(wanted.size>0||hasHistory))unresolved++;
    if(trustImmutableUserId&&ebay&&sources.some(a=>!['ebay','ebay_us'].includes(a)))unresolved++;
    // Every accepted notification includes immutable userId, but its aliases
    // are optional. An unmatched username/EIAS alone cannot prove another
    // account; retain and quarantine it rather than return uncertain data.
    // Existing exact typed matches keep their scoped erasure semantics.
    if(ebay&&(wanted.size>0||hasHistory)&&(hasMatch||!text(v.seller?.userId)||untyped||typed.length===0||typed.some(([,a])=>!text(a)))){
      // Only known listing containers/fields can be removed. Never delete a
      // managed document root or a wrapper containing independently sourced data.
      if(!root&&coherent&&containers.has(container)&&Object.keys(v).every(k=>fields.has(k))&&
          !Object.values(v).some(nestedSource)&&!Object.values(v).some(unknownNested)){
        removed++;return undefined;
      }
      unresolved++;
    }
    return Object.fromEntries(Object.entries(v).map(([k,a])=>[k,visit(a,k)]).filter(([,a])=>a!==undefined));
  }
  const value=visit(structuredClone(doc),'',true);
  // Opaque anchors have no seller/platform lineage. Preserve their data and
  // quarantine this document instead of clearing an unrelated platform's choice.
  if(removed&&value&&(value.commerceAnchor!=null||value.commercePending!=null))unresolved++;
  const mark=unresolved>0&&value&&typeof value==='object'&&!Array.isArray(value)&&value.ebayDeletionReviewRequired!==true;
  if(mark)value.ebayDeletionReviewRequired=true;
  const changed=removed>0||!!mark;
  if(changed&&Number.isInteger(value?.version))value.version++;
  return {value,changed,removed,unresolved};
}
const WORKER_HEALTH_KEY='ebay-deletion/v1/tasks/worker-health.json';
const HEALTH_PROOF_FIELDS=['identityKeyId','queueBinding','authorityBinding','authorityGeneration','fenceGeneration','gateGeneration','workerScanGeneration'];
function validHealthProof(proof){
  return proof&&typeof proof==='object'&&!Array.isArray(proof)&&Object.keys(proof).sort().join(',')===[...HEALTH_PROOF_FIELDS].sort().join(',')&&
    ['identityKeyId','queueBinding','authorityBinding'].every(k=>typeof proof[k]==='string'&&/^[a-f0-9]{64}$/.test(proof[k]))&&
    ['authorityGeneration','fenceGeneration','gateGeneration','workerScanGeneration'].every(k=>typeof proof[k]==='string'&&/^[1-9][0-9]{0,31}$/.test(proof[k]));
}
async function recordWorkerHeartbeat(backend,now=Date.now,{proof,deadline,assertCurrent}={}){
  if(proof!==undefined&&!validHealthProof(proof))fail('deletion_heartbeat_proof');
  if(assertCurrent!==undefined&&typeof assertCurrent!=='function')fail('deletion_heartbeat_current_check');
  for(let attempt=0;attempt<3;attempt++){
    const old=await backend.read(WORKER_HEALTH_KEY,deadline);
    // Read the CAS candidate first: checking only before this read could admit
    // a newer beat, then overwrite it with an older observation. Retry checks
    // must also validate the captured proof against the current scan controls.
    if(assertCurrent)await assertCurrent();
    const value={schema:proof===undefined?'pot.ebay-worker-health.v1':'pot.ebay-worker-health.v2',status:'scan_completed',completedAt:now(),...(proof===undefined?{}:{proof:{...proof}})};
    try{await backend.write(WORKER_HEALTH_KEY,value,old?.generation||'0',deadline);return;}
    catch(e){if(e.code!=='state_version_conflict')throw e;}
  }
  fail('deletion_heartbeat_conflict');
}
async function workerHealth(backend,now=Date.now,maxAgeMs=900000,{proof,deadline}={}){
  try{const row=await backend.read(WORKER_HEALTH_KEY,deadline),v=row?.value,age=now()-v?.completedAt;
    const valid=proof===undefined?v?.schema==='pot.ebay-worker-health.v1':
      v?.schema==='pot.ebay-worker-health.v2'&&validHealthProof(proof)&&validHealthProof(v.proof)&&HEALTH_PROOF_FIELDS.every(k=>proof[k]===v.proof[k]);
    return !!valid&&Number.isSafeInteger(v.completedAt)&&v.completedAt>=0&&v.status==='scan_completed'&&Number.isFinite(age)&&age>=0&&age<maxAgeMs;
  }catch{return false;}
}
const WORKER_SCAN_KEY='ebay-deletion/v1/tasks/worker-scan.json';
const TASK_ROOT='ebay-deletion/v1/tasks/';
const STATE_PROGRESS_ROOT=TASK_ROOT+'state-progress/';
const SCAN_SCHEMA='pot.ebay-worker-scan.v1';
const reserved=name=>name===WORKER_HEALTH_KEY||name===WORKER_SCAN_KEY||typeof name==='string'&&name.startsWith(STATE_PROGRESS_ROOT);
function initialScan(){return {schema:SCAN_SCHEMA,cursor:null,nextCursor:null,names:[],index:0,loaded:false,owner:null,leaseUntil:0};}
function checkedScan(value){
  const token=v=>v===null||typeof v==='string'&&v.length>0&&v.length<=8192;
  if(value?.schema!==SCAN_SCHEMA||!token(value.cursor)||!token(value.nextCursor)||
    !Array.isArray(value.names)||value.names.length>200||new Set(value.names).size!==value.names.length||
    value.names.some(name=>typeof name!=='string'||name.length>1024||!name.startsWith(TASK_ROOT)||reserved(name))||
    !Number.isSafeInteger(value.index)||value.index<0||value.index>value.names.length||typeof value.loaded!=='boolean'||
    !(value.owner===null||typeof value.owner==='string'&&/^[a-f0-9-]{36}$/.test(value.owner))||
    !Number.isFinite(value.leaseUntil)||value.leaseUntil<0||
    !value.loaded&&(value.names.length!==0||value.index!==0||value.nextCursor!==null))fail('deletion_scan_checkpoint');
  return value;
}
function createWorker({backend,erase,verifyReceipt,hashKey,now=Date.now,alert=()=>{},leaseMs=300000,runMs=200000,maxTasksPerRun=100}){
  if(!Number.isSafeInteger(runMs)||runMs<1||runMs>200000||!Number.isSafeInteger(maxTasksPerRun)||
    maxTasksPerRun<1||maxTasksPerRun>1000||!Number.isSafeInteger(leaseMs)||leaseMs<10000||
    verifyReceipt!==undefined&&typeof verifyReceipt!=='function')fail('deletion_worker_configuration');
  const log=value=>alert({severity:'ERROR',...value});
  async function process(name,{record,deadline=now()+runMs}={}){
    if(reserved(name))return;
    let r=record===undefined?await backend.read(name,deadline):record;
    if(!r)return;
    const value=r.value&&typeof r.value==='object'&&!Array.isArray(r.value)?r.value:{};
    let valid=true;try{identityKeyId(hashKey);checkedIdentityRecord(value,hashKey);}catch{valid=false;}
    const attempts=Number.isSafeInteger(value.attempts)&&value.attempts>=0?value.attempts:0;
    const terminal=valid&&['awaiting_review','processed_current_scope'].includes(value.status);
    let recovered=false;
    if(valid&&verifyReceipt){
      try{
        const receipt=await verifyReceipt(value,{name,deadline:Math.min(deadline-1000,now()+230000)});
        recovered=receipt?.recovered===true;
      }catch{
        // Another processor may still own a valid task lease. Receipt reads
        // happen before claiming the task, so failure must not revoke that
        // owner's generation or turn its future working lease into a retry.
        if(value.status==='working'&&Number.isFinite(value.nextAt)&&value.nextAt>now()){
          log({event:'ebay_deletion_receipt_failed'});fail('deletion_receipt_unavailable');
        }
        // Terminal and deferred tasks still carry deletion authority. Never let
        // their status hide a missing/corrupt suppression record or emit a
        // healthy completion after its repair failed. Preserve original receipt
        // metadata, make retry durable, and surface failure to the scan caller.
        const retry={...value,status:'pending',attempts:attempts+1,
          nextAt:now()+Math.min(3600000,1000*2**Math.min(attempts+1,12))};
        delete retry.owner;delete retry.processedAt;
        try{await backend.write(name,retry,r.generation,deadline);}
        finally{log({event:'ebay_deletion_retry',attempts:retry.attempts});}
        fail('deletion_receipt_unavailable');
      }
    }
    if(terminal&&!recovered)return;
    if(!terminal&&['pending','working'].includes(value.status)&&Number.isFinite(value.nextAt)&&value.nextAt>now())return;
    const job={...value,status:'working',owner:randomUUID(),nextAt:now()+leaseMs,attempts,
      // Missing/corrupt receipt metadata must not silently acquire authority
      // from the worker clock; the real service's receipt guard rejects it.
      createdAt:value.createdAt};
    try{r={value:job,generation:await backend.write(name,job,r.generation,deadline)};}
    catch(e){if(e.code==='state_version_conflict')return;throw e;}
    try{
      identityKeyId(hashKey);checkedIdentityRecord(job,hashKey);
      if(!['pending','working'].includes(value.status)&&!(terminal&&recovered))fail('deletion_task_record');
      const eraseDeadline=Math.min(deadline-1000,now()+230000,now()+leaseMs-10000);
      if(eraseDeadline<=now())fail('deletion_scan_budget');
      const result=await erase(job,{deadline:eraseDeadline});
      if(result.continueRequired===true){
        const progress={...job,status:'pending',nextAt:now()+1000,result};
        delete progress.owner;delete progress.processedAt;
        await backend.write(name,progress,r.generation,deadline);
        alert({event:'ebay_deletion_progress',severity:'INFO'});return;
      }
      const done={...job,status:result.reviewRequired?'awaiting_review':'processed_current_scope',nextAt:0,processedAt:now(),result};
      delete done.owner;await backend.write(name,done,r.generation,deadline);
      if(result.reviewRequired)log({event:'ebay_deletion_review_required',status:'awaiting_review'});
    }catch{
      const retry={...job,status:'pending',attempts:attempts+1,nextAt:now()+Math.min(3600000,1000*2**Math.min(attempts+1,12))};
      delete retry.owner;await backend.write(name,retry,r.generation,deadline);
      log({event:'ebay_deletion_retry',attempts:retry.attempts});
    }
  }
  return {process,async run(){
    const deadline=now()+runMs,old=await backend.read(WORKER_SCAN_KEY,deadline),owner=randomUUID();
    let scan=old?checkedScan(old.value):initialScan(),generation=old?.generation||'0';
    if(scan.owner!==null&&scan.leaseUntil>now())return {acquired:false,visited:0,failures:0,sweepCompleted:false};
    scan={...scan,owner,leaseUntil:deadline+10000};
    try{generation=await backend.write(WORKER_SCAN_KEY,scan,generation,deadline);}
    catch(error){if(error.code==='state_version_conflict')return {acquired:false,visited:0,failures:0,sweepCompleted:false};throw error;}
    const save=async next=>{generation=await backend.write(WORKER_SCAN_KEY,next,generation,deadline);scan=next;};
    let visited=0,failures=0,pages=0,sweepCompleted=false;
    try{
      while(visited<maxTasksPerRun&&now()<deadline-10000){
        if(!scan.loaded){
          if(++pages>10)break;
          const page=await backend.listPage(TASK_ROOT,scan.cursor||undefined,deadline);
          const names=page.names.filter(name=>!reserved(name)),nextCursor=page.cursor||null;
          if(nextCursor!==null&&nextCursor===scan.cursor)fail('deletion_scan_cursor');
          await save(checkedScan({...scan,names,index:0,nextCursor,loaded:true}));
        }
        if(scan.index===scan.names.length){
          if(scan.nextCursor===null){await save({...initialScan(),owner,leaseUntil:scan.leaseUntil});sweepCompleted=true;break;}
          await save({...scan,cursor:scan.nextCursor,nextCursor:null,names:[],index:0,loaded:false});continue;
        }
        const name=scan.names[scan.index];
        try{
          const row=await backend.read(name,deadline);
          if(row?.value?.status==='awaiting_review'||['pending','working'].includes(row?.value?.status)&&now()-row.value.createdAt>3600000)
            log({event:'ebay_deletion_backlog'});
          await process(name,{record:row,deadline:deadline-8000});
        }catch{failures++;log({event:'ebay_deletion_scan_item_failed'});}
        // Advance even after a handler failure. Its durable task/lease remains
        // retryable on the next sweep; a poison row cannot pin the scan head.
        await save({...scan,index:scan.index+1});visited++;
      }
      return {acquired:true,visited,failures,sweepCompleted};
    }finally{
      // CAS fences concurrent/restarted scanners. On persistence failure leave
      // the scan lease and current page in place for expiry/restart recovery.
      await save({...scan,owner:null,leaseUntil:0});
    }
  }};
}

module.exports={PATH,IDENTITY_SCHEMA,identityKeyId,checkedIdentityRecord,configuration,workerConfiguration,challenge,signatureHeader,createPublicKeyProvider,identityHash,notification,createReceiver,redactDocument,createWorker,WORKER_HEALTH_KEY,WORKER_SCAN_KEY,STATE_PROGRESS_ROOT,recordWorkerHeartbeat,workerHealth};
