'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {randomUUID,createHash}=require('node:crypto');
const {principalSession}=require('../src/lib/pokemon/betaScope.cjs');
const sample=require('./commerceSamples.cjs');
const source=fs.readFileSync(path.join(__dirname,'../src/app/api/creator-agent/pokemon-collector/commerce/[operation]/route.ts'),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const principal='1'.repeat(64),session=principalSession(principal),card={card_id:sample.research().card_id,name:'ピカチュウ',set_code:'SV2A',collector_number:'173/165'};
const research=()=>({card_id:card.card_id,query:'Untrusted unrelated Beauty product PSA 10',platforms:['snkrdunk','mercari'],comparison_action:randomUUID()});
function route({result,preview=true,authenticated=true}={}){
 const calls=[],output={exports:{}},contract=require('../src/lib/pokemon/commerceContract.cjs');
 const posting=async(url,options)=>{
  const operation=new URL(url).pathname.split('/').pop();calls.push({operation,headers:options.headers,body:JSON.parse(options.body)});
  const make=result||({research:sample.research,select:sample.selection,handoff:sample.preview})[operation];
  return new Response(JSON.stringify(make()));
 };
 vm.runInNewContext(compiled,{module:output,exports:output.exports,Buffer,Date,AbortSignal,Error,fetch:posting,require(id){
  if(id==='node:crypto')return require(id);
  if(id==='next/server')return {NextResponse:{json:(value,options)=>({value,...options})}};
  if(id==='@/lib/pokemon/demoRuntime')return {requestAllowed:()=>true,demoCookieName:()=>'session',validDemoSession:async()=>authenticated,demoRuntime:()=>({directory:{},chats:new Proxy({},{get(){throw Error('unexpected chat history access');}})})};
  if(id==='@/lib/pokemon/betaScope.cjs')return {principalSession,betaScope:()=>({bnsSandboxPreview:preview})};
  if(id==='@/lib/pokemon/commerceContract.cjs')return {...contract,commerceConfiguration:()=>({url:'http://127.0.0.1:8766',token:'unit-test'}),publicReadOperationAllowed:()=>true,validateCommerceMode:()=>{}};
  if(id==='@/lib/pokemon/sandboxOrderAccess.cjs')return {sandboxOrderAccess:()=>true};
  if(id==='@/lib/pokemon/liveCatalog.cjs')return {liveCatalog:()=>({card:async id=>{calls.push({operation:'catalog',id});return {card};}})};
  if(id.startsWith('@/lib/'))return require(path.join(__dirname,'../src/lib',id.slice(6)));
  throw Error(id);
 }});
 function post(operation,payload,identity=principal){
  const req={headers:new Headers({'x-pot-beta-principal':identity}),nextUrl:{search:''},cookies:{get:()=>({value:session})},signal:new AbortController().signal,
   body:new ReadableStream({start(c){c.enqueue(Buffer.from(JSON.stringify(payload)));c.close();}})};
  return output.exports.POST(req,{params:Promise.resolve({operation})});
 }
 return {calls,post};
}
test('signed-in comparison uses catalog details, a separate owner, and the existing shared action ledger without a saved chat',async()=>{
 const h=route(),p=research(),r=await h.post('research',p),offer=sample.offer();
 assert.equal(r.status,200);assert.equal(r.headers['Cache-Control'],'no-store');
 assert.deepEqual(h.calls.map(c=>c.operation),['catalog','research']);
 const read=h.calls[1];assert.equal(read.body.query,'ピカチュウ SV2A 173/165 PSA 10');
 assert.equal(read.headers['X-Commerce-Owner'],createHash('sha256').update('pokemon-shopper-comparison:'+session).digest('hex'));
 assert.equal(read.headers['X-Commerce-Action'],p.comparison_action);assert.match(read.headers['X-Commerce-Action-Started'],/^\d{13}$/);
 assert.equal('comparison_action' in read.body,false);
 const pick={comparison_action:randomUUID(),card_id:p.card_id,offer_id:offer.offer_id,expected_observed_at:offer.observed_at,expected_price_minor:offer.price_minor,currency:offer.currency};
 assert.equal((await h.post('select',pick)).status,200);
 const quote={comparison_action:randomUUID(),selection_id:sample.selection().selection_id,forwarder:'buyship',destination:{country:'HK'}};
 const quoted=await h.post('handoff',quote);assert.equal(quoted.status,200);assert.equal(quoted.value.status,'quote_ready_for_review');
 assert.equal(quoted.value.order_created,false);assert.deepEqual(h.calls.slice(1).map(c=>c.headers['X-Commerce-Owner']),Array(3).fill(read.headers['X-Commerce-Owner']));
});
test('only the authenticated preview can compare requested Japanese marketplaces without history',async()=>{
 for(const [h,id] of [[route({preview:false}),principal],[route({authenticated:false}),principal],[route(),'2'.repeat(64)]]){
  assert.equal((await h.post('research',research(),id)).status,403);assert.equal(h.calls.length,0);
 }
 const h=route();
 for(const added of [{platforms:[]},{platforms:['ebay_us']},{platforms:['shopify']},{comparison_action:'untrusted'},
   {product_urls:['https://example.org']},{conversation:{}},{partner_claim:{}},{card_id:'made-up id'}]){
  assert.equal((await h.post('research',{...research(),...added})).status,400);
 }
 for(const op of ['psa','read-certificate','sandbox-order','sandbox-order-status','reference'])
  assert.equal((await h.post(op,research())).status,403);
 assert.deepEqual(h.calls,[]);
});
test('transient quotes strip order authorization even on a route where an invited test shopper could order',async()=>{
 const h=route({result:()=>({...sample.preview(),sandbox_order_review:'internal',sandbox_order_recipient:{}})});
 const r=await h.post('handoff',{comparison_action:randomUUID(),selection_id:'server-selection-one',forwarder:'buyship',destination:{country:'HK'}});
 assert.equal(r.status,200);assert.equal(r.value.status,'quote_ready_for_review');
 assert.equal(Object.hasOwn(r.value,'sandbox_order_review'),false);assert.equal(Object.hasOwn(r.value,'sandbox_order_recipient'),false);
 const bad=route({result:()=>({...sample.research(),offers:[{...sample.offer(),source:'ebay_us'}]})});
 assert.equal((await bad.post('research',research())).status,503);
});
