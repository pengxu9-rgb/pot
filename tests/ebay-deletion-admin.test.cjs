'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {runAdmin,main,canonicalRequest,requestSha256,PROJECT,DATABASE,QUEUE,GATE,REQUEST_SCHEMA}=require('../cloud/ebay-deletion/admin.cjs');
const {identityKeyId}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {CONTROL,decodeFields,createFirestoreRestBackend}=require('../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const {firestoreMemory}=require('./helpers/ebay-firestore-memory.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {KEY}=require('./helpers/ebay-memory.cjs');
const KEY_ID=identityKeyId(KEY),base=action=>({schema:REQUEST_SCHEMA,action,projectId:PROJECT,database:DATABASE,queueBucket:QUEUE});
const bootstrap=()=>({...base('bootstrap_closed'),identityKeyId:KEY_ID,maintenanceConfirmed:true,noConcurrentWritersConfirmed:true});
const env=()=>({GOOGLE_CLOUD_PROJECT:PROJECT,EBAY_DELETION_AUTHORITY_DRIVER:'firestore',EBAY_DELETION_FIRESTORE_DATABASE:DATABASE,
 EBAY_DELETION_QUEUE_BUCKET:QUEUE,EBAY_DELETION_HASH_KEY:KEY,POKEMON_CREATOR_STATE_MAINTENANCE:'true'});
const gateValue=mode=>({schema:'pot.ebay-restore-gate.v2',identityKeyId:KEY_ID,mode});
async function harness({initialize=false,hook=async()=>{}}={}){
 const operations=[];
 const fs=firestoreMemory({initialize,now:Date.now,hook:async event=>{
  if(event.phase==='before'&&event.action==='commit')for(const w of event.body.writes)if(w.update.name.endsWith('/'+CONTROL))operations.push('fs:'+decodeFields(w.update.fields).mode);
  await hook(event);
 }});
 const queue=brandedMemory(QUEUE,{endpoint:'https://storage.googleapis.com'}),write=queue.write;
 queue.write=async(name,value,...args)=>{operations.push('gcs:'+value.mode);return write(name,value,...args);};
 const run=(request,options={})=>runAdmin({request,approvedRequestSha256:request.action==='inspect'?undefined:requestSha256(request),
  env:env(),ledger:fs.ledger,queue:queue.backend,...options});
 const transition=async(mode,quiescence=mode==='open')=>({...base('set_mode'),identityKeyId:KEY_ID,maintenanceConfirmed:true,
  expectedProof:await fs.ledger.healthProof(),expectedGateGeneration:(await queue.read(GATE)).generation,mode,externalQuiescenceConfirmed:quiescence});
 return {fs,queue,operations,run,transition};
}

test('canonical public request hash is deterministic and CLI accepts only those canonical bytes',async()=>{
 const request=bootstrap(),reverse=Object.fromEntries(Object.entries(request).reverse());assert.equal(canonicalRequest(request),canonicalRequest(reverse));assert.equal(requestSha256(request),requestSha256(reverse));
 assert.throws(()=>requestSha256({...request,extra:'private'}));assert.throws(()=>requestSha256({...request,maintenanceConfirmed:false}));
 const duplicate='{"action":"inspect",'+canonicalRequest(base('inspect')).slice(1);
 assert.equal((await main(['--request-json',duplicate],{})).code,'admin_request_invalid');
 assert.equal((await main(['--request-json',' '+canonicalRequest(base('inspect'))],{})).code,'admin_request_invalid');
 assert.equal((await main([],{})).code,'admin_request_invalid');
});

test('wrong approval, maintenance environment, key, project or resource is rejected before cloud reads/writes',async()=>{
 const h=await harness();
 for(const options of [{approvedRequestSha256:'0'.repeat(64)}, {env:{...env(),POKEMON_CREATOR_STATE_MAINTENANCE:undefined}},
  {env:{...env(),GOOGLE_CLOUD_PROJECT:'wrong'}},{env:{...env(),EBAY_DELETION_QUEUE_BUCKET:'wrong'}},
  {env:{...env(),EBAY_DELETION_HASH_KEY:'synthetic-other-key-for-rejected-admin'}}]){
  const result=await h.run(bootstrap(),options);assert.equal(result.ok,false);assert.equal(result.partial,false);
 }
 assert.deepEqual(h.fs.calls,[]);assert.deepEqual(h.queue.operations,[]);
 const result=await runAdmin({request:{...bootstrap(),database:'projects/pivota-prod/databases/price-cache'},env:env()});assert.equal(result.ok,false);
});

test('inspection of empty namespace is read-only and exposes only allowlisted hashed metadata',async()=>{
 const h=await harness(),result=await h.run(base('inspect'));
 assert.equal(result.ok,true);assert.equal(result.state.namespaceEmpty,true);assert.equal(result.state.firestore,null);assert.equal(result.state.gate,null);
 assert.equal(result.externalQuiescenceVerified,false);assert.equal(result.deletionComplete,false);assert.equal(result.emptinessCheckAtomic,false);
 assert.ok(!h.fs.calls.some(c=>c.action==='commit'));assert.ok(!h.queue.operations.some(([op])=>op==='write'));
 assert.ok(!JSON.stringify(result).includes(KEY));assert.deepEqual(h.fs.calls.filter(c=>c.action==='batchGet').flatMap(c=>c.body.documents),[DATABASE+'/documents/'+CONTROL]);
});

test('explicit empty bootstrap creates only CLOSED control and gate; exact repeat is idempotent',async()=>{
 const h=await harness(),first=await h.run(bootstrap());assert.equal(first.ok,true);assert.equal(first.changed,true);
 assert.deepEqual(h.operations,['gcs:closed','fs:closed']);assert.equal(h.fs.map.size,1);assert.equal(first.state.firestore.epoch,0);assert.equal(first.state.firestore.restoreEpoch,0);
 assert.equal(first.state.firestore.mode,'closed');assert.equal(first.state.gate.mode,'closed');assert.equal(first.externalQuiescenceVerified,false);
 h.operations.length=0;const next=await h.run(bootstrap());assert.equal(next.ok,true);assert.equal(next.changed,false);assert.deepEqual(h.operations,[]);
});

test('missing head with orphan collection, wrong key, open gate or non-genesis head never bootstraps',async()=>{
 const orphan=await harness();orphan.fs.put('unrelatedCollection/orphan',{safe:'metadata-only'});
 assert.equal((await orphan.run(bootstrap())).code,'admin_namespace_not_empty');assert.deepEqual(orphan.operations,[]);
 const wrong=await harness();wrong.fs.put(CONTROL,{...wrong.fs.ledger.bootstrapControlValue({mode:'closed'}),identityKeyId:'a'.repeat(64)});
 assert.equal((await wrong.run(bootstrap())).ok,false);assert.deepEqual(wrong.operations,[]);
 for(const partial of ['open-gate','non-genesis']){
  const h=await harness();
  if(partial==='open-gate')await h.queue.write(GATE,gateValue('open'),'0');
  else h.fs.put(CONTROL,{...h.fs.ledger.bootstrapControlValue({mode:'closed'}),epoch:1});
  h.operations.length=0;assert.equal((await h.run(bootstrap())).ok,false);assert.deepEqual(h.operations,[]);
 }
});

test('collection metadata accepts only canonical empty forms and rejects null, malformed or incomplete pages',async()=>{
 for(const [response,valid,empty] of [[{},true,true],[{collectionIds:[]},true,true],[{collectionIds:[],nextPageToken:''},true,true],
  [{collectionIds:['known']},true,false],[{collectionIds:null},false],[{nextPageToken:null},false],
  [{collectionIds:[],nextPageToken:'more'},false],[{collectionIds:['a','b']},false],[{unknown:[]},false],[{collectionIds:[7]},false]]){
  const calls=[];const backend=createFirestoreRestBackend({getToken:async()=>null,fetchImpl:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return new Response(JSON.stringify(response),{status:200});}});
  if(valid)assert.equal((await backend.namespaceEmpty()).empty,empty);else await assert.rejects(backend.namespaceEmpty());
  assert.equal(calls[0].url,'https://firestore.googleapis.com/v1/'+DATABASE+'/documents:listCollectionIds');assert.deepEqual(calls[0].body,{pageSize:1});
 }
});

