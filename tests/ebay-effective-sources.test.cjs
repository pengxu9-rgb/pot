'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module'),ts=require('typescript');
const scope=require('../src/lib/pokemon/betaScope.cjs'),history=require('../src/lib/pokemon/commerceHistory.cjs');
const harness=require('./helpers/shopifyHookHarness.cjs'),samples=require('./commerceSamples.cjs');
const {comparisonChannels}=require('../src/lib/pokemon/comparisonChannels.cjs');
const {firestoreMemory}=require('./helpers/ebay-firestore-memory.cjs');
const {KEY}=require('./helpers/ebay-memory.cjs');
const {notification}=require('../src/lib/pokemon/ebayDeletion.cjs');
const ROOT=path.resolve(__dirname,'..'),CARD='ja:SV2A:173/165:holo',ID='00000000-0000-4000-8000-000000000001';
function env(mode='marketplaces_readonly_v1'){
 return {K_SERVICE:scope.SERVICE,GOOGLE_CLOUD_PROJECT:scope.PROJECT,POKEMON_CREATOR_BETA_MODE:'true',POKEMON_CREATOR_GOOGLE_ONLY:'true',
  POKEMON_CREATOR_STATE_DRIVER:'gcs',POKEMON_CREATOR_STATE_BUCKET:scope.STATE_BUCKET,POKEMON_CREATOR_STATE_NAMESPACE:'beta-v1',
  POKEMON_CREATOR_IMAGE_DRIVER:'gcs',POKEMON_CREATOR_IMAGE_BUCKET:scope.IMAGE_BUCKET,POKEMON_CREATOR_IMAGE_NAMESPACE:'ui-20261013-full-ea57651c',
  POKEMON_CREATOR_CATALOG_URL:scope.CATALOG_URL,POKEMON_CREATOR_CATALOG_AUDIENCE:scope.CATALOG_AUDIENCE,
  ...Object.fromEntries(['POKEMON_CREATOR_TEST_MODE','POKEMON_CREATOR_SYNTHETIC_DEMO','POKEMON_CREATOR_MANUAL_RESEARCH','POKEMON_PHYSICAL_FIXTURE_ENABLED',
   'POKEMON_COMMERCE_FIXTURE','POKEMON_COMMERCE_BNS_ENABLED','POKEMON_COMMERCE_PSA_ENABLED','POKEMON_COMMERCE_BNS_URL_PREVIEW'].map(k=>[k,'false'])),
  POKEMON_COMMERCE_MANAGED_SIDECAR:'true',POKEMON_COMMERCE_CRAWL_ENABLED:'true',POKEMON_COMMERCE_BETA_CRAWL:mode};
}
function browseEnv(deadline){
 const {POKEMON_COMMERCE_BETA_CRAWL,...value}=env();
 return {...value,POKEMON_COMMERCE_CRAWL_ENABLED:'false',POKEMON_COMMERCE_EBAY_BROWSE_ENABLED:'true',
  EBAY_DELETION_STATE_GUARD_ENABLED:'true',POKEMON_CREATOR_STATE_MAINTENANCE:'false',
  POKEMON_COMMERCE_EBAY_READ_UNTIL:new Date(deadline).toISOString()};
}
function ebayResearch(){
 const observed=new Date().toISOString();
 return {...samples.research(),checked_at:observed,forwarders:[],
  platforms:[{source:'ebay_us',status:'researched',method:'api',message:'Synthetic observation'}],
  offers:[{...samples.offer(),source:'ebay_us',native_id:'v1|123456789012|0',url:'https://www.ebay.com/itm/123456789012',
   observed_at:observed,fresh_until:new Date(Date.now()+60000).toISOString(),currency:'USD'}]};
}
function sidecarConfiguration(e){
 const file=path.join(ROOT,'cloud/pokemon/runtime/commerce-sidecar.cjs'),mod={exports:{}},local=createRequire(file);
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,Buffer,process,URL,Date,
  require:id=>id.startsWith('../creator/')?require(path.join(ROOT,id.slice('../creator/'.length))):local(id)});
 return mod.exports.configuration(e);
}
async function pageProps(e){
 const file=path.join(ROOT,'src/app/creator/pokemon-collector/shopper/page.tsx'),mod={exports:{}},component=()=>null;
 const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(compiled,{module:mod,exports:mod.exports,URL,process:{env:e},
  require(id){
   if(id==='react/jsx-runtime')return {jsx:(type,props)=>({type,props})};
   if(id==='next/headers')return {headers:async()=>new Headers({host:'synthetic-pot.invalid'})};
   if(id==='next/navigation')return {notFound:()=>{throw Error('unexpected page rejection');}};
   if(id==='@/lib/pokemon/demoRuntime')return {previewOrigin:()=> 'https://synthetic-pot.invalid'};
   if(id==='@/components/creator/pokemon/shopper/PrivateShopper')return {__esModule:true,default:component};
   if(id==='@/lib/pokemon/decision/config.cjs')return {config:()=>require('../src/lib/pokemon/decision/config.cjs').config(e)};
   if(id==='@/lib/pokemon/betaScope.cjs')return {betaScope:()=>scope.betaScope(e)};
   if(id==='@/lib/pokemon/sandboxOrderAccess.cjs')return require('../src/lib/pokemon/sandboxOrderAccess.cjs');
   if(id==='@/lib/pokemon/shopifyCatalogServer.cjs')return {enabled:()=>false};
   if(id==='@/lib/pokemon/shopifyBuyingServer.cjs')return {enabled:()=>false};
   if(id==='@/lib/pokemon/pokeinvestServer.cjs')return {enabled:()=>false};
   if(id==='@/lib/pokemon/usdRatesServer.cjs')return require('../src/lib/pokemon/usdRatesServer.cjs');
   if(id==='@/lib/pokemon/ebayInviteAccess.cjs')return {inviteOffersPageMode:headers=>require('../src/lib/pokemon/ebayInviteAccess.cjs').inviteOffersPageMode(headers,e)};
   throw Error('unexpected page dependency '+id);
  }});
 const result=await mod.exports.default();assert.equal(result.type,component);return result.props;
}
test('server profiles declare exactly existing sidecar sources without changing source routes or allowances',()=>{
 for(const [mode,expected,budget,seconds] of [['marketplaces_readonly_v1',['snkrdunk','mercari'],'100','3600'],['snkrdunk_readonly_v1',['snkrdunk'],'12','70']]){
  const e=env(mode),beta=scope.betaScope(e),config=sidecarConfiguration(e),args=config.args;
  assert.deepEqual(beta.researchSources,expected);assert.deepEqual(Array.from(args.filter((v,i)=>args[i-1]==='--source')),expected);
  assert.equal(args[args.indexOf('--source-request-budget')+1],budget);assert.equal(args[args.indexOf('--source-window-seconds')+1],seconds);
  assert.ok(args.includes('--research-only'));assert.equal(args.includes('--allow-live-ebay-browse'),false);assert.equal(args.includes('--browser-renderer'),false);
 }
});
test('actual server Page passes the validated source profile through to the mobile component',async()=>{
 for(const mode of ['marketplaces_readonly_v1','snkrdunk_readonly_v1']){
  const e=env(mode),props=await pageProps(e);assert.equal(props.browsingBeta,true);assert.equal(props.readOnlyOffers,true);
  assert.deepEqual(props.readOnlySources,scope.betaScope(e).researchSources);
  assert.equal(props.shopifyEnabled,false);assert.equal(props.shopifyBuyingEnabled,false);assert.equal(props.soldReferenceEnabled,false);assert.equal(props.ebayInviteOffersAvailable,false);
 }
 const graded=await pageProps({...env(),POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED:"true"});
 assert.equal(graded.ebayStandalonePage,false);
 const active=await pageProps(browseEnv(Date.now()+60000));
 assert.equal(active.ebayStandalonePage,true);
 assert.equal(active.browsingBeta,true);assert.equal(active.readOnlyOffers,true);
 assert.deepEqual(active.readOnlySources,['ebay_us']);
 assert.equal(active.shopifyEnabled,false);assert.equal(active.shopifyBuyingEnabled,false);
 const expired=await pageProps(browseEnv(Date.now()-1));
 assert.equal(expired.browsingBeta,true);assert.equal(expired.readOnlyOffers,false);
});
test('actual signed Next route reaches transient eBay research with prior deletion history and no conversation calls',async()=>{
 const value=browseEnv(Date.now()+60000),file=path.join(ROOT,'src/app/api/creator-agent/pokemon-collector/commerce/[operation]/route.ts');
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const mod={exports:{}},principal='c'.repeat(64),session=scope.principalSession(principal);
 const dispatched=[],response=ebayResearch();
 const {ledger}=firestoreMemory();
 const received=notification(Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},
   notification:{notificationId:'synthetic-unrelated-older-receipt',eventDate:'2026-11-04T00:00:00Z',
    publishDate:'2026-11-04T00:00:01Z',publishAttemptCount:1,data:{userId:'synthetic-unrelated-deleted-seller'}}})),
   KEY,{includeIdentityHashes:true});
 await ledger.accept(received);
 assert.equal((await ledger.lookup([])).hasHistory,true);
 const contract=require('../src/lib/pokemon/commerceContract.cjs');
 let expireDuringResponse=false,durableCalls=0;
 const chats=new Proxy({},{get(){durableCalls++;throw Error('transient route touched durable chat');}});
 vm.runInNewContext(code,{module:mod,exports:mod.exports,Buffer,AbortSignal,Error,
  fetch:async (url,request)=>{
   assert.equal(url,'http://127.0.0.1:8766/commerce/research');
   assert.equal(request.cache,'no-store');
   assert.equal(request.headers.Authorization,'Bearer '+value.POKEMON_COMMERCE_TOKEN);
   assert.match(request.headers['X-Commerce-Owner'],/^[a-f0-9]{64}$/);
   assert.ok(!Object.hasOwn(request.headers,'X-Commerce-Action'));
   assert.equal((await ledger.lookup([])).hasHistory,true);
   dispatched.push(JSON.parse(request.body));
   if(expireDuringResponse)value.POKEMON_COMMERCE_EBAY_READ_UNTIL=new Date(Date.now()-1).toISOString();
   return Response.json(response);
  },
  require(id){
  if(id==='node:crypto')return require(id);
  if(id==='next/server')return {NextResponse:{json:(body,options)=>({body,...options})}};
  if(id==='@/lib/pokemon/demoRuntime')return {requestAllowed:()=>true,validDemoSession:async()=>true,demoCookieName:()=>'session',
    demoRuntime:()=>({directory:{},chats})};
  if(id==='@/lib/pokemon/betaScope.cjs')return {...scope,betaScope:()=>scope.betaScope(value)};
  if(id==='@/lib/pokemon/commerceContract.cjs')return {...contract,commerceConfiguration:()=>contract.commerceConfiguration(value),
   publicReadOperationAllowed:operation=>contract.publicReadOperationAllowed(operation,value)};
  if(id==='@/lib/pokemon/sandboxOrderAccess.cjs')return require('../src/lib/pokemon/sandboxOrderAccess.cjs');
  if(id==='@/lib/pokemon/sandboxOrderContract.cjs')return require('../src/lib/pokemon/sandboxOrderContract.cjs');
  if(id==='@/lib/pokemon/commerceHistory.cjs')return history;
  if(id==='@/lib/pokemon/commerceRun.cjs')return require('../src/lib/pokemon/commerceRun.cjs');
  if(id==='@/lib/pokemon/stateRequestAdmission.cjs')return {withOwnerTurn(){durableCalls++;throw Error('transient route waited for the chat');}};
  if(id==='@/lib/pokemon/syntheticDemo.cjs')return {manualResearchEnabled:()=>false,syntheticEnabled:()=>false};
  throw Error('unexpected route dependency '+id);
 }});
 Object.assign(value,{POKEMON_COMMERCE_URL:'http://127.0.0.1:8766',POKEMON_COMMERCE_TOKEN:'a'.repeat(64)});
 const payload={card_id:CARD,query:'Synthetic Pikachu',platforms:['ebay_us']};
 async function post({who=principal,request=payload,operation='research'}={}){
  const headers=new Headers(who?{'x-pot-beta-principal':who}:{});
  const body=new ReadableStream({start(c){c.enqueue(Buffer.from(JSON.stringify(request)));c.close();}});
  const req={headers,body,nextUrl:{search:''},cookies:{get:()=>({value:session})},signal:new AbortController().signal};
  return mod.exports.POST(req,{params:Promise.resolve({operation})});
 }
 for(const options of [{who:''},{who:'b'.repeat(64)},{operation:'read-certificate'},
   {request:{...payload,platforms:['ebay_us','mercari']}},{request:{...payload,platforms:['shopify']}}])
  assert.equal((await post(options)).status,403);
 for(const request of [{...payload,card_id:'unscoped-catalog-text'},{...payload,conversation:{id:ID,version:0,request_id:ID}}])
  assert.equal((await post({request})).status,400);
 assert.deepEqual(dispatched,[]);
 const result=await post();
 assert.equal(result.status,200);
 assert.equal(result.headers['Cache-Control'],'no-store');
 assert.equal(result.body.offers[0].native_id,'v1|123456789012|0');
 assert.deepEqual(dispatched,[payload]);
 expireDuringResponse=true;
 assert.equal((await post()).status,409);
 assert.equal((await post()).status,409);
 assert.deepEqual(dispatched,[payload,payload]);
 assert.equal(durableCalls,0);
});
test('actual mobile, commerce and conversation hooks explicitly submit the two server-declared primary sources',async t=>{
 const props=await pageProps(env()),calls=[];let version=0;
 let id=ID;const doc=()=>({id,version,title:'Synthetic current conversation',createdAt:1,updatedAt:2,expiresAt:Date.now()+86400000,
  busy:false,messages:[],workspace:null,target:null,requiresRestart:false});
 const h=harness('shopper/useMobileAgent.ts',{props,dependencies:{'./useShopifyCatalog':require('./helpers/disabledShopifyHook.cjs')},
  api:async(operation,payload)=>{calls.push({operation,payload});if(operation==='bootstrap')return {synthetic_demo:false};
   if(['bookmark-list','chat-list'].includes(operation))return [];
   if(operation==='chat-get')return doc();
   if(operation==='commerce/research'){id=payload.conversation.id;version++;return samples.research();}
   throw Error('unexpected API request '+operation);
  }});
 t.after(()=>h.dispose());await h.settle();assert.equal(h.value.ready,true);
 await h.value.researchCard({card_id:CARD,name:'Synthetic Pikachu',language:'ja',set_code:'SV2A',collector_number:'173/165'});await h.settle();
 const primary=calls.filter(c=>c.operation==='commerce/research');assert.equal(primary.length,1,'one existing primary request, no additional admission');
 assert.deepEqual(Array.from(primary[0].payload.platforms),['snkrdunk','mercari']);assert.equal(primary[0].payload.conversation.create,true);assert.equal(h.value.thread.id,primary[0].payload.conversation.id);
 assert.deepEqual(history.requestOriginSources('research',primary[0].payload),['mercari','snkrdunk']);
 assert.equal(primary[0].payload.platforms.includes('ebay'),false);assert.equal(calls.some(c=>c.operation.includes('ebay')),false);
 assert.equal(h.value.flow.research?.card_id,CARD);
});
test('actual beta mobile hook keeps transient eBay offers without creating, refreshing or modifying a chat',async t=>{
 const props=await pageProps(browseEnv(Date.now()+60000)),calls=[],response=ebayResearch();
 const h=harness('shopper/useMobileAgent.ts',{props,dependencies:{'./useShopifyCatalog':require('./helpers/disabledShopifyHook.cjs')},
  api:async(operation,payload)=>{
   calls.push({operation,payload});
   if(operation==='bootstrap')return {synthetic_demo:false};
   if(['bookmark-list','chat-list'].includes(operation))return [];
   if(operation==='commerce/research')return response;
   throw Error('unexpected API request '+operation);
  }});
 t.after(()=>h.dispose());await h.settle();assert.equal(h.value.ready,true);
 await h.value.researchCard({card_id:CARD,name:'Synthetic Pikachu',language:'ja',set_code:'SV2A',collector_number:'173/165'});await h.settle();
 const requests=calls.filter(row=>row.operation==='commerce/research');
 assert.equal(requests.length,1);
 assert.deepEqual(Array.from(requests[0].payload.platforms),['ebay_us']);
 assert.equal(Object.hasOwn(requests[0].payload,'conversation'),false);
 assert.ok(!calls.some(row=>['chat-create','chat-get','chat-send','chat-action'].includes(row.operation)));
 assert.equal(h.value.flow.research?.offers[0].native_id,'v1|123456789012|0');
 assert.equal(h.value.flow.currency,'USD');
});
test('explicit eBay, omitted/empty platforms and unknown sources remain unproven instead of being filtered into purity',()=>{
 const base={card_id:CARD,query:'Pikachu SV2A 173/165 PSA 9'};
 for(const platforms of [undefined,[],['ebay'],['ebay_us'],['mercari','ebay'],['unknown-provider']]){
  const request={...base,...(platforms===undefined?{}:{platforms})};
  assert.equal(history.requestOriginSources('research',request),null);
  assert.equal(history.responseOriginSources('research',request,samples.research()),null);
  assert.equal(Object.hasOwn(request,'platforms'),platforms!==undefined);
  if(platforms)assert.equal(request.platforms,platforms,'the request is never silently rewritten');
 }
});
test('the eBay comparison channel remains visible and truthfully unrequested with declared non-eBay research',()=>{
 const result=samples.research();result.platforms.push({source:'snkrdunk',status:'no_results',message:'Synthetic no-results source'});
 const channels=comparisonChannels(result);assert.equal(channels.invalid,false);
 const ebay=channels.rows.find(row=>row.source==='ebay_us');assert.ok(ebay);assert.equal(ebay.requested,false);assert.equal(ebay.state,'Not requested');
});
