'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module'),ts=require('typescript');
const scope=require('../src/lib/pokemon/betaScope.cjs'),history=require('../src/lib/pokemon/commerceHistory.cjs');
const harness=require('./helpers/shopifyHookHarness.cjs'),samples=require('./commerceSamples.cjs');
const {comparisonChannels}=require('../src/lib/pokemon/comparisonChannels.cjs');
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
function sidecarConfiguration(e){
 const file=path.join(ROOT,'cloud/pokemon/runtime/commerce-sidecar.cjs'),mod={exports:{}},local=createRequire(file);
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,Buffer,process,URL,Date,
  require:id=>id.startsWith('../creator/')?require(path.join(ROOT,id.slice('../creator/'.length))):local(id)});
 return mod.exports.configuration(e);
}
async function pageProps(e){
 const file=path.join(ROOT,'src/app/creator/pokemon-collector/shopper/page.tsx'),mod={exports:{}},component=()=>null;
 const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(compiled,{module:mod,exports:mod.exports,URL,
  require(id){
   if(id==='react/jsx-runtime')return {jsx:(type,props)=>({type,props})};
   if(id==='next/headers')return {headers:async()=>new Headers({host:'synthetic-pot.invalid'})};
   if(id==='next/navigation')return {notFound:()=>{throw Error('unexpected page rejection');}};
   if(id==='@/lib/pokemon/demoRuntime')return {previewOrigin:()=> 'https://synthetic-pot.invalid'};
   if(id==='@/components/creator/pokemon/shopper/MobileAgent')return {__esModule:true,default:component};
   if(id==='@/lib/pokemon/betaScope.cjs')return {betaScope:()=>scope.betaScope(e)};
   if(id==='@/lib/pokemon/shopifyCatalogServer.cjs')return {enabled:()=>false};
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
  assert.deepEqual(props.readOnlySources,scope.betaScope(e).researchSources);assert.equal(props.shopifyEnabled,false);
 }
});
test('actual mobile, commerce and conversation hooks explicitly submit the two server-declared primary sources',async t=>{
 const props=await pageProps(env()),calls=[];let version=0;
 const doc=()=>({id:ID,version,title:'Synthetic current conversation',createdAt:1,updatedAt:2,expiresAt:Date.now()+86400000,
  busy:false,messages:[],workspace:null,target:null,requiresRestart:false});
 const h=harness('shopper/useMobileAgent.ts',{props,dependencies:{'./useShopifyCatalog':require('./helpers/disabledShopifyHook.cjs')},
  api:async(operation,payload)=>{calls.push({operation,payload});if(operation==='bootstrap')return {synthetic_demo:false};
   if(['bookmark-list','chat-list'].includes(operation))return [];
   if(operation==='chat-create'||operation==='chat-get')return doc();
   if(operation==='commerce/research'){version++;return samples.research();}
   throw Error('unexpected API request '+operation);
  }});
 t.after(()=>h.dispose());await h.settle();assert.equal(h.value.ready,true);
 await h.value.researchCard({card_id:CARD,name:'Synthetic Pikachu',language:'ja',set_code:'SV2A',collector_number:'173/165'});await h.settle();
 const primary=calls.filter(c=>c.operation==='commerce/research');assert.equal(primary.length,1,'one existing primary request, no additional admission');
 assert.deepEqual(Array.from(primary[0].payload.platforms),['snkrdunk','mercari']);assert.equal(primary[0].payload.conversation.id,ID);
 assert.deepEqual(history.requestOriginSources('research',primary[0].payload),['mercari','snkrdunk']);
 assert.equal(primary[0].payload.platforms.includes('ebay'),false);assert.equal(calls.some(c=>c.operation.includes('ebay')),false);
 assert.equal(h.value.flow.research?.card_id,CARD);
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
