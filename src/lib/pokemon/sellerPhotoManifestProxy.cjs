'use strict';
const {createHash}=require('node:crypto');
const validId=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=300&&!/[\x00-\x1f\x7f]/.test(value);
const stamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const keys=(value,expected)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===expected.slice().sort().join(',');
function validateManifest(value){
 if(keys(value,['state','reason'])&&value.state==='unavailable'&&['not_received','delivery_unavailable'].includes(value.reason))return value;
 if(!keys(value,['state','items'])||value.state!=='available'||!Array.isArray(value.items)||!value.items.length||value.items.length>8)throw Error('seller_photo_unavailable');
 const seen=new Set();for(const item of value.items){
  if(!keys(item,['media_path','role','source','listing_id','listing_url','evidence_ref','observed_at'])||item.role!=='listing_photo'||!/^\/api\/creator\/pokemon\/seller-photo\/[a-f0-9]{64}$/.test(item.media_path||'')||seen.has(item.media_path)||!validId(item.source)||!validId(item.listing_id)||!validId(item.evidence_ref)||!stamp(item.observed_at)||typeof item.listing_url!=='string'||item.listing_url.length>2048)throw Error('seller_photo_unavailable');
  try{const u=new URL(item.listing_url);if(u.protocol!=='https:'||u.username||u.password)throw Error();}catch{throw Error('seller_photo_unavailable');}seen.add(item.media_path);
 }
 return value;
}
async function fetchSellerPhotoManifest({offerId,session,callerAllowed,beta,validSession,configuration,fetchImpl,signal}){
 if(beta||!callerAllowed||!validId(offerId)||!session||typeof validSession!=='function'||!(await validSession(session)))throw Error('seller_photo_denied');
 const config=configuration(),owner=createHash('sha256').update('pokemon-commerce:'+session).digest('hex');
 const response=await fetchImpl(config.url+'/commerce/seller-photo-manifest',{method:'POST',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.token,'X-Commerce-Owner':owner},body:JSON.stringify({offer_id:offerId}),signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
 if(!response.ok||response.redirected||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||''))throw Error('seller_photo_unavailable');
 const reader=response.body?.getReader();if(!reader)throw Error('seller_photo_unavailable');const chunks=[];let size=0;
 try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>32768){await reader.cancel();throw Error('seller_photo_unavailable');}chunks.push(r.value);}}finally{reader.releaseLock();}
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('seller_photo_unavailable');}return validateManifest(value);
}
module.exports={fetchSellerPhotoManifest,validateManifest};
