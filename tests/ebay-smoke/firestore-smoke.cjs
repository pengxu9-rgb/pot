'use strict';
// Actual service child processes; every provider RPC is intercepted locally.
const http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{generateKeyPairSync,sign,createHash}=require('node:crypto');
require('../helpers/offline-network-guard.cjs');
const {firestoreMemory}=require('../helpers/ebay-firestore-memory.cjs');
const entry=process.env.POT_EBAY_SERVICE_ENTRY||path.resolve(__dirname,'../../cloud/ebay-deletion/service.cjs');
const lib=name=>require(path.resolve(path.dirname(entry),'../../src/lib/pokemon/'+name));
const {identityKeyId,notification}=lib('ebayDeletion.cjs'),{CONTROL,RECEIPTS,JOBS,WORKER}=lib('ebayFirestoreDeletion.cjs');
const HASH='synthetic-hash-key-for-privacy-tests-only',queue='pivota-prod-pot-ebay-deletion-388293626878',state='pivota-prod-pot-beta-state-388293626878';
const target='synthetic-fs-smoke-target',other='synthetic-fs-other',retryTarget='synthetic-fs-retry-target';
const gate='ebay-deletion/v1/control/restore-gate.json',doc='beta-v1/owners/'+'a'.repeat(64)+'/chats/00000000-0000-4000-8000-000000000001.json';
const retryDoc='beta-v1/owners/'+'b'.repeat(64)+'/chats/00000000-0000-4000-8000-000000000002.json';
const records=new Map(),calls={ebay:0,storage:0,firestore:0};let serial=0,failCommit=false,failState=false,adminPhase=false;
const put=(bucket,name,value)=>records.set(bucket+'\0'+name,{generation:String(++serial),value:structuredClone(value)});
const get=(bucket,name)=>records.get(bucket+'\0'+name);
const mixed=user=>({version:1,commerceAnchor:{selection:'opaque'},offers:[
 {source:'ebay_us',seller:{userId:user,username:'reused-name'}},
 {source:'ebay_us',seller:{userId:other,username:'reused-name'}},
 {source:'mercari',seller:{userId:user}}]});
