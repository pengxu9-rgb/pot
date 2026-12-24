'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {validateCommerceRequest,validateCommerceResponse}=require('./commerceContract.cjs');
const {researchGradeFilter}=require('./commerceChat.cjs');
const {observationIsCurrent,sellerEvidenceBinding,listingSemanticBinding,urlQuoteIdentityStatus,mercariManualOfferAllowed,mercariManualDestination,bnsSandboxQuotable}=require('./bnsChatState.cjs');
const {sellerIdentityTuple}=require('./sellerEvidence.cjs');
const {offerEvidence,canSelectForTarget}=require('./offerEvidence.cjs');
const {MESSAGES}=require('./bnsPreview.cjs');
const {betaScope}=require('./betaScope.cjs');
const fail=code=>{throw Object.assign(new Error(code),{code});};
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const fingerprint=(op,p)=>createHash('sha256').update(JSON.stringify([op,p])).digest('hex');
const handleHash=v=>createHash('sha256').update('commerce-selection:'+v).digest('hex');
const offerHash=(card,o)=>fingerprint('observed-offer',[card,o.offer_id,o.observed_at,o.price_minor,o.currency]);
const evidenceHash=o=>fingerprint('full-offer-v3',[o.offer_id,o.source,o.native_id,o.title,o.url,o.price_minor,o.currency,o.availability,o.observed_at,o.fresh_until??null,o.scope,o.identity_status,sellerEvidenceBinding(o),sellerIdentityTuple(o),listingSemanticBinding(o)]);
// A quote may be a fresh capture of unchanged terms. Bind semantic evidence,
// while the returned quote listing retains its own new capture reference.
const quoteBinding=(card,o)=>fingerprint('quote-binding-v2',[card,o.source,o.native_id,o.title,o.url,o.price_minor,o.price_minor===null?null:o.currency,urlQuoteIdentityStatus(o),sellerEvidenceBinding(o,false)]);
// The frozen quote DTO omits seller/copy fields. Bind the refreshed full offer
// separately so that a valid quote cannot substitute a different seller/copy.
const selectionBinding=(card,o)=>fingerprint('selection-binding-v1',[card,o.offer_id,o.source,o.native_id,o.title,o.url,o.price_minor,o.currency,o.availability,o.identity_status,o.scope,sellerEvidenceBinding(o,false),sellerIdentityTuple(o),listingSemanticBinding(o)]);
const hasSelectionBinding=anchor=>typeof anchor?.selection_binding_hash==='string'&&/^[a-f0-9]{64}$/.test(anchor.selection_binding_hash);
const manualMercariCapability=anchor=>anchor?.forwarders?.length===1&&anchor.forwarders.some(path=>
  path.id_hash===fingerprint('forwarder','buyship')&&path.manual===true&&path.quote===false);
// Private-beta Buy&Ship sandbox preview (product owner, 2026-11-21): the only buying path is a Buy&Ship quote, to Hong Kong or a
// US state, for SNKRDUNK and Mercari listings. A Mercari slab claim Pot has not verified gets the manual URL only.
const sandboxCapability=anchor=>anchor?.forwarders?.length===1&&anchor.forwarders.some(path=>
  path.id_hash===fingerprint('forwarder','buyship')&&path.manual===true&&path.quote===true);
const sandboxDestination=d=>!!d&&(d.country==='HK'&&Object.keys(d).length===1||
  d.country==='US'&&Object.keys(d).length===2&&typeof d.state==='string'&&/^[A-Z]{2}$/.test(d.state));
