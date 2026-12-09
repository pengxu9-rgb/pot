'use strict';
// Issued only by server-private, explicitly classified write paths. A MAC is
// evidence of those origins; absence of an eBay string is never an issuer.
const {createHmac,timingSafeEqual,createHash}=require('node:crypto');
const {identityKeyId}=require('./ebayDeletion.cjs');
const SEAL_FIELD='ebayStateProvenance',SCHEMA='pot.ebay-non-ebay-state-provenance.v1';
const LIMIT={depth:40,nodes:50000,bytes:2*1024*1024};
const MARKETPLACES=new Set(['mercari','snkrdunk','shopify']);
const SOURCES=new Set(['catalog','user_reported',...MARKETPLACES]);
const ORIGINS=new Set(['catalog','user-reported','non-ebay-commerce']);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const NAME=/^beta-v1\/owners\/[a-f0-9]{64}\/(chats|workspaces|bookmarks|collection_items|price_alerts)\/([a-f0-9-]{36})\.json$/;
const invalid=()=>{throw Object.assign(Error('deletion_provenance_invalid'),{code:'deletion_provenance_invalid'});};
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const exact=(v,keys)=>plain(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
function canonical(value,maxBytes=LIMIT.bytes){
 let nodes=0,bytes=0;const seen=new Set();
 const count=s=>{bytes+=Buffer.byteLength(s);if(bytes>maxBytes)invalid();return s;};
 function visit(v,depth){
  if(depth>LIMIT.depth||++nodes>LIMIT.nodes)invalid();
  if(v===null)return count('null');
  if(typeof v==='string'||typeof v==='boolean')return count(JSON.stringify(v));
  if(typeof v==='number'){if(!Number.isFinite(v))invalid();return count(JSON.stringify(v));}
  if(typeof v!=='object'||seen.has(v)||Object.getOwnPropertySymbols(v).length)invalid();
  const array=Array.isArray(v);if(!array&&!plain(v))invalid();
  const keys=Object.keys(v);if(array&&(keys.length!==v.length||keys.some((k,i)=>k!==String(i))))invalid();
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(v,key);if(!d||!Object.hasOwn(d,'value'))invalid();}
  seen.add(v);let result;
  if(array)result=count('[')+v.map(a=>visit(a,depth+1)).join(count(','))+count(']');
  else result=count('{')+keys.sort().map(k=>count(JSON.stringify(k))+count(':')+visit(v[k],depth+1)).join(count(','))+count('}');
  seen.delete(v);return result;
 }
 const result=visit(value,0);if(Buffer.byteLength(result)>maxBytes)invalid();return result;
}
function stripSeal(value){
 if(value===null)return null;
 if(!plain(value)||Object.getOwnPropertySymbols(value).length)invalid();
 const body={};
 for(const key of Object.keys(value)){
  const d=Object.getOwnPropertyDescriptor(value,key);if(!d||!Object.hasOwn(d,'value'))invalid();
  if(key!==SEAL_FIELD)Object.defineProperty(body,key,{value:d.value,enumerable:true});
 }
 return JSON.parse(canonical(body));
}
function parsedName(name){const match=typeof name==='string'&&NAME.exec(name);return match&&UUID.test(match[2])?{kind:match[1],id:match[2]}:null;}
const times=v=>[v.createdAt,v.updatedAt,v.expiresAt].every(Number.isFinite)&&v.updatedAt>=v.createdAt&&v.expiresAt>v.createdAt&&v.expiresAt<=v.createdAt+30*86400000;
const chatKeys=['id','version','title','createdAt','updatedAt','expiresAt','messages','workspaceId','pending','requiresReconfirmation'];
const workspaceKeys=['id','version','expiresAt','session','result','next_step','savedDecision','needsReconfirmation','limit'];
function supportedRoot(body,kind,id){
 if(!plain(body)||body.id!==id)return false;
 if(kind==='chats')return chatKeys.every(k=>Object.hasOwn(body,k))&&Object.keys(body).every(k=>[...chatKeys,'commerceAnchor','commercePending','researchResume','shopperRequest','pendingTextNotice','confirmationInvalidatedByFailure','ebayDeletionReviewRequired'].includes(k))&&
  Number.isSafeInteger(body.version)&&body.version>=0&&typeof body.title==='string'&&Array.isArray(body.messages)&&times(body);
 if(kind==='workspaces')return workspaceKeys.every(k=>Object.hasOwn(body,k))&&Object.keys(body).every(k=>[...workspaceKeys,'confirmationInvalidatedByFailure','ebayDeletionReviewRequired'].includes(k))&&
  Number.isSafeInteger(body.version)&&body.version>=0&&Number.isFinite(body.expiresAt)&&Number.isInteger(body.limit)&&body.limit>=1&&body.limit<=50;
 if(kind==='bookmarks')return exact(body,['id','kind','card','catalogRevision','conversationId','messageId','savedAt','expiresAt','ownershipVerified','transactionReady'])&&
  body.kind==='catalog_bookmark'&&plain(body.card)&&typeof body.card.card_id==='string'&&/^[a-z]{2}:[^\s:|]+:[^\s:|]+:[^\s:|]+$/.test(body.card.card_id)&&
  ['name','language','set_code','collector_number'].every(k=>typeof body.card[k]==='string'&&body.card[k].length>0)&&/^[a-f0-9]{64}$/.test(body.catalogRevision)&&UUID.test(body.conversationId)&&UUID.test(body.messageId)&&
  Number.isFinite(body.savedAt)&&Number.isFinite(body.expiresAt)&&body.expiresAt>body.savedAt&&body.expiresAt<=body.savedAt+30*86400000&&body.ownershipVerified===false&&body.transactionReady===false;
 return validPersonal(body,kind);
}
function validPersonal(v,kind){
 const collection=kind==='collection_items';if(!collection&&kind!=='price_alerts')return false;
 const extras=collection?['quantity','notes','ownership_attested']:['market','currency','threshold_minor','monitoring_consent','basis','unit_id','evaluation_status'];
 if(!exact(v,['schema','id','card_id','condition',...extras,'source','ownership_verified','transaction_verified','version','createdAt','updatedAt','expiresAt','input_sha256'])||
  v.schema!==(collection?'pokemon.personal-collection.v1':'pokemon.price-alert-preference.v1')||v.source!=='user_reported'||
  typeof v.card_id!=='string'||v.card_id.length>240||!/^(ja|en):[^\s:|]+:[^\s:|]+:[^\s:|]+$/.test(v.card_id)||
  v.ownership_verified!==false||v.transaction_verified!==false||!Number.isSafeInteger(v.version)||v.version<0||!times(v))return false;
 const c=v.condition;if(!exact(c,['kind','description','grade_company','grade']))return false;
 if(c.kind==='unspecified'){if(c.description!==null||c.grade_company!==null||c.grade!==null)return false;}
 else if(c.kind==='raw'){if(!['unknown','near_mint','lightly_played','moderately_played','heavily_played','damaged'].includes(c.description)||c.grade_company!==null||c.grade!==null)return false;}
 else if(c.kind==='graded'){if(c.description!==null||typeof c.grade_company!=='string'||!c.grade_company.trim()||c.grade_company!==c.grade_company.trim()||c.grade_company.length>40||typeof c.grade!=='string'||!c.grade.trim()||c.grade!==c.grade.trim()||c.grade.length>20)return false;}
 else return false;
 const condition={kind:c.kind,description:c.description,grade_company:c.grade_company,grade:c.grade};let values;
 if(collection){if(!Number.isInteger(v.quantity)||v.quantity<1||v.quantity>999||typeof v.notes!=='string'||v.notes.length>1000||v.ownership_attested!==true)return false;values={condition,quantity:v.quantity,notes:v.notes,ownership_attested:true};}
 else{if(!['JP','HK','US'].includes(v.market)||!['JPY','HKD','USD'].includes(v.currency)||!Number.isInteger(v.threshold_minor)||v.threshold_minor<=0||v.threshold_minor>1000000000||v.monitoring_consent!==true||v.basis!=='listing_ask'||v.unit_id!==null||v.evaluation_status!=='paused_requires_verified_feed_and_unit')return false;values={condition,market:v.market,currency:v.currency,threshold_minor:v.threshold_minor,monitoring_consent:true};}
 return v.input_sha256===createHash('sha256').update(JSON.stringify({id:v.id,...(v.version?{version:v.version-1}:{card_id:v.card_id}),...values})).digest('hex');
}
function newRecord(body,kind){
 if(kind==='chats')return exact(body,chatKeys)&&body.version===0&&body.title==='New chat'&&body.updatedAt===body.createdAt&&body.messages.length===0&&body.workspaceId===null&&body.pending===null&&body.requiresReconfirmation===true;
 if(kind==='workspaces')return Object.keys(body).every(k=>[...workspaceKeys,'confirmationInvalidatedByFailure'].includes(k))&&body.version===0&&body.session===null&&body.result===null&&body.next_step===null&&body.savedDecision===null&&body.needsReconfirmation===true;
 if(kind==='collection_items'||kind==='price_alerts')return body.version===0;
 return kind==='bookmarks';
}
function explicitEbay(value){
 value=value.normalize('NFKC');
 if(/ebay/i.test(value))return true;
 for(const candidate of value.match(/(?:https?:)?\/\/[^\s<>"']+/g)||[]){try{if(/ebay/i.test(new URL(candidate.startsWith('//')?'https:'+candidate:candidate).hostname))return true;}catch{}}
 return false;
}
const dangerous=k=>/seller|eias/i.test(k)||/(?:^|_)(?:offers?|listings?)(?:_|$)/i.test(k)||/^(?:commerce|researchResume)/.test(k);
const benign=v=>v===null||v===false||Array.isArray(v)&&v.length===0;
function consistent(body,origin,sources,{oldBody=null,allowCommerce=false}={}){
 function visit(v,old,key=''){
  if(typeof v==='string')return !explicitEbay(v);
  if(v===null||typeof v!=='object')return true;
  if(Array.isArray(v))return v.every((a,i)=>visit(a,Array.isArray(old)?old[i]:undefined,key));
  if(['offers','listings','offer','listing','selected_offer'].includes(key)&&
    (!MARKETPLACES.has(v.source)||!sources.includes(v.source)))return false;
  for(const [k,value] of Object.entries(v)){
   if(k==='ebayDeletionReviewRequired'){if(value===true)return false;continue;}
   if(/ebay/i.test(k))return false;
   if(dangerous(k)&&!benign(value)&&!allowCommerce){
    if(!oldBody||JSON.stringify(value)!==JSON.stringify(old?.[k]))return false;
   }
   if(k==='platforms'&&value!==null){if(!Array.isArray(value)||value.some(p=>!MARKETPLACES.has(typeof p==='string'?p:p?.source)||!sources.includes(typeof p==='string'?p:p.source)))return false;}
   if(k==='platform'&&value!==null&&(!MARKETPLACES.has(value)||!sources.includes(value)))return false;
   if(k==='source'&&typeof value==='string'&&MARKETPLACES.has(value)&&!sources.includes(value))return false;
   if(!visit(value,plain(old)?old[k]:undefined,k))return false;
  }
  return true;
 }
 return visit(body,oldBody);
}
function metadataValid(seal,kind){
 if(!exact(seal,['schema','identityKeyId','origin','sources','mac'])||seal.schema!==SCHEMA||!/^[a-f0-9]{64}$/.test(seal.identityKeyId)||!/^[a-f0-9]{64}$/.test(seal.mac)||!ORIGINS.has(seal.origin)||
  !Array.isArray(seal.sources)||seal.sources.length<1||seal.sources.length>5||seal.sources.some(s=>!SOURCES.has(s))||new Set(seal.sources).size!==seal.sources.length||JSON.stringify(seal.sources)!==JSON.stringify([...seal.sources].sort()))return false;
 if(['collection_items','price_alerts'].includes(kind))return seal.origin==='user-reported'&&JSON.stringify(seal.sources)==='["user_reported"]';
 if(seal.origin==='user-reported'||seal.sources.includes('user_reported'))return false;
 if(seal.origin==='catalog')return JSON.stringify(seal.sources)==='["catalog"]';
 return kind==='chats'&&seal.origin==='non-ebay-commerce'&&seal.sources.some(s=>MARKETPLACES.has(s));
}
// The MAC framing adds bounded metadata/name bytes beyond the stored record.
// Keep the original body cap and enforce the stricter FINAL wire cap below.
function mac(name,body,metadata,key){return createHmac('sha256',key).update('pot.ebay-non-ebay-state-provenance.v1\0').update(canonical({name,body,metadata},LIMIT.bytes+2048)).digest('hex');}
function finalSizeFits(record,kind){return Buffer.byteLength(JSON.stringify(record))<=(kind==='workspaces'?1048576:2097152);}
function verified(name,value,key){
 const scope=parsedName(name);if(!scope||!plain(value))return null;
 const descriptor=Object.getOwnPropertyDescriptor(value,SEAL_FIELD);if(!descriptor||!Object.hasOwn(descriptor,'value'))return null;
 const seal=JSON.parse(canonical(descriptor.value));if(!metadataValid(seal,scope.kind)||seal.identityKeyId!==identityKeyId(key))return null;
 const body=stripSeal(value);if(!finalSizeFits({...body,[SEAL_FIELD]:seal},scope.kind)||!supportedRoot(body,scope.kind,scope.id)||!consistent(body,seal.origin,seal.sources,{allowCommerce:seal.origin==='non-ebay-commerce'}))return null;
 const {mac:signature,...metadata}=seal,expected=mac(name,body,metadata,key);
 return timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expected,'hex'))?{body,metadata,seal}:null;
}
function verifyNonEbaySeal(name,value,key){try{return !!verified(name,value,key);}catch{return false;}}
function getVerifiedOrigin(name,value,key){try{const old=verified(name,value,key);return old?{origin:old.metadata.origin,sources:[...old.metadata.sources]}:null;}catch{return null;}}
function sealNonEbayState(name,value,key,hint,oldValue){
 try{
  const scope=parsedName(name);if(!scope||!plain(value)||!exact(hint,['origin','sources'])||!ORIGINS.has(hint.origin)||!Array.isArray(hint.sources)||hint.sources.some(s=>!SOURCES.has(s))||new Set(hint.sources).size!==hint.sources.length)return null;
  const old=oldValue==null?null:verified(name,oldValue,key);if(oldValue!=null&&!old)return null;
  if(!old&&Object.hasOwn(value,SEAL_FIELD))return null;
  const candidate=Object.getOwnPropertyDescriptor(value,SEAL_FIELD);
  if(old&&candidate&&(!Object.hasOwn(candidate,'value')||canonical(candidate.value)!==canonical(old.seal)))return null;
  const body=stripSeal(value);if(!supportedRoot(body,scope.kind,scope.id)||!old&&!newRecord(body,scope.kind)||!old&&hint.sources.length===0||!old&&hint.origin==='non-ebay-commerce')return null;
  const personal=['collection_items','price_alerts'].includes(scope.kind);
  if(personal?(hint.origin!=='user-reported'||hint.sources.some(s=>s!=='user_reported')):(hint.origin==='user-reported'||hint.sources.includes('user_reported')))return null;
  if(hint.origin==='catalog'&&hint.sources.some(s=>s!=='catalog'))return null;
  if(hint.origin==='non-ebay-commerce'&&(scope.kind!=='chats'||![...hint.sources,...(old?.metadata.sources||[])].some(s=>MARKETPLACES.has(s))))return null;
  const origin=old?.metadata.origin==='non-ebay-commerce'?'non-ebay-commerce':hint.origin;
  const sources=[...new Set([...(old?.metadata.sources||[]),...hint.sources])].sort();
  if(!consistent(body,origin,sources,{oldBody:old?.body,allowCommerce:hint.origin==='non-ebay-commerce'}))return null;
  const metadata={schema:SCHEMA,identityKeyId:identityKeyId(key),origin,sources};
  const seal={...metadata,mac:mac(name,body,metadata,key)};
  if(!metadataValid(seal,scope.kind))return null;
  const result={...body,[SEAL_FIELD]:seal};
  if(!finalSizeFits(result,scope.kind))throw Object.assign(Error('deletion_provenance_size'),{code:'deletion_provenance_size'});
  return result;
 }catch(error){if(error?.code==='deletion_provenance_size')throw error;return null;}
}
function canonicalJsonSha256(value){return createHash('sha256').update(canonical(value)).digest('hex');}
// This separate issuer is for the offline reviewed migration module only. It
// never participates in application writes or infers the origin of legacy data.
function sealReviewedNonEbayState(name,value,key,review){
 try{
  const scope=parsedName(name);
  if(!scope||!plain(value)||Object.hasOwn(value,SEAL_FIELD)||!exact(review,['schema','origin','sources','reviewer','evidence','bodySha256'])||
   review.schema!=='pot.ebay-reviewed-origin-attestation.v1'||!ORIGINS.has(review.origin)||
   !Array.isArray(review.sources)||review.sources.length<1||review.sources.length>5||review.sources.some(s=>!SOURCES.has(s))||new Set(review.sources).size!==review.sources.length||
   typeof review.reviewer!=='string'||!review.reviewer.trim()||review.reviewer.length>200||
   typeof review.evidence!=='string'||!review.evidence.trim()||review.evidence.length>2000||
   !/^[a-f0-9]{64}$/.test(review.bodySha256)||canonicalJsonSha256(value)!==review.bodySha256)return null;
  const body=stripSeal(value),sources=[...review.sources].sort();
  if(!supportedRoot(body,scope.kind,scope.id)||!consistent(body,review.origin,sources,{allowCommerce:review.origin==='non-ebay-commerce'}))return null;
  const metadata={schema:SCHEMA,identityKeyId:identityKeyId(key),origin:review.origin,sources};
  const proof={...metadata,mac:mac(name,body,metadata,key)};
  if(!metadataValid(proof,scope.kind))return null;
  const result={...body,[SEAL_FIELD]:proof};
  if(!finalSizeFits(result,scope.kind))throw Object.assign(Error('deletion_provenance_size'),{code:'deletion_provenance_size'});
  return result;
 }catch(error){if(error?.code==='deletion_provenance_size')throw error;return null;}
}
module.exports={SEAL_FIELD,SCHEMA,stripSeal,verifyNonEbaySeal,sealNonEbayState,getVerifiedOrigin,canonicalJsonSha256,sealReviewedNonEbayState};
