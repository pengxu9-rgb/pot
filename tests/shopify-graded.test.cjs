'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {queryGraded} = require('../src/lib/pokemon/shopifyGraded.cjs');
const {product,response,now} = require('./shopifyCatalogSamples.cjs');
const {ENDPOINT,PROFILE} = require('../src/lib/pokemon/shopifyCatalogServer.cjs');
const filters = {language:'ja',grader:'PSA',grade:'10',currency:'USD',maxPriceExclusiveMinor:30000};
const payload = {platforms:['shopify'],shopify_graded_search:filters};
function listing(id, patch={}) {
  const p = product({id:String(id), amount:29999});
  p.title = 'Japanese Pokémon Pikachu SV4a 236/190 PSA 10';
  Object.assign(p.variants[0], {title:p.title}, patch);
  return p;
}

test('one bounded live-catalog search enforces reported language, grade, single-card evidence, current stock and strict USD amount', async()=>{
  let reads = 0;
  const products = [
    listing(1), listing(2,{price:{amount:30000,currency:'USD'}}), listing(3,{price:{amount:50,currency:'JPY'}}),
    listing(4,{title:'Pokémon Japanese PSA 10 case only 236/190'}), listing(5,{title:'Pokémon English Pikachu 236/190 PSA 10'}),
    listing(6,{title:'Pokémon Japanese 236/190 PSA 9'}), listing(7,{availability:{available:false}}),
    listing(8,{title:'Pokémon Japanese 236/190 plus 237/190 PSA 10'}), listing(9,{title:'Pokémon Japanese PSA 10 Pikachu'}),
    listing(10,{title:'Pokémon Japanese 236/190 previously PSA 10'}), listing(11,{title:'Pokémon Japanese 236/190 PSA 10 2-card bundle'}),
    listing(12,{url:'https://different.example.org/products/cards'}), listing(13,{requires:{components:true}}),
    listing(14,{title:'Pokémon Japanese single card Pikachu PSA 10'}), listing(15,{title:'Pokémon Japanese PSA 10 236/190 pre-order'})
  ];
  const fetchImpl = async(url,params)=>{
    reads++;
    const rpc = JSON.parse(params.body).params;
    assert.equal(url,ENDPOINT);assert.equal(rpc.name,'search_catalog');
    assert.equal(rpc.arguments.meta['ucp-agent'].profile,PROFILE);
    assert.equal(rpc.arguments.catalog.pagination.limit,20);
    assert.equal(rpc.arguments.catalog.query,'Pokémon Japanese PSA 10 graded single card');
    assert.equal(params.cache,'no-store');assert.equal(params.redirect,'error');
    return Response.json(response(products));
  };
  const result = await queryGraded(payload,{fetchImpl,clock:()=>now});
  assert.equal(reads,1);assert.equal(result.checkedVariants,15);
  assert.deepEqual(result.offers.map(o=>[o.priceMinor,o.printingHint]),[[29999,'Pikachu SV4A 236/190'],[29999,'Pikachu']]);
  assert.equal(Date.parse(result.expiresAt)-now,60000);
  assert.equal('checkout_url' in result.offers[0],false);
});

test('invalid broad requests cannot add a product URL, conversation, checkout, source, or unsupported filter',async()=>{
  let read=false;
  for (const p of [{...payload,conversation:{}},{...payload,product_urls:[]},{...payload,platforms:['snkrdunk','shopify']},
    {...payload,shopify_graded_search:{...filters,currency:'JPY'}},{...payload,shopify_graded_search:{...filters,query:'free text'}}]) {
    await assert.rejects(queryGraded(p,{fetchImpl:async()=>{read=true;}}),{code:'invalid_commerce_request'});
  }
  assert.equal(read,false);
});

test('bulk offers, grading accessories and replacement labels are excluded whether advertised by the merchant variant or its parent',async()=>{
  for (const level of ['product','variant']) {
    const variants = ['10 copies','x10','×2','×10','2枚','兩張','two cards','replacement label','custom slab label','3-card lot'];
    const products = variants.map((suffix,i)=>{
      const p = listing(i+1);
      if (level==='product') p.title += ' ' + suffix;
      else p.variants[0].title += ' ' + suffix;
      return p;
    });
    const result = await queryGraded(payload,{fetchImpl:async()=>Response.json(response(products)),clock:()=>now});
    assert.deepEqual(result.offers,[],level);
  }
});

