"use strict";
// Query-time merchant observations only. Never a catalog ingest, exact-copy
// certificate assertion, transaction adapter or persistent search cache.
// Prices remain actionable for 60 seconds. Displayed prices live only in the active view.
const SOURCE="shopify",TTL=60000,MAX_OFFERS=60,SCHEMA="pokemon.shopify-evidence.v1";
const FIELDS=["language","set_code","collector_number","finish","edition"];
const {readTitle,printingTarget,compareTitle,gradeClaim,titleCertificate}=require("./titleClaims.cjs");
const {soldAsCopy}=require("./originalCard.cjs");
// A refused catalog response names which check refused it, as one fixed word (REFUSALS), for the server's diagnostic
// line; the caller still sees only invalid_commerce_response. Live check (2026-12-10): one listing's every re-read was
// refused, and nothing said which check.
const REFUSALS=["products_missing","catalog_error","products_over_limit","product_shape","product_id","variants_shape","variants_over_limit","variant_shape","variant_id","variant_title","seller_id","listing_url","seller_url","listing_host_mismatch","duplicate_variant","price_shape"];
const fail=(code="invalid_commerce_response",reason)=>{throw Object.assign(Error(code),{code},REFUSALS.includes(reason)||reason==="not_found"?{reason}:{});};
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
// A merchant product URL is not a checkout. Only a link Shopify returned for this exact variant, one unit, counts:
// a cart link (/cart/<id>:1) or a buy link (/buy/<id>:1), on the seller's own host or the store's myshopify.com host
// (Shopify's own; a variant id belongs to one store). GIDs are decimal strings, never JS Numbers (Shopify IDs can
// exceed 2^53).
// Shopify adds its own tracking to every link and asks that the link be used exactly as returned, so those parameters
// are kept. Any other parameter (a discount, a return address, a prefilled buyer) could change the order: refused.
// Before 2026-12-24 tracking was refused too, and a link also needed eligible.native_checkout, which is about
// checkout without a redirect and was false on every listing sampled: no listing ever had a checkout link.
const LINK_REFUSALS=['link_shape','link_host','link_item','link_parameter','subscription_only','bundle_only'];
const LINK_TRACKING=/^(?:_gsid|shclid|shcgid|utm_[a-z_]{1,24}|ucp\/version|attribution\/[a-z_]{1,40})$/;
function checkoutLinkRefusal(value,sellerUrl,id){
 if(!publicUrl(value)||!publicUrl(sellerUrl,{root:true})||!variantId(id))return 'link_shape';
 const checkout=new URL(value),seller=new URL(sellerUrl),numeric=id.split('/').at(-1);
 if(checkout.hostname.replace(/^www\./,'')!==seller.hostname.replace(/^www\./,'')&&!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(checkout.hostname))return 'link_host';
 if(![`/cart/${numeric}:1`,`/buy/${numeric}:1`].includes(checkout.pathname))return 'link_item';
 // Some servers read ";" as "&": a second parameter could ride in on a tracking value.
 if(checkout.search.includes(';'))return 'link_parameter';
 const seen=new Set();
 for(const [key,value]of checkout.searchParams){
  if(seen.has(key)||!(LINK_TRACKING.test(key)||key==='checkout'&&['','true'].includes(value)||key==='payment'&&value==='shop_pay'))return 'link_parameter';
  seen.add(key);
 }
 return null;
}
function merchantCheckoutUrl(value,sellerUrl,id){return checkoutLinkRefusal(value,sellerUrl,id)===null?value:null;}
// A listing sold only as a subscription or inside a bundle can't be bought through a one-item link.
function variantCheckout(v,sellerUrl){
 if(v.checkout_url===undefined||v.checkout_url===null)return {url:null,refused:null};
 // Where Shopify names the store's own myshopify.com host, a link to another store's is not this seller's.
 const store=typeof v.seller?.domain==='string'&&v.seller.domain.toLowerCase(),host=publicUrl(v.checkout_url)&&new URL(v.checkout_url).hostname,elsewhere=!!store&&/\.myshopify\.com$/.test(store)&&/\.myshopify\.com$/.test(host||'')&&host!==store;
 const refused=elsewhere?'link_host':v.requires?.selling_plan===true?'subscription_only':v.requires?.components===true?'bundle_only':checkoutLinkRefusal(v.checkout_url,sellerUrl,v.id);
 return {url:refused?null:v.checkout_url,refused};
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
// Titles are read once, in titleClaims.cjs, for Shopify rows and the eBay filter alike.
const CANONICAL={language:v=>["ja","en","zh-Hans","zh-Hant","ko","fr","de","es","it","pt"].includes(v),set_code:v=>/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(v),
 collector_number:v=>/^[A-Z]?[0-9]{1,4}[A-Z]?(?:\/[A-Z]?[0-9]{1,4}[A-Z]?)?$/.test(v)&&normalNumber(v)===v,
 rarity:v=>v.split("/").every(code=>require("./rarityTiers.cjs").TIERS.some(t=>t.code===code))};
const canonical=(field,v)=>typeof v==="string"&&CANONICAL[field](v)?v:null;
// What a title claims with no card in mind: one language, one set, one number, or nothing.
function claimsFromTitle(title){
 const read=readTitle(title),full=read.numbers.filter(n=>/\d/.test(n));
 // Walkthrough 8 (2026-12-09): for Umbreon V 189/203 the cheapest rows to check were "Umbreon V … #094 - PSA 9" at $40
 // (the 094/203 card) and "Umbreon V SWSH203 … Promo" at $20. A lone "#094" is a number claim and "SWSH203" is a
 // Sword & Shield Black Star promo (catalog set SWSHP).
 const number=full.length?(full.length===1?full[0]:null):read.marked.length===1?read.marked[0]:null;
 return {language:read.languageNegated||read.languages.length!==1?null:canonical("language",read.languages[0]),
  set_code:read.coordinateNegated||read.setCodes.length!==1?null:canonical("set_code",read.setCodes[0]),
  collector_number:read.coordinateNegated?null:canonical("collector_number",number),finish:null,edition:null};
}
const FINISH_WORDS={masterball:"reverse_masterball",pokeball:"reverse_pokeball",reverse:"reverse",normal:"normal",cosmos:"cosmos_holo",holo:"holo"};
const EDITION_WORDS={"1st_edition":"first_edition",unlimited:"unlimited",shadowless:"shadowless"};
// What a title claims about one catalog card: the card's own value where the title names it, the other value where the
// title names another, else nothing.
function titleIdentityClaims(title,card,target){
 const printing=printingTarget(card);
 if(!printing)return claimsFromTitle(title);
 const read=readTitle(title),v=compareTitle(read,printing);
 const pick=(field,own)=>v[field].status==="match"?own:v[field].status==="conflict"?canonical(field,v[field].claim):null;
 const words=new Set([...read.finishes.map(f=>FINISH_WORDS[f]).filter(Boolean),...(read.holo?["holo"]:[])]);
 // A finish word the card does not carry wins over "Holo" ("Reverse Holo" on a holo card is the reverse).
 const finish=v.finish.status==="conflict"?FINISH_WORDS[v.finish.claim]||null:target.finish&&words.has(target.finish)?target.finish:null;
 const editions=read.finishes.map(f=>EDITION_WORDS[f]).filter(Boolean);
 return {language:pick("language",target.language),set_code:read.coordinateNegated?null:pick("set_code",target.set_code),
  collector_number:read.coordinateNegated?null:pick("collector_number",target.collector_number),finish,edition:editions.length===1?editions[0]:null,
  ...(target.rarity?{rarity:pick("rarity",target.rarity)}:{})};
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
function identity(card,title,url,stamp,reference){
 const id=card.card_id,parts=id.split(":"),number=normalNumber(card.collector_number?.toUpperCase()||""),set=card.set_code?.toUpperCase(),target={language:card.language,set_code:/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(set||'')?set:null,collector_number:/^[A-Z]?[0-9]{1,4}[A-Z]?(?:\/[A-Z]?[0-9]{1,4}[A-Z]?)?$/.test(number)?number:null,finish:["normal","holo","reverse","reverse_masterball","reverse_pokeball","cosmos_holo","alternate_holo"].includes(parts[3])?parts[3]:null,edition:null,evidence_ref:"catalog:"+id};
 // A Japanese printing with a rarity code is compared on it too (listingEvidence.cjs); other cards carry five fields.
 const rarity=printingTarget(card)?.rarity||null;
 if(rarity)target.rarity=rarity;
 const fields=rarity?[...FIELDS,"rarity"]:FIELDS;
 // A bare number ("#189") that is the target's own number before its "/" proves nothing more: it is no claim.
 const claims=titleIdentityClaims(title,card,target);
 const matched=fields.filter(k=>target[k]!=null&&claims[k]!=null&&target[k]===claims[k]),conflicts=fields.filter(k=>target[k]!=null&&claims[k]!=null&&target[k]!==claims[k]),missing=fields.filter(k=>!matched.includes(k)&&!conflicts.includes(k));
 // Title parsing stays candidate evidence, even when every visible coordinate
 // happens to agree. It cannot satisfy exact_listing_structured proof.
 return {status:conflicts.length?"conflict":"candidate",target_card_id:id,target,claims,matched_fields:matched,missing_fields:missing,conflicting_fields:conflicts,listing_url:url,evidence_ref:reference,observed_at:stamp,basis:"merchant_title_claim",authenticity_verified:false};
}
// A search answers many stores at once. One store's malformed row (a seller URL with a path, a listing on another host,
// a bad price) used to refuse the whole response, so no Shopify offer showed for the card (review 2026-12-11). In a
// search that row is now left out and counted by reason (onSkip); a response with no usable row is still refused, so a
// broken catalog never reads as "no results". The product read ("other stores for this product") lists many stores'
// variants too, so it skips the same way. Only the exact variant re-read stays strict: its one row is what the shopper
// chose (review 2026-12-11).
function normalizeCatalog(sc,card,{now=Date.now(),detail=null,product=null,cardNames=[],onSkip=null,onLinkRefused=null}={}){
 const ps=Array.isArray(sc?.products)?sc.products:sc?.product?[sc.product]:null;
 if(!text(card?.card_id,240)||detail&&product)fail();
 // get_product answers an identifier it can't resolve with ucp.status "error", a not_found message and no product
 // (UCP catalog lookup). That listing isn't offered now: it is no broken response. Live (2026-12-11): a listing search
 // still showed was refused this way on every re-read, and the choice said only "could not be checked".
 if(!ps&&(detail||product)&&Array.isArray(sc?.messages)&&sc.messages.some(m=>m?.code==="not_found"))fail("shopify_listing_unavailable","not_found");
 if(!ps)fail(undefined,sc?.ucp?.status==="error"?"catalog_error":"products_missing");
 // A catalog that says it failed and lists nothing is broken, not empty (review 2026-12-11).
 if(!ps.length&&sc?.ucp?.status==="error")fail(undefined,"catalog_error");
 if(ps.length>50)fail(undefined,"products_over_limit");
 if(product&&(ps.length!==1||ps[0]?.id!==product.product_id))fail("shopify_product_changed");
 const names=[...new Set([card.name,...cardNames].map(relevanceText).filter(Boolean))];
 const stamp=new Date(now).toISOString(),until=new Date(now+TTL).toISOString(),offers=[],seen=new Set();
 const lookup=!!detail,skipped={},duplicates=new Set(),links={};
 // A malformed row decides the response only when nothing else could be read, or when a row for this card (by its
 // titles) was the malformed one. A bad unrelated row beside off-topic rows is still "no results" (review 2026-12-11).
 let readable=0,relevantBad=0,relevant=false;
 const titleRelevant=(productTitle,variantTitle)=>{const t=clean(variantTitle,2000);return !!t&&relevantCardVariant(productTitle,t,names);};
 // In a lookup, refuse; in a search, count the row as left out. The caller then skips that row.
 const bad=reason=>{if(lookup)fail(undefined,reason);skipped[reason]=(skipped[reason]||0)+1;if(relevant)relevantBad++;};
 for(const p of ps){
  relevant=false;
  // A null or non-object row is one bad row, not a crash that refuses the whole read with no reason logged.
  if(!p||typeof p!=="object"||Array.isArray(p)){bad("product_shape");continue;}
  // Whether a row is for this card is read from its titles before its ids and shape are checked, so a broken row for
  // this card refuses the search rather than reading as "no results" (review 2026-12-11, panel1).
  const productRelevant=titleRelevant(p.title,p.title)||Array.isArray(p.variants)&&p.variants.slice(0,250).some(v=>
   v&&typeof v==="object"&&!Array.isArray(v)&&titleRelevant(p.title,v.title));
  relevant=productRelevant;
  if(!productId(p.id)){bad("product_id");continue;}
  if(!Array.isArray(p.variants)){bad("variants_shape");continue;}
  if(p.variants.length>250){bad("variants_over_limit");continue;}
  for(const v of p.variants){
   relevant=false;
   // The exact read checks only the chosen variant: a broken sibling of it is no reason to refuse (review 2026-12-11).
   if(detail&&(!v||typeof v!=="object"||v.id!==detail.variant_id))continue;
   const shaped=!!v&&typeof v==="object"&&!Array.isArray(v);let title=shaped?clean(v.title||p.title,2000):null;
   relevant=title?relevantCardVariant(p.title,title,names):productRelevant;
   if(!shaped){bad("variant_shape");continue;}
   if(!variantId(v.id)){bad("variant_id");continue;}
   if(!title){bad("variant_title");continue;}
   readable++;
   if(!relevant)continue;
   // The product's name says "Proxy" and the variant's doesn't: the offer keeps it (listed_as). A variant called only "Near
   // Mint" or "PSA 10" is that product; one with a title of its own may be another shop's card (reviews of pot#151).
   const listedAs=typeof p.title==="string"&&!soldAsCopy({title})&&soldAsCopy({title:p.title})?p.title.trim().slice(0,1000):null;
   if(listedAs&&isVariantOption(title))title=(listedAs+" · "+title).slice(0,2000);
   if(!merchantId(v.seller?.id)){bad("seller_id");continue;}
   if(!publicUrl(v.url)){bad("listing_url");continue;}
   const sellerUrl=publicUrl(v.seller.url,{root:true}),listing=new URL(v.url),seller=sellerUrl?new URL(sellerUrl):null;
   if(!seller){bad("seller_url");continue;}
   if(listing.hostname.replace(/^www\./,"")!==seller.hostname.replace(/^www\./,"")){bad("listing_host_mismatch");continue;}
   if(detail&&(p.id!==detail.product_id||v.seller.id!==detail.merchant_id))fail("shopify_listing_changed");
   // Two rows naming one variant: Pot can't tell which is the store's, so a search shows neither.
   if(seen.has(v.id)){bad("duplicate_variant");duplicates.add(v.id);continue;}
   seen.add(v.id);
   const ref="shopify-catalog:"+v.id,proof=identity(card,title,v.url,stamp,ref),grade=gradeClaim(title);
   const description=typeof v.description?.plain==="string"?v.description.plain:typeof p.description?.plain==="string"?p.description.plain:"";
   const varies=/certific(?:ate|ation)\s+number.{0,120}(?:vary|differ)|(?:vary|differ).{0,80}certific(?:ate|ation)\s+number/is.test(description),stock=/stock\s+photo|representative\s+(?:photo|image)|sample\s+(?:photo|image)/i.test(description);
   const certOptions=(Array.isArray(v.options)?v.options:[]).filter(o=>o&&typeof o==="object"&&/certif(?:icate|cate|ication)\s*(?:number|no\.?|#)/i.test(o.name||""));
   const nums=[...new Set(certOptions.map(o=>o.label).filter(n=>typeof n==="string"&&/^[0-9]{7,12}$/.test(n)))],cert=nums.length===1?nums[0]:nums.length?null:titleCertificate(title);
   const price=v.price;if(price!==undefined&&(!price||typeof price!=="object"||!Number.isSafeInteger(price.amount)||price.amount<0||typeof price.currency!=="string"||!/^[A-Z]{3}$/.test(price.currency))){bad("price_shape");continue;}
   const media=Array.isArray(v.media)?v.media:[],photos=[];
   for(const m of media){if(m?.type!=="image"||!publicUrl(m.url,{image:true})||photos.some(a=>a.url===m.url))continue;photos.push({url:m.url,role:"listing_photo",listing_url:v.url,evidence_ref:ref,observed_at:stamp});if(photos.length===8)break;}
   // Product/UPID media can be shared across merchants. It is never attached to
   // a variant as seller evidence; preserve it separately as a catalog reference.
   const productImages=[...new Set((Array.isArray(p.media)?p.media:[]).filter(m=>m?.type==='image'&&publicUrl(m.url,{image:true})&&!photos.some(a=>a.url===m.url)).map(m=>m.url))].slice(0,8);
   const checkout=variantCheckout(v,sellerUrl);if(checkout.refused)links[checkout.refused]=(links[checkout.refused]||0)+1;
   const evidence={schema:SCHEMA,product_id:p.id,variant_id:v.id,merchant_id:v.seller.id,stock_photo_disclosed:stock,certificate_varies:varies,physical_copy_verified:false,certificate_record_verified:false,product_images:productImages,
    checkout_url:checkout.url,...(listedAs?{listed_as:listedAs}:{})};
   offers.push({offer_id:"shopify:"+v.id.split("/").at(-1),source:SOURCE,native_id:v.id.split("/").at(-1),title,url:v.url,price_minor:price?.amount??null,currency:price?.currency??null,availability:v.availability?.available===true?"available":v.availability?.available===false?"unavailable":"unknown",observed_at:stamp,fresh_until:until,scope:"listing",identity_status:proof.status==="conflict"?"identity_conflict":"unverified_candidate",card_id:card.card_id,identity_evidence:proof,listing_photos:photos,listing_quantity:null,seller:{id:v.seller.id,display_name:clean(v.seller.name,160),url:sellerUrl,evidence_ref:ref,observed_at:stamp,reputation:null},grade,certificate_number_claim:cert,certificate:{number_claim:cert,status:cert?"not_checked":"number_missing",physical_authenticity:"not_verified"},evidence_ref:ref,shopify_catalog:evidence});
  }
 }
 if(duplicates.size)for(let i=offers.length-1;i>=0;i--)if(duplicates.has(offers[i].shopify_catalog.variant_id)){offers.splice(i,1);skipped.duplicate_variant++;}
 const reasons=Object.keys(skipped);
 // Nothing usable and something malformed: the response is broken, not empty.
 if(reasons.length&&!offers.length&&(relevantBad||!readable))fail(undefined,reasons[0]);
 if(reasons.length&&typeof onSkip==="function")onSkip({...skipped});
 if(Object.keys(links).length&&typeof onLinkRefused==="function")onLinkRefused({...links});
 if(detail&&offers.length!==1)fail("shopify_listing_unavailable");
 if(offers.length>MAX_OFFERS)fail("shopify_result_limit");
 const off=s=>({source:s,status:"not_configured",method:"none",listing_read_enabled:false,photo_display:"not_approved",blocker:"source_access_required",message:"This channel was not requested by this Shopify-only read."});
 return {schema:"pokemon.agent-commerce.v1",mode:"on_demand_research",card_id:card.card_id,checked_at:stamp,offers,platforms:[{source:SOURCE,status:offers.length?"researched":"no_results",method:"api",message:product?"Other merchant variants of this catalog product. Shared product identity is discovery context, not proof of the same printing or physical copy.":detail?"Exact variant detail re-read. Seller claims, inventory and photos are observations, not a reservation or authentication.":"Live Shopify catalog sample. Seller claims only; exact printing, physical copy, seller trust and certificates remain unverified."}],source_readiness:[...['ebay_us','mercari','snkrdunk'].map(off),{source:SOURCE,status:"enabled",method:"api",listing_read_enabled:true,photo_display:"authorized_only",blocker:null,message:"Live query-time images shown with their listing. Results are not saved by Pot; exact copy and certificates remain unconfirmed."}],forwarders:[]};
}
function validateShopifyEvidence(o){
 const e=o?.shopify_catalog;if(e===undefined){if(o?.source===SOURCE)fail();return;}
 const legacy="certificate_record_verified,certificate_varies,merchant_id,physical_copy_verified,product_id,product_images,schema,stock_photo_disclosed,variant_id";
 const current="certificate_record_verified,certificate_varies,checkout_url,merchant_id,physical_copy_verified,product_id,product_images,schema,stock_photo_disclosed,variant_id";
 const listed=Object.hasOwn(e||{},"listed_as");
 if(listed&&(typeof e.listed_as!=="string"||!e.listed_as.trim()||e.listed_as.length>1000))fail();
 if(o.source!==SOURCE||!e||![legacy,current].includes(Object.keys(e).filter(k=>k!=="listed_as").sort().join())||e.schema!==SCHEMA||!productId(e.product_id)||!variantId(e.variant_id)||!merchantId(e.merchant_id)||o.native_id!==e.variant_id.split('/').at(-1)||o.offer_id!=="shopify:"+o.native_id||o.seller?.id!==e.merchant_id||o.listing_quantity!==null||Object.hasOwn(o,"lot_quantity")||e.physical_copy_verified!==false||e.certificate_record_verified!==false||typeof e.stock_photo_disclosed!=="boolean"||typeof e.certificate_varies!=="boolean"||!Array.isArray(e.product_images)||e.product_images.length>8||e.product_images.some(u=>!publicUrl(u,{image:true}))||new Set(e.product_images).size!==e.product_images.length||o.identity_status==="exact_match"||o.synthetic===true||Object.hasOwn(e,'checkout_url')&&e.checkout_url!==null&&merchantCheckoutUrl(e.checkout_url,o.seller?.url,e.variant_id)!==e.checkout_url)fail();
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
module.exports={REFUSALS,LINK_REFUSALS,SOURCE,TTL,MAX_OFFERS,publicUrl,merchantCheckoutUrl,variantId,productId,merchantId,shopifyRequest,normalizeCatalog,validateShopifyEvidence,mergeResearch,claimsFromTitle,titleIdentity:identity,gradeClaim,currencyForView,nonCardMerchandise};
