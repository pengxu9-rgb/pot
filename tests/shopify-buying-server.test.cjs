'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const buying=require('../src/lib/pokemon/shopifyBuying.cjs');
const {createService,validateStored,RECORD_RETENTION_MS}=require('../src/lib/pokemon/shopifyBuyingServer.cjs');
const conversation='11111111-1111-4111-8111-111111111111',otherConversation='22222222-2222-4222-8222-222222222222';
const user={id:'owner-a'},owner=createHash('sha256').update(user.id).digest('hex');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
// Waits for the fixture's Shopify read to start. The path to it includes the choice fingerprint, a WebCrypto digest
// that runs off the event loop, so a fixed count of event-loop turns ran out on a busy CI runner (pot#128, run
// 48569785809: 50 setImmediate turns). The read itself resolves the wait; a time limit still fails a read that never comes.
function readStarted(f,count,ms=10000){
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error(`Shopify read ${count} did not start within ${ms} ms (reads: ${f.calls})`)),ms);
  f.onRead(()=>{if(f.calls>=count){clearTimeout(timer);resolve();return true;}return false;});
 });
}
function fixture({quoteBns,clockStep=0}={}){
 let now=Date.parse('2026-11-03T12:00:00Z'),amount=10000,transform=v=>v,pause=null,calls=0,leases=0,readListeners=[];
 const rows=new Map(),key=(o,k,id)=>[o,k,id].join('/');
 const store={async get(o,k,id){return structuredClone(rows.get(key(o,k,id))||null);},async put(o,k,id,v){if(k==='shopify_choices')validateStored(v,id);rows.set(key(o,k,id),structuredClone(v));},async delete(o,k,id){rows.delete(key(o,k,id));}};
 for(const id of [conversation,otherConversation])rows.set(key(owner,'chats',id),{id,version:1,expiresAt:now+RECORD_RETENTION_MS,pending:null,commercePending:null});
 function research(){const p=product({amount});p.variants[0].checkout_url='https://synthetic-cards.example.org/cart/1:1';p.variants[0].eligible={native_checkout:true};p.variants[0].requires={selling_plan:false,components:false};return transform(normalizeCatalog({products:[p]},card,{now}));}
 const service=createService({authenticate:async ctx=>ctx?.id?{id:ctx.id}:null,store,now:()=>{const stamp=now;now+=clockStep;return stamp;},isEnabled:()=>true,
  transaction:async(_o,_c,work)=>{assert.equal(leases,0);leases++;try{return await work();}finally{leases--; }},
  getCard:async id=>{assert.equal(leases,0,'catalog lookup must not hold an owner-state lease');return {card:{...card,card_id:id}};},
  readOffer:async()=>{assert.equal(leases,0,'Shopify IO must not hold an owner-state lease');calls++;readListeners=readListeners.filter(listener=>!listener());const r=research();if(pause)await pause.promise;return r;},
  ...(quoteBns?{quoteBns:async args=>{assert.equal(leases,0,'BNS bridge must not hold owner-state lease');return quoteBns(args);}}:{}),
 });
 const request=(action,extra={})=>({action,conversation_id:conversation,...extra});
 const invoke=(action,extra={},ctx=user)=>service.invoke(ctx,request(action,extra));
 async function select(){const current=await invoke('current'),o=research().offers[0];return invoke('select',{choice_id:current.choice?.choice_id||null,version:current.version,card_id:card.card_id,...Object.fromEntries(['product_id','variant_id','merchant_id'].map(k=>[k,o.shopify_catalog[k]])),expected_fingerprint:await buying.fingerprint(o)});}
 const coordinates=result=>({choice_id:result.choice?.choice_id||null,version:result.version});
 return {invoke,service,request,store,rows,key,research,select,coordinates,onRead:listener=>{if(!listener())readListeners.push(listener);},get calls(){return calls;},get now(){return now;},advance:ms=>{now+=ms;},price:v=>{amount=v;},transform:fn=>{transform=fn;},pause:v=>{pause=v;},record:()=>structuredClone(rows.get(key(owner,'shopify_choices',conversation)))};
}

