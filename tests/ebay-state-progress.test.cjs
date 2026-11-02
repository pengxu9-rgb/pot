'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey,offer,identityRecord}=require('./helpers/ebay-memory.cjs');
const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {createStateEraser,stateProgressName,replayTombstones,STATE_PROGRESS_ROOT,GATE,tombstone}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const NOW=1900000000000,ids=[identityHash('target-seller',KEY)],job=identityRecord(ids,'state-progress');
const key=i=>stateKey('chats','a'.repeat(64),'00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0'));
const value=i=>({version:1,notes:'Keep personal note '+i,offers:[offer('ebay','target-seller'),offer('mercari','target-seller'),offer('ebay','other-seller')]});
async function setup(count=2,maxObjectsPerRun=50){
 const queue=memory(),state=memory();await gate(queue,'open');let time=NOW,pageCalls=0;
 for(let i=0;i<count;i++)await state.write(key(i),value(i),'0');
 state.operations.length=0;
 state.listPage=async(prefix,cursor)=>{pageCalls++;const names=[...state.map.keys()].filter(k=>k.startsWith(prefix)).sort(),index=Number(cursor||0);return {names:names.slice(index,index+200),cursor:index+200<names.length?String(index+200):null};};
 const make=()=>createStateEraser({queue,state,hashKey:KEY,now:()=>time,maxObjectsPerRun});
 return {queue,state,make,erase:make(),pages:()=>pageCalls,now:()=>time,setTime:n=>{time=n;}};
}
const progressKey=h=>stateProgressName(h.erase,job.id);
const progress=async h=>(await h.queue.read(progressKey(h))).value;
test('large state scans persist bounded page snapshots and resume across fresh eraser instances',async()=>{
 const h=await setup(121);const first=await h.erase(job);assert.equal(first.continueRequired,true);assert.equal(first.changed,50);
 let p=await progress(h);assert.equal(p.names.length,121);assert.equal(p.index,50);assert.equal(p.owner,null);assert.equal(p.completed,false);
 const second=await h.make()(job);assert.equal(second.continueRequired,true);assert.equal(second.changed,100);assert.equal((await progress(h)).index,100);
 const third=await h.make()(job);assert.equal(third.continueRequired,undefined);assert.equal(third.changed,121);assert.equal(third.reviewRequired,true);assert.equal(third.complete,undefined);
 assert.equal(h.pages(),1);p=await progress(h);assert.equal(p.completed,true);assert.deepEqual(p.names,[]);
 for(let i=0;i<121;i++){const got=h.state.map.get(key(i)).value;assert.deepEqual(got.offers,value(i).offers.slice(1));assert.equal(got.notes,value(i).notes);}
 assert.equal(h.state.operations.filter(([op])=>op==='read').length,121,'already processed snapshots are not reread during continuation');
});
test('a GCS page larger than one invocation is exhausted before advancing its cursor',async()=>{
 const h=await setup(250);let result;
 for(let i=0;i<5;i++){result=await h.make()(job);if(i<4)assert.equal(result.continueRequired,true);}
 assert.equal(result.continueRequired,undefined);assert.equal(result.scanned,250);assert.equal(h.pages(),2);
 assert.equal(h.state.operations.filter(([op])=>op==='read').length,250);
});
test('state CAS conflicts retain the failed object index and retry from its latest business data',async()=>{
 const h=await setup(2,1),write=h.state.write;let race=true;
 h.state.write=async(name,next,generation,deadline)=>{
  if(race){race=false;const row=await h.state.read(name);await write(name,{...row.value,version:9,notes:'concurrent business update',offers:[...row.value.offers,offer('shopify','new-seller')]},row.generation);}
  return write(name,next,generation,deadline);
 };
 await assert.rejects(h.erase(job),{code:'state_version_conflict'});assert.equal((await progress(h)).index,0);assert.equal((await progress(h)).owner,null);
 const result=await h.make()(job);assert.equal(result.continueRequired,true);const row=await h.state.read(key(0));assert.equal(row.value.version,10);assert.equal(row.value.notes,'concurrent business update');
 assert.deepEqual(row.value.offers,[...value(0).offers.slice(1),offer('shopify','new-seller')]);assert.equal((await progress(h)).index,1);
});
test('lost or rejected checkpoint acknowledgements never skip unprocessed state or undo acknowledged mutations',async()=>{
 for(const committed of [false,true]){
  const h=await setup(2,1),write=h.queue.write;let once=true;
  h.queue.write=async(name,next,generation,...args)=>{
   if(name===progressKey(h)&&next.index===1&&once){once=false;if(committed)await write(name,next,generation,...args);throw Error('synthetic checkpoint acknowledgement lost');}
   return write(name,next,generation,...args);
  };
  await assert.rejects(h.erase(job));assert.deepEqual(h.state.map.get(key(0)).value.offers,value(0).offers.slice(1));
  if(committed){await assert.rejects(h.make()(job),{code:'state_unavailable',reason:'deletion_state_progress_busy'});h.setTime(NOW+300001);}
  for(let i=0;i<3;i++){const result=await h.make()(job);if(!result.continueRequired)break;}
  assert.equal((await progress(h)).completed,true);assert.deepEqual(h.state.map.get(key(1)).value.offers,value(1).offers.slice(1));
  assert.equal(h.state.map.get(key(0)).value.version,2,'retry does not rewrite the already redacted object');
 }
});
test('progress records reject mismatched job/key identity, invalid cursor/index and unbounded or foreign snapshots before state I/O',async()=>{
 const corruptions=[p=>({...p,jobId:'another-job'}),p=>({...p,identitySchema:'legacy'}),p=>({...p,identityKeyId:'0'.repeat(64)}),
  p=>({...p,identities:[identityHash('another-user',KEY)]}),p=>({...p,names:[stateKey('chats','b'.repeat(64))+'invalid']}),
  p=>({...p,names:Array.from({length:201},(_,i)=>key(i))}),p=>({...p,index:999}),p=>({...p,cursor:'bad\nmetadata'}),p=>({...p,unexpected:'field'})];
 for(const corrupt of corruptions){
  const h=await setup(2,1);await h.erase(job);const name=progressKey(h),row=await h.queue.read(name);await h.queue.write(name,corrupt(row.value),row.generation);h.state.operations.length=0;
  await assert.rejects(h.make()(job),{code:'state_unavailable',reason:'deletion_state_progress_invalid'});assert.deepEqual(h.state.operations,[]);
 }
});
test('invalid job paths and oversized or repeated provider pages cannot touch business data',async()=>{
 const h=await setup(2);await assert.rejects(h.erase({...job,id:'../escape'}),{code:'state_unavailable'});assert.deepEqual(h.state.operations,[]);
 for(const mode of ['oversized','duplicate','cursor-loop']){
  const h=await setup(2);h.state.listPage=async(_prefix,cursor)=>mode==='oversized'?{names:Array.from({length:201},(_,i)=>key(i)),cursor:null}:mode==='duplicate'?{names:[key(0),key(0)],cursor:null}:{names:[],cursor:cursor||'repeat'};
  await assert.rejects(h.erase(job),{code:'state_unavailable',reason:'deletion_state_progress_page'});assert.deepEqual(h.state.operations,[]);
 }
});
test('replay resets a partially scanned ordinary job and a new restore epoch; same-epoch continuations do not starve other tombstones',async()=>{
 const h=await setup(3,1);await h.erase(job);let row=await h.state.read(key(0));await h.state.write(key(0),value(0),row.generation);
 const second=identityRecord([identityHash('other-seller',KEY)],'second-job');await tombstone(h.queue,second);
 for(let epoch=0;epoch<2;epoch++){
  if(epoch){const old=await h.state.read(key(0));await h.state.write(key(0),value(0),old.generation);}
  await gate(h.queue,'closed');await gate(h.queue,'replay');let completed=false,replayed=0;
  for(let run=0;run<10;run++){
   const result=await replayTombstones({queue:h.queue,erase:h.make(),hashKey:KEY,maintenanceConfirmed:true,now:h.now});
   assert.equal(result.complete,false);assert.equal(result.reviewRequired,true);assert.equal(result.quiescenceVerified,false);replayed+=result.replayed;if(result.sweepCompleted){assert.equal(replayed,2);completed=true;break;}
  }
  assert.equal(completed,true);assert.deepEqual(h.state.map.get(key(0)).value.offers,[value(0).offers[1]]);assert.equal((await h.queue.read(GATE)).value.mode,'replay');
 }
});
test('closed or changed restore gate leaves the failed object unadvanced and unchanged',async()=>{
 const h=await setup(2),read=h.state.read;h.state.read=async(name,...args)=>{const row=await read(name,...args);await gate(h.queue,'closed');return row;};
 await assert.rejects(h.erase(job),{code:'state_unavailable'});assert.equal((await progress(h)).index,0);assert.deepEqual(h.state.map.get(key(0)).value,value(0));
});
test('concurrent erasers acquire one generation-CAS progress lease before mutating state',async()=>{
 const h=await setup(2,1),read=h.queue.read;let arrivals=0,release;const barrier=new Promise(r=>{release=r;});
 h.queue.read=async(name,...args)=>{const row=await read(name,...args);if(name===progressKey(h)&&arrivals<2){arrivals++;if(arrivals===2)release();await barrier;}return row;};
 const results=await Promise.allSettled([h.erase(job),h.make()(job)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
 assert.equal(h.state.operations.filter(([op])=>op==='write').length,1);assert.equal((await progress(h)).index,1);
});
test('empty/ignored pages are bounded per invocation and continue from durable cursors',async()=>{
 const h=await setup(0);let pages=0;h.state.listPage=async(_prefix,cursor)=>{pages++;const n=Number(cursor||0);return {names:[],cursor:n<24?String(n+1):null};};
 const first=await h.erase(job);assert.equal(first.continueRequired,true);assert.equal(pages,10);
 const second=await h.make()(job);assert.equal(second.continueRequired,true);assert.equal(pages,20);
 const third=await h.make()(job);assert.equal(third.continueRequired,undefined);assert.equal(pages,25);assert.equal(third.scanned,0);assert.deepEqual(h.state.operations,[]);
});
test('deadline headroom checkpoints continuation and an overrun cannot mutate business state',async()=>{
 const h=await setup(2);assert.equal((await h.erase(job,{deadline:NOW+39000})).continueRequired,true);assert.equal(h.pages(),0);assert.deepEqual(h.state.operations,[]);
 const read=h.state.read;h.state.read=async(name,...args)=>{const row=await read(name,...args);h.setTime(NOW+200001);return row;};
 await assert.rejects(h.make()(job),{code:'state_unavailable',reason:'deletion_state_progress_deadline'});assert.deepEqual(h.state.map.get(key(0)).value,value(0));assert.equal((await progress(h)).index,0);
});
