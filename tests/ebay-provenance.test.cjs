'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash,createHmac}=require('node:crypto');
const {SEAL_FIELD,SCHEMA,stripSeal,verifyNonEbaySeal:verify,sealNonEbayState:seal,getVerifiedOrigin}=require('../src/lib/pokemon/ebayStateProvenance.cjs');
const KEY='synthetic-provenance-fixture-key-only-0000',OTHER='synthetic-different-key-fixture-only-0000';
const ID='00000000-0000-4000-8000-000000000001',SECOND='00000000-0000-4000-8000-000000000002',NOW=1900000000000;
const name=(kind='chats',owner='a'.repeat(64),id=ID)=>`beta-v1/owners/${owner}/${kind}/${id}.json`;
const catalog={origin:'catalog',sources:['catalog']},personal={origin:'user-reported',sources:['user_reported']};
const commerce=sources=>({origin:'non-ebay-commerce',sources});
const chat=()=>({id:ID,version:0,title:'New chat',createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true});
const workspace=()=>({id:ID,version:0,expiresAt:NOW+86400000,session:null,result:null,next_step:null,savedDecision:null,needsReconfirmation:true,limit:5});
const bookmark=()=>({id:ID,kind:'catalog_bookmark',card:{card_id:'ja:SV4A:349/190:holo',name:'Synthetic card',language:'ja',set_code:'SV4A',collector_number:'349/190'},catalogRevision:'b'.repeat(64),conversationId:SECOND,messageId:SECOND,savedAt:NOW,expiresAt:NOW+86400000,ownershipVerified:false,transactionReady:false});
function holding(kind='collection_items',notes=''){
 const condition={kind:'unspecified',description:null,grade_company:null,grade:null},card_id='ja:SV4A:349/190:holo';
 const values=kind==='collection_items'?{condition,quantity:2,notes,ownership_attested:true}:{condition,market:'JP',currency:'JPY',threshold_minor:1000,monitoring_consent:true};
 return {schema:kind==='collection_items'?'pokemon.personal-collection.v1':'pokemon.price-alert-preference.v1',id:ID,card_id,...values,source:'user_reported',ownership_verified:false,transaction_verified:false,version:0,createdAt:NOW,updatedAt:NOW,expiresAt:NOW+86400000,input_sha256:createHash('sha256').update(JSON.stringify({id:ID,card_id,...values})).digest('hex'),...(kind==='price_alerts'?{basis:'listing_ask',unit_id:null,evaluation_status:'paused_requires_verified_feed_and_unit'}:{})};
}
const signed=()=>seal(name(),chat(),KEY,catalog,null);
const researched=old=>({...old,version:1,commerceAnchor:{offer_hashes:[{request_hash:'c'.repeat(64),evidence_hash:'d'.repeat(64)}]},messages:[{id:SECOND,role:'assistant',text:'Seller listing research',commerce:{schema:'pokemon.chat-commerce-summary.v1',platforms:[{source:'mercari',status:'live',offer_count:1}]}}]});
test('only exact fresh records from trusted known issuers receive new object-bound seals across all five kinds',()=>{
 for(const [kind,body,hint] of [['chats',chat(),catalog],['workspaces',workspace(),catalog],['bookmarks',bookmark(),catalog],['collection_items',holding('collection_items','Manual collection note'),personal],['price_alerts',holding('price_alerts'),personal]]){
  const result=seal(name(kind),body,KEY,hint,null);assert.ok(result,kind);assert.equal(verify(name(kind),result,KEY),true);assert.equal(result[SEAL_FIELD].schema,SCHEMA);assert.deepEqual(stripSeal(result),body);assert.equal(Object.hasOwn(body,SEAL_FIELD),false);
 }
});
test('trusted catalog mutations require the full verified old body and preserve canonical order independence',()=>{
 const old=signed(),next=seal(name(),{...old,version:1,title:'A catalog question',messages:[{text:'Choose a catalog printing',role:'user'}]},KEY,catalog,old);
 assert.ok(next);assert.equal(verify(name(),next,KEY),true);
 const reverse=v=>Array.isArray(v)?v.map(reverse):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).reverse().map(k=>[k,reverse(v[k])])):v;
 assert.equal(verify(name(),reverse(next),KEY),true);assert.deepEqual(getVerifiedOrigin(name(),next,KEY),catalog);
});
test('body, metadata and nested content tampering cannot verify or serve as a signing old state',()=>{
 const old=signed();
 for(const mutate of [v=>{v.version++;},v=>{v.title='tampered';},v=>{v.messages.push({text:'tampered'});},v=>{v[SEAL_FIELD].origin='non-ebay-commerce';},v=>{v[SEAL_FIELD].sources=['mercari'];},v=>{v[SEAL_FIELD].identityKeyId='0'.repeat(64);},v=>{v[SEAL_FIELD].mac='0'.repeat(64);},v=>{v[SEAL_FIELD].extra=true;}]){
  const forged=structuredClone(old);mutate(forged);assert.equal(verify(name(),forged,KEY),false);assert.equal(seal(name(),chat(),KEY,catalog,forged),null);
 }
});
test('seals cannot transfer owners, document ids, kinds, namespaces or HMAC keys',()=>{
 const old=signed();for(const target of [name('chats','b'.repeat(64)),name('chats','a'.repeat(64),SECOND),name('workspaces'),'other-prefix/'+name(),name().replace('4000','5000')]){
  assert.equal(verify(target,old,KEY),false);assert.equal(seal(target,{...old,id:SECOND},KEY,catalog,old),null);
 }
 assert.equal(verify(name(),old,OTHER),false);assert.equal(seal(name(),chat(),OTHER,catalog,old),null);assert.equal(verify(name(),old,'short'),false);assert.equal(seal(name(),chat(),'short',catalog,null),null);
});
test('raw forged seals and unsealed legacy records never promote themselves through trusted hints',()=>{
 const fake={...chat(),[SEAL_FIELD]:{schema:SCHEMA,identityKeyId:'0'.repeat(64),origin:'catalog',sources:['catalog'],mac:'0'.repeat(64)}};
 assert.equal(verify(name(),fake,KEY),false);assert.equal(seal(name(),fake,KEY,catalog,null),null);assert.equal(seal(name(),chat(),KEY,catalog,fake),null);
 for(const legacy of [chat(),{...chat(),messages:[{text:'Legacy catalog conversation'}]},{...signed(),[SEAL_FIELD]:{schema:'legacy-v0'}}])assert.equal(seal(name(),chat(),KEY,catalog,legacy),null);
 assert.equal(seal(name(),{...chat(),messages:[{text:'Not an initial record'}]},KEY,catalog,null),null);
 assert.equal(seal(name('workspaces'),{...workspace(),result:{catalog:'arbitrary'}},KEY,catalog,null),null);
 assert.equal(seal(name(),researched(chat()),KEY,commerce(['mercari']),null),null);
});
test('origins and source sets reject unknown, eBay, default, duplicate, absent or cross-kind declarations',()=>{
 for(const hint of [null,{},catalog&&{origin:'other',sources:['catalog']},{origin:'catalog',sources:null},{origin:'catalog',sources:[]},{origin:'catalog',sources:['ebay']},{origin:'catalog',sources:['unknown']},{origin:'catalog',sources:['catalog','catalog']},{origin:'catalog',sources:['mercari']},{origin:'catalog',sources:['catalog'],trusted:true},personal])assert.equal(seal(name(),chat(),KEY,hint,null),null);
 assert.equal(seal(name('collection_items'),holding(),KEY,catalog,null),null);
 assert.equal(seal(name('bookmarks'),bookmark(),KEY,commerce(['mercari']),null),null);
});
test('known non-eBay commerce origins require an old valid seal and cumulative sources cannot be downgraded',()=>{
 const old=signed(),one=seal(name(),researched(old),KEY,commerce(['mercari']),old);assert.ok(one);
 assert.deepEqual(getVerifiedOrigin(name(),one,KEY),{origin:'non-ebay-commerce',sources:['catalog','mercari']});
 const two=seal(name(),{...one,version:2},KEY,commerce(['snkrdunk']),one);assert.ok(two);assert.deepEqual(two[SEAL_FIELD].sources,['catalog','mercari','snkrdunk']);
 const catalogTurn=seal(name(),{...two,version:3,commerceAnchor:null,messages:[...two.messages,{role:'user',text:'A new catalog question'}]},KEY,catalog,two);assert.ok(catalogTurn);assert.equal(catalogTurn[SEAL_FIELD].origin,'non-ebay-commerce');assert.deepEqual(catalogTurn[SEAL_FIELD].sources,two[SEAL_FIELD].sources);
 const inherited=seal(name(),{...two,version:3},KEY,commerce([]),two);assert.ok(inherited);assert.deepEqual(inherited[SEAL_FIELD].sources,two[SEAL_FIELD].sources);
 assert.equal(seal(name(),researched(old),KEY,commerce([]),old),null);assert.equal(seal(name(),{...one,version:2},KEY,commerce(null),one),null);
});
test('catalog hints cannot introduce seller data, arbitrary commerce payloads or unknown root fields',()=>{
 const old=signed();
 for(const change of [{seller:{userId:'seller'}},{unexpected:'root field'},{commerceAnchor:{selection_hash:'opaque'}},{messages:[{seller:{username:'seller'}}]},{messages:[{offers:[{source:'mercari',title:'listing'}]}]}])assert.equal(seal(name(),{...old,...change},KEY,catalog,old),null);
});
test('explicit eBay text, source, platform and normalized URI prevent issuance even behind a trusted issuer',()=>{
 const old=signed();
 for(const text of ['eBay seller reference','ｅＢａｙ seller account: synthetic-user','https://www.ebay.com/usr/synthetic','Look at https://www.e%62ay.com/usr/synthetic','https://ｅｂａｙ.com/usr/synthetic'])assert.equal(seal(name(),{...old,title:text},KEY,catalog,old),null);
 for(const payload of [{platform:'ebay_us'},{source:'ebay'},{platforms:[{source:'unknown'}]},{platforms:[{source:'ebay_us'}]},{offers:[{source:'unknown',seller:{userId:'seller'}}]},{offers:[{source:'ebay_us',seller:{userId:'seller'}}]}])assert.equal(seal(name(),{...researched(old),messages:[{commerce:payload}]},KEY,commerce(['mercari']),old),null);
});
test('quarantine cannot be cleared or resealed; permitted private repair can re-sign only a still-proven origin',()=>{
 const old=signed(),flagged={...old,ebayDeletionReviewRequired:true};assert.equal(verify(name(),flagged,KEY),false);
 assert.equal(seal(name(),{...old,version:1},KEY,catalog,flagged),null);assert.equal(seal(name(),{...old,ebayDeletionReviewRequired:true},KEY,catalog,old),null);
 const repaired=seal(name(),{...old,version:1,requiresReconfirmation:true,confirmationInvalidatedByFailure:true},KEY,getVerifiedOrigin(name(),old,KEY),old);assert.ok(repaired);assert.equal(verify(name(),repaired,KEY),true);
});
test('fresh user-reported records validate exact schema and input commitments, while later notes remain explicit user-origin data',()=>{
 const raw=holding(),old=seal(name('collection_items'),raw,KEY,personal,null);assert.ok(old);
 const condition=raw.condition,values={condition,quantity:3,notes:'Personal collection note',ownership_attested:true};
 const next={...old,...values,version:1,updatedAt:NOW+1,input_sha256:createHash('sha256').update(JSON.stringify({id:ID,version:0,...values})).digest('hex')};
 assert.ok(seal(name('collection_items'),next,KEY,personal,old));
 for(const patch of [{extra:'unknown'},{input_sha256:'0'.repeat(64)},{source:'ebay'},{ownership_verified:true}])assert.equal(seal(name('collection_items'),{...raw,...patch},KEY,personal,null),null);
 assert.equal(seal(name('collection_items'),holding('collection_items','Copied from eBay'),KEY,personal,null),null);
});
test('bounded canonicalization rejects cycles, excessive depth/size/nodes and non-JSON values without invoking getters',()=>{
 const old=signed(),cycle={};cycle.self=cycle;assert.equal(seal(name(),{...old,messages:[cycle]},KEY,catalog,old),null);
 let deep={};for(let i=0;i<50;i++)deep={nested:deep};assert.equal(seal(name(),{...old,messages:[deep]},KEY,catalog,old),null);
 assert.equal(seal(name(),{...old,messages:[{text:'x'.repeat(2*1024*1024)}]},KEY,catalog,old),null);
 assert.equal(seal(name(),{...old,messages:Array.from({length:50001},()=>null)},KEY,catalog,old),null);
 for(const bad of [undefined,NaN,Infinity,1n,()=>1,new Date()])assert.equal(seal(name(),{...old,messages:[{text:bad}]},KEY,catalog,old),null);
 let invoked=false;const value={};Object.defineProperty(value,'text',{enumerable:true,get(){invoked=true;return 'do not read';}});assert.equal(seal(name(),{...old,messages:[value]},KEY,catalog,old),null);assert.equal(invoked,false);
 const forged=structuredClone(old);Object.defineProperty(forged[SEAL_FIELD],'mac',{enumerable:true,get(){invoked=true;return 'do not read';}});assert.equal(verify(name(),forged,KEY),false);assert.equal(invoked,false);
 assert.throws(()=>stripSeal({...chat(),messages:[cycle]}),{code:'deletion_provenance_invalid'});
});
test('origin projection exposes only copied origin/source metadata, never MAC or key binding',()=>{
 const old=signed(),metadata=getVerifiedOrigin(name(),old,KEY);assert.deepEqual(Object.keys(metadata).sort(),['origin','sources']);metadata.sources.push('ebay');assert.equal(verify(name(),old,KEY),true);assert.deepEqual(getVerifiedOrigin(name(),old,KEY),catalog);
});
test('issuance and verification enforce the FINAL sealed JSON byte limit, including proof overhead',()=>{
 const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
 const manual=(objectName,body,metadata)=>({...body,[SEAL_FIELD]:{...metadata,mac:createHmac('sha256',KEY).update('pot.ebay-non-ebay-state-provenance.v1\0').update(canonical({name:objectName,body,metadata})).digest('hex')}});
 for(const kind of ['workspaces','chats']){
  const objectName=name(kind),old=seal(objectName,kind==='workspaces'?workspace():chat(),KEY,catalog,null),limit=kind==='workspaces'?1048576:2097152;
  const body=stripSeal(old),withText=n=>({...body,version:1,...(kind==='workspaces'?{result:{note:'x'.repeat(n)}}:{messages:[{text:'x'.repeat(n)}]})});
  const small=seal(objectName,withText(0),KEY,catalog,old);assert.ok(small);const padding=limit-Buffer.byteLength(JSON.stringify(small));
  const exact=seal(objectName,withText(padding),KEY,catalog,old);assert.ok(exact,kind+' exact final boundary');assert.equal(Buffer.byteLength(JSON.stringify(exact)),limit);assert.equal(verify(objectName,exact,KEY),true);
  const overflow=withText(padding+1);assert.ok(Buffer.byteLength(JSON.stringify(overflow))<limit,'raw body still fits the previous limit');assert.throws(()=>seal(objectName,overflow,KEY,catalog,old),{code:'deletion_provenance_size'});
  const {mac:ignored,...metadata}=small[SEAL_FIELD];assert.equal(verify(objectName,manual(objectName,withText(padding),metadata),KEY),true,'independent fixture MAC matches at exact boundary');
  const formerlyValidOversize=manual(objectName,overflow,metadata);assert.equal(Buffer.byteLength(JSON.stringify(formerlyValidOversize)),limit+1);assert.equal(verify(objectName,formerlyValidOversize,KEY),false,'authentic old oversized proofs cannot bypass final wire limits');
 }
});
