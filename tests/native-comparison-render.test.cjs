'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const localRequire=createRequire(path.resolve(__dirname,'../package.json')),ts=localRequire('typescript'),React=localRequire('react'),{renderToStaticMarkup}=localRequire('react-dom/server');
const {comparisonRecords,canChooseComparison}=require('../src/lib/pokemon/comparisonRecords.cjs');
const native=require('./fixtures/native-comparison.json');
function load(relative,stubs={}){const filename=path.resolve(__dirname,'../src/components/creator',relative),moduleValue={exports:{}},compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;vm.runInNewContext(compiled,{exports:moduleValue.exports,module:moduleValue,require(id){if(id in stubs)return stubs[id];if(id.endsWith('.module.css'))return {__esModule:true,default:new Proxy({},{get:(_,key)=>String(key)})};if(id.startsWith('@/lib/'))return localRequire(path.resolve(__dirname,'../src/lib',id.slice('@/lib/'.length)));if(id.startsWith('.')){const file=path.resolve(path.dirname(filename),id+'.tsx');if(fs.existsSync(file))return load(path.relative(path.resolve(__dirname,'../src/components/creator'),file),stubs);}return localRequire(id);},Date,Intl,Set,Map});return moduleValue.exports;}
const ComparisonBlock=load('PokemonCards.tsx').ComparisonBlock;
function renderMobile(comparison,overrides={},browsingBeta=false,props={}){const message={id:'current',role:'assistant',status:'accepted',text:'Recorded comparison',cards:[],comparison},state={ready:true,pending:'',error:'',thread:{workspace:{result:{candidate_cards:[],preferences:{}}}},messages:[message],cards:[],history:[],bookmarks:[],compareIds:[],feedback:{},latestCatalogMessage:message,sheet:null,budget:null,budgetCurrency:null,gradePreference:'',flow:{research:null,receipt:null,country:'HK',region:'',bindingKey:''},...overrides};const component=load('pokemon/shopper/MobileAgent.tsx',{'next/link':{__esModule:true,default:({children,...props})=>React.createElement('a',props,children)},'./useMobileAgent':{__esModule:true,default:()=>state},'./useShopifyChoice':{__esModule:true,default:()=>null},'../live/LiveCollector':{CurrentCards:({children})=>children,CatalogArtwork:()=>null},'../live/PsaCertificate':{__esModule:true,default:()=>null},'../live/BnsReview':{__esModule:true,default:()=>null}}).default;return renderToStaticMarkup(React.createElement(component,{...props,browsingBeta}));}
test('actual deployed native record DTO renders in mobile and classic without invented enriched metadata',()=>{assert.equal(native.schema,'pokemon.card-comparison.v1');assert.equal('catalog_facts' in native.left,false);for(const html of [renderMobile(native),renderToStaticMarkup(React.createElement(ComparisonBlock,{comparison:native,onDetails(){},disabled:false}))]){for(const side of ['left','right']){const record=native[side].records[0];assert.ok(html.includes(record.name));assert.ok(html.includes(record.collector_number));}assert.match(html,/Rarity and illustrator are not supplied/);assert.doesNotMatch(html,/undefined|NaN/);}assert.equal(comparisonRecords(native,'left')[0].card_id,native.left.records[0].card_id);assert.equal(canChooseComparison(native,'left',native.left.records[0].card_id),true);assert.equal(canChooseComparison(native,'left',native.right.records[0].card_id),false);});
test('restored, missing, malformed and truncated comparisons render honestly and cannot acquire choice authority',()=>{for(const edit of [c=>{delete c.left.records;},c=>{c.left.records=null;},c=>{c.left.records=[{}];},c=>{delete c.schema;}]){const value=structuredClone(native);edit(value);assert.doesNotThrow(()=>renderMobile(value));assert.doesNotThrow(()=>renderToStaticMarkup(React.createElement(ComparisonBlock,{comparison:value,onDetails(){},disabled:true})));assert.equal(canChooseComparison(value,'left',native.left.records[0].card_id),false);}for(const status of ['not_found','refinement_needed','release_confirmation_needed']){const c=structuredClone(native);c.left.status=status;assert.equal(canChooseComparison(c,'left',c.left.records[0].card_id),false);}const truncated=structuredClone(native);truncated.left.records_truncated=true;assert.equal(canChooseComparison(truncated,'left',truncated.left.records[0].card_id),false);assert.match(renderMobile(truncated),/Results truncated/);});
test('actual mobile renderer retains readiness, historical and preference-refresh gates',()=>{const message={id:'current',role:'assistant',status:'accepted',text:'Native comparison',cards:[],comparison:native,comparisonNeedsRefresh:true};for(const state of [{ready:false},{pending:'agent'},{latestCatalogMessage:{id:'newer'}},{messages:[message]}]){const controls=[...renderMobile(native,state).matchAll(/<button[^>]*>Inspect this record<\/button>/g)].map(m=>m[0]);assert.equal(controls.length,2);assert.ok(controls.every(html=>html.includes('disabled=""')));}assert.ok([...renderMobile(native).matchAll(/<button[^>]*>Inspect this record<\/button>/g)].every(m=>!m[0].includes('disabled')));});
test('focused native record links to exact-ID existing catalog details without fabricating credits',()=>{const card=comparisonRecords(native,'right')[0],message={id:'focus',role:'assistant',status:'accepted',text:'Inspect exact record',cards:[card]};const html=renderMobile(null,{messages:[message],latestCatalogMessage:message,thread:{id:'comparison-chat',workspace:{result:{candidate_cards:[card],preferences:{}}}}});assert.ok(html.includes('/creator/pokemon-collector/card/'+encodeURIComponent(card.card_id)+'?conversation=comparison-chat'));assert.match(html,/Open current catalog details and credits/);});
test('recovery Refresh is disabled during Stop and pending reads, then enabled when idle',()=>{for(const pending of ['stopping','history','agent','']){const html=renderMobile(null,{error:'Refresh this conversation before continuing.',pending}),button=html.match(/<button[^>]*>Refresh conversation<\/button>/)?.[0];assert.ok(button);assert.equal(button.includes('disabled=""'),!!pending);}});

