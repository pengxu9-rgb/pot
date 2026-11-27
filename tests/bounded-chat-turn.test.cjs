'use strict';
// Live demo test (2026-11-17): chat-send answered 200 in 4.1 s at both Pot services, yet the page stayed "thinking"
// for minutes with no further request; a reload showed the recorded answer. The page waited on that one reply with no
// limit. boundedTurn waits for the reply, reads the chat for the recorded answer after a short wait, and always ends.
const test=require('node:test'),assert=require('node:assert/strict');
const {boundedTurn,recordsOwnTurn,TURN_TIMEOUT_TEXT}=require('../src/lib/pokemon/mobileAgent.cjs');

// A virtual clock: sleep advances time instantly; requests resolve when the test says so.
// A virtual clock with a timer queue: the earliest timer fires next, once everything else has settled.
function clock(){let t=0;const q=[];let ticking=false;
  const tick=()=>{if(ticking)return;ticking=true;setImmediate(function run(){setImmediate(()=>{ticking=false;q.sort((a,b)=>a.at-b.at);const next=q.shift();if(!next)return;t=next.at;next.res();tick();});});};
  return{now:()=>t,sleep:(ms,signal)=>new Promise((res,rej)=>{if(signal?.aborted)return rej(signal.reason);const e={at:t+ms,res};q.push(e);tick();
    signal?.addEventListener('abort',()=>{const i=q.indexOf(e);if(i>=0)q.splice(i,1);rej(signal.reason);},{once:true});})};}
const pending=signal=>new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason),{once:true}));
const conv=(version,busy=false)=>({id:'c',version,busy,messages:[]});

test('a reply that arrives is used as it is, with no recovery read',async()=>{
  const c=clock();let reads=0;
  const v=await boundedTurn({send:async()=>conv(3),read:async()=>{reads++;return conv(3);},sinceVersion:1,signal:new AbortController().signal,...c});
  assert.deepEqual(v,conv(3));assert.equal(reads,0);
});

test('a reply that never arrives is recovered from the chat once the server recorded the turn',async()=>{
  const c=clock();const seen=[];let sendSignal;
  const answers=[conv(1,true),conv(1),conv(3)];
  const v=await boundedTurn({send:s=>{sendSignal=s;return pending(s);},read:async()=>{seen.push(c.now());return answers.shift();},sinceVersion:1,signal:new AbortController().signal,...c});
  assert.deepEqual(v,conv(3),'the newer settled version');
  assert.deepEqual(seen,[12000,15000,18000],'reads start after 12 s and repeat every 3 s');
  assert.equal(sendSignal.aborted,true,'the stalled reply is cancelled');
});

test('the wait always ends: a stalled reply and an unchanged chat time out at the deadline',async()=>{
  const c=clock();let reads=0;
  await assert.rejects(boundedTurn({send:s=>pending(s),read:async()=>{reads++;return conv(1);},sinceVersion:1,signal:new AbortController().signal,...c}),
    e=>e.message===TURN_TIMEOUT_TEXT&&e.code==='catalog_timeout');
  assert.equal(c.now(),60000,'ends at 60 s');assert.ok(reads>=10);
  const d=clock();
  await assert.rejects(boundedTurn({send:s=>pending(s),signal:new AbortController().signal,...d}),e=>e.code==='catalog_timeout');
  assert.equal(d.now(),60000,'without a chat to read, only the deadline applies');
});

test('read errors do not end the turn, and the reply still wins when it arrives',async()=>{
  const c=clock();let resolveSend;let reads=0;
  const p=boundedTurn({send:()=>new Promise(r=>{resolveSend=r;}),read:async()=>{reads++;if(reads===2)setImmediate(()=>resolveSend(conv(5)));throw Object.assign(Error('state_timeout'),{code:'state_timeout'});},sinceVersion:1,signal:new AbortController().signal,...c});
  assert.deepEqual(await p,conv(5));
});

test("the reply's own error ends the turn at once",async()=>{
  const c=clock();let reads=0;
  await assert.rejects(boundedTurn({send:async()=>{throw Object.assign(Error('This chat changed.'),{code:'chat_version_conflict'});},read:async()=>{reads++;return conv(3);},sinceVersion:1,signal:new AbortController().signal,...c}),/This chat changed/);
  await new Promise(r=>setTimeout(r,20));assert.equal(reads,0,'no recovery read after the reply failed');
});

