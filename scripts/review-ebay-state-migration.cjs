'use strict';
// Offline operator module. No provider clients, environment credentials, state
// enumeration, gate changes or deletes. CLI mode only reports a stdin manifest.
const {identityKeyId}=require('../src/lib/pokemon/ebayDeletion.cjs');
const {canonicalJsonSha256,sealReviewedNonEbayState,stripSeal,SEAL_FIELD}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const {getObjectBackendIdentity}=require('../src/lib/pokemon/googleObjectBackend.cjs');
const REQUEST_SCHEMA='pot.ebay-reviewed-state-migration-request.v1';
const MANIFEST_SCHEMA='pot.ebay-reviewed-state-migration-manifest.v2';
const REVIEW_SCHEMA='pot.ebay-reviewed-origin-attestation.v1';
const GATE='ebay-deletion/v1/control/restore-gate.json';
const NAME=/^beta-v1\/owners\/[a-f0-9]{64}\/(?:chats|workspaces|bookmarks|collection_items|price_alerts)\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/;
const RESOURCE=/^projects\/[a-z0-9][a-z0-9-]{2,62}\/buckets\/[a-z0-9][a-z0-9._-]{1,221}[a-z0-9]$/;
const SOURCES=new Set(['catalog','user_reported','mercari','snkrdunk','shopify']);
const ORIGINS=new Set(['catalog','user-reported','non-ebay-commerce']);
const fail=code=>{throw Object.assign(Error(code),{code});};
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const exact=(v,keys)=>plain(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const text=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const generation=v=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v);
const reviewFields=['name','origin','sources','reviewer','evidence'];
function checkedReview(row,manifest=false){
 if(!exact(row,[...reviewFields,...(manifest?['generation','bodySha256']:[])])||!NAME.test(row.name)||!ORIGINS.has(row.origin)||
  !Array.isArray(row.sources)||row.sources.length<1||row.sources.length>5||row.sources.some(s=>!SOURCES.has(s))||new Set(row.sources).size!==row.sources.length||
  !text(row.reviewer,200)||!text(row.evidence,2000)||manifest&&(!generation(row.generation)||!hash(row.bodySha256)))fail('migration_review_invalid');
 if(row.origin==='catalog'&&(row.sources.length!==1||row.sources[0]!=='catalog')||
   row.origin==='user-reported'&&(row.sources.length!==1||row.sources[0]!=='user_reported')||
   row.origin==='non-ebay-commerce'&&(row.sources.includes('user_reported')||!row.sources.some(s=>['mercari','snkrdunk','shopify'].includes(s))))fail('migration_review_invalid');
 return row;
}
function rowsValid(rows,manifest=false){
 if(!Array.isArray(rows)||rows.length<1||rows.length>200)fail('migration_rows_invalid');
 rows.forEach(row=>checkedReview(row,manifest));if(new Set(rows.map(r=>r.name)).size!==rows.length)fail('migration_duplicate_path');
}
function checkedManifest(manifest){
 if(!exact(manifest,['schema','identityKeyId','stateResource','queueResource','stateBackend','queueBackend','rows'])||manifest.schema!==MANIFEST_SCHEMA||!hash(manifest.identityKeyId)||
  !RESOURCE.test(manifest.stateResource)||!RESOURCE.test(manifest.queueResource)||!backendShape(manifest.stateBackend)||!backendShape(manifest.queueBackend))fail('migration_manifest_invalid');
 rowsValid(manifest.rows,true);return manifest;
}
function manifestSha256(manifest){checkedManifest(manifest);try{return canonicalJsonSha256(manifest);}catch{fail('migration_manifest_invalid');}}
function backendShape(identity){return exact(identity,['schema','provider','bucket','endpoint','identitySha256'])&&identity.schema==='pot.object-backend-identity.v1'&&identity.provider==='gcs'&&
 typeof identity.bucket==='string'&&/^[a-z0-9-]{3,63}$/.test(identity.bucket)&&typeof identity.endpoint==='string'&&identity.endpoint.length>0&&identity.endpoint.length<=2048&&hash(identity.identitySha256);}
