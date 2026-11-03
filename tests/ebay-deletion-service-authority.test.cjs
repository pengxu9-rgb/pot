'use strict';
// Execute the real CLI source against branded, fully intercepted GCS fixtures.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {Readable}=require('node:stream'),{generateKeyPairSync,sign}=require('node:crypto');
const deletion=require('../src/lib/pokemon/ebayDeletion.cjs');
const {PATH,notification,WORKER_HEALTH_KEY,WORKER_SCAN_KEY,recordWorkerHeartbeat,workerHealth}=deletion;
const {GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {FENCE,stableFenceValue}=require('../src/lib/pokemon/ebayNotificationFence.cjs');
const {HEAD,RECEIPTS,createDeletionAuthority}=require('../src/lib/pokemon/ebayDeletionAuthority.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {KEY,gate,stateKey,offer,memory}=require('./helpers/ebay-memory.cjs');
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const raw=()=>Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{
  notificationId:'synthetic-actual-service-authority',eventDate:'2026-11-03T00:00:00Z',publishDate:'2026-11-03T00:00:01Z',
  publishAttemptCount:1,data:{userId:'synthetic-service-target'}}}));
const signature=body=>Buffer.from(JSON.stringify({kid:'synthetic-actual-service-ec',alg:'ecdsa',signature:sign('sha1',body,privateKey).toString('base64')})).toString('base64');
const mixed=()=>({offers:[offer('ebay_us','synthetic-service-target'),offer('mercari','synthetic-service-target')]});

async function harness(){
  const queue=brandedMemory('synthetic-actual-service-queue'),authority=brandedMemory('synthetic-actual-service-authority'),
    state=brandedMemory('pivota-prod-pot-beta-state-388293626878');
  await gate(queue,'open');
  const witness=createDeletionAuthority({queue:queue.backend,authority:authority.backend,hashKey:KEY});
  await authority.write(HEAD,witness.stableValue(),'0');
  const env={EBAY_DELETION_HASH_KEY:KEY,EBAY_DELETION_QUEUE_BUCKET:'synthetic-actual-service-queue',
    EBAY_DELETION_AUTHORITY_BUCKET:'synthetic-actual-service-authority',EBAY_DELETION_STATE_BUCKET:'pivota-prod-pot-beta-state-388293626878',
    EBAY_DELETION_ENDPOINT:'https://synthetic.example'+PATH,EBAY_DELETION_VERIFICATION_TOKEN:'synthetic-verification-token-00000000'};
  const file=path.resolve(__dirname,'../cloud/ebay-deletion/service.cjs'),events=[];let keyProviders=0,handler,heartbeatAdapter;
  async function run(mode='receiver',override={}){
    const module={exports:{}};
    const injected=name=>{
      if(name==='node:http')return {createServer:fn=>{handler=fn;return {listen(){},close(){}};}};
      if(name==='../../src/lib/pokemon/googleObjectBackend.cjs')return {createGoogleObjectBackend:({bucket})=>{
        if(bucket===env.EBAY_DELETION_QUEUE_BUCKET)return queue.backend;
        if(bucket===env.EBAY_DELETION_AUTHORITY_BUCKET)return authority.backend;
        if(bucket===env.EBAY_DELETION_STATE_BUCKET)return state.backend;
        assert.fail('unexpected synthetic bucket');
      }};
      if(name==='../../src/lib/pokemon/ebayDeletion.cjs')return {...deletion,
        createPublicKeyProvider:()=>{keyProviders++;return async()=>publicKey;},
        recordWorkerHeartbeat:(backend,...args)=>deletion.recordWorkerHeartbeat(heartbeatAdapter?heartbeatAdapter(backend):backend,...args)};
      return name.startsWith('.')?require(path.resolve(path.dirname(file),name)):require(name);
    };
    vm.runInNewContext(fs.readFileSync(file,'utf8'),{require:injected,module,Date,process:{
      argv:['node',file,...(mode==='worker'?['--worker']:mode==='replay'?['--replay-tombstones']:[])],
      stderr:{write:s=>events.push(JSON.parse(s))},on(){},
    }},{filename:file});
    await module.exports.main({...env,...override});
  }
  async function request(url=PATH,body=raw(),sig=signature(body)){
    const req=Readable.from([body]);Object.assign(req,{url,method:url==='/health/worker'?'GET':'POST',
      headers:{'content-type':'application/json','x-ebay-signature':sig},rawHeaders:['X-EBAY-SIGNATURE',sig]});
    const result={};await handler(req,{writeHead:status=>{result.status=status;},end:body=>{result.body=body;}});return result;
  }
  return {queue,authority,state,witness,env,events,run,request,keyProviders:()=>keyProviders,setHeartbeatAdapter:adapter=>{heartbeatAdapter=adapter;}};
}