test('browsing beta renderer offers catalog and saved history without seller or provider entry points',()=>{const html=renderMobile(null,{},true);assert.match(html,/INVITE-ONLY BROWSING BETA/);assert.match(html,/30-day history/);assert.match(html,/Private account history · retained for 30 days/);assert.match(html,/>Shortlist</);assert.doesNotMatch(html,/Compare buying options|Find Pikachu PSA 10 seller claims|>Listings<|Open Buy/);});
test('beta collecting preferences do not promise seller-price or certificate checks',()=>{const beta=renderMobile(null,{sheet:'preferences'},true);assert.match(beta,/Budget and grade are collecting preferences/);assert.match(beta,/does not check seller prices, delivered costs or PSA certificates/);assert.match(beta,/Your saved cards stay in place/);assert.doesNotMatch(beta,/Seller asking prices, provider quotes and final shipping are reviewed separately|clears the active listing and quote choices/);const staging=renderMobile(null,{sheet:'preferences'});assert.match(staging,/Seller asking prices, provider quotes and final shipping are reviewed separately/);assert.match(staging,/clears the active listing and quote choices/);});

test("the private shopper renders the pilot review from its existing research and keeps saving catalog-only",()=>{
 const {card,product}=require("./shopifyCatalogSamples.cjs");
 const {listing}=require("./comparisonQualitySamples.cjs");
 const {readiness}=require("./sourceReadinessSamples.cjs");
 const {normalizeCatalog}=require("../src/lib/pokemon/shopifyCatalog.cjs");
 const clock=Date.now(),observed_at=new Date(clock).toISOString();
 const exact=listing("101",{source:"snkrdunk",offer_id:"snkrdunk:101",observed_at,
   fresh_until:new Date(clock+60000).toISOString(),
   url:"https://snkrdunk.com/apparels/204/used/101",price_minor:9000});
 const research={schema:"pokemon.agent-commerce.v1",mode:"on_demand_research",card_id:card.card_id,
   checked_at:new Date(clock).toISOString(),offers:[exact],forwarders:[],
   source_readiness:readiness({source:"snkrdunk"}),
   platforms:[{source:"snkrdunk",status:"researched",method:"crawl",message:"Offline test."}]};
 const state={card,sheet:"compare",budget:10000,budgetCurrency:"JPY",openCertificateEvidence(){},
   flow:{research,grade:"10",country:"HK",currency:"JPY",clock:clock-120000,bindingKey:""},
   shopify:{research:normalizeCatalog({products:[product()]},card,{now:clock})}};
 const props={readOnlyOffers:true,readOnlySources:["snkrdunk"],shopifyEnabled:true};
 const panel=html=>html.match(/<section[^>]+aria-label="Collecting decision"[\s\S]*?<\/section>/)?.[0]||"";
 const html=renderMobile(null,state,true,props);
 const current=panel(html);
 assert.match(html,/Read number from listing photos/);
 assert.match(current,/Japanese · SV4A · 349\/190 · holo/);
 assert.match(current,/1 listing needs checking before comparison/);
 assert.match(current,/9,000 item ask/);
 assert.match(current,/Delivered total<\/dt><dd>Unknown/);
 assert.match(current,/Save card to shortlist/);
 assert.doesNotMatch(current,/\/apparels\/|checkout|listing photos/i);
 assert.equal(panel(renderMobile(null,state,false,props)),"");
 assert.equal(panel(renderMobile(null,{...state,ready:false},true,props)),"");
 assert.equal(panel(renderMobile(null,{...state,card:{...card,card_id:"ja:SV4A:349/190:normal"}},true,props)),"");
 const released=panel(renderMobile(null,{...state,shopify:{research:null,released:{count:1,reason:"expired"}}},true,props));
 assert.match(released,/Some listing checks are incomplete/);
 assert.doesNotMatch(released,/1 listing needs checking/);
 const recheck=panel(renderMobile(null,{...state,flow:{...state.flow,recheckRequired:true}},true,props));
 assert.match(recheck,/Refresh listings/);
 assert.doesNotMatch(recheck,/9,000 item ask/);
 const saved=panel(renderMobile(null,{...state,bookmarks:[{id:"saved",card}]},true,props));
 assert.match(saved,/<button[^>]+disabled=""[^>]*>Card saved to shortlist/);
});

