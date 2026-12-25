"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
function board(){const m={exports:{}},source=fs.readFileSync(path.resolve(__dirname,'../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx'),'utf8'),code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,Date,Set,Map,require(id){if(id==='react'||id==='react/jsx-runtime')return require(id);if(id.endsWith('.css'))return new Proxy({},{get:(_t,k)=>String(k)});if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));throw Error('Unexpected '+id);}});return props=>React.createElement(m.exports.default,props);}
test('actual comparison renders separate currencies, merchant IDs, direct images, disclosure and no purchase controls',t=>{
 const p=product({cert:'12345678',description:'Stock photo; certificate number will vary.'});p.media.push({type:'image',url:'https://cdn.shopify.com/s/files/1/0001/files/shared-back.png'});const r=normalizeCatalog({products:[p,product({id:'2',shop:'2',currency:'JPY'})]},card);
 const board=require('./helpers/comparisonBoardHarness.cjs')({offers:r.offers,cardId:card.card_id,research:r,clock:Date.now(),onShopifyDetail(){}});
 t.after(()=>board.dispose());
 assert.doesNotMatch(board.html,/<img\b/);
 board.expandListingPhotos();
 const markup=board.html;
 assert.match(markup,/Shopify stores/);assert.match(markup,/Synthetic seller 1/);assert.match(markup,/Shared catalog product images/);assert.match(markup,/seller\/copy unconfirmed/);assert.match(markup,/Merchant discloses stock photos/);assert.match(markup,/certificate numbers may vary/);assert.match(markup,/USD/);assert.match(markup,/JPY/);assert.match(markup,/Check listing/);assert.doesNotMatch(markup,/Lowest in this sample/);assert.doesNotMatch(markup,/Select listing|Check BNS quote|Read number from listing photos/);assert.match(markup,/src="https:\/\/cdn.shopify.com/);assert.doesNotMatch(markup,/\/_next\/image|media_path/);
});

test('actual mobile comparison keeps a later independent response fresh without moving the quote clock',()=>{
 const clock=Date.now(),oldClock=clock-120000;
 function render(age){
  const r=normalizeCatalog({products:[product()]},card,{now:clock-age}),flow={research:null,clock:oldClock,grade:'10',pending:'',error:'',currency:'JPY',country:'HK',rows:[],certificateResults:{}},a={flow,shopify:{research:r,pending:false,error:'',notice:'',detail(){}},card,sheet:'compare',cards:[],messages:[],bookmarks:[],history:[],compareIds:[],feedback:{},ready:true,pending:'',error:'',thread:null};
  const file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/MobileAgent.tsx'),m={exports:{}},source=fs.readFileSync(file,'utf8'),code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,empty=()=>null;
  vm.runInNewContext(code,{module:m,exports:m.exports,Date,Set,Map,Intl,require(id){
   if(id==='react'||id==='react/jsx-runtime')return require(id);
   if(id==='lucide-react')return new Proxy({},{get:()=>empty});
   if(id==='next/link')return {__esModule:true,default:empty};
   if(id==='./useMobileAgent')return {__esModule:true,default:()=>a};
   if(id==='./OfferEvidenceBoard')return {__esModule:true,default:board()};
   if(id.endsWith('/LiveCollector'))return {CurrentCards:({children})=>children,CatalogArtwork:empty};
   if(id.endsWith('.css'))return new Proxy({},{get:(_t,k)=>String(k)});
   if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));
   if(id.startsWith('.'))return {__esModule:true,default:empty};
   if(id==='react-dom')return {flushSync:run=>run()};
   throw Error('Unexpected '+id);
  }});
  const markup=renderToStaticMarkup(React.createElement(m.exports.default,{browsingBeta:true,readOnlyOffers:true,shopifyEnabled:true}));
  assert.equal(flow.clock,oldClock,'quote lifecycle clock must not be rewritten');return markup;
 }
 const current=render(1000);assert.doesNotMatch(current,/Freshness unreported/);assert.match(current,/<button type="button">Check listing &amp; photos<\/button>/);
 // A listing past the 60-second price window stays on screen, says how old it is, and offers a live re-read of that
 // one variant instead of buying options. It is no longer a dead row.
 const expired=render(120000);assert.match(expired,/Checked [^<]*· recheck price/);assert.doesNotMatch(expired,/Price check expired/);
 assert.match(expired,/<button type="button">Recheck price &amp; photos<\/button>/);
});
