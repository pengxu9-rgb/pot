'use strict';
// Runs the real service entrypoint in child processes, with mock GCS and eBay.
const http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {generateKeyPairSync,sign,createHash}=require('node:crypto');
require('../helpers/offline-network-guard.cjs');
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const records=new Map(),calls={ebay:0,storage:0};let serial=0,failTask=false;
const HASH='synthetic-hmac-key-000000000000000000';
const entry=process.env.POT_EBAY_SERVICE_ENTRY||path.resolve(__dirname,'../../cloud/ebay-deletion/service.cjs');
const {identityKeyId,notification}=require(path.resolve(path.dirname(entry),'../../src/lib/pokemon/ebayDeletion.cjs'));
const {FENCE,SCHEMA: FENCE_SCHEMA,LEASE_MS,stableFenceValue}=require(path.resolve(path.dirname(entry),'../../src/lib/pokemon/ebayNotificationFence.cjs'));
const authorityBucket='synthetic-authority',queue='synthetic-queue',state='pivota-prod-pot-beta-state-388293626878';
const user='synthetic-smoke-seller',other='synthetic-other-seller';
const gate='ebay-deletion/v1/control/restore-gate.json';
const doc='beta-v1/owners/'+'a'.repeat(64)+'/chats/00000000-0000-4000-8000-000000000001.json';
const put=(bucket,key,value)=>records.set(bucket+'\0'+key,{generation:String(++serial),value:structuredClone(value)});
const get=(bucket,key)=>records.get(bucket+'\0'+key);
put(queue,gate,{schema:'pot.ebay-restore-gate.v2',identityKeyId:identityKeyId(HASH),mode:'open'});
put(queue,FENCE,stableFenceValue(HASH));
const authorityModule=require(path.resolve(path.dirname(entry),'../../src/lib/pokemon/ebayDeletionAuthority.cjs'));
const {createGoogleObjectBackend:authorityBackend}=require(path.resolve(path.dirname(entry),'../../src/lib/pokemon/googleObjectBackend.cjs'));
const offlineBackend=bucket=>authorityBackend({bucket,getToken:async()=>null,fetchImpl:async()=>{throw Error('synthetic_initializer_never_fetches');}});
const initialAuthority=authorityModule.createDeletionAuthority({queue:offlineBackend(queue),authority:offlineBackend(authorityBucket),hashKey:HASH});
put(authorityBucket,authorityModule.HEAD,initialAuthority.stableValue());
const initialQueue=[...records].filter(([k])=>k.startsWith(queue+'\0')).map(([k,r])=>[k.split('\0')[1],structuredClone(r.value)]);