test('gate creation failure leaves authority absent and a retry creates a closed pair',async()=>{
 const h=await harness(),write=h.queue.write;let fail=true;
 h.queue.write=async(...args)=>{if(fail)throw Error('synthetic provider private body');return write(...args);};
 const result=await h.run(bootstrap());assert.equal(result.ok,false);assert.equal(result.partial,true);assert.equal(h.fs.map.size,0);assert.equal(result.blockingObserved,true);
 assert.ok(!JSON.stringify(result).includes('provider private body'));fail=false;assert.equal((await h.run(bootstrap())).ok,true);
});

test('unknown gate acknowledgement reconciles its exact closed generation without overwriting it',async()=>{
 const h=await harness(),write=h.queue.write;let once=true;
 h.queue.write=async(...args)=>{const generation=await write(...args);if(once){once=false;throw Error('synthetic lost gate acknowledgement');}return generation;};
 assert.equal((await h.run(bootstrap())).ok,true);assert.deepEqual(h.operations,['gcs:closed','fs:closed']);
});

test('authority create failure leaves a closed gate and explicit retry is safe',async()=>{
 let fail=true;const h=await harness({hook:async({phase,action})=>{if(fail&&phase==='before'&&action==='commit')throw Error('synthetic failed control creation');}});
 const result=await h.run(bootstrap());assert.equal(result.ok,false);assert.equal(result.partial,true);assert.equal(result.state.gate.mode,'closed');assert.equal(h.fs.map.size,0);
 fail=false;assert.equal((await h.run(bootstrap())).ok,true);assert.equal(h.fs.map.get(CONTROL).value.mode,'closed');
});

