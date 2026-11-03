'use strict';
// Dedicated callback service. Cloud Run supplies HTTPS; no Pot login changes.
const http=require('node:http');
const {configuration,workerConfiguration,createPublicKeyProvider,createReceiver,createWorker,workerHealth,recordWorkerHeartbeat}=require('../../src/lib/pokemon/ebayDeletion.cjs');
const {createGoogleObjectBackend}=require('../../src/lib/pokemon/googleObjectBackend.cjs');
const {createStateEraser,replayTombstones}=require('../../src/lib/pokemon/ebayDeletionStore.cjs');
const {recoverExpiredFence,ensureFencedReceipt}=require('../../src/lib/pokemon/ebayNotificationFence.cjs');
const alert=record=>process.stderr.write(JSON.stringify(record)+'\n');
async function main(env=process.env){
  const worker=process.argv.includes('--worker'),replay=process.argv.includes('--replay-tombstones');
  const config=worker||replay?workerConfiguration(env):configuration(env);
  const queue=createGoogleObjectBackend({bucket:config.bucket,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000});
  if(worker||replay){
    if(env.EBAY_DELETION_STATE_BUCKET!=='pivota-prod-pot-beta-state-388293626878')throw Error('deletion_scope');
    const state=createGoogleObjectBackend({bucket:env.EBAY_DELETION_STATE_BUCKET,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000});
    const erase=createStateEraser({queue,state,hashKey:config.hashKey});
    if(replay){const result=await replayTombstones({queue,erase,hashKey:config.hashKey,maintenanceConfirmed:env.POKEMON_CREATOR_STATE_MAINTENANCE==='true',deadline:Date.now()+230000});alert({event:'ebay_deletion_restore_replayed',severity:result.reviewRequired?'ERROR':'INFO',status:result.reviewRequired?'awaiting_review':'replayed',...result});}
    else{await recoverExpiredFence({queue,hashKey:config.hashKey,deadline:Date.now()+20000});
      // Check every valid task before terminal/deferred early returns. A missing
      // suppression record is fenced and repaired; recovered terminal tasks are
      // rescanned without treating an intact terminal task as fresh erasure.
      // Keep the original branded eraser for R3 scope/replay binding.
      const verifyReceipt=(job,options)=>{
        if(options.name!=='ebay-deletion/v1/tasks/'+job.id+'.json')throw Error('deletion_task_record');
        return ensureFencedReceipt({queue,hashKey:config.hashKey,job,deadline:options.deadline});
      };
      const result=await createWorker({backend:queue,erase,verifyReceipt,hashKey:config.hashKey,alert}).run();
      if(!result.acquired){alert({event:'ebay_deletion_worker_busy',severity:'INFO'});return;}
      if(result.failures)throw Error('deletion_scan_failed');
      await recordWorkerHeartbeat(queue);alert({event:'ebay_deletion_worker_completed',severity:'INFO'});}
    return;
  }
  // Notification credentials are explicit and separate from Browse configuration.
  const getKey=createPublicKeyProvider({clientId:env.EBAY_NOTIFICATION_CLIENT_ID,clientSecret:env.EBAY_NOTIFICATION_CLIENT_SECRET,networkEnabled:env.EBAY_DELETION_PUBLIC_KEY_NETWORK_ENABLED==='true'});
  const receive=createReceiver({config,backend:queue,getKey,alert});
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/health/worker'&&req.method==='GET'){
      const ok=await workerHealth(queue);res.writeHead(ok?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({ok}));return;
    }
    return receive(req,res);
  });
  server.headersTimeout=5000;server.requestTimeout=15000;
  server.listen(Number(env.PORT||8080),'0.0.0.0');
  process.on('SIGTERM',()=>server.close());
}
if(require.main===module)main().catch(error=>{alert({event:'ebay_deletion_process_failed',severity:'CRITICAL',code:error.code==='deletion_configuration'?'deletion_configuration':error.name});process.exitCode=1;});
module.exports={main};
