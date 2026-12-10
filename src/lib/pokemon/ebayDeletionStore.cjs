'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {redactDocument,checkedIdentityRecord,identityKeyId,identityHash}=require('./ebayDeletion.cjs');
const {independentPersonal,unknownEbayDerivatives}=require('./ebayDeletionScope.cjs');
const {stripSeal,verifyNonEbaySeal,sealNonEbayState,getVerifiedOrigin}=require('./ebayStateProvenance.cjs');
const {chatSummary,unavailableChatSummary}=require('./conversationNavigation.cjs');
const {getObjectBackendIdentity}=require('./googleObjectBackend.cjs');
const {readStableFence,assertStableFence}=require('./ebayNotificationFence.cjs');
const {createHash,randomUUID}=require('node:crypto');
// Only the storage factory can issue a persistent identity. Arbitrary injected
// backends get process-local namespaces; their old checkpoints are never reused
// after a process restart and cannot serve as durable coverage certificates.
const injectedBackends=new WeakMap(),eraserIdentities=new WeakMap();
function backendIdentity(backend){
  const identity=getObjectBackendIdentity(backend)||require('./ebayFirestoreDeletion.cjs').getFirestoreProgressIdentity?.(backend);
  if(identity)return identity;
  if(!backend||!['object','function'].includes(typeof backend))unavailable('deletion_backend_identity');
  let local=injectedBackends.get(backend);
  if(!local){local=Object.freeze({schema:'pot.injected-backend-instance.v1',provider:'injected',identitySha256:createHash('sha256').update(randomUUID()).digest('hex')});injectedBackends.set(backend,local);}
  return local;
}
function backendScope(queue,state){
  const q=backendIdentity(queue),s=backendIdentity(state);
  return Object.freeze({schema:'pot.ebay-eraser-backend-scope.v1',backendBinding:createHash('sha256').update('pot.ebay-eraser-backend-scope.v1\0'+q.identitySha256+'\0'+s.identitySha256).digest('hex'),
    stable:['gcs','firestore-progress'].includes(q.provider)&&s.provider==='gcs',queue:q,state:s});
}
function getStateEraserIdentity(erase){return eraserIdentities.get(erase)||null;}
function stateProgressName(erase,id){
  const scope=getStateEraserIdentity(erase);if(!scope||typeof id!=='string'||!/^[-A-Za-z0-9_]{1,200}$/.test(id))unavailable('deletion_backend_identity');
  return STATE_PROGRESS_ROOT+'scoped/'+scope.backendBinding+'/'+id+'.json';
}
const ROOT='ebay-deletion/v1/tombstones/';
const GATE='ebay-deletion/v1/control/restore-gate.json';
const managedPattern=/^beta-v1\/owners\/[a-f0-9]{64}\/(chats|workspaces|bookmarks|collection_items|price_alerts)\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/;
const isManagedOwnerPath=name=>typeof name==='string'&&managedPattern.test(name);
function unavailable(reason){throw Object.assign(new Error('state_unavailable'),{code:'state_unavailable',reason});}
const staleLegacyHold=error=>error?.code==='state_unavailable'&&error.reason==='legacy_owner_hold_epoch_changed';
function assertManagedSize(name,value){
 const limit=managedPattern.exec(name)?.[1]==='workspaces'?1048576:2097152;
 if(Buffer.byteLength(JSON.stringify(value))>limit)throw Object.assign(new Error('state_storage_limit'),{code:'state_storage_limit'});
}
async function requireGate(queue,modes,deadline,hashKey){
  let row;try{row=await queue.read(GATE,deadline);}catch{unavailable('deletion_restore_gate_unavailable');}
  if(!hashKey||row?.value?.identityKeyId!==identityKeyId(hashKey)||row?.value?.schema!=='pot.ebay-restore-gate.v2'||!modes.includes(row.value.mode))unavailable('deletion_restore_blocked');
  return row;
}
// A partial or cyclic list is never a deletion snapshot. All actual callers
// also compare every returned row with the independently preserved authority.
async function readDeletionSnapshot(queue,hashKey,{deadline,now=Date.now,maxPages=5,maxRecords=1000,readConcurrency=16}={}){
  if(typeof now!=='function'||!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>10||
    !Number.isSafeInteger(maxRecords)||maxRecords<1||maxRecords>2000||
    !Number.isSafeInteger(readConcurrency)||readConcurrency<1||readConcurrency>16)unavailable('deletion_guard_configuration');
  const end=Math.min(deadline??Infinity,now()+5000),budget=()=>{if(!Number.isFinite(end)||now()>=end)unavailable('deletion_guard_deadline');};
  const rows=[],identities=[],names=new Set(),cursors=new Set();let cursor;
  for(let page=0;page<maxPages;page++){
    budget();const p=await queue.listPage(ROOT,cursor,end);budget();
    if(!p||!Array.isArray(p.names)||p.names.length>200||new Set(p.names).size!==p.names.length)unavailable('deletion_guard_scan_invalid');
    const pageNames=p.names.map(name=>{
      const match=typeof name==='string'&&/^ebay-deletion\/v1\/tombstones\/([-A-Za-z0-9_]{1,200})\.json$/.exec(name);
      if(!match||names.has(name)||names.size>=maxRecords)unavailable('deletion_guard_scan_bound');names.add(name);return {name,id:match[1]};
    });
    const pageRows=await require('./ebayDeletionAuthority.cjs').boundedReads(pageNames,async({name,id})=>{
      budget();const row=await queue.read(name,end);budget();if(!row)unavailable('deletion_guard_unavailable');
      if(!row.value||typeof row.value!=='object'||Array.isArray(row.value)||Object.keys(row.value).sort().join(',')!=='identities,identityKeyId,identitySchema')unavailable('deletion_tombstone_invalid');
      const ids=checkedIdentities(row.value,hashKey);
      return {id,identitySchema:row.value.identitySchema,identityKeyId:row.value.identityKeyId,identities:[...ids]};
    },{concurrency:readConcurrency,budget});
    for(const row of pageRows){rows.push(row);identities.push(...row.identities);}
    const next=p.cursor??null;if(next===null)return {rows,identities};
    if(typeof next!=='string'||!next||next.length>8192||/[\x00-\x1f\x7f]/.test(next)||cursors.has(next)||page===maxPages-1)unavailable('deletion_guard_scan_bound');
    cursors.add(next);cursor=next;
  }
  unavailable('deletion_guard_scan_bound');
}
function checkedIdentities(value,hashKey){
 try{return checkedIdentityRecord(value,hashKey);}catch{unavailable('deletion_tombstone_invalid');}
}
async function tombstone(backend,job,deadline){
  checkedIdentities(job);
  if(typeof job.id!=='string'||!/^[-A-Za-z0-9_]{1,200}$/.test(job.id))unavailable('deletion_tombstone_id');
  const name=ROOT+job.id+'.json',value={identitySchema:job.identitySchema,identityKeyId:job.identityKeyId,identities:job.identities};
  try{await backend.write(name,value,'0',deadline);}
  catch(e){const old=await backend.read(name,deadline);if(!old)throw e;if(JSON.stringify(old.value)!==JSON.stringify(value))throw Error('deletion_tombstone_conflict');}
}
// Per-job state progress is separate from receipt tasks and never a deletion certificate.
const STATE_PROGRESS_ROOT='ebay-deletion/v1/tasks/state-progress/';
const STATE_PROGRESS_SCHEMA='pot.ebay-state-progress.v2';
const progressFields=['schema','jobId','identitySchema','identityKeyId','identities','prefix','mode','gateGeneration',
  'backendBinding','replaySweepId','cursor','nextCursor','names','index','loaded','completed','owner','leaseUntil','scanned','changed','removed','unresolved'];
