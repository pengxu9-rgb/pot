"use strict";
// Browser-safe choice contract. Provider responses and persistence stay server-side.
const catalog=require('./shopifyCatalog.cjs');
const {validateOffer,validateCommerceResponse}=require('./commerceContract.cjs');
const SCHEMA='pokemon.shopify-choice.v1',AUTHORITY_MS=30*60*1000;
const actions=['current','select','recheck','confirm','direct','bns','clear'];
const statuses=['empty','needs_recheck','selected','needs_confirmation','expired','direct_ready','direct_unavailable','bns_unavailable','bns_manual'];
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const timestamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(Date.parse(v)).toISOString()===v;
const cardId=v=>typeof v==='string'&&v.length<=240&&/^[a-z]{2}:[^:\s\\?#]{1,80}:[A-Za-z0-9/._-]{1,80}:[^:\s\\?#]{1,80}$/.test(v);
const exact=(v,required,optional=[])=>v&&typeof v==='object'&&!Array.isArray(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
const fail=code=>{throw Object.assign(Error(code),{code});};
// The PSA grade the page's hub shops at ("" = none). Only the page knows it: its Grade filter is page state. Sent with
// each buying action so the server refuses what the hub sets aside (requestedGrade in shopperOfferFilters.cjs).
const BUYING_ACTIONS=['select','direct','bns'];
function requestedGradeValue(value){return typeof value==='string'&&value.length<=8&&!/[\x00-\x1f\x7f]/.test(value);}
function validateRequest(value){
 if(!value||!actions.includes(value.action)||!uuid(value.conversation_id))fail('invalid_shopify_choice_request');
 let fields=['action','conversation_id'],optional=[];
 if(value.action!=='current')fields.push('choice_id','version');
 if(value.action==='select')fields.push('card_id','product_id','variant_id','merchant_id','expected_fingerprint');
 if(value.action==='confirm')fields.push('expected_fingerprint');
 if(value.action==='bns'){fields.push('destination');optional=['variant_key'];}
 if(BUYING_ACTIONS.includes(value.action))optional=[...optional,'requested_grade'];
 if(value.requested_grade!==undefined&&!requestedGradeValue(value.requested_grade))fail('invalid_shopify_choice_request');
 if(!exact(value,fields,optional)||value.action!=='current'&&(!integer(value.version)||!(['select','clear'].includes(value.action)&&value.choice_id===null||uuid(value.choice_id))))fail('invalid_shopify_choice_request');
 if(value.action==='select'&&(!cardId(value.card_id)||!catalog.productId(value.product_id)||!catalog.variantId(value.variant_id)||!catalog.merchantId(value.merchant_id)))fail('invalid_shopify_choice_request');
 if(['select','confirm'].includes(value.action)&&!digest(value.expected_fingerprint))fail('invalid_shopify_choice_request');
 if(value.action==='bns'&&(!exact(value.destination,['country'],['state'])||!['HK','US'].includes(value.destination.country)||value.destination.state!==undefined&&!/^[A-Z]{2}$/.test(value.destination.state)||value.destination.country==='US'&&!value.destination.state||value.destination.country!=='US'&&value.destination.state!==undefined||value.variant_key!==undefined&&(typeof value.variant_key!=='string'||!value.variant_key.trim()||value.variant_key.length>300||/[\x00-\x1f\x7f]/.test(value.variant_key))))fail('invalid_shopify_choice_request');
 return value;
}
function stable(value){
 if(Array.isArray(value))return value.map(stable);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().filter(k=>!['observed_at','fresh_until','checked_at'].includes(k)).map(k=>[k,stable(value[k])]));
 return value;
}
function semanticOffer(offer){
 validateOffer(offer);
 if(offer.source!=='shopify'||!offer.shopify_catalog)fail('invalid_shopify_choice_offer');
 // Capture clocks change on every query. All purchase-relevant evidence stays
 // bound, including URLs, amount/currency, merchant, grade and disclosure flags.
 return stable(Object.fromEntries(['card_id','offer_id','source','native_id','title','url','price_minor','currency','availability','scope','identity_status','identity_evidence','grade','certificate_number_claim','certificate','listing_quantity','lot_quantity','seller','listing_photos','shopify_catalog'].map(k=>[k,offer[k]??null])));
}
function fingerprintListingUrl(value){
 if(typeof value!=='string'||!value.includes('?')||value.includes('#'))return value;
 const tracking=['_gsid','utm_source','utm_medium'],question=value.indexOf('?'),query=value.slice(question+1),parts=query.split('&');
 // Only unique, literally spelled tracking keys are immaterial. Ambiguous
 // duplicate/case/encoding aliases remain evidence, including variant aliases.
 const seen=new Set();
 for(const [key]of new URLSearchParams(query)){
  const folded=key.toLowerCase();if(seen.has(folded))return value;seen.add(folded);
 }
 for(const part of parts){
  const raw=part.split('=',1)[0],decoded=[...new URLSearchParams(part).keys()][0];
  if(decoded&&tracking.includes(decoded.toLowerCase())&&!tracking.includes(raw))return value;
 }
 const retained=parts.filter(part=>!tracking.includes(part.split('=',1)[0]));
 // Preserve every other byte (including query order/encoding); this never
 // changes the source URL returned to the shopper or the manual BNS packet.
 return value.slice(0,question)+(retained.length?'?'+retained.join('&'):'');
}
async function fingerprint(offer){
 const value=semanticOffer(offer);
 // Shopify's shared catalog images aren't the listing's own evidence (its photos are, and stay bound), and the
 // search and the exact read disagree on them: search_catalog often returns none where get_product returns the
 // product's media. Bound, every choice of such a listing reported "The offer changed" (live 2026-12-11).
 if(value.shopify_catalog)delete value.shopify_catalog.product_images;
 // The checkout link carries tracking that changes on every read, and the search and the exact read may word it
 // differently. It is checked against this variant and seller wherever it is used, so it says nothing the shopper
 // must confirm. Null, not removed: choices saved before links were read were all bound with null.
 if(value.shopify_catalog&&Object.hasOwn(value.shopify_catalog,'checkout_url'))value.shopify_catalog.checkout_url=null;
 value.url=fingerprintListingUrl(value.url);
 if(value.identity_evidence)value.identity_evidence.listing_url=fingerprintListingUrl(value.identity_evidence.listing_url);
 if(value.listing_photos)for(const photo of value.listing_photos)photo.listing_url=fingerprintListingUrl(photo.listing_url);
 const bytes=new TextEncoder().encode(JSON.stringify(value));
 const result=await globalThis.crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(result),v=>v.toString(16).padStart(2,'0')).join('');
}
function eligibleOffer(offer,now=Date.now()){
 try{validateOffer(offer);}catch{fail('invalid_shopify_choice_offer');}
 const start=Date.parse(offer.observed_at),until=Date.parse(offer.fresh_until);
 if(offer.source!=='shopify'||!offer.shopify_catalog||!cardId(offer.card_id))fail('invalid_shopify_choice_offer');
 if(!Number.isFinite(start)||!Number.isFinite(until)||start>now||until<=now||until>start+catalog.TTL)fail('shopify_choice_evidence_expired');
 if(offer.availability!=='available'||!Number.isSafeInteger(offer.price_minor)||offer.price_minor<0||typeof offer.currency!=='string'||!/^[A-Z]{3}$/.test(offer.currency))fail('shopify_choice_offer_unavailable');
 if(offer.identity_status==='identity_conflict'||offer.identity_evidence?.status==='conflict'||offer.identity_evidence?.conflicting_fields?.length)fail('shopify_choice_identity_conflict');
 return offer;
}
const referenceKeys=['choice_id','version','conversation_id','card_id','product_id','variant_id','merchant_id','fingerprint','candidate_fingerprint','observed_at','selected_at','expires_at','retention_expires_at'];
function validateReference(value){
 if(!exact(value,referenceKeys)||!uuid(value.choice_id)||!uuid(value.conversation_id)||!integer(value.version)||value.version<1||!cardId(value.card_id)||!catalog.productId(value.product_id)||!catalog.variantId(value.variant_id)||!catalog.merchantId(value.merchant_id)||!digest(value.fingerprint)||!(value.candidate_fingerprint===null||digest(value.candidate_fingerprint))||!['observed_at','selected_at','expires_at','retention_expires_at'].every(k=>timestamp(value[k]))||Date.parse(value.expires_at)>Date.parse(value.selected_at)+AUTHORITY_MS||Date.parse(value.expires_at)<=Date.parse(value.selected_at)||Date.parse(value.retention_expires_at)<Date.parse(value.expires_at))fail('invalid_shopify_choice_response');
 return value;
}
function warnings(offer){
 const result=['A choice is for review; the seller, physical card and certificate are not authenticated.'];
 if(offer.identity_status!=='exact_match')result.push('The exact printing is not verified.');
 if(offer.listing_quantity===null||offer.listing_quantity===undefined)result.push('Card quantity per merchant item is unknown; one checkout item does not establish one card.');
 if(!offer.certificate_number_claim)result.push('No certificate number is established.');
 if(offer.shopify_catalog?.certificate_varies)result.push('The merchant says certificate numbers may vary.');
 if(offer.shopify_catalog?.stock_photo_disclosed)result.push('The merchant discloses stock photos.');
 if(offer.grade?.review_required||!offer.grade?.company)result.push('The grading claim needs review.');
 return result;
}
const BNS_ENTRIES={HK:'https://www.buyandship.today/account/v2020/buyforyou/new/',US:'https://global.buynship.com/'};
function validateBns(value,offer,destination){
 if(!exact(value,['status','code','message'],['handoff','entry_url'])||!['manual','unavailable'].includes(value.status)||typeof value.code!=='string'||!/^[a-z0-9_]{1,100}$/.test(value.code)||typeof value.message!=='string'||!value.message.trim()||value.message.length>2000)fail('invalid_shopify_choice_response');
 if(value.entry_url!==undefined&&value.entry_url!==null){
  if(!Object.values(BNS_ENTRIES).includes(value.entry_url)||destination&&value.entry_url!==BNS_ENTRIES[destination.country])fail('invalid_shopify_choice_response');
 }
 if(value.status==='manual'){
  const h=value.handoff;validateCommerceResponse('handoff',h);
  if(!offer||h.status!=='manual_handoff_required'||h.mode!=='on_demand_research'||h.quote!==null||h.provider_result||h.order_created!==false||h.purchasable!==false||h.purchase_action!==null||h.product_url!==offer.url||h.forwarder.id!=='buyship'||h.checked_at!==offer.observed_at||h.offer?.observed_at!==offer.observed_at||JSON.stringify(semanticOffer(h.offer))!==JSON.stringify(semanticOffer(offer)))fail('invalid_shopify_choice_response');
  if(destination&&JSON.stringify(stable(h.destination))!==JSON.stringify(stable(destination)))fail('invalid_shopify_choice_response');
 }else if(value.handoff!==undefined||value.entry_url)fail('invalid_shopify_choice_response');
 return value;
}
function validateResponse(value){
 if(!exact(value,['schema','status','version','busy','choice'],['offer','warnings','direct','bns'])||value.schema!==SCHEMA||!statuses.includes(value.status)||!integer(value.version)||typeof value.busy!=='boolean')fail('invalid_shopify_choice_response');
 if(value.choice!==null){validateReference(value.choice);if(value.choice.version!==value.version)fail('invalid_shopify_choice_response');}
 if((value.status==='empty')!==(value.choice===null))fail('invalid_shopify_choice_response');
 const display=['selected','needs_confirmation','direct_ready','direct_unavailable','bns_manual','bns_unavailable'].includes(value.status);
 if(display!==!!value.offer||display!==!!value.warnings||!value.status.startsWith('direct_')&&value.direct!==undefined||!value.status.startsWith('bns_')&&value.bns!==undefined)fail('invalid_shopify_choice_response');
 if(!display&&(value.offer!==undefined||value.warnings!==undefined)||['selected','direct_ready','direct_unavailable','bns_manual','bns_unavailable'].includes(value.status)&&value.choice?.candidate_fingerprint!==null||value.status==='needs_confirmation'&&value.choice?.candidate_fingerprint===null)fail('invalid_shopify_choice_response');
 if(value.offer){validateOffer(value.offer);const e=value.offer.shopify_catalog,c=value.choice;if(!c||value.offer.source!=='shopify'||value.offer.card_id!==c.card_id||e?.product_id!==c.product_id||e.variant_id!==c.variant_id||e.merchant_id!==c.merchant_id)fail('invalid_shopify_choice_response');}
 if(value.warnings&&(!Array.isArray(value.warnings)||value.warnings.some(s=>typeof s!=='string'||s.length>400)))fail('invalid_shopify_choice_response');
 if(value.direct){if(!exact(value.direct,['status','checkout_url'])||!['ready','unavailable'].includes(value.direct.status)||value.direct.status==='ready'&&(!value.offer||value.direct.checkout_url!==value.offer.shopify_catalog?.checkout_url||typeof catalog.merchantCheckoutUrl!=='function'||catalog.merchantCheckoutUrl(value.direct.checkout_url,value.offer.seller?.url,value.choice.variant_id)!==value.direct.checkout_url)||value.direct.status==='unavailable'&&value.direct.checkout_url!==null)fail('invalid_shopify_choice_response');}
 if(value.status==='direct_ready'&&value.direct?.status!=='ready'||value.status==='direct_unavailable'&&value.direct?.status!=='unavailable')fail('invalid_shopify_choice_response');
 if(value.bns)validateBns(value.bns,value.offer);
 if(value.status==='bns_manual'&&value.bns?.status!=='manual'||value.status==='bns_unavailable'&&value.bns?.status!=='unavailable')fail('invalid_shopify_choice_response');
 return value;
}
// What the buying panel says about the card itself: one line that always holds, and at most one thing this listing
// itself discloses. The other facts are in the listing's details. Live 2026-12-16: six warnings, most of them true of
// every Shopify listing, hid the ones that weren't.
function cautions(offer){
 const own=disclosures(offer)[0]||(offer?.grade?.review_required?'The seller’s grade wording is unclear.':null);
 return ['Pot hasn’t verified this card. Check its version, grade and photos on the listing.',...(own?[own]:[])];
}
// What the store itself says about this listing that a shopper would want to know before paying.
function disclosures(offer){
 const e=offer?.shopify_catalog;
 return [e?.stock_photo_disclosed&&'The store says its photos are stock photos, not this card.',e?.certificate_varies&&'The store says the certificate number may differ.'].filter(Boolean);
}
module.exports={cautions,disclosures,BUYING_ACTIONS,SCHEMA,AUTHORITY_MS,BNS_ENTRIES,uuid,digest,integer,timestamp,cardId,exact,validateRequest,semanticOffer,fingerprint,eligibleOffer,validateReference,validateResponse,validateBns,warnings};
