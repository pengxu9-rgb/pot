'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const localRequire=createRequire(path.resolve(__dirname,'../package.json')),ts=localRequire('typescript'),React=localRequire('react'),{renderToStaticMarkup}=localRequire('react-dom/server');
const {sellerPhotoEvidence}=require('../src/lib/pokemon/sellerPhotoEvidence.cjs');
const samples=require('./commerceSamples.cjs'),{readiness}=require('./sourceReadinessSamples.cjs');
const before='2026-10-24T11:55:00Z',clock=Date.parse('2026-10-24T12:00:00Z'),cardId='ja:S8B:279/184:holo';
function listing(id){return {offer_id:id,source:'mercari',native_id:id,title:'Synthetic listing '+id,url:'https://jp.mercari.com/item/'+id,price_minor:10000,currency:'JPY',availability:'available',observed_at:before,fresh_until:'2026-10-24T12:10:00Z',scope:'listing',listing_status:'on_sale',evidence_ref:'synthetic:evidence:first',identity_status:'unverified_candidate',grade:{company:'PSA',value:'10',kind:'slab',certificate_verified:false},certificate:{number_claim:null,status:'number_missing',physical_authenticity:'not_verified'}};}
function photo(offer,overrides={}){return {media_path:'/api/creator/pokemon/seller-photo/'+'a'.repeat(64),role:'listing_photo',source:offer.source,listing_id:offer.native_id,listing_url:offer.url,evidence_ref:'synthetic:evidence:first',observed_at:before,...overrides};}
function board(offers,mode='on_demand_research'){
 const file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx'),m={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,require(id){if(id.endsWith('.module.css'))return {__esModule:true,default:new Proxy({},{get:(_,key)=>String(key)})};if(id.startsWith('@/lib/'))return localRequire(path.resolve(__dirname,'../src/lib',id.slice(6)));return localRequire(id);},Date,Intl});
 return renderToStaticMarkup(React.createElement(m.exports.default,{initialSection:"all",offers,cardId,clock,mode,research:{...samples.research(),card_id:cardId,checked_at:before,offers,source_readiness:readiness()}}));
}
test('only exact-listing, same-origin and observed photo bindings can render',()=>{
 const first=listing('seller1'),good=photo(first),wrapped={...first,seller_photos:{state:'available',items:[good]}};
 assert.equal(sellerPhotoEvidence(wrapped,clock).state,'available');
 for(const patch of [
  {media_path:'https://i.ebayimg.com/images/g/image.jpg'}, {media_path:'//evil.example/photo.png'},
  {media_path:good.media_path+'?token=secret'},{media_path:'/api/creator/pokemon/seller-photo/../private'},
  {media_path:'/api/creator/pokemon/seller-photo/'+'A'.repeat(64)},
  {listing_id:'seller2'},{listing_url:'https://jp.mercari.com/item/seller2'},{source:'ebay_us'},
  {role:'front'},{observed_at:'2026-10-25T11:55:00Z'},{observed_at:'not-a-date'},{evidence_ref:''}
 ])assert.equal(sellerPhotoEvidence({...wrapped,seller_photos:{state:'available',items:[{...good,...patch}]}},clock).state,'unavailable',JSON.stringify(patch));
 assert.equal(sellerPhotoEvidence({...wrapped,seller_photos:{state:'available',items:[good,good]}},clock).state,'unavailable');
 assert.equal(sellerPhotoEvidence({...wrapped,seller_photos:{state:'available',items:Array.from({length:9},()=>good)}},clock).state,'unavailable');
 assert.equal(sellerPhotoEvidence({...first,listing_photos:[{url:'https://i.ebayimg.com/images/g/real.jpg'}]}).state,'unavailable');
});
test('two listing observations stay separate while unsupported media envelopes produce no image request',()=>{
 const first=listing('seller1'),second={...listing('seller2'),availability:'sold_out',seller_photos:{state:'unavailable',reason:'delivery_unavailable'}};
 first.seller_photos={state:'available',items:[photo(first)]};const html=board([first,second]);
 assert.match(html,/mercari/i); assert.match(html,/seller1/); assert.match(html,/seller2/);
 assert.equal(sellerPhotoEvidence(first,clock).state,'available','the presentation guard is not a delivery grant');
 assert.match(html,/synthetic:evidence:first/);assert.match(html,/Sold \/ unavailable/);
 assert.match(html,/No photos of this offered copy were extracted/);assert.match(html,/Record matching and photos do not authenticate/);
 assert.doesNotMatch(html,/Seller front|Seller back|Slab photo|verified authentic/i);
 assert.equal((html.match(/<img /g)||[]).length,0);assert.equal(html.includes(photo(first).media_path),false,'private beta has no approved same-origin seller-media backend');
});
test('missing, malformed, and raw remote photos produce no browser image request',()=>{
 const raw={...listing('one'),listing_photos:[{url:'https://static.mercdn.net/item/detail/orig/photos/a.jpg'}]};
 const invalid={...listing('two'),seller_photos:{state:'available',items:[photo(listing('two'),{listing_id:'one'})]}};
 const html=board([raw,invalid]);assert.equal((html.match(/<img /g)||[]).length,0);
 assert.match(html,/No photos of this offered copy were extracted/);assert.match(html,/Authenticity not verified/);assert.doesNotMatch(html,/static\.mercdn\.net/);
});

