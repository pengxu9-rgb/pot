'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createWorker,identityHash,identityKeyId,IDENTITY_SCHEMA,WORKER_SCAN_KEY,WORKER_HEALTH_KEY,STATE_PROGRESS_ROOT}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {memory,KEY}=require('./helpers/ebay-memory.cjs');
const ROOT='ebay-deletion/v1/tasks/';
const task=(id,status='pending')=>({id,identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(KEY),identities:[identityHash('synthetic-seller',KEY)],status,attempts:0,nextAt:0,createdAt:0});
function paged(size=4){const backend=memory();backend.listPage=async(prefix,cursor)=>{
 const all=[...backend.map.keys()].filter(n=>n.startsWith(prefix)&&(!cursor||n>cursor)).sort(),names=all.slice(0,size);
 return {names,cursor:all.length>size?names.at(-1):null};
};return backend;}
async function seed(backend,id,status){await backend.write(ROOT+id+'.json',task(id,status),'0');}
test('bounded runs durably advance through terminal history and reach pending work without duplicate terminal reads',async()=>{
 const backend=paged();for(let i=0;i<10;i++)await seed(backend,'a-'+i.toString().padStart(2,'0'),'awaiting_review');await seed(backend,'z-pending','pending');
 let erased=0;const worker=createWorker({backend,hashKey:KEY,now:()=>1000,maxTasksPerRun:2,erase:async()=>{erased++;return {reviewRequired:true};}});
 backend.operations.length=0;for(let i=0;i<15&&erased===0;i++){const result=await worker.run();assert.ok(result.visited<=2);}
 assert.equal(erased,1);assert.equal((await backend.read(ROOT+'z-pending.json')).value.status,'awaiting_review');
 for(let i=0;i<10;i++)assert.equal(backend.operations.filter(([op,key])=>op==='read'&&key===ROOT+'a-'+i.toString().padStart(2,'0')+'.json').length,1,'terminal row read once in this sweep');
});
test('checkpoint lost-response crash resumes persisted page/index after scan lease expiry',async()=>{
 const backend=paged();for(const id of ['a','b','c'])await seed(backend,id,'pending');
 const write=backend.write;let crashed=false,time=1000,erased=[];
 backend.write=async(key,value,...args)=>{const generation=await write(key,value,...args);if(key===WORKER_SCAN_KEY&&value.loaded&&value.index===2&&!crashed){crashed=true;throw Error('synthetic lost checkpoint response');}return generation;};
 const make=()=>createWorker({backend,hashKey:KEY,now:()=>time,erase:async job=>{erased.push(job.id);return {reviewRequired:true};}});
 await assert.rejects(make().run());assert.deepEqual(erased,['a','b']);const checkpoint=(await backend.read(WORKER_SCAN_KEY)).value;assert.equal(checkpoint.index,2);assert.notEqual(checkpoint.owner,null);
 time=checkpoint.leaseUntil+1;await make().run();assert.deepEqual(erased,['a','b','c']);
 assert.equal((await backend.read(WORKER_SCAN_KEY)).value.owner,null);
});
test('crash before checkpoint persistence re-reads completed task but never repeats its erasure',async()=>{
 const backend=paged();await seed(backend,'a','pending');await seed(backend,'b','pending');const write=backend.write;let failed=false,erased=[];
 backend.write=async(key,value,...args)=>{if(key===WORKER_SCAN_KEY&&value.loaded&&value.index===1&&!failed){failed=true;throw Error('synthetic checkpoint unavailable');}return write(key,value,...args);};
 const make=()=>createWorker({backend,hashKey:KEY,now:()=>1000,erase:async job=>{erased.push(job.id);return {reviewRequired:true};}});
 await assert.rejects(make().run());assert.deepEqual(erased,['a']);await make().run();assert.deepEqual(erased,['a','b']);
});
test('checkpoint CAS and lease admit one scanner while a second worker is active',async()=>{
 const backend=paged();await seed(backend,'a','pending');let release,entered,calls=0;
 const held=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 const make=()=>createWorker({backend,hashKey:KEY,now:()=>1000,erase:async()=>{calls++;entered();await held;return {reviewRequired:true};}});
 const first=make().run();await started;const second=await make().run();assert.equal(second.acquired,false);release();await first;
 assert.equal(calls,1);assert.equal((await backend.read(WORKER_SCAN_KEY)).value.owner,null);
});
test('simultaneous initial checkpoint claims use CAS and preserve the winner page state',async()=>{
 const backend=paged();await seed(backend,'a','pending');let erased=0;
 const make=()=>createWorker({backend,hashKey:KEY,now:()=>1000,erase:async()=>{erased++;return {reviewRequired:true};}});
 const results=await Promise.all([make().run(),make().run()]);assert.equal(results.filter(r=>r.acquired).length,1);assert.equal(erased,1);
});
test('a broken task handler/read does not pin the scan before later pending work',async()=>{
 const backend=paged();await seed(backend,'a-broken','pending');await seed(backend,'z-pending','pending');const read=backend.read,events=[];let erased=0;
 backend.read=async(key,...args)=>{if(key===ROOT+'a-broken.json')throw Error('synthetic broken row');return read(key,...args);};
 const result=await createWorker({backend,hashKey:KEY,now:()=>1000,alert:v=>events.push(v),erase:async()=>{erased++;return {reviewRequired:true};}}).run();
 assert.equal(result.failures,1);assert.equal(erased,1);assert.ok(events.some(v=>v.event==='ebay_deletion_scan_item_failed'&&v.severity==='ERROR'));
 assert.equal(backend.map.get(ROOT+'a-broken.json').value.status,'pending');
});
test('backoff skips remain durable and are revisited in a future sweep',async()=>{
 const backend=paged();await seed(backend,'a','pending');const row=await backend.read(ROOT+'a.json');await backend.write(ROOT+'a.json',{...row.value,nextAt:5000},row.generation);let time=1000,erased=0;
 const worker=createWorker({backend,hashKey:KEY,now:()=>time,erase:async()=>{erased++;return {reviewRequired:true};}});
 await worker.run();assert.equal(erased,0);time=6000;await worker.run();assert.equal(erased,1);
});
test('new arrivals before a saved continuation position are discovered by the next sweep',async()=>{
 const backend=paged(2);for(const id of ['a','b','c'])await seed(backend,id,'awaiting_review');await seed(backend,'z','pending');const erased=[];
 const worker=createWorker({backend,hashKey:KEY,now:()=>1000,maxTasksPerRun:1,erase:async job=>{erased.push(job.id);return {reviewRequired:true};}});
 await worker.run();await seed(backend,'0-new','pending');for(let i=0;i<20&&erased.length<2;i++)await worker.run();
 assert.deepEqual(erased.sort(),['0-new','z']);
});
test('scan and heartbeat metadata are never interpreted as deletion tasks',async()=>{
 const backend=paged();await backend.write(WORKER_HEALTH_KEY,{schema:'pot.ebay-worker-health.v1',completedAt:1000,status:'scan_completed'},'0');let erased=0;
 const worker=createWorker({backend,hashKey:KEY,now:()=>1000,erase:async()=>{erased++;return {};}});await worker.run();await worker.process(WORKER_SCAN_KEY);await worker.process(WORKER_HEALTH_KEY);
 assert.equal(erased,0);assert.equal((await backend.read(WORKER_HEALTH_KEY)).value.status,'scan_completed');assert.equal((await backend.read(WORKER_SCAN_KEY)).value.schema,'pot.ebay-worker-scan.v1');
});
test('malformed/legacy task stays retryable and does not block a following valid task',async()=>{
 const backend=paged();await backend.write(ROOT+'a-legacy.json',{id:'legacy',identities:[],status:'pending',attempts:0,nextAt:0,createdAt:0},'0');await seed(backend,'z-valid','pending');const erased=[],events=[];
 await createWorker({backend,hashKey:KEY,now:()=>1000,alert:v=>events.push(v),erase:async job=>{erased.push(job.id);return {reviewRequired:true};}}).run();
 assert.deepEqual(erased,['z-valid']);assert.equal((await backend.read(ROOT+'a-legacy.json')).value.status,'pending');assert.equal((await backend.read(ROOT+'a-legacy.json')).value.attempts,1);assert.ok(events.some(v=>v.event==='ebay_deletion_retry'));
});
test('per-erasure deadline is bounded by the whole run budget, below the Job hard limit',async()=>{
 const backend=paged();await seed(backend,'a','pending');const deadlines=[];
 await createWorker({backend,hashKey:KEY,now:()=>1000,runMs:200000,erase:async(_job,opts)=>{deadlines.push(opts.deadline);return {reviewRequired:true};}}).run();
 assert.equal(deadlines.length,1);assert.ok(deadlines[0]>1000&&deadlines[0]<201000);
});
test('missing or mismatched HMAC key cannot invoke real erasure',async()=>{
 for(const hashKey of [undefined,'different-synthetic-hmac-key-000000000']){
  const backend=paged();await seed(backend,'a','pending');let erased=0;
  await createWorker({backend,hashKey,now:()=>1000,erase:async()=>{erased++;return {};}}).run();
  assert.equal(erased,0);assert.equal((await backend.read(ROOT+'a.json')).value.status,'pending');
 }
});

