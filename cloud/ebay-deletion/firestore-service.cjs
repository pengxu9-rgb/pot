'use strict';
// Same callback route, with authoritative transactional jobs outside restored
// business objects. No cloud resource, IAM or secret initialization on startup.
const http=require('node:http'),{randomUUID}=require('node:crypto');
const {configuration,workerConfiguration,createPublicKeyProvider,createReceiver,identityKeyId}=require('../../src/lib/pokemon/ebayDeletion.cjs');
const {createRuntimeDeletionLedger}=require('../../src/lib/pokemon/ebayDeletionRuntime.cjs');
const {FIRESTORE_REPLAY_SCHEMA}=require('../../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const {createGoogleObjectBackend}=require('../../src/lib/pokemon/googleObjectBackend.cjs');
const {createStateEraser,requireGate,inspectIndependentManagedScope,GATE}=require('../../src/lib/pokemon/ebayDeletionStore.cjs');
const REPLAY='ebay-deletion/v1/tasks/state-progress/firestore-replay.json';
const alert=record=>process.stderr.write(JSON.stringify(record)+'\n');
const fail=reason=>{throw Object.assign(Error('state_unavailable'),{code:'state_unavailable',reason});};
const sameRestore=(a,b)=>a&&b&&['identityKeyId','storeBinding','restoreEpoch','mode'].every(k=>a[k]===b[k]);
const metrics=r=>Object.fromEntries(['scanned','changed','removed','unresolved'].map(k=>{
 if(!Number.isSafeInteger(r?.[k])||r[k]<0)fail('firestore_erase_result_invalid');return [k,r[k]];
}));
// A notice's erase walks every managed owner object. At 50 objects a pass and one pass per claim, 190 objects took four
// runs per notice and capped the worker near 100 notices an hour, below eBay's busiest inflow (12-14: 118/h for hours).
const MAX_OBJECTS_PER_PASS=200,MAX_PASSES_PER_CLAIM=10;
function createController({ledger,queue,state,hashKey,now=Date.now,emit=alert,maxObjectsPerRun=MAX_OBJECTS_PER_PASS}){
 const validateControl=async({deadline,replay})=>{
  const p=await ledger.healthProof({deadline});
  if(p.identityKeyId!==identityKeyId(hashKey)||!(replay?['closed','replay']:['open']).includes(p.mode))fail('firestore_restore_blocked');
 };
 const progress=ledger.progressBackend(queue);
 const erase=state?createStateEraser({queue:progress,state,hashKey,trustImmutableUserId:true,validateControl,now,maxObjectsPerRun}):null;
 async function health(){
  try{const deadline=now()+5000,gate=await requireGate(queue,['open'],deadline,hashKey),view=await ledger.health({deadline});
   if(view.proof.mode!=='open'||(await requireGate(queue,['open'],deadline,hashKey)).generation!==gate.generation)return false;
   const current=await ledger.healthProof({deadline});return view.ok===true&&current.mode==='open'&&sameRestore(current,view.proof);
  }catch{return false;}
 }
 async function worker(){
  if(!erase)fail('firestore_state_missing');
  const deadline=now()+210000,prior=await ledger.health({deadline:Math.min(deadline,now()+5000)});
  let failed=0,processed=0,review=0;
  try{
   await validateControl({deadline,replay:false});await requireGate(queue,['open'],deadline,hashKey);
   const reviewQueue=await ledger.reviewBacklog({limit:1,deadline});
   if(reviewQueue.jobs.length)emit({event:'ebay_deletion_backlog',severity:'WARNING',status:'awaiting_review'});
   const page=await ledger.pending({limit:20,deadline});
   // Judge the whole page: a run now reaches fewer notices, so an old one further down must not wait a run to alert.
   if(page.jobs.some(candidate=>now()-candidate.receivedAt>3600000))emit({event:'ebay_deletion_backlog',severity:'ERROR'});
   for(const candidate of page.jobs){
    if(now()+45000>=deadline)break;
    let claimed;
    try{
     claimed=await ledger.claim(candidate.id,{owner:randomUUID(),leaseMs:300000,deadline});if(!claimed)continue;
     let result=await erase(claimed.job,{deadline:deadline-20000});
     // Keep going on this claim while the run has room for a pass; the rest stays a 'continue' for the next run, as before.
     // The eraser stops 40 s before its deadline (deadline-20000), the same point as this guard, so a pass started here
     // reads at least one object or page before it returns. The pass cap bounds a listing whose cursor never ends.
     for(let passes=1;result.continueRequired&&passes<MAX_PASSES_PER_CLAIM&&now()+60000<deadline;passes++)
      result=await erase(claimed.job,{deadline:deadline-20000});
     const outcome=result.continueRequired?'continue':result.reviewRequired?'awaiting_review':'processed_current_scope';
     await ledger.finish(claimed,{outcome,result:metrics(result),deadline});processed++;
     if(outcome==='awaiting_review'){review++;emit({event:'ebay_deletion_review_required',severity:'WARNING',status:'awaiting_review'});}
    }catch{
     failed++;
     if(claimed)try{await ledger.finish(claimed,{outcome:'retry',deadline});}catch{emit({event:'ebay_deletion_retry_persist_failed',severity:'CRITICAL'});}
     emit({event:'ebay_deletion_retry',severity:'ERROR'});
    }
   }
   if(failed)fail('firestore_worker_failed');
   const proof=await ledger.healthProof({deadline});await validateControl({deadline,replay:false});await requireGate(queue,['open'],deadline,hashKey);
   await ledger.recordHealth({proof,status:'scan_completed',observed:prior.observed,deadline});
   emit({event:'ebay_deletion_worker_completed',severity:'INFO'});
   return {processed,review,more:page.hasMore,complete:false};
  }catch(error){
   try{await ledger.recordHealth({status:'scan_failed',observed:prior.observed,deadline:now()+5000});}
   catch{emit({event:'ebay_deletion_worker_health_invalidation_failed',severity:'CRITICAL'});}
   throw error;
  }
 }
 async function replay({maintenanceConfirmed=false}={}){
  if(!erase||maintenanceConfirmed!==true)fail('firestore_maintenance_required');
  const deadline=now()+210000,gate=await requireGate(queue,['replay'],deadline,hashKey),proof=await ledger.healthProof({deadline});
  if(proof.mode!=='replay')fail('firestore_restore_blocked');
  let row=await progress.read(REPLAY,deadline),scan=row?.value;
  const fresh=()=>({schema:FIRESTORE_REPLAY_SCHEMA,identityKeyId:identityKeyId(hashKey),storeBinding:ledger.binding,proof,gateGeneration:gate.generation,cursor:0,targetEpoch:proof.epoch,sweepId:randomUUID()});
  if(scan&&(!['pot.ebay-firestore-replay.v1',FIRESTORE_REPLAY_SCHEMA].includes(scan.schema)||scan.identityKeyId!==identityKeyId(hashKey)||scan.storeBinding!==ledger.binding||
    !Number.isSafeInteger(scan.cursor)||scan.cursor<0||!Number.isSafeInteger(scan.targetEpoch)||scan.targetEpoch<scan.cursor||typeof scan.sweepId!=='string'||!/^[a-f0-9-]{36}$/.test(scan.sweepId)))fail('firestore_replay_checkpoint_invalid');
  // v1 could advance past an erased receipt without reopening its review.
  // Resume only a v2 sweep, even when the old gate and restore epoch match.
  if(scan?.schema!==FIRESTORE_REPLAY_SCHEMA||!sameRestore(scan.proof,proof)||scan.gateGeneration!==gate.generation)scan=fresh();
  const page=await ledger.receiptsPage({cursor:scan.cursor,targetEpoch:scan.targetEpoch,limit:20,maintenanceConfirmed:true,deadline});
  if(!sameRestore(page.proof,proof))fail('firestore_control_changed');
  let visited=0,continued=false;
  const save=async next=>{const generation=await progress.write(REPLAY,next,row?.generation||'0',deadline);row={value:next,generation};scan=next;};
  await save(scan);
  for(const receipt of page.items){
   if(now()+45000>=deadline){continued=true;break;}
   if(!sameRestore(await ledger.healthProof({deadline}),proof))fail('firestore_control_changed');
   const job={...receipt,identities:Object.values(receipt.identityHashes).sort(),createdAt:receipt.receivedAt};
   const result=await erase(job,{deadline:deadline-20000,replay:true,replaySweepId:scan.sweepId});
   if(result.continueRequired){continued=true;break;}
   if((await requireGate(queue,['replay'],deadline,hashKey)).generation!==gate.generation)fail('deletion_restore_gate_changed');
   await ledger.reopenReviewAfterReplay(receipt,{expectedProof:proof,deadline});
   if(!sameRestore(await ledger.healthProof({deadline}),proof))fail('firestore_control_changed');await save({...scan,cursor:receipt.sequence});visited++;
  }
  const latest=await ledger.healthProof({deadline});
  if(!sameRestore(latest,proof))fail('firestore_control_changed');
  let sweepCompleted=!continued&&!page.hasMore&&scan.cursor===scan.targetEpoch;
  if(sweepCompleted&&latest.epoch>scan.targetEpoch){await save({...scan,proof:latest,targetEpoch:latest.epoch});sweepCompleted=false;}
  else if(sweepCompleted)await save(fresh());
  const result={replayed:visited,sweepCompleted,continueRequired:!sweepCompleted,complete:false,reviewRequired:true,quiescenceVerified:false};
  emit({event:'ebay_deletion_restore_replayed',severity:'ERROR',status:'awaiting_review',...result});return result;
 }
 const inspectCurrentScope=()=>inspectIndependentManagedScope({ledger,queue,state,hashKey,deadline:now()+25000});
 return Object.freeze({health,worker,replay,inspectCurrentScope});
}
async function main(env=process.env){
 const worker=process.argv.includes('--worker'),replay=process.argv.includes('--replay-tombstones'),inspect=process.argv.includes('--inspect-current-scope');
 if(inspect&&(worker||replay))fail('deletion_scope_inspect_mode_conflict');
 const config=worker||replay||inspect?workerConfiguration(env):configuration(env);
 if(config.bucket!=='pivota-prod-pot-ebay-deletion-388293626878')throw Object.assign(Error('deletion_configuration'),{code:'deletion_configuration'});
 const ledger=createRuntimeDeletionLedger(env),queue=createGoogleObjectBackend({bucket:config.bucket,ioMs:5000,mutationIntervalMs:1000,rateLimitRetryMs:1000});
 let state;
 if(worker||replay||inspect){if(env.EBAY_DELETION_STATE_BUCKET!=='pivota-prod-pot-beta-state-388293626878')fail('deletion_scope');state=createGoogleObjectBackend({bucket:env.EBAY_DELETION_STATE_BUCKET,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000});}
 const controller=createController({ledger,queue,state,hashKey:config.hashKey});
 if(inspect){const result=await controller.inspectCurrentScope();process.stdout.write(JSON.stringify(result)+'\n');return result;}
 if(worker)return controller.worker();if(replay)return controller.replay({maintenanceConfirmed:env.POKEMON_CREATOR_STATE_MAINTENANCE==='true'});
 const getKey=createPublicKeyProvider({clientId:env.EBAY_NOTIFICATION_CLIENT_ID,clientSecret:env.EBAY_NOTIFICATION_CLIENT_SECRET,networkEnabled:env.EBAY_DELETION_PUBLIC_KEY_NETWORK_ENABLED==='true'});
 const receive=createReceiver({config,backend:queue,getKey,includeIdentityHashes:true,alert,commitNotification:n=>ledger.accept(n,{deadline:Date.now()+20000})});
 const server=http.createServer(async(req,res)=>{
  if(req.method==='GET'&&req.url==='/health/worker'){const ok=await controller.health();res.writeHead(ok?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({ok}));return;}
  return receive(req,res);
 });
 server.headersTimeout=5000;server.requestTimeout=15000;server.listen(Number(env.PORT||8080),'0.0.0.0');process.on('SIGTERM',()=>server.close());
}
module.exports={main,createController,REPLAY,MAX_OBJECTS_PER_PASS,MAX_PASSES_PER_CLAIM};
