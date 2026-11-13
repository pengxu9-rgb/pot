'use strict';
// L5 (2026-11-13): the per-owner admission queue ran one request at a time, so a page's chat-list and bookmark-list
// (both lease-free reads) waited for each other. List reads that take no in-memory lock now run together; every other
// request still runs alone, in arrival order.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {createStateRequestAdmission,SHARED_OPERATIONS}=require('../src/lib/pokemon/stateRequestAdmission.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const {memory,owner}=require('./helpers/ebay-memory.cjs');
const ROOT=path.resolve(__dirname,'..');
const NOW=1900000000000,FAR=Date.now()+60000;
const tick=()=>new Promise(resolve=>setImmediate(resolve));

// A job that records when it starts and finishes only when released.
function jobs(){
 const log=[],open=new Map();
 const job=name=>()=>new Promise(resolve=>{log.push('start '+name);open.set(name,()=>{log.push('end '+name);resolve(name);});});
 const finish=async name=>{open.get(name)();await tick();await tick();};
 return {log,job,finish};
}

test('exclusive jobs still run one at a time, in arrival order',async()=>{
 const a=createStateRequestAdmission(),{log,job,finish}=jobs();
 const done=[a.run(owner,job('w1'),null,FAR),a.run(owner,job('w2'),null,FAR)];
 await tick();assert.deepEqual(log,['start w1']);
 await finish('w1');assert.deepEqual(log,['start w1','end w1','start w2']);
 await finish('w2');assert.deepEqual(await Promise.all(done),['w1','w2']);
});

test('shared jobs run together',async()=>{
 const a=createStateRequestAdmission(),{log,job,finish}=jobs();
 const done=[a.run(owner,job('r1'),null,FAR,{shared:true}),a.run(owner,job('r2'),null,FAR,{shared:true})];
 await tick();assert.deepEqual(log,['start r1','start r2']);
 await finish('r2');await finish('r1');assert.deepEqual(await Promise.all(done),['r1','r2']);
});

test('a write waits for running reads, and reads after a waiting write wait behind it',async()=>{
 const a=createStateRequestAdmission(),{log,job,finish}=jobs();
 const done=[a.run(owner,job('r1'),null,FAR,{shared:true}),a.run(owner,job('w'),null,FAR),
  a.run(owner,job('r2'),null,FAR,{shared:true}),a.run(owner,job('r3'),null,FAR,{shared:true})];
 await tick();assert.deepEqual(log,['start r1']);
 await finish('r1');assert.deepEqual(log.slice(1),['end r1','start w']);
 await finish('w');assert.deepEqual(log.slice(3),['end w','start r2','start r3']);
 await finish('r3');await finish('r2');await Promise.all(done);
});

test('a write waits for every running read',async()=>{
 const a=createStateRequestAdmission(),{log,job,finish}=jobs();
 const done=[a.run(owner,job('r1'),null,FAR,{shared:true}),a.run(owner,job('r2'),null,FAR,{shared:true}),a.run(owner,job('w'),null,FAR)];
 await tick();assert.deepEqual(log,['start r1','start r2']);
 await finish('r1');assert.deepEqual(log.slice(2),['end r1']);
 await finish('r2');assert.deepEqual(log.slice(3),['end r2','start w']);
 await finish('w');await Promise.all(done);
});

test('a write that times out while waiting lets the reads behind it start',async()=>{
 let clock=Date.now();const a=createStateRequestAdmission({now:()=>clock}),{log,job,finish}=jobs();
 const r1=a.run(owner,job('r1'),null,clock+60000,{shared:true}),w=a.run(owner,job('w'),null,clock+20);
 const r2=a.run(owner,job('r2'),null,clock+60000,{shared:true});
 await assert.rejects(w,{code:'state_timeout'});await tick();
 assert.deepEqual(log,['start r1','start r2']);
 await finish('r1');await finish('r2');await Promise.all([r1,r2]);
});

test('a read waits for a running write',async()=>{
 const a=createStateRequestAdmission(),{log,job,finish}=jobs();
 const done=[a.run(owner,job('w'),null,FAR),a.run(owner,job('r'),null,FAR,{shared:true})];
 await tick();assert.deepEqual(log,['start w']);
 await finish('w');assert.deepEqual(log,['start w','end w','start r']);
 await finish('r');await Promise.all(done);
});

test('a write that gives up while waiting lets the reads behind it start',async()=>{
 const a=createStateRequestAdmission(),{log,job,finish}=jobs(),controller=new AbortController();
 const r1=a.run(owner,job('r1'),null,FAR,{shared:true}),w=a.run(owner,job('w'),controller.signal,FAR);
 const r2=a.run(owner,job('r2'),null,FAR,{shared:true});
 await tick();assert.deepEqual(log,['start r1']);
 controller.abort();await assert.rejects(w,{code:'catalog_cancelled'});await tick();
 assert.deepEqual(log,['start r1','start r2']);
 await finish('r1');await finish('r2');await Promise.all([r1,r2]);
});

