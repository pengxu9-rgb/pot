'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {requestOriginSources,responseOriginSources}=require('../src/lib/pokemon/commerceHistory.cjs');
const samples=require('./commerceSamples.cjs');
const NOW=Date.parse('2026-10-22T01:00:01Z'),CARD='ja:SV2A:173/165:holo';
function harness({specialized=true}={}){
 const records=new Map(),calls=[];let time=NOW,failNext=false;
 const key=(owner,kind,id)=>owner+'/'+kind+'/'+id,write=async(owner,kind,id,doc,method,receipt)=>{calls.push({method,kind,id,receipt:structuredClone(receipt)});records.set(key(owner,kind,id),structuredClone(doc));};
 const store={get:async(o,k,id)=>structuredClone(records.get(key(o,k,id))||null),put:(o,k,id,doc)=>write(o,k,id,doc,'generic'),list:async(o,k)=>[...records].filter(([n])=>n.startsWith(o+'/'+k+'/')).map(([,v])=>structuredClone(v)),delete:async(o,k,id)=>records.delete(key(o,k,id))};
 if(specialized){store.putCatalogChat=(o,id,doc)=>write(o,'chats',id,doc,'catalogChat');store.putCommerceChat=(o,id,doc,receipt)=>write(o,'chats',id,doc,'commerceChat',receipt);store.putCatalog=(o,k,id,doc)=>write(o,k,id,doc,'catalog');}
 const workspaceDoc={id:randomUUID(),version:1,result:null,saved_decision:null,needs_reconfirmation:true,next_step:{prompt:'Synthetic catalog prompt'}};
 const current=async()=>{if(failNext){failNext=false;throw Object.assign(Error('synthetic failure'),{code:'catalog_timeout'});}return structuredClone(workspaceDoc);};
 const workspace={start:current,advance:current,get:async()=>structuredClone(workspaceDoc),save:current};
 const service=createConversationService({store,workspace,authenticate:async()=>({id:'synthetic-origin-owner'}),now:()=>time,admitPresentation:async()=>{}}),ctx={};
 return {service,ctx,records,calls,store,advance:ms=>{time+=ms;},failNext:()=>{failNext=true;}};
}
const request=(patch={})=>({card_id:CARD,query:'Pikachu SV2A 173/165 PSA 9',platforms:['mercari'],...patch});
async function begin(h,req=request()){
 const created=await h.service.create(h.ctx,{}),reserved=await h.service.beginCommerce(h.ctx,{id:created.id,version:created.version,request_id:randomUUID(),operation:'research',request:req});return {created,reserved,request:req};
}
async function finish(h,r,response=samples.research()){
 return h.service.finishCommerce(h.ctx,{id:r.created.id,event_id:r.reserved.event_id,operation:'research',request:r.request,response});
}
const commerceCalls=h=>h.calls.filter(c=>c.method==='commerceChat');
test('create and ordinary catalog success/failure use explicit catalog persistence, preserving fallback store behavior',async()=>{
 for(const specialized of [true,false]){
  const h=harness({specialized});let doc=await h.service.create(h.ctx,{});doc=await h.service.send(h.ctx,{id:doc.id,version:doc.version,text:'Find a catalog printing'});
  h.failNext();await assert.rejects(h.service.send(h.ctx,{id:doc.id,version:doc.version,text:'Find another catalog printing'}));
  assert.ok(h.calls.length>=5);assert.ok(h.calls.every(c=>c.method===(specialized?'catalogChat':'generic')));
 }
});
test('validated explicit Mercari research requests and real response use trusted source receipts without changing v1/D1 projection',async()=>{
 const h=harness(),r=await begin(h);assert.deepEqual(commerceCalls(h)[0].receipt,{sources:['mercari'],trusted:true});await finish(h,r);
 assert.deepEqual(commerceCalls(h)[1].receipt,{sources:['mercari'],trusted:true});const doc=await h.service.get(h.ctx,{id:r.created.id});
 assert.deepEqual(doc.research_resume,{event_id:r.reserved.event_id,card_id:CARD,grade_filter:'9'});assert.equal(doc.messages[0].commerce.schema,'pokemon.chat-commerce-summary.v1');assert.equal(Object.hasOwn(doc.messages[0].commerce,'sources'),false);assert.equal(Object.hasOwn(doc.messages[0].commerce,'grade_filter'),false);
});
test('default/empty/unknown/eBay/Shopify requests and explicit cross-platform URLs cannot attest a non-eBay origin',async()=>{
 const variants=[{platforms:undefined},{platforms:[]},{platforms:['ebay_us']},{platforms:['unknown']},{platforms:['mercari','ebay']},{platforms:['shopify']},{query:'Pikachu ebay seller data'},{product_urls:['https://www.ebay.com/itm/123']},{query:'Pikachu https://unknown.example/item'},{product_urls:['https://snkrdunk.com/apparels/1/used/2']},{product_urls:['https://jp.mercari.com/item/m1?redirect=https://www.ebay.com/itm/1']}];
 for(const patch of variants){const h=harness();await begin(h,request(patch));assert.deepEqual(commerceCalls(h)[0].receipt,{sources:null,trusted:true});}
 assert.deepEqual(requestOriginSources('research',request({product_urls:['https://jp.mercari.com/item/m12345678901']})),['mercari']);
 assert.deepEqual(requestOriginSources('research',request({platforms:['snkrdunk'],product_urls:['https://snkrdunk.com/apparels/1/used/2']})),['snkrdunk']);
});
test('public payload/source-hint fields are rejected before trusted persistence',async()=>{
 const h=harness(),created=await h.service.create(h.ctx,{});
 for(const extra of [{trusted:true},{sources:['mercari']},{ebayStateProvenance:{schema:'fake'}}])await assert.rejects(h.service.beginCommerce(h.ctx,{id:created.id,version:created.version,request_id:randomUUID(),operation:'research',request:request(),...extra}));
 await assert.rejects(h.service.beginCommerce(h.ctx,{id:created.id,version:created.version,request_id:randomUUID(),operation:'research',request:{...request(),sources:['mercari']}}));assert.equal(commerceCalls(h).length,0);
});
test('responses with eBay/unknown source, mismatched platform or source-spoofed URL retain unknown origin',async()=>{
 const variants=[v=>{v.offers[0].source='ebay_us';v.offers[0].url='https://www.ebay.com/itm/123';v.platforms[0].source='ebay_us';},v=>{v.offers[0].source='unknown';v.platforms[0].source='unknown';},v=>{v.platforms[0].source='snkrdunk';},v=>{v.offers[0].url='https://www.ebay.com/itm/123';},v=>{v.offers[0].evidence_ref='https://www.ebay.com/itm/123';}];
 for(const alter of variants){const h=harness(),r=await begin(h),response=samples.research();alter(response);await finish(h,r,response);assert.deepEqual(commerceCalls(h).at(-1).receipt,{sources:null,trusted:true});}
});
function readiness(){return ['ebay_us','mercari','snkrdunk'].map(source=>source==='mercari'?{source,status:'enabled',method:'crawl',listing_read_enabled:true,photo_display:'not_approved',blocker:null,message:'Live listing reads are enabled for this approved, bounded session.'}:{source,status:'not_configured',method:'none',listing_read_enabled:false,photo_display:'not_approved',blocker:'source_access_required',message:'Live listings are not connected. Approved source access is required.'});}
test('inactive readiness accepts only exact known control metadata; active unrequested sources or free blobs are unknown',async()=>{
 const h=harness(),r=await begin(h),response=samples.research();response.source_readiness=readiness();await finish(h,r,response);assert.deepEqual(commerceCalls(h).at(-1).receipt.sources,['mercari']);
 const free=samples.research();free.source_readiness=readiness();free.source_readiness[0].message='Seller private metadata';assert.equal(responseOriginSources('research',request(),free),null);
 const enabled=samples.research();enabled.source_readiness=readiness();enabled.source_readiness[0]={...enabled.source_readiness[0],status:'enabled',method:'api',listing_read_enabled:true,blocker:null};assert.equal(responseOriginSources('research',request(),enabled),null);
 const extra=samples.research();extra.source_readiness=readiness();extra.source_readiness[0].seller={id:'private'};assert.equal(responseOriginSources('research',request(),extra),null);
});
test('listing/evidence/quote origins are checked independently and cannot borrow a safe outer label',()=>{
 const response=samples.research();response.offers[0].identity_evidence={listing_url:'https://www.ebay.com/itm/1'};assert.equal(responseOriginSources('research',request(),response),null);
 assert.deepEqual(responseOriginSources('select',{},samples.selection()),['mercari']);
 const quote={offer:samples.offer(),quote:{listing:{source:'ebay',url:'https://www.ebay.com/itm/1'}}};assert.equal(responseOriginSources('handoff',{},quote),null);
 const seller=samples.research();seller.offers[0].seller={url:'https://www.ebay.com/usr/private'};assert.equal(responseOriginSources('research',request(),seller),null);
 const photos=samples.research();photos.offers[0].listing_photos=[{url:'https://i.ebayimg.com/synthetic.jpg'}];assert.equal(responseOriginSources('research',request(),photos),null);
});
test('error, cancellation and expiry write inherited origin only, never a new safe-source promotion',async()=>{
 for(const mode of ['error','cancel','expiry']){
  const h=harness(),r=await begin(h,request({platforms:undefined}));
  if(mode==='error')await h.service.finishCommerce(h.ctx,{id:r.created.id,event_id:r.reserved.event_id,operation:'research',request:r.request,error:'commerce_unavailable'});
  else if(mode==='cancel')await h.service.cancel(h.ctx,{id:r.created.id});else{h.advance(75001);await h.service.get(h.ctx,{id:r.created.id});}
  assert.deepEqual(commerceCalls(h)[0].receipt.sources,null);assert.deepEqual(commerceCalls(h).at(-1).receipt,{sources:[],trusted:true});
 }
});
test('new catalog turns preserve D1 clear behavior and use catalog routing after successful safe research',async()=>{
 const h=harness(),r=await begin(h);await finish(h,r);const restored=await h.service.get(h.ctx,{id:r.created.id});
 const doc=await h.service.send(h.ctx,{id:restored.id,version:restored.version,text:'Find another catalog printing'});assert.equal(doc.research_resume,undefined);assert.equal(h.calls.at(-1).method,'catalogChat');
});
test('catalog bookmark writes use an explicit catalog method and support the old generic fallback',async()=>{
 for(const specialized of [true,false]){
  const h=harness({specialized}),created=await h.service.create(h.ctx,{}),stored=[...h.records.values()][0],messageId=randomUUID(),card={card_id:CARD,name:'Synthetic catalog card'};
  stored.messages=[{id:messageId,role:'assistant',status:'accepted',createdAt:NOW,text:'Catalog only',cards:[card],catalogRevision:'synthetic'}];h.records.set([...h.records.keys()][0],stored);
  await h.service.bookmarkAdd(h.ctx,{conversation_id:created.id,message_id:messageId,card_id:CARD});const written=h.calls.find(c=>c.kind==='bookmarks');assert.equal(written.method,specialized?'catalog':'generic');
 }
});
test('private catalog workspace commits and failure compensation explicitly route to putCatalog with fallback',async()=>{
 for(const specialized of [true,false]){
  const records=new Map(),writes=[];const store={get:async(o,id)=>structuredClone(records.get(o+'/'+id)||null),put:async(o,id,v)=>{writes.push('generic');records.set(o+'/'+id,structuredClone(v));},list:async()=>[],delete:async(o,id)=>records.delete(o+'/'+id)};
  if(specialized)store.putCatalog=async(o,id,v)=>{writes.push('catalog');records.set(o+'/'+id,structuredClone(v));};
  let fail=false;const client={advance:async()=>{if(fail)throw Object.assign(Error('Synthetic failure'),{code:'catalog_timeout'});return {status:'accepted',session:null,result:null,next_step:{prompt:'Synthetic catalog prompt'}};}};
  const service=createPrivateCollectorWorkspace({store,authenticate:async()=>({id:'workspace-synthetic-owner'}),client,now:()=>NOW});
  const workspace=await service.start({}, {question:'Find a catalog printing',limit:5});fail=true;await assert.rejects(service.advance({},{id:workspace.id,version:workspace.version,action:{type:'ask',question:'Find another catalog printing'}}));assert.ok(writes.length>=4);assert.ok(writes.every(method=>method===(specialized?'catalog':'generic')));
 }
});
test('explicit SNKRDUNK history receives the same source-constrained server receipt',async()=>{
 const h=harness(),r=await begin(h,request({platforms:['snkrdunk'],product_urls:['https://snkrdunk.com/apparels/162095/used/51736994']})),response=samples.research();
 response.offers[0]={...response.offers[0],source:'snkrdunk',url:'https://snkrdunk.com/apparels/162095/used/51736994'};response.platforms[0].source='snkrdunk';await finish(h,r,response);
 assert.deepEqual(commerceCalls(h).map(v=>v.receipt),[{sources:['snkrdunk'],trusted:true},{sources:['snkrdunk'],trusted:true}]);
});
test('a default-source request cannot become pure merely because this response happened to contain only Mercari',async()=>{
 const h=harness(),r=await begin(h,request({platforms:undefined}));await finish(h,r,samples.research());assert.deepEqual(commerceCalls(h).map(v=>v.receipt.sources),[null,null]);
});
