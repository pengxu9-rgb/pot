'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {merchantCheckoutUrl,normalizeCatalog,validateShopifyEvidence}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {card,now,product}=require('./shopifyCatalogSamples.cjs');
const {prepareBnsHandoff}=require('../src/lib/pokemon/shopifyBnsBridge.cjs');
const root='https://synthetic-cards.example.org',id='gid://shopify/ProductVariant/90071992547409931234';
test('checkout accepts only the source exact-variant single-unit merchant cart link without Number coercion',()=>{
 const url=root+'/cart/90071992547409931234:1';assert.equal(merchantCheckoutUrl(url,root,id),url);
 assert.equal(merchantCheckoutUrl(url+'?checkout',root,id),url+'?checkout');
 assert.equal(merchantCheckoutUrl(url+'?payment=shop_pay',root,id),url+'?payment=shop_pay');
 for(const query of ['?payment=other','?payment=shop_pay&payment=shop_pay'])assert.equal(merchantCheckoutUrl(url+query,root,id),null);
 for(const u of [root+'/cart/90071992547409931235:1',root+'/cart/90071992547409931234:2',root+'/cart/90071992547409931234:1,2:1',root+'/products/card',root+'/cart/90071992547409931234:1?return_to=https://other.example.org',root+'/cart/90071992547409931234:1?checkout&checkout','https://other.example.org/cart/90071992547409931234:1',root+'/admin',root+'/cart/90071992547409931234%3A1',url+'#other',url+'?discount=changed'])assert.equal(merchantCheckoutUrl(u,root,id),null,u);
});
function current(){const p=product({id:'90071992547409931234'}),v=p.variants[0];Object.assign(v,{checkout_url:root+'/cart/90071992547409931234:1',eligible:{native_checkout:true},requires:{selling_plan:false,components:false}});return normalizeCatalog({products:[p]},card,{now}).offers[0];}
test('normalizer preserves a source checkout, and none for a subscription, a bundle or a missing link',()=>{
 const offer=current();assert.equal(offer.shopify_catalog.checkout_url,root+'/cart/90071992547409931234:1');validateShopifyEvidence(offer);
 const p=product(),link=()=>normalizeCatalog({products:[p]},card,{now}).offers[0].shopify_catalog.checkout_url;
 // native_checkout is about checkout without a redirect, and an absent requirement is no requirement.
 for(const changes of [{eligible:{native_checkout:false}},{eligible:undefined},{requires:{}},{requires:undefined}]){Object.assign(p.variants[0],{checkout_url:root+'/cart/1:1'},changes);assert.equal(link(),root+'/cart/1:1',JSON.stringify(changes));}
 for(const requires of [{selling_plan:true,components:false},{selling_plan:false,components:true}]){p.variants[0].requires=requires;assert.equal(link(),null);}
 p.variants[0].requires={};for(const missing of [undefined,null,''])  {p.variants[0].checkout_url=missing;assert.equal(link(),null);}
 const bad=structuredClone(offer);bad.shopify_catalog.checkout_url=root+'/cart/2:1';assert.throws(()=>validateShopifyEvidence(bad));
 const legacy=structuredClone(offer);delete legacy.shopify_catalog.checkout_url;validateShopifyEvidence(legacy);
});
test('BNS manual handoff binds fresh source and destination without making a provider call or quote',async()=>{
 for(const destination of [{country:'HK'},{country:'US',state:'CA'}]){
  const offer=current(),v=await prepareBnsHandoff({card_id:card.card_id,offer,destination,now});
  assert.equal(v.status,'manual');assert.equal(v.handoff.product_url,offer.url);assert.deepEqual(v.handoff.offer,offer);assert.deepEqual(v.handoff.destination,destination);assert.equal(v.handoff.quote,null);assert.equal(v.handoff.order_created,false);assert.equal(v.handoff.purchasable,false);assert.equal(v.handoff.purchase_action,null);
  if(destination.country==='US'){assert.equal(v.code,'global_guest_entry_pending');assert.equal(v.entry_url,'https://global.buynship.com/');}
 }
});
test('BNS manual path refuses stale, sold, foreign seller, bad destination and aborted continuation',async()=>{
 const base={card_id:card.card_id,destination:{country:'US',state:'CA'},now};
 for(const patch of [{fresh_until:new Date(now).toISOString()},{availability:'sold_out'},{price_minor:null},{card_id:'en:OTHER:1:holo'},{seller:{...current().seller,url:'https://foreign.example.org'}}])assert.equal((await prepareBnsHandoff({...base,offer:{...current(),...patch}})).status,'unavailable');
 for(const destination of [{country:'US'},{country:'US',state:'CA',postal_code:'90210'},{country:'JP'},{country:'HK',state:'CA'}])assert.equal((await prepareBnsHandoff({...base,offer:current(),destination})).status,'unavailable');
 const c=new AbortController();c.abort();await assert.rejects(prepareBnsHandoff({...base,offer:current(),signal:c.signal}));
});
test('manual BNS packet rejects contradictory variant URL without rewriting the source URL',async()=>{
 const offer=current(),base={card_id:card.card_id,destination:{country:'HK'},now};
 function withUrl(url){const v=structuredClone(offer);v.url=url;v.identity_evidence.listing_url=url;for(const p of v.listing_photos)p.listing_url=url;return v;}
 for(const query of ['?variant=2','?variant=90071992547409931234&variant=2','?Variant=90071992547409931234'])assert.equal((await prepareBnsHandoff({...base,offer:withUrl(root+'/products/card'+query)})).status,'unavailable');
 const url=root+'/products/card?variant=90071992547409931234';
 const value=await prepareBnsHandoff({...base,offer:withUrl(url)});assert.equal(value.status,'manual');assert.equal(value.handoff.product_url,url);
});
test('new choice path is exact and cannot introduce an order/payment or generic merchant proxy route',()=>{
 const {apiPattern}=require('../cloud/pokemon/runtime/api-path.cjs');
 assert.equal(apiPattern.test('/api/creator-agent/pokemon-collector/shopify-choice'),true);
 for(const suffix of ['shopify-choice/extra','shopify-choice?url=https://elsewhere.example.org','shopify-choice/order','shopify-choice/payment','shopify-quote','order','payment'])assert.equal(apiPattern.test('/api/creator-agent/pokemon-collector/'+suffix),false,suffix);
});
test('buying capability remains private and opt-in while legacy execution/provider guards remain closed',()=>{
 const scope=require('../src/lib/pokemon/betaScope.cjs'),{enabled}=require('../src/lib/pokemon/shopifyBuyingServer.cjs'),{publicReadOperationAllowed}=require('../src/lib/pokemon/commerceContract.cjs');
 const e={K_SERVICE:scope.SERVICE,GOOGLE_CLOUD_PROJECT:scope.PROJECT,POKEMON_CREATOR_BETA_MODE:'true',POKEMON_CREATOR_GOOGLE_ONLY:'true',POKEMON_CREATOR_STATE_DRIVER:'gcs',POKEMON_CREATOR_STATE_BUCKET:scope.STATE_BUCKET,POKEMON_CREATOR_STATE_NAMESPACE:'beta-v1',POKEMON_CREATOR_IMAGE_DRIVER:'gcs',POKEMON_CREATOR_IMAGE_BUCKET:scope.IMAGE_BUCKET,POKEMON_CREATOR_IMAGE_NAMESPACE:'ui-20261013-full-ea57651c',POKEMON_CREATOR_CATALOG_URL:scope.CATALOG_URL,POKEMON_CREATOR_CATALOG_AUDIENCE:scope.CATALOG_AUDIENCE,...Object.fromEntries(['POKEMON_CREATOR_TEST_MODE','POKEMON_CREATOR_SYNTHETIC_DEMO','POKEMON_CREATOR_MANUAL_RESEARCH','POKEMON_PHYSICAL_FIXTURE_ENABLED','POKEMON_COMMERCE_FIXTURE','POKEMON_COMMERCE_BNS_ENABLED','POKEMON_COMMERCE_PSA_ENABLED','POKEMON_COMMERCE_BNS_URL_PREVIEW'].map(k=>[k,'false'])),POKEMON_COMMERCE_MANAGED_SIDECAR:'true',POKEMON_COMMERCE_CRAWL_ENABLED:'true',POKEMON_COMMERCE_BETA_CRAWL:'snkrdunk_readonly_v1',POKEMON_SHOPIFY_CATALOG_ENABLED:'true'};
 assert.equal(enabled(e),false);const on={...e,POKEMON_SHOPIFY_BUYING_ENABLED:'true'};assert.equal(enabled(on),true);assert.equal(scope.betaScope(on).shopifyBuying,true);
 for(const change of [{K_SERVICE:'creator-ui'},{POKEMON_CREATOR_BETA_MODE:'false'},{POKEMON_SHOPIFY_CATALOG_ENABLED:'false'},{POKEMON_SHOPIFY_BUYING_ENABLED:'yes'},{POKEMON_COMMERCE_BNS_ENABLED:'true'},{POKEMON_COMMERCE_PSA_ENABLED:'true'}])assert.throws(()=>enabled({...on,...change}));
 for(const operation of ['select','handoff','recheck-handoff','psa','order','payment'])assert.equal(publicReadOperationAllowed(operation,on),false,operation);
});
