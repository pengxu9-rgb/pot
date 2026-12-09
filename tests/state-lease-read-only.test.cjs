'use strict';
// L5 (2026-11-12): every private API call waited about 2 s on the owner's lease object, because each operation mutated it three
// times (working, committed, delete) and Cloud Storage writes to one object name are paced a second apart. An operation that wrote
// nothing and that cancel() can never target skips the committed mark; everything else keeps it.
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,stateKey,owner,uuid}=require('./helpers/ebay-memory.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const NOW=1900000000000,leaseKey='beta-v1/owners/'+owner+'/lease.json';

function harness(){
 const state=memory();
 const durable=createDurableState({backend:state,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 // Lease mutations in order: the phase each write carried, or 'remove'.
 const leaseMutations=()=>state.operations.filter(([op,key])=>key===leaseKey&&op!=='read').map(([op],i)=>op);
 const phases=[];const write=state.write;
 state.write=async(key,value,expected)=>{if(key===leaseKey)phases.push(value.cancelled?'cancelled':value.phase);return write(key,value,expected);};
 return {state,durable,leaseMutations,phases};
}
const seed=async h=>{await h.state.write(stateKey('bookmarks'),{id:uuid,version:1},'0');h.state.operations.length=0;h.phases.length=0;};

test('a read with no conversation to cancel writes the lease once and removes it, with no committed mark',async()=>{
 const h=harness();await seed(h);
 const value=await h.durable.run(owner,null,()=>h.durable.conversationStore.list(owner,'bookmarks'));
 assert.deepEqual(value.map(v=>v.id),[uuid]);
 assert.deepEqual(h.phases,['working']);assert.deepEqual(h.leaseMutations(),['write','remove']);
 assert.equal(await h.state.read(leaseKey),null);
});

test('a read that cannot be cancelled skips the committed mark even with a conversation id',async()=>{
 const h=harness();await seed(h);
 await h.durable.run(owner,uuid,()=>h.durable.conversationStore.get(owner,'bookmarks',uuid),undefined,Infinity,false);
 assert.deepEqual(h.phases,['working']);assert.deepEqual(h.leaseMutations(),['write','remove']);
});

test('a cancellable operation on a conversation keeps the committed mark, even when it wrote nothing',async()=>{
 const h=harness();await seed(h);
 await h.durable.run(owner,uuid,()=>h.durable.conversationStore.get(owner,'bookmarks',uuid));
 assert.deepEqual(h.phases,['working','committed']);assert.deepEqual(h.leaseMutations(),['write','write','remove']);
});

// Walkthrough 4 (2026-12-09): a Watch took 2.5 s on the server, three paced lease writes. cancel() refuses a lease that
// is not cancellable, and recovery treats a working and a committed lease alike, so such a write needs no mark.
test('an operation that cannot be cancelled skips the committed mark even when it wrote',async()=>{
 const h=harness();await seed(h);
 await h.durable.run(owner,uuid,()=>h.durable.conversationStore.put(owner,'bookmarks',uuid,{id:uuid,version:2}),undefined,Infinity,false);
 assert.deepEqual(h.phases,['working']);assert.deepEqual(h.leaseMutations(),['write','remove']);
 assert.equal((await h.state.read(stateKey('bookmarks'))).value.version,2);
});

test('an operation that wrote keeps the committed mark',async()=>{
 const h=harness();await seed(h);
 await h.durable.run(owner,null,()=>h.durable.conversationStore.put(owner,'bookmarks',uuid,{id:uuid,version:2}));
 assert.deepEqual(h.phases,['working','committed']);
 assert.equal((await h.state.read(stateKey('bookmarks'))).value.version,2);assert.equal(await h.state.read(leaseKey),null);
});

test('cancel() cannot reach the reads that skip the mark, and still wins against a cancellable one',async()=>{
 const h=harness();await seed(h);
 const session='00000000-0000-4000-8000-0000000000aa',who=h.durable.ownerFor(session);
 let release;const gate=new Promise(r=>{release=r;});
 // No conversation id: cancel() for any conversation finds nothing to cancel.
 const reading=h.durable.run(who,null,async()=>{await gate;return 'read';});
 await new Promise(r=>setImmediate(r));
 assert.deepEqual(await h.durable.cancel(session,uuid),{cancellation_requested:false});
 release();assert.equal(await reading,'read');
 // A cancellable run on that conversation is cancelled as before.
 let release2;const gate2=new Promise(r=>{release2=r;});
 const working=h.durable.run(who,uuid,async()=>{await gate2;return 'late';});
 await new Promise(r=>setImmediate(r));
 assert.deepEqual(await h.durable.cancel(session,uuid),{cancellation_requested:true});
 release2();await assert.rejects(working,{code:'catalog_cancelled'});
});
