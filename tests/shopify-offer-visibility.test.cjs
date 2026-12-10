'use strict';
// Synthetic observations only; execute the actual production components without
// overriding their initial status filter. No browser, provider or persisted data.
const test=require('node:test'),assert=require('node:assert/strict'),React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const board=require('./helpers/comparisonBoardHarness.cjs'),component=require('./helpers/shopifyBuyingUiHarness.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {clock,listing}=require('./comparisonQualitySamples.cjs');
const {comparisonQuality,qualityOffers}=require('../src/lib/pokemon/comparisonQuality.cjs');
const rows=()=>normalizeCatalog({products:[product({amount:20000}),product({id:'2',shop:'2',amount:1})]},card,{now:clock});
const label=n=>n.props['aria-label'];
const html=n=>renderToStaticMarkup(n);

test('production default displays unverified Shopify observations with on-demand images without ranking or pins',t=>{
 const r=rows(),h=board({offers:r.offers,research:r,cardId:card.card_id,clock,requestedPsaGrade:'10',onShopifyDetail(){}});t.after(()=>h.dispose());
 assert.equal(h.find(n=>n.type==='article').length,2);assert.match(h.html,/Synthetic seller 1/);assert.doesNotMatch(h.html,/<img\b/);h.expandListingPhotos();assert.match(h.html,/src="https:\/\/cdn\.shopify\.com/);
 assert.match(h.html,/Shopify stores · Needs checking/);assert.match(h.html,/Listings that need checking are shown without a price rank/);assert.match(h.html,/Check the finish and edition/);assert.match(h.html,/Certificate number missing/);
 assert.doesNotMatch(h.html,/Lowest in this sample|Pin to compare|Price range/);
 assert.equal(h.find(n=>n.type==='select'&&label(n)==='Offer status filter')[0].props.value,'all');
 const quality=comparisonQuality(r.offers,card.card_id,clock,{},'10');assert.equal(quality.counts.available,0);assert.equal(quality.counts.review,2);
 assert.deepEqual(qualityOffers(quality,{},card.card_id,clock),[],'UI visibility cannot relax the strict default comparison gate');
});

test('comparable-only and platform filters explain hidden Shopify rows and explicit reveal changes only the view',t=>{
 const r=rows();let reveals=0;const h=board({offers:r.offers,research:r,cardId:card.card_id,clock,requestedPsaGrade:'10',shopifyReturnedCount:2,onShopifyReveal(){reveals++;}});t.after(()=>h.dispose());
 h.filter('Offer status filter','available');assert.equal(h.find(n=>n.type==='article').length,0);assert.match(h.html,/2 Shopify listings/);assert.match(h.html,/0 shown · 2 hidden by filters/);
 h.filter('Marketplace filter','mercari');h.filter('Offer sort order','price');h.click('Show Shopify listings');
 assert.equal(reveals,1);assert.equal(h.find(n=>n.type==='article').length,2);
 for(const [name,value]of [['Offer status filter','all'],['Marketplace filter','shopify'],['Offer sort order','source']])assert.equal(h.find(n=>n.type==='select'&&label(n)===name)[0].props.value,value);
 assert.match(h.html,/Looking for PSA 10/);assert.doesNotMatch(h.html,/Lowest in this sample|Pin to compare/);
});

test('a new catalog target resets hidden view filters and shows its own unverified observations',t=>{
 const r=rows(),h=board({offers:r.offers,research:r,cardId:card.card_id,clock,requestedPsaGrade:'10'});t.after(()=>h.dispose());
 h.filter('Offer status filter','available');h.filter('Marketplace filter','mercari');assert.equal(h.find(n=>n.type==='article').length,0);
 const next={...card,card_id:'en:SV4A:349/190:holo',language:'en'},research=normalizeCatalog({products:[product({id:'3',language:'English'})]},next,{now:clock});
 h.update({offers:research.offers,research,cardId:next.card_id});assert.equal(h.find(n=>n.type==='article').length,1);assert.match(h.html,/Synthetic seller 1/);
 assert.equal(h.find(n=>n.type==='select'&&label(n)==='Offer status filter')[0].props.value,'all');assert.equal(h.find(n=>n.type==='select'&&label(n)==='Marketplace filter')[0].props.value,'all');
 assert.doesNotMatch(h.html,/listing [12],/);assert.match(h.html,/Shopify stores listing 3,/);assert.doesNotMatch(h.html,/#3</,'no Shopify variant number as visible text');assert.match(h.html,/Looking for PSA 10/);
});

test('each explicit reveal may navigate again; card changes and released or pending reads cancel delayed navigation',t=>{
 for(const cancel of ['card','hidden','expired','pending']){
  const r=rows(),h=board({offers:r.offers,research:r,cardId:card.card_id,clock,shopifyReturnedCount:2});t.after(()=>h.dispose());
  const ref=h.find(n=>n.type==='section'&&label(n)==='Shopify stores listings')[0].ref,calls=[];
  ref.current={getBoundingClientRect(){return {height:100};},scrollIntoView(){calls.push('scroll');},focus(){calls.push('focus');}};
  h.filter('Offer status filter','available');h.click('Show Shopify listings');assert.deepEqual(calls,['scroll','focus']);
  h.click('Show Shopify listings');assert.deepEqual(calls,['scroll','focus','scroll','focus'],'repeat clicks navigate even when every view filter is already settled');calls.length=0;
  // A currency-filtered view can briefly contain no rows while its parent
  // processes reveal. That intent must not survive a new context/source read.
  ref.current=null;h.update({offers:[],shopifyReturnedCount:2});h.click('Show Shopify listings');
  if(cancel==='card')h.update({cardId:'en:SV4A:349/190:holo'});
  else if(cancel==='pending')h.update({shopifyPending:true,shopifyReturnedCount:0});
  else h.update({shopifyReturnedCount:0,shopifyReleased:{count:2,reason:cancel}});
  ref.current={getBoundingClientRect(){return {height:100};},scrollIntoView(){calls.push('scroll');},focus(){calls.push('focus');}};
  h.update({offers:r.offers,cardId:card.card_id,shopifyPending:false,shopifyReleased:null,shopifyReturnedCount:2});
  assert.deepEqual(calls,[],cancel+' must not navigate on a later independent arrival');
 }
});

test('a new reveal works for the fresh row left by a partial recheck, while a changed release cancels older intent',t=>{
 const r=rows(),release={count:1,reason:'recheck'},h=board({offers:[r.offers[0]],research:r,cardId:card.card_id,clock,shopifyReturnedCount:1,shopifyReleased:release});t.after(()=>h.dispose());
 const ref=h.find(n=>n.type==='section'&&label(n)==='Shopify stores listings')[0].ref,calls=[];
 ref.current={getBoundingClientRect(){return {height:100};},scrollIntoView(){calls.push('scroll');},focus(){calls.push('focus');}};
 h.click('Show Shopify listings');h.click('Show Shopify listings');assert.deepEqual(calls,['scroll','focus','scroll','focus']);
 assert.equal(h.find(n=>n.type==='article').length,1);assert.match(h.html,/Refresh Shopify to see the other listings again/);calls.length=0;
 ref.current=null;h.update({offers:[]});h.click('Show Shopify listings');
 h.update({shopifyReleased:{count:2,reason:'recheck'}});ref.current={getBoundingClientRect(){return {height:100};},scrollIntoView(){calls.push('scroll');},focus(){calls.push('focus');}};
 h.update({offers:[r.offers[0]]});assert.deepEqual(calls,[],'a newly published partial-recheck release cannot consume an older click');
 h.click('Show Shopify listings');assert.deepEqual(calls,['scroll','focus'],'a fresh click can reveal the current partial-recheck row');
});

test('price sort ranks only qualified offers and keeps unverified Shopify source order',t=>{
 const r=rows(),qualified=[listing('high',{price_minor:11000}),listing('low',{price_minor:10000})],h=board({offers:[...qualified,...r.offers],research:r,cardId:card.card_id,clock,requestedPsaGrade:'10'});t.after(()=>h.dispose());
 h.filter('Offer sort order','price');const shop=h.find(n=>n.type==='article'&&label(n).startsWith('Shopify'));
 assert.deepEqual(shop.map(n=>label(n).split(',')[0]),['Shopify stores listing 1','Shopify stores listing 2']);
 assert.ok(shop.every(n=>!/Lowest in this sample|Pin to compare|Price range/.test(html(n))));
 assert.match(h.html,/Lowest in this sample/);assert.match(h.html,/Price range/);
});

test('visible excluded and sold Shopify observations keep buying-path guards disabled',t=>{
 const r=normalizeCatalog({products:[product({id:'1'}),product({id:'2',number:'348/190'}),product({id:'3',available:false})]},card,{now:clock});let choices=0;
 const h=board({offers:r.offers,research:r,cardId:card.card_id,clock,requestedPsaGrade:'10',onShopifyChoose(){choices++;}});t.after(()=>h.dispose());
 for(const section of ['Needs checking','Excluded from comparison','Sold or unavailable'])assert.match(h.html,new RegExp('Shopify stores · '+section));
 for(const article of h.find(n=>n.type==='article')){const id=label(article).split(',')[0],buttons=[];function walk(n){if(Array.isArray(n))n.forEach(walk);else if(React.isValidElement(n)){if(n.type==='button'&&n.props.children==='Buying options')buttons.push(n);walk(n.props.children);}}walk(article);assert.equal(buttons.length,1);assert.equal(!!buttons[0].props.disabled,!id.endsWith(' 1'));if(buttons[0].props.disabled)buttons[0].props.onClick();}
 assert.equal(choices,0);assert.doesNotMatch(h.html,/Lowest in this sample|Pin to compare/);
});

test('expired and hidden results leave only a data-free explicit reread state',t=>{
 for(const reason of ['expired','hidden']){const r=rows();let reads=0;const h=board({offers:r.offers,research:r,cardId:card.card_id,clock,shopifyReturnedCount:2,onShopifyReadAgain(){reads++;}});t.after(()=>h.dispose());
  h.update({offers:[],research:undefined,shopifyReturnedCount:0,shopifyReleased:{count:2,reason}});
  assert.doesNotMatch(h.html,/Synthetic seller|cdn\.shopify|<article|<img|gid:\/\/|\$200|\$0\.01/);assert.match(h.html,reason==='expired'?/Shopify prices expired/:/Shopify listings were cleared while you were away/);
  assert.equal(h.find(n=>n.type==='button'&&n.props.children==='Show Shopify listings').length,0);assert.equal(reads,0);h.click('Refresh Shopify');assert.equal(reads,1);
 }
});

test('actual mobile forwards full Shopify count across currency filtering, preserves grade and avoids a contradictory empty message',t=>{
 const r=rows();r.offers.forEach(o=>{o.currency='HKD';o.grade={kind:'unknown',company:null,value:null,certificate_verified:false};});let sourceReads=0;
 const flow={research:{...r,offers:[listing('primary',{grade:{kind:'slab',company:'PSA',value:'9'}})],platforms:[],source_readiness:[]},clock,grade:'10',pending:'',error:'',currency:'JPY',country:'HK',rows:[],certificateResults:{}},a={flow,shopify:{research:r,pending:false,error:'',notice:'',hidden:false,detail(){},product(){},check(){sourceReads++;}},card,sheet:'compare',cards:[],messages:[],bookmarks:[],history:[],compareIds:[],feedback:{},ready:true,pending:'',error:'',thread:null};
 const empty=()=>null,Board=()=>null,dependencies={'next/link':{__esModule:true,default:empty},'lucide-react':new Proxy({},{get:()=>empty}),'./useMobileAgent':{__esModule:true,default:()=>a},'./useShopifyChoice':{__esModule:true,default:()=>({pending:false})},'./OfferEvidenceBoard':{__esModule:true,default:Board},'./ShopifyBuyingPaths':{__esModule:true,default:empty},'./OfferJourney':{__esModule:true,default:empty},'../live/LiveCollector':{CurrentCards:({children})=>children,CatalogArtwork:empty},'../live/PsaCertificate':{__esModule:true,default:empty},'../live/CertificateEvidence':{__esModule:true,default:empty},'../live/BnsReview':{__esModule:true,default:empty}};
 const ui=component('MobileAgent.tsx',{browsingBeta:true,readOnlyOffers:true,shopifyEnabled:true},dependencies);t.after(()=>ui.dispose());
 let props=ui.find(n=>n.type===Board)[0].props;assert.equal(props.offers.length,3);assert.equal(props.shopifyReturnedCount,2);assert.doesNotMatch(ui.html,/No matching candidates returned|No listings found in this check/);
 function walk(n,out=[]){if(Array.isArray(n))n.forEach(v=>walk(v,out));else if(React.isValidElement(n)){if(n.type==='select')out.push(n);walk(n.props.children,out);}return out;}
 walk(props.controls).find(n=>label(n)==='Offer currency').props.onChange({target:{value:'JPY'}});ui.update({});props=ui.find(n=>n.type===Board)[0].props;assert.equal(props.offers.length,1);assert.equal(props.shopifyReturnedCount,2);assert.doesNotMatch(ui.html,/No matching candidates returned|No listings found in this check/);
 props.onShopifyReveal();ui.update({});props=ui.find(n=>n.type===Board)[0].props;assert.equal(props.offers.length,3);assert.equal(props.requestedPsaGrade,'10');assert.equal(flow.grade,'10');assert.equal(sourceReads,0,'reveal is view-only, never an automatic read');
});
