'use strict';
const {IDENTITY_SCHEMA,identityKeyId}=require('../../src/lib/pokemon/ebayDeletion.cjs');
const {GATE}=require('../../src/lib/pokemon/ebayDeletionStore.cjs');
const {FENCE,stableFenceValue}=require('../../src/lib/pokemon/ebayNotificationFence.cjs');
const KEY='synthetic-hash-key-for-privacy-tests-only';
const owner='a'.repeat(64),uuid='00000000-0000-4000-8000-000000000001';
const stateKey=(kind='chats',who=owner,id=uuid)=>`beta-v1/owners/${who}/${kind}/${id}.json`;
function memory(){
 const map=new Map(),operations=[];let generation=0;
 return {map,operations,
  async read(key){operations.push(['read',key]);return structuredClone(map.get(key)||null);},
  async write(key,value,expected){operations.push(['write',key,expected]);if((map.get(key)?.generation||'0')!==expected)throw Object.assign(Error('state_version_conflict'),{code:'state_version_conflict'});const next=String(++generation);map.set(key,{value:structuredClone(value),generation:next});return next;},
  async remove(key,expected){operations.push(['remove',key,expected]);if(map.get(key)?.generation!==expected)throw Object.assign(Error('state_version_conflict'),{code:'state_version_conflict'});map.delete(key);},
  async list(prefix){return [...map.keys()].filter(k=>k.startsWith(prefix));},
  async listPage(prefix){return {names:[...map.keys()].filter(k=>k.startsWith(prefix)),cursor:null};},
 };
}
async function gate(queue,mode){
 const row=await queue.read(GATE);await queue.write(GATE,{schema:'pot.ebay-restore-gate.v2',identityKeyId:identityKeyId(KEY),mode},row?.generation||'0');
 // Synthetic fixture initialization only; production never auto-creates this.
 if(!await queue.read(FENCE))await queue.write(FENCE,stableFenceValue(KEY),'0');
}
const offer=(source,id,extra={})=>({source,seller:{userId:id},title:'synthetic listing',offer_id:source+':'+id,...extra});
const identityRecord=(identities,id='synthetic-notification',key=KEY)=>({id,identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(key),identities});
module.exports={memory,gate,KEY,stateKey,owner,uuid,offer,identityRecord};
