'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const scope=require('../src/lib/pokemon/betaScope.cjs'),sidecar=(()=>{const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),file=path.resolve(__dirname,'../cloud/pokemon/runtime/commerce-sidecar.cjs'),local=require('node:module').createRequire(file),m={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:m,exports:m.exports,require:id=>id.startsWith('../creator/')?require(path.resolve(__dirname,'..',id.slice('../creator/'.length))):local(id),Buffer,process,URL,Date});return {configuration:(...args)=>{const v=m.exports.configuration(...args);return v?JSON.parse(JSON.stringify(v)):v;}};})(),contract=require('../src/lib/pokemon/commerceContract.cjs');
const {comparisonChannels}=require('../src/lib/pokemon/comparisonChannels.cjs'),samples=require('./commerceSamples.cjs');
function enabled(){return {K_SERVICE:scope.SERVICE,GOOGLE_CLOUD_PROJECT:scope.PROJECT,POKEMON_CREATOR_BETA_MODE:'true',POKEMON_CREATOR_GOOGLE_ONLY:'true',POKEMON_CREATOR_STATE_DRIVER:'gcs',POKEMON_CREATOR_STATE_BUCKET:scope.STATE_BUCKET,POKEMON_CREATOR_STATE_NAMESPACE:'beta-v1',POKEMON_CREATOR_IMAGE_DRIVER:'gcs',POKEMON_CREATOR_IMAGE_BUCKET:scope.IMAGE_BUCKET,POKEMON_CREATOR_IMAGE_NAMESPACE:'ui-20261013-full-ea57651c',POKEMON_CREATOR_CATALOG_URL:scope.CATALOG_URL,POKEMON_CREATOR_CATALOG_AUDIENCE:scope.CATALOG_AUDIENCE,...Object.fromEntries(['POKEMON_CREATOR_TEST_MODE','POKEMON_CREATOR_SYNTHETIC_DEMO','POKEMON_CREATOR_MANUAL_RESEARCH','POKEMON_PHYSICAL_FIXTURE_ENABLED','POKEMON_COMMERCE_FIXTURE','POKEMON_COMMERCE_BNS_ENABLED','POKEMON_COMMERCE_PSA_ENABLED','POKEMON_COMMERCE_BNS_URL_PREVIEW'].map(k=>[k,'false'])),POKEMON_COMMERCE_MANAGED_SIDECAR:'true',POKEMON_COMMERCE_CRAWL_ENABLED:'true',POKEMON_COMMERCE_BETA_CRAWL:'marketplaces_readonly_v1'};}
test('multi-channel capability admits research only, fixed public sources and unchanged finite limits',()=>{
 const e=enabled(),beta=scope.betaScope(e),s=sidecar.configuration(e);assert.deepEqual(beta.researchSources,['snkrdunk','mercari']);
 assert.deepEqual(s.args.filter((v,i)=>s.args[i-1]==='--source'),['snkrdunk','mercari']);assert.ok(s.args.includes('--research-only'));assert.equal(s.args.includes('--allow-live-ebay-browse'),false);assert.equal(s.args.includes('--browser-renderer'),false);
 assert.equal(s.args[s.args.indexOf('--source-request-budget')+1],'100');assert.equal(s.args[s.args.indexOf('--source-window-seconds')+1],'3600');
 assert.equal(s.args[s.args.indexOf('--crawl-timeout-seconds')+1],'4');assert.equal(s.args[s.args.indexOf('--crawl-max-seconds')+1],'12');
 assert.deepEqual(s.args.filter((v,i)=>s.args[i-1]==='--snkr-seed-url'),['https://snkrdunk.com/apparels/103074/used/47052026']);
 assert.equal(contract.publicReadOperationAllowed('research',e),true);for(const op of ['select','handoff','recheck-handoff','psa','order','payment'])assert.equal(contract.publicReadOperationAllowed(op,e),false);
 for(const [key,value] of [['POKEMON_COMMERCE_BNS_ENABLED','true'],['POKEMON_COMMERCE_PSA_ENABLED','true'],['POKEMON_CREATOR_GOOGLE_ONLY','false'],['K_SERVICE','creator-ui'],['POKEMON_COMMERCE_BETA_CRAWL','all']])assert.throws(()=>scope.betaScope({...e,[key]:value}));
});
function research(){const r=samples.research();r.forwarders=[];r.source_readiness=['ebay_us','mercari','snkrdunk'].map(source=>({source,status:source==='ebay_us'?'not_configured':'enabled',method:source==='ebay_us'?'none':'crawl',listing_read_enabled:source!=='ebay_us',photo_display:source==='ebay_us'?'not_approved':'authorized_only',blocker:source==='ebay_us'?'source_access_required':null,message:'OFFLINE fixture readiness'}));r.platforms=[{source:'mercari',status:'ok',method:'crawl',duration_ms:10,message:'OFFLINE source response'},{source:'snkrdunk',status:'unavailable',method:'crawl',duration_ms:8000,message:'OFFLINE timeout'},{source:'ebay_us',status:'unavailable',method:'none',duration_ms:0,reason_code:'source_access_required',message:'OFFLINE missing access'}];return r;}
test('coverage counts attempts, completed checks and result channels separately; failed sources are not empty successes',()=>{
 const r=research();contract.validateCommerceResponse('research',r);const v=comparisonChannels(r);assert.equal(v.invalid,false);assert.equal(v.requested,3);assert.equal(v.completed,1);assert.equal(v.withListings,1);assert.equal(v.incomplete,2);assert.equal(v.rows.find(r=>r.source==='ebay_us').method,'No request sent');assert.equal(v.rows.find(r=>r.source==='snkrdunk').state,'Check unavailable');
 r.platforms[1].status='no_results';assert.equal(comparisonChannels(r).completed,2);assert.equal(comparisonChannels(r).withListings,1);
});
test('single-source results do not claim full multi-channel coverage; invalid routing metadata is rejected',()=>{
 const r=research();r.platforms=r.platforms.slice(0,1);assert.equal(comparisonChannels(r).requested,1);assert.equal(comparisonChannels(r).rows.find(r=>r.source==='ebay_us').state,'Not requested');
 r.platforms.push({...r.platforms[0]});assert.equal(comparisonChannels(r).invalid,true);
 for(const method of ['API+captcha-bypass','fake']){const v=research();v.platforms[0].method=method;assert.throws(()=>contract.validateCommerceResponse('research',v));}
 const v=research();v.platforms[0].duration_ms=-1;assert.throws(()=>contract.validateCommerceResponse('research',v));
});

