'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createGoogleObjectBackend,getObjectBackendIdentity}=require('../src/lib/pokemon/googleObjectBackend.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const make=(bucket='synthetic-state',endpoint='https://storage.googleapis.com')=>createGoogleObjectBackend({bucket,endpoint,getToken:async()=>null,fetchImpl:async()=>{throw Error('network prohibited');}});
test('backend identity binds exact transport bucket and canonical endpoint, with stable restart identity',()=>{
 const a=make(),b=make(),identity=getObjectBackendIdentity(a);
 assert.equal(identity.bucket,'synthetic-state');assert.equal(identity.endpoint,'https://storage.googleapis.com');
 assert.deepEqual(identity,getObjectBackendIdentity(b));assert.ok(Object.isFrozen(identity));assert.ok(Object.isFrozen(a));
 assert.notEqual(identity.identitySha256,getObjectBackendIdentity(make('other-state')).identitySha256);
 assert.notEqual(identity.identitySha256,getObjectBackendIdentity(make('synthetic-state','https://other.invalid')).identitySha256);
 assert.throws(()=>{a.read=async()=>null;},TypeError);
});
test('copies, labels and wrappers do not obtain factory authority',()=>{
 const a=make();for(const candidate of [{...a},{resource:'projects/synthetic/buckets/synthetic-state'},{backend:a},null,undefined])assert.equal(getObjectBackendIdentity(candidate),null);
});
test('noncanonical or credential-bearing endpoint configuration is rejected before I/O',()=>{
 for(const endpoint of ['https://a:b@storage.googleapis.com','https://storage.googleapis.com/other','https://storage.googleapis.com/?x=1','https://storage.googleapis.com/#x','file:///tmp/test','invalid'])assert.throws(()=>make('synthetic-state',endpoint),{code:'invalid_state_configuration'});
});
test('branded synthetic fixture uses immutable real transport handle and CAS without external I/O',async()=>{
 const h=brandedMemory('synthetic-state');assert.equal(getObjectBackendIdentity(h.backend).bucket,'synthetic-state');
 const gen=await h.backend.write('synthetic.json',{safe:true},'0');assert.deepEqual(await h.backend.read('synthetic.json'),{value:{safe:true},generation:gen});
 await assert.rejects(h.backend.write('synthetic.json',{safe:false},'0'),{code:'state_version_conflict'});
 assert.deepEqual((await h.backend.listPage('synthetic')).names,['synthetic.json']);await h.backend.remove('synthetic.json',gen);assert.equal(await h.backend.read('synthetic.json'),null);
});