const cursorToken=v=>v===null||typeof v==='string'&&v.length>0&&v.length<=8192&&!/[\x00-\x1f\x7f]/.test(v);
function checkedStateProgress(value,job,prefix){
  if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).sort().join(',')!==[...progressFields].sort().join(',')||
    value.schema!==STATE_PROGRESS_SCHEMA||value.jobId!==job.id||value.identitySchema!==job.identitySchema||
    value.identityKeyId!==job.identityKeyId||JSON.stringify(value.identities)!==JSON.stringify(job.identities)||value.prefix!==prefix||
    !/^[a-f0-9]{64}$/.test(value.backendBinding)||
    !(value.mode==='ordinary'?value.replaySweepId===null:replayUuid(value.replaySweepId))||
    !['ordinary','replay'].includes(value.mode)||typeof value.gateGeneration!=='string'||!/^\d{1,32}$/.test(value.gateGeneration)||
    !cursorToken(value.cursor)||!cursorToken(value.nextCursor)||!Array.isArray(value.names)||value.names.length>200||
    new Set(value.names).size!==value.names.length||value.names.some(name=>typeof name!=='string'||!managedPattern.test(name))||
    !Number.isSafeInteger(value.index)||value.index<0||value.index>value.names.length||typeof value.loaded!=='boolean'||typeof value.completed!=='boolean'||
    !(value.owner===null||typeof value.owner==='string'&&/^[a-f0-9-]{36}$/.test(value.owner))||
    !Number.isFinite(value.leaseUntil)||value.leaseUntil<0||
    ['scanned','changed','removed','unresolved'].some(key=>!Number.isSafeInteger(value[key])||value[key]<0)||
    !value.loaded&&(value.names.length!==0||value.index!==0||value.nextCursor!==null)||
    value.completed&&(value.loaded||value.cursor!==null))unavailable('deletion_state_progress_invalid');
  return value;
}
// Applies only to managed Pot user state, not shared card catalog/media or OAuth accounts.
function createStateEraser({queue,state,hashKey,trustImmutableUserId=false,validateControl,prefix='beta-v1/owners/',now=Date.now,maxObjectsPerRun=50}){
  if(prefix!=='beta-v1/owners/'||validateControl!==undefined&&typeof validateControl!=='function')throw Error('deletion_scope');
  if(typeof now!=='function'||!Number.isSafeInteger(maxObjectsPerRun)||maxObjectsPerRun<1||maxObjectsPerRun>200)throw Error('deletion_state_progress_configuration');
  const scope=backendScope(queue,state);
  const erase=async (job,{deadline,replay=false,replaySweepId}={})=>{
    checkedIdentities(job,hashKey);
    if(typeof job.id!=='string'||!/^[-A-Za-z0-9_]{1,200}$/.test(job.id))unavailable('deletion_tombstone_id');
    const started=now(),end=Math.min(deadline??Infinity,started+200000),mode=replay?'replay':'ordinary';
    if(replay?!replayUuid(replaySweepId):replaySweepId!==undefined)unavailable('deletion_replay_sweep_invalid');
    const sweep=replay?replaySweepId:null;
    if(!Number.isFinite(started)||!Number.isFinite(end)||end<=started)unavailable('deletion_state_progress_deadline');
    const budget=()=>{if(now()>=end)unavailable('deletion_state_progress_deadline');};
    const modes=replay?['replay']:['open'];
    // Capture the control-object generation. A closed->replay transition resets
    // even a partially scanned ordinary job, so restored prefixes are rescanned.
    async function control(){
      budget();
      if(validateControl)await validateControl({deadline:end,replay});
      await requireGate(queue,modes,end,hashKey);
      const row=await queue.read(GATE,end);
      if(row?.value?.schema!=='pot.ebay-restore-gate.v2'||row.value.identityKeyId!==identityKeyId(hashKey)||
        !modes.includes(row.value.mode)||typeof row.generation!=='string'||!/^\d{1,32}$/.test(row.generation))unavailable('deletion_restore_blocked');
      return row.generation;
    }
    const epoch=await control();await tombstone(queue,job);
    const name=stateProgressName(erase,job.id),owner=randomUUID();
    let record=await queue.read(name,end),scan=record?checkedStateProgress(record.value,job,prefix):null;
    if(scan&&scan.backendBinding!==scope.backendBinding)unavailable('deletion_state_progress_backend_mismatch');
    if(scan?.owner&&scan.leaseUntil>now())unavailable('deletion_state_progress_busy');
    const initial=()=>({schema:STATE_PROGRESS_SCHEMA,jobId:job.id,identitySchema:job.identitySchema,identityKeyId:job.identityKeyId,
      identities:[...job.identities],prefix,mode,gateGeneration:epoch,backendBinding:scope.backendBinding,replaySweepId:sweep,cursor:null,nextCursor:null,names:[],index:0,loaded:false,completed:false,
      owner:null,leaseUntil:0,scanned:0,changed:0,removed:0,unresolved:0});
    const result=unfinished=>({changed:scan.changed,removed:scan.removed,unresolved:scan.unresolved,scanned:scan.scanned,
      scope:'structured-managed-state-v1',backendBinding:scope.backendBinding,stableBackendBinding:scope.stable,gateGeneration:epoch,replaySweepId:sweep,
      backups:'7-day-soft-delete',reviewRequired:true,...(unfinished?{continueRequired:true}:{})});
    if(replay&&scan?.completed&&scan.mode===mode&&scan.gateGeneration===epoch&&scan.replaySweepId===sweep)return {...result(false),changed:0,removed:0,unresolved:0,scanned:0};
    if(!scan||scan.completed||scan.mode!==mode||scan.gateGeneration!==epoch||scan.replaySweepId!==sweep)scan=initial();
    async function save(next){
      budget();
      checkedStateProgress(next,job,prefix);
      const generation=await queue.write(name,next,record?.generation||'0',end);record={value:next,generation};scan=next;
    }
    await save({...scan,owner,leaseUntil:started+300000});
    let originalError,visited=0,pages=0;
    const headroom=()=>now()+40000>=end;
    async function held(){
      budget();
      const latest=await queue.read(name,end);
      budget();
      if(!latest||latest.generation!==record.generation||latest.value?.owner!==owner||latest.value.leaseUntil<=now())
        unavailable('deletion_state_progress_lease_lost');
    }
    try{
      while(true){
        if(scan.completed)return result(false);
        if(scan.loaded&&scan.index===scan.names.length){
          if(scan.nextCursor===null){await save({...scan,loaded:false,completed:true,cursor:null,names:[],index:0,nextCursor:null});continue;}
          await save({...scan,cursor:scan.nextCursor,nextCursor:null,names:[],index:0,loaded:false});
        }
        if(visited>=maxObjectsPerRun||pages>=10||headroom())return result(true);
        if(!scan.loaded){
          const page=await state.listPage(prefix,scan.cursor??undefined,end);pages++;
          if(!page||!Array.isArray(page.names)||page.names.length>200||page.names.some(n=>typeof n!=='string')||
            new Set(page.names).size!==page.names.length||!cursorToken(page.cursor??null)||page.cursor!=null&&page.cursor===scan.cursor)
            unavailable('deletion_state_progress_page');
          await save({...scan,names:page.names.filter(n=>managedPattern.test(n)),nextCursor:page.cursor??null,index:0,loaded:true});
          continue;
        }
        const object=scan.names[scan.index],row=await state.read(object,end);
        let update={changed:false,removed:0,unresolved:0};
        if(row&&!verifyNonEbaySeal(object,row.value,hashKey)&&!independentPersonal(row.value,managedPattern.exec(object)?.[1])){
          update=protectedResult(row.value,job.identities,hashKey,{trustImmutableUserId});
          if(update.changed){
            if(update.value===undefined)unavailable('deletion_root_removal_forbidden');
            await held();if(await control()!==epoch)unavailable('deletion_state_progress_gate_changed');
            checkedIdentities(job,hashKey);assertManagedSize(object,update.value);await state.write(object,update.value,row.generation,end);
          }
        }
        // Advance only after state handling succeeds. An unacknowledged
        // checkpoint may already be durable; either resume path is idempotent
        // and never skips an object whose state handling did not finish.
        await save({...scan,index:scan.index+1,scanned:scan.scanned+1,changed:scan.changed+(update.changed?1:0),
          removed:scan.removed+update.removed,unresolved:scan.unresolved+update.unresolved});visited++;
      }
    }catch(error){originalError=error;throw error;}
    finally{
      try{await save({...scan,owner:null,leaseUntil:0});}catch(error){if(!originalError)throw error;}
    }
  };
  eraserIdentities.set(erase,scope);return erase;
}
function protectedResult(value,identities,hashKey,options={}){
  const r=redactDocument(value,identities,hashKey,options);
  if((identities.length||options.hasHistory)&&unknownEbayDerivatives(r.value)){
    // An earlier quarantine marker is still unresolved. Report it without
    // rewriting the object or counting a newly detected issue twice.
    if(r.value?.ebayDeletionReviewRequired===true)r.unresolved=Math.max(r.unresolved,1);
    else if(r.value&&typeof r.value==='object'&&!Array.isArray(r.value)){
      r.value.ebayDeletionReviewRequired=true;r.unresolved++;if(!r.changed&&Number.isInteger(r.value.version))r.value.version++;r.changed=true;
    }
  }
  return r;
}

