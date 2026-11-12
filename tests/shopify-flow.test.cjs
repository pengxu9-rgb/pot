"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const harness=require('./helpers/shopifyHookHarness.cjs');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const fresh=(c=card,p=product())=>normalizeCatalog({products:[p]},c);
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
test('actual Shopify hook uses the nonpersistent request without a conversation or history recovery round trip',async t=>{
 const calls=[],h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(op,p)=>{calls.push({op,p});return fresh();}}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'Charizard PSA 10');await h.settle();
 assert.equal(h.value.research.offers.length,1);assert.equal(calls.length,1);assert.equal(calls[0].op,'commerce/research');assert.deepEqual(Array.from(calls[0].p.platforms),['shopify']);assert.equal(calls[0].p.conversation,undefined);
});
test('expiry purges prices and images; backgrounding keeps the completed list; neither makes a network request',async t=>{
 for(const mode of ['expire','hide']){let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return fresh();}}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();assert.ok(h.value.research);const rows=h.value.research;h[mode]();await h.settle();
  if(mode==='expire')assert.equal(h.value.research,null);else{assert.equal(h.value.research,rows,'a tab switch keeps the list the shopper was reading');assert.equal(h.value.hidden,true);h.show();await h.settle();assert.equal(h.value.research,rows);}
  assert.equal(calls,1);}
});
test('reset or hiding aborts old IO and refuses a late result from another printing',async t=>{
 for(const mode of ['reset','hide']){const old=deferred();let signal;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_p,s)=>{signal=s;return old.promise;}}});t.after(()=>h.dispose());await h.settle();const pending=h.value.check(card.card_id,'PSA 10');await h.settle();if(mode==='reset')h.value.reset();else h.hide();assert.equal(signal.aborted,true);old.resolve(fresh());await pending;await h.settle();assert.equal(h.value.research,null);assert.equal(h.value.pending,false);}
});
test('disabling access aborts in-flight work and an old enabled callback cannot restore or start results',async t=>{
 const old=deferred();let calls=0;const props={enabled:true,transport:async()=>{calls++;return old.promise;}},h=harness('shopper/useShopifyCatalog.ts',{props});t.after(()=>h.dispose());await h.settle();const stale=h.value.check,pending=stale(card.card_id,'PSA 10');await h.settle();props.enabled=false;h.render();await h.settle();old.resolve(fresh());await pending;await h.settle();assert.equal(h.value.research,null);assert.equal(h.value.pending,false);await stale(card.card_id,'PSA 10');assert.equal(calls,1);
});
test('exact variant detail retains all identity coordinates and reports a changed price without holding the old response',async t=>{
 const calls=[],h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(op,p)=>{calls.push({op,p});return fresh(card,product({amount:calls.length===1?10000:12000}));}}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();const old=h.value.research.offers[0];h.value.detail(old);await h.settle();
 assert.equal(calls.length,2);assert.equal(calls[1].p.shopify_request.variant_id,old.shopify_catalog.variant_id);assert.equal(calls[1].p.shopify_request.merchant_id,old.shopify_catalog.merchant_id);assert.equal(calls[1].p.shopify_request.product_id,old.shopify_catalog.product_id);assert.equal(h.value.research.offers[0].price_minor,12000);assert.match(h.value.notice,/changed/);
});
test('failed detail clears former results rather than displaying them as a successful fresh check',async t=>{
 let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{if(++n===1)return fresh();throw Error('source unavailable');}}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.detail(h.value.research.offers[0]);await h.settle();assert.equal(h.value.research,null);assert.match(h.value.error,/unavailable/);assert.equal(n,2);
});
test('the actual hook rejects a valid but substituted product, merchant or variant response for detail',async t=>{
 for(const change of [{id:'2'},{shop:'2'}]){let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>fresh(card,product(++n===1?{}:change))}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.detail(h.value.research.offers[0]);await h.settle();assert.equal(h.value.research,null);assert.match(h.value.error,/selected merchant and variant/);}
});
test('the actual mobile journey starts both primary channels before either finishes and clears Shopify on panel close',async t=>{
 const crawl=deferred(),shop=deferred(),calls=[];
 const flow={running:{current:false},grade:'',pending:'',error:'',research:null,country:'HK',region:'',bindingKey:'',reset(){flow.research=null;},setGrade(v){flow.grade=v;},setCountry(){},setRegion(){},async researchOffers(p){calls.push({channel:'crawl',p});flow.running.current=true;await crawl.promise;flow.running.current=false;}};
 const api=async(op,p)=>{if(op==='bootstrap')return{};if(['bookmark-list','chat-list'].includes(op))return[];if(op==='commerce/research'){calls.push({channel:'shopify',p});return shop.promise;}throw Error('Unexpected '+op);};
 const h=harness('shopper/useMobileAgent.ts',{props:{browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk'],shopifyEnabled:true},api,dependencies:{'../live/useCommerceFlow':{__esModule:true,default:()=>flow},'../live/useConversationCommerce':{__esModule:true,default:()=>()=>{}}}});t.after(()=>h.dispose());await h.settle();
 const pending=h.value.researchCard(card,[],'10');await h.settle();assert.deepEqual(calls.map(r=>r.channel),['crawl','shopify']);assert.equal(calls[1].p.conversation,undefined);assert.equal(calls[1].p.card_id,card.card_id);
 h.value.setSheet(null);await h.settle();shop.resolve(fresh());crawl.resolve();await pending;await h.settle();assert.equal(h.value.shopify.research,null);
});
test('a read list stays on screen for ten minutes while the buying freshness window stays sixty seconds',()=>{
 const fs=require('node:fs'),path=require('node:path'),catalog=require('../src/lib/pokemon/shopifyCatalog.cjs');
 assert.equal(catalog.TTL,60000);assert.equal(catalog.DISPLAY_TTL,600000);
 const hook=fs.readFileSync(path.resolve(__dirname,'../src/components/creator/pokemon/shopper/useShopifyCatalog.ts'),'utf8');
 // The release timer runs on the display window; the server-side choice and handoff checks still bind to TTL.
 assert.match(hook,/Date\.parse\(research\.checked_at\)\+DISPLAY_TTL-Date\.now\(\)/);assert.doesNotMatch(hook,/checked_at\)\+TTL-/);
 for(const file of ['shopifyBuying.cjs','shopifyBnsBridge.cjs']){const text=fs.readFileSync(path.resolve(__dirname,'../src/lib/pokemon',file),'utf8');assert.match(text,/TTL/);assert.doesNotMatch(text,/DISPLAY_TTL/);}
});
test('a row older than sixty seconds stays on screen and can be re-read as one exact variant',async t=>{
 const calls=[],aged=()=>normalizeCatalog({products:[product()]},card,{now:Date.now()-120000});
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(op,p)=>{calls.push(p);return calls.length===1?aged():fresh();}}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();
 const stale=h.value.research.offers[0];assert.ok(Date.parse(stale.fresh_until)<Date.now(),'fixture row is past its price window');assert.equal(h.value.released,null);
 h.value.detail(stale);await h.settle();
 assert.equal(calls.length,2);assert.deepEqual(JSON.parse(JSON.stringify(calls[1].shopify_request)),{product_id:stale.shopify_catalog.product_id,variant_id:stale.shopify_catalog.variant_id,merchant_id:stale.shopify_catalog.merchant_id});
 assert.ok(Date.parse(h.value.research.offers[0].fresh_until)>Date.now(),'the re-read row is current again');
 // The ten-minute display window still releases the list without any automatic request.
 h.expire();await h.settle();assert.equal(h.value.research,null);assert.equal(h.value.released.reason,'expired');assert.equal(calls.length,2);
});
