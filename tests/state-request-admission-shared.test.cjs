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
function routeHarness(){
 const seen=[];
 const pass={chats:new Proxy({},{get:(_t,name)=>async()=>({name})}),personal:new Proxy({},{get:(_t,name)=>async()=>({name})})};
 const service={directory:'/synthetic-unused-directory',telemetry:{run:(_c,fn)=>fn()},...pass};
 const file=path.join(ROOT,'src/app/api/creator-agent/pokemon-collector/[operation]/route.ts');
 const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const mod={exports:{}};
 const stubs={
  'next/server':{NextResponse:{json:(value,options)=>new Response(JSON.stringify(value),options)}},
  '@/lib/pokemon/demoRuntime':{demoCookieName:()=>'synthetic-cookie',requestAllowed:()=>true,validDemoSession:async()=>true,
   demoRuntime:()=>service,recordDemoEvent:async()=>{},createDemoSession:async()=>{throw Error('unexpected session creation');}},
  '@/lib/pokemon/stateRequestAdmission.cjs':{SHARED_OPERATIONS,withStateRequestAdmission:async(_owner,operation,_signal,_deadline,options)=>{
   seen.push(options?.shared===true);return operation();}},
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

test('two list reads falling back to the lock at once both succeed, one after the other',async()=>{
 // A backend without generation always takes the locked path; before, the second read failed "turn in progress".
 const state=memory(),durable=createDurableState({backend:state,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 let running=0,peak=0;
 const read=label=>durable.runRead(owner,null,async()=>{running++;peak=Math.max(peak,running);await tick();await tick();running--;return label;});
 assert.deepEqual(await Promise.all([read('a'),read('b'),read('c')]),['a','b','c']);
 assert.equal(peak,1,'the locked reads ran one after another');
});

test('a read waiting for another read\'s locked run stops when its request is cancelled, without taking the lease',async()=>{
 const state=memory(),durable=createDurableState({backend:state,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 let release;const first=durable.runRead(owner,null,()=>new Promise(resolve=>{release=resolve;}));
 const controller=new AbortController(),second=durable.runRead(owner,null,async()=>'never',controller.signal);
 await tick();const writes=()=>state.operations.filter(([op])=>op==='write').length,before=writes();
 controller.abort();release('first');
 assert.equal(await first,'first');await assert.rejects(second,{code:'catalog_cancelled'});
 assert.equal(writes(),before,'no lease taken for the cancelled read');
});

test('a failed locked read does not block the next one',async()=>{
 const state=memory(),durable=createDurableState({backend:state,now:()=>NOW,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 const bad=durable.runRead(owner,null,async()=>{throw Object.assign(Error('state_unavailable'),{code:'state_unavailable'});});
 const good=durable.runRead(owner,null,async()=>'ok');
 await assert.rejects(bad,{code:'state_unavailable'});assert.equal(await good,'ok');
});
