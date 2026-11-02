'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto'),{spawnSync}=require('node:child_process');
const {memory,gate,KEY,stateKey}=require('./helpers/ebay-memory.cjs');
const {brandedMemory}=require('./helpers/ebay-branded-memory.cjs');
const {REQUEST_SCHEMA,createReviewedMigration,prepare,manifestSha256}=require('../scripts/review-ebay-state-migration.cjs');
const {verifyNonEbaySeal:verify,sealNonEbayState,sealReviewedNonEbayState,stripSeal,canonicalJsonSha256,SEAL_FIELD}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const {GATE}=require('../src/lib/pokemon/ebayDeletionStore.cjs');
const NOW=1900000000000,ID='00000000-0000-4000-8000-000000000001',OTHER='synthetic-different-reviewed-migration-key-000';
const STATE='projects/synthetic-state/buckets/synthetic-state-fixture',QUEUE='projects/synthetic-state/buckets/synthetic-queue-fixture';
const uuid=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const chat=(id=ID)=>({id,version:3,title:'Legacy catalog conversation',createdAt:NOW,updatedAt:NOW+1,expiresAt:NOW+86400000,messages:[{role:'user',text:'Choose a catalog printing'}],workspaceId:null,pending:null,requiresReconfirmation:true});
const workspace=(id=ID)=>({id,version:3,expiresAt:NOW+86400000,session:{schema:'pokemon.pivota-collector-session.v1',turns:[{type:'ask',question:'Synthetic catalog question'}],limit:5,expected_revision:'a'.repeat(64)},result:{schema:'pokemon.collector-journey.v1',live_offers:[],purchase_ready:false},next_step:null,savedDecision:null,needsReconfirmation:true,limit:5});
const bookmark=(id=ID)=>({id,kind:'catalog_bookmark',card:{card_id:'ja:SV4A:349/190:holo',name:'Synthetic card',language:'ja',set_code:'SV4A',collector_number:'349/190'},catalogRevision:'a'.repeat(64),conversationId:ID,messageId:ID,savedAt:NOW,expiresAt:NOW+86400000,ownershipVerified:false,transactionReady:false});
function personal(kind,id=ID){
 const condition={kind:'unspecified',description:null,grade_company:null,grade:null},version=1,card_id='ja:SV4A:349/190:holo';
 const values=kind==='collection_items'?{condition,quantity:2,notes:'Manual collection note',ownership_attested:true}:{condition,market:'JP',currency:'JPY',threshold_minor:1000,monitoring_consent:true};
 return {schema:kind==='collection_items'?'pokemon.personal-collection.v1':'pokemon.price-alert-preference.v1',id,card_id,...values,source:'user_reported',ownership_verified:false,transaction_verified:false,version,createdAt:NOW,updatedAt:NOW+1,expiresAt:NOW+86400000,input_sha256:createHash('sha256').update(JSON.stringify({id,version:0,...values})).digest('hex'),...(kind==='price_alerts'?{basis:'listing_ask',unit_id:null,evaluation_status:'paused_requires_verified_feed_and_unit'}:{})};
}
const bodyFor=(kind,id)=>kind==='chats'?chat(id):kind==='workspaces'?workspace(id):kind==='bookmarks'?bookmark(id):personal(kind,id);
const declaration=(name,origin='catalog',sources=['catalog'])=>({name,origin,sources,reviewer:'Synthetic fixture reviewer',evidence:'Explicit synthetic source audit for this exact fixture; no production review asserted'});
async function setup(kinds=['chats']){
 const state=brandedMemory('synthetic-state-fixture'),queue=brandedMemory('synthetic-queue-fixture');await gate(queue,'closed');const rows=[];
 for(let i=0;i<kinds.length;i++){const kind=kinds[i],id=uuid(i+1),name=stateKey(kind,undefined,id);await state.write(name,bodyFor(kind,id),'0');rows.push(declaration(name,['collection_items','price_alerts'].includes(kind)?'user-reported':'catalog',['collection_items','price_alerts'].includes(kind)?['user_reported']:['catalog']));}
 state.operations.length=0;queue.operations.length=0;
 const context={state:state.backend,queue:queue.backend,key:KEY,stateResource:STATE,queueResource:QUEUE},migration=createReviewedMigration(context),request={schema:REQUEST_SCHEMA,rows};
 const review=await migration.prepare(request);
 return {state,queue,context,migration,request,...review};
}
const approved=h=>({approvedManifestSha256:h.manifestSha256,maintenanceConfirmed:true});
test('prepare is read-only and creates an exact canonical resource/path/generation/body/source review manifest',async()=>{
 const h=await setup(['chats','workspaces','bookmarks','collection_items','price_alerts']);
 assert.equal(h.dryRun,true);assert.equal(h.writes,0);assert.equal(h.productionApproved,false);assert.equal(h.manifest.rows.length,5);assert.equal(manifestSha256(h.manifest),h.manifestSha256);
 for(const row of h.manifest.rows){const raw=await h.state.read(row.name);assert.equal(row.generation,raw.generation);assert.equal(row.bodySha256,canonicalJsonSha256(raw.value));assert.ok(row.reviewer&&row.evidence);}
 assert.equal(h.state.operations.filter(([op])=>op==='write'||op==='remove').length,0);assert.equal(h.queue.operations.length,0);
 await assert.rejects(prepare(h.request,{state:{read:h.state.read},key:KEY,stateResource:STATE,queueResource:QUEUE}),{code:'migration_backend_identity_required'});
});
test('apply requires an exact supplied approval and explicit maintenance; default invocation never writes',async()=>{
 const h=await setup();for(const options of [undefined,{}, {approvedManifestSha256:'0'.repeat(64),maintenanceConfirmed:true},{approvedManifestSha256:h.manifestSha256},{approvedManifestSha256:h.manifestSha256,maintenanceConfirmed:false}])await assert.rejects(h.migration.apply(h.manifest,options));
 assert.ok(!h.state.operations.some(([op])=>op==='write'));assert.ok(!h.queue.operations.some(([op])=>op==='write'));
});
test('migration refuses a different real state or queue bucket even if caller resource strings and row bodies match',async()=>{
 for(const kind of ['state','queue']){
  const h=await setup(),other=brandedMemory('synthetic-unapproved-'+kind);
  if(kind==='state')for(const [name,row]of h.state.map)other.map.set(name,structuredClone(row));
  other.operations.length=0;
  await assert.rejects(createReviewedMigration({...h.context,[kind]:other.backend}).apply(h.manifest,approved(h)),{code:'migration_backend_resource_mismatch'});
  assert.deepEqual(other.operations,[]);assert.ok(!h.state.operations.some(([op])=>op==='write'));
 }
});
test('same bucket at another transport endpoint cannot reuse a reviewed migration manifest',async()=>{
 const h=await setup(),other=brandedMemory('synthetic-state-fixture',{endpoint:'https://other-synthetic-storage.invalid'});
 for(const [name,row]of h.state.map)other.map.set(name,structuredClone(row));other.operations.length=0;
 await assert.rejects(createReviewedMigration({...h.context,state:other.backend}).apply(h.manifest,approved(h)),{code:'migration_backend_identity_mismatch'});
 assert.deepEqual(other.operations,[]);assert.equal(h.manifest.stateBackend.bucket,'synthetic-state-fixture');assert.equal(h.projectOwnershipVerified,false);
});
test('caller-supplied identity properties, read-only wrappers and unsigned legacy manifests cannot forge a factory backend',async()=>{
 const h=await setup(),spoof={...h.context.state,...h.manifest.stateBackend};let reads=0;spoof.read=async()=>{reads++;throw Error('must not read');};
 await assert.rejects(prepare(h.request,{...h.context,state:spoof}),{code:'migration_backend_identity_required'});assert.equal(reads,0);
 const legacy=structuredClone(h.manifest);legacy.schema='pot.ebay-reviewed-state-migration-manifest.v1';delete legacy.stateBackend;delete legacy.queueBackend;
 await assert.rejects(h.migration.apply(legacy,approved(h)),{code:'migration_manifest_invalid'});assert.ok(!h.state.operations.some(([op])=>op==='write'));
});
test('an explicitly approved synthetic five-kind migration preserves every body field and issues the same storage proof',async()=>{
 const h=await setup(['chats','workspaces','bookmarks','collection_items','price_alerts']),before=new Map([...h.state.map].map(([k,r])=>[k,structuredClone(r.value)]));
 const result=await h.migration.apply(h.manifest,approved(h));assert.equal(result.appliedCount,5);assert.equal(result.deletedCount,0);assert.equal(result.productionApproved,false);assert.equal(result.externalQuiescenceVerified,false);
 for(const row of h.manifest.rows){const raw=await h.state.read(row.name);assert.equal(verify(row.name,raw.value,KEY),true);assert.deepEqual(stripSeal(raw.value),before.get(row.name));}
 assert.ok(!h.state.operations.some(([op])=>op==='remove'));assert.ok(!h.queue.operations.some(([op])=>op!=='read'));assert.equal((await h.queue.read(GATE)).value.mode,'closed');
});
test('reviewed issuance never weakens ordinary application legacy rejection',async()=>{
 const h=await setup(),row=h.manifest.rows[0],raw=await h.state.read(row.name);
 assert.equal(sealNonEbayState(row.name,raw.value,KEY,{origin:'catalog',sources:['catalog']},raw.value),null);
 await h.migration.apply(h.manifest,approved(h));assert.equal(verify(row.name,(await h.state.read(row.name)).value,KEY),true);
});
test('all explicit source/reviewer/evidence attestations are required; absence of an eBay word grants no review authority',async()=>{
 const h=await setup();for(const mutate of [r=>{delete r.reviewer;},r=>{r.evidence=' ';},r=>{r.origin='unknown';},r=>{r.sources=[];},r=>{r.sources=['ebay'];},r=>{r.sources=['other'];},r=>{r.sources=['catalog','catalog'];}]){
  const request=structuredClone(h.request);mutate(request.rows[0]);h.state.operations.length=0;await assert.rejects(h.migration.prepare(request));assert.deepEqual(h.state.operations,[]);
 }
});
test('gate absence, unreadability, v1 schema, key mismatch, open mode and resource mismatch reject without state writes',async()=>{
 for(const mode of ['missing','unreadable','v1','wrong-key','open','resource']){
  const h=await setup(),row=await h.queue.read(GATE);
  if(mode==='missing')await h.queue.remove(GATE,row.generation);
  else if(mode==='unreadable')h.queue.read=async()=>{throw Error('private provider response');};
  else if(mode==='resource')h.manifest.stateResource='projects/other-project/buckets/other-state-fixture';
  else await h.queue.write(GATE,mode==='v1'?{schema:'pot.ebay-restore-gate.v1',mode:'closed'}:{...row.value,...(mode==='wrong-key'?{identityKeyId:'0'.repeat(64)}:{mode:'open'})},row.generation);
  const options={approvedManifestSha256:manifestSha256(h.manifest),maintenanceConfirmed:true};await assert.rejects(h.migration.apply(h.manifest,options));assert.ok(!h.state.operations.some(([op])=>op==='write'));
 }
 const h=await setup();await assert.rejects(createReviewedMigration({...h.context,key:OTHER}).apply(h.manifest,approved(h)),{code:'migration_resource_or_key_mismatch'});assert.ok(!h.state.operations.some(([op])=>op==='write'));
});
test('preflight checks every row before any write and rejects changed generations, bodies or missing records',async()=>{
 for(const mode of ['generation','body','missing']){
  const h=await setup(['chats','chats']),last=h.manifest.rows.at(-1),raw=await h.state.read(last.name);
  if(mode==='generation')await h.state.write(last.name,{...raw.value,title:'concurrent change'},raw.generation);
  if(mode==='body')h.state.map.set(last.name,{...raw,value:{...raw.value,title:'same generation corrupt body'}});
  if(mode==='missing')await h.state.remove(last.name,raw.generation);
  h.state.operations.length=0;await assert.rejects(h.migration.apply(h.manifest,approved(h)));assert.ok(!h.state.operations.some(([op])=>op==='write'));assert.equal(Object.hasOwn(h.state.map.get(h.manifest.rows[0].name).value,SEAL_FIELD),false);
 }
});
test('mixed/eBay content, unknown lineage, existing proofs and sticky quarantine cannot be signed by an attestation alone',async()=>{
 const changes=[v=>({...v,title:'eBay seller reference'}),v=>({...v,title:'ｅＢａｙ seller account: synthetic-user'}),v=>({...v,messages:[{source:'ebay_us',seller:{userId:'synthetic'}}]}),
  v=>({...v,commerceAnchor:{opaque:'unknown legacy provider'}}),v=>({...v,ebayDeletionReviewRequired:true}),v=>({...v,[SEAL_FIELD]:{schema:'forged'}})];
 for(const change of changes){const h=await setup(),name=h.request.rows[0].name,raw=await h.state.read(name);await h.state.write(name,change(raw.value),raw.generation);h.state.operations.length=0;
  await assert.rejects(h.migration.prepare(h.request));assert.ok(!h.state.operations.some(([op])=>op==='write'));
 }
 const h=await setup(),row=h.manifest.rows[0],raw=await h.state.read(row.name);await h.state.write(row.name,{...raw.value,commerceAnchor:{opaque:'synthetic Mercari claim'}},raw.generation);
 h.request.rows[0]=declaration(row.name,'non-ebay-commerce',['mercari']);const explicit=await h.migration.prepare(h.request);assert.equal(explicit.dryRun,true,'known legacy commerce still requires an explicit per-object source audit');
});
test('state CAS races preserve concurrent business data and do not retry or overwrite',async()=>{
 const h=await setup(),write=h.state.write;let calls=0;
 h.state.write=async(name,value,generation,...rest)=>{calls++;const raw=await h.state.read(name);await write(name,{...raw.value,businessChange:'must remain'},raw.generation);return write(name,value,generation,...rest);};
 await assert.rejects(h.migration.apply(h.manifest,approved(h)),error=>error.code==='migration_state_conflict'&&error.appliedCount===0&&error.partial===false);assert.equal(calls,1);assert.equal((await h.state.read(h.manifest.rows[0].name)).value.businessChange,'must remain');
});
test('per-write raw reread and gate epoch recheck catch changes after preflight',async()=>{
 for(const mode of ['body','gate']){
  const h=await setup(),read=h.state.read;let reads=0;
  h.state.read=async(name,...rest)=>{const row=await read(name,...rest);if(++reads===2){if(mode==='body')return {...row,value:{...row.value,title:'same-generation changed body'}};await gate(h.queue,'open');}return row;};
  await assert.rejects(h.migration.apply(h.manifest,approved(h)));assert.ok(!h.state.operations.some(([op])=>op==='write'));
 }
});
test('the approved manifest snapshot cannot be changed while asynchronous preflight is running',async()=>{
 const h=await setup(['chats','chats']),originalNames=h.manifest.rows.map(r=>r.name),extra=stateKey('chats',undefined,uuid(3));
 await h.state.write(extra,chat(uuid(3)),'0');const extraRow=await h.state.read(extra),read=h.state.read;let changed=false;
 h.state.read=async(...args)=>{const row=await read(...args);if(!changed){changed=true;h.manifest.rows[1]={...h.manifest.rows[1],name:extra,generation:extraRow.generation,bodySha256:canonicalJsonSha256(extraRow.value)};}return row;};
 const result=await h.migration.apply(h.manifest,approved(h));assert.equal(result.appliedCount,2);
 for(const name of originalNames)assert.equal(verify(name,h.state.map.get(name).value,KEY),true);
 assert.equal(Object.hasOwn(h.state.map.get(extra).value,SEAL_FIELD),false,'an asynchronously substituted unapproved path must remain untouched');
});
test('approval arguments cannot override injected dependencies, and mutable key buffers are snapshotted before awaits',async()=>{
 const h=await setup();await assert.rejects(h.migration.apply(h.manifest,{...approved(h),key:OTHER}),{code:'migration_approval_invalid'});assert.ok(!h.state.operations.some(([op])=>op==='write'));
 const buffer=Buffer.from(KEY),read=h.queue.read;let first=true;
 h.queue.read=async(...args)=>{if(first){first=false;buffer.fill(42);}return read(...args);};
 await createReviewedMigration({...h.context,key:buffer}).apply(h.manifest,approved(h));assert.equal(verify(h.manifest.rows[0].name,h.state.map.get(h.manifest.rows[0].name).value,KEY),true);
});
test('partial batches and unknown write acknowledgements report uncertainty instead of claiming atomic success',async()=>{
 for(const committed of [false,true]){
  const h=await setup(['chats','chats']),write=h.state.write;let attempted=0;
  h.state.write=async(name,value,...rest)=>{attempted++;if(attempted===2){if(committed)await write(name,value,...rest);throw Error('private write response');}return write(name,value,...rest);};
  await assert.rejects(h.migration.apply(h.manifest,approved(h)),error=>error.code==='migration_write_outcome_unknown'&&error.appliedCount===1&&error.partial===true&&error.writeOutcomeMayBeUnknown===true&&!error.message.includes('private'));
  assert.equal(attempted,2);assert.equal(verify(h.manifest.rows[0].name,h.state.map.get(h.manifest.rows[0].name).value,KEY),true);
 }
});
test('a forty-five-object synthetic review prepares without mutation and applies only the exact approved set',async()=>{
 const h=await setup(Array(45).fill('chats'));assert.equal(h.manifest.rows.length,45);assert.ok(!h.state.operations.some(([op])=>op==='write'));
 const result=await h.migration.apply(h.manifest,approved(h));assert.equal(result.appliedCount,45);assert.equal(result.deletedCount,0);assert.equal(result.productionApproved,false);
});
test('CLI accepts stdin manifest only for offline reporting and refuses apply/key arguments without revealing values',async()=>{
 const h=await setup(),command=require.resolve('../scripts/review-ebay-state-migration.cjs');
 const report=spawnSync(process.execPath,[command],{input:JSON.stringify(h.manifest),encoding:'utf8',env:{PATH:process.env.PATH}});assert.equal(report.status,0,report.stderr);const parsed=JSON.parse(report.stdout);assert.equal(parsed.manifestSha256,h.manifestSha256);assert.equal(parsed.dryRun,true);assert.equal(parsed.writes,0);assert.equal(parsed.stateReads,0);assert.equal(parsed.productionApproved,false);
 const bad=spawnSync(process.execPath,[command,'--apply','--key','synthetic-argument-must-not-echo'],{input:JSON.stringify(h.manifest),encoding:'utf8',env:{PATH:process.env.PATH}});assert.equal(bad.status,1);assert.ok(!bad.stdout.includes('synthetic-argument'));assert.ok(!bad.stderr.includes('synthetic-argument'));assert.equal(JSON.parse(bad.stderr).error,'migration_cli_report_only');
});
test('operator preflight rejects a later row whose raw body fits but FINAL proof exceeds the workspace cap, with zero batch writes',async()=>{
 const h=await setup(['chats','workspaces']),entry=h.manifest.rows.find(r=>r.name.includes('/workspaces/')),raw=await h.state.read(entry.name);
 const base={...raw.value,result:{note:''}},padding=1048576-1-Buffer.byteLength(JSON.stringify(base)),large={...base,result:{note:'x'.repeat(padding)}};
 assert.equal(Buffer.byteLength(JSON.stringify(large)),1048576-1);await h.state.write(entry.name,large,raw.generation);
 const changed=await h.state.read(entry.name);entry.generation=changed.generation;entry.bodySha256=canonicalJsonSha256(large);h.manifestSha256=manifestSha256(h.manifest);h.state.operations.length=0;
 await assert.rejects(h.migration.apply(h.manifest,approved(h)),{code:'migration_record_size_limit'});assert.ok(!h.state.operations.some(([op])=>op==='write'));
 assert.ok([...h.state.map.values()].every(r=>!Object.hasOwn(r.value,SEAL_FIELD)),'earlier valid rows must also remain untouched');
});
test('reviewed issuance and application preserve exact FINAL boundary headroom without trimming records',async()=>{
 for(const kind of ['workspaces','chats']){
  const h=await setup([kind]),entry=h.manifest.rows[0],raw=await h.state.read(entry.name),limit=kind==='workspaces'?1048576:2097152;
  const withText=n=>({...raw.value,...(kind==='workspaces'?{result:{note:'x'.repeat(n)}}:{messages:[{text:'x'.repeat(n)}]})});
  const review=body=>({schema:'pot.ebay-reviewed-origin-attestation.v1',origin:'catalog',sources:['catalog'],reviewer:entry.reviewer,evidence:entry.evidence,bodySha256:canonicalJsonSha256(body)});
  const small=sealReviewedNonEbayState(entry.name,withText(0),KEY,review(withText(0)));assert.ok(small);
  const padding=limit-Buffer.byteLength(JSON.stringify(small)),exact=withText(padding);await h.state.write(entry.name,exact,raw.generation);
  const proposal=await h.migration.prepare(h.request);await h.migration.apply(proposal.manifest,{approvedManifestSha256:proposal.manifestSha256,maintenanceConfirmed:true});
  const final=await h.state.read(entry.name);assert.equal(Buffer.byteLength(JSON.stringify(final.value)),limit);assert.equal(verify(entry.name,final.value,KEY),true);assert.equal((kind==='workspaces'?stripSeal(final.value).result.note:stripSeal(final.value).messages[0].text).length,padding);
 }
});
