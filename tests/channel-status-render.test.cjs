"use strict";
// Renders the real MobileAgent channel strip for a research response, so the wording a shopper sees for each source
// outcome is tested as behaviour rather than by reading the component's source text.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const samples=require('./commerceSamples.cjs'),contract=require('../src/lib/pokemon/commerceContract.cjs');
const NO_MATCH='No matching listing could be established. Include the card number and set, or paste the exact product URL.';
const NO_LINKS='The public search page did not expose listing links. This does not establish that no listings exist.';
const UNREADABLE='The marketplace search page could not be read, so this card could not be searched there. Retry later.';
function research(platforms){
 const r=samples.research();r.forwarders=[];r.offers=[];
 r.source_readiness=['ebay_us','mercari','snkrdunk'].map(source=>({source,status:source==='ebay_us'?'not_configured':'enabled',method:source==='ebay_us'?'none':'crawl',listing_read_enabled:source!=='ebay_us',photo_display:source==='ebay_us'?'not_approved':'authorized_only',blocker:source==='ebay_us'?'source_access_required':null,message:'OFFLINE fixture readiness'}));
 r.platforms=platforms;contract.validateCommerceResponse('research',r);return r;
}
function strip(r){
 const card={card_id:r.card_id,name:'Charizard ex',language:'ja',set_code:'SV4A',collector_number:'349/190'};
 const flow={research:r,clock:Date.now(),grade:'',pending:'',error:'',currency:'JPY',country:'HK',rows:[],certificateResults:{}};
 const a={flow,shopify:{research:null,pending:false,error:'',notice:'',hidden:false,readState:'never',detail(){},product(){}},card,sheet:'compare',cards:[],messages:[],bookmarks:[],history:[],compareIds:[],feedback:{},ready:true,pending:'',error:'',thread:null};
 const file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/MobileAgent.tsx'),m={exports:{}},empty=()=>null;
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,Date,Set,Map,Intl,require(id){
  if(id==='react'||id==='react/jsx-runtime')return require(id);
  if(id==='lucide-react')return new Proxy({},{get:()=>empty});
  if(id==='next/link')return {__esModule:true,default:empty};
  if(id==='./useMobileAgent')return {__esModule:true,default:()=>a};
  if(id.endsWith('/LiveCollector'))return {CurrentCards:({children})=>children,CatalogArtwork:empty};
  if(id.endsWith('.css'))return new Proxy({},{get:(_t,k)=>String(k)});
  if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));
  if(id.startsWith('.'))return {__esModule:true,default:empty};
  if(id==='react-dom')return {flushSync:run=>run()};
  throw Error('Unexpected '+id);
 }});
 const html=renderToStaticMarkup(React.createElement(m.exports.default,{browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk','mercari'],shopifyEnabled:false}));
 const section=/<section[^>]*aria-label="Channel status"[^>]*>(.*?)<\/section>/s.exec(html);assert.ok(section,'channel strip rendered');
 const rows=Object.fromEntries([...section[1].matchAll(/<li[^>]*><strong>([^<]+)<\/strong>(.*?)<\/li>/gs)].map(m=>[m[1],m[2].replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim()]));
 return rows;
}
test('a source that could tie no listing to the card says so with the backend reason; an unreadable search page still says it did not respond',()=>{
 const rows=strip(research([
  {source:'snkrdunk',status:'blocked',method:'crawl',duration_ms:700,reason_code:'query_mapping_required',message:NO_MATCH},
  {source:'mercari',status:'blocked',method:'crawl',duration_ms:900,reason_code:'public_search_has_no_listing_links',message:NO_LINKS}]));
 assert.equal(rows.SNKRDUNK,'No matching listings No listing here could be matched to this card.');assert.equal(rows.Mercari,'No listings shown No listing could be read for this card here. That does not prove none exist.');
 for(const text of Object.values(rows)){assert.doesNotMatch(text,/Didn’t respond/);assert.doesNotMatch(text,/Searched/,'the note never claims a search ran');}
 const failed=strip(research([
  {source:'snkrdunk',status:'blocked',method:'crawl',duration_ms:700,reason_code:'public_search_unavailable',message:UNREADABLE},
  {source:'mercari',status:'unavailable',method:'crawl',duration_ms:8000,message:'OFFLINE timeout'}]));
 const retry='Didn’t respond Refresh selected marketplaces to try again.';
 assert.equal(failed.SNKRDUNK,retry);assert.equal(failed.Mercari,retry);
 const empty=strip(research([{source:'snkrdunk',status:'no_results',method:'crawl',duration_ms:5,message:'OFFLINE'},{source:'mercari',status:'ok',method:'crawl',duration_ms:5,message:'OFFLINE'}]));
 assert.equal(empty.SNKRDUNK,'No listings found in this check');
});