test('bounded erasure continuation remains pending with unchanged attempts and resumes after process restart',async()=>{
 const backend=paged();await seed(backend,'a','pending');let time=1000,calls=0;const events=[];
 const old=await backend.read(ROOT+'a.json');await backend.write(ROOT+'a.json',{...old.value,attempts:4,processedAt:999},old.generation);
 const make=()=>createWorker({backend,hashKey:KEY,now:()=>time,alert:v=>events.push(v),erase:async()=>{calls++;return {reviewRequired:true,...(calls===1?{continueRequired:true}:{})};}});
 await make().run();const progress=(await backend.read(ROOT+'a.json')).value;
 assert.equal(progress.status,'pending');assert.equal(progress.nextAt,2000);assert.equal(progress.attempts,4);assert.equal(Object.hasOwn(progress,'owner'),false);assert.equal(Object.hasOwn(progress,'processedAt'),false);
 assert.equal(events.filter(v=>v.event==='ebay_deletion_review_required').length,0);assert.ok(events.some(v=>v.event==='ebay_deletion_progress'&&v.severity==='INFO'));
 await make().run();assert.equal(calls,1,'continuation delay is durable across a new worker instance');time=2001;
 await make().run();const final=(await backend.read(ROOT+'a.json')).value;assert.equal(calls,2);assert.equal(final.status,'awaiting_review');assert.equal(final.attempts,4);
 assert.ok(events.some(v=>v.event==='ebay_deletion_review_required'&&v.severity==='ERROR'));
});
test('the entire state-progress metadata prefix is excluded from snapshots and direct notification processing',async()=>{
 const backend=paged(2),names=[STATE_PROGRESS_ROOT+'job.json',STATE_PROGRESS_ROOT+'nested/job.json'];
 for(const name of names)await backend.write(name,{schema:'synthetic state checkpoint',index:3},'0');await seed(backend,'z-real','pending');let erased=0;
 const before=names.map(name=>structuredClone(backend.map.get(name))),worker=createWorker({backend,hashKey:KEY,now:()=>1000,erase:async()=>{erased++;return {reviewRequired:true};}});
 await worker.run();for(const name of names)await worker.process(name);assert.equal(erased,1);
 assert.deepEqual(names.map(name=>backend.map.get(name)),before);assert.ok(!(await backend.read(WORKER_SCAN_KEY)).value.names.some(name=>name.startsWith(STATE_PROGRESS_ROOT)));
});
test('worker restart resumes real bounded state erasure checkpoints until final review without treating them as tasks',async()=>{
 const {createStateEraser,stateProgressName,STATE_PROGRESS_ROOT:storeRoot}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
 const {gate,stateKey,offer,identityRecord}=require('./helpers/ebay-memory.cjs');assert.equal(storeRoot,STATE_PROGRESS_ROOT);
 const backend=paged(),state=memory();let time=1900000000000;await gate(backend,'open');
 const keys=Array.from({length:3},(_,i)=>stateKey('chats','a'.repeat(64),'00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0')));
 for(const key of keys)await state.write(key,{version:1,offers:[offer('ebay','synthetic-seller'),offer('mercari','synthetic-seller')]},'0');
 const name=ROOT+'z-real-job.json',job=identityRecord([identityHash('synthetic-seller',KEY)],'z-real-job');await backend.write(name,{...job,status:'pending',attempts:2,nextAt:0,createdAt:time},'0');state.operations.length=0;
 for(let i=0;i<3;i++){
  const erase=createStateEraser({queue:backend,state,hashKey:KEY,now:()=>time,maxObjectsPerRun:1});
  await createWorker({backend,hashKey:KEY,now:()=>time,erase}).run();const taskRecord=(await backend.read(name)).value;
  assert.equal(taskRecord.status,i<2?'pending':'awaiting_review');assert.equal(taskRecord.attempts,2);time+=1001;
 }
 for(const key of keys)assert.deepEqual(state.map.get(key).value.offers,[offer('mercari','synthetic-seller')]);
 assert.equal(state.operations.filter(([operation])=>operation==='read').length,3,'continuation does not rescan already processed objects');
 assert.equal((await backend.read(stateProgressName(createStateEraser({queue:backend,state,hashKey:KEY}),job.id))).value.completed,true);
});