// Positive evidence for the existing, narrowly defined owner-state scope.
// This observation does not drain writers, authorize closure, or certify
// other stores, old generations, external copies, or physical erasure.
async function inspectIndependentManagedScope({ledger,queue,state,hashKey,deadline=Date.now()+25000}={}){
  const schema='pot.ebay-managed-absence-observation.v1',scope='structured-managed-state-v1';
  const base={schema,scope,complete:false,externalQuiescenceVerified:false,externalCopies:'unverified'};
  const blocked=(reason,counts)=>({...base,status:'review_required',reason,...(counts?{counts}:{})});
  const q=getObjectBackendIdentity(queue),s=getObjectBackendIdentity(state);
  const fs=require('./ebayFirestoreDeletion.cjs').getFirestoreDeletionIdentity(ledger);
  if(typeof hashKey!=='string'||Buffer.byteLength(hashKey)<32||q?.bucket!=='pivota-prod-pot-ebay-deletion-388293626878'||s?.bucket!=='pivota-prod-pot-beta-state-388293626878'||
    q.endpoint!=='https://storage.googleapis.com'||s.endpoint!=='https://storage.googleapis.com'||
    fs?.resource!=='projects/pivota-prod/databases/pot-ebay-deletion'||fs.identityKeyId!==identityKeyId(hashKey))
    return blocked('scope_backend_unverified');
  const binding=async()=>{
    const proof=await ledger.healthProof({deadline});
    const gate=await requireGate(queue,['open'],deadline,hashKey);
    if(proof.mode!=='open'||proof.identityKeyId!==fs.identityKeyId||proof.storeBinding!==fs.storeBinding||
      typeof gate.generation!=='string'||!/^[1-9]\d{0,31}$/.test(gate.generation))unavailable('deletion_restore_blocked');
    return {restoreEpoch:proof.restoreEpoch,storeBinding:proof.storeBinding,gateGeneration:gate.generation};
  };
  const roster=async()=>{
    const page=await state.ownerGenerationPage(deadline);
    if(page.cursor!==null)return null; // A paginated roster is not a point observation.
    return page.entries.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  };
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const counts={objects:0,verifiedNonEbay:0,independentPersonal:0,shopifyChoicesOutsideScope:0,unverified:0};
  try{
    const before=await binding(),first=await roster();
    if(!first)return blocked('scope_inventory_incomplete');
    counts.objects=first.length;
    for(const [name,generation] of first){
      const match=managedPattern.exec(name);
      // Shopify checkout choices are separately scoped and are not a deletion
      // target. Unknown prefixes and active lease paths require manual review.
      if(!match&&/^beta-v1\/owners\/[a-f0-9]{64}\/shopify_choices\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/.test(name)){
        counts.shopifyChoicesOutsideScope++;continue;
      }
      if(!match){counts.unverified++;continue;}
      const row=await state.read(name,deadline);
      if(row?.generation!==generation)return blocked('scope_object_changed',counts);
      if(verifyNonEbaySeal(name,row.value,hashKey))counts.verifiedNonEbay++;
      else if(independentPersonal(row.value,match[1]))counts.independentPersonal++;
      else counts.unverified++;
    }
    if(!same(first,await roster()))return blocked('scope_roster_changed',counts);
    if(!same(before,await binding()))return blocked('scope_restore_changed',counts);
    if(counts.unverified)return blocked('scope_provenance_unverified',counts);
    const evidenceSha256=createHash('sha256').update(JSON.stringify([schema,scope,s.identitySha256,fs.identityKeyId,before,first,counts])).digest('hex');
    return {...base,status:'observed_no_match_in_current_scope',evidenceSha256,...before,counts};
  }catch{return blocked('scope_observation_unavailable',counts);}
}
function withDeletionGuard(backend,{queue,authority,indexed,hashKey,maintenance=()=>false,now=Date.now,independentProbeMs=250,expectedRestoreEpoch}){
  if(typeof now!=='function'||!Number.isInteger(independentProbeMs)||independentProbeMs<10||independentProbeMs>1000)throw Error('deletion_probe_configuration');
  if(!authority&&!indexed&&getObjectBackendIdentity(queue))unavailable('deletion_authority_configuration');
  if(authority&&getObjectBackendIdentity(backend)?.bucket===getObjectBackendIdentity(authority)?.bucket)unavailable('deletion_authority_backend_invalid');
  if(indexed&&(!require('./ebayFirestoreDeletion.cjs').getFirestoreDeletionIdentity(indexed)||!['lookup','healthProof'].every(k=>typeof indexed[k]==='function')||authority))unavailable('deletion_authority_configuration');
  if(expectedRestoreEpoch!==undefined&&(!indexed||!Number.isSafeInteger(expectedRestoreEpoch)||expectedRestoreEpoch<0))unavailable('legacy_owner_hold_configuration');
  const witness=authority?require('./ebayDeletionAuthority.cjs').createDeletionAuthority({queue,authority,hashKey,now}):null;
  const accessScope=new AsyncLocalStorage();
  const assertActive=()=>{if(maintenance())unavailable('state_maintenance');};
  const assertOwnerMutationActive=name=>{
    // Writer drain covers owner leases and Shopify choices as well as deletion-managed records.
    if(typeof name!=='string'||name.startsWith('beta-v1/owners/'))assertActive();
  };
  const persist=(name,value,generation,deadline)=>{assertActive();assertManagedSize(name,value);return backend.write(name,value,generation,deadline);};
  async function pureControl(deadline){
    assertActive();
    if(deadline!==undefined&&deadline<=now())throw Object.assign(new Error('state_timeout'),{code:'state_timeout'});
    const held=accessScope.getStore();
    let probe=held?.probe;
    if(!probe){
      const budget=Math.min(independentProbeMs,deadline===undefined?Infinity:deadline-now());
      // This is a best-effort restore signal for proven-only data. Whole-store
      // restore MUST first enable independent service maintenance and drain all
      // writers. Sensitive gate/tombstone reads never use this cache/deadline.
      // A timely block from either control wins even if the other read stalls.
      const probeDeadline = now() + budget;
      probe = new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), budget);
        let remaining = indexed ? 2 : 1;
        const finish = blocked => {
          clearTimeout(timer);
          resolve(blocked);
        };
        const observe = async read => {
          try {
            const row = await read();
            const mode = row?.value?.mode ?? row?.mode;
            if (mode === 'closed' || mode === 'replay') {
              finish(true);
              return;
            }
          } catch {
            // An unavailable control cannot block proven-only access.
          }
          remaining -= 1;
          if (remaining === 0) finish(false);
        };
        void observe(() => queue.read(GATE, probeDeadline));
        if (indexed) void observe(() => indexed.healthProof({deadline: probeDeadline}));
      });
      if(held)held.probe=probe;
    }
    const blocked=await probe;assertActive();
    if(blocked)unavailable('deletion_restore_blocked');
  }
  function candidateIdentities(value){
    const found=new Map();let count=0;
    const add=(kind,v)=>{if(typeof v!=='string'||!v||v.length>2048)return;const hash=identityHash(v,hashKey,kind);found.set(kind+':'+hash,{kind,hash});if(found.size>300)unavailable('deletion_authority_candidate_bound');};
    function visit(v,depth=0){
      if(++count>50000||depth>40)unavailable('deletion_authority_candidate_bound');
      if(!v||typeof v!=='object')return;
      if(!Array.isArray(v)&&[v.source,v.platform].some(source=>['ebay','ebay_us'].includes(source))){
        // Stable IDs dominate renameable aliases. Generic seller.id is never
        // guessed to be an immutable ID or converted into a username.
        if(typeof v.seller?.userId==='string')add('userId',v.seller.userId);
        else for(const kind of ['username','eiasToken'])add(kind,v.seller?.[kind]);
      }
      for(const child of Object.values(v))visit(child,depth+1);
    }
    visit(value);return [...found.values()];
  }
  const proofEqual=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
  async function indexedBefore(deadline){
    const proof=await indexed.healthProof({deadline});
    if(proof.identityKeyId!==identityKeyId(hashKey)||proof.mode!=='open')unavailable('deletion_restore_blocked');
    if(expectedRestoreEpoch!==undefined&&proof.restoreEpoch!==expectedRestoreEpoch)unavailable('legacy_owner_hold_epoch_changed');
    const gate=await requireGate(queue,['open'],deadline,hashKey);
    return {proof,gate};
  }
  async function indexedAssert(before,deadline){
    if((await requireGate(queue,['open'],deadline,hashKey)).generation!==before.gate.generation)unavailable('deletion_restore_gate_changed');
    if(!proofEqual(await indexed.healthProof({deadline}),before.proof))unavailable('deletion_authority_changed');assertActive();
  }
  async function clean(value,deadline){
    assertActive();deadline=Math.min(deadline??Infinity,now()+5000);
    if(indexed){
      const before=await indexedBefore(deadline),view=await indexed.lookup(candidateIdentities(value),{deadline});
      if(!proofEqual(view.proof,before.proof))unavailable('deletion_authority_changed');
      const ids=view.deleted.map(v=>v.hash);
      const result=protectedResult(value,ids,hashKey,{hasHistory:view.hasHistory,trustImmutableUserId:true});
      if(result.value?.ebayDeletionReviewRequired===true)unavailable('deletion_scope_review_required');
      await indexedAssert(before,deadline);return result.value;
    }
    const head=witness?await witness.readStable({deadline}):null;
    const gate=await requireGate(queue,['open'],deadline,hashKey),fence=await readStableFence(queue,hashKey,deadline);
    if(typeof gate.generation!=='string'||!(/^[1-9]\d{0,31}$/).test(gate.generation))unavailable('deletion_restore_blocked');
    const snapshot=await readDeletionSnapshot(queue,hashKey,{deadline,now});
    if(witness)await witness.assertProof(snapshot.rows,head,{deadline});
    const result=protectedResult(value,snapshot.identities,hashKey);
    if(result.value?.ebayDeletionReviewRequired===true)unavailable('deletion_scope_review_required');
    if((await requireGate(queue,['open'],deadline,hashKey)).generation!==gate.generation)unavailable('deletion_restore_gate_changed');
    await assertStableFence(queue,hashKey,fence,deadline);
    if(witness)await witness.assertStable(head,{deadline});
    assertActive();return result.value;
  }
  async function sensitiveMutation(operation,deadline){
    if(indexed){const before=await indexedBefore(deadline),check=()=>indexedAssert(before,deadline);const result=await operation(check);await check();return result;}
    const head=witness?await witness.readStable({deadline}):null;
    const before=await readStableFence(queue,hashKey,deadline);
    const check=async()=>{await assertStableFence(queue,hashKey,before,deadline);if(witness)await witness.assertStable(head,{deadline});assertActive();};
    const result=await operation(check);await check();return result;
  }
  function pure(name,value){return value==null||verifyNonEbaySeal(name,value,hashKey)||independentPersonal(value,managedPattern.exec(name)?.[1]);}
  async function read(name,deadline){
    if(!managedPattern.test(name))return backend.read(name,deadline);
    assertActive();const r=await backend.read(name,deadline);
    if(pure(name,r?.value)){await pureControl(deadline);return r;}
    let value;
    try{value=await clean(r.value,deadline);}catch(error){if(staleLegacyHold(error))return null;throw error;}
    assertActive();return {...r,value:value??null};
  }
  async function current(name,generation,deadline){
    assertActive();const old=await backend.read(name,deadline);
    if((old?.generation||'0')!==generation)throw Object.assign(new Error('state_version_conflict'),{code:'state_version_conflict'});
    return old;
  }
  async function provenBookmarkParent(name,value,deadline){
    if(managedPattern.exec(name)?.[1]!=='bookmarks')return true;
    if(typeof value?.conversationId!=='string'||typeof value?.messageId!=='string'||!value.card)return false;
    const parentName=name.replace(/\/bookmarks\/[^/]+$/, '/chats/'+value.conversationId+'.json');
    if(!managedPattern.test(parentName))return false;
    const parent=await backend.read(parentName,deadline);
    if(!verifyNonEbaySeal(parentName,parent?.value,hashKey))return false;
    const message=parent.value.messages?.find(m=>m.id===value.messageId&&m.role==='assistant'&&m.status==='accepted');
    if(!message||message.catalogRevision!==value.catalogRevision)return false;
    const expected=JSON.stringify(stripSeal(value.card));let nodes=0;
    function contains(v,depth=0){
      if(++nodes>50000||depth>40||!v||typeof v!=='object')return false;
      if(!Array.isArray(v)&&v.card_id===value.card.card_id&&JSON.stringify(stripSeal(v))===expected)return true;
      return Object.values(v).some(a=>contains(a,depth+1));
    }
    return contains(message);
  }
  return {...backend,read,
    // Lease-free reads call this first: maintenance stops them as it stops a lease write.
    ...(typeof backend.generation==='function'?{async generation(name,deadline){assertActive();return backend.generation(name,deadline);}}:{}),
    withDeletionAccessScope(operation){return accessScope.run({probe:null},operation);},
    async readChatNavigation(name,deadline){
      const match=managedPattern.exec(name);
      if(!match||match[1]!=='chats')unavailable('invalid_chat_navigation_scope');
      const id=name.slice(name.lastIndexOf('/')+1,-5);
      try{return chatSummary((await read(name,deadline))?.value,id);}
      catch(error){
        if(error.code!=='state_unavailable'||!['deletion_restore_gate_unavailable','deletion_restore_blocked',
          'deletion_guard_unavailable','deletion_tombstone_invalid','deletion_scope_review_required','deletion_restore_gate_changed',
          'deletion_notification_fence_unavailable','deletion_notification_fence_invalid','deletion_notification_fence_busy',
          'deletion_notification_fence_changed','deletion_guard_deadline','deletion_guard_scan_invalid','deletion_guard_scan_bound'].includes(error.reason)&&!error.reason?.startsWith('deletion_authority_')&&!error.reason?.startsWith('firestore_'))throw error;
        return unavailableChatSummary(id);
      }
    },
    async write(name,value,generation,deadline,provenanceHint){
      assertOwnerMutationActive(name);
      if(!managedPattern.test(name))return backend.write(name,value,generation,deadline);
      const old=await current(name,generation,deadline);
      assertManagedSize(name,value);
      const mayIssue=provenanceHint&&await provenBookmarkParent(name,value,deadline);
      let candidate=null;
      try{candidate=mayIssue?sealNonEbayState(name,value,hashKey,provenanceHint,old?.value):null;}
      catch(error){if(error?.code==='deletion_provenance_size')throw Object.assign(new Error('state_storage_limit'),{code:'state_storage_limit'});throw error;}
      value=candidate||stripSeal(value);
      // Never let a pure replacement bypass the guard on sensitive old data.
      if(pure(name,old?.value)&&pure(name,value)){await pureControl(deadline);return persist(name,value,generation,deadline);}
      return sensitiveMutation(async check=>{
        if(old&&!pure(name,old.value))await clean(old.value,deadline);
        const result=await clean(value,deadline);if(result===undefined)unavailable('deletion_root_removal_forbidden');
        await check();return persist(name,result,generation,deadline);
      },deadline);
    },
    async remove(name,generation,deadline){
      assertOwnerMutationActive(name);
      if(managedPattern.test(name)){
        const old=await current(name,generation,deadline);
        if(pure(name,old?.value))await pureControl(deadline);
        else return sensitiveMutation(async check=>{await clean(old.value,deadline);await check();return backend.remove(name,generation,deadline);},deadline);
        assertActive();
      }
      return backend.remove(name,generation,deadline);
    },
    async withdrawAuthority(name,deadline){
      const match=managedPattern.exec(name);if(!match||!['chats','workspaces'].includes(match[1]))unavailable('invalid_recovery_scope');
      assertActive();const row=await backend.read(name,deadline);
      if(!row){await pureControl(deadline);return {repaired:false,quarantined:false};}
      const origin=getVerifiedOrigin(name,row.value,hashKey);
      let indexedSnapshot=null;
      if(!origin&&indexed)try{indexedSnapshot=await indexedBefore(deadline);}
      catch(error){if(staleLegacyHold(error))return {repaired:false,quarantined:false};throw error;}
      const head=!origin&&witness?await witness.readStable({deadline}):null;
      const fence=origin||indexed?null:await readStableFence(queue,hashKey,deadline);
      let value,quarantined=false;
      if(origin){await pureControl(deadline);value=stripSeal(row.value);}
      else{
        await requireGate(queue,['open'],deadline,hashKey);
        try{value=await clean(row.value,deadline);}
        catch(e){if(e.code!=='state_unavailable'||e.reason!=='deletion_scope_review_required')throw e;quarantined=true;value=structuredClone(row.value);}
      }
      if(origin&&(match[1]==='chats'
        ?value.requiresReconfirmation===true&&value.commerceAnchor==null&&!value.pending&&!value.commercePending
        :value.needsReconfirmation===true&&value.session==null&&value.result==null&&value.savedDecision==null&&value.next_step==null)){
        // Fence old in-flight writes with a new object generation, without
        // growing an already-invalidated record at its exact storage limit.
        await pureControl(deadline);await persist(name,row.value,row.generation,deadline);
        return {repaired:true,quarantined:false};
      }
      if(quarantined)value={...value,ebayDeletionReviewRequired:true,confirmationInvalidatedByFailure:true,
        ...(match[1]==='chats'?{requiresReconfirmation:true}:{needsReconfirmation:true})};
      else if(match[1]==='chats')value={...value,requiresReconfirmation:true,...(Object.hasOwn(value,'commerceAnchor')?{commerceAnchor:null}:{})};
      else value={...value,session:null,result:null,next_step:null,savedDecision:null,needsReconfirmation:true,confirmationInvalidatedByFailure:true};
      if(Number.isInteger(value.version))value.version++;
      if(origin){
        try{value=sealNonEbayState(name,value,hashKey,origin,row.value);}
        catch(error){if(error?.code==='deletion_provenance_size')throw Object.assign(new Error('state_storage_limit'),{code:'state_storage_limit'});throw error;}
        if(!value)unavailable('deletion_provenance_repair');await pureControl(deadline);
      }
      else{await requireGate(queue,['open'],deadline,hashKey);if(indexedSnapshot)await indexedAssert(indexedSnapshot,deadline);else await assertStableFence(queue,hashKey,fence,deadline);if(witness)await witness.assertStable(head,{deadline});}
      await persist(name,value,row.generation,deadline);
      if(fence)await assertStableFence(queue,hashKey,fence,deadline);
      if(head)await witness.assertStable(head,{deadline});
      if(indexedSnapshot)await indexedAssert(indexedSnapshot,deadline);
      return {repaired:true,quarantined};
    },
  };
}
const REPLAY_SCAN_KEY=STATE_PROGRESS_ROOT+'replay/scan.json';
const REPLAY_PAGE_ROOT=STATE_PROGRESS_ROOT+'replay/pages/';
const REPLAY_SCAN_SCHEMA='pot.ebay-replay-scan.v2';
const replayFields=['schema','identityKeyId','gateGeneration','mode','sweepId','phase','cursor','nextCursor',
  'backendBinding','names','fingerprints','index','loaded','pageOrdinal','totalPages','owner','leaseUntil'];
const replayUuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const replayName=name=>typeof name==='string'&&name.startsWith(ROOT)&&/^[-A-Za-z0-9_]{1,200}\.json$/.test(name.slice(ROOT.length));
const replayFingerprint=value=>require('node:crypto').createHash('sha256').update(JSON.stringify({identitySchema:value.identitySchema,identityKeyId:value.identityKeyId,identities:value.identities})).digest('hex');
function checkedReplayScan(value,keyId){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...replayFields].sort().join(',')||
    value.schema!==REPLAY_SCAN_SCHEMA||value.identityKeyId!==keyId||value.mode!=='replay'||!replayUuid(value.sweepId)||
    !/^[a-f0-9]{64}$/.test(value.backendBinding)||
    typeof value.gateGeneration!=='string'||!/^\d{1,32}$/.test(value.gateGeneration)||!['apply','verify'].includes(value.phase)||
    !cursorToken(value.cursor)||!cursorToken(value.nextCursor)||!Array.isArray(value.names)||value.names.length>200||
    new Set(value.names).size!==value.names.length||value.names.some(name=>!replayName(name))||!Array.isArray(value.fingerprints)||
    value.fingerprints.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))||!Number.isSafeInteger(value.index)||value.index<0||value.index>value.names.length||
    typeof value.loaded!=='boolean'||!Number.isSafeInteger(value.pageOrdinal)||value.pageOrdinal<0||value.pageOrdinal>1000000000||
    !Number.isSafeInteger(value.totalPages)||value.totalPages<0||value.totalPages>1000000000||
    !(value.owner===null||replayUuid(value.owner))||!Number.isFinite(value.leaseUntil)||value.leaseUntil<0||
    (value.owner===null)!==(value.leaseUntil===0)||
    !value.loaded&&(value.names.length!==0||value.fingerprints.length!==0||value.index!==0||value.nextCursor!==null)||
    value.phase==='apply'&&(value.totalPages!==value.pageOrdinal||value.fingerprints.length<value.index||value.fingerprints.length>Math.min(value.index+1,value.names.length))||
    value.phase==='verify'&&(value.totalPages<1||value.pageOrdinal>=value.totalPages||value.cursor!==null||value.nextCursor!==null||value.fingerprints.length!==value.names.length))unavailable('deletion_replay_checkpoint_invalid');
  return value;
}
function replayPageName(scan){return REPLAY_PAGE_ROOT+scan.backendBinding+'/'+scan.sweepId+'/'+scan.pageOrdinal+'.json';}
function replayPage(scan){return {schema:'pot.ebay-replay-page.v2',identityKeyId:scan.identityKeyId,gateGeneration:scan.gateGeneration,backendBinding:scan.backendBinding,
  mode:'replay',sweepId:scan.sweepId,pageOrdinal:scan.pageOrdinal,names:scan.names,fingerprints:scan.fingerprints};}
