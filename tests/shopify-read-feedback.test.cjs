'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const harness=require('./helpers/shopifyHookHarness.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const fresh=()=>normalizeCatalog({products:[product()]},card);
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function walk(node,predicate,result=[]){
 if(Array.isArray(node))node.forEach(n=>walk(n,predicate,result));
 else if(React.isValidElement(node)){if(predicate(node))result.push(node);walk(node.props.children,predicate,result);}
 return result;
}
// The real consumer receives snapshots from the real hook, with no browser or IO.
function consumer(){
 let agent;
 const empty=()=>null,board=()=>null,hooks={...React,useState:v=>[v,()=>{}],useRef:v=>({current:v}),useEffect(){}};
 const file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/MobileAgent.tsx'),module={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{module,exports:module.exports,Date,Set,Map,Intl,require(id){
  if(id==='react')return hooks;
  if(id==='react/jsx-runtime')return require(id);
  if(id==='./useMobileAgent')return {__esModule:true,default:()=>agent};
  if(id==='./OfferEvidenceBoard')return {__esModule:true,default:board};
  if(id==='lucide-react')return new Proxy({},{get:()=>empty});
  if(id.endsWith('/LiveCollector'))return {CurrentCards:({children})=>children,CatalogArtwork:empty};
  if(id.endsWith('.css'))return {__esModule:true,default:new Proxy({},{get:(_,key)=>String(key)})};
  if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));
  if(id==='next/link'||id.startsWith('.'))return {__esModule:true,default:empty};
  throw Error('Unexpected '+id);
 }});
 return snapshot=>{
  agent=snapshot;
  const tree=module.exports.default({browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk'],shopifyEnabled:true});
  const channel=walk(tree,n=>n.type==='li'&&walk(n,c=>c.type==='strong'&&c.props.children==='Shopify stores').length)[0];
  assert.ok(channel,'actual channel status must render');
  return {html:renderToStaticMarkup(channel),board:walk(tree,n=>n.type===board)[0],readAgain:walk(channel,n=>n.type==='button'&&n.props.children==='Refresh Shopify')[0],
   stop:walk(tree,n=>n.type==='button'&&n.props['aria-label']==='Stop this check')[0]};
 };
}
function snapshot(shopify){return {
 flow:{research:null,clock:Date.now(),grade:'10',pending:'',error:'',currency:'JPY',country:'HK',rows:[],certificateResults:{}},
 shopify,card,sheet:'compare',cards:[],messages:[],bookmarks:[],history:[],compareIds:[],feedback:{},ready:true,
 pending:shopify.pending?'shopify':'',error:'',thread:null,
};}
function assertDataFree(value){
 assert.equal(value.research,null);assert.equal(value.error,'');assert.equal(value.notice,'');
 assert.equal(typeof value.readState,'string');assert.equal(typeof value.hidden,'boolean');
 const feedback=JSON.stringify({readState:value.readState,hidden:value.hidden,released:value.released});
 assert.doesNotMatch(feedback,/Synthetic|gid:|shopify\.com|10000|349\/190/);
}

test('untouched, hidden-rejected and explicitly retried first reads have distinct actual UI feedback',async t=>{
 let calls=0;const response=deferred(),h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return response.promise;}}});
 t.after(()=>h.dispose());const render=consumer();await h.settle();
 let ui=render(snapshot(h.value));assert.match(ui.html,/Not checked yet/);assert.equal(ui.readAgain.props.disabled,false);
 const staleRead=h.value.check,staleClick=ui.readAgain.props.onClick;
 h.hide();await h.settle();ui=render(snapshot(h.value));
 assert.equal(h.value.readState,'never','backgrounding alone does not invent an attempt');assert.match(ui.html,/>Return to this tab to check Shopify\.<\/span>/);assert.equal(ui.readAgain.props.disabled,true);
 staleClick();await staleRead(card.card_id,'PSA 10');await h.settle();
 assert.equal(calls,0);assert.equal(h.value.readState,'paused');assert.equal(h.value.pending,false);assertDataFree(h.value);
 ui=render(snapshot(h.value));assert.match(ui.html,/>Return to this tab to check Shopify\.<\/span>/);assert.equal(ui.readAgain.props.disabled,true);
 h.show('focus');await h.settle();assert.equal(calls,0,'focus can restore the button without retrying');
 const busy=render({...snapshot(h.value),pending:'research'});assert.match(busy.html,/Check not started/);assert.equal(busy.readAgain.props.disabled,true);
 ui=render(snapshot(h.value));assert.match(ui.html,/>Ready to check<\/span>/);assert.equal(ui.readAgain.props.disabled,false);
 ui.readAgain.props.onClick();ui.readAgain.props.onClick();await h.settle();
 assert.equal(calls,1,'one explicit action starts one request despite a repeated callback');assert.equal(h.value.readState,'reading');
 assert.match(render(snapshot(h.value)).html,/Checking…/);
 response.resolve(fresh());await h.settle();assert.equal(h.value.readState,'complete');assert.ok(h.value.research);assert.equal(calls,1);
});

