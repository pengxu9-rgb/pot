'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {KEY,gate}=require('./helpers/ebay-memory.cjs');
const {identityKeyId,identityHash,IDENTITY_SCHEMA}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {FENCE}=require('../src/lib/pokemon/ebayNotificationFence.cjs');
const {HEAD,RECEIPTS,HEAD_SCHEMA,RECEIPT_SCHEMA,LEASE_MS,ZERO,leafHash,proof,createDeletionAuthority}=require('../src/lib/pokemon/ebayDeletionAuthority.cjs');
const NOW=1900000000000,TASKS='ebay-deletion/v1/tasks/',STONES='ebay-deletion/v1/tombstones/';
const event=(id='A',user='synthetic-target')=>({id:createHash('sha256').update(id).digest('hex'),identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(KEY),identities:[identityHash(user,KEY,'userId')],eventDate:'2026-11-03T00:00:00Z'});
const rows=q=>[...q.map].filter(([n])=>n.startsWith(STONES)).map(([n,r])=>({id:n.slice(STONES.length,-5),...structuredClone(r.value)}));
async function harness(options={}){
 const q=brandedMemory('synthetic-queue'),a=brandedMemory('synthetic-authority');let clock=NOW;
 await gate(q,'open');
 const api=createDeletionAuthority({queue:q.backend,authority:a.backend,hashKey:KEY,now:()=>clock,...options});
 await a.write(HEAD,api.stableValue(),'0');
 return {q,a,api,tick:ms=>clock+=ms,clock:()=>clock};
}
async function change(store,key,fn){const r=await store.read(key);await store.write(key,fn(structuredClone(r.value)),r.generation);}
function failOnce(store,predicate,{after=false}={}){
 const write=store.write.bind(store);let armed=true;
 store.write=async(key,value,generation)=>{if(armed&&predicate(key,value)){armed=false;if(after)await write(key,value,generation);throw Error('synthetic storage failure');}return write(key,value,generation);};
 return ()=>{store.write=write;};
}

