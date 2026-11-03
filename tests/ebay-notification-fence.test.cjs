'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {generateKeyPairSync,sign}=require('node:crypto');
const {FENCE,SCHEMA,LEASE_MS,MAX_TIME,validateFence,readStableFence,stableFenceValue,recoverExpiredFence,ensureFencedReceipt}=require('../src/lib/pokemon/ebayNotificationFence.cjs');
const {PATH,notification,createReceiver,createWorker,identityKeyId,WORKER_HEALTH_KEY,WORKER_SCAN_KEY}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {GATE,withDeletionGuard,tombstone}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {sealNonEbayState}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const {memory,gate,KEY,stateKey,uuid,offer,identityRecord}=require('./helpers/ebay-memory.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {HEAD,RECEIPTS,RECEIPT_SCHEMA,proof,createDeletionAuthority}=require('../src/lib/pokemon/ebayDeletionAuthority.cjs');
const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const NOW=1900000000000;
const body=(id='synthetic-fence-A',user='synthetic-target')=>Buffer.from(JSON.stringify({
 metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:id,
 eventDate:'2026-11-02T00:00:00Z',publishDate:'2026-11-02T00:00:01Z',publishAttemptCount:1,data:{userId:user}}}));
const signed=raw=>Buffer.from(JSON.stringify({kid:'synthetic-fence-key',alg:'ecdsa',signature:sign('sha1',raw,privateKey).toString('base64')})).toString('base64');
const pending=(raw=body())=>({...notification(raw,KEY),receivedAt:NOW});
const writing=(raw=body(),leaseUntil=NOW+LEASE_MS)=>({schema:SCHEMA,identityKeyId:identityKeyId(KEY),state:'writing',pending:pending(raw),owner:uuid,leaseUntil});
async function putFence(queue,value){const row=await queue.read(FENCE);return queue.write(FENCE,value,row?.generation||'0');}
async function invoke(receiver,raw=body(),signature=signed(raw)){
 const req=Readable.from([raw]);Object.assign(req,{url:PATH,method:'POST',headers:{'content-type':'application/json','x-ebay-signature':signature},rawHeaders:['X-EBAY-SIGNATURE',signature]});
 const result={};const res={writeHead(status){result.status=status;},setHeader(){},end(value){result.body=value;}};
 await receiver(req,res);return result;
}
async function harness(){
 const queue=memory(),state=memory();await gate(queue,'open');let clock=NOW;const alerts=[];
 const receiver=createReceiver({config:{hashKey:KEY},backend:queue,getKey:async()=>publicKey,now:()=>clock,alert:x=>alerts.push(x)});
 return {queue,state,receiver,alerts,setClock:x=>{clock=x;},guard:withDeletionGuard(state,{queue,hashKey:KEY,now:()=>clock})};
}
const durableNames=queue=>[...queue.map.keys()].filter(n=>n.startsWith('ebay-deletion/v1/tasks/')||n.startsWith('ebay-deletion/v1/tombstones/'));
const busy={code:'state_unavailable',reason:'deletion_notification_fence_busy'};
test('stable fence validates exact key-bound fields and decimal object generation',async()=>{
 const queue=memory();await queue.write(FENCE,stableFenceValue(KEY),'0');const row=await readStableFence(queue,KEY);
 assert.deepEqual(validateFence(row.value,KEY),stableFenceValue(KEY));assert.equal(row.generation,'1');
 for(const generation of [undefined,0,'','0','01','-1','1e2','0'.repeat(33)]){
  queue.map.set(FENCE,{value:stableFenceValue(KEY),generation});await assert.rejects(readStableFence(queue,KEY),{reason:'deletion_notification_fence_invalid'});
 }
});
test('missing/unreadable fence is unavailable and is never automatically initialized',async()=>{
 const queue=memory();await assert.rejects(readStableFence(queue,KEY),{reason:'deletion_notification_fence_unavailable'});assert.equal(queue.map.size,0);
 queue.read=async()=>{throw Error('synthetic private transport details');};await assert.rejects(readStableFence(queue,KEY),{reason:'deletion_notification_fence_unavailable'});
 const h=await harness(),row=await h.queue.read(FENCE);await h.queue.remove(FENCE,row.generation);
 assert.equal((await invoke(h.receiver)).status,503);assert.equal(await h.queue.read(FENCE),null);assert.deepEqual(durableNames(h.queue),[]);
});
test('invalid schema/key/state/extra fields and unsafe numbers fail closed',()=>{
 const variants=[{...stableFenceValue(KEY),schema:'legacy'},{...stableFenceValue(KEY),identityKeyId:'0'.repeat(64)},
  {...stableFenceValue(KEY),raw:'forbidden'},{...stableFenceValue(KEY),state:'open'},{...stableFenceValue(KEY),leaseUntil:false},
  {...stableFenceValue(KEY),pending:{}},{...writing(),owner:'not-an-owner'}];
 for(const receivedAt of [false,NaN,-1,Infinity,1.5,MAX_TIME+1])variants.push({...writing(),pending:{...pending(),receivedAt}});
 for(const leaseUntil of [false,NaN,-1,Infinity,1.5,MAX_TIME+1,NOW])variants.push({...writing(),leaseUntil});
 for(const v of variants)assert.throws(()=>validateFence(v,KEY),{reason:'deletion_notification_fence_invalid'});
 for(const v of [{...pending(),raw:'forbidden'},{...pending(),id:'unsafe/id'},{...pending(),eventDate:0},{...pending(),eventDate:'2026-11-02 (not a timestamp)'},
  {...pending(),identitySchema:'legacy'},{...pending(),identities:[pending().identities[0],pending().identities[0]]}])
  assert.throws(()=>validateFence({...writing(),pending:v},KEY),{reason:'deletion_notification_fence_invalid'});
});
test('writing fences block business snapshots even after their lease expires',async()=>{
 const h=await harness();await putFence(h.queue,writing());await assert.rejects(readStableFence(h.queue,KEY),busy);
 h.setClock(NOW+LEASE_MS+1);await assert.rejects(readStableFence(h.queue,KEY),busy);
 await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');await assert.rejects(h.guard.read(stateKey()),busy);
});
test('valid notification ACK follows writing CAS, durable task, tombstone, then stable CAS',async()=>{
 const h=await harness();h.queue.operations.length=0;const before=await readStableFence(h.queue,KEY);
 assert.equal((await invoke(h.receiver)).status,204);const after=await readStableFence(h.queue,KEY);assert.notEqual(after.generation,before.generation);
 const writes=h.queue.operations.filter(([op])=>op==='write').map(([,name])=>name);const n=notification(body(),KEY);
 assert.deepEqual(writes,[FENCE,'ebay-deletion/v1/tasks/'+n.id+'.json','ebay-deletion/v1/tombstones/'+n.id+'.json',FENCE]);
 assert.equal(durableNames(h.queue).length,2);assert.equal(JSON.stringify([...h.queue.map.values()]).includes('synthetic-target'),false);
 assert.deepEqual(after.value,stableFenceValue(KEY));
});
test('invalid signature does not touch the fence or durable queue',async()=>{
 const h=await harness();h.queue.operations.length=0;assert.equal((await invoke(h.receiver,body(),'invalid')).status,412);assert.deepEqual(h.queue.operations,[]);
});
test('duplicate notifications remain idempotent and move the admission epoch',async()=>{
 const h=await harness();assert.equal((await invoke(h.receiver)).status,204);const first=await readStableFence(h.queue,KEY);
 h.setClock(NOW+1);assert.equal((await invoke(h.receiver)).status,204);const second=await readStableFence(h.queue,KEY);
 assert.notEqual(second.generation,first.generation);assert.equal(durableNames(h.queue).length,2);
});
for(const failure of ['task','tombstone','stable'])test('a '+failure+' failure leaves repairable pending state and returns 503',async()=>{
 const h=await harness(),write=h.queue.write;let failed=false;
 h.queue.write=async(name,value,...args)=>{if(!failed&&(failure==='task'&&name.includes('/tasks/')||failure==='tombstone'&&name.includes('/tombstones/')||failure==='stable'&&name===FENCE&&value.state==='stable')){failed=true;throw Error('synthetic persistence failure');}return write(name,value,...args);};
 assert.equal((await invoke(h.receiver)).status,503);const held=await h.queue.read(FENCE);assert.equal(held.value.state,'writing');assert.deepEqual(held.value.pending,pending());
 h.setClock(NOW+1);assert.equal((await invoke(h.receiver)).status,204);assert.equal((await readStableFence(h.queue,KEY)).value.state,'stable');
 assert.equal(durableNames(h.queue).length,2);const task=await h.queue.read('ebay-deletion/v1/tasks/'+pending().id+'.json');assert.equal(task.value.createdAt,NOW);
});
for(const lostAck of ['writing','stable'])test('ambiguous '+lostAck+' CAS acknowledgement is repaired idempotently',async()=>{
 const h=await harness(),write=h.queue.write;let failed=false;
 h.queue.write=async(name,value,...args)=>{const generation=await write(name,value,...args);if(!failed&&name===FENCE&&value.state===lostAck){failed=true;throw Error('synthetic committed write lost ACK');}return generation;};
 assert.equal((await invoke(h.receiver)).status,204);assert.equal((await invoke(h.receiver)).status,204);assert.equal(durableNames(h.queue).length,2);await readStableFence(h.queue,KEY);
});
test('a different notification cannot replace an active pending receipt',async()=>{
 const h=await harness();await putFence(h.queue,writing());const before=await h.queue.read(FENCE);
 assert.equal((await invoke(h.receiver,body('synthetic-fence-B','other-target'))).status,503);assert.deepEqual(await h.queue.read(FENCE),before);assert.deepEqual(durableNames(h.queue),[]);
});
test('an expired predecessor is completed before a different new notification is acknowledged',async()=>{
 const h=await harness();await putFence(h.queue,writing());h.setClock(NOW+LEASE_MS+1);const second=body('synthetic-fence-B','other-target');
 assert.equal((await invoke(h.receiver,second)).status,204);await readStableFence(h.queue,KEY);
 for(const raw of [body(),second]){const n=notification(raw,KEY);assert.ok(await h.queue.read('ebay-deletion/v1/tasks/'+n.id+'.json'));assert.ok(await h.queue.read('ebay-deletion/v1/tombstones/'+n.id+'.json'));}
 assert.equal(durableNames(h.queue).length,4);
});
test('failed repair preserves the expired predecessor rather than dropping its pending digest',async()=>{
 const h=await harness();await putFence(h.queue,writing());h.setClock(NOW+LEASE_MS+1);const write=h.queue.write;
 h.queue.write=async(name,...args)=>{if(name.includes('/tasks/'))throw Error('synthetic task outage');return write(name,...args);};
 assert.equal((await invoke(h.receiver,body('synthetic-fence-B','other-target'))).status,503);
 assert.deepEqual((await h.queue.read(FENCE)).value.pending,pending());assert.deepEqual(durableNames(h.queue),[]);
});
test('same notification ID with different hashed data cannot overwrite pending state',async()=>{
 const h=await harness();await putFence(h.queue,writing());const before=await h.queue.read(FENCE);
 assert.equal((await invoke(h.receiver,body('synthetic-fence-A','different-user'))).status,503);assert.deepEqual(await h.queue.read(FENCE),before);assert.deepEqual(durableNames(h.queue),[]);
});
test('a conflicting duplicate after completion leaves the global stable fence unchanged for other notifications',async()=>{
 const h=await harness();assert.equal((await invoke(h.receiver)).status,204);const before=await h.queue.read(FENCE);
 assert.equal((await invoke(h.receiver,body('synthetic-fence-A','different-user'))).status,503);assert.deepEqual(await h.queue.read(FENCE),before);
 assert.equal((await invoke(h.receiver,body('synthetic-fence-B','other-target'))).status,204);assert.equal(durableNames(h.queue).length,4);
});
test('concurrent duplicate takeover repairs a crashed/slow owner without creating an untracked tombstone',async()=>{
 const h=await harness(),write=h.queue.write;let release,entered;const enteredPromise=new Promise(r=>{entered=r;});const pause=new Promise(r=>{release=r;});let held=false;
 h.queue.write=async(name,...args)=>{if(!held&&name.includes('/tasks/')){held=true;entered();await pause;}return write(name,...args);};
 const first=invoke(h.receiver);await enteredPromise;
 assert.equal((await invoke(h.receiver)).status,204);release();assert.equal((await first).status,204);
 assert.equal(durableNames(h.queue).length,2);await readStableFence(h.queue,KEY);
});
test('ordinary notification inserted behind the tombstone page cursor invalidates the response',async()=>{
 const h=await harness(),target=notification(body(),KEY);await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');
 const old='ebay-deletion/v1/tombstones/'+'f'.repeat(64)+'.json';await tombstone(h.queue,identityRecord(['a'.repeat(64)],'f'.repeat(64)));
 const original=h.queue.listPage;let inserted=false;const gateBefore=await h.queue.read(GATE);
 h.queue.listPage=async(prefix,cursor,...args)=>{
  if(prefix!=='ebay-deletion/v1/tombstones/')return original(prefix,cursor,...args);
  if(!cursor)return {names:[old],cursor:'synthetic-next-page'};
  if(!inserted){inserted=true;assert.equal((await invoke(h.receiver)).status,204);assert.ok(target.id<'f'.repeat(64));}
  return {names:[],cursor:null};
 };
 await assert.rejects(h.guard.read(stateKey()),{reason:'deletion_notification_fence_changed'});
 assert.equal((await h.queue.read(GATE)).generation,gateBefore.generation,'ordinary notification did not change the restore gate');
 h.queue.listPage=original;assert.deepEqual((await h.guard.read(stateKey())).value.offers,[]);
});
test('closed/open restore gate transitions during a scan are detected even when fence epoch is unchanged',async()=>{
 const h=await harness();await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');const list=h.queue.listPage;let changed=false;
 h.queue.listPage=async(...args)=>{if(!changed){changed=true;await gate(h.queue,'closed');await gate(h.queue,'open');}return list(...args);};
 await assert.rejects(h.guard.read(stateKey()),{reason:'deletion_restore_gate_changed'});
});
test('notification during state persistence rejects the write result; subsequent guarded reads suppress the stale data',async()=>{
 const h=await harness(),write=h.state.write;let inserted=false;
 h.state.write=async(name,...args)=>{if(!inserted){inserted=true;assert.equal((await invoke(h.receiver)).status,204);}return write(name,...args);};
 const value={offers:[offer('ebay_us','synthetic-target'),offer('mercari','synthetic-target')]};
 await assert.rejects(h.guard.write(stateKey(),value,'0'),{reason:'deletion_notification_fence_changed'});
 assert.deepEqual((await h.guard.read(stateKey())).value.offers,[value.offers[1]]);
 assert.deepEqual((await h.state.read(stateKey())).value,value,'cross-bucket writes are not claimed atomic; only their guarded result is rejected');
});
test('sensitive remove detects a notification arriving during its storage operation',async()=>{
 const h=await harness();await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');const row=await h.state.read(stateKey()),remove=h.state.remove;
 h.state.remove=async(...args)=>{assert.equal((await invoke(h.receiver)).status,204);return remove(...args);};
 await assert.rejects(h.guard.remove(stateKey(),row.generation),{reason:'deletion_notification_fence_changed'});assert.equal(await h.state.read(stateKey()),null);
});
test('verified non-eBay reads/writes/removal/private repair acquire no notification-fence dependency',async()=>{
 const h=await harness(),name=stateKey();const value={id:uuid,version:0,title:'New chat',createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true};
 const sealed=sealNonEbayState(name,value,KEY,{origin:'catalog',sources:['catalog']},null);assert.ok(sealed);await h.state.write(name,sealed,'0');
 const read=h.queue.read;let fenceReads=0;h.queue.read=async(key,...args)=>{if(key===FENCE){fenceReads++;throw Error('synthetic fence outage');}return read(key,...args);};
 assert.deepEqual((await h.guard.read(name)).value,sealed);let row=await h.state.read(name);
 await h.guard.write(name,{...value,version:1},row.generation,undefined,{origin:'catalog',sources:['catalog']});
 assert.equal((await h.guard.withdrawAuthority(name)).quarantined,false);row=await h.state.read(name);await h.guard.remove(name,row.generation);assert.equal(fenceReads,0);
});
test('worker recovery needs no next notification and preserves the abandoned receipt before reopening admission',async()=>{
 const h=await harness();await putFence(h.queue,writing());
 assert.deepEqual(await recoverExpiredFence({queue:h.queue,hashKey:KEY,now:()=>NOW+LEASE_MS+1}),{recovered:true});
 assert.equal(durableNames(h.queue).length,2);await readStableFence(h.queue,KEY);
 assert.deepEqual(await recoverExpiredFence({queue:h.queue,hashKey:KEY,now:()=>NOW+LEASE_MS+1}),{recovered:false});
});
test('worker repair never steals a live pending lease or initializes a missing fence',async()=>{
 const h=await harness();await putFence(h.queue,writing());const before=await h.queue.read(FENCE);
 await assert.rejects(recoverExpiredFence({queue:h.queue,hashKey:KEY,now:()=>NOW}),busy);assert.deepEqual(await h.queue.read(FENCE),before);
 await h.queue.remove(FENCE,before.generation);h.queue.operations.length=0;
 await assert.rejects(recoverExpiredFence({queue:h.queue,hashKey:KEY,now:()=>NOW}),{reason:'deletion_notification_fence_unavailable'});
 assert.equal(h.queue.operations.some(([op])=>op==='write'),false);
});
test('worker repair validates gate/key first and may persist receipts while restore traffic is closed',async()=>{
 for(const mode of ['open','closed','replay']){
  const h=await harness();await gate(h.queue,mode);await putFence(h.queue,writing());
  assert.equal((await recoverExpiredFence({queue:h.queue,hashKey:KEY,now:()=>NOW+LEASE_MS+1})).recovered,true);assert.equal(durableNames(h.queue).length,2);
 }
 const h=await harness();await putFence(h.queue,writing());h.queue.operations.length=0;
 await assert.rejects(recoverExpiredFence({queue:h.queue,hashKey:'different-synthetic-hmac-key-00000000',now:()=>NOW+LEASE_MS+1}));
 assert.equal(h.queue.operations.some(([op])=>op==='write'),false);
});
test('worker repair lost ownership cannot erase or overwrite the renewed pending receipt',async()=>{
 const h=await harness();await putFence(h.queue,writing());const read=h.queue.read,write=h.queue.write;let raced=false;
 h.queue.read=async(name,...args)=>{const row=await read(name,...args);if(!raced&&name.includes('/tasks/')){raced=true;const current=await read(FENCE);await write(FENCE,{...current.value,owner:'00000000-0000-4000-8000-000000000002',leaseUntil:NOW+2*LEASE_MS},current.generation);}return row;};
 await assert.rejects(recoverExpiredFence({queue:h.queue,hashKey:KEY,now:()=>NOW+LEASE_MS+1}),{code:'state_version_conflict'});
 assert.equal((await read(FENCE)).value.owner,'00000000-0000-4000-8000-000000000002');assert.deepEqual(durableNames(h.queue),[]);
});
async function workerService(){
 const queue=brandedMemory('synthetic-worker-fence-queue'),state=brandedMemory('pivota-prod-pot-beta-state-388293626878'),authority=brandedMemory('synthetic-worker-fence-authority');await gate(queue,'open');
 const witness=createDeletionAuthority({queue:queue.backend,authority:authority.backend,hashKey:KEY});await authority.write(HEAD,witness.stableValue(),'0');
 // Enroll only explicitly supplied signed-receipt fixtures. Actual service has
 // no genesis/enrollment fallback for tasks found solely in a restorable queue.
 async function enroll(job){
  const receipt={id:job.id,identitySchema:job.identitySchema,identityKeyId:job.identityKeyId,identities:[...job.identities].sort(),eventDate:job.eventDate,receivedAt:job.createdAt};
  await authority.write(RECEIPTS+job.id+'.json',{schema:RECEIPT_SCHEMA,receipt},'0');
  const rows=[...authority.map].filter(([n])=>n.startsWith(RECEIPTS)).map(([,r])=>{const {id,identitySchema,identityKeyId,identities}=r.value.receipt;return {id,identitySchema,identityKeyId,identities};});
  const next=proof(rows,KEY),head=await authority.read(HEAD);await authority.write(HEAD,witness.stableValue(next.count,next.digest),head.generation);
 }
 const events=[],file=path.resolve(__dirname,'../cloud/ebay-deletion/service.cjs'),module={exports:{}};
 const injected=name=>name==='../../src/lib/pokemon/googleObjectBackend.cjs'?{
  createGoogleObjectBackend:({bucket})=>bucket==='synthetic-worker-fence-queue'?queue.backend:bucket==='pivota-prod-pot-beta-state-388293626878'?state.backend:bucket==='synthetic-worker-fence-authority'?authority.backend:assert.fail('unexpected fixture bucket'),
 }:name.startsWith('.')?require(path.resolve(path.dirname(file),name)):require(name);
 // Execute the actual service source, substituting only already branded memory
 // storage handles. No port, provider, ADC or external HTTP operation is used.
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{require:injected,module,Date,process:{argv:['node',file,'--worker'],stderr:{write:s=>events.push(JSON.parse(s))}}},{filename:file});
 return {queue,state,authority,enroll,events,run:()=>module.exports.main({EBAY_DELETION_HASH_KEY:KEY,EBAY_DELETION_QUEUE_BUCKET:'synthetic-worker-fence-queue',EBAY_DELETION_AUTHORITY_BUCKET:'synthetic-worker-fence-authority',EBAY_DELETION_STATE_BUCKET:'pivota-prod-pot-beta-state-388293626878'})};
}
test('actual worker service repairs an expired receiver crash using only HMAC, then deletes scoped data and heartbeats',async()=>{
 const h=await workerService(),instant=Date.now(),expired=writing();expired.pending.receivedAt=instant-2*LEASE_MS;expired.leaseUntil=instant-1;
 await h.enroll({...expired.pending,createdAt:expired.pending.receivedAt});
 await putFence(h.queue,expired);await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target'),offer('mercari','synthetic-target')]},'0');
 await h.run();await readStableFence(h.queue.backend,KEY);
 assert.equal((await h.queue.read(WORKER_HEALTH_KEY)).value.status,'scan_completed');assert.equal((await h.state.read(stateKey())).value.offers[0].source,'mercari');
 assert.equal((await h.queue.read('ebay-deletion/v1/tasks/'+expired.pending.id+'.json')).value.status,'awaiting_review');
 assert.ok(h.events.some(x=>x.event==='ebay_deletion_worker_completed'));assert.equal(durableNames(h.queue).filter(n=>n.includes('/tombstones/')).length,1);
});
for(const failure of ['missing','live-lease','task-failure'])test('actual service '+failure+' fence blocks scanning and heartbeat without falsely completing',async()=>{
 const h=await workerService(),instant=Date.now();const value=writing();value.pending.receivedAt=instant-2*LEASE_MS;value.leaseUntil=failure==='live-lease'?instant+LEASE_MS:instant-1;
 await h.enroll({...value.pending,createdAt:value.pending.receivedAt});
 if(failure==='missing'){const row=await h.queue.read(FENCE);await h.queue.remove(FENCE,row.generation);}
 else await putFence(h.queue,value);
 if(failure==='task-failure'){const write=h.queue.write;h.queue.write=async(name,...args)=>{if(name.includes('/tasks/'))throw Error('synthetic task outage');return write(name,...args);};}
 h.queue.operations.length=0;await assert.rejects(h.run());
 assert.equal(await h.queue.read(WORKER_SCAN_KEY),null);assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);assert.ok(!h.events.some(x=>x.event==='ebay_deletion_worker_completed'));
 if(failure!=='missing')assert.equal((await h.queue.read(FENCE)).value.state,'writing');
});
test('actual service fences a restored valid task with a missing tombstone before erasure',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 await h.queue.write('ebay-deletion/v1/tasks/'+job.id+'.json',{...job,status:'pending',attempts:0,nextAt:0},'0');
 await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target'),offer('mercari','synthetic-target')]},'0');
 const before=await readStableFence(h.queue.backend,KEY);await h.run();const after=await readStableFence(h.queue.backend,KEY);
 assert.notEqual(after.generation,before.generation);assert.ok(await h.queue.read('ebay-deletion/v1/tombstones/'+job.id+'.json'));
 assert.deepEqual((await h.state.read(stateKey())).value.offers,[offer('mercari','synthetic-target')]);
 assert.equal((await h.queue.read('ebay-deletion/v1/tasks/'+job.id+'.json')).value.status,'awaiting_review');
});
for(const status of ['awaiting_review','processed_current_scope'])test('actual service repairs missing suppression and rescans a '+status+' task instead of skipping it',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 const task='ebay-deletion/v1/tasks/'+job.id+'.json',stone='ebay-deletion/v1/tombstones/'+job.id+'.json';
 const values={offers:[offer('ebay_us','synthetic-target'),offer('mercari','synthetic-target')]};
 await h.queue.write(task,{...job,status:'pending',attempts:0,nextAt:0},'0');await h.state.write(stateKey(),values,'0');
 await h.run();const first=await h.queue.read(task);assert.equal(first.value.status,'awaiting_review');
 if(status!==first.value.status)await h.queue.write(task,{...first.value,status},first.generation);
 const tomb=await h.queue.read(stone);await h.queue.remove(stone,tomb.generation);
 const old=await h.state.read(stateKey());await h.state.write(stateKey(),values,old.generation);
 const before=await readStableFence(h.queue.backend,KEY);h.events.length=0;await h.run();
 assert.ok(await h.queue.read(stone));assert.notEqual((await readStableFence(h.queue.backend,KEY)).generation,before.generation);
 assert.deepEqual((await h.state.read(stateKey())).value.offers,[values.offers[1]]);
 assert.equal((await h.queue.read(task)).value.status,'awaiting_review');
 assert.equal((await h.queue.read(task)).value.createdAt,job.createdAt);
 assert.ok(h.events.some(x=>x.event==='ebay_deletion_worker_completed'));
});
for(const status of ['awaiting_review','processed_current_scope'])test('actual service verifies intact '+status+' receipts without re-erasing or rewriting the task',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 const task='ebay-deletion/v1/tasks/'+job.id+'.json';await h.queue.write(task,{...job,status,attempts:2,nextAt:0},'0');await tombstone(h.queue.backend,job);
 await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');
 const originalTask=await h.queue.read(task),originalState=await h.state.read(stateKey()),fence=await readStableFence(h.queue.backend,KEY);
 h.queue.operations.length=0;await h.run();
 assert.deepEqual(await h.queue.read(task),originalTask);assert.deepEqual(await h.state.read(stateKey()),originalState);
 assert.deepEqual(await readStableFence(h.queue.backend,KEY),fence);
 assert.equal(h.queue.operations.some(([op,name])=>op==='write'&&name.includes('/state-progress/scoped/')),false);
});
for(const status of ['pending','working'])test('actual service repairs a deferred '+status+' receipt before respecting its retry or lease deadline',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 const task='ebay-deletion/v1/tasks/'+job.id+'.json',stone='ebay-deletion/v1/tombstones/'+job.id+'.json';
 await h.queue.write(task,{...job,status,attempts:2,nextAt:Date.now()+60000},'0');await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');
 const originalTask=await h.queue.read(task),originalState=await h.state.read(stateKey());h.queue.operations.length=0;await h.run();
 assert.ok(await h.queue.read(stone));assert.deepEqual(await h.queue.read(task),originalTask);assert.deepEqual(await h.state.read(stateKey()),originalState);
 assert.equal(h.queue.operations.some(([op,name])=>op==='write'&&name.includes('/state-progress/scoped/')),false);
 const guard=withDeletionGuard(h.state.backend,{queue:h.queue.backend,authority:h.authority.backend,hashKey:KEY});assert.deepEqual((await guard.read(stateKey())).value.offers,[]);
});
for(const status of ['awaiting_review','processed_current_scope','pending','working'])test('actual service failed '+status+' suppression repair stays retryable and cannot emit a healthy completion',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 const task='ebay-deletion/v1/tasks/'+job.id+'.json',stone='ebay-deletion/v1/tombstones/'+job.id+'.json';
 await h.queue.write(task,{...job,status,attempts:2,nextAt:status==='pending'?Date.now()+60000:0},'0');
 await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');const originalState=await h.state.read(stateKey());
 const write=h.queue.write;h.queue.write=async(name,...args)=>{if(name===stone)throw Error('synthetic suppression outage');return write(name,...args);};
 await assert.rejects(h.run(),/deletion_scan_failed/);const row=await h.queue.read(task);
 assert.equal(row.value.status,'pending');assert.equal(row.value.attempts,3);assert.ok(row.value.nextAt>Date.now());assert.equal(row.value.createdAt,job.createdAt);
 assert.deepEqual(await h.state.read(stateKey()),originalState);assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);
 assert.ok(h.events.some(x=>x.event==='ebay_deletion_retry'));assert.ok(!h.events.some(x=>x.event==='ebay_deletion_worker_completed'));
 assert.equal((await h.queue.read(FENCE)).value.state,'writing');
});
test('actual service receipt read failure preserves an active working lease and cannot heartbeat',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 const task='ebay-deletion/v1/tasks/'+job.id+'.json',stone='ebay-deletion/v1/tombstones/'+job.id+'.json';
 await h.queue.write(task,{...job,status:'working',owner:'00000000-0000-4000-8000-000000000002',attempts:2,nextAt:Date.now()+60000},'0');
 await tombstone(h.queue.backend,job);
 const original=await h.queue.read(task),read=h.queue.read;h.queue.read=async(name,...args)=>{if(name===stone)throw Error('synthetic receipt read outage');return read(name,...args);};
 h.queue.operations.length=0;await assert.rejects(h.run(),/deletion_scan_failed/);
 assert.deepEqual(await h.queue.read(task),original);assert.equal(h.queue.operations.some(([op,name])=>op==='write'&&name===task),false);
 assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);assert.ok(h.events.some(x=>x.event==='ebay_deletion_receipt_failed'));
 assert.ok(!h.events.some(x=>x.event==='ebay_deletion_worker_completed'));
});
test('a concurrent direct processor cannot revoke the active owner after a receipt verification failure',async()=>{
 const queue=memory(),job={...notification(body(),KEY),createdAt:NOW-1000};const task='ebay-deletion/v1/tasks/'+job.id+'.json';
 await queue.write(task,{...job,status:'pending',attempts:2,nextAt:0},'0');
 let entered,release;const started=new Promise(resolve=>{entered=resolve;}),blocked=new Promise(resolve=>{release=resolve;});
 const first=createWorker({backend:queue,hashKey:KEY,now:()=>NOW,erase:async()=>{entered();await blocked;return {reviewRequired:true};}});
 const active=first.process(task);await started;const owned=await queue.read(task);assert.equal(owned.value.status,'working');assert.ok(owned.value.owner);
 const alerts=[],second=createWorker({backend:queue,hashKey:KEY,now:()=>NOW,erase:async()=>assert.fail('second processor must not erase'),verifyReceipt:async()=>{throw Error('synthetic read failure');},alert:x=>alerts.push(x)});
 try{await assert.rejects(second.process(task),{code:'deletion_receipt_unavailable'});assert.deepEqual(await queue.read(task),owned);}
 finally{release();await active;}
 assert.equal((await queue.read(task)).value.status,'awaiting_review');assert.ok(alerts.some(x=>x.event==='ebay_deletion_receipt_failed'&&x.severity==='ERROR'));
});
test('an expired working lease still becomes a durable retry when receipt verification fails',async()=>{
 const queue=memory(),job={...notification(body(),KEY),createdAt:NOW-1000};const task='ebay-deletion/v1/tasks/'+job.id+'.json';
 await queue.write(task,{...job,status:'working',owner:'00000000-0000-4000-8000-000000000002',attempts:2,nextAt:NOW-1},'0');const owned=await queue.read(task);
 const worker=createWorker({backend:queue,hashKey:KEY,now:()=>NOW,erase:async()=>assert.fail('receipt failure must precede erasure'),verifyReceipt:async()=>{throw Error('synthetic read failure');}});
 await assert.rejects(worker.process(task),{code:'deletion_receipt_unavailable'});const retried=await queue.read(task);
 assert.notEqual(retried.generation,owned.generation);assert.equal(retried.value.status,'pending');assert.equal(retried.value.owner,undefined);assert.equal(retried.value.attempts,3);assert.ok(retried.value.nextAt>NOW);assert.equal(retried.value.createdAt,job.createdAt);
});
for(const status of ['awaiting_review','processed_current_scope'])test('actual service never upgrades malformed original metadata on a '+status+' task',async()=>{
 for(const change of [{createdAt:undefined},{eventDate:undefined},{id:'legacy-non-hashed-id'}]){
  const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000,...change};
  const task='ebay-deletion/v1/tasks/'+job.id+'.json';await h.queue.write(task,{...job,status,attempts:0,nextAt:0},'0');
  const before=await readStableFence(h.queue.backend,KEY);await assert.rejects(h.run(),/deletion_scan_failed/);
  assert.deepEqual(await readStableFence(h.queue.backend,KEY),before);assert.equal(durableNames(h.queue).some(n=>n.includes('/tombstones/')),false);
  const retry=await h.queue.read(task);assert.equal(retry.value.status,'pending');assert.equal(retry.value.attempts,1);
  assert.equal(retry.value.id,job.id);assert.equal(retry.value.eventDate,job.eventDate);assert.equal(retry.value.createdAt,job.createdAt);
  assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);assert.ok(!h.events.some(x=>x.event==='ebay_deletion_worker_completed'));
 }
});
test('actual service refuses a task path/notification mismatch before creating any new receipt',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 const wrong='ebay-deletion/v1/tasks/'+'0'.repeat(64)+'.json';assert.ok(!wrong.includes(job.id));
 await h.queue.write(wrong,{...job,status:'awaiting_review',attempts:0,nextAt:0},'0');
 const before=await readStableFence(h.queue.backend,KEY);await assert.rejects(h.run(),/deletion_scan_failed/);
 assert.deepEqual(await readStableFence(h.queue.backend,KEY),before);assert.equal(durableNames(h.queue).some(n=>n.includes('/tombstones/')),false);
 assert.equal(await h.queue.read('ebay-deletion/v1/tasks/'+job.id+'.json'),null);assert.equal((await h.queue.read(wrong)).value.status,'pending');
 assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);
});
test('actual service refuses a conflicting terminal tombstone instead of overwriting other identity data',async()=>{
 const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000};await h.enroll(job);
 const task='ebay-deletion/v1/tasks/'+job.id+'.json',stone='ebay-deletion/v1/tombstones/'+job.id+'.json';
 await h.queue.write(task,{...job,status:'awaiting_review',attempts:0,nextAt:0},'0');
 await tombstone(h.queue.backend,{...job,identities:['a'.repeat(64)]});const originalStone=await h.queue.read(stone),before=await readStableFence(h.queue.backend,KEY);
 await assert.rejects(h.run(),/deletion_scan_failed/);assert.deepEqual(await h.queue.read(stone),originalStone);
 assert.deepEqual(await readStableFence(h.queue.backend,KEY),before);assert.equal((await h.queue.read(task)).value.status,'pending');assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);
});
test('missing-tombstone worker repair during pagination invalidates sensitive reads',async()=>{
 const h=await harness(),job={...notification(body(),KEY),createdAt:NOW};await h.state.write(stateKey(),{offers:[offer('ebay_us','synthetic-target')]},'0');
 await h.queue.write('ebay-deletion/v1/tasks/'+job.id+'.json',{...job,status:'pending',attempts:0,nextAt:0},'0');
 const old='ebay-deletion/v1/tombstones/'+'f'.repeat(64)+'.json';await tombstone(h.queue,identityRecord(['a'.repeat(64)],'f'.repeat(64)));
 const list=h.queue.listPage;let repaired=false;h.queue.listPage=async(prefix,cursor,...args)=>{
  if(prefix!=='ebay-deletion/v1/tombstones/')return list(prefix,cursor,...args);
  if(!cursor)return {names:[old],cursor:'synthetic-page2'};
  if(!repaired){repaired=true;assert.deepEqual(await ensureFencedReceipt({queue:h.queue,hashKey:KEY,job,now:()=>NOW}),{recovered:true});}
  return {names:[],cursor:null};
 };
 await assert.rejects(h.guard.read(stateKey()),{reason:'deletion_notification_fence_changed'});
});
test('invalid legacy receipt metadata cannot create an unfenced tombstone and remains retryable in the real service',async()=>{
 for(const change of [{id:'legacy-task'}, {eventDate:undefined}, {createdAt:undefined}, {createdAt:false}, {createdAt:NaN}]){
  const h=await workerService(),job={...notification(body(),KEY),createdAt:Date.now()-1000,...change};
  await h.queue.write('ebay-deletion/v1/tasks/'+job.id+'.json',{...job,status:'pending',attempts:0,nextAt:0},'0');
  const before=await readStableFence(h.queue.backend,KEY);await assert.rejects(h.run(),/deletion_scan_failed/);assert.deepEqual(await readStableFence(h.queue.backend,KEY),before);
  const task=await h.queue.read('ebay-deletion/v1/tasks/'+job.id+'.json');assert.equal(task.value.status,'pending');assert.equal(task.value.attempts,1);
  assert.equal(durableNames(h.queue).some(n=>n.includes('/tombstones/')),false);assert.ok(h.events.some(x=>x.event==='ebay_deletion_retry'));
  assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);assert.ok(!h.events.some(x=>x.event==='ebay_deletion_worker_completed'));
 }
});