test('a started first read keeps scalar interrupted feedback after hide or close and rejects late settlement',async t=>{
 for(const reason of ['hidden','closed'])for(const outcome of ['resolve','reject']){
  const response=deferred();let calls=0,signal;
  const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_params,s)=>{calls++;signal=s;return response.promise;}}});
  t.after(()=>h.dispose());await h.settle();const stale=h.value.check,pending=stale(card.card_id,'PSA 10');await h.settle();
  if(reason==='hidden')h.hide();else h.value.release('closed');await h.settle();
  assert.equal(signal.aborted,true);assert.equal(h.value.pending,false);assert.equal(h.value.readState,'interrupted');assert.equal(h.value.released,null);assertDataFree(h.value);
  const ui=consumer()(snapshot(h.value));assert.match(ui.html,reason==='hidden'?/Return to this tab to check Shopify/:/Check interrupted/);assert.equal(ui.readAgain.props.disabled,reason==='hidden');
  if(reason==='hidden'){await stale(card.card_id,'PSA 10');await h.settle();assert.equal(calls,1);assert.equal(h.value.readState,'interrupted');}
  if(outcome==='resolve')response.resolve(fresh());else response.reject(Error('late synthetic merchant error'));
  await pending;await h.settle();assert.equal(h.value.readState,'interrupted');assertDataFree(h.value);
  if(reason==='hidden'){h.show('pageshow');await h.settle();assert.equal(calls,1);assert.equal(consumer()(snapshot(h.value)).readAgain.props.disabled,false);}
  h.value.reset();await h.settle();assert.equal(h.value.readState,'never','a new research context intentionally resets attempt history');
 }
});

test('failed and independently aborted first reads never render as never-read',async t=>{
 for(const aborted of [false,true]){
  const error=Error('Source unavailable');if(aborted)error.name='AbortError';
  let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;throw error;}}});
  t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
  assert.equal(h.value.readState,aborted?'interrupted':'failed');assert.equal(h.value.pending,false);
  assert.match(consumer()(snapshot(h.value)).html,aborted?/Check interrupted/:/Couldn’t load listings/);
  h.hide();await h.settle();h.show();await h.settle();
  assert.equal(calls,1);assertDataFree(h.value);assert.match(consumer()(snapshot(h.value)).html,aborted?/Check interrupted/:/Check failed/);
 }
});

test('a response settling before the hidden event cannot display results or retain failure details',async t=>{
 for(const outcome of ['resolve','reject']){
  const response=deferred();let calls=0,signal;
  const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_p,s)=>{calls++;signal=s;return response.promise;}}});
  t.after(()=>h.dispose());await h.settle();const pending=h.value.check(card.card_id,'PSA 10');await h.settle();
  h.hide({dispatch:false});
  if(outcome==='resolve')response.resolve(fresh());else response.reject(Error('hidden merchant detail'));
  await pending;await h.settle();assert.equal(signal.aborted,true);assert.equal(h.value.readState,'interrupted');assertDataFree(h.value);
  h.show();await h.settle();assert.equal(calls,1);assert.match(consumer()(snapshot(h.value)).html,/Check interrupted/);
 }
});

test('hidden entry gates start no request and keep the completed list, including for stale UI callbacks',async t=>{
 // 2026-11-12: a completed list is kept through a tab switch (released only by the ten-minute display window). The guards
 // that remain: nothing is requested from a hidden tab, a read in flight is aborted, and returning does not retry.
 for(const entry of ['consumer','detail','product']){
  let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return fresh();}}});
  t.after(()=>h.dispose());await h.settle();const render=consumer(),staleClick=render(snapshot(h.value)).readAgain.props.onClick;
  await h.value.check(card.card_id,'PSA 10');await h.settle();const offer=h.value.research.offers[0];
  h.hide({dispatch:false});
  if(entry==='consumer')staleClick();else h.value[entry](offer);
  await h.settle();assert.equal(calls,1);assert.equal(h.value.hidden,true);
  assert.equal(h.value.readState,'complete');assert.equal(h.value.released,null);assert.equal(h.value.research.offers.length,1);assert.equal(h.value.research.offers[0],offer,'the same row object stays; nothing was re-read');
  const ui=render(snapshot(h.value));assert.match(ui.html,/Return to this tab to check Shopify/);assert.equal(ui.readAgain,undefined,'no refresh control is offered from a hidden tab that still shows its list');
  h.show();await h.settle();assert.equal(calls,1,'returning visible does not retry');assert.equal(h.value.research.offers.length,1);
  // The ten-minute display window still releases the kept list, hidden or not, with no request.
  h.hide();await h.settle();h.expire();await h.settle();assertDataFree(h.value);assert.equal(h.value.released.reason,'expired');assert.equal(calls,1);
 }
});

