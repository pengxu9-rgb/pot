'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs'),{createService}=require('../src/lib/pokemon/shopifyBuyingServer.cjs');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs'),{fingerprint}=require('../src/lib/pokemon/shopifyBuying.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const conversation='11111111-1111-4111-8111-111111111111',owner=createHash('sha256').update('owner-a').digest('hex');
function backend(){const rows=new Map();let next=0;return {rows,async read(key){return structuredClone(rows.get(key)||null);},async write(key,value,generation){if((rows.get(key)?.generation||'0')!==generation)throw Object.assign(Error('state_version_conflict'),{code:'state_version_conflict'});const id=String(++next);rows.set(key,{value:structuredClone(value),generation:id});return id;},async remove(key,generation){if(rows.get(key)?.generation!==generation)throw Error('wrong_generation');rows.delete(key);},async list(prefix){return [...rows.keys()].filter(k=>k.startsWith(prefix)).sort();}};}
test('real Google state CAS stores only approved reference shape and releases owner lease before source IO',async()=>{
 const b=backend(),durable=createDurableState({config:{namespace:'choice-tests',expiresAt:Infinity},backend:b}),store=durable.conversationStore;
 await durable.run(owner,conversation,()=>store.put(owner,'chats',conversation,{id:conversation,version:1,expiresAt:Date.now()+86400000,pending:null,messages:[]}));
 const research=()=>normalizeCatalog({products:[product()]},card),assertNoLease=()=>assert.ok(![...b.rows.keys()].some(k=>k.endsWith('/lease.json')),'network occurs after owner lease release');
 const service=createService({authenticate:async()=>({id:'owner-a'}),store,isEnabled:()=>true,
  transaction:(o,c,work,options)=>durable.run(o,c,work,options.signal,Date.now()+8000,false),
  getCard:async()=>{assertNoLease();return {card};},readOffer:async()=>{assertNoLease();return research();}});
 const o=research().offers[0],chosen=await service.invoke({}, {action:'select',conversation_id:conversation,choice_id:null,version:0,card_id:card.card_id,product_id:o.shopify_catalog.product_id,variant_id:o.shopify_catalog.variant_id,merchant_id:o.shopify_catalog.merchant_id,expected_fingerprint:await fingerprint(o)});
 assert.equal(chosen.status,'selected');assertNoLease();
 const selected=[...b.rows.entries()].find(([k])=>k.includes('/shopify_choices/'));assert.ok(selected);assert.doesNotMatch(JSON.stringify(selected[1].value),/Synthetic|"title"|"url"|"price_minor"|"currency"/);
 await assert.rejects(durable.run(owner,conversation,()=>store.put(owner,'shopify_choices',conversation,{...selected[1].value,title:'Raw forbidden merchant title'})));
 assert.doesNotMatch(JSON.stringify([...b.rows.values()]),/Raw forbidden merchant title/);
});
test('two independent Google state instances cannot hold the same owner lease concurrently',async()=>{
 const b=backend(),config={namespace:'choice-tests',expiresAt:Infinity},a=createDurableState({config,backend:b}),other=createDurableState({config,backend:b});
 let release;const wait=new Promise(resolve=>{release=resolve;});const active=a.run(owner,conversation,async()=>{await wait;return true;});
 for(let n=0;n<20&&![...b.rows.keys()].some(k=>k.endsWith('/lease.json'));n++)await new Promise(resolve=>setImmediate(resolve));
 await assert.rejects(other.run(owner,conversation,async()=>false),{code:'logical_turn_in_progress'});release();assert.equal(await active,true);
});