test('eBay-only comparison shows the listing without decision, selection, or certificate controls',()=>{
 const {card}=require('./shopifyCatalogSamples.cjs');
 const {listing}=require('./comparisonQualitySamples.cjs');
 const {readiness}=require('./sourceReadinessSamples.cjs');
 const clock=Date.now(),observed_at=new Date(clock).toISOString();
 const url='https://www.ebay.com/itm/123456789012';
 const offer=listing('123456789012',{source:'ebay_us',offer_id:'ebay_us:123456789012',url,
  currency:'USD',observed_at,fresh_until:new Date(clock+60000).toISOString()});
 const research={schema:'pokemon.agent-commerce.v1',mode:'on_demand_research',card_id:card.card_id,
  checked_at:observed_at,offers:[offer],forwarders:[],source_readiness:readiness({source:'ebay_us'}),
  platforms:[{source:'ebay_us',status:'researched',method:'api',message:'Offline test.'}]};
 const state={card,sheet:'compare',openCertificateEvidence(){},openCertificate(){},
  flow:{research,grade:'10',country:'US',currency:'USD',clock:clock-120000,bindingKey:''}};
 const html=renderMobile(null,state,true,{readOnlyOffers:true,readOnlySources:['ebay_us']});
 assert.ok(html.includes(url),'The eBay listing is visible');
 assert.doesNotMatch(html,/Collecting decision|Select listing|Select for review|Unavailable for selection|Read number from listing photos|Check certificate record|Look up a PSA certificate record/);
});

test('held conversations still render as unavailable without a resume control',()=>{
 const html=renderMobile(null,{sheet:'history',history:[{id:'held',title:'Held conversation',unavailable:true}]},true);
 const held=(html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)||[]).find(button=>button.includes("Held conversation"));
 assert.ok(held);
 assert.match(held,/<button[^>]+disabled=""[^>]*>/);
 assert.match(held,/Please try again later/);
});
