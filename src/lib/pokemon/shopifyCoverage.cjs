"use strict";
// Derived from the current view only. No identifiers, URLs or prices are saved.
const {validateShopifyEvidence}=require('./shopifyCatalog.cjs');
const {offerEvidence,listingObservations}=require('./offerEvidence.cjs');
function shopifyCoverage(offers,cardId,clock=Date.now()){
 const rows=listingObservations((offers||[]).filter(o=>o.source==='shopify')).offers,stores=new Set(),candidates=new Map();
 const result={listings:rows.length,reportedStores:0,invalid:0,currentAvailable:0,variantImages:0,sharedImagesOnly:0,missingImages:0,gradeClaims:0,certificateNumberClaims:0,quantityClaims:0,coordinateClaims:0,identityConflicts:0,needsReview:0,exactPrinting:0,multiStoreCandidateGroups:0};
 for(const o of rows){
  try{validateShopifyEvidence(o);}catch{result.invalid++;continue;}
  const e=offerEvidence(o,clock);stores.add(o.shopify_catalog.merchant_id);
  if(e.listingPhotos.length)result.variantImages++;else if(o.shopify_catalog.product_images.length)result.sharedImagesOnly++;else result.missingImages++;
  if(e.gradeKind==='slab'&&!e.reviewRequired)result.gradeClaims++;
  if(e.certificateNumberClaim)result.certificateNumberClaims++;
  if(e.lotQuantity!==null)result.quantityClaims++;
  if(e.identityStatus==='identity_conflict')result.identityConflicts++;
  if(e.reviewRequired)result.needsReview++;
  const fields=o.identity_evidence?.matched_fields||[],coordinates=['language','set_code','collector_number'].every(f=>fields.includes(f));
  if(coordinates)result.coordinateClaims++;
  if(o.card_id===cardId&&e.identityStatus==='exact_match')result.exactPrinting++;
  if(e.freshness==='current'&&e.availability==='available')result.currentAvailable++;
  // Even these groups retain unknown finish/edition and cannot earn a best-price badge.
  if(o.card_id!==cardId||!coordinates||e.reviewRequired||e.identityStatus==='identity_conflict'||e.gradeKind!=='slab'||e.lotQuantity===null||!e.hasPrice||e.freshness!=='current'||e.availability!=='available')continue;
  const key=JSON.stringify([cardId,['language','set_code','collector_number'].map(f=>o.identity_evidence.claims[f]),e.gradeCompany,e.gradeValue,e.specialLabel,e.lotQuantity,e.currency]);
  if(!candidates.has(key))candidates.set(key,new Set());candidates.get(key).add(o.shopify_catalog.merchant_id);
 }
 result.reportedStores=stores.size;result.multiStoreCandidateGroups=[...candidates.values()].filter(s=>s.size>=2).length;
 return result;
}
module.exports={shopifyCoverage};