test('actual receiver requires a distinct authority before starting and never silently creates its HEAD',async()=>{
  for(const bucket of [undefined,'','../escape','---','-synthetic','synthetic-','synthetic-actual-service-queue','pivota-prod-pot-beta-state-388293626878']){
    const h=await harness();await assert.rejects(h.run('receiver',{EBAY_DELETION_AUTHORITY_BUCKET:bucket}),{code:'deletion_configuration'});
    assert.equal(h.keyProviders(),0);
  }
  {const h=await harness();await assert.rejects(h.run('receiver',{EBAY_DELETION_STATE_BUCKET:h.env.EBAY_DELETION_AUTHORITY_BUCKET}),{code:'deletion_configuration'});}
  const h=await harness(),head=await h.authority.read(HEAD);await h.authority.remove(HEAD,head.generation);
  await h.run();assert.equal((await h.request()).status,503);assert.equal(await h.authority.read(HEAD),null);
});

test('actual signed CLI receiver commits independent ledger before ACK; invalid signatures make no authority writes',async()=>{
  const h=await harness();await h.run();h.authority.operations.length=0;h.queue.operations.length=0;
  assert.equal((await h.request(PATH,raw(),signature(Buffer.from('synthetic-wrong-body')))).status,412);
  assert.equal(h.authority.operations.length,0);assert.equal(h.queue.operations.length,0);
  assert.equal((await h.request()).status,204);
  const id=notification(raw(),KEY).id,head=await h.authority.read(HEAD);
  assert.equal(head.value.state,'stable');assert.equal(head.value.count,1);
  assert.ok(await h.authority.read(RECEIPTS+id+'.json'));assert.ok(await h.queue.read('ebay-deletion/v1/tombstones/'+id+'.json'));
  assert.equal((await h.request()).status,204);assert.equal((await h.authority.read(HEAD)).value.count,1);
});

test('actual worker produces proof-bound health only after full membership scan; health performs no tombstone or ledger scan',async()=>{
  const h=await harness();await h.run();assert.equal((await h.request('/health/worker')).status,503);
  await h.state.write(stateKey(),mixed(),'0');await h.request();const providers=h.keyProviders();
  await h.run('worker',{EBAY_NOTIFICATION_CLIENT_ID:undefined,EBAY_NOTIFICATION_CLIENT_SECRET:undefined});assert.equal(h.keyProviders(),providers);
  assert.deepEqual((await h.state.read(stateKey())).value.offers,[mixed().offers[1]]);
  const beat=await h.queue.read(WORKER_HEALTH_KEY);assert.equal(beat.value.schema,'pot.ebay-worker-health.v2');
  assert.equal(beat.value.proof.authorityGeneration,(await h.authority.read(HEAD)).generation);
  h.queue.operations.length=0;h.authority.operations.length=0;
  assert.equal((await h.request('/health/worker')).status,200);
  assert.ok(!h.queue.operations.some(([op])=>op==='listPage'));
  assert.ok(!h.authority.operations.some(([,name])=>name.startsWith(RECEIPTS)));
  const head=await h.authority.read(HEAD);await h.authority.write(HEAD,head.value,head.generation);
  assert.equal((await h.request('/health/worker')).status,503);
});

