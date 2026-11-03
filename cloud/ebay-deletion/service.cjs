'use strict';
// Dedicated callback service. Cloud Run supplies HTTPS; no Pot login changes.
const http=require('node:http');
const {configuration,workerConfiguration,createPublicKeyProvider,createReceiver,createWorker,workerHealth,recordWorkerHeartbeat,WORKER_HEALTH_KEY,WORKER_SCAN_KEY}=require('../../src/lib/pokemon/ebayDeletion.cjs');
const {createGoogleObjectBackend}=require('../../src/lib/pokemon/googleObjectBackend.cjs');
const {createStateEraser,replayTombstones,requireGate,readDeletionSnapshot}=require('../../src/lib/pokemon/ebayDeletionStore.cjs');
const {readStableFence}=require('../../src/lib/pokemon/ebayNotificationFence.cjs');
const {createDeletionAuthority}=require('../../src/lib/pokemon/ebayDeletionAuthority.cjs');
const alert=record=>process.stderr.write(JSON.stringify(record)+'\n');
async function invalidateObservedHeartbeat(queue,observed){
  if(!observed||observed.value?.status!=='scan_completed')return;
  const deadline=Date.now()+5000,marker={schema:'pot.ebay-worker-health.v2',status:'scan_failed',completedAt:Date.now()};
  for(let attempt=0;attempt<3;attempt++){
    try{
      // Never revoke a newer observation from another successful worker. This
      // changes only the exact heartbeat present before this failed attempt.
      await queue.write(WORKER_HEALTH_KEY,marker,observed.generation,deadline);
      alert({event:'ebay_deletion_worker_health_invalidated',severity:'ERROR'});return;
    }catch(error){
      if(error?.code==='state_version_conflict')return;
      try{
        const current=await queue.read(WORKER_HEALTH_KEY,deadline);
        if(current&&current.generation!==observed.generation)return; // Lost acknowledgement or a newer worker.
      }catch{}
    }
  }
  alert({event:'ebay_deletion_worker_health_invalidation_failed',severity:'CRITICAL'});
}
async function main(env=process.env){
  if(env.EBAY_DELETION_AUTHORITY_DRIVER==='firestore')return require('./firestore-service.cjs').main(env);
  if(env.K_SERVICE||env.CLOUD_RUN_JOB)throw Object.assign(Error('deletion_configuration'),{code:'deletion_configuration'});
  const worker=process.argv.includes('--worker'),replay=process.argv.includes('--replay-tombstones');
  const config=worker||replay?workerConfiguration(env):configuration(env);
  if(!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.EBAY_DELETION_AUTHORITY_BUCKET||'')||env.EBAY_DELETION_AUTHORITY_BUCKET===config.bucket||
     env.EBAY_DELETION_AUTHORITY_BUCKET===env.EBAY_DELETION_STATE_BUCKET||env.EBAY_DELETION_AUTHORITY_BUCKET==='pivota-prod-pot-beta-state-388293626878')
    throw Object.assign(Error('deletion_configuration'),{code:'deletion_configuration'});
  const queue=createGoogleObjectBackend({bucket:config.bucket,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000});
  const authority=createGoogleObjectBackend({bucket:env.EBAY_DELETION_AUTHORITY_BUCKET,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000});
  const witness=createDeletionAuthority({queue,authority,hashKey:config.hashKey});
  async function completedScan(deadline){
    const row=await queue.read(WORKER_SCAN_KEY,deadline);
    if(!row||typeof row.generation!=='string'||!/^[1-9][0-9]{0,31}$/.test(row.generation)||
       row.value?.schema!=='pot.ebay-worker-scan.v1'||row.value.owner!==null||row.value.leaseUntil!==0)throw Error('deletion_worker_scan_unavailable');
    return row;
  }
  async function stateProof({full=false,deadline=Date.now()+5000}={}){
    const head=await witness.readStable({deadline}),gate=await requireGate(queue,['open'],deadline,config.hashKey),fence=await readStableFence(queue,config.hashKey,deadline);
    const scan=await completedScan(deadline);
    if(full){const snapshot=await readDeletionSnapshot(queue,config.hashKey,{deadline});await witness.assertProof(snapshot.rows,head,{deadline});}
    else await witness.assertStable(head,{deadline});
    if((await requireGate(queue,['open'],deadline,config.hashKey)).generation!==gate.generation||
       (await readStableFence(queue,config.hashKey,deadline)).generation!==fence.generation)throw Error('deletion_admission_changed');
    if((await completedScan(deadline)).generation!==scan.generation)throw Error('deletion_worker_scan_changed');
    await witness.assertStable(head,{deadline});
    return {identityKeyId:head.value.identityKeyId,queueBinding:head.value.queueBinding,authorityBinding:head.value.authorityBinding,
      authorityGeneration:head.generation,fenceGeneration:fence.generation,gateGeneration:gate.generation,workerScanGeneration:scan.generation};
  }
  if(worker||replay){
    if(env.EBAY_DELETION_STATE_BUCKET!=='pivota-prod-pot-beta-state-388293626878')throw Error('deletion_scope');
    const state=createGoogleObjectBackend({bucket:env.EBAY_DELETION_STATE_BUCKET,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000});
    const erase=createStateEraser({queue,state,hashKey:config.hashKey});
    if(replay){const options={maintenanceConfirmed:env.POKEMON_CREATOR_STATE_MAINTENANCE==='true',deadline:Date.now()+230000};
      await witness.restoreQueue(options);
      const result=await replayTombstones({queue,erase,hashKey:config.hashKey,...options});alert({event:'ebay_deletion_restore_replayed',severity:result.reviewRequired?'ERROR':'INFO',status:result.reviewRequired?'awaiting_review':'replayed',...result});}
    else{
      const observedHeartbeat=await queue.read(WORKER_HEALTH_KEY,Date.now()+5000);
      try{await witness.recover({deadline:Date.now()+20000});
      // Check every valid task before terminal/deferred early returns. A missing
      // suppression record is fenced and repaired; recovered terminal tasks are
      // rescanned without treating an intact terminal task as fresh erasure.
      // Keep the original branded eraser for R3 scope/replay binding.
      const verifyReceipt=(job,options)=>{
        if(options.name!=='ebay-deletion/v1/tasks/'+job.id+'.json')throw Error('deletion_task_record');
        return witness.ensureReceipt(job,{deadline:options.deadline});
      };
      const result=await createWorker({backend:queue,erase,verifyReceipt,hashKey:config.hashKey,alert}).run();
      if(!result.acquired){alert({event:'ebay_deletion_worker_busy',severity:'INFO'});return;}
      if(result.failures)throw Error('deletion_scan_failed');
      const proofDeadline=Date.now()+20000,proof=await stateProof({full:true,deadline:proofDeadline});
      const assertCurrent=async()=>{
        const current=await stateProof({deadline:proofDeadline});
        if(Object.keys(current).length!==Object.keys(proof).length||Object.keys(proof).some(k=>current[k]!==proof[k]))
          throw Object.assign(Error('deletion_heartbeat_superseded'),{code:'deletion_heartbeat_superseded'});
      };
      await recordWorkerHeartbeat(queue,Date.now,{proof,deadline:proofDeadline,assertCurrent});alert({event:'ebay_deletion_worker_completed',severity:'INFO'});
      }catch(error){await invalidateObservedHeartbeat(queue,observedHeartbeat);throw error;}
    }
    return;
  }
  // Notification credentials are explicit and separate from Browse configuration.
  const getKey=createPublicKeyProvider({clientId:env.EBAY_NOTIFICATION_CLIENT_ID,clientSecret:env.EBAY_NOTIFICATION_CLIENT_SECRET,networkEnabled:env.EBAY_DELETION_PUBLIC_KEY_NETWORK_ENABLED==='true'});
  const receive=createReceiver({config,backend:queue,getKey,alert,commitNotification:n=>witness.accept(n,{deadline:Date.now()+20000})});
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/health/worker'&&req.method==='GET'){
      let ok=false;try{const deadline=Date.now()+5000,proof=await stateProof({deadline});ok=await workerHealth(queue,Date.now,900000,{proof,deadline});}catch{}
      res.writeHead(ok?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({ok}));return;
    }
    return receive(req,res);
  });
  server.headersTimeout=5000;server.requestTimeout=15000;
  server.listen(Number(env.PORT||8080),'0.0.0.0');
  process.on('SIGTERM',()=>server.close());
}
if(require.main===module)main().catch(error=>{alert({event:'ebay_deletion_process_failed',severity:'CRITICAL',code:error.code==='deletion_configuration'?'deletion_configuration':error.name});process.exitCode=1;});
module.exports={main};