test('graded Shopify results keep the timestamped observation across expiry and manual refresh, and discard it on navigation',async t=>{
  const mount=require('./helpers/shopifyBuyingUiHarness.cjs');
  const start=Date.parse('2026-12-04T01:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:start});
  const events=new EventTarget(),document=new EventTarget(),timers=new Map(),requests=[];
  let nextTimer=0;
  events.document=document;
  events.setTimeout=(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id;};
  events.clearTimeout=id=>timers.delete(id);
  const intent={language:'ja',grader:'PSA',grade:'10',currency:'USD',priceMinor:30000,comparison:'lt',priceBasis:'item_ask'};
  const pending=(route,body,signal)=>new Promise((resolve,reject)=>requests.push({resolve,reject,signal,body}));
  const result=(amount,when=Date.now())=>({checkedProducts:3,checkedVariants:3,observedAt:new Date(when).toISOString(),expiresAt:new Date(when+60000).toISOString(),
    offers:[{variantId:'123',title:'Sample graded card',priceMinor:amount,seller:'Sample shop',url:'https://example.com/products/test',printingHint:'Pikachu'}]});
  const ui=mount('ShopifyGradedListings.tsx',{intent,onFindPrinting(){}},{'../../pokemonClient':{pokemonApi:pending},'react-dom':{flushSync:fn=>fn()}},{window:events});
  t.after(()=>ui.dispose());
  const tick=async()=>{await new Promise(setImmediate);ui.update({});};
  assert.equal(requests.length,1);
  requests[0].resolve(result(28000));await tick();
  assert.match(ui.html,/Checked <time/);assert.match(ui.html,/\$280\.00/);
  assert.ok([...timers.values()].some(({ms})=>ms===60000));
  t.mock.timers.tick(60001);
  for (const {fn} of timers.values()) fn();
  ui.update({});
  assert.match(ui.html,/Last seen <time/);assert.match(ui.html,/Prices and stock may have changed/);
  assert.match(ui.html,/\$280\.00/);assert.equal(requests.length,1);
  ui.click('Refresh Shopify prices');assert.match(ui.html,/Refreshing Shopify prices/);assert.match(ui.html,/\$280\.00/);
  requests[1].reject(Error('temporary'));await tick();
  assert.match(ui.html,/Refresh failed/);assert.match(ui.html,/\$280\.00/);
  ui.click('Refresh Shopify prices');requests[2].resolve(result(25000));await tick();
  assert.match(ui.html,/Checked <time/);assert.match(ui.html,/\$250\.00/);assert.doesNotMatch(ui.html,/\$280\.00|Last seen/);
  ui.click('Refresh Shopify prices');events.dispatchEvent(new Event('pagehide'));ui.update({});
  assert.ok(requests[3].signal.aborted);assert.doesNotMatch(ui.html,/Sample graded card|\$250\.00/);
  const restore=new Event('pageshow');Object.defineProperty(restore,'persisted',{value:true});events.dispatchEvent(restore);
  requests[3].resolve(result(10000));await tick();assert.doesNotMatch(ui.html,/\$100\.00/);assert.equal(requests.length,4);
  ui.click('Refresh Shopify prices');ui.update({intent:{...intent,grade:'9'}});
  assert.ok(requests[4].signal.aborted);assert.equal(requests[5].body.shopify_graded_search.grade,'9');
  requests[4].resolve(result(5000));await tick();assert.doesNotMatch(ui.html,/\$50\.00/);
  requests[5].resolve(result(13000,Date.now()-61000));await tick();assert.match(ui.html,/Last seen <time/);assert.match(ui.html,/\$130\.00/);
});

test('a copy is no graded match, by its title or by its shop (review of pot#151)', async()=>{
  const own = listing(1), seller = own.variants[0].seller;
  const products = [own, listing(2,{title:'Japanese Pokémon Pikachu SV4a 236/190 PSA 10 Style'}), listing(3,{seller:{...seller,name:'Synthetic Proxies TCG'}})];
  const result = await queryGraded(payload,{fetchImpl:async()=>Response.json(response(products)),clock:()=>now});
  assert.equal(result.checkedVariants,3);assert.deepEqual(result.offers.map(o=>o.variantId),[own.variants[0].id]);
});
