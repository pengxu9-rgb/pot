'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const s=require('../src/lib/pokemon/shopifyCatalog.cjs'),server=require('../src/lib/pokemon/shopifyCatalogServer.cjs'),{shopifyCoverage}=require('../src/lib/pokemon/shopifyCoverage.cjs');
const {validateCommerceRequest,validateCommerceResponse}=require('../src/lib/pokemon/commerceContract.cjs'),{canSelectForTarget}=require('../src/lib/pokemon/offerEvidence.cjs');
const harness=require('./helpers/shopifyHookHarness.cjs'),{card,product,response}=require('./shopifyCatalogSamples.cjs');
const normalize=products=>s.normalizeCatalog({products},card);
function single(options={}){const p=product(options);p.variants[0].title+=' Single card';return p;}
const req=()=>({card_id:card.card_id,query:'Charizard PSA 10',platforms:['shopify']});

test('bounded search asks for 20 clusters once; product exploration uses the same fixed API and profile',async()=>{
 for(const productRead of [false,true]){const p=single(),calls=[],r=await server.query({...req(),...(productRead?{shopify_product_request:{product_id:p.id}}:{})},{card,fetchImpl:async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify(productRead?{result:{structuredContent:{product:p}}}:response([p])));}});
  assert.equal(calls.length,1);assert.equal(calls[0].url,server.ENDPOINT);const b=JSON.parse(calls[0].options.body);assert.equal(b.params.arguments.meta['ucp-agent'].profile,server.PROFILE);
  assert.equal(b.params.name,productRead?'get_product':'search_catalog');assert.deepEqual(b.params.arguments.catalog[productRead?'id':'pagination'],productRead?p.id:{limit:20});
  validateCommerceResponse('research',r);assert.equal(canSelectForTarget(r.offers[0],card.card_id),false);assert.deepEqual(r.forwarders,[]);
 }
});

test('product exploration retains multiple merchants, variants and grade cohorts without promoting shared product identity',()=>{
 const p=single(),other=single({id:'2',shop:'2'});other.variants[0].title=other.variants[0].title.replace('PSA 10','PSA 9');p.variants.push(other.variants[0]);
 const r=s.normalizeCatalog({product:p},card,{product:{product_id:p.id}});validateCommerceResponse('research',r);assert.equal(r.offers.length,2);assert.equal(shopifyCoverage(r.offers,card.card_id).reportedStores,2);
 for(const o of r.offers){assert.equal(o.shopify_catalog.product_id,p.id);assert.equal(o.identity_status,'unverified_candidate');assert.equal(o.grade.certificate_verified,false);assert.equal(canSelectForTarget(o,card.card_id),false);}
 assert.equal(shopifyCoverage(r.offers,card.card_id).multiStoreCandidateGroups,0);
 assert.throws(()=>s.normalizeCatalog({product:other},card,{product:{product_id:p.id}}),/shopify_product_changed/);
});

test('new request cannot weaken exact-variant binding or enter another platform/history lane',()=>{
 const p=product(),productRead={...req(),shopify_product_request:{product_id:p.id}};validateCommerceRequest('research',productRead);
 for(const bad of [{...productRead,platforms:['snkrdunk']},{...productRead,conversation:{id:'saved'}},{...productRead,shopify_request:{product_id:p.id,variant_id:p.variants[0].id,merchant_id:p.variants[0].seller.id}},{...productRead,shopify_product_request:{product_id:'https://127.0.0.1/private'}},{...productRead,shopify_product_request:{product_id:p.id,url:'https://other.example.org'}}])assert.throws(()=>validateCommerceRequest('research',bad));
 assert.throws(()=>s.normalizeCatalog({product:p},card,{detail:{product_id:p.id,variant_id:p.variants[0].id,merchant_id:'gid://shopify/Shop/2'}}),/shopify_listing_changed/);
});

test('normalization bounds 60 variants and refuses excess rather than presenting a silently truncated market',()=>{
 const p=single();p.variants=Array.from({length:60},(_,i)=>single({id:String(i+1)}).variants[0]);assert.equal(normalize([p]).offers.length,60);
 p.variants.push(single({id:'61'}).variants[0]);assert.throws(()=>normalize([p]),/shopify_result_limit/);
});

test('unstructured single-card and package wording never supplies a listing quantity',()=>{
 for(const title of ['PSA 10 Single card','3 card lot PSA10','3枚セット PSA10','1001 card lot','1.5 card lot','2 packs of Single card PSA10','2×単品1枚 PSA10','単品1枚×2 PSA10','2x单张卡 PSA10','两份单张卡']){const p=product();p.variants[0].title=title;const r=normalize([p]);assert.equal(r.offers[0].listing_quantity,null);assert.equal(shopifyCoverage(r.offers,card.card_id).quantityClaims,0);assert.equal(shopifyCoverage(r.offers,card.card_id).multiStoreCandidateGroups,0);}
 const forged=normalize([product()]);forged.offers[0].listing_quantity=1;assert.throws(()=>validateCommerceResponse('research',forged));
 for(const lot of [1,null]){const legacy=normalize([product()]);legacy.offers[0].lot_quantity=lot;assert.throws(()=>validateCommerceResponse('research',legacy));assert.equal(shopifyCoverage(legacy.offers,card.card_id).multiStoreCandidateGroups,0);}
});

