'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {generateKeyPairSync,sign}=require('node:crypto');
const {identityHash,notification,redactDocument,IDENTITY_SCHEMA,identityKeyId,checkedIdentityRecord,createWorker,createReceiver,PATH}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {memory,KEY}=require('./helpers/ebay-memory.cjs');
function raw(data={userId:'stable-A',username:'stable-B',eiasToken:'legacy-C'}){
 return Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:'synthetic-domain-test',eventDate:'2026-11-02T00:00:00Z',publishDate:'2026-11-02T00:00:01Z',publishAttemptCount:1,data}}));
}
const offer=seller=>({source:'ebay',seller,title:'synthetic listing'});
test('identity HMACs are domain separated; default kind is explicitly immutable userId',()=>{
 const hashes=['userId','username','eiasToken'].map(kind=>identityHash('same-literal',KEY,kind));
 assert.equal(new Set(hashes).size,3);assert.equal(identityHash('same-literal',KEY),hashes[0]);
 assert.throws(()=>identityHash('same-literal',KEY,'id'),{code:'deletion_identity_kind'});
});
test('notification emits versioned typed identity hashes and schema-less/invalid records never silently upgrade',()=>{
 const parsed=notification(raw(),KEY);assert.equal(parsed.identitySchema,IDENTITY_SCHEMA);
 assert.deepEqual(parsed.identities,[identityHash('stable-A',KEY,'userId'),identityHash('stable-B',KEY,'username'),identityHash('legacy-C',KEY,'eiasToken')].sort());
 assert.deepEqual(checkedIdentityRecord(parsed),parsed.identities);
 assert.throws(()=>checkedIdentityRecord({identities:parsed.identities}),{code:'deletion_identity_schema'});
 for(const identities of [[],['bad'],[parsed.identities[0],parsed.identities[0]]])assert.throws(()=>checkedIdentityRecord({identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(KEY),identities}),{code:'deletion_identities'});
});
test('username of deleted A equal to immutable userId of B never deletes B',()=>{
 const parsed=notification(raw({userId:'stable-A',username:'stable-B'}),KEY),original={offers:[offer({userId:'stable-B'})]};
 const r=redactDocument(original,parsed.identities,KEY);assert.equal(r.removed,0);assert.equal(r.unresolved,0);assert.deepEqual(r.value,original);
});
test('each explicit typed field matches only its own HMAC domain',()=>{
 for(const kind of ['userId','username','eiasToken']){
  const ids=[identityHash('same-literal',KEY,kind)];
  for(const recordKind of ['userId','username','eiasToken']){
   const original={offers:[offer({[recordKind]:'same-literal'})]},r=redactDocument(original,ids,KEY);
   assert.equal(r.removed,recordKind===kind?1:0,kind+' versus '+recordKind);
   if(recordKind===kind)assert.deepEqual(r.value,{offers:[]});
   else if(recordKind==='userId')assert.deepEqual(r.value,original,'a different immutable ID is a known non-target');
   else{assert.deepEqual(r.value,{...original,ebayDeletionReviewRequired:true});assert.equal(r.unresolved,1,'cross-domain alias nonmatches remain uncertain, never erased or returned');}
  }
 }
});
test('generic seller.id and seller_native_id are quarantined rather than inferred from any hash domain',()=>{
 const ids=[identityHash('same-literal',KEY,'username')];
 for(const row of [offer({id:'same-literal'}),{source:'ebay',seller_native_id:'same-literal',title:'synthetic'},offer({id:'unrelated-legacy-name'}),offer({userId:'same-literal',id:'same-literal'})]){
  const original={offers:[row]},r=redactDocument(original,ids,KEY);assert.equal(r.removed,0);assert.equal(r.value.ebayDeletionReviewRequired,true);assert.deepEqual(r.value.offers,original.offers);
 }
});
test('conflicting typed aliases preserve the whole leaf for review',()=>{
 const ids=[identityHash('stable-A',KEY,'userId'),identityHash('username-A',KEY,'username')];
 const original={offers:[offer({userId:'stable-A',username:'username-B'})]},r=redactDocument(original,ids,KEY);
 assert.equal(r.removed,0);assert.equal(r.value.ebayDeletionReviewRequired,true);assert.deepEqual(r.value.offers,original.offers);
});
test('mixed sellers/platforms retain every non-target subtree under typed matching',()=>{
 const parsed=notification(raw(),KEY),target=offer({userId:'stable-A'}),other=offer({userId:'stable-B'}),mercari={source:'mercari',seller:{id:'stable-A'},title:'synthetic other platform'};
 const r=redactDocument({version:1,offers:[target,other,mercari],notes:'keep'},parsed.identities,KEY);
 assert.equal(r.removed,1);assert.deepEqual(r.value,{version:2,offers:[other,mercari],notes:'keep'});
});
test('worker never invokes erasure for a schema-less legacy task',async()=>{
 const backend=memory(),name='ebay-deletion/v1/tasks/synthetic.json';let erased=0;
 await backend.write(name,{id:'synthetic',identities:[identityHash('stable-A',KEY)],status:'pending',attempts:0,nextAt:0,createdAt:0},'0');
 await createWorker({backend,hashKey:KEY,now:()=>0,erase:async()=>{erased++;return {};}}).run();
 assert.equal(erased,0);const row=await backend.read(name);assert.equal(row.value.status,'pending');assert.equal(row.value.attempts,1);
});
test('receiver does not acknowledge duplicate legacy task merely because its untyped hash array agrees',async()=>{
 const backend=memory(),body=raw(),parsed=notification(body,KEY),name='ebay-deletion/v1/tasks/'+parsed.id+'.json';
 const old={...parsed,status:'pending',attempts:0,nextAt:0,createdAt:0};delete old.identitySchema;await backend.write(name,old,'0');
 // Ephemeral synthetic signing fixture only; no private material is serialized.
 const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),header=Buffer.from(JSON.stringify({kid:'synthetic-key',alg:'ecdsa',signature:sign('sha1',body,pair.privateKey).toString('base64')})).toString('base64');
 const req=Readable.from([body]);Object.assign(req,{url:PATH,method:'POST',headers:{'content-type':'application/json','x-ebay-signature':header},rawHeaders:['Content-Type','application/json','X-EBAY-SIGNATURE',header]});
 let status;const res={writeHead(value){status=value;},end(){},setHeader(){}};
 await createReceiver({config:{hashKey:KEY},backend,getKey:async()=>pair.publicKey})(req,res);
 assert.equal(status,503);assert.equal(backend.map.size,1);
});

test('identity records bind the producer HMAC key and reject a different configured key',()=>{
 const parsed=notification(raw(),KEY);assert.equal(parsed.identityKeyId,identityKeyId(KEY));
 assert.deepEqual(checkedIdentityRecord(parsed,KEY),parsed.identities);
 assert.throws(()=>checkedIdentityRecord(parsed,'different-synthetic-hmac-key-000000000'),{code:'deletion_identity_key'});
 const missing={...parsed};delete missing.identityKeyId;assert.throws(()=>checkedIdentityRecord(missing,KEY),{code:'deletion_identity_key'});
});