test('expired, future, mismatched evidence and non-listing scope never emit photos',()=>{
 const o=listing('scope'),item=photo(o);
 for(const patch of [{scope:'summary'},{observed_at:'2026-10-24T12:05:00Z'},{fresh_until:'2026-10-24T11:59:00Z'},{fresh_until:null},{evidence_ref:'mismatched'}])
  assert.equal(sellerPhotoEvidence({...o,...patch,seller_photos:{state:'available',items:[item]}},clock).state,'unavailable');
 const altered=photo(o,{observed_at:'2026-10-24T11:54:59Z'});
 assert.equal(sellerPhotoEvidence({...o,seller_photos:{state:'available',items:[altered]}},clock).state,'unavailable');
});
test('synthetic offer fixtures never render test images as actual seller photos',()=>{
 const o=listing('test-only');o.seller_photos={state:'available',items:[photo(o)]};
 o.listing_photos=[{url:'https://static.mercdn.net/item/detail/orig/photos/test_1.jpg',role:'listing_photo',listing_url:o.url,evidence_ref:o.evidence_ref,observed_at:before}];
 assert.match(board([o]),/<img /,'a valid listing attachment and explicit display authority exercise the supported photo path');
 const html=board([o],'synthetic_fixture');assert.doesNotMatch(html,/<img /);assert.equal(html.includes(photo(o).media_path),false);
});

test('supported listing attachments need display authority and retain the exact listing provenance',()=>{
 const o=listing('supported');o.listing_photos=[{url:'https://static.mercdn.net/item/detail/orig/photos/supported_1.jpg',role:'listing_photo',listing_url:o.url,evidence_ref:o.evidence_ref,observed_at:before}];
 const html=board([o]);assert.equal((html.match(/<img /g)||[]).length,2);
 assert.match(html,/physical-copy connection unverified/);assert.match(html,/Photo source: synthetic:evidence:first · https:\/\/jp\.mercari\.com\/item\/supported/);
 assert.match(html,/Record matching and photos do not authenticate/);
});

test('gone, withdrawn, unknown status and contradictory seller stock do not display photos',()=>{
 const o=listing('stock'),item=photo(o);
 for(const patch of [{availability:'withdrawn'},{availability:'unavailable'},{listing_status:'gone'},{listing_status:'trading'},{listing_status:undefined},{listing_status:'sold_out',availability:'available'},{listing_status:'on_sale',availability:'sold_out'}])
  assert.equal(sellerPhotoEvidence({...o,...patch,seller_photos:{state:'available',items:[item]}},clock).state,'unavailable');
 assert.equal(sellerPhotoEvidence({...o,listing_status:'sold_out',availability:'sold_out',seller_photos:{state:'available',items:[item]}},clock).state,'available');
});
