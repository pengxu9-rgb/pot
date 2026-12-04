"use strict";
const {validateSourceReadiness}=require('./sourceReadiness.cjs');
const {listingObservations}=require('./offerEvidence.cjs');
const SOURCES=['snkrdunk','mercari','ebay_us'];
const label=s=>({snkrdunk:'SNKRDUNK',mercari:'Mercari',ebay_us:'eBay',shopify:'Shopify stores'}[s]);
const id=s=>s==='ebay'?'ebay_us':s;
// A source that could tie no listing to the card is not a source that failed to
// answer. `query_mapping_required` means no listing could be established for the
// requested card (the backend reports an unreadable search page separately, as
// `public_search_unavailable`); the `no_listing_links` codes mean the public page
// showed no listing links, which does not establish that none exist.
const NO_MATCH=new Set(['query_mapping_required']);
const NO_LINKS=new Set(['public_search_has_no_listing_links','public_browse_has_no_matching_listing_links']);
const emptyOutcome=p=>p?.status==='blocked'&&typeof p.reason_code==='string'?(NO_MATCH.has(p.reason_code)?'No matching listings':NO_LINKS.has(p.reason_code)?'No listings shown':null):null;
function comparisonChannels(research){
 if(!research)return null;
 try{
  validateSourceReadiness(research.source_readiness,research.offers,research.mode);
  if(!Array.isArray(research.platforms)||!Array.isArray(research.offers))throw Error();
  const seen=new Set();
  for(const p of research.platforms){if(![...SOURCES,'shopify'].includes(id(p.source))||seen.has(id(p.source)))throw Error();seen.add(id(p.source));}
  const observations=listingObservations(research.offers).offers;
  const rows=[...SOURCES,...(seen.has('shopify')?['shopify']:[])].map(source=>{
   const p=research.platforms.find(p=>id(p.source)===source),ready=research.source_readiness?.find(r=>r.source===source);
   const listings=observations.filter(o=>id(o.source)===source).length;
   if(listings&&(!p||p.method==='none'))throw Error();
   if(p?.method&&p.method!=='none'&&ready&&p.method!==ready.method)throw Error();
   const requested=!!p,success=requested&&['ok','success','researched','no_results','synthetic_fixture'].includes(p.status);
   const method=p?.method&&['api','crawl','none'].includes(p.method)?p.method:null;
   return {source,label:label(source),requested,listings,method:method==='api'?'API':method==='crawl'?'Public crawl':method==='none'?'No request sent':'Method not reported',
    state:!requested?'Not requested':p.status==='not_started'?'Check not started':p.status==='pending'?'Check in progress':p.status==='unavailable'?'Check unavailable':emptyOutcome(p)?emptyOutcome(p):success?(listings?'Results returned':'No listing evidence'):p.status==='partial'?'Partial result':ready?.listing_read_enabled?'Check unavailable':'Not connected / blocked',
    success,partial:p?.status==='partial',reason_code:typeof p?.reason_code==='string'?p.reason_code:null,message:p?.message||'This channel was not requested in this check.',
    duration_ms:Number.isInteger(p?.duration_ms)&&p.duration_ms>=0&&p.duration_ms<=60000?p.duration_ms:null};
  });
  return {rows,requested:rows.filter(r=>r.requested).length,completed:rows.filter(r=>r.success).length,withListings:rows.filter(r=>r.listings>0).length,
   incomplete:rows.filter(r=>r.requested&&!r.success).length,synthetic:research.mode==='synthetic_fixture',invalid:false};
 }catch{return {rows:[],requested:0,completed:0,withListings:0,incomplete:0,synthetic:false,invalid:true};}
}
module.exports={comparisonChannels};
