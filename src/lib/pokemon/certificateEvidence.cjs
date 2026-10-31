'use strict';
function validateCertificateEvidence(e,o){
 const fail=()=>{throw Error('invalid_commerce_response');};
 const fields=['schema','offer_id','source','native_id','listing_url','listing_observed_at','checked_at','expires_at','status','candidates','psa_queried','certificate_verified','physical_authenticity_verified'];
 if(!e||Object.keys(e).sort().join()!==fields.sort().join()||e.schema!=='pokemon.certificate-evidence.v1'||
  e.offer_id!==o.offer_id||e.source!==o.source||e.native_id!==o.native_id||e.listing_url!==o.url||e.listing_observed_at!==o.observed_at||e.expires_at!==o.fresh_until||
  !Number.isFinite(Date.parse(e.checked_at))||!Number.isFinite(Date.parse(e.expires_at))||Date.parse(e.checked_at)<Date.parse(o.observed_at)||Date.parse(e.checked_at)>=Date.parse(e.expires_at)||
  !['candidate_found','number_conflict','number_not_read','ocr_unavailable','ocr_busy','grade_not_psa'].includes(e.status)||
  e.psa_queried!==false||e.certificate_verified!==false||e.physical_authenticity_verified!==false||!Array.isArray(e.candidates)||e.candidates.length>8)fail();
 for(const c of e.candidates){
  if(!c||Object.keys(c).sort().join()!=='basis,confidence,evidence_ref,number,photo_url,requires_confirmation'||typeof c.number!=='string'||!/^\d{7,12}$/.test(c.number)||c.requires_confirmation!==true||
   typeof c.evidence_ref!=='string'||!c.evidence_ref||c.evidence_ref.length>2048||o.grade.company!=='PSA')fail();
  if(c.basis==='seller_text'){if(c.photo_url!==null||c.confidence!==null||c.number!==(o.certificate?.number_claim||o.certificate_number_claim))fail();}
  else if(c.basis==='photo_ocr'){if(!Number.isFinite(c.confidence)||c.confidence<85||c.confidence>100||!/^photo-ocr:sha256:[a-f0-9]{64}$/.test(c.evidence_ref)||!o.listing_photos?.some(p=>p.url===c.photo_url&&p.listing_url===o.url))fail();}
  else fail();
 }
 const count=new Set(e.candidates.map(c=>c.number)).size;
 if(e.status==='candidate_found'&&count!==1||e.status==='number_conflict'&&count<2||['number_not_read','ocr_unavailable','grade_not_psa'].includes(e.status)&&count!==0)fail();
 return e;
}
const officialCertificateUrl=number=>typeof number==='string'&&/^[0-9]{7,12}$/.test(number)?'https://www.psacard.com/cert/'+number+'/psa':null;
module.exports={validateCertificateEvidence,officialCertificateUrl};
