'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {firestoreMemory}=require('./helpers/ebay-firestore-memory.cjs');
const {KEY,gate,offer,stateKey}=require('./helpers/ebay-memory.cjs');
const {identityHash,identityKeyId,IDENTITY_SCHEMA}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {createFirestoreRestBackend,createFirestoreDeletion,getFirestoreDeletionIdentity,getFirestoreProgressIdentity,CONTROL,WORKER,RECEIPTS,IDENTITIES,JOBS,PROGRESS,SCHEMAS,encodeFields,decodeFields}=require('../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const NOW=1900000000000;
function event(n='one',user=n,username='alias-'+n){const identityHashes={userId:identityHash('synthetic-'+user,KEY,'userId'),username:identityHash('synthetic-'+username,KEY,'username')};return {id:createHash('sha256').update('synthetic-firestore-'+n).digest('hex'),identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(KEY),identities:Object.values(identityHashes).sort(),identityHashes,eventDate:'2026-11-04T00:00:00Z'};}
const typed=n=>Object.entries(n.identityHashes).map(([kind,hash])=>({kind,hash}));
test('fixed Firestore handle and ledger branding reject wrappers, alternate resources and missing control without auto-init',async()=>{
 const h=firestoreMemory({initialize:false});await assert.rejects(h.ledger.accept(event()),{reason:'firestore_control_unavailable'});assert.equal(h.map.size,0);
 assert.throws(()=>createFirestoreRestBackend({databaseId:'price-cache'}),{reason:'firestore_configuration'});assert.throws(()=>createFirestoreDeletion({backend:{...h.backend},hashKey:KEY}),{reason:'firestore_configuration'});
 assert.equal(getFirestoreDeletionIdentity({...h.ledger}),null);assert.equal(getFirestoreDeletionIdentity(h.ledger).resource,h.resource);
});
test('verified receipt, typed indices, pending job and epoch commit atomically before successful acceptance',async()=>{
 const h=firestoreMemory(),n=event();await h.ledger.accept(n);assert.equal(h.map.get(CONTROL).value.epoch,1);
 const commit=h.calls.find(c=>c.action==='commit');assert.equal(commit.body.writes.length,5);assert.ok(commit.body.writes.some(w=>w.update.name.endsWith('/'+RECEIPTS+n.id)));
 assert.equal(h.map.get(JOBS+n.id).value.status,'pending');assert.equal(h.map.get(JOBS+n.id).value.receivedAt,NOW);
 const found=await h.ledger.lookup(typed(n));assert.equal(found.matches.length,2);assert.equal(found.hasHistory,true);assert.equal(found.matches[0].userIdHash,n.identityHashes.userId);
 assert.ok(h.calls.every(c=>c.address.startsWith('https://firestore.googleapis.com/v1/projects/pivota-prod/databases/pot-ebay-deletion/documents:')));
 assert.equal(JSON.stringify([...h.map]).includes('synthetic-one'),false);assert.equal(h.transactions.size,0);
});
test('exact duplicate preserves original receipt and job; mismatch or missing durable job never re-enrolls',async()=>{
 const h=firestoreMemory(),n=event();await h.ledger.accept(n);const old=structuredClone([...h.map]);assert.equal((await h.ledger.accept(n)).duplicate,true);assert.deepEqual([...h.map],old);
 await assert.rejects(h.ledger.accept({...n,eventDate:'2026-11-05T00:00:00Z'}),{reason:'firestore_duplicate_conflict'});assert.deepEqual([...h.map],old);
 h.map.delete(JOBS+n.id);await assert.rejects(h.ledger.accept(n),{reason:'firestore_job_invalid'});assert.equal(h.map.get(CONTROL).value.epoch,1);assert.equal(h.map.has(JOBS+n.id),false);
});
test('untyped or ambiguous identity input cannot create a receipt',async()=>{
 for(const change of [n=>{delete n.identityHashes;return n;},n=>({...n,identityHashes:{username:n.identityHashes.username}}),n=>({...n,identityHashes:{...n.identityHashes,userId:'f'.repeat(64)}})]){
  const h=firestoreMemory();await assert.rejects(h.ledger.accept(change(event())));assert.equal(h.map.size,1);
 }
});
test('lost commit acknowledgement reconciles exactly once without lost task or duplicate epoch',async()=>{
 let failed=false;const h=firestoreMemory({hook:async({phase})=>{if(phase==='afterCommit'&&!failed){failed=true;throw Error('synthetic_lost_ack');}}});
 const result=await h.ledger.accept(event());assert.equal(result.accepted,true);assert.equal(result.duplicate,true);assert.equal(h.map.get(CONTROL).value.epoch,1);assert.equal([...h.map.keys()].filter(k=>k.startsWith(JOBS)).length,1);
});
test('claim, finish and heartbeat reconcile their own lost commit acknowledgements without overwriting others',async()=>{
 let armed=false;const h=firestoreMemory({hook:async({phase})=>{if(armed&&phase==='afterCommit'){armed=false;throw Error('synthetic_lost_ack');}}}),n=event();await h.ledger.accept(n);
 armed=true;const claim=await h.ledger.claim(n.id);assert.ok(claim);assert.equal(claim.updateTime,h.map.get(JOBS+n.id).updateTime);
 armed=true;assert.equal((await h.ledger.finish(claim,{outcome:'processed_current_scope'})).complete,false);
 const health=await h.ledger.health();armed=true;assert.equal((await h.ledger.recordHealth({proof:health.proof,observed:health.observed})).reconciled,true);assert.equal((await h.ledger.health()).ok,true);
});
test('a conflicting control transaction retries with a fresh snapshot and retains both signed receipts',async()=>{
 let armed=true;const h=firestoreMemory({serializeWrites:false,hook:async({phase,action})=>{if(armed&&phase==='before'&&action==='commit'){armed=false;await h.ledger.accept(event('concurrent'));}}});
 await h.ledger.accept(event());assert.equal(h.map.get(CONTROL).value.epoch,2);assert.equal([...h.map.keys()].filter(k=>k.startsWith(JOBS)).length,2);assert.equal(h.transactions.size,0);
});
test('failed atomic commit creates none of receipt, suppression records, job or epoch',async()=>{
 const h=firestoreMemory({hook:async({phase,action})=>{if(phase==='before'&&action==='commit')throw Error('synthetic_commit_failure');}});
 await assert.rejects(h.ledger.accept(event()));assert.equal(h.map.size,1);assert.equal(h.map.get(CONTROL).value.epoch,0);assert.equal(h.transactions.size,0);
});
test('a commit that crosses the caller deadline is never acknowledged, and the persisted receipt reconciles on redelivery',async()=>{
 let clock=NOW,armed=true;const h=firestoreMemory({now:()=>clock,hook:async({phase})=>{if(armed&&phase==='afterCommit'){armed=false;clock+=10;}}}),n=event();
 await assert.rejects(h.ledger.accept(n,{deadline:NOW+5}),{reason:'firestore_deadline'});assert.equal(h.map.get(CONTROL).value.epoch,1);assert.ok(h.map.has(JOBS+n.id));
 assert.equal((await h.ledger.accept(n,{deadline:NOW+100})).duplicate,true);assert.equal(h.map.get(CONTROL).value.epoch,1);
});
test('fixed REST timeout aborts an injected slow request without a successful partial result',async()=>{
 let active=0,aborted=0;const backend=createFirestoreRestBackend({ioMs:10,getToken:async()=>null,fetchImpl:async(_address,{signal})=>{
  active++;try{await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,1000);signal.addEventListener('abort',()=>{aborted++;clearTimeout(timer);reject(Error('synthetic_abort'));},{once:true});});return new Response('{}');}finally{active--;}
 }}),ledger=createFirestoreDeletion({backend,hashKey:KEY});
 await assert.rejects(ledger.control({deadline:Date.now()+100}),{reason:'firestore_deadline'});assert.equal(active,0);assert.equal(aborted,1);
});
test('read-only lookup stays at one transaction snapshot while a new notification commits',async()=>{
 let armed=false;const h=firestoreMemory({hook:async({phase,action,body})=>{if(armed&&phase==='before'&&action==='batchGet'&&body.documents.some(x=>x.includes(IDENTITIES))){armed=false;await h.ledger.accept(event());}}});
 armed=true;const before=await h.ledger.lookup(typed(event()));assert.equal(before.matches.length,0);assert.equal(before.hasHistory,false);assert.equal((await h.ledger.lookup(typed(event()))).matches.length,2);
 await assert.rejects(h.ledger.assertControl(before.proof),{reason:'firestore_control_changed'});
});
test('missing, duplicate or cross-resource batch results fail closed and release read transaction',async()=>{
 for(const mode of ['missing','duplicate','cross']){
  let armed=false;const h=firestoreMemory({hook:async({phase,result})=>{if(armed&&phase==='afterBatch'){armed=false;if(mode==='missing')return [];if(mode==='duplicate')return [...result,result[0]];return [{missing:'projects/other/databases/other/documents/'+CONTROL}];}}});
  armed=true;await assert.rejects(h.ledger.lookup(typed(event())));assert.equal(h.transactions.size,0);
 }
});
test('immutable userId lookup separates reused username aliases and verifies every index receipt',async()=>{
 const h=firestoreMemory(),old=event('old','old','reused'),other=event('other','other','reused');await h.ledger.accept(old);
 const result=await h.ledger.lookup(typed(other));assert.equal(result.matches.some(m=>m.kind==='userId'),false);assert.equal(result.matches[0].userIdHash,old.identityHashes.userId);
 await h.ledger.accept(other);assert.equal((await h.ledger.lookup([{kind:'userId',hash:other.identityHashes.userId}])).matches.length,1);
 const index=h.map.get(IDENTITIES+old.identityKeyId+'.userId.'+old.identityHashes.userId);h.put(IDENTITIES+old.identityKeyId+'.userId.'+old.identityHashes.userId,{...index.value,receiptId:'f'.repeat(64)});
 await assert.rejects(h.ledger.lookup(typed(old)),{reason:'firestore_receipt_invalid'});
});
test('durable pending query and lease CAS prevent concurrent ownership, retry early execution and false deletion completion',async()=>{
 let clock=NOW;const h=firestoreMemory({now:()=>clock}),n=event();await h.ledger.accept(n);assert.equal((await h.ledger.pending()).jobs.length,1);
 const claim=await h.ledger.claim(n.id);assert.ok(claim);assert.equal((await h.ledger.pending()).jobs.length,0);assert.equal(await h.ledger.claim(n.id),null);
 assert.equal((await h.ledger.finish(claim,{outcome:'retry'})).complete,false);assert.equal((await h.ledger.pending()).jobs.length,0);clock+=10000;
 const retry=await h.ledger.claim(n.id);assert.ok(retry);await assert.rejects(h.ledger.finish(claim,{outcome:'processed_current_scope'}),{reason:'firestore_lease_conflict'});
 const done=await h.ledger.finish(retry,{outcome:'awaiting_review',result:{scanned:1,changed:1,removed:1,unresolved:1}});assert.deepEqual(done,{status:'awaiting_review',currentScopeOnly:true,complete:false});assert.equal((await h.ledger.pending()).jobs.length,0);
});
test('expired lease becomes runnable and an old owner cannot finish a newly claimed job',async()=>{
 let clock=NOW;const h=firestoreMemory({now:()=>clock}),n=event();await h.ledger.accept(n);const a=await h.ledger.claim(n.id,{leaseMs:10000});clock+=10001;
 assert.equal((await h.ledger.pending()).jobs.length,1);const b=await h.ledger.claim(n.id);await assert.rejects(h.ledger.finish(a,{outcome:'processed_current_scope'}),{reason:'firestore_lease_conflict'});await h.ledger.finish(b,{outcome:'processed_current_scope'});
});
test('successful progress chunks keep attempts unchanged and resume after1s while actual retries back off',async()=>{
 let clock=NOW;const h=firestoreMemory({now:()=>clock}),n=event();await h.ledger.accept(n);
 for(let chunk=0;chunk<15;chunk++){
  const claimed=await h.ledger.claim(n.id);assert.ok(claimed);await h.ledger.finish(claimed,{outcome:'continue',result:{scanned:50,changed:1,removed:1,unresolved:0}});
  const job=h.map.get(JOBS+n.id).value;assert.equal(job.attempts,0);assert.equal(job.runnableAt,clock+1000);clock+=1000;
 }
 const failed=await h.ledger.claim(n.id);await h.ledger.finish(failed,{outcome:'retry'});assert.equal(h.map.get(JOBS+n.id).value.attempts,1);assert.equal(h.map.get(JOBS+n.id).value.runnableAt,clock+2000);
 await assert.rejects(h.ledger.finish(failed,{outcome:'continue'}),{reason:'firestore_lease_conflict'});
});
test('closed restore control blocks admission/worker claims but preserves reception and own-lease retry release',async()=>{
 const h=firestoreMemory(),n=event();await h.ledger.accept(n);const claim=await h.ledger.claim(n.id),head=h.map.get(CONTROL);h.put(CONTROL,{...head.value,mode:'closed'});
 await assert.rejects(h.ledger.lookup(typed(n)),{reason:'firestore_restore_blocked'});await assert.rejects(h.ledger.pending(),{reason:'firestore_restore_blocked'});await assert.rejects(h.ledger.claim(n.id),{reason:'firestore_restore_blocked'});
 await assert.rejects(h.ledger.finish(claim,{outcome:'processed_current_scope'}),{reason:'firestore_restore_blocked'});await h.ledger.finish(claim,{outcome:'retry'});await h.ledger.accept(event('new'));
 await assert.rejects(h.ledger.receiptsPage(),{reason:'firestore_maintenance_required'});assert.equal((await h.ledger.receiptsPage({maintenanceConfirmed:true})).items.length,2);
});
test('health success/failure compare the captured updateTime and cannot overwrite a newer outcome',async()=>{
 let clock=NOW;const h=firestoreMemory({now:()=>clock}),initial=await h.ledger.health();assert.equal(initial.ok,false);await h.ledger.recordHealth({proof:initial.proof,observed:initial.observed});assert.equal((await h.ledger.health()).ok,true);clock++;
 await assert.rejects(h.ledger.recordHealth({proof:initial.proof,observed:initial.observed}),{reason:'firestore_health_superseded'});
 const current=await h.ledger.health();await h.ledger.recordHealth({status:'scan_failed',observed:current.observed});assert.equal((await h.ledger.health()).ok,false);
 await assert.rejects(h.ledger.recordHealth({proof:current.proof,observed:current.observed}),{reason:'firestore_health_superseded'});clock++;assert.equal((await h.ledger.recordHealth({status:'scan_failed',observed:current.observed})).updated,false);
 const newer=await h.ledger.health();await h.ledger.accept(event());await assert.rejects(h.ledger.recordHealth({proof:newer.proof,observed:newer.observed}),{reason:'firestore_control_changed'});
});
test('fresh worker liveness survives durable notification arrivals but not a restore mode cycle',async()=>{
 const h=firestoreMemory(),initial=await h.ledger.health();await h.ledger.recordHealth({proof:initial.proof,observed:initial.observed});await h.ledger.accept(event());
 assert.equal((await h.ledger.health()).ok,true);assert.equal((await h.ledger.pending()).jobs.length,1);
 await assert.rejects(h.ledger.setMode({mode:'closed',expectedProof:await h.ledger.healthProof()}),{reason:'firestore_maintenance_required'});
 let changed=await h.ledger.setMode({mode:'closed',expectedProof:await h.ledger.healthProof(),maintenanceConfirmed:true});assert.equal(changed.proof.restoreEpoch,1);assert.equal((await h.ledger.health()).ok,false);
 changed=await h.ledger.setMode({mode:'open',expectedProof:changed.proof,maintenanceConfirmed:true});assert.equal(changed.proof.restoreEpoch,2);assert.equal((await h.ledger.health()).ok,false);
 const fresh=await h.ledger.health();await h.ledger.recordHealth({proof:fresh.proof,observed:fresh.observed});assert.equal((await h.ledger.health()).ok,true);
});
test('1500 concurrent synthetic deliveries persist every job without a lifetime record cap',async t=>{
 const h=firestoreMemory(),started=Date.now();await Promise.all(Array.from({length:1500},(_,n)=>h.ledger.accept(event('burst-'+n))));
 assert.equal(h.map.get(CONTROL).value.epoch,1500);assert.equal([...h.map.keys()].filter(k=>k.startsWith(JOBS)).length,1500);assert.equal((await h.ledger.pending({limit:100})).jobs.length,100);assert.equal(h.transactions.size,0);
 t.diagnostic(JSON.stringify({syntheticOnly:true,deliveries:1500,durationMs:Date.now()-started,realFirestoreThroughputVerified:false}));
});
test('10000 historical receipts leave candidate lookup at constant requested documents and no query/scan',async()=>{
 const h=firestoreMemory();for(let n=0;n<10000;n++){const e=event('history-'+n);h.put(RECEIPTS+e.id,{schema:SCHEMAS.receipt,identitySchema:IDENTITY_SCHEMA,identityKeyId:e.identityKeyId,storeBinding:h.ledger.binding,id:e.id,identityHashes:e.identityHashes,eventDate:e.eventDate,receivedAt:NOW,sequence:n+1});}h.put(CONTROL,{...h.map.get(CONTROL).value,epoch:10000});
 await h.ledger.accept(event());h.calls.length=0;const result=await h.ledger.lookup(typed(event()));assert.equal(result.matches.length,2);assert.equal(h.calls.filter(c=>c.action==='runQuery').length,0);
 assert.deepEqual(h.calls.filter(c=>c.action==='batchGet').map(c=>c.body.documents.length),[1,2,1]);assert.equal(h.calls.filter(c=>c.action==='commit').length,0);
});
test('maintenance replay pages the immutable receipt namespace without a total-history cap',async()=>{
 const h=firestoreMemory();for(let n=0;n<205;n++)await h.ledger.accept(event('replay-'+n));h.put(CONTROL,{...h.map.get(CONTROL).value,mode:'replay'});
 let cursor=0,total=0,hasMore;do{const page=await h.ledger.receiptsPage({cursor,limit:100,maintenanceConfirmed:true});total+=page.items.length;cursor=page.cursor;hasMore=page.hasMore;}while(hasMore);assert.equal(total,205);assert.equal(cursor,205);assert.equal(h.map.get(CONTROL).value.mode,'replay');
});
test('monotonic receipt pages retain a target while notification arrivals continue and reject a missing sequence',async()=>{
 const h=firestoreMemory();for(let n=0;n<5;n++)await h.ledger.accept(event('sequence-'+n));h.put(CONTROL,{...h.map.get(CONTROL).value,mode:'replay'});
 const first=await h.ledger.receiptsPage({limit:2,maintenanceConfirmed:true});assert.deepEqual(first.items.map(r=>r.sequence),[1,2]);assert.equal(first.targetEpoch,5);
 await h.ledger.accept(event('arrived-during-replay'));const second=await h.ledger.receiptsPage({cursor:first.cursor,targetEpoch:first.targetEpoch,limit:100,maintenanceConfirmed:true});assert.deepEqual(second.items.map(r=>r.sequence),[3,4,5]);assert.equal(second.hasMore,false);
 const delta=await h.ledger.receiptsPage({cursor:second.cursor,maintenanceConfirmed:true});assert.deepEqual(delta.items.map(r=>r.sequence),[6]);assert.equal(delta.cursor,6);
 h.map.delete(RECEIPTS+event('sequence-1').id);await assert.rejects(h.ledger.receiptsPage({maintenanceConfirmed:true}),{reason:'firestore_replay_sequence_gap'});
});
test('awaiting-review backlog stays indexed and visible without becoming runnable or being automatically cleared',async()=>{
 const h=firestoreMemory(),n=event();await h.ledger.accept(n);const claimed=await h.ledger.claim(n.id);await h.ledger.finish(claimed,{outcome:'awaiting_review'});
 h.calls.length=0;assert.equal((await h.ledger.pending()).jobs.length,0);assert.equal((await h.ledger.reviewBacklog()).jobs[0].id,n.id);assert.equal((await h.ledger.reviewBacklog()).jobs.length,1);
 const queries=h.calls.filter(c=>c.action==='runQuery');assert.ok(queries.some(c=>c.body.structuredQuery.where.fieldFilter.field.fieldPath==='reviewAt'));assert.equal(h.map.get(JOBS+n.id).value.status,'awaiting_review');
});
test('Firestore primitive codec is strict, preserves typed null, and accepts only safe integers',()=>{
 assert.deepEqual(decodeFields(encodeFields({s:'typed',n:1,b:false,x:null,map:{userId:'a'.repeat(64)}})),{s:'typed',n:1,b:false,x:null,map:{userId:'a'.repeat(64)}});
 assert.equal(decodeFields({x:{nullValue:'NULL_VALUE'}}).x,null);assert.throws(()=>decodeFields({x:{integerValue:'9007199254740992'}}));assert.throws(()=>decodeFields({x:{stringValue:'x',integerValue:'1'}}));
 assert.deepEqual(decodeFields({names:{arrayValue:{}},empty:{mapValue:{}}}),{names:[],empty:{}});assert.throws(()=>decodeFields({names:{arrayValue:{unknown:[]}}}));assert.throws(()=>decodeFields({empty:{mapValue:{unknown:{}}}}));
});
test('actual controller resumes50-object progress after canonical ProtoJSON omitted-empty fields across a fresh controller',async()=>{
 const canonical=v=>{if(Array.isArray(v))return v.map(canonical);if(!v||typeof v!=='object')return v;const out=Object.fromEntries(Object.entries(v).map(([k,x])=>[k,canonical(x)]));if(out.arrayValue&&Array.isArray(out.arrayValue.values)&&out.arrayValue.values.length===0)delete out.arrayValue.values;if(out.mapValue?.fields&&Object.keys(out.mapValue.fields).length===0)delete out.mapValue.fields;return out;};
 let clock=NOW;const h=firestoreMemory({now:()=>clock,hook:async({phase,result})=>phase==='afterBatch'?canonical(result):undefined}),q=brandedMemory('synthetic-canonical-progress'),state=brandedMemory('pivota-prod-pot-beta-state-388293626878');await gate(q,'open');
 for(let n=0;n<55;n++)await state.write(stateKey('chats','a'.repeat(64),'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0')),{offers:[offer('ebay_us','synthetic-one'),offer('mercari','synthetic-one')]},'0');
 await h.ledger.accept(event());const {createController}=require('../cloud/ebay-deletion/firestore-service.cjs');
 const make=()=>createController({ledger:h.ledger,queue:q.backend,state:state.backend,hashKey:KEY,now:()=>clock,emit:()=>{},maxObjectsPerRun:50});
 // A run keeps passing over one notice while it has time; spend the first run's time on the 50th object so it stops after one pass.
 const read=state.read;let reads=0;state.read=async key=>{if(key.startsWith('beta-v1/owners/')&&++reads===50)clock+=160000;return read(key);};
 await make().worker();state.read=read;assert.equal(reads,50);assert.equal((await h.ledger.pending()).jobs.length,0);clock+=10000;assert.equal((await h.ledger.pending()).jobs.length,1);await make().worker();
 assert.equal(h.map.get(JOBS+event().id).value.status,'awaiting_review');for(const row of state.map.values())assert.deepEqual(row.value.offers,[offer('mercari','synthetic-one')]);
 assert.equal(h.transactions.size,0);
});
test('Firestore progress ignores restored GCS cursors, resumes across equivalent factories and enforces updateTime CAS',async()=>{
 const h=firestoreMemory(),q=brandedMemory('synthetic-progress-queue'),name='ebay-deletion/v1/tasks/state-progress/firestore-replay.json';
 await h.ledger.accept(event('progress-one'));await h.ledger.accept(event('progress-two'));
 await q.write(name,{cursor:'f'.repeat(64),completed:true},'0');const adapter=h.ledger.progressBackend(q.backend);assert.equal(await adapter.read(name),null);
 const value={schema:'pot.ebay-firestore-replay.v1',identityKeyId:identityKeyId(KEY),storeBinding:h.ledger.binding,proof:await h.ledger.healthProof(),gateGeneration:'1',cursor:1,targetEpoch:2,sweepId:'12345678-1234-4123-8123-123456789abc'};
 const generation=await adapter.write(name,value,'0');const another=createFirestoreDeletion({backend:h.backend,hashKey:KEY,now:()=>NOW}).progressBackend(q.backend);
 assert.equal(getFirestoreProgressIdentity(adapter).identitySha256,getFirestoreProgressIdentity(another).identitySha256);assert.deepEqual(await another.read(name),{value,generation});
 await another.write(name,{...value,cursor:2},generation);await assert.rejects(adapter.write(name,value,generation),{code:'state_version_conflict'});
 assert.equal((await adapter.read(name)).value.cursor,2);assert.equal(getFirestoreProgressIdentity({...adapter}),null);
});
test('progress adapter rejects forged logical bindings, raw data and untrusted backend wrappers',async()=>{
 const h=firestoreMemory(),q=brandedMemory('synthetic-progress-queue'),name='ebay-deletion/v1/tasks/state-progress/firestore-replay.json',adapter=h.ledger.progressBackend(q.backend);
 assert.throws(()=>h.ledger.progressBackend({...q.backend}),{reason:'firestore_progress_backend_invalid'});await assert.rejects(adapter.write('beta-v1/owners/anything.json',{},'0'),{reason:'firestore_progress_path_invalid'});
 const value={schema:'pot.ebay-firestore-replay.v1',identityKeyId:identityKeyId(KEY),storeBinding:h.ledger.binding,proof:await h.ledger.healthProof(),gateGeneration:'1',cursor:0,targetEpoch:0,sweepId:'12345678-1234-4123-8123-123456789abc'};
 await assert.rejects(adapter.write(name,{...value,recordBody:{seller:'raw'}},'0'),{reason:'firestore_progress_value_invalid'});await assert.rejects(adapter.write(name,{...value,cursor:'../raw-user'},'0'),{reason:'firestore_progress_value_invalid'});
 await adapter.write(name,value,'0');const path=PROGRESS+createHash('sha256').update(name).digest('hex'),stored=h.map.get(path).value;h.put(path,{...stored,logicalName:name+'-other'});await assert.rejects(adapter.read(name),{reason:'firestore_progress_binding_invalid'});
});
test('progress tombstones require exact independent receipt membership and GATE remains a read-only GCS delegation',async()=>{
 const h=firestoreMemory(),q=brandedMemory('synthetic-progress-queue'),adapter=h.ledger.progressBackend(q.backend),n=event();await h.ledger.accept(n);
 const name='ebay-deletion/v1/tombstones/'+n.id+'.json',stone={identitySchema:n.identitySchema,identityKeyId:n.identityKeyId,identities:n.identities};await adapter.write(name,stone,'0');assert.deepEqual((await adapter.read(name)).value,stone);
 await assert.rejects(adapter.write('ebay-deletion/v1/tombstones/'+'f'.repeat(64)+'.json',stone,'0'),{reason:'firestore_receipt_invalid'});
 const gate='ebay-deletion/v1/control/restore-gate.json';await q.write(gate,{schema:'synthetic-gate'},'0');assert.deepEqual(await adapter.read(gate),await q.read(gate));await assert.rejects(adapter.write(gate,{},'0'),{reason:'firestore_progress_path_invalid'});assert.equal(typeof adapter.remove,'undefined');assert.equal(typeof adapter.listPage,'undefined');
});