const mixed={version:1,commerceAnchor:{selection:'opaque'},offers:[{source:'ebay_us',seller:{userId:user}},{source:'ebay_us',seller:{userId:other}},{source:'mercari',seller:{userId:user}}]};
put(state,doc,mixed);
const fixture=http.createServer(async(req,res)=>{
 const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(value===undefined?undefined:JSON.stringify(value));};
 try{
  const target=new URL(new URL(req.url,'http://local').searchParams.get('target'));
  if(target.hostname==='metadata.google.internal'){reply(200,{access_token:'synthetic-google-token',expires_in:3600});return;}
  if(target.hostname==='api.ebay.com'){calls.ebay++;reply(200,target.pathname.includes('oauth2')?{access_token:'synthetic-app-token',expires_in:7200}:{algorithm:'ECDSA',digest:'SHA1',key:publicKey.export({type:'spki',format:'pem'}).replace(/\n/g,'')});return;}
  assert.equal(target.hostname,'storage.googleapis.com');calls.storage++;
  const upload=target.pathname.startsWith('/upload/');
  const parts=target.pathname.split('/'),index=parts.indexOf('b'),bucket=parts[index+1];
  const name=upload?target.searchParams.get('name'):decodeURIComponent(parts.slice(index+3).join('/'));
  if(upload){let body='';for await(const c of req)body+=c;
   if(failTask&&name.includes('/tasks/')){reply(500,{});return;}
   const old=get(bucket,name),want=target.searchParams.get('ifGenerationMatch');
   if((old?.generation||'0')!==want){reply(412,{});return;}
   put(bucket,name,JSON.parse(body));reply(200,{generation:get(bucket,name).generation});return;
  }
  if(!name){const prefix=target.searchParams.get('prefix')||'';reply(200,{items:[...records.keys()].filter(k=>k.startsWith(bucket+'\0'+prefix)).map(k=>({name:k.split('\0')[1]}))});return;}
  const row=get(bucket,name);if(!row){reply(404,{});return;}
  if(req.method==='DELETE'){if(row.generation!==target.searchParams.get('ifGenerationMatch')){reply(412,{});return;}records.delete(bucket+'\0'+name);reply(204);return;}
  if(target.searchParams.get('alt')==='media'){if(row.generation!==target.searchParams.get('generation')){reply(404,{});return;}reply(200,row.value);return;}
  reply(200,{generation:row.generation,size:String(Buffer.byteLength(JSON.stringify(row.value)))});
 }catch{reply(500,{error:'synthetic_fixture_error'});}
});
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',r));
let receiver,allLogs='';
async function main(){
 await listen(fixture);const fixtureUrl='http://127.0.0.1:'+fixture.address().port;
 const reserve=http.createServer();await listen(reserve);const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const service=process.env.POT_EBAY_SERVICE_ENTRY||path.resolve(__dirname,'../../cloud/ebay-deletion/service.cjs');
 const baseEnv={PATH:process.env.PATH,PORT:String(port),NODE_OPTIONS:'--require '+path.join(__dirname,'preload.cjs'),POT_EBAY_SMOKE_FIXTURE:fixtureUrl,
 EBAY_DELETION_ENDPOINT:'https://synthetic.example.test/api/ebay/marketplace-account-deletion',EBAY_DELETION_VERIFICATION_TOKEN:'synthetic-verification-token-00000000',EBAY_DELETION_HASH_KEY:HASH,EBAY_DELETION_QUEUE_BUCKET:queue,EBAY_DELETION_AUTHORITY_BUCKET:authorityBucket,
 EBAY_NOTIFICATION_CLIENT_ID:'synthetic-notification-id',EBAY_NOTIFICATION_CLIENT_SECRET:'synthetic-notification-secret',EBAY_DELETION_PUBLIC_KEY_NETWORK_ENABLED:'true'};
 const start=(args,env)=>{const child=spawn(process.execPath,[service,...args],{env,stdio:['ignore','pipe','pipe']});child.stdout.on('data',c=>allLogs+=c);child.stderr.on('data',c=>allLogs+=c);return child;};
 receiver=start([],baseEnv);const callback='http://127.0.0.1:'+port+'/api/ebay/marketplace-account-deletion';
 let ready=false;for(let n=0;n<80;n++){if(receiver.exitCode!==null)throw Error('receiver_failed_to_start');try{const r=await fetch(callback+'?challenge_code=smoke');if(r.status===200){const d=await r.json();assert.equal(d.challengeResponse,createHash('sha256').update('smoke'+baseEnv.EBAY_DELETION_VERIFICATION_TOKEN+baseEnv.EBAY_DELETION_ENDPOINT).digest('hex'));ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}assert.ok(ready);
 const raw=Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:'synthetic-smoke-event',eventDate:'2026-01-01T00:00:00Z',publishDate:'2026-01-01T00:00:01Z',publishAttemptCount:1,data:{userId:user,username:user}}}));
 const signature=Buffer.from(JSON.stringify({kid:'synthetic-key',alg:'ecdsa',signature:sign('sha1',raw,privateKey).toString('base64')})).toString('base64');
 const post=(body=raw,sig=signature)=>fetch(callback,{method:'POST',headers:{'Content-Type':'application/json','X-EBAY-SIGNATURE':sig},body});
 assert.equal((await post(raw,'invalid')).status,412);assert.equal([...records.keys()].filter(k=>k.includes('/tasks/')).length,0);
 assert.equal(get(authorityBucket,authorityModule.HEAD).value.count,0);assert.equal([...records.keys()].filter(k=>k.startsWith(authorityBucket+'\0'+authorityModule.RECEIPTS)).length,0);
 failTask=true;assert.equal((await post()).status,503);failTask=false;
 assert.equal((await post()).status,503,'active independent lease cannot be stolen');
 // Expire only synthetic lease clocks to exercise crash recovery offline.
 for(const [bucket,name] of [[authorityBucket,authorityModule.HEAD],[queue,FENCE]]){const row=get(bucket,name);if(row?.value.state==='writing')put(bucket,name,{...row.value,leaseUntil:Date.now()-1});}
 assert.equal((await post()).status,204);assert.equal((await post()).status,204);
 assert.equal([...records.keys()].filter(k=>k.includes('/tasks/')).length,1);
 const workerEnv={PATH:baseEnv.PATH,NODE_OPTIONS:baseEnv.NODE_OPTIONS,POT_EBAY_SMOKE_FIXTURE:fixtureUrl,EBAY_DELETION_HASH_KEY:baseEnv.EBAY_DELETION_HASH_KEY,EBAY_DELETION_QUEUE_BUCKET:queue,EBAY_DELETION_AUTHORITY_BUCKET:authorityBucket,EBAY_DELETION_STATE_BUCKET:state};
 const run=async args=>{const c=start(args,{...workerEnv,...(args.includes('--replay-tombstones')?{POKEMON_CREATOR_STATE_MAINTENANCE:'true'}:{})});const status=await new Promise(r=>c.on('exit',r));assert.equal(status,0);};
 assert.equal((await fetch('http://127.0.0.1:'+port+'/health/worker')).status,503);
 const before=calls.ebay;await run(['--worker']);assert.equal((await fetch('http://127.0.0.1:'+port+'/health/worker')).status,200);
 const health='ebay-deletion/v1/tasks/worker-health.json';put(queue,health,{schema:'pot.ebay-worker-health.v1',status:'scan_completed',completedAt:Date.now()-900001});assert.equal((await fetch('http://127.0.0.1:'+port+'/health/worker')).status,503);assert.equal(calls.ebay,before,'worker called eBay');
 assert.deepEqual(get(state,doc).value.offers,mixed.offers.slice(1));assert.deepEqual(get(state,doc).value.commerceAnchor,mixed.commerceAnchor);assert.equal(get(state,doc).value.ebayDeletionReviewRequired,true);
 const task=[...records.entries()].find(([k])=>k.includes('/tasks/'))[1];assert.equal(task.value.status,'awaiting_review');
 // Simulate a receiver crash after durable receipt writes but before stable
 // publication. Worker recovery must not depend on another signed delivery.
 const recovered=notification(raw,HASH),pending=structuredClone(get(authorityBucket,authorityModule.RECEIPTS+recovered.id+'.json').value.receipt);
 const held={schema:FENCE_SCHEMA,identityKeyId:identityKeyId(HASH),state:'writing',pending,owner:'00000000-0000-4000-8000-000000000001',leaseUntil:Date.now()+LEASE_MS};
 put(queue,FENCE,held);const activeHealth=structuredClone(get(queue,health));
 const active=start(['--worker'],workerEnv);assert.equal(await new Promise(r=>active.on('exit',r)),1);
 assert.notEqual(get(queue,health)?.value.status,'scan_completed');assert.deepEqual(get(queue,FENCE).value,held);
 put(queue,FENCE,{...held,leaseUntil:Date.now()-1});await run(['--worker']);
 assert.deepEqual(get(queue,FENCE).value,stableFenceValue(HASH));
 assert.ok(get(queue,'ebay-deletion/v1/tasks/'+recovered.id+'.json'));assert.ok(get(queue,'ebay-deletion/v1/tombstones/'+recovered.id+'.json'));
 assert.notEqual(get(queue,health).generation,activeHealth.generation);
 const missingHealth=structuredClone(get(queue,health));records.delete(queue+'\0'+FENCE);
 const missing=start(['--worker'],workerEnv);assert.equal(await new Promise(r=>missing.on('exit',r)),1);
 assert.notEqual(get(queue,health)?.value.status,'scan_completed');assert.equal(get(queue,FENCE),undefined);
 put(queue,FENCE,stableFenceValue(HASH)); // Explicit synthetic setup, never a production initializer.
 assert.equal(calls.ebay,before,'worker recovery called eBay');
 // Loss of just a task is also unsafe: an intact stone/count must not hide
 // missing physical erasure work or retain a known-good heartbeat.
 await run(['--worker']);assert.equal((await fetch('http://127.0.0.1:'+port+'/health/worker')).status,200);
 const lostTaskName='ebay-deletion/v1/tasks/'+recovered.id+'.json',lostTask=structuredClone(get(queue,lostTaskName));
 records.delete(queue+'\0'+lostTaskName);put(state,doc,mixed);
 const lost=start(['--worker'],workerEnv);assert.equal(await new Promise(r=>lost.on('exit',r)),1);
 assert.deepEqual(get(state,doc).value,mixed);assert.equal(get(queue,lostTaskName),undefined);
 assert.equal((await fetch('http://127.0.0.1:'+port+'/health/worker')).status,503);
 put(queue,lostTaskName,lostTask.value); // Explicit synthetic fixture restoration only.
 // Restore every queue VALUE to its old snapshot, using fresh generations.
 // The independent authority survives and must detect the missing receipt even
 // when the restored gate/fence look valid. No healthy beat may be published.
 for(const k of [...records.keys()])if(k.startsWith(queue+'\0'))records.delete(k);
 for(const [name,value] of initialQueue)put(queue,name,value);
 put(state,doc,mixed);
 assert.equal((await fetch('http://127.0.0.1:'+port+'/health/worker')).status,503);
 const rolled=start(['--worker'],workerEnv);assert.equal(await new Promise(r=>rolled.on('exit',r)),1);
 assert.equal(get(queue,health),undefined);assert.deepEqual(get(state,doc).value,mixed);
 // Restore the synthetic old data only under explicit app maintenance. The
 // authority ledger first reconstructs missing tasks/stones, then replay erases.
 put(queue,gate,{schema:'pot.ebay-restore-gate.v2',identityKeyId:identityKeyId(HASH),mode:'replay'});put(state,doc,mixed);await run(['--replay-tombstones']);assert.deepEqual(get(state,doc).value.offers,mixed.offers.slice(1));assert.equal(get(queue,gate).value.mode,'replay');
 // A completed prior sweep must not suppress a newly restored object, even
 // without a gate epoch change. A different backend must have separate scans.
 put(state,doc,mixed);await run(['--replay-tombstones']);assert.deepEqual(get(state,doc).value.offers,mixed.offers.slice(1));
 const secondState='synthetic-second-state';put(secondState,doc,mixed);
 // Exercise the same image's adapter directly for a second synthetic resource.
 // The service's hardcoded production state-bucket scope remains unchanged.
 const lib=name=>require(path.resolve(path.dirname(entry),'../../src/lib/pokemon/'+name));
 const {createGoogleObjectBackend}=lib('googleObjectBackend.cjs'),{createStateEraser,replayTombstones}=lib('ebayDeletionStore.cjs');
 const backend=bucket=>createGoogleObjectBackend({bucket,getToken:async()=>null,fetchImpl:(url,opts)=>fetch(fixtureUrl+'/?target='+encodeURIComponent(url),opts)});
 const secondQueue=backend(queue),secondBackend=backend(secondState),erase=createStateEraser({queue:secondQueue,state:secondBackend,hashKey:HASH});
 const secondReplay=await replayTombstones({queue:secondQueue,erase,hashKey:HASH,maintenanceConfirmed:true,deadline:Date.now()+230000});assert.equal(secondReplay.complete,false);assert.equal(secondReplay.reviewRequired,true);
 assert.deepEqual(get(secondState,doc).value.offers,mixed.offers.slice(1));assert.deepEqual(get(state,doc).value.offers,mixed.offers.slice(1));assert.equal(get(queue,gate).value.mode,'replay');
 const failed=start([], {PATH:baseEnv.PATH});assert.equal(await new Promise(r=>failed.on('exit',r)),1);
 assert.ok(allLogs.includes('ebay_deletion_process_failed'));
 assert.ok(allLogs.includes('ebay_deletion_worker_completed'));assert.ok(allLogs.includes('ebay_deletion_review_required'));assert.ok(allLogs.includes('ebay_deletion_restore_replayed'));assert.ok(allLogs.includes('ebay_deletion_receive_failed'));
 for(const secret of [baseEnv.EBAY_DELETION_VERIFICATION_TOKEN,baseEnv.EBAY_DELETION_HASH_KEY,baseEnv.EBAY_NOTIFICATION_CLIENT_SECRET,user])assert.ok(!allLogs.includes(secret));
 const actualLogs=allLogs.trim().split('\n').map(line=>JSON.parse(line));assert.ok(actualLogs.some(v=>v.event==='ebay_deletion_process_failed'&&v.severity==='CRITICAL'));
 const {evaluate,promoted}=require('../helpers/log-filter.cjs'),alertConfig=require(process.env.POT_EBAY_ALERT_CONFIG||path.resolve(__dirname,'../../cloud/ebay-deletion/approval/alerts.json')),filter=alertConfig.log_alert.conditions[0].conditionMatchedLog.filter;
 for(const event of ['ebay_deletion_receive_failed','ebay_deletion_review_required','ebay_deletion_restore_replayed','ebay_deletion_process_failed']){const raw=actualLogs.find(v=>v.event===event);assert.ok(raw);const resource=event==='ebay_deletion_receive_failed'?{type:'cloud_run_revision',labels:{service_name:'pot-ebay-deletion-receiver'}}:{type:'cloud_run_job',labels:{job_name:'pot-ebay-deletion-worker'}};assert.equal(evaluate(filter,promoted(JSON.stringify(raw),resource)),true);}
 if(process.env.POT_EBAY_SMOKE_LOG_OUTPUT)require('node:fs').writeFileSync(process.env.POT_EBAY_SMOKE_LOG_OUTPUT,actualLogs.map(v=>JSON.stringify(v)).join('\n')+'\n');
 console.log(JSON.stringify({result:'passed',mode:process.env.POT_EBAY_SERVICE_ENTRY?'container-network-none':'host-process-offline',checks:['real-entrypoint-start','challenge','invalid-signature-no-task','durable-write-failure-503','verified-persist-before-204','duplicate','worker-without-provider-secrets','scoped-delete','review-alert','worker-heartbeat','worker-never-started-503','worker-stale-503','actual-stderr-alert-filter','critical-startup-failure','restore-replay-not-complete','same-epoch-restoration-rescanned','cross-backend-replay-binding','worker-fence-active-no-heartbeat','worker-fence-recovery-without-new-notification','worker-fence-missing-no-heartbeat','authority-active-lease-not-stolen','whole-queue-new-generation-rollback-blocked','authority-ledger-reconstructs-under-maintenance','missing-task-prevents-healthy-scan','known-failure-invalidates-old-heartbeat','no-secret-logs'],provider_calls:'local-stubs-only',counts:calls}));
}
main().catch(error=>{console.error('ebay_offline_smoke_failed',error.stack);console.error(allLogs);process.exitCode=1;}).finally(async()=>{if(receiver&&receiver.exitCode===null){receiver.kill('SIGTERM');await new Promise(r=>receiver.once('exit',r));}fixture.closeAllConnections();fixture.close();});