function checkedReplayPage(value,scan){
  const keys=['schema','identityKeyId','gateGeneration','backendBinding','mode','sweepId','pageOrdinal','names','fingerprints'];
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==keys.sort().join(',')||
    value.schema!=='pot.ebay-replay-page.v2'||value.identityKeyId!==scan.identityKeyId||value.gateGeneration!==scan.gateGeneration||value.backendBinding!==scan.backendBinding||
    value.mode!=='replay'||value.sweepId!==scan.sweepId||value.pageOrdinal!==scan.pageOrdinal||!Array.isArray(value.names)||
    value.names.length>200||new Set(value.names).size!==value.names.length||value.names.some(name=>!replayName(name))||
    !Array.isArray(value.fingerprints)||value.fingerprints.length!==value.names.length||
    value.fingerprints.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v)))unavailable('deletion_replay_manifest_invalid');
  return value;
}
async function replayTombstones({queue,erase,deadline,maxPasses=3,hashKey,maintenanceConfirmed=false,now=Date.now,maxTombstonesPerRun=50}){
  if(maintenanceConfirmed!==true)unavailable('deletion_restore_maintenance_required');
  if(typeof now!=='function'||!Number.isSafeInteger(maxPasses)||maxPasses<1||maxPasses>10||
    !Number.isSafeInteger(maxTombstonesPerRun)||maxTombstonesPerRun<1||maxTombstonesPerRun>200)unavailable('deletion_replay_configuration');
  let keyId;try{keyId=identityKeyId(hashKey);}catch{unavailable('deletion_restore_blocked');}
  const branded=getStateEraserIdentity(erase),q=backendIdentity(queue),scope=branded||backendScope(queue,erase);
  if(branded&&scope.queue.identitySha256!==q.identitySha256)unavailable('deletion_replay_backend_mismatch');
  const started=now(),end=Math.min(deadline??Infinity,started+200000);
  if(!Number.isFinite(started)||!Number.isFinite(end)||end<=started)unavailable('deletion_replay_deadline');
  const budget=()=>{if(now()>=end)unavailable('deletion_replay_deadline');};
  async function control(){
    budget();let row;try{row=await queue.read(GATE,end);}catch{unavailable('deletion_restore_gate_unavailable');}
    if(row?.value?.schema!=='pot.ebay-restore-gate.v2'||row.value.mode!=='replay'||row.value.identityKeyId!==keyId||
      typeof row.generation!=='string'||!/^\d{1,32}$/.test(row.generation))unavailable('deletion_restore_blocked');
    return row.generation;
  }
  const epoch=await control(),owner=require('node:crypto').randomUUID();
  const initial=()=>({schema:REPLAY_SCAN_SCHEMA,identityKeyId:keyId,gateGeneration:epoch,backendBinding:scope.backendBinding,mode:'replay',sweepId:require('node:crypto').randomUUID(),
    phase:'apply',cursor:null,nextCursor:null,names:[],fingerprints:[],index:0,loaded:false,pageOrdinal:0,totalPages:0,owner:null,leaseUntil:0});
  let row=await queue.read(REPLAY_SCAN_KEY,end),scan=row?checkedReplayScan(row.value,keyId):initial();
  if(scan.owner!==null&&scan.leaseUntil>now())unavailable('deletion_replay_busy');
  if(scan.gateGeneration!==epoch||scan.backendBinding!==scope.backendBinding)scan=initial();
  async function save(next){
    budget();checkedReplayScan(next,keyId);
    const generation=await queue.write(REPLAY_SCAN_KEY,next,row?.generation||'0',end);row={value:next,generation};scan=next;
  }
  await save({...scan,owner,leaseUntil:end+10000});
  let replayed=0,verified=0,visited=0,pages=0,originalError;
  const result=(sweepCompleted=false,continuation=true)=>({replayed,verified,complete:false,reviewRequired:true,
    continueRequired:continuation,sweepCompleted,quiescenceVerified:false,backendBinding:scope.backendBinding,stableBackendBinding:scope.stable,gateGeneration:epoch,sweepId:scan.sweepId});
  async function held(){
    budget();if(await control()!==epoch)unavailable('deletion_replay_epoch_changed');
    const latest=await queue.read(REPLAY_SCAN_KEY,end);
    if(!latest||latest.generation!==row.generation||latest.value?.owner!==owner||latest.value.leaseUntil<=now())unavailable('deletion_replay_lease_lost');
  }
  async function loadJob(name,missingReason){
    if(!replayName(name))unavailable('deletion_tombstone_id');
    const tomb=await queue.read(name,end);if(!tomb)unavailable(missingReason);
    checkedIdentities(tomb.value,hashKey);
    if(Object.keys(tomb.value).sort().join(',')!=='identities,identityKeyId,identitySchema')unavailable('deletion_tombstone_invalid');
    return {job:{id:name.slice(ROOT.length,-5),identitySchema:tomb.value.identitySchema,identityKeyId:tomb.value.identityKeyId,identities:tomb.value.identities},fingerprint:replayFingerprint(tomb.value)};
  }
  try{
    while(true){
      budget();
      // Every completed page is retained as a bounded manifest. A separate,
      // resumable verification phase detects disappearances/changed identities
      // even after the apply cursor has moved past that page.
      if(scan.loaded&&scan.index===scan.names.length){
        await held();
        if(scan.phase==='apply'){
          const manifest=replayPage(scan),name=replayPageName(scan);
          try{await queue.write(name,manifest,'0',end);}
          catch(error){const old=await queue.read(name,end);if(!old)throw error;checkedReplayPage(old.value,scan);if(JSON.stringify(old.value)!==JSON.stringify(manifest))unavailable('deletion_replay_manifest_conflict');}
          const total=scan.pageOrdinal+1;
          if(scan.nextCursor===null)await save({...scan,phase:'verify',cursor:null,nextCursor:null,names:[],fingerprints:[],index:0,loaded:false,pageOrdinal:0,totalPages:total});
          else await save({...scan,cursor:scan.nextCursor,nextCursor:null,names:[],fingerprints:[],index:0,loaded:false,pageOrdinal:total,totalPages:total});
        }else if(scan.pageOrdinal+1===scan.totalPages){
          const completed=result(true,false);await save({...initial(),owner,leaseUntil:scan.leaseUntil});return completed;
        }else await save({...scan,names:[],fingerprints:[],index:0,loaded:false,pageOrdinal:scan.pageOrdinal+1});
        continue;
      }
      if(visited>=maxTombstonesPerRun||pages>=maxPasses||now()+40000>=end)return result();
      if(!scan.loaded){
        pages++;
        if(scan.phase==='apply'){
          const page=await queue.listPage(ROOT,scan.cursor??undefined,end);
          if(!page||!Array.isArray(page.names)||page.names.length>200||new Set(page.names).size!==page.names.length||
            page.names.some(name=>!replayName(name))||!cursorToken(page.cursor??null)||page.cursor!=null&&page.cursor===scan.cursor)unavailable('deletion_replay_page_invalid');
          await save({...scan,names:page.names,fingerprints:[],index:0,nextCursor:page.cursor??null,loaded:true});
        }else{
          const manifestRow=await queue.read(replayPageName(scan),end);if(!manifestRow)unavailable('deletion_replay_manifest_missing');
          const manifest=checkedReplayPage(manifestRow.value,scan);
          await save({...scan,names:manifest.names,fingerprints:manifest.fingerprints,index:0,loaded:true});
        }
        continue;
      }
      const name=scan.names[scan.index],entry=await loadJob(name,scan.phase==='verify'?'deletion_tombstone_disappeared':'deletion_tombstone_missing');
      if(scan.fingerprints[scan.index]&&scan.fingerprints[scan.index]!==entry.fingerprint)unavailable('deletion_tombstone_changed');
      if(scan.phase==='apply'){
        if(!scan.fingerprints[scan.index])await save({...scan,fingerprints:[...scan.fingerprints,entry.fingerprint]});
        await held();
        const erased=await erase(entry.job,{deadline:end-20000,replay:true,replaySweepId:scan.sweepId});
        if(erased?.continueRequired)return result();
        await save({...scan,index:scan.index+1});replayed++;
      }else{await save({...scan,index:scan.index+1});verified++;}
      visited++;
    }
  }catch(error){originalError=error;throw error;}
  finally{try{await save({...scan,owner:null,leaseUntil:0});}catch(error){if(!originalError)throw error;}}
}

module.exports={isManagedOwnerPath,readDeletionSnapshot,createStateEraser,getStateEraserIdentity,stateProgressName,withDeletionGuard,tombstone,requireGate,replayTombstones,inspectIndependentManagedScope,GATE,STATE_PROGRESS_ROOT,REPLAY_SCAN_KEY};