test('actual worker rejects whole-queue rollback with NEW generations and preserved authority instead of heartbeating an empty history',async()=>{
  const h=await harness(),original=[...h.queue.map].map(([n,r])=>[n,structuredClone(r.value)]);
  await h.run();await h.request();await h.run('worker');const preserved=await h.authority.read(HEAD);
  h.queue.map.clear();for(const [name,value] of original)await h.queue.write(name,value,'0');
  h.events.length=0;await assert.rejects(h.run('worker'),{reason:'deletion_authority_queue_mismatch'});
  assert.deepEqual(await h.authority.read(HEAD),preserved);assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);
  assert.ok(!h.events.some(e=>e.event==='ebay_deletion_worker_completed'));
  assert.equal((await h.request('/health/worker')).status,503);
});

test('authority changed during final queue controls cannot publish worker health or pass the health endpoint',async()=>{
  for(const mode of ['worker','health']){
    const h=await harness();await h.run();
    if(mode==='health')await h.run('worker');
    const beforeBeat=await h.queue.read(WORKER_HEALTH_KEY),read=h.queue.read;let gateReads=0,scanRead=false,changed=false;
    const list=h.queue.listPage;h.queue.listPage=async(prefix,...args)=>{const page=await list(prefix,...args);if(prefix==='ebay-deletion/v1/tombstones/')scanRead=true;return page;};
    h.queue.read=async(name,...args)=>{
      const row=await read(name,...args);
      if(name===GATE){gateReads++;if(!changed&&(mode==='health'?gateReads===2:scanRead)){
        changed=true;const head=await h.authority.read(HEAD);await h.authority.write(HEAD,head.value,head.generation);
      }}
      return row;
    };
    h.events.length=0;
    if(mode==='worker')await assert.rejects(h.run('worker'),{reason:'deletion_authority_changed'});
    else assert.equal((await h.request('/health/worker')).status,503);
    assert.equal(changed,true);assert.deepEqual(await h.queue.read(WORKER_HEALTH_KEY),beforeBeat);
    assert.ok(!h.events.some(e=>e.event==='ebay_deletion_worker_completed'));
  }
});

test('actual worker never enrolls a restored task that lacks an independent signed receipt',async()=>{
  const h=await harness(),job={...notification(raw(),KEY),createdAt:Date.now()-1000};
  await h.queue.write('ebay-deletion/v1/tasks/'+job.id+'.json',{...job,status:'pending',attempts:0,nextAt:0},'0');
  await h.state.write(stateKey(),mixed(),'0');const original=await h.state.read(stateKey());
  await assert.rejects(h.run('worker'),/deletion_scan_failed/);
  assert.deepEqual(await h.state.read(stateKey()),original);assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);
  assert.equal([...h.authority.map.keys()].filter(n=>n.startsWith(RECEIPTS)).length,0);
});

test('missing enrolled task with intact stone fails worker and cannot reuse a recent healthy beat, including invalidation write failure',async()=>{
  for(const failure of ['none','write-failure','lost-ack']){
    const h=await harness();await h.run();await h.state.write(stateKey(),mixed(),'0');await h.request();await h.run('worker');
    const head=await h.authority.read(HEAD),fence=await h.queue.read(FENCE),beat=await h.queue.read(WORKER_HEALTH_KEY);
    assert.equal((await h.request('/health/worker')).status,200);
    const id=notification(raw(),KEY).id,task='ebay-deletion/v1/tasks/'+id+'.json',row=await h.queue.read(task);
    await h.queue.remove(task,row.generation);const document=await h.state.read(stateKey());await h.state.write(stateKey(),mixed(),document.generation);
    const restored=await h.state.read(stateKey()),write=h.queue.write;
    h.queue.write=async(name,value,...rest)=>{
      if(name===WORKER_HEALTH_KEY&&value.status==='scan_failed'&&failure!=='none'){
        if(failure==='lost-ack')await write(name,value,...rest);
        throw Error('synthetic heartbeat marker failure');
      }
      return write(name,value,...rest);
    };
    h.events.length=0;await assert.rejects(h.run('worker'),{reason:'deletion_authority_queue_incomplete'});
    assert.deepEqual(await h.state.read(stateKey()),restored);assert.deepEqual(await h.authority.read(HEAD),head);assert.deepEqual(await h.queue.read(FENCE),fence);
    assert.ok(await h.queue.read('ebay-deletion/v1/tombstones/'+id+'.json'));
    assert.notEqual((await h.queue.read(WORKER_SCAN_KEY)).generation,beat.value.proof.workerScanGeneration);
    if(failure==='write-failure'){
      assert.deepEqual(await h.queue.read(WORKER_HEALTH_KEY),beat);
      assert.ok(h.events.some(e=>e.event==='ebay_deletion_worker_health_invalidation_failed'&&e.severity==='CRITICAL'));
    }else assert.equal((await h.queue.read(WORKER_HEALTH_KEY)).value.status,'scan_failed');
    assert.equal((await h.request('/health/worker')).status,503);
    assert.ok(!h.events.some(e=>e.event==='ebay_deletion_worker_completed'));
  }
});