test('coverage counts merchants separately, distinguishes images and requires a compatible fresh candidate group',()=>{
 const a=single(),b=single({id:'2',shop:'1'}),c=single({id:'3',shop:'2'}),d=single({id:'4',shop:'3'});b.variants[0].media=[];c.variants[0].media=[];c.media=[];d.variants[0].title=d.variants[0].title.replace('Japanese','English');
 const r=normalize([a,b,c,d]),v=shopifyCoverage([...r.offers,r.offers[0]],card.card_id);
 assert.equal(v.listings,4);assert.equal(v.reportedStores,3);assert.equal(v.variantImages,2);assert.equal(v.sharedImagesOnly,1);assert.equal(v.missingImages,1);assert.equal(v.identityConflicts,1);assert.equal(v.multiStoreCandidateGroups,0);assert.equal(v.exactPrinting,0);
 const expired=shopifyCoverage(r.offers,card.card_id,Date.now()+120000);assert.equal(expired.currentAvailable,0);assert.equal(expired.multiStoreCandidateGroups,0);
 for(const mutate of [o=>{o.listing_quantity=null;},o=>{o.currency='JPY';},o=>{o.grade.value='9';},o=>{o.availability='unavailable';}]){const rows=structuredClone(r.offers.slice(0,3));mutate(rows[2]);assert.equal(shopifyCoverage(rows,card.card_id).multiStoreCandidateGroups,0);}
 assert.equal(shopifyCoverage(r.offers,'another-card').multiStoreCandidateGroups,0);
});

test('product action replaces the prior view without history and a single-variant recheck still pins all three coordinates',async t=>{
 const p=single(),other=single({id:'2',shop:'2'});p.variants.push(other.variants[0]);const calls=[];
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(op,payload)=>{calls.push({op,payload});if(calls.length===1)return normalize([single()]);if(calls.length===2)return s.normalizeCatalog({product:p},card,{product:{product_id:p.id}});return normalize([single()]);}}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.product(h.value.research.offers[0]);await h.settle();
 assert.equal(calls.length,2);assert.equal(calls[1].payload.shopify_request,undefined);assert.equal(calls[1].payload.shopify_product_request.product_id,p.id);assert.equal(calls[1].payload.conversation,undefined);assert.equal(h.value.research.offers.length,2);assert.equal(h.value.released,null);
 h.value.detail(h.value.research.offers[0]);await h.settle();assert.equal(calls[2].payload.shopify_product_request,undefined);assert.equal(Object.keys(calls[2].payload.shopify_request).length,3);
});

test('released, hidden and late product callbacks cannot revive a merchant response or start stale reads',async t=>{
 for(const reason of ['pagehide','hide']){let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return normalize([single()]);}}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();const old=h.value.research.offers[0],stale=h.value.product;h[reason]();await h.settle();stale(old);await h.settle();assert.equal(calls,1);
  // Navigating away clears the list. A background tab keeps its completed list but a stale product callback still starts nothing.
  if(reason==='pagehide')assert.equal(h.value.research,null);else assert.equal(h.value.research.offers[0],old);}
 let resolve,n=0;const pending=new Promise(r=>resolve=r),h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++n===1?normalize([single()]):pending}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.product(h.value.research.offers[0]);await h.settle();assert.equal(h.value.research,null);assert.equal(h.value.released.reason,'product');h.hide();resolve(normalize([single()]));await h.settle();assert.equal(h.value.research,null);assert.equal(h.value.released.reason,'hidden');
});

test('actual board shows coverage and product exploration without a cheapest badge, purchase control or retained merchant copy',()=>{
 const m={exports:{}},source=fs.readFileSync(path.resolve(__dirname,'../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx'),'utf8'),code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,Date,Set,Map,require(id){if(id==='react'||id==='react/jsx-runtime')return require(id);if(id.endsWith('.css'))return {__esModule:true,default:new Proxy({},{get:(_,k)=>String(k)})};if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));throw Error(id);}});
 const r=normalize([single(),single({id:'2',shop:'2'})]),render=props=>renderToStaticMarkup(React.createElement(m.exports.default,{initialSection:"all",cardId:card.card_id,onShopifyProduct(){},onShopifyDetail(){},...props}));
 const live=render({offers:r.offers,research:r});assert.match(live,/2 listings · 2 reported stores/);assert.match(live,/Find other stores/);assert.match(live,/What Shopify shared/);assert.match(live,/0 exact printings verified/);assert.doesNotMatch(live,/Lowest in this sample|Select listing|Check BNS quote/);
 const cleared=render({offers:[],shopifyReleased:{count:2,reason:'product'}});assert.match(cleared,/Refresh Shopify to see the full list again/);assert.doesNotMatch(cleared,/Synthetic seller|cdn\.shopify|Find other stores|What Shopify shared|gid:\/\/shopify/);
});

test('unmount clears the live binding and old product/detail callbacks cannot start reads',async()=>{
 let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return normalize([single()]);}}});await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
 const offer=h.value.research.offers[0],product=h.value.product,detail=h.value.detail,check=h.value.check;h.dispose();product(offer);detail(offer);await check(card.card_id,'PSA 10');await h.settle();assert.equal(calls,1);
});

test('grade ambiguity is evidence review, not a card identity conflict',()=>{
 const p=single();p.variants[0].title+=' ungraded candidate';const r=normalize([p]),v=shopifyCoverage(r.offers,card.card_id);assert.equal(v.identityConflicts,0);assert.equal(v.needsReview,1);assert.equal(v.multiStoreCandidateGroups,0);
});