test('choice fingerprint is stable across capture clocks, binds all buying evidence, and preserves candidate warnings',async()=>{
 const f=fixture(),a=f.research().offers[0],first=await buying.fingerprint(a);f.advance(10000);assert.equal(await buying.fingerprint(f.research().offers[0]),first);
 for(const change of [o=>o.price_minor++,o=>o.currency='JPY',o=>{o.url+='&changed=1';o.identity_evidence.listing_url=o.url;for(const p of o.listing_photos)p.listing_url=o.url;},o=>o.availability='unavailable',o=>o.grade.value='9',o=>{o.certificate_number_claim='12345678';o.certificate={number_claim:'12345678',status:'not_checked',physical_authenticity:'not_verified'};},o=>o.shopify_catalog.stock_photo_disclosed=true,o=>o.shopify_catalog.certificate_varies=true]){
  const o=structuredClone(a);change(o);assert.notEqual(await buying.fingerprint(o),first);
 }
 assert.match(buying.warnings(a).join(' '),/quantity.*unknown|exact printing.*not verified/i);
 assert.equal(require('../src/lib/pokemon/offerEvidence.cjs').canSelectForTarget(a,card.card_id,f.now),false,'legacy commerce selection stays blocked');
});

function listingUrl(offer,url){offer.url=url;offer.identity_evidence.listing_url=url;for(const photo of offer.listing_photos)photo.listing_url=url;return offer;}
test('fingerprints ignore only unambiguous literal listing tracking keys and retain material URL evidence',async()=>{
 const a=fixture().research().offers[0],base='https://synthetic-cards.example.org/products/card-1?variant=1',before=JSON.stringify(a),hash=await buying.fingerprint(a);
 for(const suffix of ['', '&_gsid=next', '&utm_source=shopify&utm_medium=catalog', '&_gsid=third&utm_source=new&utm_medium=other']){
  assert.equal(await buying.fingerprint(listingUrl(structuredClone(a),base+suffix)),hash,suffix);
 }
 for(const url of [base+'&_gsid=a&_gsid=b',base+'&_gsid=a&_GSID=b',base+'&_GSID=a',base+'&%5Fgsid=a',base+'&utm%5Fsource=shopify',base+'&UTM_SOURCE=shopify',base+'&variant=1&_gsid=a',base+'&Variant=2&_gsid=a',base+'&unrecognized=1',base.replace('variant=1','variant=2'),base.replace('card-1','card-2'),base.replace('synthetic-cards','other-cards'),base+'&selling_plan=1',base+'&_gsid=a#details']){
  assert.notEqual(await buying.fingerprint(listingUrl(structuredClone(a),url)),hash,url);
 }
 const unknownA=listingUrl(structuredClone(a),base+'&tracking=one&_gsid=a'),unknownB=listingUrl(structuredClone(a),base+'&tracking=two&_gsid=b');
 assert.notEqual(await buying.fingerprint(unknownA),await buying.fingerprint(unknownB));
 const encodedA=listingUrl(structuredClone(a),base+'&x=%2F&_gsid=a'),encodedB=listingUrl(structuredClone(a),base+'&x=/&_gsid=b');
 assert.notEqual(await buying.fingerprint(encodedA),await buying.fingerprint(encodedB),'other query bytes are not reserialized');
 const fragmentA=listingUrl(structuredClone(a),base+'&_gsid=a#details'),fragmentB=listingUrl(structuredClone(a),base+'&_gsid=a#different');
 assert.notEqual(await buying.fingerprint(fragmentA),await buying.fingerprint(fragmentB),'fragment bytes stay material even on a forged contract-valid offer');
 const photo=structuredClone(a);photo.listing_photos[0].url+='&utm_source=changed';assert.notEqual(await buying.fingerprint(photo),hash,'image evidence URL is material');
 assert.equal(JSON.stringify(a),before,'fingerprinting never rewrites source evidence');
});

test('new tracking IDs on every source read cannot deadlock selection, real price confirmation, direct or manual BNS',async()=>{
 let serial=0,f;f=fixture({quoteBns:args=>require('../src/lib/pokemon/shopifyBnsBridge.cjs').prepareBnsHandoff({...args,now:f.now})});
 f.transform(r=>{for(const o of r.offers)listingUrl(o,`https://synthetic-cards.example.org/products/card-1?variant=1&_gsid=read-${++serial}&utm_source=shopify&utm_medium=catalog`);return r;});
 let value=await f.select();assert.equal(value.status,'selected');const until=value.choice.expires_at;
 f.price(12000);value=await f.invoke('recheck',f.coordinates(value));assert.equal(value.status,'needs_confirmation');
 const confirmedUrl=value.offer.url;value=await f.invoke('confirm',{...f.coordinates(value),expected_fingerprint:await buying.fingerprint(value.offer)});
 assert.equal(value.status,'selected');assert.notEqual(value.offer.url,confirmedUrl,'fresh source URL is kept verbatim');assert.equal(value.choice.expires_at,until);
 value=await f.invoke('direct',f.coordinates(value));assert.equal(value.status,'direct_ready');assert.equal(value.direct.checkout_url,'https://synthetic-cards.example.org/cart/1:1');
 for(const destination of [{country:'HK'},{country:'US',state:'CA'}]){
  value=await f.invoke('bns',{...f.coordinates(value),destination});assert.equal(value.status,'bns_manual');assert.match(value.bns.handoff.product_url,/_gsid=read-/);assert.equal(value.bns.handoff.product_url,value.offer.url);assert.equal(value.bns.handoff.quote,null);assert.equal(value.bns.handoff.order_created,false);
 }
 const forged=structuredClone(value.bns);listingUrl(forged.handoff.offer,value.offer.url.replace(/_gsid=read-\d+/,'_gsid=other'));
 assert.throws(()=>buying.validateBns(forged,value.offer,{country:'US',state:'CA'}),'manual handoff still binds exact raw source URLs');
 assert.equal(value.choice.expires_at,until);assert.doesNotMatch(JSON.stringify(f.record()),/read-|utm_|"url"/);
});