test('failed worker heartbeat invalidation cannot overwrite a newer successful worker beat',async()=>{
  const h=await harness();await h.run();await h.state.write(stateKey(),mixed(),'0');await h.request();await h.run('worker');
  const id=notification(raw(),KEY).id,task='ebay-deletion/v1/tasks/'+id+'.json',original=await h.queue.read(task);await h.queue.remove(task,original.generation);
  const write=h.queue.write;let newer,entered=false;
  h.queue.write=async(name,value,...rest)=>{
    if(name===WORKER_HEALTH_KEY&&value.status==='scan_failed'&&!entered){
      entered=true;await write(task,original.value,'0');await h.run('worker');newer=await h.queue.read(WORKER_HEALTH_KEY);
    }
    return write(name,value,...rest);
  };
  await assert.rejects(h.run('worker'),{reason:'deletion_authority_queue_incomplete'});assert.equal(entered,true);
  assert.deepEqual(await h.queue.read(WORKER_HEALTH_KEY),newer);assert.equal(newer.value.status,'scan_completed');
  assert.equal((await h.request('/health/worker')).status,200);assert.equal((await h.queue.read(WORKER_SCAN_KEY)).value.owner,null);
});

test('busy worker scan preserves its active lease and old heartbeat while health refuses that active checkpoint',async()=>{
  const h=await harness();await h.run();await h.run('worker');
  const beat=await h.queue.read(WORKER_HEALTH_KEY),scan=await h.queue.read(WORKER_SCAN_KEY);
  await h.queue.write(WORKER_SCAN_KEY,{...scan.value,owner:'00000000-0000-4000-8000-000000000002',leaseUntil:Date.now()+60000},scan.generation);
  const active=await h.queue.read(WORKER_SCAN_KEY);h.events.length=0;await h.run('worker');
  assert.deepEqual(await h.queue.read(WORKER_SCAN_KEY),active);assert.deepEqual(await h.queue.read(WORKER_HEALTH_KEY),beat);
  assert.equal((await h.request('/health/worker')).status,503);assert.ok(h.events.some(e=>e.event==='ebay_deletion_worker_busy'));
  assert.ok(!h.events.some(e=>e.event==='ebay_deletion_worker_completed'));
});

test('older actual worker proof cannot overwrite a newer completed worker beat at candidate read or CAS retry',async()=>{
  for(const race of ['candidate-read','cas-retry']){
    const h=await harness();await h.run();await h.run('worker');h.events.length=0;
    let entered=false,newer;
    const newerWorker=async()=>{entered=true;await h.run('worker');newer=await h.queue.read(WORKER_HEALTH_KEY);};
    // Wrap only the actual heartbeat helper's logical storage calls. The
    // service authority/scan still use their real branded GCS fixture handles.
    h.setHeartbeatAdapter(backend=>({
      read:async(name,...rest)=>{if(race==='candidate-read'&&!entered)await newerWorker();return backend.read(name,...rest);},
      write:async(name,value,...rest)=>{if(race==='cas-retry'&&!entered)await newerWorker();return backend.write(name,value,...rest);},
    }));
    await assert.rejects(h.run('worker'),{code:'deletion_heartbeat_superseded'});assert.equal(entered,true);
    assert.deepEqual(await h.queue.read(WORKER_HEALTH_KEY),newer);assert.equal(newer.value.status,'scan_completed');
    assert.equal(newer.value.proof.workerScanGeneration,(await h.queue.read(WORKER_SCAN_KEY)).generation);
    assert.equal((await h.request('/health/worker')).status,200);
    assert.equal(h.events.filter(e=>e.event==='ebay_deletion_worker_completed').length,1);
  }
});

