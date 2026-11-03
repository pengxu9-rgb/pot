'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey,offer,identityRecord}=require('./helpers/ebay-memory.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {getObjectBackendIdentity}=require('../src/lib/pokemon/googleObjectBackend.cjs');
const {createStateEraser,getStateEraserIdentity,stateProgressName,replayTombstones,REPLAY_SCAN_KEY,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const job=identityRecord([identityHash('synthetic-restore-target',KEY)],'restore-binding');
const original=()=>({version:1,notes:'Keep unrelated personal note',offers:[offer('ebay_us','synthetic-restore-target'),offer('ebay_us','other-seller'),offer('mercari','synthetic-restore-target')]});
async function seed(state,id){const name=stateKey('chats',undefined,id);await state.write(name,original(),'0');return name;}
const run=(queue,erase,extra={})=>replayTombstones({queue,erase,hashKey:KEY,maintenanceConfirmed:true,...extra});
async function sweep(queue,make){for(let i=0;i<20;i++){const result=await run(queue,make());assert.equal(result.complete,false);assert.equal(result.reviewRequired,true);if(result.sweepCompleted)return result;}throw Error('synthetic sweep did not finish');}
async function tomb(queue){const {tombstone}=require('../src/lib/pokemon/ebayDeletionStore.cjs');await tombstone(queue,job);}

test('factory backend namespaces isolate two restored state buckets sharing one queue and gate epoch',async()=>{
 const queue=brandedMemory('synthetic-restore-queue'),a=brandedMemory('synthetic-restore-state-a'),b=brandedMemory('synthetic-restore-state-b');
 await gate(queue,'replay');await tomb(queue.backend);const name=await seed(a);await seed(b);
 const makeA=()=>createStateEraser({queue:queue.backend,state:a.backend,hashKey:KEY});
 const makeB=()=>createStateEraser({queue:queue.backend,state:b.backend,hashKey:KEY});
 const first=await sweep(queue.backend,makeA),before=await a.read(name),second=await sweep(queue.backend,makeB);
 assert.notEqual(first.backendBinding,second.backendBinding);assert.equal(first.stableBackendBinding,true);assert.equal(second.stableBackendBinding,true);
 assert.deepEqual((await b.read(name)).value.offers,original().offers.slice(1));assert.deepEqual(await a.read(name),before);
 assert.notEqual(stateProgressName(makeA(),job.id),stateProgressName(makeB(),job.id));
 assert.equal((await queue.read(stateProgressName(makeA(),job.id))).value.completed,true);
 assert.equal((await queue.read(stateProgressName(makeB(),job.id))).value.completed,true);
});
test('a new global replay sweep re-erases resurrected data even when the restore gate generation is unchanged',async()=>{
 const queue=brandedMemory('synthetic-resurrection-queue'),state=brandedMemory('synthetic-resurrection-state');await gate(queue,'replay');await tomb(queue.backend);
 const name=await seed(state),epoch=(await queue.read(GATE)).generation,make=()=>createStateEraser({queue:queue.backend,state:state.backend,hashKey:KEY});
 const first=await sweep(queue.backend,make),clean=await state.read(name);await state.write(name,original(),clean.generation);
 const second=await sweep(queue.backend,make);assert.notEqual(second.sweepId,first.sweepId);assert.equal(second.gateGeneration,epoch);
 assert.deepEqual((await state.read(name)).value.offers,original().offers.slice(1));assert.equal((await queue.read(GATE)).generation,epoch);
 assert.equal(second.complete,false);assert.equal(second.quiescenceVerified,false);
});
test('direct replay without an explicit sweep identity fails before I/O instead of restarting bounded work forever',async()=>{
 const queue=brandedMemory('synthetic-explicit-sweep-queue'),state=brandedMemory('synthetic-explicit-sweep-state');await gate(queue,'replay');await seed(state);
 const erase=createStateEraser({queue:queue.backend,state:state.backend,hashKey:KEY});queue.operations.length=0;state.operations.length=0;
 for(const replaySweepId of [undefined,'bad'])await assert.rejects(erase(job,{replay:true,replaySweepId}),{code:'state_unavailable',reason:'deletion_replay_sweep_invalid'});
 assert.deepEqual(queue.operations,[]);assert.deepEqual(state.operations,[]);
});
test('fresh eraser instances resume one bounded factory-backed sweep without re-reading completed state pages',async()=>{
 const queue=brandedMemory('synthetic-resume-queue'),state=brandedMemory('synthetic-resume-state');await gate(queue,'replay');await tomb(queue.backend);
 const names=[];for(let i=1;i<=3;i++)names.push(await seed(state,'00000000-0000-4000-8000-'+String(i).padStart(12,'0')));
 const make=()=>createStateEraser({queue:queue.backend,state:state.backend,hashKey:KEY,maxObjectsPerRun:1});state.operations.length=0;
 const first=await run(queue.backend,make());assert.equal(first.continueRequired,true);const scan=(await queue.read(REPLAY_SCAN_KEY)).value;
 const second=await run(queue.backend,make());assert.equal(second.sweepId,scan.sweepId);assert.equal(second.continueRequired,true);
 const last=await sweep(queue.backend,make);assert.equal(last.sweepCompleted,true);
 assert.equal(state.operations.filter(([op])=>op==='read').length,3);for(const name of names)assert.deepEqual(state.map.get(name).value.offers,original().offers.slice(1));
});
test('unknown injected backends cannot spoof factory identities or reuse another instance checkpoint',async()=>{
 const queue=memory(),a=memory(),b=memory();await gate(queue,'replay');await tomb(queue);const name=await seed(a);await seed(b);
 const known=getObjectBackendIdentity(brandedMemory('synthetic-issued-state').backend);Object.assign(a,known);Object.assign(b,known);
 assert.equal(getObjectBackendIdentity(a),null);assert.equal(getObjectBackendIdentity(b),null);
 const eraseA=createStateEraser({queue,state:a,hashKey:KEY}),eraseB=createStateEraser({queue,state:b,hashKey:KEY});
 assert.equal(getStateEraserIdentity(eraseA).stable,false);assert.notEqual(getStateEraserIdentity(eraseA).backendBinding,getStateEraserIdentity(eraseB).backendBinding);
 await sweep(queue,()=>eraseA);await sweep(queue,()=>eraseB);assert.deepEqual((await b.read(name)).value.offers,original().offers.slice(1));
});
test('a branded eraser rejects a different actual queue before erasure and copied foreign progress fails closed',async()=>{
 const queue=brandedMemory('synthetic-bound-queue'),other=brandedMemory('synthetic-other-queue'),a=brandedMemory('synthetic-bound-a'),b=brandedMemory('synthetic-bound-b');
 await gate(queue,'replay');await gate(other,'replay');await tomb(queue.backend);const name=await seed(a);await seed(b);
 const eraseA=createStateEraser({queue:queue.backend,state:a.backend,hashKey:KEY}),eraseB=createStateEraser({queue:queue.backend,state:b.backend,hashKey:KEY});
 other.operations.length=0;a.operations.length=0;
 await assert.rejects(run(other.backend,eraseA),{code:'state_unavailable',reason:'deletion_replay_backend_mismatch'});assert.deepEqual(other.operations,[]);assert.deepEqual(a.operations,[]);
 await sweep(queue.backend,()=>eraseA);const foreign=await queue.read(stateProgressName(eraseA,job.id));await queue.write(stateProgressName(eraseB,job.id),foreign.value,'0');b.operations.length=0;
 await assert.rejects(run(queue.backend,eraseB),{code:'state_unavailable',reason:'deletion_state_progress_backend_mismatch'});
 assert.deepEqual(b.operations,[]);assert.deepEqual((await b.read(name)).value,original());
});