test('an existing raw-URL fingerprint requires one explicit confirmation without extending choice authority',async()=>{
 const f=fixture(),chosen=await f.select(),stored=f.rows.get(f.key(owner,'shopify_choices',conversation));
 stored.fingerprint=createHash('sha256').update(JSON.stringify(buying.semanticOffer(chosen.offer))).digest('hex');
 assert.notEqual(stored.fingerprint,chosen.choice.fingerprint);
 let value=await f.invoke('recheck',f.coordinates(chosen));assert.equal(value.status,'needs_confirmation');assert.equal(value.choice.fingerprint,stored.fingerprint);
 value=await f.invoke('confirm',{...f.coordinates(value),expected_fingerprint:await buying.fingerprint(value.offer)});assert.equal(value.status,'selected');assert.equal(value.choice.expires_at,chosen.choice.expires_at);
 value=await f.invoke('direct',f.coordinates(value));assert.equal(value.status,'direct_ready');assert.equal(value.choice.expires_at,chosen.choice.expires_at);
});

test('selection derives its strict authority deadline from one clock snapshot even when every clock read advances',async()=>{
 const f=fixture({clockStep:1}),chosen=await f.select(),until=chosen.choice.expires_at;
 assert.equal(chosen.status,'selected');assert.equal(Date.parse(until)-Date.parse(chosen.choice.selected_at),buying.AUTHORITY_MS);
 const restored=await f.invoke('current');assert.equal(restored.offer,undefined);assert.equal(restored.choice.expires_at,until);
 const direct=await f.invoke('direct',f.coordinates(restored));assert.equal(direct.status,'direct_ready');assert.equal(direct.choice.expires_at,until);
 f.advance(Date.parse(until)-f.now+1);const calls=f.calls;
 await assert.rejects(f.invoke('recheck',f.coordinates(direct)),{code:'shopify_choice_expired'});assert.equal(f.calls,calls,'expired authority cannot dispatch another provider read');
});

test('current is owner/conversation scoped, restores only references, and persists no merchant display fields',async()=>{
 const f=fixture();assert.equal((await f.invoke('current')).status,'empty');assert.equal(f.calls,0);
 const chosen=await f.select();assert.equal(chosen.status,'selected');assert.equal(f.calls,1);
 const stored=f.record();assert.equal(validateStored(stored,conversation),stored);
 assert.doesNotMatch(JSON.stringify(stored),/Synthetic|synthetic-cards|cdn\.shopify|"url"|"title"|"price_minor"|"currency"|"listing_photos"/);
 const restored=await f.invoke('current');assert.equal(restored.status,'needs_recheck');assert.equal(restored.offer,undefined);assert.equal(f.calls,1);
 await assert.rejects(f.invoke('current',{}, {id:'owner-b'}),{code:'chat_not_found'});assert.equal(f.calls,1);
 await assert.rejects(f.service.invoke(user,{action:'recheck',conversation_id:otherConversation,...f.coordinates(chosen)}),{code:'shopify_choice_version_conflict'});assert.equal(f.calls,1);
});