test('Stop cancels both the reply and the recovery reads',async()=>{
  const c=clock();const stop=new AbortController();let sendSignal,readSignal;
  const p=boundedTurn({send:s=>{sendSignal=s;return pending(s);},read:s=>{readSignal=s;setImmediate(()=>stop.abort());return pending(s);},sinceVersion:1,signal:stop.signal,...c});
  await assert.rejects(p);assert.equal(sendSignal.aborted,true);assert.equal(readSignal.aborted,true);
  const pre=new AbortController();pre.abort();let sent=false;
  await assert.rejects(boundedTurn({send:async()=>{sent=true;},signal:pre.signal,...c}));assert.equal(sent,false,'nothing is sent after Stop');
});

test('a recovery read that stalls too cannot extend the limit',async()=>{
  const c=clock();let reads=0;
  await assert.rejects(boundedTurn({send:s=>pending(s),read:s=>{reads++;return pending(s);},sinceVersion:1,signal:new AbortController().signal,...c}),e=>e.code==='catalog_timeout');
  assert.equal(c.now(),60000);assert.equal(reads,4,'each stalled read ends at its own 10 s limit: reads at 12, 25, 38, 51 s');
});

test('a newer version that is still busy is not adopted until it settles',async()=>{
  const c=clock();const answers=[conv(3,true),conv(3)];
  const v=await boundedTurn({send:s=>pending(s),read:async()=>answers.shift(),sinceVersion:1,signal:new AbortController().signal,...c});
  assert.equal(v.busy,false);assert.equal(c.now(),15000,'the second read');
});

test('only a chat that holds this turn\'s own message and an answer is taken as its reply',()=>{
  const before={messages:[{id:'a',role:'user',text:'Hi'},{id:'b',role:'assistant',text:'Hello'}]};
  const own=recordsOwnTurn(before,'  Recommend Pikachu  ');
  const msg=(id,role,text,extra={})=>({id,role,text,status:role==='assistant'?'accepted':'submitted',...extra});
  assert.equal(own({messages:[...before.messages,msg('c','user','Recommend Pikachu'),msg('d','assistant','Here')]}),true);
  assert.equal(own({messages:[...before.messages,msg('c','user','Charizard from another tab'),msg('d','assistant','There')]}),false,'another writer');
  assert.equal(own({messages:[...before.messages,msg('c','user','Recommend Pikachu')]}),false,'no answer yet');
  assert.equal(own({messages:[msg('a','user','Recommend Pikachu'),msg('b','assistant','old')]}),false,'messages the page already had');
  assert.equal(own({messages:[...before.messages,msg('c','user','Recommend Pikachu',{commerce:{}}),msg('d','assistant','x')]}),false,'a commerce event is not a chat turn');
  assert.equal(own({messages:[...before.messages,msg('x','user','Other'),msg('y','assistant','A'),msg('c','user','Recommend Pikachu'),msg('d','assistant','B',{status:'failed'})]}),true,'own turn after another, failed answers shown as the reply would be');
  const question=msg('c','user','Recommend Pikachu');
  assert.equal(own({messages:[question,msg('e','user','Different question'),msg('f','assistant','Unrelated answer')]}),false);
  assert.equal(own({messages:[question,msg('d','assistant','Listing checked',{commerce:{}})]}),false);
  assert.equal(own({messages:[question,msg('d','assistant','  ')]}),false);
  assert.equal(own({messages:[question,msg('d','assistant','Pending',{status:'submitted'})]}),false);
  assert.equal(recordsOwnTurn(before,'Recommend Pikachu',{acceptedOnly:true})({messages:[question,msg('d','assistant','Interrupted',{status:'failed'})]}),false);
  assert.equal(recordsOwnTurn(null,'Hi')({messages:[msg('c','user','Hi'),msg('d','assistant','x')]}),true,'a new chat');
});

test('a newer chat that is not this turn\'s own keeps the wait going until the deadline',async()=>{
  const c=clock();let reads=0;
  await assert.rejects(boundedTurn({send:s=>pending(s),read:async()=>{reads++;return conv(5);},accept:()=>false,sinceVersion:1,signal:new AbortController().signal,...c}),e=>e.code==='catalog_timeout');
  assert.equal(c.now(),60000);assert.ok(reads>=10);
});

test('one recovery read that stalls does not stop the polling',async()=>{
  const c=clock();let reads=0;
  const v=await boundedTurn({send:s=>pending(s),read:s=>{reads++;return reads===1?pending(s):Promise.resolve(conv(3));},sinceVersion:1,signal:new AbortController().signal,...c});
  assert.deepEqual(v,conv(3));assert.equal(reads,2);assert.equal(c.now(),25000,'12 s, a 10 s read limit, then 3 s');
});