test('unknown authority commit acknowledgement reconciles CLOSED genesis',async()=>{
 let once=true;const h=await harness({hook:async({phase,action})=>{if(once&&phase==='afterCommit'&&action==='commit'){once=false;throw Error('synthetic lost commit acknowledgement');}}});
 await h.queue.write(GATE,gateValue('closed'),'0');h.operations.length=0;
 const result=await h.run(bootstrap());assert.equal(result.ok,true);assert.equal(result.changed,true);assert.equal(h.fs.map.size,1);assert.equal(result.state.firestore.mode,'closed');
});

test('a concurrent gate generation update fails CAS without overwriting that newer gate',async()=>{
 const h=await harness();await h.run(bootstrap());const request=await h.transition('replay'),write=h.queue.write;let raced=false,newer;
 h.queue.write=async(name,value,...args)=>{if(!raced){raced=true;await write(name,gateValue('closed'),args[0]);newer=await h.queue.read(GATE);}return write(name,value,...args);};
 const result=await h.run(request);assert.equal(result.ok,false);assert.equal(result.code,'admin_gate_conflict');assert.equal(result.partial,true);
 assert.deepEqual(await h.queue.read(GATE),newer);assert.equal(h.fs.map.get(CONTROL).value.mode,'replay');
});

test('mode transitions require exact proof/generation and follow close-GCS-first, replay/open-FS-first ordering',async()=>{
 const h=await harness();await h.run(bootstrap());h.operations.length=0;
 const stale=await h.transition('replay');await h.queue.write(GATE,gateValue('closed'),stale.expectedGateGeneration);h.operations.length=0;
 assert.equal((await h.run(stale)).code,'admin_precondition_changed');assert.deepEqual(h.operations,[]);
 assert.equal((await h.run(await h.transition('replay'))).ok,true);assert.deepEqual(h.operations,['fs:replay','gcs:replay']);
 h.operations.length=0;assert.equal((await h.run(await h.transition('open'))).ok,true);assert.deepEqual(h.operations,['fs:open','gcs:open']);
 h.operations.length=0;assert.equal((await h.run(await h.transition('closed'))).ok,true);assert.deepEqual(h.operations,['gcs:closed','fs:closed']);
});

test('OPEN requires explicit human assertion and never certifies drain or deletion completion',async()=>{
 const h=await harness();await h.run(bootstrap());const request=await h.transition('open',false);
 assert.throws(()=>requestSha256(request),/admin_external_quiescence_required/);
 const result=await h.run({...request,externalQuiescenceConfirmed:true});assert.equal(result.ok,true);assert.equal(result.humanQuiescenceAsserted,true);
 assert.equal(result.externalQuiescenceVerified,false);assert.equal(result.deletionComplete,false);assert.equal(result.blockingObserved,false);
});