test('select compares displayed fingerprint to a fresh exact triple and requires explicit confirmation of changes',async()=>{
 const f=fixture(),o=f.research().offers[0],expected=await buying.fingerprint(o);f.price(12000);
 const choice=await f.invoke('select',{choice_id:null,version:0,card_id:card.card_id,product_id:o.shopify_catalog.product_id,variant_id:o.shopify_catalog.variant_id,merchant_id:o.shopify_catalog.merchant_id,expected_fingerprint:expected});
 assert.equal(choice.status,'needs_confirmation');assert.equal(choice.choice.fingerprint,expected);assert.notEqual(choice.choice.candidate_fingerprint,expected);
 let blocked=await f.invoke('direct',f.coordinates(choice));assert.equal(blocked.status,'needs_confirmation');assert.equal(blocked.direct,undefined);
 const accepted=await f.invoke('confirm',{...f.coordinates(blocked),expected_fingerprint:await buying.fingerprint(blocked.offer)});
 assert.equal(accepted.status,'selected');assert.equal(accepted.choice.candidate_fingerprint,null);assert.equal(accepted.choice.expires_at,choice.choice.expires_at,'confirmation does not extend authority');
 f.price(13000);blocked=await f.invoke('bns',{...f.coordinates(accepted),destination:{country:'HK'}});assert.equal(blocked.status,'needs_confirmation');assert.equal(blocked.bns,undefined);
 const changedAgain=await f.invoke('confirm',{...f.coordinates(blocked),expected_fingerprint:await buying.fingerprint(accepted.offer)});assert.equal(changedAgain.status,'needs_confirmation');
});

test('substituted IDs, conflicting identity, missing price and unavailable source never become choices',async()=>{
 for(const mutation of [r=>{r.offers[0].shopify_catalog.merchant_id='gid://shopify/Shop/2';r.offers[0].seller.id='gid://shopify/Shop/2';},r=>{r.offers[0].availability='unavailable';},r=>{r.offers[0].price_minor=null;r.offers[0].currency=null;},r=>{const o=r.offers[0];o.identity_status='identity_conflict';o.identity_evidence.status='conflict';o.identity_evidence.claims.language='en';o.identity_evidence.matched_fields=o.identity_evidence.matched_fields.filter(v=>v!=='language');o.identity_evidence.conflicting_fields=['language'];}]){
  const f=fixture(),o=f.research().offers[0],expected=await buying.fingerprint(o);f.transform(r=>{mutation(r);return r;});
  await assert.rejects(f.invoke('select',{choice_id:null,version:0,card_id:card.card_id,product_id:o.shopify_catalog.product_id,variant_id:o.shopify_catalog.variant_id,merchant_id:o.shopify_catalog.merchant_id,expected_fingerprint:expected}));
  const current=await f.invoke('current');assert.equal(current.choice,null);assert.equal(current.status,'empty');assert.equal(f.calls,1);
 }
});

test('clear tombstone defeats an in-flight first select, and retry cannot duplicate provider IO',async()=>{
 const f=fixture(),gate=deferred();f.pause(gate);const pending=f.select();await readStarted(f,1);assert.equal(f.calls,1);
 const busy=await f.invoke('current');assert.equal(busy.busy,true);assert.equal(busy.choice,null);assert.equal(f.calls,1);
 const empty=await f.invoke('clear',f.coordinates(busy));assert.equal(empty.status,'empty');assert.ok(empty.version>busy.version);
 assert.equal((await f.invoke('current')).choice,null);f.pause(null);const replacement=await f.select();
 gate.resolve();await assert.rejects(pending,{code:'shopify_choice_version_conflict'});assert.equal((await f.invoke('current')).choice.choice_id,replacement.choice.choice_id);
 await assert.rejects(f.invoke('select',{choice_id:null,version:0,card_id:card.card_id,product_id:'gid://shopify/p/synthetic1',variant_id:'gid://shopify/ProductVariant/1',merchant_id:'gid://shopify/Shop/1',expected_fingerprint:'a'.repeat(64)}),{code:'shopify_choice_version_conflict'});assert.equal(f.calls,2);
});

test('choice replacement and conversation changes fence late recheck; authority expiry is finite and not a physical deletion claim',async()=>{
 const f=fixture(),chosen=await f.select(),gate=deferred();f.pause(gate);const pending=f.invoke('recheck',f.coordinates(chosen));await new Promise(resolve=>setImmediate(resolve));
 const doc=f.rows.get(f.key(owner,'chats',conversation));doc.version++;
 gate.resolve();await assert.rejects(pending,{code:'shopify_choice_version_conflict'});
 const current=await f.invoke('current');assert.equal(current.choice.choice_id,chosen.choice.choice_id);assert.equal(current.status,'needs_recheck');
 f.pause(null);f.advance(buying.AUTHORITY_MS+1);const expired=await f.invoke('current');assert.equal(expired.status,'expired');assert.ok(f.record(),'logical authority expiry is not deletion');
 const calls=f.calls;await assert.rejects(f.invoke('recheck',f.coordinates(expired)),{code:'shopify_choice_expired'});assert.equal(f.calls,calls);
 const cleared=await f.invoke('clear',f.coordinates(expired));assert.equal(cleared.choice,null);assert.equal(f.record().merchant_id,null);
});