test('a hidden stale recovery callback interrupts pending first IO before the visibility event',async t=>{
 for(const outcome of ['resolve','reject']){
  const response=deferred();let calls=0,signal;
  const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_p,s)=>{signal=s;return ++calls===1?response.promise:normalizeCatalog({products:[product({amount:12000})]},card);}}});
  t.after(()=>h.dispose());await h.settle();const render=consumer(),staleClick=render(snapshot(h.value)).readAgain.props.onClick;
  const pending=h.value.check(card.card_id,'PSA 10');await h.settle();h.hide({dispatch:false});staleClick();await h.settle();
  assert.equal(signal.aborted,true);assert.equal(calls,1);assert.equal(h.value.readState,'interrupted');assert.equal(h.value.pending,false);assertDataFree(h.value);
  assert.match(render(snapshot(h.value)).html,/Return to this tab to check Shopify/);
  h.show();await h.settle();assert.equal(calls,1);const retry=render(snapshot(h.value)).readAgain;assert.equal(retry.props.disabled,false);
  retry.props.onClick();await h.settle();assert.equal(calls,2);assert.equal(h.value.readState,'complete');assert.equal(h.value.research.offers[0].price_minor,12000);
  if(outcome==='resolve')response.resolve(fresh());else response.reject(Error('late merchant failure'));
  await pending;await h.settle();assert.equal(h.value.readState,'complete');assert.equal(h.value.research.offers[0].price_minor,12000);assert.equal(h.value.error,'');
 }
});

test('context reset clears the old printing attempt and a late old response cannot replace a new hidden attempt',async t=>{
 const response=deferred(),props={enabled:true,transport:async()=>response.promise};
 const h=harness('shopper/useShopifyCatalog.ts',{props});t.after(()=>h.dispose());await h.settle();
 const pending=h.value.check(card.card_id,'PSA 10');await h.settle();h.hide();await h.settle();assert.equal(h.value.readState,'interrupted');
 h.value.reset();await h.settle();assert.equal(h.value.readState,'never');
 await h.value.check('ja:SV4A:349/190:alternate','New printing');await h.settle();assert.equal(h.value.readState,'paused');
 response.resolve(fresh());await pending;await h.settle();assert.equal(h.value.readState,'paused');assertDataFree(h.value);
 props.enabled=false;h.render();await h.settle();assert.equal(h.value.readState,'never');
 props.enabled=true;h.render();await h.settle();assert.equal(h.value.readState,'never');
});

test('stale detail/product/read callbacks cannot start hidden IO; the completed list stays and offers no hidden action',async t=>{
 let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return fresh();}}});
 t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
 const {detail,product,check}=h.value,offer=h.value.research.offers[0];h.hide();await h.settle();
 detail(offer);product(offer);await check(card.card_id,'PSA 10');await h.settle();assert.equal(calls,1);
 assert.equal(h.value.released,null);assert.equal(h.value.research.offers[0],offer);assert.equal(h.value.hidden,true);
 let ui=consumer()(snapshot(h.value));assert.match(ui.html,/Return to this tab to check Shopify/);
 assert.equal(ui.board.props.onShopifyReadAgain,undefined,'released-row recovery cannot offer an enabled hidden action');
 h.show();await h.settle();assert.equal(calls,1);ui=consumer()(snapshot(h.value));assert.equal(typeof ui.board.props.onShopifyReadAgain,'function');
});

test('actual mobile Stop preserves first-read interruption and a retry makes only one Shopify request',async t=>{
 const first=deferred();let calls=0,signal;
 const flow={running:{current:false},grade:'',pending:'',error:'',research:null,clock:Date.now(),country:'HK',region:'',bindingKey:'',certificateResults:{},
  reset(){},setGrade(v){flow.grade=v;},setCountry(){},setRegion(){},async researchOffers(){},stop(){},clearStoppedError(){}};
 const api=async(op,_params,s)=>{
  if(op==='bootstrap')return {};
  if(['bookmark-list','chat-list'].includes(op))return [];
  if(op==='commerce/research'){signal=s;return ++calls===1?first.promise:fresh();}
  throw Error('Unexpected '+op);
 };
 const h=harness('shopper/useMobileAgent.ts',{props:{browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk'],shopifyEnabled:true},api,
  dependencies:{'../live/useCommerceFlow':{__esModule:true,default:()=>flow},'../live/useConversationCommerce':{__esModule:true,default:()=>()=>{}}}});
 t.after(()=>h.dispose());await h.settle();const pending=h.value.researchCard(card,[],'10');await h.settle();
 const render=consumer();render(h.value).stop.props.onClick();await h.settle();
 assert.equal(signal.aborted,true);assert.equal(h.value.shopify.readState,'interrupted');assertDataFree(h.value.shopify);
 first.resolve(fresh());await pending;await h.settle();
 let ui=render(h.value);assert.match(ui.html,/Check interrupted/);assert.equal(ui.readAgain.props.disabled,false);
 ui.readAgain.props.onClick();await h.settle();assert.equal(calls,2);assert.ok(h.value.shopify.research);
 h.value.newChat();await h.settle();assert.equal(h.value.card,null);assert.equal(h.value.shopify.readState,'never');assertDataFree(h.value.shopify);
});
