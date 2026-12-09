"use strict";
// Query-time merchant observations only. Never a catalog ingest, exact-copy
// certificate assertion, transaction adapter or persistent search cache.
// Prices remain actionable for 60 seconds. Displayed prices live only in the active view.
const SOURCE="shopify",TTL=60000,MAX_OFFERS=60,SCHEMA="pokemon.shopify-evidence.v1";
const FIELDS=["language","set_code","collector_number","finish","edition"];
const fail=(code="invalid_commerce_response")=>{throw Object.assign(Error(code),{code});};
const text=(v,n=2048)=>typeof v==="string"&&v.trim().length>0&&v.length<=n&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
const clean=(v,n=2048)=>text(v,n)?v.trim():null;
const variantId=v=>typeof v==="string"&&/^gid:\/\/shopify\/ProductVariant\/[0-9]{1,24}$/.test(v);
const productId=v=>typeof v==="string"&&/^gid:\/\/shopify\/(?:p\/[A-Za-z0-9_-]{1,100}|Product\/[0-9]{1,24})$/.test(v);
const merchantId=v=>typeof v==="string"&&/^gid:\/\/shopify\/Shop\/[0-9]{1,24}$/.test(v);
function publicUrl(value,{image=false,root=false}={}){
 if(!text(value,4096)||/[\\\s]/.test(value))return null;
 try{const u=new URL(value),host=u.hostname;
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||!host.includes(".")||!/^([a-z0-9-]+\.)+[a-z]{2,63}$/.test(host)||/\.(?:local|localhost|internal|invalid|test)$/.test(host))return null;
  if(root&&(u.pathname!=="/"||u.search))return null;
  if(image&&(host!=="cdn.shopify.com"||!/^\/s\/files\/[A-Za-z0-9_./%-]+\.(?:png|jpe?g|webp)$/i.test(u.pathname)))return null;
  return value;
 }catch{return null;}
}
// A merchant product URL is not a checkout. Only a source-returned, single-unit
// Shopify cart permalink for this exact variant is supported in this first lane.
// GIDs are decimal strings, never JS Numbers (Shopify IDs can exceed 2^53).
function merchantCheckoutUrl(value,sellerUrl,id){
 if(!publicUrl(value)||!publicUrl(sellerUrl,{root:true})||!variantId(id))return null;
 const checkout=new URL(value),seller=new URL(sellerUrl),numeric=id.split('/').at(-1);
 if(checkout.hostname.replace(/^www\./,'')!==seller.hostname.replace(/^www\./,''))return null;
 if(checkout.pathname!==`/cart/${numeric}:1`)return null;
 const params=[...checkout.searchParams],seen=new Set();
 for(const [key,value]of params){
  if(seen.has(key)||!(key==='checkout'&&['','true'].includes(value)||key==='payment'&&value==='shop_pay'))return null;
  seen.add(key);
 }
 return value;
}
function shopifyRequest(p){
 if(!p||typeof p!=="object"||Array.isArray(p)||Object.keys(p).some(k=>!["card_id","query","platforms","shopify_request","shopify_product_request"].includes(k))||
 !text(p.card_id,240)||!text(p.query,240)||!Array.isArray(p.platforms)||p.platforms.length!==1||p.platforms[0]!==SOURCE)fail("invalid_commerce_request");
 if(p.shopify_request!==undefined&&p.shopify_product_request!==undefined)fail("invalid_commerce_request");
 if(p.shopify_product_request!==undefined){const d=p.shopify_product_request;if(!d||typeof d!=="object"||Array.isArray(d)||Object.keys(d).join()!=="product_id"||!productId(d.product_id))fail("invalid_commerce_request");}
 if(p.shopify_request!==undefined){const d=p.shopify_request;
  if(!d||typeof d!=="object"||Object.keys(d).sort().join()!=="merchant_id,product_id,variant_id"||!variantId(d.variant_id)||!productId(d.product_id)||!merchantId(d.merchant_id))fail("invalid_commerce_request");
 }
 return p;
}
const normalNumber=v=>v.replace(/[0-9]+/g,n=>String(Number(n)));
function claimsFromTitle(title){
 const s=title.normalize("NFKC"),numbers=[...new Set([...s.matchAll(/\b([A-Z]?[0-9]{1,4}[A-Z]?\/[A-Z]?[0-9]{1,4}[A-Z]?)\b/gi)].map(m=>normalNumber(m[1].toUpperCase())))],sets=[...new Set([...s.matchAll(/\b(SV[0-9]{1,2}[A-Z]?|S[0-9]{1,2}[A-Z]?|XY[0-9]{1,2}|CP[0-9])\b/gi)].map(m=>m[1].toUpperCase()))];
 const ja=/\b(?:Japanese|JPN|JP)\b|日本語|日文/i.test(s),en=/\b(?:English|ENG)\b|英文/i.test(s),negated=/\b(?:not|no|non|except|excluding|without)\s+(?:Japanese|JPN|JP|English|ENG)\b|非日文|不是日文|日本語ではない|非英文/i.test(s),coordinateNegated=/\b(?:not|except|excluding|without)\s+(?:SV\d|S\d|XY\d|CP\d|[0-9]+\/)/i.test(s);
 // Walkthrough 8 (2026-12-09): for Umbreon V 189/203 the cheapest rows to check were "Umbreon V … #094 - PSA 9" at $40
 // (the 094/203 card) and "Umbreon V SWSH203 … Promo" at $20, while a title spelling "094/203" was set aside as a
 // conflict. A title with no full number may still name one: a lone "#094" is the card's number, and "SWSH203" is a
 // Sword & Shield Black Star promo (catalog set SWSHP). Either claim conflicts with another card's; a "#189" naming
 // the target's own number is compared in identity() and is never a match on its own.
 const hashes=numbers.length?[]:[...new Set([...s.matchAll(/(?:^|[\s(\[])#\s?([0-9]{1,3})(?![0-9/])/g)].map(m=>String(Number(m[1]))))];
 const promo=!sets.length&&/\bSWSH\s?-?[0-9]{3}\b/i.test(s);
 return {language:negated?null:ja&&!en?"ja":en&&!ja?"en":null,set_code:coordinateNegated?null:sets.length===1?sets[0]:promo?"SWSHP":null,collector_number:coordinateNegated?null:numbers.length===1?numbers[0]:hashes.length===1?hashes[0]:null,finish:null,edition:null};
}
// A certificate number the seller wrote right after the grade ("PSA 10 105988558", "PSA 10 #105988558", "PSA 10 Cert
// 105988558"). Walkthrough 6 (2026-12-09) showed that title as "Not in the seller's text". One grade and one such
// number only; it stays a seller claim, not a checked certificate.
function titleCertificate(title){
 const s=String(title||"").normalize("NFKC"),grade=gradeClaim(s);
 if(grade.kind!=="slab"||grade.company!=="PSA")return null;
 const found=[...new Set([...s.matchAll(/\bPSA\s*(?:10|[1-9](?:\.5)?)\s+(?:#\s*|cert(?:ificate)?\s*(?:no\.?|number|#)?\s*)?([0-9]{8,10})\b/gi)].map(m=>m[1]))];
 return found.length===1&&[...s.matchAll(/\b[0-9]{8,10}\b/g)].length===1?found[0]:null;
}
function gradeClaim(title){
 const found=[...title.normalize("NFKC").matchAll(/\b(PSA|BGS|CGC|ARS)\s*(10|[1-9](?:\.5)?)\b(?![.\d])/gi)].map(m=>[m[1].toUpperCase(),m[2]]),unique=[...new Set(found.map(v=>v.join(":")))];
 const qualified=found.length>0&&(/\b(?:not|no|non|ungraded|raw|potential|candidate|possible|regrade|submit|submission|expected|equivalent|estimate|chance)\b|未鑑定|未鉴定|不是|非PSA|ではありません|相当/i.test(title.normalize('NFKC'))||/\b(?:PSA|BGS|CGC|ARS)\s*\d+(?:\.\d+)?\s*(?:\/|or\b|[-–])\s*(?:(?:PSA|BGS|CGC|ARS)\s*)?\d/i.test(title.normalize('NFKC')));
 const special=/\b(?:black label|pristine|perfect)\b/i.exec(title)?.[0]?.toLowerCase()||null;
 return {company:unique.length===1&&!qualified?found[0][0]:null,value:unique.length===1&&!qualified?found[0][1]:null,kind:unique.length===1&&!qualified?"slab":"unknown",certificate_verified:false,evidence:unique.length>1||qualified?"ambiguous_seller_title_claim":unique.length?"seller_title_claim":"no_grade_claim",review_required:unique.length>1||qualified,review_reasons:[...(unique.length>1?["ambiguous_grade_claim"]:[]),...(qualified?["grade_claim_qualified"]:[])],special_label:special};
}
const NON_CARD_TITLE=/\b(?:sneakers?|shoes?|footwear|sandals?|sliders|jeans|joggers?|trousers|pants|leggings|t\s*shirts?|tees?|hoodies?|sweatshirts?|plush(?:ies)?|action figures?|phone cases?|keychains?|posters?|card sleeves?|deck box(?:es)?|card binders?|play ?mats?|booster box(?:es)?|booster packs?|starter decks?)\b|スニーカー|サンダル|ジーンズ|ぬいぐるみ|プレイマット|カードスリーブ/iu;
const POKEMON_CARD_TITLE=/\bpokemon\s+(?:(?:trading\s+)?cards?|tcg)\b|ポケモンカード|ポケカ|宝可梦卡|寶可夢卡/iu;
const CARD_TITLE=/\b(?:trading cards?|single cards?)\b/i;
const relevanceText=value=>typeof value==="string"?value.normalize("NFKC").toLowerCase().replace(/é/g,"e").replace(/[^\p{L}\p{N}♀♂]+/gu," ").trim():"";
function nonCardMerchandise(title,cardName){
 if(typeof title!=="string")return false;
 const normalized=relevanceText(title);
 return NON_CARD_TITLE.test(normalized)||
  /\b(?:(?:replacement|reproduction|replica|custom) (?:slab |grading )?labels?|grading services?|(?:enamel |lapel )?pins?|badges?|acrylic stands?|card not included|no (?:physical )?cards? included)\b|ピンバッジ|アクリルスタンド/u.test(normalized)||
  require("./likelyMatch.cjs").wordingCautions(title,cardName).includes("not the card itself");
}
const OPTION_WORDS=new Set('default title near mint excellent lightly moderately heavily played damaged condition nm lp mp hp psa bgs cgc ars grade raw not or candidate ungraded potential single card cards lot pack packs of x'.split(' '));
function isVariantOption(title){
 const normalized=relevanceText(title);
 if(!normalized || claimsFromTitle(title).set_code)return false;
 // Learn no card identity or lot size from these grade, condition, or quantity labels.
 const words=normalized.replace(/未鑑定|ではありません|枚セット|単品|枚|两份|单张卡|\d+/gu,' ').trim().split(/\s+/u).filter(Boolean);
 return words.every(word=>OPTION_WORDS.has(word)) && (words.length>0 || /単品|枚|单张卡/u.test(normalized));
}
function relevantCardVariant(productTitle,variantTitle,names){
 const parent=clean(productTitle,2000)||"";
 if([parent,variantTitle].some(title=>nonCardMerchandise(title,names[0])))return false;
 function matches(title){
  const normalized=relevanceText(title),claims=claimsFromTitle(title),pokemonCard=POKEMON_CARD_TITLE.test(normalized);
  const nameContext=normalized.replace(POKEMON_CARD_TITLE," ");
  return names.some(name=>name&&` ${nameContext} `.includes(` ${name} `))&&
    Boolean(claims.collector_number||pokemonCard||CARD_TITLE.test(normalized)||gradeClaim(title).kind==="slab");
 }
 // Only an option label can inherit the cluster title. Another seller title or
 // a shared set/number never supplies the missing Pokémon or trainer name.
 return matches(variantTitle)||isVariantOption(variantTitle)&&matches(parent);
}
function identity(card,claims,url,stamp,reference){
 const id=card.card_id,parts=id.split(":"),number=normalNumber(card.collector_number?.toUpperCase()||""),set=card.set_code?.toUpperCase(),target={language:card.language,set_code:/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(set||'')?set:null,collector_number:/^[A-Z]?[0-9]{1,4}[A-Z]?(?:\/[A-Z]?[0-9]{1,4}[A-Z]?)?$/.test(number)?number:null,finish:["normal","holo","reverse","reverse_masterball","reverse_pokeball","cosmos_holo","alternate_holo"].includes(parts[3])?parts[3]:null,edition:null,evidence_ref:"catalog:"+id};
 // A bare number ("#189") that is the target's own number before its "/" proves nothing more: it is no claim.
 if(claims.collector_number&&!claims.collector_number.includes("/")&&target.collector_number?.includes("/")&&target.collector_number.split("/")[0]===claims.collector_number)claims={...claims,collector_number:null};
 const matched=FIELDS.filter(k=>target[k]!=null&&claims[k]!=null&&target[k]===claims[k]),conflicts=FIELDS.filter(k=>target[k]!=null&&claims[k]!=null&&target[k]!==claims[k]),missing=FIELDS.filter(k=>!matched.includes(k)&&!conflicts.includes(k));
 // Title parsing stays candidate evidence, even when every visible coordinate
 // happens to agree. It cannot satisfy exact_listing_structured proof.
 return {status:conflicts.length?"conflict":"candidate",target_card_id:id,target,claims,matched_fields:matched,missing_fields:missing,conflicting_fields:conflicts,listing_url:url,evidence_ref:reference,observed_at:stamp,basis:"merchant_title_claim",authenticity_verified:false};
}
function normalizeCatalog(sc,card,{now=Date.now(),detail=null,product=null,cardNames=[]}={}){
 const ps=Array.isArray(sc?.products)?sc.products:sc?.product?[sc.product]:null;
 if(!ps||ps.length>50||!text(card?.card_id,240)||detail&&product)fail();
 if(product&&(ps.length!==1||ps[0].id!==product.product_id))fail("shopify_product_changed");
 const names=[...new Set([card.name,...cardNames].map(relevanceText).filter(Boolean))];
 const stamp=new Date(now).toISOString(),until=new Date(now+TTL).toISOString(),offers=[],seen=new Set();
 for(const p of ps){
  if(!productId(p.id)||!Array.isArray(p.variants)||p.variants.length>250)fail();
  for(const v of p.variants){
   if(detail&&v.id!==detail.variant_id)continue;
   const title=clean(v.title||p.title,2000);
   if(!variantId(v.id)||!title)fail();
   if(!relevantCardVariant(p.title,title,names))continue;
   if(!merchantId(v.seller?.id)||!publicUrl(v.url))fail();
   const sellerUrl=publicUrl(v.seller.url,{root:true}),listing=new URL(v.url),seller=sellerUrl?new URL(sellerUrl):null;
   if(!seller||listing.hostname.replace(/^www\./,"")!==seller.hostname.replace(/^www\./,""))fail();
   if(detail&&(p.id!==detail.product_id||v.seller.id!==detail.merchant_id))fail("shopify_listing_changed");
   if(seen.has(v.id))fail();seen.add(v.id);
   const ref="shopify-catalog:"+v.id,claims=claimsFromTitle(title),proof=identity(card,claims,v.url,stamp,ref),grade=gradeClaim(title);
   const description=typeof v.description?.plain==="string"?v.description.plain:typeof p.description?.plain==="string"?p.description.plain:"";
   const varies=/certific(?:ate|ation)\s+number.{0,120}(?:vary|differ)|(?:vary|differ).{0,80}certific(?:ate|ation)\s+number/is.test(description),stock=/stock\s+photo|representative\s+(?:photo|image)|sample\s+(?:photo|image)/i.test(description);
   const certOptions=(Array.isArray(v.options)?v.options:[]).filter(o=>/certif(?:icate|cate|ication)\s*(?:number|no\.?|#)/i.test(o.name||""));
   const nums=[...new Set(certOptions.map(o=>o.label).filter(n=>typeof n==="string"&&/^[0-9]{7,12}$/.test(n)))],cert=nums.length===1?nums[0]:nums.length?null:titleCertificate(title);
   const price=v.price;if(price!==undefined&&(!Number.isSafeInteger(price.amount)||price.amount<0||typeof price.currency!=="string"||!/^[A-Z]{3}$/.test(price.currency)))fail();
   const media=Array.isArray(v.media)?v.media:[],photos=[];
   for(const m of media){if(m?.type!=="image"||!publicUrl(m.url,{image:true})||photos.some(a=>a.url===m.url))continue;photos.push({url:m.url,role:"listing_photo",listing_url:v.url,evidence_ref:ref,observed_at:stamp});if(photos.length===8)break;}
   // Product/UPID media can be shared across merchants. It is never attached to
   // a variant as seller evidence; preserve it separately as a catalog reference.
   const productImages=[...new Set((Array.isArray(p.media)?p.media:[]).filter(m=>m?.type==='image'&&publicUrl(m.url,{image:true})&&!photos.some(a=>a.url===m.url)).map(m=>m.url))].slice(0,8);
   const evidence={schema:SCHEMA,product_id:p.id,variant_id:v.id,merchant_id:v.seller.id,stock_photo_disclosed:stock,certificate_varies:varies,physical_copy_verified:false,certificate_record_verified:false,product_images:productImages,
    checkout_url:v.eligible?.native_checkout===true&&v.requires?.selling_plan===false&&v.requires?.components===false?merchantCheckoutUrl(v.checkout_url,sellerUrl,v.id):null};
   offers.push({offer_id:"shopify:"+v.id.split("/").at(-1),source:SOURCE,native_id:v.id.split("/").at(-1),title,url:v.url,price_minor:price?.amount??null,currency:price?.currency??null,availability:v.availability?.available===true?"available":v.availability?.available===false?"unavailable":"unknown",observed_at:stamp,fresh_until:until,scope:"listing",identity_status:proof.status==="conflict"?"identity_conflict":"unverified_candidate",card_id:card.card_id,identity_evidence:proof,listing_photos:photos,listing_quantity:null,seller:{id:v.seller.id,display_name:clean(v.seller.name,160),url:sellerUrl,evidence_ref:ref,observed_at:stamp,reputation:null},grade,certificate_number_claim:cert,certificate:{number_claim:cert,status:cert?"not_checked":"number_missing",physical_authenticity:"not_verified"},evidence_ref:ref,shopify_catalog:evidence});
  }
 }
 if(detail&&offers.length!==1)fail("shopify_listing_unavailable");
 if(offers.length>MAX_OFFERS)fail("shopify_result_limit");
 const off=s=>({source:s,status:"not_configured",method:"none",listing_read_enabled:false,photo_display:"not_approved",blocker:"source_access_required",message:"This channel was not requested by this Shopify-only read."});
 return {schema:"pokemon.agent-commerce.v1",mode:"on_demand_research",card_id:card.card_id,checked_at:stamp,offers,platforms:[{source:SOURCE,status:offers.length?"researched":"no_results",method:"api",message:product?"Other merchant variants of this catalog product. Shared product identity is discovery context, not proof of the same printing or physical copy.":detail?"Exact variant detail re-read. Seller claims, inventory and photos are observations, not a reservation or authentication.":"Live Shopify catalog sample. Seller claims only; exact printing, physical copy, seller trust and certificates remain unverified."}],source_readiness:[...['ebay_us','mercari','snkrdunk'].map(off),{source:SOURCE,status:"enabled",method:"api",listing_read_enabled:true,photo_display:"authorized_only",blocker:null,message:"Live query-time images shown with their listing. Results are not saved by Pot; exact copy and certificates remain unconfirmed."}],forwarders:[]};
}
function validateShopifyEvidence(o){
 const e=o?.shopify_catalog;if(e===undefined){if(o?.source===SOURCE)fail();return;}
 const legacy="certificate_record_verified,certificate_varies,merchant_id,physical_copy_verified,product_id,product_images,schema,stock_photo_disclosed,variant_id";
 const current="certificate_record_verified,certificate_varies,checkout_url,merchant_id,physical_copy_verified,product_id,product_images,schema,stock_photo_disclosed,variant_id";
 if(o.source!==SOURCE||!e||![legacy,current].includes(Object.keys(e).sort().join())||e.schema!==SCHEMA||!productId(e.product_id)||!variantId(e.variant_id)||!merchantId(e.merchant_id)||o.native_id!==e.variant_id.split('/').at(-1)||o.offer_id!=="shopify:"+o.native_id||o.seller?.id!==e.merchant_id||o.listing_quantity!==null||Object.hasOwn(o,"lot_quantity")||e.physical_copy_verified!==false||e.certificate_record_verified!==false||typeof e.stock_photo_disclosed!=="boolean"||typeof e.certificate_varies!=="boolean"||!Array.isArray(e.product_images)||e.product_images.length>8||e.product_images.some(u=>!publicUrl(u,{image:true}))||new Set(e.product_images).size!==e.product_images.length||o.identity_status==="exact_match"||o.synthetic===true||Object.hasOwn(e,'checkout_url')&&e.checkout_url!==null&&merchantCheckoutUrl(e.checkout_url,o.seller?.url,e.variant_id)!==e.checkout_url)fail();
}
function mergeResearch(base,shopify,cardId,{requestedSources=[],primaryPending=false,primaryError="",primaryNotStarted=false,shopifyPending=false,shopifyError=""}={}){
 const a=base?.card_id===cardId?base:null,b=shopify?.card_id===cardId?shopify:null;
 if(!a&&!b)return null;
 const result=a&&b?{...a,checked_at:Date.parse(a.checked_at)<Date.parse(b.checked_at)?a.checked_at:b.checked_at,offers:[...a.offers,...b.offers],platforms:[...a.platforms.filter(r=>r.source!==SOURCE),...b.platforms],source_readiness:a.source_readiness?[...a.source_readiness.filter(r=>r.source!==SOURCE),...b.source_readiness.filter(r=>r.source===SOURCE)]:undefined,coverage:undefined}:{...(a||b),platforms:[...(a||b).platforms]};
 if(!a)for(const source of requestedSources)if(!result.platforms.some(p=>p.source===source))result.platforms.push({source,status:primaryPending?"pending":primaryNotStarted?"not_started":"unavailable",...(primaryNotStarted&&!primaryPending?{method:"none"}:{}),message:primaryPending?"This independent source check is still running.":primaryError||"No completed source result is available. Shopify results do not establish this channel succeeded."});
 if(!b&&(shopifyPending||shopifyError))result.platforms.push({source:SOURCE,status:shopifyPending?"pending":"unavailable",message:shopifyPending?"The independent Shopify API check is still running.":shopifyError});
 return result;
}
const currencyForView=(value,currencies)=>value==='all'||currencies.includes(value)?value:'all';
module.exports={SOURCE,TTL,MAX_OFFERS,publicUrl,merchantCheckoutUrl,variantId,productId,merchantId,shopifyRequest,normalizeCatalog,validateShopifyEvidence,mergeResearch,claimsFromTitle,gradeClaim,currencyForView,nonCardMerchandise};