async function selectedDurable({guarded=false}={}){
 const b=backend(),namespace=guarded?'beta-v1':'choice-tests';
 let storeBackend=b;
 if(guarded){
  const {withDeletionGuard}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
  const {firestoreMemory}=require('./helpers/ebay-firestore-memory.cjs');
  const {memory,gate,KEY}=require('./helpers/ebay-memory.cjs');
  const queue=memory();
  await gate(queue,'open');
  storeBackend=withDeletionGuard(b,{queue,indexed:firestoreMemory({now:Date.now}).ledger,hashKey:KEY});
 }
 const durable=createDurableState({config:{namespace,expiresAt:Infinity},backend:storeBackend}),store=durable.conversationStore;let reads=0;
 await durable.run(owner,conversation,()=>store.put(owner,'chats',conversation,{id:conversation,version:1,expiresAt:Date.now()+86400000,pending:null,messages:[]}));
 const research=()=>normalizeCatalog({products:[product()]},card),service=createService({authenticate:async()=>({id:'owner-a'}),store,isEnabled:()=>true,
  transaction:(o,c,work,options)=>durable.run(o,c,work,options.signal,Date.now()+8000,false),getCard:async()=>({card}),readOffer:async()=>{reads++;return research();}});
 const offer=research().offers[0],chosen=await service.invoke({}, {action:'select',conversation_id:conversation,choice_id:null,version:0,card_id:card.card_id,product_id:offer.shopify_catalog.product_id,variant_id:offer.shopify_catalog.variant_id,merchant_id:offer.shopify_catalog.merchant_id,expected_fingerprint:await fingerprint(offer)});
 const choiceKey=namespace+'/owners/'+owner+'/shopify_choices/'+conversation+'.json',leaseKey=namespace+'/owners/'+owner+'/lease.json';
 return {b,durable,store,service,chosen,choiceKey,leaseKey,get reads(){return reads;}};
}
function assertEmptyTombstone(row,previousVersion){
 assert.ok(row.version>previousVersion);assert.equal(row.id,conversation);assert.equal(row.conversation_id,conversation);
 for(const key of ['choice_id','card_id','product_id','variant_id','merchant_id','fingerprint','candidate_fingerprint','observed_at','selected_at','expires_at','operation_id','operation_expires_at'])assert.equal(row[key],null,key);
 assert.ok(Number.isFinite(row.expiresAt),'cleanup metadata is retained without choice authority');
}
async function assertExpiredLeaseWithdrawal(f){
 const old=f.chosen.choice;
 await f.b.write(f.leaseKey,{id:'33333333-3333-4333-8333-333333333333',phase:'working',expiresAt:Date.now()-1,cancelled:false,conversationId:conversation,cancellable:true},'0');
 const current=await f.service.invoke({}, {action:'current',conversation_id:conversation});
 assert.equal(current.status,'empty');assert.equal(current.choice,null);assert.ok(current.version>old.version);assert.equal(f.reads,1,'recovery/current must make no provider read');
 assertEmptyTombstone(f.b.rows.get(f.choiceKey).value,old.version);
 await assert.rejects(f.service.invoke({}, {action:'direct',conversation_id:conversation,choice_id:old.choice_id,version:old.version}),{code:'shopify_choice_version_conflict'});assert.equal(f.reads,1);
}
test('expired working owner lease withdraws Shopify choices into newer empty tombstones before current or stale direct',async()=>{
 await assertExpiredLeaseWithdrawal(await selectedDurable());
});
test('Firestore-backed deletion guard still withdraws stale Shopify checkout authority on expired owner lease',async()=>{
 await assertExpiredLeaseWithdrawal(await selectedDurable({guarded:true}));
});
test('cancelled dirty work may compensate only with an exact monotonic empty Shopify withdrawal',async()=>{
 const f=await selectedDurable(),before=f.b.rows.get(f.choiceKey).value,controller=new AbortController();
 await assert.rejects(f.durable.run(owner,conversation,async()=>{
  const working={...before,version:before.version+1,operation_id:'44444444-4444-4444-8444-444444444444',operation_expires_at:new Date(Date.now()+10000).toISOString()};
  await f.store.put(owner,'shopify_choices',conversation,working);controller.abort();
  await assert.rejects(f.store.put(owner,'shopify_choices',conversation,{...working,version:working.version+1}),{code:'catalog_cancelled'});
  const helper=require('../src/lib/pokemon/shopifyBuyingServer.cjs'),empty=helper.withdrawReference(working);
  await assert.rejects(f.store.put(owner,'shopify_choices',conversation,{...empty,version:empty.version+1}),{code:'catalog_cancelled'});
  await assert.rejects(f.store.put(owner,'shopify_choices',conversation,{...empty,title:'forbidden raw merchant field'}),{code:'catalog_cancelled'});
  throw Object.assign(Error('catalog_cancelled'),{code:'catalog_cancelled'});
 },controller.signal),{code:'catalog_cancelled'});
 const record=f.b.rows.get(f.choiceKey).value;assertEmptyTombstone(record,before.version);
 assert.equal(record.version,before.version+2,'one dirty reservation and one withdrawal each advance the version');
 assert.doesNotMatch(JSON.stringify(record),/forbidden raw merchant field/);
 const current=await f.service.invoke({}, {action:'current',conversation_id:conversation});assert.equal(current.choice,null);assert.equal(current.version,record.version);
 await assert.rejects(f.service.invoke({}, {action:'direct',conversation_id:conversation,choice_id:before.choice_id,version:before.version}),{code:'shopify_choice_version_conflict'});assert.equal(f.reads,1);
});

