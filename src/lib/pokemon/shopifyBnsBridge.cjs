"use strict";
// Server-side, informational URL handoff only. This module never calls BNS,
// creates a cart/order, obtains a quote, or claims merchant/delivery eligibility.
const {validateOffer,validateCommerceResponse}=require('./commerceContract.cjs');
const {publicUrl,productId,variantId,merchantId,TTL}=require('./shopifyCatalog.cjs');
const ENTRY={HK:'https://www.buyandship.today/account/v2020/buyforyou/new/',US:'https://global.buynship.com/'};
function destinationAllowed(d){return !!d&&typeof d==='object'&&!Array.isArray(d)&&
 (d.country==='HK'&&Object.keys(d).join()==='country'||d.country==='US'&&Object.keys(d).sort().join()==='country,state'&&typeof d.state==='string'&&/^[A-Z]{2}$/.test(d.state));}
function unavailable(code,message){return {status:'unavailable',code,message};}
async function prepareBnsHandoff({card_id,offer,destination,signal,deadline,now=Date.now()}={}){
 signal?.throwIfAborted();
 if(!Number.isFinite(now)||deadline!==undefined&&(!Number.isFinite(deadline)||deadline<=now))return unavailable('selection_expired','Recheck the selected listing before preparing a handoff.');
 if(!destinationAllowed(destination))return unavailable('destination_unsupported','This handoff supports Hong Kong or United States with a two-letter state.');
 try{validateOffer(offer);}catch{return unavailable('invalid_commerce_response','The selected Shopify listing failed validation.');}
 const e=offer.shopify_catalog;
 if(offer.source!=='shopify'||offer.card_id!==card_id||!e||!productId(e.product_id)||!variantId(e.variant_id)||!merchantId(e.merchant_id)||
  e.merchant_id!==offer.seller?.id||offer.identity_status==='identity_conflict'||offer.identity_evidence?.status==='conflict')return unavailable('shopify_listing_changed','The selected merchant, variant or card context changed.');
 const observed=Date.parse(offer.observed_at),fresh=Date.parse(offer.fresh_until);
 if(!Number.isFinite(observed)||!Number.isFinite(fresh)||observed>now||now-observed>TTL||fresh<=now||fresh>observed+TTL||offer.availability!=='available')return unavailable('offer_unavailable','Recheck current stock and price before handing off this listing.');
 if(!Number.isSafeInteger(offer.price_minor)||offer.price_minor<0||!/^[A-Z]{3}$/.test(offer.currency||''))return unavailable('offer_unavailable','A current item asking price and currency are required.');
 if(!publicUrl(offer.url)||!publicUrl(offer.seller?.url,{root:true})||new URL(offer.url).hostname.replace(/^www\./,'')!==new URL(offer.seller.url).hostname.replace(/^www\./,''))return unavailable('shopify_listing_changed','The merchant listing URL does not match the selected store.');
 const variantParams=[...new URL(offer.url).searchParams].filter(([key])=>key.toLowerCase()==='variant');
 if(variantParams.length&&(variantParams.length!==1||variantParams[0][0]!=='variant'||variantParams[0][1]!==e.variant_id.split('/').at(-1)))return unavailable('shopify_listing_changed','The product URL points to a different or ambiguous variant.');
 const message=destination.country==='HK'?
  'Manual URL handoff only. Copy the exact listing and selected-variant details into the Buy&Ship request form. BNS must confirm the option, merchant, destination and quote. No request, order or payment has been submitted.':
  'Manual preparation only. The confirmed Buy&Ship Global guest entry and quote-return flow are pending. The general website does not receive this listing, variant or destination automatically. No quote, request, order or payment has been submitted.';
 const handoff={schema:'pokemon.agent-commerce.v1',mode:'on_demand_research',status:'manual_handoff_required',
  product_url:offer.url,offer:structuredClone(offer),checked_at:offer.observed_at,destination:{...destination},
  forwarder:{id:'buyship',label:'Buy & Ship'},message,quote:null,order_created:false,purchasable:false,purchase_action:null};
 validateCommerceResponse('handoff',handoff);signal?.throwIfAborted();
 return {status:'manual',code:destination.country==='HK'?'manual_request_entry':'global_guest_entry_pending',message,handoff,entry_url:ENTRY[destination.country]};
}
module.exports={prepareBnsHandoff,destinationAllowed,ENTRY};
