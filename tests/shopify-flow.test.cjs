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
test('an open view keeps a completed list across tab switches and timer ticks without reading again',async t=>{
 let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return fresh();}}});
 t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
 const shown=h.value.research;assert.equal(shown.offers.length,1);
 h.hide();await h.settle();h.expire();await h.settle();
 assert.equal(h.value.research,shown);assert.equal(h.value.hidden,true);
 h.show();await h.settle();assert.equal(h.value.research,shown);assert.equal(calls,1);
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
test('a failed detail read never presents the old row as a successful fresh check',async t=>{
 let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{if(++n===1)return fresh();throw Error('source unavailable');}}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();const list=h.value.research,row=list.offers[0];h.value.detail(row);await h.settle();assert.equal(n,2);
 // The list stays. The row is the same object with its original observation time, so it ages and goes stale as before,
 // and the shopper is told the recheck failed.
 assert.equal(h.value.research,list);assert.equal(h.value.research.offers[0],row);assert.equal(h.value.research.offers[0].observed_at,row.observed_at);
 assert.match(h.value.notice,/could not be rechecked/);assert.doesNotMatch(h.value.notice,/rechecked\. This is not/);
});
test('the actual hook rejects a valid but substituted product, merchant or variant response for detail',async t=>{
 for(const change of [{id:'2'},{shop:'2'}]){let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>fresh(card,product(++n===1?{}:change))}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();const list=h.value.research,row=list.offers[0];h.value.detail(row);await h.settle();assert.equal(n,2);
  // A substituted response is refused: no row is replaced and the failure is stated.
  assert.equal(h.value.research,list);assert.equal(h.value.research.offers[0],row);assert.match(h.value.notice,/could not be rechecked/);}
});
test('the actual mobile journey starts both primary channels before either finishes and clears Shopify on panel close',async t=>{
 const crawl=deferred(),shop=deferred(),calls=[];
 const flow={running:{current:false},grade:'',pending:'',error:'',research:null,country:'HK',region:'',bindingKey:'',reset(){flow.research=null;},setGrade(v){flow.grade=v;},setCountry(){},setRegion(){},async researchOffers(p){calls.push({channel:'crawl',p});flow.running.current=true;await crawl.promise;flow.running.current=false;}};
 const api=async(op,p)=>{if(op==='bootstrap')return{};if(['bookmark-list','chat-list'].includes(op))return[];if(op==='commerce/research'){calls.push({channel:'shopify',p});return shop.promise;}throw Error('Unexpected '+op);};
 const h=harness('shopper/useMobileAgent.ts',{props:{browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk'],shopifyEnabled:true},api,dependencies:{'../live/useCommerceFlow':{__esModule:true,default:()=>flow},'../live/useConversationCommerce':{__esModule:true,default:()=>()=>{}}}});t.after(()=>h.dispose());await h.settle();
 const pending=h.value.researchCard(card,[],'10');await h.settle();assert.deepEqual(calls.map(r=>r.channel),['crawl','shopify']);assert.equal(calls[1].p.conversation,undefined);assert.equal(calls[1].p.card_id,card.card_id);
 h.value.setSheet(null);await h.settle();shop.resolve(fresh());crawl.resolve();await pending;await h.settle();assert.equal(h.value.shopify.research,null);
});
test('the buying window stays sixty seconds and the board updates the age without purging prices',async t=>{
 const catalog=require('../src/lib/pokemon/shopifyCatalog.cjs');assert.equal(catalog.TTL,60000);
 let calls=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return fresh();}}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();
 const delays=h.timerDelays();assert.equal(delays.length,1);
 assert.ok(delays[0]>55000&&delays[0]<=60100,'re-render at the 60-second price window, got '+delays[0]);
 // Firing only the short timer re-renders the consumer (the board reads the clock on render) and releases nothing.
 const list=h.value.research,before=h.value.tick;h.advance(60100);await h.settle();
 assert.equal(h.value.tick,before+1);assert.equal(h.value.research,list);assert.equal(h.value.released,null);assert.equal(calls,1);
 // It keeps ticking once a minute so the shown age stays true, still without a request.
 assert.ok(h.timerDelays().some(ms=>ms<=60000));h.advance(60100);await h.settle();assert.equal(h.value.tick,before+2);assert.equal(calls,1);
 // The server-side choice and handoff checks bind to the 60-second TTL: an offer 61 seconds old is refused.
 const buying=require('../src/lib/pokemon/shopifyBuying.cjs'),old=normalizeCatalog({products:[product()]},card,{now:Date.now()-61000}).offers[0];
 assert.throws(()=>buying.eligibleOffer(old,Date.now()),/shopify_choice_evidence_expired/);assert.doesNotThrow(()=>buying.eligibleOffer(fresh().offers[0],Date.now()));
});
test('last observed prices survive ordinary focus and visibility changes, while page navigation clears them',async t=>{
 for(const event of ['visibilitychange','focus','pageshow','restore','pagehide','freeze']){
  let calls=0;
  const aged=()=>normalizeCatalog({products:[product()]},card,{now:Date.now()-11*60000});
  const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{calls++;return aged();}}});
  t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
  const shown=h.value.research;assert.equal(shown.offers.length,1);
  if(event==='restore')h.show('pageshow',true);
  else if(event==='pagehide'||event==='freeze')h.pagehide(event==='freeze');
  else{h.hide();await h.settle();h.show(event);}
  await h.settle();
  assert.equal(h.value.research,['restore','pagehide','freeze'].includes(event)?null:shown,event);
  assert.equal(calls,1);
 }
});
test('a row older than sixty seconds stays on screen and can be re-read as one exact variant',async t=>{
 const calls=[],aged=()=>normalizeCatalog({products:[product()]},card,{now:Date.now()-120000});
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(op,p)=>{calls.push(p);return calls.length===1?aged():fresh();}}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();
 const stale=h.value.research.offers[0];assert.ok(Date.parse(stale.fresh_until)<Date.now(),'fixture row is past its price window');assert.equal(h.value.released,null);
 h.value.detail(stale);await h.settle();
 assert.equal(calls.length,2);assert.deepEqual(JSON.parse(JSON.stringify(calls[1].shopify_request)),{product_id:stale.shopify_catalog.product_id,variant_id:stale.shopify_catalog.variant_id,merchant_id:stale.shopify_catalog.merchant_id});
 assert.ok(Date.parse(h.value.research.offers[0].fresh_until)>Date.now(),'the re-read row is current again');
 const refreshed=h.value.research;h.expire();await h.settle();assert.equal(h.value.research,refreshed);assert.equal(calls.length,2);
});
test('a recheck that answers after its list was released cannot bring the list back',async t=>{
 const late=deferred();let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++n===1?normalizeCatalog({products:[product(),product({id:'2',shop:'2'})]},card):late.promise}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();const row=h.value.research.offers[0];
 h.value.detail(row);await h.settle();assert.equal(h.value.pending,true);assert.equal(h.value.research.offers.length,2,'the list stays while one row is rechecked');
 // Navigating away while the recheck is still out invalidates its response.
 h.pagehide();await h.settle();assert.equal(h.value.research,null);
 late.resolve(normalizeCatalog({products:[product()]},card));await h.settle();await h.settle();
 assert.equal(h.value.research,null,'the late response is dropped');assert.equal(h.value.pending,false);assert.equal(n,2);
});
test('"find other stores" still needs a current row; only the exact-variant re-read may start from a stale one',async t=>{
 const calls=[],aged=()=>normalizeCatalog({products:[product()]},card,{now:Date.now()-120000});
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,p)=>{calls.push(p);return calls.length===1?aged():fresh();}}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();const stale=h.value.research.offers[0];
 h.value.product(stale);await h.settle();assert.equal(calls.length,1,'a product read does not start from a stale row');assert.equal(h.value.research.offers[0],stale);
 h.value.detail(stale);await h.settle();assert.equal(calls.length,2);assert.ok(calls[1].shopify_request);
 // Once that row is current again, the product read is available.
 h.value.product(h.value.research.offers[0]);await h.settle();assert.equal(calls.length,3);assert.ok(calls[2].shopify_product_request);
});
test('releasing the list ends a row re-read that is still out, so the panel is not left busy',async t=>{
 for(const outcome of ['resolve','reject']){
  const late=deferred();let n=0,signal;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_p,s)=>{signal=s;return ++n===1?normalizeCatalog({products:[product(),product({id:'2',shop:'2'})]},card):n===2?late.promise:fresh();}}});t.after(()=>h.dispose());await h.settle();
  await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.detail(h.value.research.offers[0]);await h.settle();assert.equal(h.value.pending,true);
  h.show('pageshow',true);await h.settle();
  assert.equal(h.value.research,null);assert.equal(signal.aborted,true,'the dead request is aborted');
  assert.equal(h.value.pending,false);assert.equal(h.value.notice,'');
  // A new read is accepted straight away rather than ignored until the old request settles.
  await h.value.check(card.card_id,'PSA 10');await h.settle();assert.equal(n,3);assert.ok(h.value.research);
  const shown=h.value.research;if(outcome==='resolve')late.resolve(fresh());else late.reject(Error('late failure'));await h.settle();await h.settle();
  assert.equal(h.value.research,shown,'the old answer changes nothing');assert.equal(h.value.notice,'');assert.equal(h.value.readState,'complete');
 }
});
test('a row observed more than ten minutes ago can be explicitly refreshed as the same merchant variant',async t=>{
 let n=0;
 const old=normalizeCatalog({products:[product(),product({id:'2',shop:'2'})]},card,{now:Date.now()-11*60000});
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++n===1?old:fresh(card,product({amount:12500}))}});
 t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
 const [stale,other]=h.value.research.offers;
 h.value.detail(stale);await h.settle();assert.equal(n,2);
 assert.equal(h.value.research.offers.find(o=>o.offer_id===stale.offer_id).price_minor,12500);
 assert.equal(h.value.research.offers.find(o=>o.offer_id===other.offer_id),other);
});
test('a same-card list refresh keeps the displayed prices through a failed read and replaces them on success',async t=>{
 let calls=0;const retry=deferred();
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{
  calls++;if(calls===2)return retry.promise;
  return fresh(card,product({amount:calls===1?10000:10700}));
 }}});
 t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
 const shown=h.value.research,stamp=shown.offers[0].observed_at;
 const refreshing=h.value.check(card.card_id,'PSA 10');await h.settle();assert.equal(h.value.pending,true);assert.equal(h.value.research,shown);
 retry.reject(Error('merchant unavailable'));await refreshing;await h.settle();
 assert.equal(h.value.pending,false);assert.equal(h.value.research,shown);assert.equal(h.value.research.offers[0].observed_at,stamp);
 assert.ok(h.value.error||h.value.notice);
 await h.value.check(card.card_id,'PSA 10');await h.settle();assert.equal(calls,3);assert.equal(h.value.research.offers[0].price_minor,10700);
});
test('starting a check for another printing discards the earlier prices before the new response arrives',async t=>{
 const next=deferred();let calls=0;const other={...card,card_id:'ja:SV4A:350/190:holo'};
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++calls===1?fresh():next.promise}});
 t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
 const reading=h.value.check(other.card_id,'PSA 10');await h.settle();assert.equal(h.value.research,null);
 next.resolve(fresh(other));await reading;await h.settle();assert.equal(h.value.research.card_id,other.card_id);
});
test('a recheck answer that arrives while the tab is hidden is not applied, and "Stop" during a recheck keeps the list',async t=>{
 const late=deferred();let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++n===1?normalizeCatalog({products:[product(),product({id:'2',shop:'2'})]},card):late.promise}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();const list=h.value.research;h.value.detail(list.offers[0]);await h.settle();
 // The answer lands before the visibility event is delivered.
 h.hide({dispatch:false});late.resolve(normalizeCatalog({products:[product({amount:12000})]},card));await h.settle();await h.settle();
 assert.equal(h.value.research,list);assert.equal(h.value.research.offers[0].price_minor,list.offers[0].price_minor,'no row was replaced from a hidden tab');assert.equal(h.value.readState,'interrupted');assert.equal(h.value.pending,false);
 // Stop: the re-read ends, the list stays. Outside a re-read, stop still releases as before.
 const hold=new Promise(()=>{});let m=0;const g=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++m===1?normalizeCatalog({products:[product(),product({id:'2',shop:'2'})]},card):hold}});t.after(()=>g.dispose());await g.settle();
 await g.value.check(card.card_id,'PSA 10');await g.settle();const kept=g.value.research;g.value.detail(kept.offers[1]);await g.settle();assert.equal(g.value.pending,true);
 g.value.release('stopped');await g.settle();assert.equal(g.value.research,kept);assert.equal(g.value.released,null);assert.equal(g.value.pending,false);assert.equal(g.value.readState,'interrupted');
 g.value.release('stopped');await g.settle();assert.equal(g.value.research,null);assert.deepEqual({...g.value.released},{count:2,reason:'stopped'});
});
test('stopping a same-card read keeps last observed prices while product changes and closing clear them',async t=>{
 const two=()=>normalizeCatalog({products:[product(),product({id:'2',shop:'2'})]},card),hold=new Promise(()=>{});
 // Stop during a refresh keeps the completed snapshot.
 {let n=0,signal;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_p,s)=>{signal=s;return ++n===1?two():hold;}}});t.after(()=>h.dispose());await h.settle();
  await h.value.check(card.card_id,'PSA 10');await h.settle();const shown=h.value.research;void h.value.check(card.card_id,'PSA 10');await h.settle();assert.equal(h.value.pending,true);assert.equal(h.value.research,shown);
  h.value.release('stopped');await h.settle();assert.equal(signal.aborted,true);assert.equal(h.value.research,shown);assert.equal(h.value.pending,false);assert.equal(h.value.readState,'interrupted');}
 // Stop during a "find other stores" read: its placeholder is re-labelled as stopped, exactly as before this change.
 {let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++n===1?two():hold}});t.after(()=>h.dispose());await h.settle();
  await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.product(h.value.research.offers[0]);await h.settle();assert.equal(h.value.released.reason,'product');
  h.value.release('stopped');await h.settle();assert.equal(h.value.research,null);assert.deepEqual({...h.value.released},{count:2,reason:'stopped'});assert.equal(h.value.pending,false);}
 // Closing the panel during a one-row re-read clears the list, as closing always has.
 {let n=0,signal;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_p,s)=>{signal=s;return ++n===1?two():hold;}}});t.after(()=>h.dispose());await h.settle();
  await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.detail(h.value.research.offers[0]);await h.settle();assert.equal(h.value.research.offers.length,2);
  h.value.release('closed');await h.settle();assert.equal(signal.aborted,true);assert.equal(h.value.research,null);assert.deepEqual({...h.value.released},{count:2,reason:'closed'});assert.equal(h.value.pending,false);}
 // An interrupted recheck cannot survive subsequent navigation.
 {let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++n===1?two():hold}});t.after(()=>h.dispose());await h.settle();
  await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.detail(h.value.research.offers[0]);await h.settle();h.value.release('stopped');await h.settle();assert.equal(h.value.readState,'interrupted');assert.equal(h.value.research.offers.length,2);
  h.pagehide();await h.settle();assert.equal(h.value.research,null);}
});
test('navigation, closing and losing access invalidate a full-list refresh and its late response',async t=>{
 for(const boundary of ['pagehide','restore','close','disable']){
  const late=deferred();let calls=0,signal;
  const props={enabled:true,transport:async(_op,_p,s)=>{signal=s;return ++calls===1?fresh():late.promise;}};
  const h=harness('shopper/useShopifyCatalog.ts',{props});t.after(()=>h.dispose());
  await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
  const old=h.value.research, pending=h.value.check(card.card_id,'PSA 10');await h.settle();
  assert.equal(h.value.research,old);assert.equal(h.value.pending,true);
  if(boundary==='pagehide')h.pagehide();
  else if(boundary==='restore')h.show('pageshow',true);
  else if(boundary==='close')h.value.release('closed');
  else{props.enabled=false;h.render();}
  await h.settle();assert.equal(signal.aborted,true,boundary);assert.equal(h.value.research,null);
  late.resolve(fresh(card,product({amount:18000})));await pending;await h.settle();
  assert.equal(h.value.research,null,boundary);assert.equal(h.value.pending,false);assert.equal(calls,2);
 }
});
