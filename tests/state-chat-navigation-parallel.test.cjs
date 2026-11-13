'use strict';
// L5 (2026-11-13): chat-list read an account's chats one after another, about three storage calls each, through the
// eBay deletion guard; 30 chats took about a second. The reads are independent, so up to 8 now run at once. Order,
// the error a failure reports, and the guard's per-chat behaviour stay as they were.
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,gate,KEY,stateKey,owner}=require('./helpers/ebay-memory.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {withDeletionGuard}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const NOW=1900000000000,leaseKey='beta-v1/owners/'+owner+'/lease.json';
const config={scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000};
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const chat=(n,title='chat '+n)=>({id:id(n),version:1,title,createdAt:NOW,updatedAt:NOW+n,expiresAt:NOW+3600000,
 messages:[{id:id(900),role:'user',text:'synthetic'}]});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

// The in-memory backend with GCS's metadata-only generation read, and chat reads that take `wait(n)` ticks each, so the
// test can see how many run at once and finish them out of order.
async function seeded(count,{wait=()=>2,fault=()=>null}={}){
 const state=memory();
 state.generation=async key=>{state.operations.push(['generation',key]);return state.map.get(key)?.generation||null;};
 for(let n=1;n<=count;n++)await state.write(stateKey('chats',owner,id(n)),chat(n),'0');
 state.operations.length=0;
 const read=state.read,seen={now:0,peak:0,started:[]};
 state.read=async(key,...args)=>{
  const match=/\/chats\/0{8}-0{4}-4000-8000-(\d{12})\.json$/.exec(key);
  if(!match)return read(key,...args);
  const n=Number(match[1]);seen.started.push(n);seen.now++;seen.peak=Math.max(seen.peak,seen.now);
  try{for(let i=0;i<wait(n);i++)await tick();const error=fault(n);if(error)throw error;return await read(key,...args);}
  finally{seen.now--;}
 };
 return {state,seen};
}
const durableFor=backend=>createDurableState({backend,now:()=>NOW,config});
const guardFor=async state=>{const queue=memory();await gate(queue,'open');return withDeletionGuard(state,{queue,hashKey:KEY});};
const leaseWrites=state=>state.operations.filter(([op,key])=>key===leaseKey&&(op==='write'||op==='remove')).length;
const titles=list=>list.map(s=>s.title);
const expected=count=>Array.from({length:count},(_,i)=>'chat '+(i+1));

test('30 chats through the deletion guard are read 8 at a time, lease-free, in storage order',async()=>{
 const {state,seen}=await seeded(30),durable=durableFor(await guardFor(state));
 const list=await durable.runRead(owner,null,()=>durable.conversationStore.listChatNavigation(owner));
 assert.deepEqual(titles(list),expected(30));
 assert.equal(seen.peak,8,'reads overlap, never more than 8');
 assert.equal(leaseWrites(state),0,'the snapshot held: no lease taken');
 // Every chat's generation is still taken (before its read) and checked again after.
 const chatGenerations=state.operations.filter(([op,key])=>op==='generation'&&key!==leaseKey).length;
 assert.equal(chatGenerations,60);
});

test('results keep storage order when later chats finish first',async()=>{
 const {state}=await seeded(12,{wait:n=>2*(13-n)}),durable=durableFor(await guardFor(state));
 const list=await durable.runRead(owner,null,()=>durable.conversationStore.listChatNavigation(owner));
 assert.deepEqual(titles(list),expected(12));
});

test('a failure reports the earliest failing chat, and no chat starts after it is seen',async()=>{
 const early=Object.assign(Error('state_storage_limit'),{code:'state_storage_limit'});
 const late=Object.assign(Error('state_version_conflict'),{code:'state_version_conflict'});
 // Chats 1-8 start together. Chat 6 fails first; chat 3 fails later; the rest are still reading when chat 6 fails,
 // so no worker is free before the failure is recorded. A one-at-a-time loop would have reported chat 3.
 const {state,seen}=await seeded(30,{wait:n=>n===6?1:n===3?12:20,fault:n=>n===3?early:n===6?late:null});
 const durable=durableFor(await guardFor(state));
 await assert.rejects(durable.run(owner,null,()=>durable.conversationStore.listChatNavigation(owner)),{code:'state_storage_limit'});
 assert.deepEqual(seen.started,[1,2,3,4,5,6,7,8],'only the first 8 started; none after the failure');
 assert.equal(seen.now,0,'every started read settled before the list failed');
});

test('a write landing while the chats are read in parallel sends the read to the locked path',async()=>{
 const {state}=await seeded(20),durable=durableFor(await guardFor(state));
 let once=true;const read=state.read;state.read=async(key,...args)=>{const value=await read(key,...args);
  if(once&&key===stateKey('chats',owner,id(9))){once=false;const row=state.map.get(stateKey('chats',owner,id(2)));
   await state.write(stateKey('chats',owner,id(2)),{...row.value,title:'changed'},row.generation);}
  return value;};
 const list=await durable.runRead(owner,null,()=>durable.conversationStore.listChatNavigation(owner));
 assert.equal(list[1].title,'changed');assert.equal(leaseWrites(state),2,'the retry took and released the lease');
});

test('a malformed chat name fails the list before any chat is read',async()=>{
 const {state,seen}=await seeded(4),durable=durableFor(state);
 state.map.set('beta-v1/owners/'+owner+'/chats/not-a-uuid.json',{generation:'99',value:{}});
 await assert.rejects(durable.run(owner,null,()=>durable.conversationStore.listChatNavigation(owner)),{message:'invalid_private_workspace_request'});
 assert.deepEqual(seen.started,[]);
});

test('without the guard the chats are read in parallel too, and a chat removed mid-list is left out',async()=>{
 const {state,seen}=await seeded(10),durable=durableFor(state);
 const read=state.read;state.read=async(key,...args)=>key===stateKey('chats',owner,id(4))?null:read(key,...args);
 const list=await durable.run(owner,null,()=>durable.conversationStore.listChatNavigation(owner));
 assert.deepEqual(titles(list),expected(10).filter(t=>t!=='chat 4'));
 assert.equal(seen.peak,8);
});

test('a chat the guard cannot clear shows as unavailable in its place; other errors still fail the list',async()=>{
 const blocked=()=>Object.assign(Error('state_unavailable'),{code:'state_unavailable',reason:'deletion_restore_blocked'});
 let h=await seeded(12,{wait:n=>n===2?6:1,fault:n=>n===2?blocked():null});
 let durable=durableFor(await guardFor(h.state));
 const list=await durable.run(owner,null,()=>durable.conversationStore.listChatNavigation(owner));
 assert.deepEqual(titles(list),expected(12).map(t=>t==='chat 2'?'Temporarily unavailable':t));
 // The same code without a deletion reason is not the guard's to excuse.
 h=await seeded(12,{fault:n=>n===2?Object.assign(Error('state_unavailable'),{code:'state_unavailable'}):null});
 durable=durableFor(await guardFor(h.state));
 await assert.rejects(durable.run(owner,null,()=>durable.conversationStore.listChatNavigation(owner)),{code:'state_unavailable'});
});
