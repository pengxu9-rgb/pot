'use strict';
// Photos belong to one observed listing. This guard is presentation-only; a
// future same-origin delivery service must independently authorize each item.
const PATH = /^\/api\/creator\/pokemon\/seller-photo\/[a-f0-9]{64}$/;
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 2048;
const displayable = offer => ['on_sale','sold_out','unknown'].includes(offer?.listing_status) && ['available','sold_out','unknown'].includes(offer?.availability) && (offer.listing_status!=='sold_out' || offer.availability==='sold_out') && (offer.listing_status!=='on_sale' || offer.availability!=='sold_out');
const stamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
function sellerPhotoEvidence(offer,clock=Date.now()){
  const envelope=offer?.seller_photos;
  if(!envelope) return {state:'unavailable',reason:'not_received',items:[]};
  if(envelope.state==='unavailable' && ['not_received','delivery_unavailable'].includes(envelope.reason))
    return {state:'unavailable',reason:envelope.reason,items:[]};
  const seen=new Set(),items=envelope.items;
  if(envelope.state!=='available' || !Array.isArray(items) || !items.length || items.length>8 || !id(offer?.source) || !id(offer?.native_id) || !id(offer?.url) || stamp(offer?.observed_at)===null || stamp(offer?.fresh_until)===null || typeof clock!=='number' || !Number.isFinite(clock) || stamp(offer.observed_at)>clock || stamp(offer.fresh_until)<=clock || offer.scope!=='listing' || !displayable(offer) || !id(offer.evidence_ref))
    return {state:'unavailable',reason:'invalid_evidence',items:[]};
  for(const photo of items){
    if(!photo || typeof photo!=='object' || photo.role!=='listing_photo' || photo.source!==offer.source || photo.listing_id!==offer.native_id || photo.listing_url!==offer.url || photo.evidence_ref!==offer.evidence_ref || stamp(photo.observed_at)===null || stamp(photo.observed_at)!==stamp(offer.observed_at) || typeof photo.media_path!=='string' || !PATH.test(photo.media_path) || seen.has(photo.media_path))
      return {state:'unavailable',reason:'invalid_evidence',items:[]};
    seen.add(photo.media_path);
  }
  return {state:'available',items:items.map(({media_path,observed_at,evidence_ref})=>({media_path,observed_at,evidence_ref}))};
}
module.exports={sellerPhotoEvidence};
