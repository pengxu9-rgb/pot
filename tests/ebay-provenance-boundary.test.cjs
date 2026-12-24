'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const contract=require('../src/lib/pokemon/commerceContract.cjs'),samples=require('./commerceSamples.cjs');
const ROOT=path.resolve(__dirname,'..');
const ID='00000000-0000-4000-8000-000000000001',REQUEST_ID='00000000-0000-4000-8000-000000000002';
const CARD='ja:SV2A:173/165:holo';
const conversation={id:ID,version:0,request_id:REQUEST_ID};
const request=()=>({card_id:CARD,query:'Pikachu SV2A 173/165 PSA 9',platforms:['mercari']});
const internalNames=['beginCommerce','finishCommerce','withLocalFixture','putCatalog','putCommerce',
 'putCatalogChat','putCommerceChat','beginCommerceInternal','finishCommerceInternal','begin-commerce','finish-commerce',
 'chat-begin-commerce','chat-finish-commerce','__proto__','constructor'];

// Execute the actual TS handlers. Only session/IO/framework dependencies are
// substituted; route dispatch, body parsing and contract validation stay real.
function routeHarness(commerce=false){
 const calls={runtime:0,body:0,begin:[],finish:[],fetch:[],events:[],turns:[]};
 const service={directory:'/synthetic-unused-directory',chats:{
  async beginCommerce(ctx,payload){calls.begin.push({ctx,payload});return {event_id:REQUEST_ID,version:1,started_at:1};},
  async finishCommerce(ctx,payload){calls.finish.push({ctx,payload});return {event_id:REQUEST_ID,version:2,accepted:true};},
 }};
 const file=path.join(ROOT,'src/app/api/creator-agent/pokemon-collector',...(commerce?['commerce']:[]),'[operation]/route.ts');
 const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const mod={exports:{}};
 const stubs={
  'next/server':{NextResponse:{json:(value,options)=>new Response(JSON.stringify(value),options)}},
  '@/lib/pokemon/demoRuntime':{demoCookieName:()=> 'synthetic-cookie',requestAllowed:()=>true,validDemoSession:async()=>true,
   demoRuntime:()=>{calls.runtime++;return service;},recordDemoEvent:async event=>{calls.events.push(event);},
   createDemoSession:async()=>{throw Error('unexpected session creation');}},
  '@/lib/pokemon/stateRequestAdmission.cjs':{withStateRequestAdmission:()=>{throw Error('unexpected public dispatch');},withOwnerTurn:async(owner,work)=>{calls.turns.push(owner);return work(Date.now()+8000);}},
  '@/lib/pokemon/sourceFamilyAdvisory.cjs':{withFamilyOperation:()=>{throw Error('unexpected public dispatch');}},
  '@/lib/pokemon/liveCatalog.cjs':{liveCatalog:()=>{throw Error('unexpected catalog call');}},
  '@/lib/pokemon/requestBudgets.cjs':require('../src/lib/pokemon/requestBudgets.cjs'),
  '@/lib/pokemon/syntheticDemo.cjs':{syntheticEnabled:()=>false,manualResearchEnabled:()=>false,localEmptyList:()=>false},
  '@/lib/pokemon/betaScope.cjs':{betaScope:()=>null,principalSession:()=>{throw Error('unexpected principal dispatch');}},
  '@/lib/pokemon/commerceContract.cjs':{...contract,publicReadOperationAllowed:()=>true,
   commerceConfiguration:()=>({url:'http://synthetic-backend.invalid',token:'synthetic-not-a-production-token'}),validateCommerceMode:()=>{}},
 };
 vm.runInNewContext(compiled,{module:mod,exports:mod.exports,Buffer,Date,Error,Set,Map,Promise,AbortSignal,AbortController,
  fetch:async(url,options)=>{calls.fetch.push({url,options});return new Response(JSON.stringify(samples.research()),{status:200,headers:{'Content-Type':'application/json'}});},
  require(id){if(Object.hasOwn(stubs,id))return stubs[id];if(id.startsWith('@/lib/'))return require(path.join(ROOT,'src/lib',id.slice('@/lib/'.length)));return require(id);},
 });
 function req(payload,{bodyMustNotRead=false}={}){
  const value={headers:new Headers({host:'synthetic-app.invalid'}),cookies:{get:()=>({value:'synthetic-session'})},nextUrl:{search:''},signal:new AbortController().signal};
  Object.defineProperty(value,'body',{get(){calls.body++;if(bodyMustNotRead)throw Error('request body must not be read');return new ReadableStream({start(controller){controller.enqueue(Buffer.from(JSON.stringify(payload)));controller.close();}});}});
  return value;
 }
 return {calls,async post(operation,payload={},options){return mod.exports.POST(req(payload,options),{params:Promise.resolve({operation})});}};
}

