'use strict';
// Walkthrough 3 (2026-12-09): Watch took about 3 s. A save lists the owner's saved cards twice (the server checks for
// a duplicate, the client confirms the save), and each list read every saved card one after another. Saved cards,
// alerts and collection rows are now read up to 8 at once, as chats are; order and failure stay as they were.
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,stateKey,owner}=require('./helpers/ebay-memory.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const NOW=1900000000000;
const config={scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000};
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const saved=n=>({id:id(n),kind:'catalog_bookmark',card:{card_id:'ja:SV2A:'+n+'/165:holo'},savedAt:NOW+n,expiresAt:NOW+3600000});

async function seeded(count,{wait=()=>2,fault=()=>null}={}){
 const state=memory();
 state.generation=async key=>state.map.get(key)?.generation||null;
 for(let n=1;n<=count;n++)await state.write(stateKey('bookmarks',owner,id(n)),saved(n),'0');
 const read=state.read,seen={now:0,peak:0,started:[]};
 state.read=async(key,...args)=>{
  const match=/\/bookmarks\/0{8}-0{4}-4000-8000-(\d{12})\.json$/.exec(key);
  if(!match)return read(key,...args);
  const n=Number(match[1]);seen.started.push(n);seen.now++;seen.peak=Math.max(seen.peak,seen.now);
  try{for(let i=0;i<wait(n);i++)await tick();const error=fault(n);if(error)throw error;return await read(key,...args);}
  finally{seen.now--;}
 };
 return {state,seen,durable:createDurableState({backend:state,now:()=>NOW,config})};
}
const ids=list=>list.map(b=>b.id);

test('20 saved cards are read 8 at a time and come back in storage order, lease-free and under a lease',async()=>{
 const {seen,durable}=await seeded(20,{wait:n=>2*(21-n)});
 const free=await durable.runRead(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'));
 assert.deepEqual(ids(free),Array.from({length:20},(_,i)=>id(i+1)));
 assert.equal(seen.peak,8,'reads overlap, never more than 8');
 seen.peak=0;
 const locked=await durable.run(owner,null,()=>durable.conversationStore.list(owner,'bookmarks'));
 assert.deepEqual(ids(locked),ids(free));
 assert.equal(seen.peak,8);
});

test('a failed read reports the earliest failing card, and nothing starts after it is seen',async()=>{
 const early=Object.assign(Error('state_storage_limit'),{code:'state_storage_limit'});
 const late=Object.assign(Error('state_version_conflict'),{code:'state_version_conflict'});
 const {seen,durable}=await seeded(12,{wait:n=>n===6?1:n===3?4:20,fault:n=>n===3?early:n===6?late:null});
 await assert.rejects(durable.run(owner,null,()=>durable.conversationStore.list(owner,'bookmarks')),e=>e===early);
 assert.deepEqual([...seen.started].sort((a,b)=>a-b),[1,2,3,4,5,6,7,8]);
});
