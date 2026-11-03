'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {readDeletionSnapshot}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {HEAD,RECEIPTS,READ_CONCURRENCY,boundedReads}=require('../src/lib/pokemon/ebayDeletionAuthority.cjs');
const {syntheticLatencyBackend}=require('./helpers/ebay-latency-backend.cjs');
const {KEY}=require('./helpers/ebay-memory.cjs');
async function admission(h,{readConcurrency=16,budgetMs=5000}={}){
 const started=Date.now(),deadline=started+budgetMs,before=await h.witness.readStable({deadline});
 const snapshot=await readDeletionSnapshot(h.queue,KEY,{deadline,readConcurrency});
 await h.witness.assertProof(snapshot.rows,before,{deadline});
 return {count:snapshot.rows.length,durationMs:Date.now()-started,httpLegs:h.stats.starts.length,peakConcurrentHttp:h.stats.peak,realGcsVerified:false};
}
test('100 records at 25ms per metadata/media leg fit a shared 5s budget with bounded full verification',async t=>{
 const h=syntheticLatencyBackend({count:100,latencyMs:25}),result=await admission(h);
 assert.equal(result.count,100);assert.equal(result.httpLegs,805);assert.ok(result.peakConcurrentHttp>1&&result.peakConcurrentHttp<=READ_CONCURRENCY);assert.equal(h.stats.active,0);
 assert.ok(result.durationMs<5000);t.diagnostic(JSON.stringify({profile:'synthetic-100-records-25ms-http-leg',...result}));
});
test('the same 25ms latency with sequential reads exhausts 5s before proving 25 records',async t=>{
 const h=syntheticLatencyBackend({count:25,latencyMs:25,readConcurrency:1}),started=Date.now();
 await assert.rejects(admission(h,{readConcurrency:1}),e=>e.code==='state_timeout'||e.code==='state_unavailable');
 assert.equal(h.stats.active,0);assert.equal(h.stats.peak,1);t.diagnostic(JSON.stringify({profile:'synthetic-sequential-25-records-25ms-http-leg',durationMs:Date.now()-started,denied:true,realGcsVerified:false}));
});
test('the 1000-record safety cap can be fully checked at low synthetic latency without skipping any ledger/task/stone',async t=>{
 const h=syntheticLatencyBackend({count:1000,latencyMs:2}),result=await admission(h);
 assert.equal(result.count,1000);assert.equal(result.httpLegs,8009);assert.ok(result.peakConcurrentHttp<=READ_CONCURRENCY);assert.equal(h.stats.active,0);
 assert.equal(h.stats.starts.filter(r=>r.name?.startsWith(RECEIPTS)&&r.media).length,1000);
 assert.equal(h.stats.starts.filter(r=>r.name?.startsWith('ebay-deletion/v1/tasks/')&&r.media).length,1000);
 t.diagnostic(JSON.stringify({profile:'synthetic-1000-records-2ms-http-leg',...result}));
});
test('a slower 1000-record profile denies at the shared deadline and leaves no background reads',async t=>{
 const h=syntheticLatencyBackend({count:1000,latencyMs:25}),started=Date.now();
 await assert.rejects(admission(h),e=>e.code==='state_timeout'||e.code==='state_unavailable');
 const durationMs=Date.now()-started;
 const calls=h.stats.starts.length;assert.equal(h.stats.active,0);assert.ok(h.stats.peak<=READ_CONCURRENCY);await delay(40);assert.equal(h.stats.starts.length,calls);
 t.diagnostic(JSON.stringify({profile:'synthetic-1000-records-25ms-http-leg',durationMs,denied:true,httpLegs:calls,peakConcurrentHttp:h.stats.peak,realGcsVerified:false}));
});
test('a parallel ledger failure drains admitted lanes and schedules no later task/stone reads',async()=>{
 let failedAt=null;const h=syntheticLatencyBackend({count:100,latencyMs:2,hook:({name,media,stats})=>{
  if(failedAt===null&&name?.startsWith(RECEIPTS)&&media){failedAt=stats.starts.length;throw Error('synthetic_receipt_read_failure');}
 }});
 await assert.rejects(admission(h));assert.notEqual(failedAt,null);assert.equal(h.stats.active,0);
 const count=h.stats.starts.length;await delay(10);assert.equal(h.stats.starts.length,count);
 assert.ok(h.stats.starts.slice(failedAt).every(r=>!r.name?.startsWith('ebay-deletion/v1/tasks/')));
});
test('parallel proof still rejects a HEAD change after a last matching task/stone observation',async()=>{
 let changed=false;const h=syntheticLatencyBackend({count:40,latencyMs:1,hook:({bucket,name,media,maps,put})=>{
  if(!changed&&name?.startsWith('ebay-deletion/v1/tasks/')&&media){changed=true;const head=maps.get(h.authorityBucket).get(HEAD);put(h.authorityBucket,HEAD,head.value);}
 }});
 await assert.rejects(admission(h),{reason:'deletion_authority_changed'});assert.equal(changed,true);assert.equal(h.stats.active,0);
});
test('parallel proof never accepts a partial tombstone page, missing task, or changed original receipt',async()=>{
 for(const corruption of ['missing-stone','missing-task','changed-receipt']){
  const h=syntheticLatencyBackend({count:32,latencyMs:1}),row=h.rows[10];
  if(corruption==='missing-stone')h.maps.get(h.queueBucket).delete('ebay-deletion/v1/tombstones/'+row.id+'.json');
  if(corruption==='missing-task')h.maps.get(h.queueBucket).delete('ebay-deletion/v1/tasks/'+row.id+'.json');
  if(corruption==='changed-receipt')h.maps.get(h.authorityBucket).get(RECEIPTS+row.id+'.json').value.receipt.identities=['f'.repeat(64)];
  await assert.rejects(admission(h));assert.equal(h.stats.active,0);
 }
});
test('parallel rows preserve input order and reject invalid or unbounded concurrency',async()=>{
 assert.deepEqual(await boundedReads([3,2,1],async n=>{await delay(n);return n;}),[3,2,1]);
 for(const readConcurrency of [0,17,Infinity,1.5,true]){
  assert.throws(()=>syntheticLatencyBackend({readConcurrency}),{reason:'deletion_authority_configuration'});
  await assert.rejects(readDeletionSnapshot({},KEY,{readConcurrency}),{reason:'deletion_guard_configuration'});
 }
});