test('independent factory-bound authority is not silently initialized or copied',async()=>{
 const q=brandedMemory('synthetic-queue'),a=brandedMemory('synthetic-authority');await gate(q,'open');
 const api=createDeletionAuthority({queue:q.backend,authority:a.backend,hashKey:KEY});
 await assert.rejects(api.readStable(),{reason:'deletion_authority_unavailable'});assert.equal(a.map.size,0);
 assert.throws(()=>createDeletionAuthority({queue:q.backend,authority:{...a.backend},hashKey:KEY}),{reason:'deletion_authority_backend_invalid'});
 const alias=brandedMemory('synthetic-queue');assert.throws(()=>createDeletionAuthority({queue:q.backend,authority:alias.backend,hashKey:KEY}),{reason:'deletion_authority_backend_invalid'});
});
test('canonical leaf and XOR/count golden vector is stable across languages',()=>{
 const row={id:'a'.repeat(64),identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(KEY),identities:[identityHash('synthetic-user',KEY,'userId')]};
 assert.equal(leafHash(row.id,{identitySchema:row.identitySchema,identityKeyId:row.identityKeyId,identities:row.identities},KEY),'667c5abe2a7c8f3df9758ec8f703ae0c624902cc98447f501d6bfea25fc292f2');
 assert.deepEqual(proof([],KEY),{count:0,digest:ZERO});assert.equal(proof([row],KEY).count,1);
 assert.throws(()=>proof([row,row],KEY),{reason:'deletion_authority_proof_invalid'});
 const bad={...row,identities:['f'.repeat(64),'a'.repeat(64)]};assert.throws(()=>proof([bad],KEY),{reason:'deletion_authority_receipt_invalid'});
});
test('receipt ledger, queue tasks and tombstones persist before stable authority acknowledgement',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);
 const head=await h.api.readStable();assert.equal(head.value.count,1);assert.deepEqual({count:head.value.count,digest:head.value.digest},proof(rows(h.q),KEY));
 const receipt=(await h.a.read(RECEIPTS+n.id+'.json')).value;
 assert.equal(receipt.schema,RECEIPT_SCHEMA);assert.equal(receipt.receipt.receivedAt,NOW);assert.equal((await h.q.read(TASKS+n.id+'.json')).value.createdAt,NOW);
 await h.api.assertProof(rows(h.q),head);
 const generation=head.generation;await h.api.accept(n);assert.equal((await h.api.readStable()).generation,generation);assert.equal(h.a.map.size,2);
});
test('conflicting duplicate cannot poison a stable authority head',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);const before=await h.a.read(HEAD);
 await assert.rejects(h.api.accept({...n,eventDate:'2026-11-04T00:00:00Z'}),{reason:'deletion_authority_receipt_conflict'});
 assert.deepEqual(await h.a.read(HEAD),before);
});
test('legacy queue receipts cannot silently enroll into independent authority',async()=>{
 const h=await harness(),n=event();await h.q.write(STONES+n.id+'.json',{identitySchema:n.identitySchema,identityKeyId:n.identityKeyId,identities:n.identities},'0');
 const before=await h.a.read(HEAD);await assert.rejects(h.api.accept(n),{reason:'deletion_authority_legacy_receipt'});assert.deepEqual(await h.a.read(HEAD),before);
 await assert.rejects(h.api.ensureReceipt({...n,createdAt:NOW}),{reason:'deletion_authority_unenrolled_task'});assert.equal(h.a.map.size,1);
});
for(const [label,store,predicate] of [
 ['authority claim','a',(k,v)=>k===HEAD&&v.state==='writing'],
 ['immutable receipt','a',k=>k.startsWith(RECEIPTS)],
 ['queue task','q',k=>k.startsWith(TASKS)],
 ['queue stone','q',k=>k.startsWith(STONES)],
 ['queue stable fence','q',(k,v)=>k===FENCE&&v.state==='stable'],
 ['authority stable head','a',(k,v)=>k===HEAD&&v.state==='stable'],
])test('lost acknowledgement after '+label+' reconciles without double counting',async()=>{
 const h=await harness();failOnce(h[store],predicate,{after:true});await h.api.accept(event());
 assert.equal((await h.api.readStable()).value.count,1);assert.equal(rows(h.q).length,1);assert.equal(h.a.map.size,2);
});
for(const [label,store,predicate] of [
 ['immutable receipt','a',k=>k.startsWith(RECEIPTS)],
 ['queue task','q',k=>k.startsWith(TASKS)],
 ['queue stone','q',k=>k.startsWith(STONES)],
 ['queue stable fence','q',(k,v)=>k===FENCE&&v.state==='stable'],
 ['authority stable head','a',(k,v)=>k===HEAD&&v.state==='stable'],
])test('expired authority lease repairs crash before '+label+' without a new signed delivery',async()=>{
 const h=await harness();const clear=failOnce(h[store],predicate);await assert.rejects(h.api.accept(event()));clear();
 await assert.rejects(h.api.readStable(),{reason:'deletion_authority_busy'});await assert.rejects(h.api.recover(),{reason:'deletion_authority_busy'});
 h.tick(LEASE_MS+1);await h.api.recover();assert.equal((await h.api.readStable()).value.count,1);assert.equal(rows(h.q).length,1);
 await h.api.accept(event());assert.equal((await h.api.readStable()).value.count,1);
});
test('claim failure before any authority write does not append or persist a queue receipt',async()=>{
 const h=await harness();failOnce(h.a,(k,v)=>k===HEAD&&v.state==='writing');await assert.rejects(h.api.accept(event()));
 assert.equal((await h.api.readStable()).value.count,0);assert.equal(rows(h.q).length,0);assert.equal(h.a.map.size,1);
});
test('active pending authority cannot be stolen by same or different notifications',async()=>{
 const h=await harness();failOnce(h.a,k=>k.startsWith(RECEIPTS));await assert.rejects(h.api.accept(event()));const before=await h.a.read(HEAD);
 await assert.rejects(h.api.accept(event()),{reason:'deletion_authority_busy'});await assert.rejects(h.api.accept(event('B')),{reason:'deletion_authority_busy'});
 assert.deepEqual(await h.a.read(HEAD),before);
});
test('expired predecessor is completed before accepting a different new notification',async()=>{
 const h=await harness();failOnce(h.a,k=>k.startsWith(RECEIPTS));await assert.rejects(h.api.accept(event()));h.tick(LEASE_MS+1);
 await h.api.accept(event('B','synthetic-other'));assert.equal((await h.api.readStable()).value.count,2);assert.equal(rows(h.q).length,2);
});
test('stable authority safely repairs only enrolled expired queue fence receipts',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);const original=(await h.a.read(RECEIPTS+n.id+'.json')).value.receipt;
 await change(h.q,FENCE,v=>({...v,state:'writing',pending:original,owner:'12345678-1234-4123-8123-123456789abc',leaseUntil:NOW+LEASE_MS}));
 await assert.rejects(h.api.recover(),{reason:'deletion_authority_busy'});h.tick(LEASE_MS+1);
 assert.deepEqual(await h.api.recover(),{recovered:true});assert.equal((await h.api.readStable()).value.count,1);assert.equal((await h.q.read(FENCE)).value.state,'stable');
 assert.equal((await h.q.read(TASKS+n.id+'.json')).value.createdAt,NOW);
});
test('unenrolled or timestamp-altered queue pending cannot create tasks during recovery or new delivery',async()=>{
 for(const mode of ['unknown','altered-time']){
  const h=await harness();let pending={...event('untrusted'),receivedAt:NOW-LEASE_MS-1};
  if(mode==='altered-time'){
   const n=event();await h.api.accept(n);pending={...(await h.a.read(RECEIPTS+n.id+'.json')).value.receipt,receivedAt:NOW-LEASE_MS-1};
  }
  await change(h.q,FENCE,v=>({...v,state:'writing',pending,owner:'12345678-1234-4123-8123-123456789abc',leaseUntil:NOW-1}));
  const queueBefore=[...h.q.map];await assert.rejects(h.api.recover(),{reason:'deletion_authority_unenrolled_pending'});assert.deepEqual([...h.q.map],queueBefore);
  await assert.rejects(h.api.accept(event('new-verified','synthetic-other')),{reason:'deletion_authority_unenrolled_pending'});assert.deepEqual([...h.q.map],queueBefore);
  assert.equal(await h.q.read(TASKS+pending.id+'.json')===null,mode==='unknown');
  await assert.rejects(h.api.readStable(),{reason:'deletion_authority_busy'});
 }
});
test('new delivery can repair an enrolled expired queue predecessor without enrolling it twice',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);const original=(await h.a.read(RECEIPTS+n.id+'.json')).value.receipt;h.tick(LEASE_MS+1);
 await change(h.q,FENCE,v=>({...v,state:'writing',pending:original,owner:'12345678-1234-4123-8123-123456789abc',leaseUntil:NOW+LEASE_MS}));
 await h.api.accept(event('B','synthetic-other'));assert.equal((await h.api.readStable()).value.count,2);await h.api.assertProof(rows(h.q),await h.api.readStable());
});
test('terminal receipt remains intact; missing stone repairs without changing a live task lease',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);const taskName=TASKS+n.id+'.json';
 await change(h.q,taskName,v=>({...v,status:'working',owner:'synthetic-active-owner',nextAt:NOW+200000}));
 const task=await h.q.read(taskName),head=await h.api.readStable();assert.deepEqual(await h.api.ensureReceipt(task.value),{recovered:false});assert.equal((await h.api.readStable()).generation,head.generation);
 const stone=await h.q.read(STONES+n.id+'.json');await h.q.remove(STONES+n.id+'.json',stone.generation);
 h.tick(100);assert.deepEqual(await h.api.ensureReceipt(task.value),{recovered:true});assert.deepEqual(await h.q.read(taskName),task);assert.equal((await h.api.readStable()).value.count,1);
});
test('missing or changed original receipt metadata never upgrades an untrusted task',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);const task=(await h.q.read(TASKS+n.id+'.json')).value,before=await h.a.read(HEAD);
 for(const change of [v=>{delete v.createdAt;return v;},v=>({...v,createdAt:NOW+1}),v=>({...v,eventDate:'2026-11-05T00:00:00Z'})])await assert.rejects(h.api.ensureReceipt(change(structuredClone(task))));
 assert.deepEqual(await h.a.read(HEAD),before);
});
test('whole queue values rollback under NEW generations fails authority proof',async()=>{
 const h=await harness(),initial=[...h.q.map].map(([n,r])=>[n,structuredClone(r.value)]);await h.api.accept(event());const before=await h.api.readStable();await h.api.assertProof(rows(h.q),before);
 h.q.map.clear();for(const [n,v] of initial)await h.q.write(n,v,'0');
 assert.equal(rows(h.q).length,0);await assert.rejects(h.api.assertProof(rows(h.q),await h.api.readStable()),{reason:'deletion_authority_queue_mismatch'});
 assert.equal((await h.api.readStable()).generation,before.generation);
});
test('intact authority and suppression stone cannot hide a missing durable erasure task',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);const before=await h.api.readStable(),queueRows=rows(h.q),task=await h.q.read(TASKS+n.id+'.json');
 await h.q.remove(TASKS+n.id+'.json',task.generation);assert.deepEqual(proof(rows(h.q),KEY),proof(queueRows,KEY));
 await assert.rejects(h.api.assertProof(rows(h.q),before),{reason:'deletion_authority_queue_incomplete'});
 assert.equal(await h.q.read(TASKS+n.id+'.json'),null);assert.deepEqual(await h.api.readStable(),before);
 await gate(h.q,'closed');await h.api.restoreQueue({maintenanceConfirmed:true});
 assert.equal((await h.q.read(TASKS+n.id+'.json')).value.createdAt,NOW);await h.api.assertProof(rows(h.q),await h.api.readStable());
});
test('closed maintenance rebuilds missing queue receipts from complete immutable ledger and never reopens',async()=>{
 const h=await harness(),n=event();await h.api.accept(n);h.q.map.clear();await gate(h.q,'open');
 await assert.rejects(h.api.restoreQueue({maintenanceConfirmed:false}),{reason:'deletion_maintenance_required'});
 await assert.rejects(h.api.restoreQueue({maintenanceConfirmed:true}),{reason:'deletion_restore_blocked'});
 await gate(h.q,'closed');const oldGate=await h.q.read(GATE);h.tick(1000);
 const result=await h.api.restoreQueue({maintenanceConfirmed:true});assert.equal(result.queueRebuilt,true);assert.equal(result.complete,false);assert.equal(result.gateReopened,false);assert.equal(result.repaired,1);
 assert.deepEqual(await h.q.read(GATE),oldGate);assert.equal((await h.q.read(TASKS+n.id+'.json')).value.createdAt,NOW);
 await h.api.assertProof(rows(h.q),await h.api.readStable());
});
test('incomplete ledger cannot restore any missing queue records',async()=>{
 const h=await harness();await h.api.accept(event());await h.api.accept(event('B','synthetic-other'));await gate(h.q,'closed');
 const n=event(),ledger=await h.a.read(RECEIPTS+n.id+'.json'),stone=await h.q.read(STONES+n.id+'.json');await h.a.remove(RECEIPTS+n.id+'.json',ledger.generation);await h.q.remove(STONES+n.id+'.json',stone.generation);
 const before=[...h.q.map];await assert.rejects(h.api.restoreQueue({maintenanceConfirmed:true}),{reason:'deletion_authority_ledger_mismatch'});assert.deepEqual([...h.q.map],before);
});
test('maintenance reconstruction rejects extra unenrolled queue stones without deleting them or reopening gate',async()=>{
 const h=await harness();await h.api.accept(event());await gate(h.q,'closed');const unrelated=event('unrelated','synthetic-unrelated');
 await h.q.write(STONES+unrelated.id+'.json',{identitySchema:unrelated.identitySchema,identityKeyId:unrelated.identityKeyId,identities:unrelated.identities},'0');
 const before=[...h.q.map];await assert.rejects(h.api.restoreQueue({maintenanceConfirmed:true}),{reason:'deletion_authority_queue_mismatch'});assert.deepEqual([...h.q.map],before);
});
test('insertion behind a ledger cursor changes head and prevents a stale rebuild',async()=>{
 const h=await harness();await h.api.accept(event());await gate(h.q,'closed');const n=event(),row=await h.q.read(STONES+n.id+'.json');await h.q.remove(STONES+n.id+'.json',row.generation);
 let once=true;const page=h.a.listPage.bind(h.a);h.a.listPage=async(prefix,cursor)=>{
  const old=await page(prefix,cursor);if(once){once=false;await h.api.accept(event('B','synthetic-other'));}return old;
 };
 await assert.rejects(h.api.restoreQueue({maintenanceConfirmed:true}),{reason:'deletion_authority_changed'});assert.equal(await h.q.read(STONES+n.id+'.json'),null);
});
test('new notification invalidates an earlier stable observation even when a hash count coincides',async()=>{
 const h=await harness(),before=await h.api.readStable();await h.api.accept(event());await assert.rejects(h.api.assertStable(before),{reason:'deletion_authority_changed'});
});
test('GF(2) balanced replacement with identical count/XOR cannot forge authority membership',async()=>{
 const h=await harness(),fixture=require('./helpers/ebay-authority-collision.cjs').balancedReplacementFixture();
 const original=fixture.original,queueRows=fixture.forged,oldProof=proof(original,KEY),forgedProof=proof(queueRows,KEY);
 assert.deepEqual(forgedProof,oldProof);assert.ok(queueRows.some((v,n)=>JSON.stringify(v.identities)!==JSON.stringify(original[n].identities)));
 // Trusted synthetic ledger setup only, never an operator initializer.
 for(const v of original){
  await h.a.write(RECEIPTS+v.id+'.json',{schema:RECEIPT_SCHEMA,receipt:{...v,eventDate:fixture.eventDate,receivedAt:NOW}},'0');
  await h.q.write(TASKS+v.id+'.json',{...v,eventDate:fixture.eventDate,createdAt:NOW,status:'processed_current_scope',attempts:0,nextAt:0},'0');
 }
 const oldHead=await h.a.read(HEAD);await h.a.write(HEAD,h.api.stableValue(oldProof.count,oldProof.digest),oldHead.generation);
 for(const v of queueRows)await h.q.write(STONES+v.id+'.json',{identitySchema:v.identitySchema,identityKeyId:v.identityKeyId,identities:v.identities},'0');
 await assert.rejects(h.api.assertProof(rows(h.q),await h.api.readStable()),{reason:'deletion_authority_membership_invalid'});
});
test('wrong key, backend binding and malformed head fields fail without writes',async()=>{
 for(const edit of [v=>({...v,identityKeyId:'f'.repeat(64)}),v=>({...v,queueBinding:'f'.repeat(64)}),v=>({...v,authorityBinding:'f'.repeat(64)}),v=>({...v,count:-1}),v=>({...v,count:true}),v=>({...v,count:1.5}),v=>({...v,count:1000001}),v=>({...v,digest:'f'.repeat(64)}),v=>({...v,extra:1}),v=>({...v,state:'writing',pending:null})]){
  const h=await harness();await change(h.a,HEAD,edit);const before=[...h.a.map];await assert.rejects(h.api.readStable(),{reason:'deletion_authority_head_invalid'});assert.deepEqual([...h.a.map],before);
 }
});
test('numeric or overlong authority generations are rejected rather than coerced',async()=>{
 for(const generation of [1,'0','9'.repeat(33)]){
  const h=await harness();h.a.map.get(HEAD).generation=generation;
  await assert.rejects(h.api.readStable(),{reason:'deletion_authority_unavailable'});
 }
});
test('bounded ledger scan rejects repeated cursors and oversized pages before writes',async()=>{
 for(const mode of ['cursor','oversized']){
  const h=await harness();await h.api.accept(event());await gate(h.q,'closed');
  const name=RECEIPTS+event().id+'.json';h.a.listPage=async()=>mode==='cursor'?{names:[],cursor:'repeat'}:{names:Array(201).fill(name),cursor:null};
  const before=[...h.q.map];await assert.rejects(h.api.restoreQueue({maintenanceConfirmed:true}));assert.deepEqual([...h.q.map],before);
 }
});
