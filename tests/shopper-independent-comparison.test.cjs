'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {randomUUID,createHash}=require('node:crypto');
const {principalSession}=require('../src/lib/pokemon/betaScope.cjs');
const sample=require('./commerceSamples.cjs');
const source=fs.readFileSync(path.join(__dirname,'../src/app/api/creator-agent/pokemon-collector/commerce/[operation]/route.ts'),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const principal='1'.repeat(64),session=principalSession(principal),card={card_id:sample.research().card_id,name:'ピカチュウ',set_code:'SV2A',collector_number:'173/165'};
const research=()=>({card_id:card.card_id,query:'Untrusted unrelated Beauty product PSA 10',platforms:['snkrdunk','mercari'],comparison_action:randomUUID()});
function route({result,preview=true,authenticated=true,invited=false}={}){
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
  if(id==='@/lib/pokemon/betaScope.cjs')return {principalSession,betaScope:()=>({bnsSandboxPreview:preview,invitedSandboxOrders:invited})};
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

test('independent checkout redeems its own signed review under the comparison owner only',async()=>{
 const review='opaque.'+'a'.repeat(43),quoteId=randomUUID(),orderId=randomUUID();
 const receipt={order_id:orderId,quote_id:quoteId,receipt_proof:'x'.repeat(43),status:'CREATED',
   grand_total:{currency:'USD',subunit_amount:12345}};
 const h=route({invited:true,result:()=>receipt});
 const payload={review,confirmed:true,comparison_checkout:true};
 const r=await h.post('sandbox-order',payload);
 assert.equal(r.status,200);
 assert.deepEqual(h.calls[0].body,{review,confirmed:true});
 const owner=createHash('sha256').update('pokemon-shopper-comparison:'+session).digest('hex');
 assert.equal(h.calls[0].headers['X-Commerce-Owner'],owner);
 const read=await h.post('sandbox-order-status',{review,order_id:orderId,receipt_proof:'x'.repeat(43),comparison_checkout:true});
 assert.equal(read.status,200);
 assert.equal(h.calls[1].headers['X-Commerce-Owner'],owner);
 for(const extra of [{conversation_id:randomUUID()},{comparison_checkout:false}]){
   assert.equal((await h.post('sandbox-order',{...payload,...extra})).status,403);
 }
 assert.equal((await route().post('sandbox-order',payload)).status,403);
 assert.equal((await h.post('sandbox-order',{review,confirmed:true})).status,409);
 assert.equal(h.calls.length,2);
});
test('invited quote exposes order review only with validated recipient and quote',async()=>{
 const recipient={country:'HK',city:'Test City',recipient_name:'Pot Test',address_line1:'Demo 1',
   postal_code:'000000',phone_number:'+85200000000',email:'tester@example.invalid'};
 const review='opaque.'+'z'.repeat(43);
 const payload={comparison_action:randomUUID(),selection_id:'server-selection-one',forwarder:'buyship',destination:{country:'HK'}};
 const h=route({invited:true,result:()=>({...sample.preview(),sandbox_order_recipient:recipient,sandbox_order_review:review})});
 const response=await h.post('handoff',payload);
 assert.equal(response.status,200);assert.deepEqual(structuredClone(response.value.sandbox_order_recipient),recipient);
 assert.equal(response.value.sandbox_order_review,review);
 const bad=route({invited:true,result:()=>({...sample.preview(),sandbox_order_recipient:{},sandbox_order_review:review})});
 assert.equal((await bad.post('handoff',payload)).status,503);
});

test('silent delivery quote publishes only the bound display fields without creating a saved action',async()=>{
 const o=sample.offer(),destination={country:'US',state:'CA'};
 const payload={card_id:card.card_id,offer_id:o.offer_id,expected_observed_at:o.observed_at,expected_price_minor:o.price_minor,currency:o.currency,destination};
 const summary={card_id:card.card_id,offer_id:o.offer_id,observed_at:o.observed_at,price_minor:o.price_minor,currency:o.currency,
   destination,grand_total:{currency:'USD',subunit_amount:18470},expires_at:new Date(Date.now()+60_000).toISOString()};
 for(const [context,prefix] of [[{comparison_action:randomUUID()},'pokemon-shopper-comparison:'],[{conversation_id:randomUUID()},'pokemon-commerce:']]){
   const h=route({invited:true,result:()=>({...summary,sandbox_order_review:'must not be public',quote_id:'private provider id'})});
   const response=await h.post('quote-preview',{...payload,...context});
   assert.equal(response.status,200);assert.deepEqual(structuredClone(response.value),summary);
   assert.deepEqual(h.calls[0].body,payload);assert.equal(h.calls.length,1);
   assert.equal(h.calls[0].headers['X-Commerce-Owner'],createHash('sha256').update(prefix+session).digest('hex'));
   assert.equal(h.calls[0].headers['X-Commerce-Action'],undefined);
 }
 assert.equal((await route().post('quote-preview',{...payload,comparison_action:randomUUID()})).status,403);
 const wrong=route({invited:true,result:()=>({...summary,offer_id:'different'})});
 assert.equal((await wrong.post('quote-preview',{...payload,comparison_action:randomUUID()})).status,503);
 for(const fields of [{},{comparison_action:randomUUID(),conversation_id:randomUUID()},{comparison_action:randomUUID(),url:'https://example.org'},{comparison_action:randomUUID(),destination:{country:'US'}}]){
  const h=route({invited:true});assert.equal((await h.post('quote-preview',{...payload,...fields})).status,400);assert.equal(h.calls.length,0);
 }
});
