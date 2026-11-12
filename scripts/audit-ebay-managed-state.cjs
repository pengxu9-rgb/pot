'use strict';
// Offline, stdin-only inventory. No source attestation, signer, provider call or
// state mutation exists here. A stored provenance marker is not verified.
const {createHash}=require('node:crypto');
const LIMITS=Object.freeze({maxRecords:100,maxRecordBytes:2*1024*1024,maxTotalRawBytes:16*1024*1024,maxInputBytes:32*1024*1024,maxNodes:50000,maxDepth:40});
const SCHEMA='pot.ebay-managed-state-inventory.v1';
const PATH=/^beta-v1\/owners\/[a-f0-9]{64}\/(chats|workspaces|bookmarks|collection_items|price_alerts)\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/;
const SOURCE_ENUMS=Object.freeze(['ebay','ebay_us','mercari','snkrdunk','shopify','catalog','user_reported','unknown']);
const KNOWN_SOURCES=new Set(SOURCE_ENUMS.filter(s=>s!=='unknown'));
const sourceCounts=()=>Object.fromEntries(SOURCE_ENUMS.map(source=>[source,0]));
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const ebayReference=value=>typeof value==='string'&&/\bebay(?:_us|img|static)?\b/i.test(value.normalize('NFKC'));
const credentialKey=key=>{
 const compact=key.replace(/[^A-Za-z0-9]/g,'').toLowerCase();
 return /secret|password|privatekey|authorization|credential|apikey|apitoken|accesstoken|accesskey|refreshtoken|refreshkey|verificationtoken|bearertoken|hashkey|eiastoken/.test(compact)||/^(?:token|key)$/.test(compact);
};
function summary(inputRecords=0){return {inputRecords,analyzedRecords:0,rejectedRecords:0,needsReviewRecords:0,provenancePresentRecords:0,unsignedLegacyRecords:0,opaqueCommerceRecords:0,messageCommerceRecords:0,explicitEbayReferenceRecords:0,suspectCredentialKeyRecords:0,suspiciousPropertyNameRecords:0,sourceCounts:sourceCounts()};}
function envelope(status,info,records,error){return {schema:SCHEMA,status,readOnly:true,sourceAttestation:'not_performed',provenanceVerification:'not_performed_no_key',limits:LIMITS,summary:info,records,...(error?{error}:{})};}
function rejected(error,inputRecords=0){const info=summary(inputRecords);info.rejectedRecords=inputRecords;info.needsReviewRecords=inputRecords;return envelope('rejected',info,[],error);}
function wellFormed(value){for(let i=0;i<value.length;i++){const c=value.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){const n=value.charCodeAt(++i);if(!(n>=0xdc00&&n<=0xdfff))return false;}else if(c>=0xdc00&&c<=0xdfff)return false;}return true;}
function fieldsOf(record){
 if(!plain(record)||Object.getOwnPropertySymbols(record).length||Object.keys(record).sort().join(',')!=='generation,name,raw')return null;
 const fields={};for(const key of ['name','generation','raw']){const d=Object.getOwnPropertyDescriptor(record,key);if(!d||!Object.hasOwn(d,'value'))return null;fields[key]=d.value;}return fields;
}
function inspectBody(body){
 const flags={provenancePresent:Object.hasOwn(body,'ebayStateProvenance'),opaqueCommerce:false,messageCommerce:false,explicitEbayReference:false,suspectCredentialKeys:false,suspiciousPropertyNames:false};
 const counts=sourceCounts(),pending=[{value:body,depth:0}];let nodes=0;
 const countSource=value=>{counts[KNOWN_SOURCES.has(value)?value:'unknown']++;};
 while(pending.length){
  const {value,depth}=pending.pop();if(++nodes>LIMITS.maxNodes)return {error:'node_limit'};if(depth>LIMITS.maxDepth)return {error:'depth_limit'};
  if(typeof value==='string'){if(ebayReference(value))flags.explicitEbayReference=true;continue;}
  if(value===null||typeof value!=='object')continue;
  if(Array.isArray(value)){if(nodes+pending.length+value.length>LIMITS.maxNodes)return {error:'node_limit'};for(const child of value)pending.push({value:child,depth:depth+1});continue;}
  const keys=Object.keys(value);if(nodes+pending.length+keys.length>LIMITS.maxNodes)return {error:'node_limit'};
  for(const key of keys){const child=value[key];
   if(key==='__proto__'||key==='prototype'||key==='constructor')flags.suspiciousPropertyNames=true;
   if(credentialKey(key))flags.suspectCredentialKeys=true;
   if(ebayReference(key))flags.explicitEbayReference=true;
   if(['commerceAnchor','commercePending','commerceInternal'].includes(key)&&child!=null)flags.opaqueCommerce=true;
   if(key==='commerce'&&child!=null)flags.messageCommerce=true;
   if(key==='source'||key==='platform')countSource(child);
   if(['sources','platforms'].includes(key)&&Array.isArray(child))for(const item of child)if(typeof item==='string')countSource(item);
   pending.push({value:child,depth:depth+1});
  }
 }
 return {flags,sourceCounts:counts};
}
function analyze(input){
 try{
  if(!Array.isArray(input))return rejected('input_not_array');
  if(input.length>LIMITS.maxRecords)return rejected('record_count_limit',input.length);
  const info=summary(input.length),records=[];let totalRawBytes=0;
  for(let index=0;index<input.length;index++){
   const result={index,status:'rejected',needsReview:true,analysisComplete:false};let fields;
   try{fields=fieldsOf(input[index]);}catch{}
   if(!fields){result.error='invalid_record';records.push(result);continue;}
   const match=typeof fields.name==='string'&&PATH.exec(fields.name);
   if(!match){result.error='unsupported_path';records.push(result);continue;}
   // Names are echoed only after this exact bounded, ASCII path validation.
   result.name=fields.name;result.kind=match[1];
   if(typeof fields.generation!=='string'||!/^[1-9][0-9]{0,31}$/.test(fields.generation)){result.error='invalid_generation';records.push(result);continue;}
   result.generation=fields.generation;
   if(typeof fields.raw!=='string'){result.error='invalid_raw';records.push(result);continue;}
   const bytes=Buffer.byteLength(fields.raw);result.rawBytes=bytes;
   if(bytes>LIMITS.maxRecordBytes){result.error='record_byte_limit';records.push(result);continue;}
   if(totalRawBytes+bytes>LIMITS.maxTotalRawBytes){result.error='total_raw_byte_limit';records.push(result);continue;}totalRawBytes+=bytes;
   if(!wellFormed(fields.raw)){result.error='invalid_raw_unicode';records.push(result);continue;}
   result.sha256=createHash('sha256').update(fields.raw).digest('hex');let body;
   try{body=JSON.parse(fields.raw);}catch{result.error='invalid_json';records.push(result);continue;}
   if(!plain(body)){result.error='body_not_object';records.push(result);continue;}
   const inspection=inspectBody(body);
   if(inspection.error){result.error=inspection.error;records.push(result);continue;}
   result.status='analyzed';result.analysisComplete=true;result.classification=inspection.flags.provenancePresent?'unverified_provenance':'unsigned_legacy';result.flags=inspection.flags;result.sourceCounts=inspection.sourceCounts;
   info.analyzedRecords++;if(inspection.flags.provenancePresent)info.provenancePresentRecords++;else info.unsignedLegacyRecords++;
   for(const [flag,counter] of [['opaqueCommerce','opaqueCommerceRecords'],['messageCommerce','messageCommerceRecords'],['explicitEbayReference','explicitEbayReferenceRecords'],['suspectCredentialKeys','suspectCredentialKeyRecords'],['suspiciousPropertyNames','suspiciousPropertyNameRecords']])if(inspection.flags[flag])info[counter]++;
   for(const source of SOURCE_ENUMS)info.sourceCounts[source]+=inspection.sourceCounts[source];records.push(result);
  }
  info.rejectedRecords=input.length-info.analyzedRecords;info.needsReviewRecords=input.length;
  return envelope(info.rejectedRecords?'partial':'review_required',info,records);
 }catch{return rejected('input_analysis_failed');}
}
async function main(){
 if(process.argv.length!==2){process.stdout.write(JSON.stringify(rejected('unsupported_arguments'))+'\n');process.exitCode=2;return;}
 const chunks=[];let bytes=0,oversized=false;
 try{for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>LIMITS.maxInputBytes){oversized=true;chunks.length=0;}else if(!oversized)chunks.push(chunk);}}
 catch{process.stdout.write(JSON.stringify(rejected('stdin_unavailable'))+'\n');process.exitCode=2;return;}
 let result;
 if(oversized)result=rejected('input_byte_limit');
 else{try{const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));result=analyze(JSON.parse(raw));}catch{result=rejected('invalid_input_json');}}
 process.stdout.write(JSON.stringify(result)+'\n');if(result.status==='rejected'||result.status==='partial')process.exitCode=2;
}
if(require.main===module)main().catch(()=>{process.stdout.write(JSON.stringify(rejected('inventory_failed'))+'\n');process.exitCode=2;});
module.exports={analyze,LIMITS};