put(queue,gate,{schema:'pot.ebay-restore-gate.v2',identityKeyId:identityKeyId(HASH),mode:'open'});
const initialAux=[...records].filter(([k])=>k.startsWith(queue+'\0')).map(([k,r])=>[k.split('\0')[1],structuredClone(r.value)]);
put(state,doc,mixed(target));
const fs=firestoreMemory({now:Date.now,hook:async({phase,action})=>{if(failCommit&&phase==='before'&&action==='commit')throw Error('synthetic atomic commit outage');}});
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const fixture=http.createServer(async(req,res)=>{
 const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(value===undefined?undefined:JSON.stringify(value));};
 try{
  const destination=new URL(new URL(req.url,'http://fixture').searchParams.get('target'));
  if(destination.hostname==='metadata.google.internal'){reply(200,{access_token:'synthetic-google-token',expires_in:3600});return;}
  if(destination.hostname==='api.ebay.com'){calls.ebay++;reply(200,destination.pathname.includes('oauth2')?{access_token:'synthetic-ebay-app-token',expires_in:7200}:{algorithm:'ECDSA',digest:'SHA1',key:publicKey.export({type:'spki',format:'pem'}).replace(/\n/g,'')});return;}
  if(destination.hostname==='firestore.googleapis.com'){
   calls.firestore++;let body='';for await(const chunk of req)body+=chunk;
   const response=await fs.fetchImpl(destination.href,{method:req.method,redirect:'error',body,headers:req.headers});
   res.writeHead(response.status,{'Content-Type':'application/json'});res.end(await response.text());return;
  }
  assert.equal(destination.hostname,'storage.googleapis.com');calls.storage++;
  const upload=destination.pathname.startsWith('/upload/'),parts=destination.pathname.split('/'),at=parts.indexOf('b'),bucket=parts[at+1];
  if(adminPhase)assert.equal(bucket,queue,'admin must never access business objects');
  const name=upload?destination.searchParams.get('name'):decodeURIComponent(parts.slice(at+3).join('/'));
  if(upload){
   let body='';for await(const chunk of req)body+=chunk;
   if(failState&&bucket===state){reply(500,{});return;}
   const old=get(bucket,name),expected=destination.searchParams.get('ifGenerationMatch');
   if((old?.generation||'0')!==expected){reply(412,{});return;}
   put(bucket,name,JSON.parse(body));reply(200,{generation:get(bucket,name).generation});return;
  }
  if(!name){const prefix=destination.searchParams.get('prefix')||'';reply(200,{items:[...records.keys()].filter(k=>k.startsWith(bucket+'\0'+prefix)).map(k=>({name:k.split('\0')[1]}))});return;}
  const row=get(bucket,name);if(!row){reply(404,{});return;}
  if(req.method==='DELETE'){if(row.generation!==destination.searchParams.get('ifGenerationMatch')){reply(412,{});return;}records.delete(bucket+'\0'+name);reply(204);return;}
  if(destination.searchParams.get('alt')==='media'){if(row.generation!==destination.searchParams.get('generation')){reply(412,{});return;}reply(200,row.value);return;}
  reply(200,{generation:row.generation,size:String(Buffer.byteLength(JSON.stringify(row.value)))});
 }catch{reply(500,{error:'synthetic_firestore_fixture_error'});}
});
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let receiver,allLogs='';
async function main(){
 await listen(fixture);const fixtureUrl='http://127.0.0.1:'+fixture.address().port;
 const reserve=http.createServer();await listen(reserve);const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
 const base={PATH:process.env.PATH,PORT:String(port),NODE_OPTIONS:'--require '+path.join(__dirname,'preload.cjs'),POT_EBAY_SMOKE_FIXTURE:fixtureUrl,
  EBAY_DELETION_AUTHORITY_DRIVER:'firestore',EBAY_DELETION_FIRESTORE_DATABASE:'projects/pivota-prod/databases/pot-ebay-deletion',
  EBAY_DELETION_ENDPOINT:'https://synthetic.example.test/api/ebay/marketplace-account-deletion',EBAY_DELETION_VERIFICATION_TOKEN:'synthetic-fs-verification-token-00000000',
  EBAY_DELETION_HASH_KEY:HASH,EBAY_DELETION_QUEUE_BUCKET:queue,EBAY_NOTIFICATION_CLIENT_ID:'synthetic-fs-notification-id',
  EBAY_NOTIFICATION_CLIENT_SECRET:'synthetic-fs-notification-secret',EBAY_DELETION_PUBLIC_KEY_NETWORK_ENABLED:'true'};
 const start=(args,env)=>{const child=spawn(process.execPath,[entry,...args],{env,stdio:['ignore','pipe','pipe']});child.stdout.on('data',chunk=>allLogs+=chunk);child.stderr.on('data',chunk=>allLogs+=chunk);return child;};
 const exit=child=>new Promise(resolve=>child.once('exit',resolve));
 receiver=start([],base);const callback='http://127.0.0.1:'+port+'/api/ebay/marketplace-account-deletion',health='http://127.0.0.1:'+port+'/health/worker';
 let ready=false;
 for(let attempt=0;attempt<80;attempt++){
  if(receiver.exitCode!==null)throw Error('firestore receiver startup failed');
  try{const response=await fetch(callback+'?challenge_code=fs-smoke');if(response.status===200){const result=await response.json();assert.equal(result.challengeResponse,createHash('sha256').update('fs-smoke'+base.EBAY_DELETION_VERIFICATION_TOKEN+base.EBAY_DELETION_ENDPOINT).digest('hex'));ready=true;break;}}catch{}
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 assert.ok(ready);
 const raw=(id,user)=>Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:id,eventDate:'2026-11-04T00:00:00Z',publishDate:'2026-11-04T00:00:01Z',publishAttemptCount:1,data:{userId:user,username:'reused-name'}}}));
 const signed=body=>Buffer.from(JSON.stringify({kid:'synthetic-fs-ec',alg:'ecdsa',signature:sign('sha1',body,privateKey).toString('base64')})).toString('base64');
 const post=(body,sig=signed(body))=>fetch(callback,{method:'POST',headers:{'Content-Type':'application/json','X-EBAY-SIGNATURE':sig},body});
 const first=raw('synthetic-fs-smoke-first',target),id=notification(first,HASH).id;
 assert.equal((await post(first,'invalid')).status,412);assert.equal(fs.calls.length,0);assert.equal(fs.map.size,1);
 failCommit=true;assert.equal((await post(first)).status,503);failCommit=false;
 assert.equal(fs.map.size,1);assert.equal(fs.map.get(CONTROL).value.epoch,0);assert.equal(fs.transactions.size,0);
 assert.equal((await post(first)).status,204);assert.equal((await post(first)).status,204);
 assert.equal(fs.map.get(CONTROL).value.epoch,1);assert.equal(fs.map.get(JOBS+id).value.status,'pending');assert.ok(fs.map.get(RECEIPTS+id));
 const worker={PATH:base.PATH,NODE_OPTIONS:base.NODE_OPTIONS,POT_EBAY_SMOKE_FIXTURE:fixtureUrl,
  EBAY_DELETION_AUTHORITY_DRIVER:'firestore',EBAY_DELETION_FIRESTORE_DATABASE:base.EBAY_DELETION_FIRESTORE_DATABASE,
  EBAY_DELETION_HASH_KEY:HASH,EBAY_DELETION_QUEUE_BUCKET:queue,EBAY_DELETION_STATE_BUCKET:state};
 const run=async(args,env={})=>exit(start(args,{...worker,...env}));
 assert.equal((await fetch(health)).status,503);const providerCalls=calls.ebay;
 // Restore every auxiliary GCS value under NEW generations before work runs.
 // The pending job/index/receipt remain authoritative in Firestore.
 for(const key of [...records.keys()])if(key.startsWith(queue+'\0'))records.delete(key);
 for(const [name,value] of initialAux)put(queue,name,value);
 assert.ok(fs.map.get(JOBS+id));assert.ok(fs.map.get(RECEIPTS+id));
 assert.equal(await run(['--worker']),0);assert.equal(calls.ebay,providerCalls);
 assert.deepEqual(get(state,doc).value.offers,mixed(target).offers.slice(1));
 assert.deepEqual(get(state,doc).value.commerceAnchor,mixed(target).commerceAnchor);
 assert.equal(get(state,doc).value.ebayDeletionReviewRequired,true);assert.equal(fs.map.get(JOBS+id).value.status,'awaiting_review');
 assert.equal((await fetch(health)).status,200);
 // An ordinary accepted notification must not falsify worker liveness, while
 // its pending job still becomes durable atomically before ACK.
 const second=raw('synthetic-fs-smoke-retry',retryTarget),secondId=notification(second,HASH).id;
 put(state,retryDoc,mixed(retryTarget));assert.equal((await post(second)).status,204);assert.equal((await fetch(health)).status,200);
 failState=true;const beforeFailure=allLogs.length;assert.equal(await run(['--worker']),1);failState=false;
 assert.deepEqual(get(state,retryDoc).value,mixed(retryTarget));assert.equal((await fetch(health)).status,503);
 assert.ok(!allLogs.slice(beforeFailure).includes('ebay_deletion_worker_completed'));
 const retry=fs.map.get(JOBS+secondId).value;assert.equal(retry.status,'pending');assert.ok(retry.runnableAt>Date.now());
 fs.put(JOBS+secondId,{...retry,runnableAt:Date.now()-1}); // Synthetic retry clock only.
 assert.equal(await run(['--worker']),0);assert.equal((await fetch(health)).status,200);
 assert.deepEqual(get(state,retryDoc).value.offers,mixed(retryTarget).offers.slice(1));assert.equal(calls.ebay,providerCalls);
 const recent=fs.map.get(WORKER).value;fs.put(WORKER,{...recent,completedAt:Date.now()-900001});assert.equal((await fetch(health)).status,503);
 assert.equal(await run(['--worker']),0);assert.equal((await fetch(health)).status,200);
 // Explicit, synthetic maintenance setup; production bootstrap/mode changes
 // remain separate operator approvals. A replay never reopens either gate.
 const proof=await fs.ledger.healthProof();await fs.ledger.setMode({expectedProof:proof,mode:'replay',maintenanceConfirmed:true});
 put(queue,gate,{schema:'pot.ebay-restore-gate.v2',identityKeyId:identityKeyId(HASH),mode:'replay'});
 put(state,doc,mixed(target));put(state,retryDoc,mixed(retryTarget));assert.equal((await fetch(health)).status,503);
 assert.equal(await run(['--replay-tombstones']),1);assert.deepEqual(get(state,doc).value,mixed(target));
 assert.equal(await run(['--replay-tombstones'],{POKEMON_CREATOR_STATE_MAINTENANCE:'true'}),0);
 assert.deepEqual(get(state,doc).value.offers,mixed(target).offers.slice(1));assert.deepEqual(get(state,retryDoc).value.offers,mixed(retryTarget).offers.slice(1));
 assert.equal(get(queue,gate).value.mode,'replay');assert.equal(fs.map.get(CONTROL).value.mode,'replay');
 put(state,doc,mixed(target));assert.equal(await run(['--replay-tombstones'],{POKEMON_CREATOR_STATE_MAINTENANCE:'true'}),0);
 assert.deepEqual(get(state,doc).value.offers,mixed(target).offers.slice(1));
 // Exercise the packaged explicit admin CLI, not a host-only imported module.
 // Reset only synthetic fixtures after the receiver has stopped. Administration
 // has no business-object permissions in this phase of the fake provider.
 receiver.kill('SIGTERM');await exit(receiver);receiver=null;adminPhase=true;
 const untouched=[...records].filter(([name])=>name.startsWith(state+'\0')).map(([name,row])=>[name,structuredClone(row)]);
 fs.map.clear();for(const name of [...records.keys()])if(name.startsWith(queue+'\0'))records.delete(name);
 const adminEntry=path.join(path.dirname(entry),'admin.cjs'),admin=require(adminEntry);
 const adminBase={schema:admin.REQUEST_SCHEMA,projectId:'pivota-prod',database:worker.EBAY_DELETION_FIRESTORE_DATABASE,queueBucket:queue};
 const invokeAdmin=(request,{approve=true}={})=>new Promise((resolve,reject)=>{
  const argv=[adminEntry,'--request-json',admin.canonicalRequest(request)];
  if(approve&&request.action!=='inspect')argv.push('--approved-request-sha256',admin.requestSha256(request));
  const child=spawn(process.execPath,argv,{env:{...worker,POKEMON_CREATOR_STATE_MAINTENANCE:'true'},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);child.on('error',reject);
  child.on('close',code=>{try{allLogs+=stdout+stderr;resolve({code,result:JSON.parse(stdout)});}catch(error){reject(error);}});
 });
 const inspected=await invokeAdmin({...adminBase,action:'inspect'});assert.equal(inspected.code,0);assert.equal(inspected.result.state.firestore,null);assert.equal(inspected.result.state.gate,null);assert.equal(inspected.result.state.namespaceEmpty,true);
 const bootstrap={...adminBase,action:'bootstrap_closed',identityKeyId:identityKeyId(HASH),maintenanceConfirmed:true,noConcurrentWritersConfirmed:true};
 assert.equal((await invokeAdmin(bootstrap,{approve:false})).code,1);assert.equal(fs.map.size,0);assert.equal(get(queue,gate),undefined);
 const initialized=await invokeAdmin(bootstrap);assert.equal(initialized.code,0);assert.equal(initialized.result.state.firestore.mode,'closed');assert.equal(initialized.result.state.gate.mode,'closed');assert.equal(initialized.result.deletionComplete,false);
 const repeated=await invokeAdmin(bootstrap);assert.equal(repeated.code,0);assert.equal(repeated.result.changed,false);assert.deepEqual(repeated.result.state,initialized.result.state);
 const modeRequest=(state,mode)=>({...adminBase,action:'set_mode',identityKeyId:identityKeyId(HASH),maintenanceConfirmed:true,expectedProof:state.firestore,expectedGateGeneration:state.gate.generation,mode,externalQuiescenceConfirmed:mode==='open'});
 const opened=await invokeAdmin(modeRequest(initialized.result.state,'open'));assert.equal(opened.code,0);assert.equal(opened.result.state.firestore.mode,'open');assert.equal(opened.result.state.gate.mode,'open');assert.equal(opened.result.externalQuiescenceVerified,false);
 const stale=await invokeAdmin(modeRequest(initialized.result.state,'closed'));assert.equal(stale.code,1);assert.equal(stale.result.code,'admin_precondition_changed');assert.equal(fs.map.get(CONTROL).value.mode,'open');
 const closed=await invokeAdmin(modeRequest(opened.result.state,'closed'));assert.equal(closed.code,0);assert.equal(closed.result.state.firestore.mode,'closed');assert.equal(closed.result.state.gate.mode,'closed');
 assert.deepEqual([...records].filter(([name])=>name.startsWith(state+'\0')),untouched);assert.equal(calls.ebay,providerCalls);
 const failed=start([],{PATH:base.PATH});assert.equal(await exit(failed),1);
 const logs=allLogs.trim().split('\n').map(line=>JSON.parse(line));
 for(const secret of [HASH,base.EBAY_DELETION_VERIFICATION_TOKEN,base.EBAY_NOTIFICATION_CLIENT_SECRET,'synthetic-google-token','synthetic-ebay-app-token',target,retryTarget])assert.ok(!allLogs.includes(secret));
 const replay=logs.find(row=>row.event==='ebay_deletion_restore_replayed');assert.ok(replay);assert.equal(replay.complete,false);assert.equal(replay.reviewRequired,true);assert.equal(replay.status,'awaiting_review');
 const {evaluate,promoted}=require('../helpers/log-filter.cjs');
 const alertConfig=require(process.env.POT_EBAY_ALERT_CONFIG||path.resolve(__dirname,'../../cloud/ebay-deletion/approval/alerts.json'));
 const filter=alertConfig.log_alert.conditions[0].conditionMatchedLog.filter;
 for(const event of ['ebay_deletion_receive_failed','ebay_deletion_review_required','ebay_deletion_retry','ebay_deletion_restore_replayed','ebay_deletion_process_failed']){
  const record=logs.find(row=>row.event===event);assert.ok(record);
  const resource=event==='ebay_deletion_receive_failed'?{type:'cloud_run_revision',labels:{service_name:'pot-ebay-deletion-receiver'}}:{type:'cloud_run_job',labels:{job_name:'pot-ebay-deletion-worker'}};
  assert.equal(evaluate(filter,promoted(JSON.stringify(record),resource)),true);
 }
 assert.equal(fs.transactions.size,0);
 if(process.env.POT_EBAY_SMOKE_LOG_OUTPUT)require('node:fs').writeFileSync(process.env.POT_EBAY_SMOKE_LOG_OUTPUT,logs.map(row=>JSON.stringify(row)).join('\n')+'\n');
 console.log(JSON.stringify({result:'passed',mode:process.env.POT_EBAY_SERVICE_ENTRY?'container-network-none':'host-process-offline',authority:'firestore',
  checks:['actual-default-cmd-entrypoint','get-challenge','invalid-signature-no-firestore-write','failed-atomic-commit-503-no-orphan-job','retry-and-duplicate-204',
   'authoritative-job-survives-full-aux-gcs-new-generation-rollback','worker-without-provider-credentials','immutable-userid-scoped-delete','reused-alias-other-user-preserved',
   'worker-never-started-health-503','notification-does-not-falsify-liveness','worker-failure-health-503','durable-retry-and-recovery','stale-worker-health-503',
   'explicit-maintenance-required','replay-remains-current-scope-review','same-epoch-replay-rescans-restored-data','restore-keeps-both-gates-closed','actual-stderr-alert-filter',
   'critical-startup-failure','read-transactions-closed','no-secret-or-raw-userid-logs',
   'packaged-admin-read-only-inspection','packaged-admin-requires-exact-approval','packaged-admin-closed-bootstrap','packaged-admin-idempotent-bootstrap',
   'packaged-admin-explicit-open','packaged-admin-stale-precondition-blocked','packaged-admin-explicit-close','packaged-admin-no-business-or-provider-access'],provider_calls:'local-stubs-only',counts:calls}));
}
main().catch(error=>{console.error('ebay_firestore_offline_smoke_failed',error.stack);console.error(allLogs);process.exitCode=1;}).finally(async()=>{
 if(receiver&&receiver.exitCode===null){receiver.kill('SIGTERM');await new Promise(resolve=>receiver.once('exit',resolve));}
 fixture.closeAllConnections();fixture.close();
});
