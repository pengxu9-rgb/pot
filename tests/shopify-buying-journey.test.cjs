'use strict';
// One same-process offline journey across real normalization, service, route,
// hook and rendered panel. DOM, session, storage and network are synthetic.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),{createHash}=require('node:crypto');
const hook=require('./helpers/shopifyHookHarness.cjs'),component=require('./helpers/shopifyBuyingUiHarness.cjs');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs'),{createService}=require('../src/lib/pokemon/shopifyBuyingServer.cjs'),{prepareBnsHandoff}=require('../src/lib/pokemon/shopifyBnsBridge.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const conversation='11111111-1111-4111-8111-111111111111',owner=createHash('sha256').update('owner-a').digest('hex');
async function until(h,predicate){
 const deadline=performance.now()+5000;
 await h.settle();
 while(!predicate()&&performance.now()<deadline){
  await new Promise(resolve=>setTimeout(resolve,5));
  await h.settle();
 }
 assert.ok(predicate(),`journey step did not settle (status=${h.value.result.status}, pending=${h.value.pending})`);
}
test('offline selected Shopify choice crosses actual route/service/hook/UI into exact checkout and manual BNS while restore performs no provider IO',async t=>{
 let sourceReads=0,activeLease=false;const sourceRequests=[],actions=[],rows=new Map(),key=(o,k,id)=>[o,k,id].join('/');
 const store={async get(o,k,id){return structuredClone(rows.get(key(o,k,id))||null);},async put(o,k,id,value){rows.set(key(o,k,id),structuredClone(value));},async delete(o,k,id){rows.delete(key(o,k,id));}};
 rows.set(key(owner,'chats',conversation),{id:conversation,version:1,expiresAt:Date.now()+86400000,pending:null,commercePending:null});
 const research=()=>{const p=product(),v=p.variants[0];Object.assign(v,{checkout_url:'https://synthetic-cards.example.org/cart/1:1',eligible:{native_checkout:true},requires:{selling_plan:false,components:false}});return normalizeCatalog({products:[p]},card);};
 const service=createService({authenticate:async ctx=>ctx.demoSession==='synthetic-session'?{id:'owner-a'}:null,isEnabled:()=>true,store,
  transaction:async(_o,_c,work)=>{assert.equal(activeLease,false);activeLease=true;try{return await work();}finally{activeLease=false;}},
  getCard:async id=>{assert.equal(activeLease,false);assert.equal(id,card.card_id);return {card};},
  readOffer:async(payload)=>{assert.equal(activeLease,false);sourceReads++;sourceRequests.push(structuredClone(payload));return research();},
  quoteBns:async args=>{assert.equal(activeLease,false);return prepareBnsHandoff(args);},
 });
 const routeFile=path.resolve(__dirname,'../src/app/api/creator-agent/pokemon-collector/shopify-choice/route.ts'),module={exports:{}};
 const compiled=ts.transpileModule(fs.readFileSync(routeFile,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(compiled,{module,exports:module.exports,Buffer,AbortSignal,Date,Error,require(id){
  if(id==='next/server')return {NextResponse:{json:(value,options)=>({value:JSON.parse(JSON.stringify(value)),...options})}};
  if(id==='@/lib/pokemon/shopifyBuyingServer.cjs')return {enabled:()=>true};
  if(id==='@/lib/pokemon/demoRuntime')return {requestAllowed:()=>true,demoCookieName:()=>'session',validDemoSession:async(_d,s)=>s==='synthetic-session',demoRuntime:()=>({directory:'offline',shopifyBuying:service})};
  throw Error('Unexpected route import '+id);
 }});
 const transport=async(operation,payload,signal)=>{
  assert.equal(operation,'shopify-choice');actions.push(payload.action);
  const result=await module.exports.POST({headers:new Headers(),nextUrl:{search:''},cookies:{get:()=>({value:'synthetic-session'})},signal,body:new ReadableStream({start(c){c.enqueue(Buffer.from(JSON.stringify(payload)));c.close();}})});
  assert.equal(result.headers['Cache-Control'],'no-store');if(result.status!==200)throw Error(result.value.error);return result.value;
 };
 const initial=research(),offer=initial.offers[0],props={enabled:true,conversationId:conversation,cardId:card.card_id,offers:initial.offers,requestedGrade:'10',transport};
 const first=hook('shopper/useShopifyChoice.ts',{props});t.after(()=>first.dispose());await until(first,()=>first.value.pending==='');
 assert.deepEqual(actions,['current']);assert.equal(sourceReads,0);
 await first.value.choose(offer);await first.settle();assert.equal(first.value.result.status,'selected');assert.equal(sourceReads,1);
 const choice=first.value.result.choice;assert.equal(choice.merchant_id,offer.shopify_catalog.merchant_id);assert.equal(choice.variant_id,offer.shopify_catalog.variant_id);
 first.hide();await first.settle();assert.equal(first.value.result.offer,undefined);assert.equal(first.value.result.choice.choice_id,choice.choice_id);
 const reloaded=hook('shopper/useShopifyChoice.ts',{props:{...props,offers:[]}});t.after(()=>reloaded.dispose());await until(reloaded,()=>reloaded.value.pending===''&&!!reloaded.value.result.choice);
 assert.equal(sourceReads,1);assert.equal(reloaded.value.result.status,'needs_recheck');assert.equal(reloaded.value.result.offer,undefined);
 await reloaded.value.recheck();await reloaded.settle();assert.equal(reloaded.value.result.status,'selected');assert.equal(sourceReads,2);
 assert.equal(reloaded.value.result.choice.choice_id,choice.choice_id);assert.equal(reloaded.value.result.choice.expires_at,choice.expires_at);
 const ui=component('ShopifyBuyingPaths.tsx',{controller:reloaded.value});t.after(()=>ui.dispose());
 ui.click('Buy from the store');assert.equal(sourceReads,2,'switching the displayed path never calls a provider');
 ui.click('Check store checkout');await until(reloaded,()=>reloaded.value.result.status==='direct_ready');ui.update({controller:reloaded.value});
 assert.equal(sourceReads,3);const checkout=ui.find(n=>n.type==='a'&&n.props.children==='Open merchant checkout ↗')[0];assert.ok(checkout);assert.equal(checkout.props.href,offer.shopify_catalog.checkout_url);assert.notEqual(checkout.props.href,offer.url);
 ui.click('Use Buy&Ship');assert.equal(sourceReads,3);ui.click('Prepare Buy&amp;Ship details');await until(reloaded,()=>reloaded.value.result.status==='bns_manual');ui.update({controller:reloaded.value});
 assert.equal(sourceReads,4);assert.match(ui.html,/Copy details for Buy&amp;Ship/);
 const manual=reloaded.value.result.bns;assert.equal(manual.handoff.product_url,offer.url);assert.equal(manual.handoff.offer.shopify_catalog.variant_id,choice.variant_id);assert.deepEqual(manual.handoff.destination,{country:'HK'});assert.equal(manual.handoff.quote,null);assert.equal(manual.handoff.order_created,false);assert.equal(manual.handoff.purchasable,false);assert.equal(manual.handoff.purchase_action,null);
 await reloaded.value.bns({country:'US',state:'CA'});await reloaded.settle();assert.equal(sourceReads,5);assert.deepEqual(reloaded.value.result.bns.handoff.destination,{country:'US',state:'CA'});assert.equal(reloaded.value.result.bns.entry_url,'https://global.buynship.com/');
 for(const request of sourceRequests){assert.equal(request.card_id,card.card_id);assert.deepEqual(request.platforms,['shopify']);assert.deepEqual(request.shopify_request,{product_id:choice.product_id,variant_id:choice.variant_id,merchant_id:choice.merchant_id});}
 const record=rows.get(key(owner,'shopify_choices',conversation));assert.equal(record.choice_id,choice.choice_id);assert.doesNotMatch(JSON.stringify(record),/Synthetic|"url"|"price_minor"|"currency"|"quote"|"destination"|cdn\.shopify/);
 assert.deepEqual(actions,['current','select','current','recheck','direct','bns','bns']);
});