test('real comparison component displays channel coverage and explicit missing connections',()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),{createRequire}=require('node:module');
 const file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx'),load=createRequire(file),exports={};
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{exports,require:n=>n.endsWith('.module.css')?new Proxy({},{get:(_,k)=>String(k)}):n.startsWith('@/')?load(path.resolve(__dirname,'../src',n.slice(2))):load(n),console,Date});
 const r=research(),html=renderToStaticMarkup(React.createElement(exports.default,{initialSection:"all",research:r,offers:r.offers,cardId:r.card_id,clock:Date.parse(r.checked_at)}));
 for(const text of ['Cross-channel search coverage','3 channels requested','1 completed','1 channels returned listings','No request sent','Check unavailable','Missing results do not mean no listings exist','How grades and certificate checks affect comparison','PSA 10, PSA 9, BGS 10 and raw cards belong to separate groups','Matching only the grade does not match the card identity'])assert.ok(html.includes(text),text);
});

test('active SNKRDUNK-only private scope uses action budgets without seeds or wider marketplace access',()=>{
 const e={...enabled(),POKEMON_COMMERCE_BETA_CRAWL:'snkrdunk_readonly_v1'},s=sidecar.configuration(e);
 assert.deepEqual(s.args.filter((v,i)=>s.args[i-1]==='--source'),['snkrdunk']);
 assert.equal(s.args[s.args.indexOf('--source-request-budget')+1],'12');
 assert.equal(s.args[s.args.indexOf('--source-window-seconds')+1],'70');
 for(const flag of ['--research-action-budget','--research-only','--approved-source-routing'])assert.ok(s.args.includes(flag));
 for(const flag of ['--snkr-seed-url','--snkr-sitemap-url','--browser-renderer','--allow-live-ebay-browse','--allow-live-buyship','--allow-live-psa'])assert.equal(s.args.includes(flag),false);
});

