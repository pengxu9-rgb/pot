"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
function route({authenticated=true,enabled=true,allowed=true}={}){
 const calls=[],m={exports:{}},body=fs.readFileSync(path.join(__dirname,'../src/app/api/creator-agent/pokemon-collector/commerce/[operation]/route.ts'),'utf8'),code=ts.transpileModule(body,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 const history=new Proxy({},{get(){return()=>{calls.push('PERSISTENCE');throw Error('Persistent commerce must not run for Shopify');};}});
 vm.runInNewContext(code,{module:m,exports:m.exports,Buffer,AbortSignal,Error,require(id){
  if(id==='node:crypto')return require(id);
  if(id==='next/server')return {NextResponse:{json:(value,options)=>({value,...options})}};
  if(id==='@/lib/pokemon/demoRuntime')return {requestAllowed:()=>allowed,demoCookieName:()=>"session",validDemoSession:async()=>authenticated,demoRuntime:()=>({directory:'synthetic',chats:history})};
  if(id==='@/lib/pokemon/commerceHistory.cjs')return history;
  if(id==='@/lib/pokemon/commerceRun.cjs')return {runCommerce:()=>{calls.push('PERSISTENCE');throw Error('must not run');}};
  if(id==='@/lib/pokemon/syntheticDemo.cjs')return {manualResearchEnabled:()=>false,syntheticEnabled:()=>false};
  if(id==='@/lib/pokemon/shopifyCatalogServer.cjs')return {enabled:()=>enabled,query:async p=>{calls.push('query');return normalizeCatalog({products:[product()]},card);}};
  if(id==='@/lib/pokemon/liveCatalog.cjs')return {liveCatalog:()=>({card:async id=>{calls.push('anchor');assert.equal(id,card.card_id);return {card};}})};
  if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));
  throw Error('Unexpected dependency '+id);
 }});
 function req(payload){return {headers:new Headers(),nextUrl:{search:''},cookies:{get:()=>({value:'synthetic-session'})},signal:new AbortController().signal,body:new ReadableStream({start(c){c.enqueue(Buffer.from(JSON.stringify(payload)));c.close();}})};}
 return {calls,post:(payload,operation='research')=>m.exports.POST(req(payload),{params:Promise.resolve({operation})})};
}
const payload=()=>({card_id:card.card_id,query:'Charizard PSA 10',platforms:['shopify']});
test('actual private route performs one ephemeral Shopify read and never enters chat/history storage',async()=>{
 const h=route(),r=await h.post(payload());assert.equal(r.status,200);assert.deepEqual(h.calls,['anchor','query']);assert.equal(r.headers['Cache-Control'],'no-store');assert.equal(r.value.offers[0].source,'shopify');
});
test('product-store exploration uses the same authenticated main route and no persistence shortcut',async()=>{
 const p={...payload(),shopify_product_request:{product_id:product().id}},h=route(),r=await h.post(p);
 assert.equal(r.status,200);assert.deepEqual(h.calls,['anchor','query']);assert.equal(r.headers['Cache-Control'],'no-store');
 for(const options of [{authenticated:false},{allowed:false},{enabled:false}]){const blocked=route(options),v=await blocked.post(p);assert.equal(v.status,403);assert.deepEqual(blocked.calls,[]);}
 for(const invalid of [{...p,conversation:{id:'saved'}},{...p,platforms:['snkrdunk','shopify']},{...p,shopify_product_request:{product_id:product().id,url:'https://other.example.org'}}]){const blocked=route(),v=await blocked.post(invalid);assert.equal(v.status,400);assert.deepEqual(blocked.calls,[]);}
});
test('existing caller, session and feature gates refuse before any catalog or merchant read',async()=>{
 for(const options of [{authenticated:false},{allowed:false},{enabled:false}]){const h=route(options),r=await h.post(payload());assert.equal(r.status,403);assert.deepEqual(h.calls,[]);}
});
test('mixed platforms, restored conversation payloads and arbitrary URLs cannot enter the ephemeral shortcut',async()=>{
 for(const p of [{...payload(),platforms:['shopify','snkrdunk']},{...payload(),conversation:{id:'other'}},{...payload(),product_urls:['https://other.example.org/product']}]){const h=route(),r=await h.post(p);assert.equal(r.status,400);assert.deepEqual(h.calls,[]);}
});
test('the exception does not weaken ordinary research conversation admission',async()=>{
 const h=route(),r=await h.post({...payload(),platforms:['snkrdunk']});assert.notEqual(r.status,200);assert.equal(h.calls.includes('query'),false);assert.equal(h.calls.includes('PERSISTENCE'),true);
});