test('OPEN postcondition race closes only its own gate generation and authority restore epoch',async()=>{
 const h=await harness();await h.run(bootstrap());const request=await h.transition('open'),write=h.queue.write;let once=true;
 h.queue.write=async(name,value,...args)=>{const generation=await write(name,value,...args);if(once&&value.mode==='open'){once=false;const head=h.fs.map.get(CONTROL);h.fs.put(CONTROL,{...head.value,epoch:head.value.epoch+1});}return generation;};
 const result=await h.run(request);assert.equal(result.ok,false);assert.equal(result.partial,true);assert.equal(result.blockingObserved,true);
 assert.equal((await h.queue.read(GATE)).value.mode,'closed');assert.equal(h.fs.map.get(CONTROL).value.mode,'closed');assert.equal(h.fs.map.get(CONTROL).value.epoch,1);
});

test('indeterminate OPEN with unavailable compensation/inspection never labels stale closed metadata as blocked',async()=>{
 let unavailable=false;const h=await harness({hook:async()=>{if(unavailable)throw Error('synthetic metadata outage');}});
 await h.run(bootstrap());const request=await h.transition('open'),write=h.queue.write,read=h.queue.read;let opened=false;
 h.queue.write=async(name,value,...args)=>{if(opened)throw Error('synthetic closure outage');const generation=await write(name,value,...args);if(value.mode==='open'){opened=true;unavailable=true;}return generation;};
 h.queue.read=async(...args)=>{if(opened)throw Error('synthetic inspection outage');return read(...args);};
 const result=await h.run(request);assert.equal(result.ok,false);assert.equal(result.partial,true);assert.equal(result.stateObservedAfterAction,false);assert.equal(result.blockingObserved,false);
 assert.equal(h.fs.map.get(CONTROL).value.mode,'open');
});

test('no-op OPEN verification failure never closes a pre-existing authority/gate or invents mutation ownership',async()=>{
 let active=false,batches=0;
 const h=await harness({hook:async({phase,body,map,put})=>{
  if(active&&phase==='afterBatch'&&body.documents.some(name=>name.endsWith('/'+CONTROL))&&++batches===2){const row=map.get(CONTROL);put(CONTROL,{...row.value,epoch:row.value.epoch+1});}
 }});
 await h.run(bootstrap());await h.fs.ledger.setMode({expectedProof:await h.fs.ledger.healthProof(),mode:'open',maintenanceConfirmed:true});
 await h.queue.write(GATE,gateValue('open'),(await h.queue.read(GATE)).generation);
 const request=await h.transition('open');h.operations.length=0;active=true;
 const result=await h.run(request);assert.equal(result.ok,false);assert.equal(result.changed,false);assert.equal(result.partial,false);
 assert.deepEqual(h.operations,[]);assert.equal(h.fs.map.get(CONTROL).value.mode,'open');assert.equal((await h.queue.read(GATE)).value.mode,'open');
});

test('opening only GCS compensates its own gate without closing a pre-existing Firestore open epoch',async()=>{
 const h=await harness();await h.run(bootstrap());await h.fs.ledger.setMode({expectedProof:await h.fs.ledger.healthProof(),mode:'open',maintenanceConfirmed:true});
 const request=await h.transition('open'),write=h.queue.write;let once=true;
 h.queue.write=async(name,value,...args)=>{const generation=await write(name,value,...args);if(once&&value.mode==='open'){once=false;const row=h.fs.map.get(CONTROL);h.fs.put(CONTROL,{...row.value,epoch:row.value.epoch+1});}return generation;};
 h.operations.length=0;const result=await h.run(request);assert.equal(result.ok,false);assert.equal(result.partial,true);
 assert.deepEqual(h.operations,['gcs:open','gcs:closed']);assert.equal(h.fs.map.get(CONTROL).value.mode,'open');assert.equal((await h.queue.read(GATE)).value.mode,'closed');
});

test('CLI failures emit only fixed JSON metadata and a sanitized CRITICAL event',()=>{
 const file=path.resolve(__dirname,'../cloud/ebay-deletion/admin.cjs');
 const result=spawnSync(process.execPath,[file],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.equal(result.status,1);assert.equal(JSON.parse(result.stdout).code,'admin_request_invalid');
 const log=JSON.parse(result.stderr);assert.equal(log.event,'ebay_deletion_admin_failed');assert.equal(log.severity,'CRITICAL');
 assert.ok(!result.stderr.includes('stack'));assert.ok(!result.stdout.includes(KEY));
});