const sandboxSource=o=>['snkrdunk','mercari'].includes(o?.source);
const catalogAnchor=v=>typeof v==='string'&&v.length<=240&&/^[a-z]{2}:[^:\s/\\?#]{1,80}:[A-Za-z0-9/._-]{1,80}:[^:\s/\\?#]{1,80}$/.test(v);
const labels={research:'Seller listing research',select:'Seller listing choice',handoff:'Forwarder review','recheck-handoff':'Final listing check',psa:'PSA record lookup','read-certificate':'Certificate number reading'};
const psaMessages={found:'PSA record found. Open the current check to see which fields, if any, were compared. Physical authenticity remains unverified.',not_found:'No PSA record found for this certificate number. Physical authenticity remains unverified.',invalid:'PSA did not accept this certificate number. No certificate record was verified.',unavailable:'PSA lookup unavailable. No certificate record was verified. Review the current access status before another lookup.',mismatch:'PSA record differs from the compared seller claim. Review the conflicting fields before continuing.'};
const budgetErrors={source_shared_allowance_exhausted:'The shared listing-read allowance is used up. Restarting or retrying cannot reset it.',source_shared_budget_unavailable:'The shared listing-read allowance could not be safely checked. No new check was admitted.',source_window_closed:'This research action expired or was already admitted. Retrying cannot renew its allowance.'};
const errors=new Set([...Object.keys(budgetErrors),'read_only_scope','offer_changed','offer_unavailable','grade_review_required','selection_expired','selection_not_found','invalid_request','unsupported_url','unsupported_forwarder','quote_unavailable','commerce_unavailable','commerce_not_configured','invalid_commerce_response','cancelled']);
// create: the check makes the chat it belongs to. lookups: what earlier questions asked for (both: conversations.cjs).
function context(value){
  const extra=value&&typeof value==='object'?['create','lookups'].filter(key=>Object.hasOwn(value,key)):[];
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==['id','request_id','version',...extra].sort().join(',')||
    extra.includes('create')&&(value.create!==true||value.version!==0)||!uuid(value.id)||!uuid(value.request_id)||!Number.isInteger(value.version)||value.version<0)fail('invalid_commerce_request');
  return value;
}
// Internal persistence hints only. These are never public commerce-summary
// fields, and callers use them only after the normal request/response validators.
const ORIGIN_HOSTS={mercari:new Set(['jp.mercari.com','www.mercari.com']),snkrdunk:new Set(['snkrdunk.com'])};
const originExact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...fields].sort().join(',');
const explicitEbay=v=>typeof v==='string'&&/\bebay(?:_us|img|static)?\b/i.test(v.normalize('NFKC'));
const inactiveMessages={
 source_access_required:'Live listings are not connected. Approved source access is required.',
 source_disabled:'This listing source is configured but switched off.',
 source_revoked:'Access to this listing source has been revoked.',
 source_window_closed:'This read attempt is blocked by its technical allowance.',
 source_read_deadline_elapsed:'The listing-read timer has ended. This does not establish that source permission expired.',
 source_request_allowance_exhausted:'The listing-read request allowance is used up.',
 source_adapter_unavailable:'This listing source is configured but cannot currently be read.',
};
function sourceUrl(value,source){
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&!explicitEbay(value)&&ORIGIN_HOSTS[source]?.has(u.hostname)===true;}
 catch{return false;}
}
function requestOriginSources(operation,request){
 if(operation!=='research')return [];
 const sources=request?.platforms;
 // Shopify research bypasses chat history and has separate approved merchants;
 // do not invent a merchant allowlist for this generic persistence path.
 if(!Array.isArray(sources)||sources.length===0||sources.some(s=>!Object.hasOwn(ORIGIN_HOSTS,s))||
   typeof request.query!=='string'||explicitEbay(request.query))return null;
 // Canonicalize URL tokens before trusting the declared source. Schemes are
 // case-insensitive, and scheme-relative foreign hosts remain unproven.
 const query=request.query.normalize('NFKC');
 const urls=[...(Array.isArray(request.product_urls)?request.product_urls:[]),...(query.match(/(?:https?:)?\/\/[^\s<>"']+/gi)||[])];
 if(urls.some(url=>!sources.some(source=>sourceUrl(url,source))))return null;
 return [...new Set(sources)].sort();
}
function knownOfferOrigin(offer,allowed){
 if(!offer||!allowed.includes(offer.source)||!sourceUrl(offer.url,offer.source)||explicitEbay(JSON.stringify(offer)))return false;
 const identity=offer.identity_evidence;
 // A candidate without printing evidence carries no separate listing URL.
 const unavailable=identity?.status==='candidate'&&identity.basis==='unavailable'&&identity.listing_url===null;
 if(identity?.listing_url!==undefined&&!unavailable&&identity.listing_url!==offer.url)return false;
 if(offer.seller?.url!=null&&!sourceUrl(offer.seller.url,offer.source))return false;
 if(offer.listing_photos?.some(p=>!require('./listingEvidence.cjs').listingPhotoUrl(p.url,offer.source,offer.synthetic)||p.listing_url!==undefined&&p.listing_url!==offer.url))return false;
 const ref=offer.evidence_ref;
 if(typeof ref==='string'&&/^https?:\/\//i.test(ref)&&!sourceUrl(ref,offer.source))return false;
 return true;
}
function readinessOrigin(rows,allowed){
 if(rows===undefined)return true;if(!Array.isArray(rows))return false;
 return rows.every(row=>{
  if(row?.listing_read_enabled===true)return allowed.includes(row.source)&&row.status==='enabled';
  return originExact(row,['source','status','method','listing_read_enabled','photo_display','blocker','message'])&&
   ['ebay_us','mercari','snkrdunk','shopify'].includes(row.source)&&['not_configured','configured_offline'].includes(row.status)&&
   ['none','api','crawl'].includes(row.method)&&row.listing_read_enabled===false&&row.photo_display==='not_approved'&&
   Object.hasOwn(inactiveMessages,row.blocker)&&row.message===inactiveMessages[row.blocker];
 });
}
function responseOriginSources(operation,request,response){
 if(!response||typeof response!=='object')return null;
 if(operation==='research'){
  const allowed=requestOriginSources(operation,request);if(!allowed||!Array.isArray(response.offers)||!Array.isArray(response.platforms))return null;
  if(response.offers.some(offer=>!knownOfferOrigin(offer,allowed))||response.platforms.some(p=>!allowed.includes(p?.source))||
    !readinessOrigin(response.source_readiness,allowed))return null;
  // Every observed offer also needs the matching platform row. A trustworthy
  // request alone cannot attest a response labeled with a different source.
  if(response.offers.some(o=>!response.platforms.some(p=>p.source===o.source)))return null;
  return [...new Set([...allowed,...response.offers.map(o=>o.source),...response.platforms.map(p=>p.source)])].sort();
 }
 const listings=[response.offer,response.quote?.listing].filter(v=>v!==undefined&&v!==null);
 if(listings.some(o=>!knownOfferOrigin(o,Object.keys(ORIGIN_HOSTS))))return null;
 const sources=[...new Set(listings.map(o=>o.source))].sort();
 const scope=operation==='select'||operation==='handoff'?betaScope():null;
 const readinessSources=scope?.manualMercariHandoff&&sources.length===1&&sources[0]==='mercari'||
   scope?.bnsSandboxPreview&&sources.length===1&&scope.researchSources.includes(sources[0])?scope.researchSources:sources;
 if(!readinessOrigin(response.source_readiness,readinessSources))return null;
 return sources;
}
function begin(doc,{version,request_id,operation,request},now=Date.now()){
  validateCommerceRequest(operation,request);
  if(['research','select','read-certificate'].includes(operation)&&!catalogAnchor(request.card_id))fail('invalid_commerce_request');
  if(!uuid(request_id)||!Number.isInteger(version))fail('invalid_commerce_request');
  const hash=fingerprint(operation,request),duplicate=doc.messages.find(m=>m.commerceInternal?.request_id===request_id);
  if(duplicate)fail(duplicate.commerceInternal.request_hash===hash?'commerce_check_already_recorded':'invalid_commerce_request');
  if(doc.version!==version)fail('chat_version_conflict');
  if(doc.pending||doc.commercePending)fail('logical_turn_in_progress');
  if(doc.messages.filter(m=>m.commerce).length>=100)fail('commerce_history_limit');
  if(['select','read-certificate'].includes(operation)&&(!doc.commerceAnchor||doc.commerceAnchor.card_id!==request.card_id||!doc.commerceAnchor.offer_hashes?.some(o=>o.request_hash===offerHash(request.card_id,{offer_id:request.offer_id,observed_at:request.expected_observed_at,price_minor:request.expected_price_minor,currency:request.currency}))))fail('commerce_reselection_required');
  if(operation==='handoff'&&(!hasSelectionBinding(doc.commerceAnchor)||doc.commerceAnchor.selection_hash!==handleHash(request.selection_id)||doc.commerceAnchor.expiresAt<=now))fail('commerce_reselection_required');
  if(operation==='handoff'&&!doc.commerceAnchor.forwarders?.some(p=>p.id_hash===fingerprint('forwarder',request.forwarder)&&(p.quote||p.manual)))fail('commerce_reselection_required');
  if(operation==='handoff'&&betaScope()?.manualMercariHandoff&&(!manualMercariCapability(doc.commerceAnchor)||
    request.forwarder!=='buyship'||!mercariManualDestination(request.destination)||request.variant_key!==undefined))fail('read_only_scope');
  if(operation==='handoff'&&betaScope()?.bnsSandboxPreview&&(!sandboxCapability(doc.commerceAnchor)||
    request.forwarder!=='buyship'||!sandboxDestination(request.destination)))fail('read_only_scope');
  if(operation==='recheck-handoff'&&(!hasSelectionBinding(doc.commerceAnchor)||doc.commerceAnchor.selection_hash!==handleHash(request.selection_id)||doc.commerceAnchor.expiresAt<=now||doc.commerceAnchor.review_expiresAt<=now||doc.commerceAnchor.review_hash!==fingerprint('review',[request.review_id,request.forwarder,request.destination])))fail('commerce_reselection_required');
  const id=randomUUID(),anchor=['handoff','recheck-handoff'].includes(operation)?doc.commerceAnchor.card_id:request.card_id;
  const summary={schema:'pokemon.chat-commerce-summary.v1',actor:'user_action',operation,started_at:new Date(now).toISOString(),recorded_at:new Date(now).toISOString(),status:'pending',requires_refresh:true,...(anchor?{card_id:anchor}:{})};
  validateSummary(summary);
  const message={id,role:'assistant',status:'submitted',text:labels[operation]+' is running.',createdAt:now,commerce:summary,commerceInternal:{request_id,request_hash:hash}};
  return {...doc,...(operation==='research'?{researchResume:{event_id:id,card_id:request.card_id,grade_filter:researchGradeFilter(request.query)}}:{}),commerceAnchor:operation==='recheck-handoff'?{...doc.commerceAnchor,review_hash:null}:doc.commerceAnchor,version:doc.version+1,updatedAt:now,title:doc.messages.length?doc.title:labels[operation],messages:[...doc.messages,message],commercePending:{id,operation,request_hash:hash,version:doc.version+1,expiresAt:now+(operation==='research'?75000:40000)}};
}
function finish(doc,{event_id,operation,request,response,error},now=Date.now()){
  const held=doc.commercePending;
  if(!held||held.id!==event_id||held.operation!==operation||held.version!==doc.version||held.request_hash!==fingerprint(operation,request))fail('chat_version_conflict');
  if(held.expiresAt<=now)fail('commerce_reservation_expired');
  const message=doc.messages.find(m=>m.id===event_id),summary={...message.commerce,recorded_at:new Date(now).toISOString()};
  let text,anchor=doc.commerceAnchor;
  if(error){if(!errors.has(error))error='commerce_unavailable';summary.status=error==='cancelled'?'interrupted':'failed';summary.error_code=error;text=budgetErrors[error]||labels[operation]+' did not complete. Refresh before continuing.';if(!['psa','read-certificate'].includes(operation))anchor=null;}
  else{
    validateCommerceResponse(operation,response);
    if(operation==='research'){
      if(response.card_id!==request.card_id)fail('invalid_commerce_response');
      summary.status='researched';summary.offer_count=response.offers.length;summary.checked_at=response.checked_at;
      summary.platforms=response.platforms.map(p=>({source:['mercari','ebay_us','ebay','snkrdunk'].includes(p.source)?p.source:'other',status:['ok','partial','unavailable','blocked','researched','synthetic_fixture','no_results'].includes(p.status)?p.status:'reported'}));text='Seller listing research completed. Open the current check to review its evidence.';anchor={card_id:request.card_id,offer_hashes:response.offers.map(o=>({request_hash:offerHash(request.card_id,o),evidence_hash:evidenceHash(o),photo_redacted_evidence_hash:evidenceHash({...o,listing_photos:[]})})),forwarders:response.forwarders.map(p=>({id_hash:fingerprint('forwarder',p.id),quote:p.quote_available,manual:p.manual_handoff_available}))};
    }else if(operation==='read-certificate'){
      const o=response.offer;
      if(o.offer_id!==request.offer_id||o.observed_at!==request.expected_observed_at||o.price_minor!==request.expected_price_minor||o.currency!==request.currency||!doc.commerceAnchor?.offer_hashes?.some(v=>v.request_hash===offerHash(request.card_id,o)&&(v.evidence_hash===evidenceHash(o)||(o.listing_photos||[]).length===0&&response.source_readiness?.some(r=>r.source===o.source&&r.photo_display==='not_approved')&&v.photo_redacted_evidence_hash===evidenceHash({...o,listing_photos:[]}))))fail('invalid_commerce_response');
      summary.status='certificate_number_read';summary.checked_at=response.evidence.checked_at;
      text='Certificate-number reading finished. Candidates require confirmation. PSA was not queried; physical authenticity remains unverified.';
    }else if(operation==='select'){
      const o=response.offer;
      const scope=betaScope();
      const eligible=scope?.manualMercariHandoff
        ? response.mode==='on_demand_research'&&manualMercariCapability(doc.commerceAnchor)&&mercariManualOfferAllowed(o,request.card_id,now)
        : scope?.bnsSandboxPreview
          ? response.mode==='on_demand_research'&&sandboxCapability(doc.commerceAnchor)&&sandboxSource(o)&&
            (canSelectForTarget(o,request.card_id,now)||mercariManualOfferAllowed(o,request.card_id,now))
          : canSelectForTarget(o,request.card_id,now);
      if(!eligible||!Number.isFinite(Date.parse(response.expires_at))||Date.parse(response.expires_at)<=now||!doc.commerceAnchor?.offer_hashes?.some(original=>original.request_hash===offerHash(request.card_id,o)&&original.evidence_hash===evidenceHash(o))||o.offer_id!==request.offer_id||o.observed_at!==request.expected_observed_at||o.price_minor!==request.expected_price_minor||o.currency!==request.currency)fail('invalid_commerce_response');
      summary.status='selected';summary.expires_at=response.expires_at;text='You chose a seller listing. This choice does not verify the card or seller claims.';anchor={...doc.commerceAnchor,card_id:request.card_id,selection_hash:handleHash(response.selection_id),url_hash:fingerprint('selected-url',o.url),quote_binding_hash:quoteBinding(request.card_id,o),selection_binding_hash:selectionBinding(request.card_id,o),observed_at:o.observed_at,expiresAt:Date.parse(response.expires_at)};
    }else if(operation==='handoff'){
      if(doc.commerceAnchor?.expiresAt<=now)fail('selection_expired');
      if(!catalogAnchor(doc.commerceAnchor?.card_id)||summary.card_id!==doc.commerceAnchor.card_id)fail('invalid_commerce_response');
      const capability=doc.commerceAnchor?.forwarders?.find(p=>p.id_hash===fingerprint('forwarder',request.forwarder));
      if(!capability||(response.quote||response.provider_result?.status==='variant_selection_required')&&!capability.quote||!response.quote&&!response.provider_result&&!capability.manual)fail('invalid_commerce_response');
      if(response.forwarder.id!==request.forwarder||fingerprint('selected-url',response.product_url)!==doc.commerceAnchor?.url_hash)fail('invalid_commerce_response');
      const refreshed=response.offer;
      const scope=betaScope();
      const eligible=scope?.manualMercariHandoff
        ? response.mode==='on_demand_research'&&response.status==='manual_handoff_required'&&response.selection_id===request.selection_id&&
          response.quote===null&&response.provider_result===undefined&&manualMercariCapability(doc.commerceAnchor)&&
          mercariManualDestination(response.destination)&&mercariManualOfferAllowed(refreshed,doc.commerceAnchor.card_id,now)
        : scope?.bnsSandboxPreview
          ? response.mode==='on_demand_research'&&response.selection_id===request.selection_id&&sandboxCapability(doc.commerceAnchor)&&
            sandboxSource(refreshed)&&sandboxDestination(response.destination)&&
            (bnsSandboxQuotable(refreshed,doc.commerceAnchor.card_id,now)||response.status==='manual_handoff_required'&&response.quote===null&&
              response.provider_result===undefined&&response.quote_status==='grade_review_required'&&
              refreshed.grade?.review_required===true&&mercariManualOfferAllowed(refreshed,doc.commerceAnchor.card_id,now))
          : offerEvidence(refreshed,now).canSelect;
      if(!hasSelectionBinding(doc.commerceAnchor)||!eligible||!observationIsCurrent(refreshed.observed_at,doc.commerceAnchor.observed_at,response.checked_at,now,new Date(doc.commerceAnchor.expiresAt).toISOString())||selectionBinding(doc.commerceAnchor.card_id,refreshed)!==doc.commerceAnchor.selection_binding_hash||quoteBinding(doc.commerceAnchor.card_id,refreshed)!==doc.commerceAnchor.quote_binding_hash)fail('invalid_commerce_response');
      if(response.quote){const q=response.quote,l=q.listing,d=q.buyship.destination;if(q.card_id!==doc.commerceAnchor.card_id||!l||!observationIsCurrent(l.observed_at,doc.commerceAnchor.observed_at,q.buyship.quoted_at,now,new Date(doc.commerceAnchor.expiresAt).toISOString())||quoteBinding(q.card_id,{...l,price_minor:l.ask?.subunit_amount??null,currency:l.ask?.currency??null})!==doc.commerceAnchor.quote_binding_hash||!d||d.country!==request.destination.country||(d.state||'')!==(request.destination.state||'')||request.variant_key&&q.buyship.variant_key!==request.variant_key)fail('invalid_commerce_response');}
      anchor={...doc.commerceAnchor,review_hash:response.review_id?fingerprint('review',[response.review_id,request.forwarder,request.destination]):null,review_expiresAt:Math.min(doc.commerceAnchor.expiresAt,Date.parse(refreshed.fresh_until),response.quote?Date.parse(response.quote.buyship.expires_at):Infinity)};
      summary.status=response.status;summary.provider_code=response.provider_result?.code||null;summary.variant_count=response.provider_result?.details.variants?.length||0;
      if(response.quote)summary.expires_at=response.quote.buyship.expires_at;
      text=response.status==='quote_ready_for_review'?'An informational quote is ready for review. No order or payment was created.':response.status==='variant_selection_required'?'Choose a current in-stock listing option before requesting a quote.':response.provider_result?'A provider quote is unavailable or refused. Review the current check.':'A manual URL handoff is available. No provider quote or order was created.';
    }else if(operation==='recheck-handoff'){
      const o=response.offer;
      if(!hasSelectionBinding(doc.commerceAnchor)||!offerEvidence(o,now).canSelect||!observationIsCurrent(o.observed_at,doc.commerceAnchor.observed_at,response.checked_at,now,new Date(doc.commerceAnchor.expiresAt).toISOString())||selectionBinding(doc.commerceAnchor.card_id,o)!==doc.commerceAnchor.selection_binding_hash||quoteBinding(doc.commerceAnchor.card_id,o)!==doc.commerceAnchor.quote_binding_hash||fingerprint('selected-url',response.product_url)!==doc.commerceAnchor.url_hash)fail('invalid_commerce_response');
      summary.status='handoff_rechecked';summary.checked_at=response.checked_at;text='The example listing was checked again. No order, payment or reservation was created.';anchor=null;
    }else{const status=response.verification.status;summary.status=status==='unavailable'?'failed':'psa_record_checked';text=psaMessages[status];}
  }
  validateSummary(summary);
  return {...doc,version:doc.version+1,updatedAt:now,commercePending:null,commerceAnchor:anchor,messages:doc.messages.map(m=>m.id===event_id?{...m,status:error?'failed':'accepted',text,commerce:summary}:m)};
}
function expire(doc,now=Date.now()){
  if(!doc.commercePending||doc.commercePending.expiresAt>now)return doc;
  const id=doc.commercePending.id;
  return {...doc,version:doc.version+1,updatedAt:now,commercePending:null,commerceAnchor:null,messages:doc.messages.map(m=>m.id===id?{...m,status:'failed',text:'This check was interrupted or expired. Refresh before continuing.',commerce:{...m.commerce,status:'interrupted',recorded_at:new Date(now).toISOString()}}:m)};
}
function cancel(doc,now=Date.now()){
  if(!doc.commercePending)return doc;
  return expire({...doc,commercePending:{...doc.commercePending,expiresAt:now}},now);
}
function validateSummary(v){
  const fields=['schema','actor','operation','started_at','recorded_at','status','requires_refresh','card_id','offer_count','checked_at','expires_at','platforms','variant_count','provider_code','error_code'];
  const statuses=['pending','researched','selected','manual_handoff_required','variant_selection_required','quote_ready_for_review','handoff_rechecked','psa_record_checked','certificate_number_read','failed','interrupted'];
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!fields.includes(k))||v.schema!=='pokemon.chat-commerce-summary.v1'||v.actor!=='user_action'||!Object.hasOwn(labels,v.operation)||!statuses.includes(v.status)||v.requires_refresh!==true||['started_at','recorded_at'].some(k=>typeof v[k]!=='string'||!Number.isFinite(Date.parse(v[k])))||['checked_at','expires_at'].some(k=>v[k]!==undefined&&(typeof v[k]!=='string'||!Number.isFinite(Date.parse(v[k]))))||v.card_id!==undefined&&!catalogAnchor(v.card_id)||['offer_count','variant_count'].some(k=>v[k]!==undefined&&(!Number.isInteger(v[k])||v[k]<0||v[k]>100))||v.provider_code!=null&&!Object.hasOwn(MESSAGES,v.provider_code)||v.error_code!==undefined&&!errors.has(v.error_code))fail('invalid_commerce_history');
  if(v.platforms!==undefined&&(!Array.isArray(v.platforms)||v.platforms.length>32||v.platforms.some(p=>!p||Object.keys(p).sort().join(',')!=='source,status'||!['mercari','ebay_us','ebay','snkrdunk','other'].includes(p.source)||!['ok','partial','unavailable','blocked','researched','synthetic_fixture','no_results','reported'].includes(p.status))))fail('invalid_commerce_history');
  return v;
}
// Private intent metadata is bound to its own research event. The v1 commerce
// summary stays byte-compatible with older readers and rollback images.
function resumeContext(doc){
  const c=doc.researchResume;
  if(doc.pending||doc.commercePending||!c||Object.keys(c).sort().join(',')!=='card_id,event_id,grade_filter'||!uuid(c.event_id)||!catalogAnchor(c.card_id)||typeof c.grade_filter!=='string'||c.grade_filter!==''&&researchGradeFilter('PSA '+c.grade_filter)!==c.grade_filter)return null;
  for(const m of [...doc.messages].reverse()){
    // A turn the page answered itself (localTurn.cjs) leaves the research on screen as it was.
    if(m.local)continue;
    if(!m.commerce)return null;
    if(m.commerce.operation!=='research')continue;
    if(m.id!==c.event_id||m.role!=='assistant'||!['accepted','failed'].includes(m.status)||!['researched','failed','interrupted'].includes(m.commerce.status)||m.commerce.card_id!==c.card_id)return null;
    validateSummary(m.commerce);return {...c};
  }
  return null;
}
function publicMessages(messages){return messages.map(({commerceInternal,...message})=>{if(message.commerce)validateSummary(message.commerce);return message;});}
module.exports={context,catalogAnchor,begin,finish,expire,cancel,publicMessages,validateSummary,resumeContext,requestOriginSources,responseOriginSources};