test('actual worker recovers an expired authority claim crash without another delivery or provider credentials',async()=>{
  const h=await harness(),oldNow=Date.now()-60000;
  const witness=createDeletionAuthority({queue:h.queue.backend,authority:h.authority.backend,hashKey:KEY,now:()=>oldNow});
  const write=h.authority.write;h.authority.write=async(name,...rest)=>{if(name.startsWith(RECEIPTS))throw Error('synthetic receipt crash');return write(name,...rest);};
  await assert.rejects(witness.accept(notification(raw(),KEY)));h.authority.write=write;
  assert.equal((await h.authority.read(HEAD)).value.state,'writing');await h.state.write(stateKey(),mixed(),'0');
  await h.run('worker');assert.equal(h.keyProviders(),0);
  assert.equal((await h.authority.read(HEAD)).value.state,'stable');assert.equal((await h.authority.read(HEAD)).value.count,1);
  assert.deepEqual((await h.state.read(stateKey())).value.offers,[mixed().offers[1]]);
  assert.equal((await h.queue.read(WORKER_HEALTH_KEY)).value.schema,'pot.ebay-worker-health.v2');
});

test('actual replay reconstructs only enrolled queue history before scoped replay, keeps gate closed and reports review',async()=>{
  const h=await harness();await h.run();await h.request();const original=await h.queue.read(GATE);
  h.queue.map.clear();await h.queue.write(GATE,{...original.value,mode:'replay'},'0');await h.queue.write(FENCE,stableFenceValue(KEY),'0');
  await h.state.write(stateKey(),mixed(),'0');
  await assert.rejects(h.run('replay'),{reason:'deletion_maintenance_required'});
  assert.equal([...h.queue.map.keys()].filter(n=>n.includes('/tombstones/')).length,0);
  await h.run('replay',{POKEMON_CREATOR_STATE_MAINTENANCE:'true'});
  assert.deepEqual((await h.state.read(stateKey())).value.offers,[mixed().offers[1]]);
  assert.equal((await h.queue.read(GATE)).value.mode,'replay');assert.equal(await h.queue.read(WORKER_HEALTH_KEY),null);
  const event=h.events.find(e=>e.event==='ebay_deletion_restore_replayed');assert.equal(event.complete,false);assert.equal(event.reviewRequired,true);assert.equal(event.status,'awaiting_review');
});

test('proof-aware heartbeat refuses legacy, changed/malformed proof, stale/future time and preserves generic fixture behavior',async()=>{
  const queue=memory(),proof={identityKeyId:'a'.repeat(64),queueBinding:'b'.repeat(64),authorityBinding:'c'.repeat(64),authorityGeneration:'1',fenceGeneration:'2',gateGeneration:'3',workerScanGeneration:'4'};
  await recordWorkerHeartbeat(queue,()=>1000);assert.equal(await workerHealth(queue,()=>1001),true);assert.equal(await workerHealth(queue,()=>1001,900000,{proof}),false);
  await recordWorkerHeartbeat(queue,()=>1000,{proof});assert.equal(await workerHealth(queue,()=>1001,900000,{proof}),true);
  for(const field of Object.keys(proof))assert.equal(await workerHealth(queue,()=>1001,900000,{proof:{...proof,[field]:field.endsWith('Generation')?'9':'f'.repeat(64)}}),false);
  assert.equal(await workerHealth(queue,()=>999,900000,{proof}),false);assert.equal(await workerHealth(queue,()=>901000,900000,{proof}),false);
  const before=await queue.read(WORKER_HEALTH_KEY);await assert.rejects(recordWorkerHeartbeat(queue,()=>1000,{proof:{...proof,extra:true}}),{code:'deletion_heartbeat_proof'});assert.deepEqual(await queue.read(WORKER_HEALTH_KEY),before);
  await assert.rejects(recordWorkerHeartbeat(queue,()=>1000,{proof,assertCurrent:true}),{code:'deletion_heartbeat_current_check'});
  assert.deepEqual(await queue.read(WORKER_HEALTH_KEY),before);
});