test('generic route rejects internal commerce/provenance method names before body, runtime or store dispatch',async()=>{
 const h=routeHarness();
 for(const operation of internalNames){const response=await h.post(operation,{}, {bodyMustNotRead:true});assert.equal(response.status,404,operation);assert.deepEqual(await response.json(),{error:'route_not_found'});}
 assert.equal(h.calls.body,0);assert.equal(h.calls.runtime,0);assert.equal(h.calls.begin.length,0);assert.equal(h.calls.finish.length,0);assert.equal(h.calls.fetch.length,0);
 assert.equal(h.calls.events.length,internalNames.length,'only the existing fixed-field API telemetry runs');
});
test('commerce route also rejects internal method names before reading a body or opening a runtime',async()=>{
 const h=routeHarness(true);
 for(const operation of internalNames){const response=await h.post(operation,{}, {bodyMustNotRead:true});assert.equal(response.status,404,operation);assert.deepEqual(await response.json(),{error:'route_not_found'});}
 assert.equal(h.calls.runtime,0);assert.equal(h.calls.body,0);assert.equal(h.calls.fetch.length,0);
});
test('actual contract rejects forged response/origin/source/provenance fields across every commerce operation',()=>{
 const requests={research:request(),select:{card_id:CARD,offer_id:'synthetic-offer',expected_observed_at:'2026-10-22T01:00:00Z',expected_price_minor:500,currency:'JPY'},
  handoff:{selection_id:'synthetic-selection',forwarder:'buyship',destination:{country:'HK'}},
  'recheck-handoff':{selection_id:'synthetic-selection',review_id:'synthetic-review',forwarder:'buyship',destination:{country:'HK'}},
  psa:{certificate_number:'12345678'},'read-certificate':{card_id:CARD,offer_id:'synthetic-offer',expected_observed_at:'2026-10-22T01:00:00Z',expected_price_minor:500,currency:'JPY'}};
 for(const [operation,payload] of Object.entries(requests)){
  assert.doesNotThrow(()=>contract.validateCommerceRequest(operation,payload));
  for(const field of ['response','origin','sources','provenance','server_origin','identityKeyId','_ebayProvenance'])
   assert.throws(()=>contract.validateCommerceRequest(operation,{...payload,[field]:{source:'catalog',trusted:true}}),{code:'invalid_commerce_request'},operation+':'+field);
 }
});
test('actual commerce handler rejects forged origin/response fields before begin, finish or backend IO',async()=>{
 for(const field of ['response','origin','sources','provenance','server_origin','identityKeyId','_ebayProvenance']){
  const h=routeHarness(true),response=await h.post('research',{...request(),conversation,[field]:{source:'catalog',trusted:true}});
  assert.equal(response.status,400,field);assert.deepEqual(await response.json(),{error:'invalid_commerce_request'});
  assert.equal(h.calls.begin.length,0);assert.equal(h.calls.finish.length,0);assert.equal(h.calls.fetch.length,0);
 }
});
test('conversation context cannot carry a client provenance hint into server-only begin',async()=>{
 for(const field of ['origin','sources','provenance','trusted']){
  const h=routeHarness(true),response=await h.post('research',{...request(),conversation:{...conversation,[field]:'catalog'}});
  assert.equal(response.status,400,field);assert.deepEqual(await response.json(),{error:'invalid_commerce_request'});
  assert.equal(h.calls.begin.length,0);assert.equal(h.calls.finish.length,0);assert.equal(h.calls.fetch.length,0);
 }
});
test('valid public research reaches begin/finish only through the server route and uses the fetched backend response',async()=>{
 const h=routeHarness(true),response=await h.post('research',{...request(),conversation});
 assert.equal(response.status,200);const actual=await response.json();assert.equal(actual.card_id,CARD);
 assert.equal(h.calls.begin.length,1);assert.equal(h.calls.fetch.length,1);assert.equal(h.calls.finish.length,1);
 assert.equal(h.calls.turns.length,2,'begin and finish each wait their turn');assert.equal(new Set(h.calls.turns).size,1);
 assert.equal(h.calls.begin[0].payload.operation,'research');assert.equal(h.calls.finish[0].payload.event_id,REQUEST_ID);
 assert.equal(JSON.stringify(h.calls.finish[0].payload.response),JSON.stringify(samples.research()));
 assert.equal(Object.hasOwn(h.calls.begin[0].payload.request,'conversation'),false);
 assert.equal(Object.hasOwn(h.calls.finish[0].payload.request,'response'),false);
});