test('owner slots are released once everything settles, and the waiting limit is unchanged',async()=>{
 const a=createStateRequestAdmission({maxOwners:1,maxQueuedPerOwner:2}),{job,finish}=jobs();
 const other='b'.repeat(64);
 const r=a.run(owner,job('r'),null,FAR,{shared:true});
 await assert.rejects(a.run(other,job('x'),null,FAR,{shared:true}),{code:'logical_turn_in_progress'},'owner table full');
 const w1=a.run(owner,job('w1'),null,FAR),w2=a.run(owner,job('w2'),null,FAR);
 await assert.rejects(a.run(owner,job('w3'),null,FAR),{code:'logical_turn_in_progress'},'two already waiting');
 await finish('r');await finish('w1');await finish('w2');await Promise.all([r,w1,w2]);
 const later=a.run(other,job('y'),null,FAR,{shared:true});await tick();await finish('y');assert.equal(await later,'y');
});

test('only list reads that take no in-memory lock are shared',()=>{
 assert.deepEqual([...SHARED_OPERATIONS].sort(),['alert-list','bookmark-list','chat-list','collection-list']);
 // chat-get takes the chat lock (conversations.cjs get); a second one running alongside would show the chat as busy.
 assert.match(fs.readFileSync(path.join(ROOT,'src/lib/pokemon/conversations.cjs'),'utf8'),/async function get\(context,id\)\{\s*const user=await owner\(context\);\s*if\(locks\.has\(user\)\)/);
 assert.equal(SHARED_OPERATIONS.has('chat-get'),false);
});

// The real route, with only session, runtime and catalog substituted.
function routeHarness({real=false,method=name=>async()=>({name})}={}){
 const seen=[];
 const pass={chats:new Proxy({},{get:(_t,name)=>method(name)}),personal:new Proxy({},{get:(_t,name)=>method(name)})};
 const service={directory:'/synthetic-unused-directory',telemetry:{run:(_c,fn)=>fn()},...pass};
 const admission=createStateRequestAdmission();
 const file=path.join(ROOT,'src/app/api/creator-agent/pokemon-collector/[operation]/route.ts');
 const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const mod={exports:{}};
 const stubs={
  'next/server':{NextResponse:{json:(value,options)=>new Response(JSON.stringify(value),options)}},
  '@/lib/pokemon/demoRuntime':{demoCookieName:()=>'synthetic-cookie',requestAllowed:()=>true,validDemoSession:async()=>true,
   demoRuntime:()=>service,recordDemoEvent:async()=>{},createDemoSession:async()=>{throw Error('unexpected session creation');}},
  '@/lib/pokemon/stateRequestAdmission.cjs':real?{SHARED_OPERATIONS,withStateRequestAdmission:(...args)=>admission.run(...args)}:
   {SHARED_OPERATIONS,withStateRequestAdmission:async(_owner,operation,_signal,_deadline,options)=>{seen.push(options?.shared===true);return operation();}},
  '@/lib/pokemon/sourceFamilyAdvisory.cjs':{withFamilyOperation:fn=>fn()},
  '@/lib/pokemon/liveCatalog.cjs':{liveCatalog:()=>({validateFamilyPresentation:async value=>value})},
  '@/lib/pokemon/syntheticDemo.cjs':{syntheticEnabled:()=>false,manualResearchEnabled:()=>false,localEmptyList:()=>false},
  '@/lib/pokemon/betaScope.cjs':{betaScope:()=>null,principalSession:()=>{throw Error('unexpected principal');}},
 };
 vm.runInNewContext(compiled,{module:mod,exports:mod.exports,Buffer,Date,Error,Set,Map,Promise,AbortSignal,AbortController,Headers,Response,ReadableStream,URL,
  require(id){if(Object.hasOwn(stubs,id))return stubs[id];if(id.startsWith('@/lib/'))return require(path.join(ROOT,'src/lib',id.slice('@/lib/'.length)));return require(id);}});
 const req=()=>{const value={headers:new Headers({host:'synthetic-app.invalid'}),cookies:{get:()=>({value:'00000000-0000-4000-8000-000000000001'})},nextUrl:{search:''},signal:new AbortController().signal};
  Object.defineProperty(value,'body',{get:()=>new ReadableStream({start(c){c.enqueue(Buffer.from('{}'));c.close();}})});return value;};
 return {seen,post:operation=>mod.exports.POST(req(),{params:Promise.resolve({operation})})};
}

test('the route marks exactly the shared list reads',async()=>{
 const h=routeHarness();
 const operations=['chat-list','bookmark-list','collection-list','alert-list','chat-get','chat-send','chat-create','bookmark-add','alert-add'];
 for(const operation of operations){const response=await h.post(operation);assert.notEqual(response.status,404,operation);}
 assert.deepEqual(h.seen,operations.map(operation=>SHARED_OPERATIONS.has(operation)));
 assert.deepEqual(h.seen.slice(0,5),[true,true,true,true,false]);
});

test('through the real route and queue, chat-list and bookmark-list overlap, and chat-get waits for them',async()=>{
 const {log,job,finish}=jobs();
 const h=routeHarness({real:true,method:name=>job(name)});
 const responses=[h.post('chat-list'),h.post('bookmark-list'),h.post('chat-get')];
 for(let i=0;i<10;i++)await tick();
 assert.deepEqual(log,['start list','start bookmarkList']);
 await finish('list');assert.deepEqual(log.slice(2),['end list']);
 await finish('bookmarkList');for(let i=0;i<5;i++)await tick();
 assert.deepEqual(log.slice(3),['end bookmarkList','start get']);
 await finish('get');
 for(const response of await Promise.all(responses))assert.equal(response.status,200);
});

test('two list reads falling back to the lock at once both succeed, one after the other',async()=>{
 // A backend without generation always takes the locked path; before, the second read failed "turn in progress".
 const state=memory(),durable=createDurableState({backend:state,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 let running=0,peak=0;
 const read=label=>durable.runRead(owner,null,async()=>{running++;peak=Math.max(peak,running);await tick();await tick();running--;return label;});
 assert.deepEqual(await Promise.all([read('a'),read('b'),read('c')]),['a','b','c']);
 assert.equal(peak,1,'the locked reads ran one after another');
});

const durableOn=state=>createDurableState({backend:state,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
const blockedFirst=durable=>{let release;const first=durable.runRead(owner,null,()=>new Promise(resolve=>{release=resolve;}));return {first,release:value=>release(value)};};
const writes=state=>state.operations.filter(([op])=>op==='write').length;

test('a read waiting for another read\'s locked run stops at once when its request is cancelled, without taking the lease',async()=>{
 const state=memory(),durable=durableOn(state),{first,release}=blockedFirst(durable);
 const controller=new AbortController(),second=durable.runRead(owner,null,async()=>'never',controller.signal);
 let settled=false;second.catch(()=>{}).finally(()=>{settled=true;});
 await tick();const before=writes(state);
 controller.abort();for(let i=0;i<5;i++)await tick();
 assert.equal(settled,true,'rejected while the first read still holds the lease');
 await assert.rejects(second,{code:'catalog_cancelled'});assert.equal(writes(state),before);
 release('first');assert.equal(await first,'first');
});

test('a read waiting for another read\'s locked run stops at its deadline',async()=>{
 const state=memory(),durable=durableOn(state),{first,release}=blockedFirst(durable);
 const second=durable.runRead(owner,null,async()=>'never',undefined,NOW+30);
 await assert.rejects(second,{code:'state_timeout'});
 release('first');assert.equal(await first,'first');
});

test('reads behind one that gave up still wait for the read ahead of it',async()=>{
 const state=memory(),durable=durableOn(state),{first,release}=blockedFirst(durable);
 const controller=new AbortController(),second=durable.runRead(owner,null,async()=>'never',controller.signal);
 let thirdRan=false;const third=durable.runRead(owner,null,async()=>{thirdRan=true;return 'third';});
 await tick();controller.abort();await assert.rejects(second,{code:'catalog_cancelled'});
 for(let i=0;i<5;i++)await tick();assert.equal(thirdRan,false,'the third read did not start while the first held the lease');
 release('first');assert.equal(await first,'first');assert.equal(await third,'third');
});

test('when one of several lease-free reads falls back, the others retry lease-free instead of taking the lease',async()=>{
 const state=memory(),leaseKey='beta-v1/owners/'+owner+'/lease.json';
 state.generation=async key=>state.map.get(key)?.generation||null;
 await state.write('beta-v1/owners/'+owner+'/bookmarks/00000000-0000-4000-8000-000000000001.json',{id:'00000000-0000-4000-8000-000000000001',version:1},'0');
 state.operations.length=0;
 const durable=durableOn(state);let once=true;
 const failsOnce=()=>durable.runRead(owner,null,async()=>{if(once){once=false;throw Error('synthetic');}return 'a';});
 const slow=()=>durable.runRead(owner,null,async()=>{for(let i=0;i<20;i++)await tick();return durable.conversationStore.list(owner,'bookmarks');});
 const [a,b,c]=await Promise.all([failsOnce(),slow(),slow()]);
 assert.equal(a,'a');assert.equal(b.length,1);assert.equal(c.length,1);
 const leaseMutations=state.operations.filter(([op,key])=>key===leaseKey&&(op==='write'||op==='remove')).length;
 assert.equal(leaseMutations,2,'only the read that failed took the lease');
});

test('a failed locked read does not block the next one',async()=>{
 const state=memory(),durable=createDurableState({backend:state,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 const bad=durable.runRead(owner,null,async()=>{throw Object.assign(Error('state_unavailable'),{code:'state_unavailable'});});
 const good=durable.runRead(owner,null,async()=>'ok');
 await assert.rejects(bad,{code:'state_unavailable'});assert.equal(await good,'ok');
});
