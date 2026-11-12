'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path');
const {analyze,LIMITS}=require('../scripts/audit-ebay-managed-state.cjs');
const script=path.resolve(__dirname,'../scripts/audit-ebay-managed-state.cjs'),guard=path.resolve(__dirname,'helpers/offline-network-guard.cjs');
const owner='a'.repeat(64),uuid='00000000-0000-4000-8000-000000000001',name=kind=>`beta-v1/owners/${owner}/${kind}/${uuid}.json`;
const record=(body,kind='chats')=>({name:name(kind),generation:'1234567890123456',raw:JSON.stringify(body)});
const PRIVATE=['PRIVATE_CLIENT_SECRET_SENTINEL','PRIVATE_ACCESS_TOKEN_SENTINEL','PRIVATE_VERIFICATION_TOKEN_SENTINEL','PRIVATE_SELLER_ID_SENTINEL','PRIVATE_USERNAME_SENTINEL','PRIVATE_TITLE_SENTINEL','https://private-sentinel.invalid/listing/PRIVATE_URL_SENTINEL'];
function withoutSecrets(value){const output=typeof value==='string'?value:JSON.stringify(value);for(const secret of PRIVATE)assert.ok(!output.includes(secret),'redacted report cannot include synthetic sensitive values');return output;}
function cli(input,args=[]){const result=spawnSync(process.execPath,['--require',guard,script,...args],{input,encoding:'utf8',maxBuffer:2*1024*1024});withoutSecrets(result.stdout);withoutSecrets(result.stderr);assert.equal(result.stderr,'');return result;}
test('inventory reports only bounded metadata/flags and never emits raw seller, text, URL or credential values',()=>{
 const body={title:PRIVATE[5],notes:PRIVATE[6],client_secret:PRIVATE[0],access_token:PRIVATE[1],verificationToken:PRIVATE[2],offers:[{source:'ebay_us',seller:{userId:PRIVATE[3],username:PRIVATE[4]},url:PRIVATE[6]}],commerceAnchor:{offer_hashes:['opaque']},messages:[{text:'eBay reference '+PRIVATE[4],commerce:{operation:'research'}}]};
 const input=record(body),before=JSON.stringify(input),result=analyze([input]);withoutSecrets(result);assert.equal(JSON.stringify(input),before);
 assert.equal(result.readOnly,true);assert.equal(result.sourceAttestation,'not_performed');const row=result.records[0];
 assert.equal(row.name,input.name);assert.equal(row.generation,input.generation);assert.equal(row.sha256,createHash('sha256').update(input.raw).digest('hex'));
 assert.equal(row.classification,'unsigned_legacy');assert.equal(row.needsReview,true);assert.equal(row.analysisComplete,true);
 assert.deepEqual(row.flags,{provenancePresent:false,opaqueCommerce:true,messageCommerce:true,explicitEbayReference:true,suspectCredentialKeys:true,suspiciousPropertyNames:false});
 assert.equal(row.sourceCounts.ebay_us,1);assert.equal(Object.hasOwn(row,'body'),false);assert.equal(Object.hasOwn(row,'text'),false);
});
test('provenance presence is explicitly unverified without a key; every unsigned legacy record still requires review',()=>{
 const result=analyze([record({messages:[{text:'Ordinary card conversation'}]}),record({ebayStateProvenance:{schema:'untrusted-marker',mac:PRIVATE[0],sources:['catalog']}})]);withoutSecrets(result);
 assert.equal(result.provenanceVerification,'not_performed_no_key');assert.equal(result.summary.unsignedLegacyRecords,1);assert.equal(result.summary.provenancePresentRecords,1);
 assert.ok(result.records.every(r=>r.needsReview));assert.equal(result.records[1].classification,'unverified_provenance');assert.ok(!JSON.stringify(result).includes('proven_non_ebay'));
});
test('all five exact managed paths are accepted; foreign/unsafe paths and invalid metadata never leak their contents',()=>{
 const good=['chats','workspaces','bookmarks','collection_items','price_alerts'].map(kind=>record({source:'user_reported'},kind));
 const input=[...good,{...record({}),name:PRIVATE[6]},{...record({}),name:'beta-v1/owners/'+PRIVATE[3]+'/chats/'+uuid+'.json'},{...record({}),generation:PRIVATE[1]},{...record({}),name:'beta-v1/owners/'+owner+'/chats/../'+PRIVATE[4]+'.json'}];
 const result=analyze(input);withoutSecrets(result);assert.equal(result.summary.analyzedRecords,5);assert.equal(result.summary.rejectedRecords,4);assert.equal(result.status,'partial');assert.ok(result.records.slice(5).every(r=>r.status==='rejected'));
 assert.equal(Object.hasOwn(result.records[5],'name'),false);assert.equal(Object.hasOwn(result.records[7],'generation'),false);
});
test('invalid JSON, primitive roots and unexpected record fields produce fixed errors alongside safe partial results',()=>{
 const input=[record({source:'mercari'}),{...record({}),raw:'{"'+PRIVATE[0]+'":'},record(PRIVATE[1]),{...record({}),[PRIVATE[2]]:'hidden'}];
 const result=analyze(input);withoutSecrets(result);assert.equal(result.summary.analyzedRecords,1);assert.deepEqual(result.records.slice(1).map(r=>r.error),['invalid_json','body_not_object','invalid_record']);
});
test('known source values are enums only, unknown source names and keys cannot enter counters or pollute prototypes',()=>{
 const raw='{"source":"__proto__","__proto__":{"polluted":"'+PRIVATE[0]+'"},"constructor":{"prototype":{"polluted":"'+PRIVATE[1]+'"}},"platforms":[{"source":"mercari"},{"source":"'+PRIVATE[3]+'"}],"sources":["snkrdunk","shopify","catalog","user_reported"]}';
 const result=analyze([{...record({}),raw}]);withoutSecrets(result);assert.equal({}.polluted,undefined);assert.equal(result.records[0].flags.suspiciousPropertyNames,true);assert.equal(result.summary.sourceCounts.unknown,2);assert.equal(result.summary.sourceCounts.mercari,1);
 assert.deepEqual(Object.keys(result.summary.sourceCounts),['ebay','ebay_us','mercari','snkrdunk','shopify','catalog','user_reported','unknown']);
});
test('record count and per-record byte limits fail closed without inspecting or printing oversized content',()=>{
 const tooMany=analyze(Array.from({length:LIMITS.maxRecords+1},()=>record({secret:PRIVATE[0]})));withoutSecrets(tooMany);assert.equal(tooMany.error,'record_count_limit');assert.deepEqual(tooMany.records,[]);
 const raw=PRIVATE[0]+'x'.repeat(LIMITS.maxRecordBytes),result=analyze([{...record({}),raw}]);withoutSecrets(result);assert.equal(result.records[0].error,'record_byte_limit');assert.equal(result.records[0].analysisComplete,false);assert.equal(Object.hasOwn(result.records[0],'sha256'),false);
});
test('aggregate raw byte cap bounds a many-record batch without leaking later raw contents',()=>{
 const raw=JSON.stringify({padding:'x'.repeat(LIMITS.maxRecordBytes-30)}),result=analyze(Array.from({length:9},()=>({...record({}),raw})));withoutSecrets(result);assert.equal(result.status,'partial');assert.equal(result.summary.analyzedRecords,8);assert.equal(result.records[8].error,'total_raw_byte_limit');
});
test('depth/node limits reject incomplete scans rather than claiming absent sensitive fields',()=>{
 let value={secret:PRIVATE[0]};for(let i=0;i<LIMITS.maxDepth+1;i++)value={nested:value};const depth=analyze([record(value)]);withoutSecrets(depth);assert.equal(depth.records[0].error,'depth_limit');assert.equal(depth.records[0].analysisComplete,false);assert.equal(Object.hasOwn(depth.records[0],'flags'),false);
 const nodes=analyze([record({values:Array.from({length:LIMITS.maxNodes+1},()=>PRIVATE[1])})]);withoutSecrets(nodes);assert.equal(nodes.records[0].error,'node_limit');assert.equal(nodes.records[0].needsReview,true);
});
test('record getter errors or malformed Unicode never expose thrown messages or mutate input',()=>{
 let invoked=false;const input={generation:'1',raw:'{}'};Object.defineProperty(input,'name',{enumerable:true,get(){invoked=true;throw Error(PRIVATE[0]);}});
 const result=analyze([input]);withoutSecrets(result);assert.equal(invoked,false);assert.equal(result.records[0].error,'invalid_record');
 const unicode=analyze([{...record({}),raw:'\ud800'}]);assert.equal(unicode.records[0].error,'invalid_raw_unicode');
});
test('CLI stdin-only JSON analysis has empty stderr and no secret values in stdout',()=>{
 const input=[record({clientSecret:PRIVATE[0],seller:{id:PRIVATE[3]},messages:[{text:PRIVATE[5]}]})],result=cli(JSON.stringify(input));assert.equal(result.status,0);const parsed=JSON.parse(result.stdout);assert.equal(parsed.summary.suspectCredentialKeyRecords,1);assert.equal(parsed.records[0].needsReview,true);
 const rejected=cli(JSON.stringify(input),[PRIVATE[6]]);assert.equal(rejected.status,2);assert.equal(JSON.parse(rejected.stdout).error,'unsupported_arguments');
});
test('CLI parse/UTF-8/partial-input failures emit fixed redacted JSON only',()=>{
 for(const input of ['{"'+PRIVATE[0],Buffer.from([0xff]),JSON.stringify([{name:PRIVATE[6],generation:'1',raw:PRIVATE[0]}])]){const result=cli(input);assert.equal(result.status,2);assert.ok(['rejected','partial'].includes(JSON.parse(result.stdout).status));}
});
test('CLI input byte cap stops buffering and returns a fixed failure',()=>{
 const result=cli(' '.repeat(LIMITS.maxInputBytes+1));assert.equal(result.status,2);assert.equal(JSON.parse(result.stdout).error,'input_byte_limit');
});

test('NFKC fullwidth eBay references are flagged while the raw text and private sentinels remain absent',()=>{
 const input=[record({source:'ｅｂａｙ＿ｕｓ',messages:[{text:'ｅＢａｙ '+PRIVATE[3]+' '+PRIVATE[4]}],client_secret:PRIVATE[0]})];
 const result=analyze(input);withoutSecrets(result);assert.equal(result.records[0].flags.explicitEbayReference,true);assert.equal(result.records[0].sourceCounts.unknown,1);assert.equal(result.records[0].needsReview,true);assert.ok(!JSON.stringify(result).includes('ｅＢａｙ'));
 const output=cli(JSON.stringify(input));assert.equal(output.status,0);assert.equal(JSON.parse(output.stdout).records[0].flags.explicitEbayReference,true);assert.ok(!output.stdout.includes('ｅｂａｙ＿ｕｓ'));
});
