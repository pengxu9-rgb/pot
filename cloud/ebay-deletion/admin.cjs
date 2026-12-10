'use strict';
// Explicit operator entrypoint only. Ordinary receiver/worker startup never
// invokes initialization, mode changes, or this approval boundary.
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {identityKeyId}=require('../../src/lib/pokemon/ebayDeletion.cjs');
const {createGoogleObjectBackend,getObjectBackendIdentity}=require('../../src/lib/pokemon/googleObjectBackend.cjs');
const {createRuntimeDeletionLedger}=require('../../src/lib/pokemon/ebayDeletionRuntime.cjs');
const {getFirestoreDeletionIdentity,storeBinding}=require('../../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const {inspectIndependentManagedScope}=require('../../src/lib/pokemon/ebayDeletionStore.cjs');
const PROJECT='pivota-prod',DATABASE='projects/pivota-prod/databases/pot-ebay-deletion',QUEUE='pivota-prod-pot-ebay-deletion-388293626878';
const STATE='pivota-prod-pot-beta-state-388293626878';
const GATE='ebay-deletion/v1/control/restore-gate.json',REQUEST_SCHEMA='pot.ebay-deletion-admin-request.v1';
const BASE=['schema','action','projectId','database','queueBucket'],PROOF=['identityKeyId','storeBinding','controlUpdateTime','epoch','restoreEpoch','mode'];
const HEX=/^[a-f0-9]{64}$/,GEN=/^[1-9][0-9]{0,31}$/;
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const exact=(v,keys)=>plain(v)&&isDeepStrictEqual(Object.keys(v).sort(),[...keys].sort());
const stamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const resolvesScope=action=>action==='resolve_current_scope'||action==='resolve_proven_current_scope';
class AdminError extends Error{constructor(code){super(code);this.adminCode=code;}}
const fail=code=>{throw new AdminError(code);};
function validProof(v,keyId){return exact(v,PROOF)&&v.identityKeyId===keyId&&v.storeBinding===storeBinding(DATABASE)&&stamp(v.controlUpdateTime)&&integer(v.epoch)&&integer(v.restoreEpoch)&&['open','closed','replay'].includes(v.mode);}
function validateRequest(r){
 if(!plain(r)||r.schema!==REQUEST_SCHEMA||r.projectId!==PROJECT||r.database!==DATABASE||r.queueBucket!==QUEUE)fail('admin_request_invalid');
 if(r.action==='inspect'){if(!exact(r,BASE))fail('admin_request_invalid');return;}
 if(r.action==='inspect_review'){
  if(!exact(r,[...BASE,'jobId'])||typeof r.jobId!=='string'||!HEX.test(r.jobId))fail('admin_request_invalid');return;
 }
 const keys=[...BASE,'identityKeyId','maintenanceConfirmed'];
 if(r.action==='bootstrap_closed')keys.push('noConcurrentWritersConfirmed');
 else if(r.action==='set_mode')keys.push('expectedProof','expectedGateGeneration','mode','externalQuiescenceConfirmed');
 else if(resolvesScope(r.action))keys.push('expectedProof','expectedGateGeneration','externalQuiescenceConfirmed',
  'jobId','expectedJobUpdateTime','expectedReceiptUpdateTime','evidenceSha256','targetAbsentFromCurrentManagedScopeConfirmed');
 else fail('admin_request_invalid');
 if(!exact(r,keys)||typeof r.identityKeyId!=='string'||!HEX.test(r.identityKeyId))fail('admin_request_invalid');
 if(r.maintenanceConfirmed!==true)fail('admin_maintenance_required');
 if(r.action==='bootstrap_closed'){if(r.noConcurrentWritersConfirmed!==true)fail('admin_bootstrap_quiescence_required');return;}
 if(!validProof(r.expectedProof,r.identityKeyId)||typeof r.expectedGateGeneration!=='string'||!GEN.test(r.expectedGateGeneration)||typeof r.externalQuiescenceConfirmed!=='boolean')fail('admin_request_invalid');
 if(resolvesScope(r.action)){
  if(r.expectedProof.mode!=='open'||[r.jobId,r.evidenceSha256].some(v=>typeof v!=='string'||!HEX.test(v))||
     !stamp(r.expectedJobUpdateTime)||!stamp(r.expectedReceiptUpdateTime)||r.targetAbsentFromCurrentManagedScopeConfirmed!==true)fail('admin_request_invalid');
  if(r.externalQuiescenceConfirmed!==true)fail('admin_external_quiescence_required');return;
 }
 if(!['open','closed','replay'].includes(r.mode))fail('admin_request_invalid');
 if(r.mode==='open'&&r.externalQuiescenceConfirmed!==true)fail('admin_external_quiescence_required');
}
function canonicalRequest(request){
 validateRequest(request);
 const sorted=v=>plain(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
 const value=JSON.stringify(sorted(request));if(Buffer.byteLength(value)>16384)fail('admin_request_invalid');return value;
}
const requestSha256=request=>createHash('sha256').update(canonicalRequest(request)).digest('hex');
const gateValue=(keyId,mode)=>({schema:'pot.ebay-restore-gate.v2',identityKeyId:keyId,mode});
function checkedGate(row,keyId){
 if(row===null)return null;
 if(!exact(row,['generation','value'])||typeof row.generation!=='string'||!GEN.test(row.generation)||!exact(row.value,['schema','identityKeyId','mode'])||row.value.schema!=='pot.ebay-restore-gate.v2'||row.value.identityKeyId!==keyId||!['open','closed','replay'].includes(row.value.mode))fail('admin_gate_invalid');
 return row;
}
const sameProof=(a,b)=>isDeepStrictEqual(a,b);
const sameRestore=(a,b)=>a&&b&&['identityKeyId','storeBinding','restoreEpoch','mode'].every(key=>a[key]===b[key]);
const transitioned=(next,prior,mode)=>validProof(next,prior.identityKeyId)&&next.epoch===prior.epoch&&next.restoreEpoch===prior.restoreEpoch+1&&next.mode===mode;
async function runAdmin({request,approvedRequestSha256,env=process.env,ledger:injectedLedger,queue:injectedQueue,state:injectedState,now=Date.now}={}){
 let digest,action,ledger,queue,keyId,last,review,reviewOwnership,reviewCompensation,stage='validate',changed=false,attempted=false,configured=false,afterOpenProof,ownedOpenGate;
 const deadline=()=>now()+25000;
 let end;
 const output=(ok,code,stateObservedAfterAction=false)=>({schema:'pot.ebay-deletion-admin-result.v1',ok,...(code?{code}:{}),...(action?{action}:{}),...(digest?{requestSha256:digest}:{}),
  projectId:PROJECT,database:DATABASE,queueBucket:QUEUE,...(keyId?{identityKeyId:keyId}:{}),changed,partial:!ok&&attempted,stage,
  state:last?{firestore:last.proof,gate:last.gate?{generation:last.gate.generation,identityKeyId:last.gate.value.identityKeyId,mode:last.gate.value.mode}:null,namespaceEmpty:last.namespaceEmpty}:null,
  ...(review&&ok?{review}:{}),
  ...(reviewCompensation?{reviewCompensation}:{}),
  stateObservedAfterAction,blockingObserved:Boolean(last&&(stateObservedAfterAction||!attempted)&&(last.proof?.mode!=='open'||last.gate?.value.mode!=='open')),
  deletionComplete:false,externalQuiescenceVerified:false,humanQuiescenceAsserted:request?.externalQuiescenceConfirmed===true,
  noConcurrentWritersAsserted:request?.noConcurrentWritersConfirmed===true,emptinessCheckAtomic:false});
 const inspect=async({empty=false}={})=>{
  const row=await ledger.inspectAdmin({deadline:end});
  const proof=row?{identityKeyId:row.value.identityKeyId,storeBinding:row.value.storeBinding,controlUpdateTime:row.updateTime,epoch:row.value.epoch,restoreEpoch:row.value.restoreEpoch,mode:row.value.mode}:null;
  if(proof&&!validProof(proof,keyId))fail('admin_control_invalid');
  const gate=checkedGate(await queue.read(GATE,end),keyId);
  const namespaceEmpty=row?false:empty?(await ledger.namespaceEmpty({deadline:end})).empty:null;
  return {row,proof,gate,namespaceEmpty};
 };
 const writeGate=async(mode,before)=>{
  attempted=true;const value=gateValue(keyId,mode),expected=before?.generation||'0';
  try{const generation=await queue.write(GATE,value,expected,end);if(typeof generation!=='string'||!GEN.test(generation))fail('admin_gate_unavailable');changed=true;return {value,generation};}
  catch(error){
   if(error?.code==='state_version_conflict')fail('admin_gate_conflict');
   const current=checkedGate(await queue.read(GATE,end),keyId);
   if(!current||current.generation===expected||!isDeepStrictEqual(current.value,value))throw error;
   changed=true;return current; // Reconcile an unknown write acknowledgement only.
  }
 };
 const changeMode=async(mode,before)=>{
  if(before.mode===mode)return before;
  attempted=true;
  try{const result=await ledger.setMode({expectedProof:before,mode,maintenanceConfirmed:true,deadline:end});if(!transitioned(result.proof,before,mode))fail('admin_control_invalid');changed=true;return result.proof;}
  catch(error){const current=await ledger.healthProof({deadline:end});if(!transitioned(current,before,mode))throw error;changed=true;return current;}
 };
 const safetyClose=async()=>{
  // Close only the gate generation this invocation opened. A newer operator's
  // object is never overwritten. The authority fallback is also CAS-bound to
  // this invocation's restore epoch, preserving ordinary notification epochs.
  const safetyEnd=now()+5000;
  if(ownedOpenGate)try{attempted=true;await queue.write(GATE,gateValue(keyId,'closed'),ownedOpenGate.generation,safetyEnd);changed=true;}catch{}
  if(afterOpenProof)try{const current=await ledger.healthProof({deadline:safetyEnd});if(validProof(current,keyId)&&current.mode==='open'&&current.restoreEpoch===afterOpenProof.restoreEpoch)
   {attempted=true;await ledger.setMode({expectedProof:current,mode:'closed',maintenanceConfirmed:true,deadline:safetyEnd});changed=true;}}catch{}
 };
 try{
  digest=requestSha256(request);action=request.action;
  const readOnly=['inspect','inspect_review'].includes(action);
  if((!readOnly||approvedRequestSha256!==undefined)&&(typeof approvedRequestSha256!=='string'||!HEX.test(approvedRequestSha256)||approvedRequestSha256!==digest))fail('admin_approval_required');
  if(!env||env.EBAY_DELETION_AUTHORITY_DRIVER!=='firestore'||env.EBAY_DELETION_FIRESTORE_DATABASE!==DATABASE||env.EBAY_DELETION_QUEUE_BUCKET!==QUEUE||
    ['GOOGLE_CLOUD_PROJECT','GCLOUD_PROJECT'].some(k=>env[k]!==undefined&&env[k]!==PROJECT)||typeof env.EBAY_DELETION_HASH_KEY!=='string'||Buffer.byteLength(env.EBAY_DELETION_HASH_KEY)<32||Buffer.byteLength(env.EBAY_DELETION_HASH_KEY)>4096||typeof now!=='function')fail('admin_configuration_invalid');
  if(!readOnly&&env.POKEMON_CREATOR_STATE_MAINTENANCE!=='true')fail('admin_maintenance_required');
  keyId=identityKeyId(env.EBAY_DELETION_HASH_KEY);if(request.identityKeyId!==undefined&&request.identityKeyId!==keyId)fail('admin_key_binding_mismatch');
  ledger=injectedLedger||createRuntimeDeletionLedger(env);queue=injectedQueue||createGoogleObjectBackend({bucket:QUEUE,ioMs:4000});
  const fsIdentity=getFirestoreDeletionIdentity(ledger),gcsIdentity=getObjectBackendIdentity(queue);
  if(!fsIdentity||fsIdentity.resource!==DATABASE||fsIdentity.storeBinding!==storeBinding(DATABASE)||fsIdentity.identityKeyId!==keyId||!gcsIdentity||gcsIdentity.provider!=='gcs'||gcsIdentity.bucket!==QUEUE||gcsIdentity.endpoint!=='https://storage.googleapis.com')fail('admin_backend_scope_invalid');
  configured=true;end=deadline();stage='inspect';last=await inspect({empty:action==='inspect'||action==='bootstrap_closed'});
  if(action==='inspect')return output(true,null,true);
  if(action==='inspect_review'){
   review=await ledger.inspectReview(request.jobId,{deadline:end});
   if(!sameProof(review.proof,last.proof))fail('admin_precondition_changed');
   return output(true,null,true);
  }
  if(resolvesScope(action)){
   const gateMatches=state=>sameRestore(state.proof,request.expectedProof)&&state.gate?.value.mode==='open'&&state.gate.generation===request.expectedGateGeneration;
   if(!gateMatches(last))fail('admin_precondition_changed');
   let verifyScope;
   if(action==='resolve_proven_current_scope'){
    if(env.EBAY_DELETION_STATE_BUCKET!==STATE)fail('admin_backend_scope_invalid');
    const state=injectedState||createGoogleObjectBackend({bucket:STATE,ioMs:4000});
    verifyScope=async code=>{
     const observation=await inspectIndependentManagedScope({ledger,queue,state,hashKey:env.EBAY_DELETION_HASH_KEY,deadline:end});
     if(observation.status!=='observed_no_match_in_current_scope'||observation.evidenceSha256!==request.evidenceSha256||
       observation.storeBinding!==request.expectedProof.storeBinding||observation.restoreEpoch!==request.expectedProof.restoreEpoch||
       observation.gateGeneration!==request.expectedGateGeneration)fail(code);
    };
    stage='prove_scope';await verifyScope('admin_current_scope_evidence_unverified');
   }
   stage='resolve_review';attempted=true;
   try{
    const {ownership,...result}=await ledger.resolveCurrentScope({id:request.jobId,expectedProof:request.expectedProof,
     expectedJobUpdateTime:request.expectedJobUpdateTime,expectedReceiptUpdateTime:request.expectedReceiptUpdateTime,
     gateGeneration:request.expectedGateGeneration,evidenceSha256:request.evidenceSha256,requestSha256:digest,
     targetAbsentFromCurrentManagedScopeConfirmed:request.targetAbsentFromCurrentManagedScopeConfirmed,deadline:end});
    review=result;reviewOwnership=ownership;
   }catch(error){
    if(['firestore_review_conflict','firestore_control_changed'].includes(error?.reason))fail('admin_precondition_changed');
    throw error;
   }
   changed=!review.reconciled;
   // Firestore commits the disposition and audit together. A GCS mode change
   // is not part of that transaction. If postverification fails, reopen only
   // this invocation's exact committed job and retain its audit history.
   stage='verify';last=await inspect();
   if(!gateMatches(last))fail('admin_postcondition_changed');
   if(verifyScope)await verifyScope('admin_postcondition_changed');
   const afterGate=await ledger.healthProof({deadline:end});
   if(!validProof(afterGate,keyId)||!sameRestore(last.proof,afterGate))fail('admin_postcondition_changed');
   last.proof=afterGate;
   return output(true,null,true);
  }
  if(action==='bootstrap_closed'){
   if(last.row&&!isDeepStrictEqual(last.row.value,ledger.bootstrapControlValue({mode:'closed'})))fail('admin_bootstrap_conflict');
   if(last.gate&&last.gate.value.mode!=='closed')fail('admin_bootstrap_conflict');
   if(!last.row&&last.namespaceEmpty!==true)fail('admin_namespace_not_empty');
   const controlWasMissing=!last.row;
   stage='bootstrap_gate';const gate=last.gate||await writeGate('closed',null);
   stage='bootstrap_control';attempted=true;
   const result=await ledger.bootstrapClosed({maintenanceConfirmed:true,noConcurrentWritersConfirmed:true,deadline:end});changed=changed||result.created===true||controlWasMissing;
   stage='verify';last=await inspect();
   if(!last.row||!isDeepStrictEqual(last.row.value,ledger.bootstrapControlValue({mode:'closed'}))||last.gate?.generation!==gate.generation||last.gate.value.mode!=='closed')fail('admin_postcondition_changed');
   return output(true,null,true);
  }
  if(!last.proof||!last.gate||!sameProof(last.proof,request.expectedProof)||last.gate.generation!==request.expectedGateGeneration)fail('admin_precondition_changed');
  if(request.mode==='open'&&last.gate.value.mode==='open'&&last.proof.mode!=='open')fail('admin_gate_must_be_blocked');
  let proof=last.proof,gate=last.gate;
  if(request.mode==='closed'){
   stage='close_gate';if(gate.value.mode!=='closed')gate=await writeGate('closed',gate);
   stage='mode_control';proof=await changeMode('closed',proof);
  }else{
   stage='mode_control';const priorMode=proof.mode;proof=await changeMode(request.mode,proof);if(request.mode==='open'&&priorMode!=='open')afterOpenProof=proof;
   // Revalidate the authority before the final GCS transition to open/replay.
   if(!sameProof(await ledger.healthProof({deadline:end}),proof))fail('admin_precondition_changed');
   stage='mode_gate';if(gate.value.mode!==request.mode){gate=await writeGate(request.mode,gate);if(request.mode==='open')ownedOpenGate=gate;}
  }
  stage='verify';last=await inspect();
  if(!sameProof(last.proof,proof)||last.gate?.generation!==gate.generation||last.gate.value.mode!==request.mode)fail('admin_postcondition_changed');
  return output(true,null,true);
 }catch(error){
  if(resolvesScope(action)&&review&&stage==='verify'){
   reviewCompensation='unconfirmed';
   if(reviewOwnership)try{
    await ledger.invalidateCurrentScope({id:request.jobId,decisionId:review.decisionId,requestSha256:digest,
     ...reviewOwnership,deadline:now()+5000});
    reviewCompensation='reopened';changed=true;
   }catch{}
  }
  if(configured&&(afterOpenProof||ownedOpenGate))await safetyClose();
  let fresh=false;if(configured&&attempted)try{end=now()+5000;last=await inspect();fresh=true;}catch{}
  return output(false,error instanceof AdminError?error.adminCode:'admin_state_unavailable',fresh);
 }
}
async function main(argv=process.argv.slice(2),env=process.env){
 let request,approvedRequestSha256;
 try{
  if(argv.length!==2&&argv.length!==4)fail('admin_request_invalid');
  if(argv[0]!=='--request-json'||typeof argv[1]!=='string'||Buffer.byteLength(argv[1])>16384||argv.length===4&&argv[2]!=='--approved-request-sha256')fail('admin_request_invalid');
  request=JSON.parse(argv[1]);if(argv[1]!==canonicalRequest(request))fail('admin_request_invalid');approvedRequestSha256=argv[3];
 }catch{return {schema:'pot.ebay-deletion-admin-result.v1',ok:false,code:'admin_request_invalid',partial:false,deletionComplete:false,externalQuiescenceVerified:false};}
 return runAdmin({request,approvedRequestSha256,env});
}
const logFailure=result=>process.stderr.write(JSON.stringify({event:'ebay_deletion_admin_failed',severity:'CRITICAL',code:result.code||'admin_state_unavailable',stage:result.stage||'validate',reviewCompensation:result.reviewCompensation})+'\n');
if(require.main===module)main().then(result=>{process.stdout.write(JSON.stringify(result)+'\n');if(!result.ok){logFailure(result);process.exitCode=1;}}).catch(()=>{const result={schema:'pot.ebay-deletion-admin-result.v1',ok:false,code:'admin_state_unavailable',partial:true,deletionComplete:false,externalQuiescenceVerified:false};process.stdout.write(JSON.stringify(result)+'\n');logFailure(result);process.exitCode=1;});
module.exports={main,runAdmin,canonicalRequest,requestSha256,PROJECT,DATABASE,QUEUE,GATE,REQUEST_SCHEMA};