test('direct always re-reads and never substitutes the PDP; default BNS never simulates a quote',async()=>{
 const f=fixture();let value=await f.select();value=await f.invoke('direct',f.coordinates(value));
 assert.equal(f.calls,2);assert.equal(value.status,'direct_ready');
 assert.equal(value.direct.checkout_url,value.offer.shopify_catalog.checkout_url);assert.notEqual(value.direct.checkout_url,value.offer.url);
 value=await f.invoke('bns',{...f.coordinates(value),destination:{country:'HK'}});assert.equal(value.status,'bns_unavailable');assert.equal(value.bns.status,'unavailable');assert.equal(f.calls,3);assert.equal(value.bns.handoff,undefined);
 await assert.rejects(f.invoke('bns',{...f.coordinates(value),destination:{country:'JP'}}),{code:'invalid_shopify_choice_request'});
});

test('the manual BNS bridge binds the fresh selected item and destination without a quote or provider request',async()=>{
 let f;f=fixture({quoteBns:args=>require('../src/lib/pokemon/shopifyBnsBridge.cjs').prepareBnsHandoff({...args,now:f.now})});
 for(const destination of [{country:'HK'},{country:'US',state:'CA'}]){
  let result=await f.select();result=await f.invoke('bns',{...f.coordinates(result),destination});
  assert.equal(result.status,'bns_manual');assert.equal(result.bns.status,'manual');assert.equal(result.bns.handoff.product_url,result.offer.url);assert.deepEqual(result.bns.handoff.destination,destination);
  assert.equal(result.bns.handoff.quote,null);assert.equal(result.bns.handoff.order_created,false);assert.equal(result.bns.handoff.purchasable,false);assert.equal(result.bns.handoff.purchase_action,null);
  assert.equal(result.bns.entry_url,buying.BNS_ENTRIES[destination.country]);assert.equal(result.choice.candidate_fingerprint,null);
 }
 assert.doesNotMatch(JSON.stringify(f.record()),/buyandship|buynship|"quote"|"destination"|"url"/);
});

test('storage contract refuses raw extra fields and fingerprint/ID corruption',async()=>{
 const f=fixture();await f.select();
 for(const change of [r=>r.title='Raw merchant title',r=>r.url='https://merchant.example/path',r=>r.fingerprint='bad',r=>r.merchant_id='wrong',r=>r.conversation_id=otherConversation]){
  const row=f.record();change(row);assert.throws(()=>validateStored(row,conversation));
 }
});

test('a source response that expires while pending cannot authorize a handoff or refresh choice authority',async()=>{
 let bridges=0;const f=fixture({quoteBns:async()=>{bridges++;return {status:'unavailable',code:'provider_unavailable',message:'Not configured'};}}),chosen=await f.select(),until=chosen.choice.expires_at,gate=deferred();
 f.pause(gate);const pending=f.invoke('bns',{...f.coordinates(chosen),destination:{country:'HK'}});await readStarted(f,2);assert.equal(f.calls,2);
 f.advance(60001);gate.resolve();await assert.rejects(pending,{code:'shopify_choice_evidence_expired'});assert.equal(bridges,0);assert.equal(f.record().expires_at,until);
});

test('the service rejects invented BNS success, substituted packets and foreign entry URLs before persistence',async()=>{
 for(const change of [r=>r.status='ready',r=>{r.handoff.quote={invented:true};},r=>r.entry_url='https://evil.example.org/checkout',r=>r.handoff.destination={country:'US',state:'CA'},r=>{r.handoff.offer.price_minor++;},r=>r.handoff.order_created=true]){
  let f;f=fixture({quoteBns:async args=>{const r=await require('../src/lib/pokemon/shopifyBnsBridge.cjs').prepareBnsHandoff({...args,now:f.now});change(r);return r;}});
  const chosen=await f.select();await assert.rejects(f.invoke('bns',{...f.coordinates(chosen),destination:{country:'HK'}}));
  assert.doesNotMatch(JSON.stringify(f.record()),/evil|invented|"destination"|"quote"|"price_minor"/);
 }
});

test('every service action independently enforces the buying gate before authentication, storage or provider work',async()=>{
 let calls=0;const unexpected=async()=>{calls++;throw Error('must not run');};
 const service=createService({authenticate:unexpected,store:{get:unexpected,put:unexpected},getCard:unexpected,readOffer:unexpected,isEnabled:()=>false});
 for(const action of ['current','select','recheck','confirm','direct','bns','clear'])await assert.rejects(service.invoke({}, {action,conversation_id:conversation}),{code:'shopify_buying_disabled'});
 assert.equal(calls,0);
});