function dependencies(options,writable=false){
 if(!options||typeof options.state?.read!=='function'||writable&&(typeof options.state?.write!=='function'||typeof options.queue?.read!=='function')||
  !RESOURCE.test(options.stateResource)||!RESOURCE.test(options.queueResource))fail('migration_dependencies_invalid');
 let key,keyId;try{key=Buffer.isBuffer(options.key)?Buffer.from(options.key):options.key;keyId=identityKeyId(key);}catch{fail('migration_key_invalid');}
 const stateBackend=getObjectBackendIdentity(options.state),queueBackend=getObjectBackendIdentity(options.queue);
 if(!backendShape(stateBackend)||!backendShape(queueBackend))fail('migration_backend_identity_required');
 if(options.stateResource.split('/').at(-1)!==stateBackend.bucket||options.queueResource.split('/').at(-1)!==queueBackend.bucket)fail('migration_backend_resource_mismatch');
 return {...options,key,keyId,stateBackend,queueBackend};
}
async function stateRead(context,name){
 let row;try{row=await context.state.read(name,context.deadline);}catch{fail('migration_state_unavailable');}
 if(!row||!generation(row.generation)||!plain(row.value))fail('migration_state_missing_or_invalid');
 return row;
}
function bodyHash(value){try{return canonicalJsonSha256(value);}catch{fail('migration_body_invalid');}}
function reviewedCandidate(context,row,value){
 let result;
 try{result=sealReviewedNonEbayState(row.name,value,context.key,{schema:REVIEW_SCHEMA,origin:row.origin,sources:row.sources,
  reviewer:row.reviewer,evidence:row.evidence,bodySha256:row.bodySha256});}
 catch(error){fail(error?.code==='deletion_provenance_size'?'migration_record_size_limit':'migration_source_review_rejected');}
 if(!result)fail(Object.hasOwn(value,SEAL_FIELD)?'migration_seal_already_present':'migration_source_review_rejected');
 return result;
}
async function checkedGate(context,expected){
 let row;try{row=await context.queue.read(GATE,context.deadline);}catch{fail('migration_gate_unavailable');}
 if(!row||!generation(row.generation)||!exact(row.value,['schema','identityKeyId','mode'])||row.value.schema!=='pot.ebay-restore-gate.v2'||
  row.value.identityKeyId!==context.keyId||!['closed','replay'].includes(row.value.mode)||expected!==undefined&&row.generation!==expected)fail('migration_gate_invalid_or_changed');
 return row.generation;
}
async function prepare(request,options){
 const context=dependencies(options);
 if(!exact(request,['schema','rows'])||request.schema!==REQUEST_SCHEMA)fail('migration_request_invalid');
 try{request=stripSeal(request);}catch{fail('migration_request_invalid');}
 rowsValid(request.rows);const rows=[];
 for(const review of request.rows){
  const raw=await stateRead(context,review.name),row={...review,sources:[...review.sources].sort(),generation:raw.generation,bodySha256:bodyHash(raw.value)};
  reviewedCandidate(context,row,raw.value);rows.push(row);
 }
 const manifest={schema:MANIFEST_SCHEMA,identityKeyId:context.keyId,stateResource:context.stateResource,queueResource:context.queueResource,
  stateBackend:context.stateBackend,queueBackend:context.queueBackend,rows:rows.sort((a,b)=>a.name.localeCompare(b.name))};
 return {manifest,manifestSha256:manifestSha256(manifest),dryRun:true,writes:0,productionApproved:false,sourceAttestationsIndependentlyVerified:false,externalQuiescenceVerified:false,projectOwnershipVerified:false};
}
async function apply(manifest,options){
 const context=dependencies(options,true);checkedManifest(manifest);
 // Freeze the exact reviewed plan before the first await. Caller-owned objects
 // must not be able to change the approved row set while storage is being read.
 try{manifest=stripSeal(manifest);}catch{fail('migration_manifest_invalid');}
 const digest=manifestSha256(manifest);
 if(!hash(options.approvedManifestSha256)||options.approvedManifestSha256!==digest)fail('migration_exact_approval_required');
 if(options.maintenanceConfirmed!==true)fail('migration_maintenance_required');
 if(manifest.identityKeyId!==context.keyId||manifest.stateResource!==context.stateResource||manifest.queueResource!==context.queueResource)fail('migration_resource_or_key_mismatch');
 if(canonicalJsonSha256(manifest.stateBackend)!==canonicalJsonSha256(context.stateBackend)||canonicalJsonSha256(manifest.queueBackend)!==canonicalJsonSha256(context.queueBackend))fail('migration_backend_identity_mismatch');
 const epoch=await checkedGate(context);
 const validate=async review=>{
  const raw=await stateRead(context,review.name);
  if(raw.generation!==review.generation||bodyHash(raw.value)!==review.bodySha256)fail('migration_reviewed_state_changed');
  return reviewedCandidate(context,review,raw.value);
 };
 // Validate the entire review set before dispatching the first mutation. The
 // second read below plus CAS guards races; this is deliberately not advertised
 // as an atomic multi-object transaction or as proof of externally drained IO.
 for(const review of manifest.rows)await validate(review);
 let appliedCount=0;
 try{
  for(const review of manifest.rows){
   await checkedGate(context,epoch);const candidate=await validate(review);await checkedGate(context,epoch);
   try{await context.state.write(review.name,candidate,review.generation,context.deadline);}
   catch(error){fail(error?.code==='state_version_conflict'?'migration_state_conflict':'migration_write_outcome_unknown');}
   appliedCount++;
  }
 }catch(error){throw Object.assign(Error(error?.code||'migration_apply_failed'),{code:error?.code||'migration_apply_failed',manifestSha256:digest,appliedCount,partial:appliedCount>0||error?.code==='migration_write_outcome_unknown',writeOutcomeMayBeUnknown:error?.code==='migration_write_outcome_unknown'});}
 return {manifestSha256:digest,dryRun:false,appliedCount,gateChanged:false,deletedCount:0,productionApproved:false,sourceAttestationsIndependentlyVerified:false,externalQuiescenceVerified:false,projectOwnershipVerified:false};
}
function createReviewedMigration(options){return {prepare:request=>prepare(request,options),apply:async(manifest,approval={})=>{
 if(!plain(approval)||Object.keys(approval).some(k=>!['approvedManifestSha256','maintenanceConfirmed'].includes(k)))fail('migration_approval_invalid');
 return apply(manifest,{...options,approvedManifestSha256:approval.approvedManifestSha256,maintenanceConfirmed:approval.maintenanceConfirmed});
}};}
async function cli(){
 if(process.argv.slice(2).some(arg=>arg!=='--report'))fail('migration_cli_report_only');
 const parts=[];let size=0;for await(const part of process.stdin){size+=part.length;if(size>512*1024)fail('migration_manifest_too_large');parts.push(part);}
 let manifest;try{manifest=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{fail('migration_manifest_invalid');}
 const digest=manifestSha256(manifest);
 process.stdout.write(JSON.stringify({schema:'pot.ebay-reviewed-state-migration-report.v1',manifestSha256:digest,rowCount:manifest.rows.length,dryRun:true,stateReads:0,writes:0,productionApproved:false,externalQuiescenceVerified:false})+'\n');
}
if(require.main===module)cli().catch(error=>{process.stderr.write(JSON.stringify({error:error?.code||'migration_report_failed',dryRun:true,writes:0})+'\n');process.exitCode=1;});
module.exports={REQUEST_SCHEMA,MANIFEST_SCHEMA,prepare,apply,createReviewedMigration,manifestSha256};
