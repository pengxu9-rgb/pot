'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function handler({enabled=true,authenticated=true,allowed=true,error}={}){
 const calls=[],m={exports:{}},source=fs.readFileSync(path.resolve(__dirname,'../src/app/api/creator-agent/pokemon-collector/shopify-choice/route.ts'),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,Buffer,AbortSignal,Date,Error,require(id){
  if(id==='next/server')return {NextResponse:{json:(value,options)=>({value,...options})}};
  if(id==='@/lib/pokemon/shopifyBuyingServer.cjs')return {enabled:()=>enabled};
  if(id==='@/lib/pokemon/demoRuntime')return {requestAllowed:()=>allowed,demoCookieName:()=>'session',validDemoSession:async()=>authenticated,demoRuntime:()=>({directory:'synthetic',shopifyBuying:{async invoke(ctx,payload,options){calls.push({ctx,payload,options});if(error)throw error;return {schema:'pokemon.shopify-choice.v1',status:'empty',choice:null,version:0,busy:false};}}})};
  throw Error('Unexpected '+id);
 }});
 return {calls,post(body,search=''){
  const raw=typeof body==='string'?body:JSON.stringify(body);
  return m.exports.POST({headers:new Headers(),nextUrl:{search},cookies:{get:()=>({value:'synthetic-session'})},signal:new AbortController().signal,body:new ReadableStream({start(c){c.enqueue(Buffer.from(raw));c.close();}})});
 }};
}
test('the actual dedicated route gates every action before selected-reference service work',async()=>{
 for(const action of ['current','select','recheck','confirm','direct','bns','clear'])for(const options of [{enabled:false},{authenticated:false},{allowed:false}]){
  const h=handler(options),r=await h.post({action,conversation_id:'11111111-1111-4111-8111-111111111111'});assert.equal(r.status,403);assert.equal(h.calls.length,0);
 }
 const h=handler();assert.equal((await h.post({},'?redirect=merchant')).status,403);assert.equal(h.calls.length,0);
});
test('the actual route is no-store, bounded, abortable, and never echoes merchant/provider errors',async()=>{
 const h=handler(),r=await h.post({action:'current',conversation_id:'11111111-1111-4111-8111-111111111111'});
 assert.equal(r.status,200);assert.equal(r.headers['Cache-Control'],'no-store');assert.equal(h.calls[0].ctx.demoSession,'synthetic-session');assert.ok(h.calls[0].options.signal);assert.ok(h.calls[0].options.deadline>Date.now());
 for(const [body,status]of [['{bad',400],['x'.repeat(16385),413]]){const h=handler();assert.equal((await h.post(body)).status,status);assert.equal(h.calls.length,0);}
 const bad=handler({error:Error('Raw merchant title https://merchant.example/products/card price10000')}),failure=await bad.post({});assert.equal(failure.status,503);assert.deepEqual(JSON.parse(JSON.stringify(failure.value)),{error:'shopify_choice_unavailable'});
});
test('buying flag is default off and cannot activate without the existing private Shopify catalog scope',()=>{
 const {enabled}=require('../src/lib/pokemon/shopifyBuyingServer.cjs');
 assert.equal(enabled({}),false);assert.equal(enabled({POKEMON_SHOPIFY_BUYING_ENABLED:'false'}),false);
 for(const env of [{POKEMON_SHOPIFY_BUYING_ENABLED:'invalid'},{POKEMON_SHOPIFY_BUYING_ENABLED:'true'},{POKEMON_SHOPIFY_BUYING_ENABLED:'true',POKEMON_SHOPIFY_CATALOG_ENABLED:'true'}])assert.throws(()=>enabled(env));
});