test('Shopify opt-in stays private and read-only without changing the existing crawl scope or grants',()=>{
 const {enabled:shopifyEnabled}=require('../src/lib/pokemon/shopifyCatalogServer.cjs'),e={...enabled(),POKEMON_COMMERCE_BETA_CRAWL:'snkrdunk_readonly_v1'};
 assert.equal(shopifyEnabled(e),false);assert.equal(shopifyEnabled({...e,POKEMON_SHOPIFY_CATALOG_ENABLED:'true'}),true);assert.deepEqual(scope.betaScope({...e,POKEMON_SHOPIFY_CATALOG_ENABLED:'true'}).researchSources,['snkrdunk']);
 for(const update of [{K_SERVICE:'creator-ui'},{POKEMON_CREATOR_BETA_MODE:'false'},{POKEMON_COMMERCE_BNS_ENABLED:'true'},{POKEMON_COMMERCE_PSA_ENABLED:'true'},{POKEMON_SHOPIFY_CATALOG_ENABLED:'yes'}])assert.throws(()=>shopifyEnabled({...e,POKEMON_SHOPIFY_CATALOG_ENABLED:'true',...update}));
 for(const op of ['select','handoff','recheck-handoff','psa','order','payment'])assert.equal(contract.publicReadOperationAllowed(op,{...e,POKEMON_SHOPIFY_CATALOG_ENABLED:'true'}),false);
});
test('a crawl that ran and found nothing is reported as an empty search, not as a source that failed to answer',()=>{
 // Production record 2026-11-12: en SV03.5 199/165 returned both sources as "blocked" and the board said "Didn’t respond".
 const r=research();r.offers=[];r.platforms=[{source:'mercari',status:'blocked',method:'crawl',duration_ms:900,reason_code:'public_search_has_no_listing_links',message:'OFFLINE no links'},{source:'snkrdunk',status:'blocked',method:'crawl',duration_ms:700,reason_code:'query_mapping_required',message:'OFFLINE no match'}];
 contract.validateCommerceResponse('research',r);const v=comparisonChannels(r),row=s=>v.rows.find(x=>x.source===s);
 assert.equal(v.invalid,false);assert.equal(row('snkrdunk').state,'No matching listings');assert.equal(row('mercari').state,'No listings shown');
 assert.equal(row('snkrdunk').answered,true);assert.equal(row('mercari').reason_code,'public_search_has_no_listing_links');
 // Neither is counted as a completed source: the answer is still not listing evidence.
 assert.equal(v.completed,0);assert.equal(v.incomplete,2);assert.equal(row('snkrdunk').success,false);
 // A real failure keeps its own state: a block without a known empty-search reason, a timeout, or a restricted read.
 for(const p of [{status:'blocked',reason_code:'public_read_window_expired'},{status:'blocked'},{status:'unavailable',reason_code:'query_mapping_required'}]){
  const f=research();f.offers=[];f.platforms=[{source:'mercari',method:'crawl',duration_ms:5,message:'OFFLINE',...p}];
  const failed=comparisonChannels(f).rows.find(x=>x.source==='mercari');assert.equal(failed.state,'Check unavailable');assert.equal(failed.answered,false);}
});
test('the listings board names an empty search and shows its reason instead of "Didn’t respond"',()=>{
 const source=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../src/components/creator/pokemon/shopper/MobileAgent.tsx'),'utf8');
 assert.match(source,/row\.state==="No matching listings"\)return \{text:"No matching listings"/);assert.match(source,/row\.state==="No listings shown"\)return \{text:"No listings shown"/);
 assert.match(source,/state\.note&&<small className=\{s\.channelNote\}>/);
});
