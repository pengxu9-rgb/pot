"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const s=require('../src/lib/pokemon/shopifyCatalog.cjs'),server=require('../src/lib/pokemon/shopifyCatalogServer.cjs');
const {validateCommerceResponse,validateCommerceRequest}=require('../src/lib/pokemon/commerceContract.cjs');
const {groupComparableOffers,canSelectForTarget,listingCoverage}=require('../src/lib/pokemon/offerEvidence.cjs');
const {comparisonChannels}=require('../src/lib/pokemon/comparisonChannels.cjs');
const {card,now,product,response}=require('./shopifyCatalogSamples.cjs');
const normalize=ps=>s.normalizeCatalog({products:ps},card,{now});
const request=()=>({card_id:card.card_id,query:'Charizard PSA 10',platforms:['shopify']});
test('matching card coordinates cannot turn an accessory into a selected-printing offer',()=>{
 for(const description of ['replacement slab label','empty grading slab','no card included','enamel pin','アクリルスタンド']){
  for(const field of ['product','variant']){
   const p=product();
   if(field==='product')p.title+=' '+description;else p.variants[0].title+=' '+description;
   assert.deepEqual(normalize([p]).offers,[],description);
  }
 }
 const p=product();p.title=p.variants[0].title='Charizard ex SV4a 349/190';
 assert.equal(normalize([p]).offers[0].identity_evidence.claims.language,null);
});
test('selected Japanese printing needs an independently named card, including a reviewed translation',async()=>{
 const pikachu={card_id:'ja:SV4A:236/190:unknown',name:'ピカチュウ',language:'ja',set_code:'SV4A',collector_number:'236/190'};
 const p=product({number:'236/190'});p.title='Japanese Pikachu SV4a 236/190';
 p.variants=['Japanese Pikachu SV4a 236/190 PSA 10','ピカチュウ SV4a 236/190 PSA 9',
  'Japanese Charizard SV4a 236/190 PSA 10','SV4a 236/190 PSA 10','Charizard','Near Mint'].map((title,i)=>{
   const v=product({id:String(i+1)}).variants[0];return {...v,title};
 });
 const r=await server.query({card_id:pikachu.card_id,platforms:['shopify'],query:'PSA 10'},
  {card:pikachu,now,fetchImpl:async()=>new Response(JSON.stringify(response([p])))});
 assert.deepEqual(r.offers.map(o=>o.native_id),['1','2','6']);
 assert.ok(r.offers.every(o=>o.identity_status==='unverified_candidate'));
 assert.equal(r.offers[2].identity_evidence.claims.collector_number,null);
});
test('a translated card name keeps its mechanic and cannot select a different species or owner',async()=>{
 for(const [anchor,shopperTitles,ids] of [
  ['ミュウ',['Mew SV4A 236/190','Mewtwo SV4A 236/190'],['1']],
  ['リザードンex',['Charizard ex SV4A 236/190','Charizard SV4A 236/190'],['1']],
  ['わるいリザードン',['Charizard SV4A 236/190','わるいリザードン SV4A 236/190'],['2']],
  ['Calyrex',['バドレックス SV4A 236/190','Mew SV4A 236/190'],['1']],
  ['ニドラン♀',['Nidoran♀ SV4A 236/190','Nidoran♂ SV4A 236/190'],['1']],
 ]){
  const selected={...card,name:anchor},products=shopperTitles.map((title,i)=>{const p=product({id:String(i+1)});p.title=p.variants[0].title=title;return p;});
  const r=await server.query(request(),{card:selected,now,fetchImpl:async()=>new Response(JSON.stringify(response(products)))});
  assert.deepEqual(r.offers.map(o=>o.native_id),ids,anchor);
 }
});
test('merchant IDs and distinct variants survive, including multiple copies at the same merchant',()=>{
 const r=normalize([product(),product({id:'2'}),product({id:'3',shop:'2'})]);validateCommerceResponse('research',r);
 assert.deepEqual(r.offers.map(o=>o.native_id),['1','2','3']);assert.equal(listingCoverage(r.offers).reportedSellerIdentities,2);
 assert.equal(r.offers[0].seller.id,'gid://shopify/Shop/1');assert.equal(r.offers[0].url.includes('_gsid=synthetic'),true);
 assert.equal(r.offers[0].listing_photos[0].url.endsWith('?v=1'),true);
});
test('all title coordinates remain claims; inferred metadata cannot establish exact printing or authentication',()=>{
 const p=product();p.metadata={tech_specs:['PSA authenticated; exact card; verified certificate']};
 const r=normalize([p]),o=r.offers[0];assert.equal(o.identity_status,'unverified_candidate');assert.equal(o.identity_evidence.basis,'merchant_title_claim');assert.equal(o.grade.certificate_verified,false);
 assert.equal(canSelectForTarget(o,card.card_id,now),false);assert.equal(groupComparableOffers(r.offers,card.card_id,now)[0].priceComparable,false);
 for(const mutate of [x=>{x.identity_status='exact_match';},x=>{x.shopify_catalog.physical_copy_verified=true;},x=>{x.shopify_catalog.certificate_record_verified=true;},x=>{x.grade.certificate_verified=true;}]){const v=structuredClone(r);mutate(v.offers[0]);assert.throws(()=>validateCommerceResponse('research',v));}
});
test('different language, card number, grade and currency do not share a claimed printing cohort',()=>{
 const ps=[product(),product({id:'2',number:'348/190'}),product({id:'3',language:'English'}),product({id:'4',currency:'JPY'})],r=normalize(ps);
 assert.equal(r.offers[1].identity_status,'identity_conflict');assert.equal(r.offers[2].identity_status,'identity_conflict');assert.equal(groupComparableOffers(r.offers,card.card_id,now).length,4);
 assert.equal(r.offers[3].price_minor,10000);assert.equal(r.offers[3].currency,'JPY');
});
test('grade, review ratings and secondhand condition are distinct; conflicting title graders need review',()=>{
 const p=product();p.variants[0].title+=' BGS 9.5';p.variants[0].rating={value:5};p.variants[0].condition=['secondhand'];
 const o=normalize([p]).offers[0];assert.equal(o.grade.company,null);assert.equal(o.grade.review_required,true);assert.equal(o.seller.reputation,null);
 const plain=product();plain.variants[0].title='Synthetic Japanese Charizard ex SV4a 349/190';assert.equal(normalize([plain]).offers[0].grade.value,null);
});
test('negative and prospective grade text cannot become an unqualified PSA10 slab',()=>{
 for(const title of ['Not PSA 10','PSA 10 candidate ungraded','Raw card PSA10 potential','PSA10ではありません','未鑑定 PSA 10','PSA10/9','PSA 10 or 9','PSA 9–10']){const p=product();p.variants[0].title=title;const r=normalize([p]);validateCommerceResponse('research',r);assert.equal(r.offers[0].grade.kind,'unknown');assert.equal(r.offers[0].grade.review_required,true);}
});
test('negated languages and multiple printing coordinates do not acquire false matched fields',()=>{
 const a=s.claimsFromTitle('Not Japanese SV4A 349/190 PSA 10');assert.equal(a.language,null);
 const b=s.claimsFromTitle('Japanese SV4A 349/190 or SV2A 201/165 PSA 10');assert.equal(b.set_code,null);assert.equal(b.collector_number,null);
 const c=s.claimsFromTitle('Not SV4A 349/190 Japanese PSA 10');assert.equal(c.set_code,null);assert.equal(c.collector_number,null);
});
test('compound catalog variants retain unknown finish instead of breaking a supported catalog anchor',()=>{
 const anchor={...card,card_id:'en:BASE1:058/102:normal_1999_2000_copyright',language:'en',set_code:'BASE1',collector_number:'058/102'},r=s.normalizeCatalog({products:[product({number:'58/102',language:'English'})]},anchor,{now});validateCommerceResponse('research',r);assert.equal(r.offers[0].identity_evidence.target.finish,null);assert.equal(r.offers[0].card_id,anchor.card_id);
});
test('shared product imagery is not turned into either merchants variant photo evidence',()=>{
 const p=product(),other=product({id:'2',shop:'2'});p.variants.push(other.variants[0]);for(const v of p.variants)v.media=[];
 const r=normalize([p]);validateCommerceResponse('research',r);assert.equal(r.offers.length,2);for(const o of r.offers){assert.deepEqual(o.listing_photos,[]);assert.equal(o.shopify_catalog.product_images.length,1);}
});
test('certificate option is only a candidate and disclosure of varying certificates or stock photos remains visible',()=>{
 const o=normalize([product({cert:'12345678',description:'We use a stock photo. The certification number you receive may differ from the one pictured.'})]).offers[0];
 assert.equal(o.certificate_number_claim,'12345678');assert.equal(o.certificate.status,'not_checked');assert.equal(o.shopify_catalog.stock_photo_disclosed,true);assert.equal(o.shopify_catalog.certificate_varies,true);assert.equal(o.shopify_catalog.physical_copy_verified,false);
 const p=product();p.variants[0].sku='12345678';p.media[0].url='https://cdn.shopify.com/s/files/1/0001/files/12345678.png';assert.equal(normalize([p]).offers[0].certificate_number_claim,null);
});
test('merchant images are direct CDN references, and product detail adds rear images without server downloads',()=>{
 const p=product();p.media.push({type:'image',url:'https://cdn.shopify.com/s/files/1/0001/files/back.jpg'},{type:'image',url:'http://127.0.0.1/private.png'},{type:'image',url:'https://cdn.shopify.com/unsafe.svg'});
 const o=normalize([p]).offers[0];assert.equal(o.listing_photos.length,1);assert.equal(o.shopify_catalog.product_images.length,1);for(const a of o.listing_photos)assert.equal(a.listing_url,o.url);
});
test('duplicate variants, malformed money and cross-merchant product URLs refuse instead of guessing',()=>{
 assert.throws(()=>normalize([product(),product()]));
 for(const mutate of [p=>{p.variants[0].price.amount=0.5;},p=>{p.variants[0].price.currency='usd';},p=>{p.variants[0].url='https://other.example.org/products/card';},p=>{p.variants[0].seller.id='trusted-store';}]){const p=product();mutate(p);assert.throws(()=>normalize([p]));}
});
test('exact ID detail rejects substituted merchant, variant, or product; out of stock is retained without alleging a sale',()=>{
 const p=product(),detail={variant_id:p.variants[0].id,product_id:p.id,merchant_id:p.variants[0].seller.id};
 assert.equal(s.normalizeCatalog({product:p},card,{now,detail}).offers.length,1);
 for(const update of [{merchant_id:'gid://shopify/Shop/2'},{variant_id:'gid://shopify/ProductVariant/2'},{product_id:'gid://shopify/p/other'}])assert.throws(()=>s.normalizeCatalog({product:p},card,{now,detail:{...detail,...update}}),/shopify_listing_changed|shopify_listing_unavailable/);
 assert.equal(normalize([product({available:false})]).offers[0].availability,'unavailable');
});
test('the dedicated request is Shopify-only and cannot smuggle a merchant URL, target claims or alternate network endpoint',()=>{
 validateCommerceRequest('research',request());
 for(const update of [{platforms:['shopify','snkrdunk']},{product_urls:['https://merchant.example.org/product']},{target:{verified:true}},{shopify_request:{variant_id:'http://127.0.0.1'}},{endpoint:'https://other.example.org'}])assert.throws(()=>validateCommerceRequest('research',{...request(),...update}),/invalid_commerce_request/);
 assert.throws(()=>validateCommerceRequest('research',{...request(),platforms:['snkrdunk'],shopify_request:{}}));
});
test('one official keyless read uses our profile and authoritative catalog anchor, without a saved beauty filter or retries',async()=>{
 const calls=[];const result=await server.query({...request(),query:'Injected unrelated text PSA 9'},{card,now,fetchImpl:async(url,opts)=>{calls.push({url,opts});return new Response(JSON.stringify(response()));}});
 assert.equal(calls.length,1);assert.equal(calls[0].url,server.ENDPOINT);const opts=calls[0].opts,body=JSON.parse(opts.body),catalog=body.params.arguments.catalog;
 assert.equal(opts.cache,'no-store');assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.equal(opts.headers.Authorization,undefined);assert.equal(body.params.arguments.meta['ucp-agent'].profile,server.PROFILE);assert.equal(catalog.catalog_id,undefined);assert.match(catalog.query,/Charizard ex SV4A 349\/190 PSA 9/);assert.doesNotMatch(catalog.query,/Injected/);assert.equal(result.offers.length,1);
});
test('empty, rate limited, denied, invalid or timed-out primary API cannot trigger another source or stale response',async()=>{
 for(const make of [()=>new Response(JSON.stringify(response([]))),()=>new Response('{}',{status:429}),()=>new Response('{}',{status:403}),()=>new Response('{bad'),()=>{throw Error('timeout');}]){
  let calls=0;try{const r=await server.query(request(),{card,now,fetchImpl:async()=>{calls++;return make();}});assert.equal(r.offers.length,0);assert.equal(r.platforms[0].status,'no_results');}catch(e){assert.match(e.message,/shopify_rate_limited|shopify_unavailable|invalid_commerce_response|timeout/);}assert.equal(calls,1);
 }
});
test('oversize provider response and pre-aborted request refuse within the same bounded primary read',async()=>{
 await assert.rejects(server.query(request(),{card,now,fetchImpl:async()=>new Response('x'.repeat(2097153))}),/invalid_commerce_response/);
 const c=new AbortController();c.abort();let calls=0;await assert.rejects(server.query(request(),{card,signal:c.signal,fetchImpl:async()=>{calls++;return new Response('{}');}}));assert.equal(calls,0);
});
test('merged comparison preserves requested source failures instead of counting Shopify as crawl success',()=>{
 const b=normalize([product()]),m=s.mergeResearch(null,b,card.card_id,{requestedSources:['snkrdunk'],primaryError:'crawl failed'}),v=comparisonChannels(m);
 assert.equal(v.completed,1);assert.equal(v.requested,2);assert.equal(v.incomplete,1);assert.equal(v.rows.find(r=>r.source==='snkrdunk').success,false);
 const pending=s.mergeResearch(null,b,card.card_id,{requestedSources:['snkrdunk'],primaryPending:true});assert.equal(comparisonChannels(pending).rows.find(r=>r.source==='snkrdunk').state,'Check in progress');
 assert.equal(s.mergeResearch(null,b,'other'),null);
});
test('an expired Shopify-only currency cannot hide the remaining marketplace observations',()=>{
 assert.equal(s.currencyForView('USD',['JPY']),'all');assert.equal(s.currencyForView('USD',[]),'all');assert.equal(s.currencyForView('JPY',['JPY']),'JPY');
});