// Choosing a listing took three locks, about a second each (live 2026-12-24: 5.7 s). The one in the middle only read.
async function choosing(during=async()=>{}){
 const b=backend();b.generation=async key=>b.rows.get(key)?.generation??null;let locks=0;const write=b.write;b.write=(key,value,generation)=>{if(key.endsWith('/lease.json')&&value.phase==='working')locks++;return write(key,value,generation);};
 const durable=createDurableState({config:{namespace:'choice-tests',expiresAt:Infinity},backend:b}),store=durable.conversationStore,step=method=>(o,c,work,options)=>durable[method](o,c,work,options.signal,Date.now()+8000,false);
 await durable.run(owner,conversation,()=>store.put(owner,'chats',conversation,{id:conversation,version:1,expiresAt:Date.now()+86400000,pending:null,messages:[]}));
 const read=()=>normalizeCatalog({products:[product()]},card);let service;
 service=createService({authenticate:async()=>({id:'owner-a'}),store,isEnabled:()=>true,transaction:step('run'),reading:step('runRead'),getCard:async()=>({card}),readOffer:async()=>{await during(service);return read();},quoteBns:async()=>{throw Error('no quote here');}});
 const o=read().offers[0],e=o.shopify_catalog;locks=0;
 const chosen=service.invoke({},{action:'select',conversation_id:conversation,choice_id:null,version:0,card_id:card.card_id,product_id:e.product_id,variant_id:e.variant_id,merchant_id:e.merchant_id,expected_fingerprint:await fingerprint(o)});
 return {b,service,chosen,locks:()=>locks,key:'choice-tests/owners/'+owner+'/shopify_choices/'+conversation+'.json'};
}
test('choosing a listing takes the lock to reserve and to save, not to look in between',async()=>{
 const f=await choosing(),value=await f.chosen;assert.equal(value.status,'selected');assert.equal(f.locks(),2);assert.equal(f.b.rows.get(f.key).value.choice_id,value.choice.choice_id);
});
test('a choice cleared while the store is read is still noticed: nothing is saved over the clearing',async()=>{
 const f=await choosing(service=>service.invoke({},{action:'clear',conversation_id:conversation,choice_id:null,version:1}));
 await assert.rejects(f.chosen,{code:'shopify_choice_version_conflict'});assert.equal(f.b.rows.get(f.key).value.choice_id,null);assert.equal(f.b.rows.get(f.key).value.version,2,'the clearing stands');
});
