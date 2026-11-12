'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memory,stateKey,owner,uuid}=require('./helpers/ebay-memory.cjs');
const {createDurableState}=require('../src/lib/pokemon/googleState.cjs');
const NOW=1900000000000,SECOND='00000000-0000-4000-8000-000000000002';
const leaseKey='beta-v1/owners/'+owner+'/lease.json';
const managed=key=>key.includes('/workspaces/')||key.includes('/chats/');
const failure=code=>Object.assign(Error(code),{code});
async function harness({primitive=true}={}){
 const state=memory();let time=NOW;const calls=[];
 const backend={...state,async read(key,...args){if(primitive&&managed(key))throw Error('recovery must not read a full guarded body');return state.read(key,...args);}};
 if(primitive)backend.withdrawAuthority=async(key,deadline)=>{
  calls.push({key,deadline});
  const row=await state.read(key);if(!row)return {changed:false};
  const patch=key.includes('/chats/')?{requiresReconfirmation:true}:{needsReconfirmation:true};
  await state.write(key,{...row.value,...patch,ebayDeletionReviewRequired:true,confirmationInvalidatedByFailure:true},row.generation);
  return {changed:true,quarantined:true};
 };
 const durable=createDurableState({backend,now:()=>time,config:{scope:'beta',bucket:'synthetic-state',namespace:'beta-v1',expiresAt:NOW+86400000}});
 await state.write(leaseKey,{id:uuid,expiresAt:NOW-1,phase:'working',cancelled:false},'0');
 return {state,backend,durable,calls,now:()=>time,setTime:value=>{time=value;}};
}
const raw=(id,extra={})=>({id,version:1,messages:[{text:'preserve other business'}],...extra});
test('private lease repair uses validated owner keys and metadata-only primitive without full-body or navigation reads',async()=>{
 const h=await harness(),chat=raw(uuid,{commerceAnchor:{platform:'mercari',opaque:'preserve'},ebayDeletionReviewRequired:true});
 const workspace=raw(SECOND,{session:{opaque:'preserve'},result:{otherBusiness:7},savedDecision:{card:'preserve'}});
 await h.state.write(stateKey('chats'),chat,'0');await h.state.write(stateKey('workspaces',owner,SECOND),workspace,'0');
 for(const kind of ['bookmarks','collection_items','price_alerts'])await h.state.write(stateKey(kind),raw(uuid),'0');
 await h.state.write(stateKey('chats','b'.repeat(64)),raw(uuid),'0');
 const before=structuredClone([...h.state.map]);let ran=0;
 assert.equal(await h.durable.run(owner,uuid,async()=>{ran++;return 42;}),42);assert.equal(ran,1);
 assert.deepEqual(h.calls.map(c=>c.key),[stateKey('workspaces',owner,SECOND),stateKey('chats')]);
 assert.ok(h.calls.every(c=>Number.isFinite(c.deadline)&&c.deadline>NOW));
 const repaired=(await h.state.read(stateKey('chats'))).value;
 assert.deepEqual(repaired.commerceAnchor,chat.commerceAnchor);assert.deepEqual(repaired.messages,chat.messages);assert.equal(repaired.requiresReconfirmation,true);
 const repairedWorkspace=(await h.state.read(stateKey('workspaces',owner,SECOND))).value;
 for(const field of ['session','result','savedDecision'])assert.deepEqual(repairedWorkspace[field],workspace[field]);
 for(const [key,value] of before)if(!managed(key)&&key!==leaseKey||key.includes('b'.repeat(64)))assert.deepEqual(await h.state.read(key),value);
 assert.equal(await h.state.read(leaseKey),null);
});
test('a repair CAS conflict is not retried in catch; the working lease remains for a later fresh recovery',async()=>{
 const h=await harness();await h.state.write(stateKey('chats'),raw(uuid),'0');let attempts=0,ran=0;
 h.backend.withdrawAuthority=async key=>{attempts++;const row=await h.state.read(key);await h.state.write(key,{...row.value,newBusinessValue:'concurrent update'},row.generation);throw failure('state_version_conflict');};
 await assert.rejects(h.durable.run(owner,uuid,async()=>{ran++;}),{code:'state_version_conflict'});
 assert.equal(attempts,1);assert.equal(ran,0);assert.equal((await h.state.read(stateKey('chats'))).value.newBusinessValue,'concurrent update');
 const held=await h.state.read(leaseKey);assert.equal(held.value.phase,'working');
 await assert.rejects(h.durable.run(owner,uuid,async()=>{}),{code:'logical_turn_in_progress'});assert.equal(attempts,1);
 h.setTime(held.value.expiresAt+1);h.backend.withdrawAuthority=async()=>{attempts++;return {changed:false,quarantined:true};};
 await h.durable.run(owner,uuid,async()=>{ran++;});assert.equal(attempts,2);assert.equal(ran,1);assert.equal(await h.state.read(leaseKey),null);
});
test('gate failures and unknown storage outcomes are not skipped or immediately replayed during initial repair',async()=>{
 for(const code of ['state_unavailable','synthetic_unknown_write_outcome']){
  const h=await harness();await h.state.write(stateKey('chats'),raw(uuid),'0');let attempts=0,ran=false;
  h.backend.withdrawAuthority=async()=>{attempts++;throw failure(code);};
  await assert.rejects(h.durable.run(owner,uuid,async()=>{ran=true;}),{code});assert.equal(attempts,1);assert.equal(ran,false);assert.equal((await h.state.read(leaseKey)).value.phase,'working');
 }
});
test('both repair enumerations are validated before dispatch; foreign, malformed, duplicated or oversized key sets fail closed',async()=>{
 const cases=[{keys:[stateKey('chats','b'.repeat(64))],code:'state_unavailable'},
  {keys:[stateKey('chats',owner,'malformed')],code:'state_unavailable'},
  {keys:[stateKey('chats'),stateKey('chats')],code:'state_unavailable'},
  {keys:[stateKey('bookmarks')],code:'state_unavailable'},
  {keys:Array.from({length:51},(_,i)=>stateKey('chats',owner,'00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0'))),code:'state_storage_limit'}];
 for(const {keys,code} of cases){
  const h=await harness();await h.state.write(stateKey('workspaces'),raw(uuid),'0');h.backend.list=async prefix=>prefix.includes('/chats/')?keys:[stateKey('workspaces')];
  await assert.rejects(h.durable.run(owner,null,async()=>{}),{code});assert.equal(h.calls.length,0);assert.equal((await h.state.read(leaseKey)).value.phase,'working');
 }
});
test('lease ownership is rechecked after each repair; a replacement lease is retained and no next repair runs',async()=>{
 const h=await harness();await h.state.write(stateKey('workspaces'),raw(uuid),'0');await h.state.write(stateKey('chats'),raw(uuid),'0');let calls=0;
 h.backend.withdrawAuthority=async()=>{calls++;const row=await h.state.read(leaseKey);await h.state.write(leaseKey,{...row.value,id:SECOND},row.generation);return {changed:true};};
 await assert.rejects(h.durable.run(owner,null,async()=>{}),{code:'state_lease_lost'});assert.equal(calls,1);assert.equal((await h.state.read(leaseKey)).value.id,SECOND);
});
test('repair deadline includes enumeration and primitive execution, preventing late or subsequent dispatch',async()=>{
 for(const stage of ['list','repair']){
  const h=await harness();await h.state.write(stateKey('workspaces'),raw(uuid),'0');await h.state.write(stateKey('chats'),raw(uuid),'0');let calls=0;
  if(stage==='list'){h.backend.list=async prefix=>{h.setTime(NOW+600000);return h.state.list(prefix);};}
  else h.backend.withdrawAuthority=async(_key,deadline)=>{calls++;h.setTime(deadline);return {changed:true};};
  await assert.rejects(h.durable.run(owner,null,async()=>{}),{code:'state_timeout'});assert.equal(calls,stage==='list'?0:1);assert.equal((await h.state.read(leaseKey)).value.phase,'working');
 }
});
test('failed dirty operations use the private compensation primitive; failed compensation retains its lease without replay',async()=>{
 for(const repairFails of [false,true]){
  const h=await harness(),lease=await h.state.read(leaseKey);await h.state.remove(leaseKey,lease.generation);
  await h.state.write(stateKey('chats'),raw(uuid),'0');h.backend.read=h.state.read;
  if(repairFails)h.backend.withdrawAuthority=async()=>{h.calls.push({});throw failure('state_version_conflict');};
  await assert.rejects(h.durable.run(owner,uuid,async()=>{
   await h.durable.conversationStore.put(owner,'chats',uuid,raw(uuid,{version:2,businessNote:'saved before failure'}));
   throw failure('synthetic_operation_failed');
  }),{code:repairFails?'state_version_conflict':'synthetic_operation_failed'});
  assert.equal(h.calls.length,1);assert.equal((await h.state.read(stateKey('chats'))).value.businessNote,'saved before failure');
  const held=await h.state.read(leaseKey);if(repairFails)assert.equal(held.value.phase,'working');else assert.equal(held,null);
 }
});
test('the existing authority-withdrawal fallback remains available when no private primitive exists',async()=>{
 const h=await harness({primitive:false}),workspace=raw(uuid,{session:{opaque:'catalog session'},result:{catalog:'before'},savedDecision:{card:'before'},needsReconfirmation:false}),chat=raw(uuid,{commerceAnchor:{opaque:'before'},requiresReconfirmation:false});
 await h.state.write(stateKey('workspaces'),workspace,'0');await h.state.write(stateKey('chats'),chat,'0');
 assert.equal(await h.durable.run(owner,null,async()=>true),true);
 const got=(await h.state.read(stateKey('workspaces'))).value;assert.equal(got.session,null);assert.equal(got.result,null);assert.equal(got.savedDecision,null);assert.equal(got.needsReconfirmation,true);assert.equal(got.version,2);
 const actual=(await h.state.read(stateKey('chats'))).value;assert.equal(actual.commerceAnchor,null);assert.equal(actual.requiresReconfirmation,true);assert.deepEqual(actual.messages,chat.messages);assert.equal(actual.version,2);assert.equal(await h.state.read(leaseKey),null);
});
