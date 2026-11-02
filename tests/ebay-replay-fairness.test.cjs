'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,identityRecord}=require('./helpers/ebay-memory.cjs');
const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {replayTombstones,tombstone,GATE,REPLAY_SCAN_KEY,STATE_PROGRESS_ROOT}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const ROOT='ebay-deletion/v1/tombstones/',NOW=1900000000000;
async function setup(names,size=4){const queue=memory();await gate(queue,'replay');for(const id of names)await tombstone(queue,identityRecord([identityHash('synthetic-'+id,KEY)],id));
 queue.listPage=async(prefix,cursor)=>{const all=[...queue.map.keys()].filter(n=>n.startsWith(prefix)&&(!cursor||n>cursor)).sort(),names=all.slice(0,size);return {names,cursor:all.length>size?names.at(-1):null};};
 let time=NOW;const calls=[],erase=async job=>{calls.push(job.id);return {reviewRequired:true};};
 const run=options=>replayTombstones({queue,hashKey:KEY,maintenanceConfirmed:true,now:()=>time,erase,...options});
 return {queue,run,calls,setTime:n=>{time=n;},erase};
}
async function scan(h){return (await h.queue.read(REPLAY_SCAN_KEY)).value;}
test('three bounded fresh invocations advance past old prefix to a late tombstone, then verify without claiming deletion complete',async()=>{
 const h=await setup([...Array.from({length:8},(_,i)=>'a-'+i),'z-new']);let result;
 for(let i=0;i<3;i++){result=await h.run({maxTombstonesPerRun:3});assert.equal(result.complete,false);assert.equal(result.reviewRequired,true);}
 assert.deepEqual(h.calls,[...Array.from({length:8},(_,i)=>'a-'+i),'z-new']);assert.equal(result.continueRequired,true);
 for(let i=0;i<10&&!result.sweepCompleted;i++)result=await h.run({maxTombstonesPerRun:3});
 assert.equal(result.sweepCompleted,true);assert.equal(result.complete,false);assert.equal(result.quiescenceVerified,false);assert.equal(h.calls.length,9);assert.equal((await h.queue.read(GATE)).value.mode,'replay');
});
test('an unfinished per-job state scan holds the global index and resumes across new invocations',async()=>{
 const h=await setup(['a','b']);let attempts=0;const erased=[];
 const erase=async job=>{erased.push(job.id);if(job.id==='a'&&++attempts<3)return {reviewRequired:true,continueRequired:true};return {reviewRequired:true};};
 for(let i=0;i<2;i++){const result=await h.run({erase});assert.equal(result.continueRequired,true);assert.equal((await scan(h)).index,0);}
 let result;for(let i=0;i<5;i++){result=await h.run({erase});if(result.sweepCompleted)break;}
 assert.equal(result.sweepCompleted,true);assert.deepEqual(erased,['a','a','a','b']);
});
test('lost checkpoint response resumes its committed index after the global replay lease expires',async()=>{
 const h=await setup(['a','b','c']),write=h.queue.write;let failed=false;
 h.queue.write=async(name,value,...args)=>{const generation=await write(name,value,...args);if(name===REPLAY_SCAN_KEY&&value.phase==='apply'&&value.index===1&&!failed){failed=true;throw Error('synthetic lost response');}return generation;};
 await assert.rejects(h.run());assert.deepEqual(h.calls,['a']);const checkpoint=await scan(h);assert.equal(checkpoint.index,1);assert.notEqual(checkpoint.owner,null);
 await assert.rejects(h.run(),{code:'state_unavailable',reason:'deletion_replay_busy'});h.setTime(checkpoint.leaseUntil+1);
 for(let i=0;i<5;i++){if((await h.run()).sweepCompleted)break;}
 assert.deepEqual(h.calls,['a','b','c']);assert.equal((await scan(h)).owner,null);
});
test('rejected index persistence may repeat an idempotent job but cannot skip a later tombstone',async()=>{
 const h=await setup(['a','b']),write=h.queue.write;let failed=false;
 h.queue.write=async(name,value,...args)=>{if(name===REPLAY_SCAN_KEY&&value.phase==='apply'&&value.index===1&&!failed){failed=true;throw Error('synthetic unavailable checkpoint');}return write(name,value,...args);};
 await assert.rejects(h.run());assert.deepEqual(h.calls,['a']);
 for(let i=0;i<5;i++){if((await h.run()).sweepCompleted)break;}
 assert.deepEqual(h.calls,['a','a','b']);
});
test('a new restore gate epoch starts a new global sweep and cannot reuse the old prefix progress',async()=>{
 const h=await setup(['a','b','c']);await h.run({maxTombstonesPerRun:1});const old=await scan(h);assert.equal(old.index,1);
 await gate(h.queue,'closed');await gate(h.queue,'replay');await h.run({maxTombstonesPerRun:1});const fresh=await scan(h);
 assert.notEqual(fresh.sweepId,old.sweepId);assert.notEqual(fresh.gateGeneration,old.gateGeneration);assert.deepEqual(h.calls,['a','a']);
});
test('global replay metadata rejects corruption/key mismatch/unbounded snapshots before any erasure or write',async()=>{
 const bad=[v=>({...v,schema:'legacy'}),v=>({...v,identityKeyId:'0'.repeat(64)}),v=>({...v,gateGeneration:'bad'}),v=>({...v,extra:true}),
  v=>({...v,names:Array.from({length:201},(_,i)=>ROOT+'x'+i+'.json')}),v=>({...v,index:99}),v=>({...v,cursor:'bad\nmetadata'}),v=>({...v,owner:null,leaseUntil:1}),v=>({...v,names:['outside/tombstones/a.json']})];
 for(const corrupt of bad){const h=await setup(['a','b']);await h.run({maxTombstonesPerRun:1});const row=await h.queue.read(REPLAY_SCAN_KEY);await h.queue.write(REPLAY_SCAN_KEY,corrupt(row.value),row.generation);h.calls.length=0;h.queue.operations.length=0;
  await assert.rejects(h.run(),{code:'state_unavailable',reason:'deletion_replay_checkpoint_invalid'});assert.deepEqual(h.calls,[]);assert.ok(!h.queue.operations.some(([op])=>op==='write'));
 }
});
test('durable verification detects a tombstone removed after its apply page was passed',async()=>{
 const h=await setup(['a','b','z'],2);await h.run({maxTombstonesPerRun:3});assert.equal((await scan(h)).phase,'verify');
 const row=await h.queue.read(ROOT+'a.json');await h.queue.remove(ROOT+'a.json',row.generation);
 await assert.rejects(h.run(),{code:'state_unavailable',reason:'deletion_tombstone_disappeared'});assert.equal((await h.queue.read(GATE)).value.mode,'replay');
});
test('changed typed tombstone identities and corrupt immutable page manifests are never accepted',async()=>{
 for(const mode of ['identity','manifest']){
  const h=await setup(['a','b','z'],2);await h.run({maxTombstonesPerRun:3});const checkpoint=await scan(h);assert.equal(checkpoint.phase,'verify');
  if(mode==='identity'){const row=await h.queue.read(ROOT+'a.json');const changed=identityRecord([identityHash('different-synthetic-user',KEY)],'a');delete changed.id;await h.queue.write(ROOT+'a.json',changed,row.generation);}
  else{const name=STATE_PROGRESS_ROOT+'replay/pages/'+checkpoint.backendBinding+'/'+checkpoint.sweepId+'/0.json',row=await h.queue.read(name);await h.queue.write(name,{...row.value,identityKeyId:'0'.repeat(64)},row.generation);}
  await assert.rejects(h.run(),{code:'state_unavailable',reason:mode==='identity'?'deletion_tombstone_changed':'deletion_replay_manifest_invalid'});
 }
});
test('generation-CAS global lease admits only one concurrent replayer',async()=>{
 const h=await setup(['a']),startedPromise={};let release,entered;const held=new Promise(r=>release=r),started=new Promise(r=>entered=r);let calls=0;
 const first=h.run({erase:async()=>{calls++;entered();await held;return {reviewRequired:true};}});await started;
 await assert.rejects(h.run(),{code:'state_unavailable',reason:'deletion_replay_busy'});release();await first;assert.equal(calls,1);
});
test('closing the gate during a job prevents the next job from running',async()=>{
 const h=await setup(['a','b']);const calls=[];
 await assert.rejects(h.run({erase:async job=>{calls.push(job.id);await gate(h.queue,'closed');return {reviewRequired:true};}}),{code:'state_unavailable'});
 assert.deepEqual(calls,['a']);assert.equal((await scan(h)).owner,null);
});
test('new arrivals before the durable cursor are replayed on the next sweep; sweep completion never asserts quiescence',async()=>{
 const h=await setup(['b','c','z'],2);await h.run({maxTombstonesPerRun:1});await tombstone(h.queue,identityRecord([identityHash('new-synthetic-user',KEY)],'a-new'));
 let result;for(let i=0;i<15;i++){result=await h.run({maxTombstonesPerRun:2});if(result.sweepCompleted)break;}
 assert.equal(result.sweepCompleted,true);assert.equal(result.quiescenceVerified,false);assert.equal(result.complete,false);assert.ok(!h.calls.includes('a-new'));
 for(let i=0;i<15&&!h.calls.includes('a-new');i++)await h.run({maxTombstonesPerRun:2});assert.ok(h.calls.includes('a-new'));
});
test('provider page bounds, duplicate names and repeated cursors fail closed',async()=>{
 for(const kind of ['oversized','duplicate','cursor-loop']){
  const h=await setup(['a']);h.queue.listPage=async(_prefix,cursor)=>kind==='oversized'?{names:Array.from({length:201},(_,i)=>ROOT+'a'+i+'.json'),cursor:null}:kind==='duplicate'?{names:[ROOT+'a.json',ROOT+'a.json'],cursor:null}:{names:[],cursor:cursor||'repeat'};
  await assert.rejects(h.run(),{code:'state_unavailable',reason:'deletion_replay_page_invalid'});assert.deepEqual(h.calls,[]);
 }
});
test('deadline headroom yields durable continuation without beginning an erasure',async()=>{
 const h=await setup(['a']),result=await h.run({deadline:NOW+39000});assert.equal(result.continueRequired,true);assert.equal(result.complete,false);assert.deepEqual(h.calls,[]);assert.equal((await scan(h)).loaded,false);
});
