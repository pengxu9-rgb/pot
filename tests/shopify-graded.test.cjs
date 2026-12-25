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


test('a copy is no graded match, by its title or by its shop (review of pot#151)', async()=>{
  const own = listing(1), seller = own.variants[0].seller;
  const products = [own, listing(2,{title:'Japanese Pokémon Pikachu SV4a 236/190 PSA 10 Style'}), listing(3,{seller:{...seller,name:'Synthetic Proxies TCG'}})];
  const result = await queryGraded(payload,{fetchImpl:async()=>Response.json(response(products)),clock:()=>now});
  assert.equal(result.checkedVariants,3);assert.deepEqual(result.offers.map(o=>o.variantId),[own.variants[0].id]);
});

test('a listing carries at most three of its own photos, only from the places shops keep them',async()=>{
  const p=listing(1),image=n=>({type:'image',url:`https://cdn.shopify.com/s/files/1/0001/files/${n}.png?v=1`});
  p.variants[0].media=[image('own')];p.media=[image('own'),image('two'),image('three'),image('four'),{type:'image',url:'https://tracker.example.org/pixel.png'}];
  const [offer]=(await queryGraded(payload,{fetchImpl:async()=>Response.json(response([p])),clock:()=>now})).offers;
  assert.ok(offer.photoUrls.length>0&&offer.photoUrls.length<=3,String(offer.photoUrls));
  assert.match(offer.photoUrls[0],/own\.png/);assert.equal(new Set(offer.photoUrls).size,offer.photoUrls.length);
  assert.ok(offer.photoUrls.every(url=>new URL(url).hostname==='cdn.shopify.com'));
});

test('a copy is no graded match, by its title or by its shop (review of pot#151)', async()=>{
  const own = listing(1), seller = own.variants[0].seller;
  const products = [own, listing(2,{title:'Japanese Pokémon Pikachu SV4a 236/190 PSA 10 Style'}), listing(3,{seller:{...seller,name:'Synthetic Proxies TCG'}})];
  const result = await queryGraded(payload,{fetchImpl:async()=>Response.json(response(products)),clock:()=>now});
  assert.equal(result.checkedVariants,3);assert.deepEqual(result.offers.map(o=>o.variantId),[own.variants[0].id]);
});
