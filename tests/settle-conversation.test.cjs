'use strict';
// The bounded background re-read behind the shopper's automatic recovery from "still settling" (live persona test,
// 2026-11-13).
const test=require('node:test'),assert=require('node:assert/strict');
const {settleConversation,clearSettling}=require('../src/lib/pokemon/mobileAgent.cjs');
const run=(values,{isCurrent=()=>true,attempts=30}={})=>{const sleeps=[],reads=[];let i=0;
 return settleConversation({read:async()=>{reads.push(i);const v=values[Math.min(i++,values.length-1)];if(v instanceof Error)throw v;return v;},
  isCurrent,sleep:async ms=>{sleeps.push(ms);},intervalMs:1500,attempts}).then(value=>({value,sleeps,reads}));};
test('waits before each read and returns the first settled conversation',async()=>{
 const r=await run([{busy:true},{busy:true},{busy:false,version:3}]);
 assert.equal(r.value.version,3);assert.equal(r.reads.length,3);assert.deepEqual(r.sleeps,[1500,1500,1500]);
});
test('gives up after the bounded number of reads while the conversation stays busy',async()=>{
 const r=await run([{busy:true}],{attempts:4});assert.equal(r.value,null);assert.equal(r.reads.length,4);
});
test('stops without reading once the page has moved on, and ignores a read that returns after it moved on',async()=>{
 let current=false;assert.equal((await run([{busy:false}],{isCurrent:()=>current})).reads.length,0);
 let calls=0;const r=await run([{busy:false}],{isCurrent:()=>++calls<2});assert.equal(r.value,null);assert.equal(r.reads.length,1);
});
test('a failed read or two do not end the wait; three in a row do',async()=>{
 const no=Error('private read failed');let r=await run([no,no,{busy:true},no,no,{busy:false,version:3}]);assert.equal(r.value.version,3);assert.equal(r.reads.length,6);
 r=await run([{busy:true},no,no,no,{busy:false}]);assert.equal(r.value,null);assert.equal(r.reads.length,4);
});
test('by default the wait covers the 75 s a pending check may stay recorded',async()=>{
 let reads=0,slept=0;
 const value=await settleConversation({read:async()=>{reads++;return{busy:true};},isCurrent:()=>true,sleep:async ms=>{slept+=ms;}});
 assert.equal(value,null);assert.ok(slept>=75000,'waited '+slept+' ms');assert.equal(reads,60);
});
test('settling clears only the settling message',()=>{
 assert.equal(clearSettling('Pot couldn’t find out whether your last check has finished.'),'');
 assert.equal(clearSettling('The previous check is still settling on the server. This chat updates when it finishes, or refresh it.'),'');
 assert.equal(clearSettling('This request could not finish.'),'This request could not finish.');
 assert.equal(clearSettling(''),'');
});
