'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {memory,gate,KEY,stateKey,identityRecord,offer}=require('./helpers/ebay-memory.cjs');
const {identityHash}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {createDeletionAuthority,HEAD,RECEIPTS}=require('../src/lib/pokemon/ebayDeletionAuthority.cjs');
const {readDeletionSnapshot,withDeletionGuard,GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const {sealNonEbayState}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const STONES='ebay-deletion/v1/tombstones/',NOW=1900000000000;
const event=(id='A')=>({...identityRecord([identityHash('synthetic-target',KEY,'userId')],createHash('sha256').update(id).digest('hex')),eventDate:'2026-11-03T00:00:00Z'});
async function harness(){
 const q=brandedMemory('synthetic-queue'),a=brandedMemory('synthetic-authority'),s=memory();await gate(q,'open');
 const witness=createDeletionAuthority({queue:q.backend,authority:a.backend,hashKey:KEY,now:()=>NOW});await a.write(HEAD,witness.stableValue(),'0');
 const guard=withDeletionGuard(s,{queue:q.backend,authority:a.backend,hashKey:KEY,now:()=>NOW});
 return {q,a,s,witness,guard};
}
const mixed=()=>({version:1,offers:[offer('ebay_us','synthetic-target'),offer('ebay_us','synthetic-other'),offer('mercari','synthetic-target')]});
test('actual branded queue cannot start without a distinct branded authority',()=>{
 const q=brandedMemory('synthetic-queue'),s=memory();
 assert.throws(()=>withDeletionGuard(s,{queue:q.backend,hashKey:KEY}),{reason:'deletion_authority_configuration'});
 assert.throws(()=>withDeletionGuard(s,{queue:q.backend,authority:q.backend,hashKey:KEY}),{reason:'deletion_authority_backend_invalid'});
 const a=brandedMemory('synthetic-business-state');
 assert.throws(()=>withDeletionGuard(a.backend,{queue:q.backend,authority:a.backend,hashKey:KEY}),{reason:'deletion_authority_backend_invalid'});
});
test('preserved authority detects full queue value rollback under new generations before eBay state read or write',async()=>{
 const h=await harness(),name=stateKey(),initial=[...h.q.map].map(([n,r])=>[n,structuredClone(r.value)]);await h.s.write(name,mixed(),'0');await h.witness.accept(event());
 assert.deepEqual((await h.guard.read(name)).value.offers,mixed().offers.slice(1));
 h.q.map.clear();for(const [n,v] of initial)await h.q.write(n,v,'0');
 const old=await h.s.read(name);await assert.rejects(h.guard.read(name),{reason:'deletion_authority_queue_mismatch'});
 await assert.rejects(h.guard.write(name,mixed(),old.generation),{reason:'deletion_authority_queue_mismatch'});
 await assert.rejects(h.guard.remove(name,old.generation),{reason:'deletion_authority_queue_mismatch'});
 assert.deepEqual(await h.s.read(name),old);
 const summary=await h.guard.readChatNavigation(name);assert.equal(summary.unavailable,true);
});
test('authority-only outage does not read authority for proven non-eBay records; explicit maintenance still blocks',async()=>{
 const h=await harness(),name=stateKey(),value=sealNonEbayState(name,{id:'00000000-0000-4000-8000-000000000001',version:0,title:'New chat',createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true},KEY,{origin:'catalog',sources:['catalog']},null);
 assert.ok(value);await h.s.write(name,value,'0');h.a.map.clear();h.a.operations.length=0;
 const old=await h.guard.read(name);await h.guard.write(name,value,old.generation,undefined,{origin:'catalog',sources:['catalog']});assert.equal(h.a.operations.length,0);
 const row=await h.q.read(GATE);await h.q.remove(GATE,row.generation);
 assert.deepEqual((await h.guard.read(name)).value,value);assert.equal(h.a.operations.length,0);
 const blocked=withDeletionGuard(h.s,{queue:h.q.backend,authority:h.a.backend,hashKey:KEY,maintenance:()=>true});
 await assert.rejects(blocked.read(name),{reason:'state_maintenance'});assert.equal(h.a.operations.length,0);
});
test('new authority claim before queue fence changes prevents stale sensitive write',async()=>{
 const h=await harness(),name=stateKey();await h.s.write(name,mixed(),'0');const old=await h.s.read(name);
 const read=h.a.read.bind(h.a);let count=0;
 h.a.read=async key=>{const row=await read(key);if(key===HEAD&&++count===5){await h.witness.accept(event());}return row;};
 await assert.rejects(h.guard.write(name,mixed(),old.generation),{code:'state_unavailable'});
 assert.deepEqual(await h.s.read(name),old);
});
test('immutable membership mismatch rejects queue stone despite valid identity shape',async()=>{
 const h=await harness(),name=stateKey();await h.s.write(name,mixed(),'0');await h.witness.accept(event());
 const key=RECEIPTS+event().id+'.json',row=await h.a.read(key);await h.a.write(key,{...row.value,receipt:{...row.value.receipt,identities:[identityHash('different',KEY,'userId')]}},row.generation);
 await assert.rejects(h.guard.read(name),{reason:'deletion_authority_membership_invalid'});
});
test('bounded snapshot rejects cyclic cursors, duplicate pages, unknown objects and missing stones',async()=>{
 const n=event(),stone={identitySchema:n.identitySchema,identityKeyId:n.identityKeyId,identities:n.identities};
 for(const mode of ['cycle','duplicate','unknown','missing']){
  const q=memory();await q.write(STONES+n.id+'.json',stone,'0');
  q.listPage=async()=>mode==='cycle'?{names:[],cursor:'repeat'}:mode==='duplicate'?{names:[STONES+n.id+'.json'],cursor:'next'}:mode==='unknown'?{names:['other/record.json'],cursor:null}:{names:[STONES+'f'.repeat(64)+'.json'],cursor:null};
  await assert.rejects(readDeletionSnapshot(q,KEY));
 }
});
