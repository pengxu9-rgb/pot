"use strict";
const {shopifyRequest,normalizeCatalog}=require('./shopifyCatalog.cjs');
const {speciesNames}=require('./shopperCatalogPrinting.cjs');
const {cardResearchQuery,englishMarketCoordinates}=require('./commerceChat.cjs');
const ENDPOINT="https://catalog.shopify.com/api/ucp/mcp",PROFILE="https://ucp.pivota.cc/.well-known/ucp-agent";
const fail=(code,extra={})=>{throw Object.assign(Error(code),{code,...extra});};
// Errors readCatalog has already logged, so the caller's logRefused doesn't log them again.
const loggedErrors=new WeakSet();
const logged=error=>{if(error&&(typeof error==='object'||typeof error==='function'))loggedErrors.add(error);return error;};
// Only an entire catalog species name (with its original mechanic) may be
// translated. A named trainer, owner or regional variant stays as printed.
function shopifyCardNames(name){
 if(typeof name!=='string')return [];
 const full=name.normalize('NFKC').trim().toLowerCase();
 const names=speciesNames();
 const lookup=word=>names.find(([,english,japanese])=>english.toLowerCase()===word||japanese===word);
 const whole=lookup(full);
 if(whole)return [whole[1],whole[2]];
 const match=full.match(/^(.+?)\s*(vmax|vstar|gx|ex|v)$/u);
 if(!match)return [];
 const pair=lookup(match[1].trimEnd()),suffix=match[2];
 if(!pair)return [];
 return [pair[1]+' '+suffix,pair[2]+suffix,pair[2]+' '+suffix];
}
// Seconds from a Retry-After header (delta form only), bounded; anything else is unknown.
function retryAfter(response){
 const value=response.headers?.get?.('retry-after');
 return typeof value==='string'&&/^[0-9]{1,6}$/.test(value.trim())?Math.min(3600,Math.max(1,Number(value.trim()))):null;
}
// One line per refused or failed catalog read: which tool, the HTTP status and Shopify's own wait, never bodies.
function logRefusal(tool,response,started,now){
 try{console.warn(JSON.stringify({kind:'shopify_catalog_read',tool,outcome:response.status===429?'rate_limited':'unavailable',
  http:Number.isInteger(response.status)?response.status:null,retry_after_s:retryAfter(response),
  rate_limit_headers:[...(response.headers?.keys?.()||[])].filter(k=>/ratelimit|rate-limit|retry/i.test(k)).sort().slice(0,8),
  duration_ms:Math.max(0,now()-started)}));}catch{}
}
// One line for every read readCatalog didn't log itself: a response Pot refuses (which check, as a fixed word), one
// that names no listing (not_found; not_in_response when Shopify returned the product without the chosen listing),
// a listing or product that changed, too many results, or an error Pot didn't expect (failed, internal). Before,
// only the first two were logged (review 2026-12-11, lastread1). Never ids, titles or bodies.
const {LINK_REFUSALS}=require('./shopifyCatalog.cjs');
const READ_REFUSALS=[...require('./shopifyCatalog.cjs').REFUSALS,'body_over_limit','body_not_json','body_shape','content_shape','response_contract'];
const READ_OUTCOMES={shopify_listing_changed:'listing_changed',shopify_product_changed:'product_changed',shopify_result_limit:'result_limit'};
function logRefused(tool,error,started,now){
 if(loggedErrors.has(error))return;
 const code=error?.code;
 const line=code==='shopify_listing_unavailable'?{outcome:'not_found',...(error.reason==='not_found'?{}:{reason:'not_in_response'})}:
  Object.hasOwn(READ_OUTCOMES,code)?{outcome:READ_OUTCOMES[code]}:
  code==='invalid_commerce_response'?{outcome:'refused',reason:READ_REFUSALS.includes(error.reason)?error.reason:'unknown'}:
  {outcome:'failed',reason:'internal'};
 try{console.warn(JSON.stringify({kind:'shopify_catalog_read',tool,...line,duration_ms:Math.max(0,now()-started)}));}catch{}
}
// A read that never got an answer: the request or its body failed, timed out, or the shopper's request was stopped.
// Before this, a failed read left only a 503 with no reason (review 2026-12-11, panel1). Fixed words, never the error.
function logFailure(tool,signal,c,started,now,otherwise='network'){
 const reason=signal?.aborted?'caller_aborted':c?.aborted?'timeout':otherwise==='empty_body'?'empty_body':'network';
 try{console.warn(JSON.stringify({kind:'shopify_catalog_read',tool,outcome:'failed',reason,duration_ms:Math.max(0,now()-started)}));}catch{}
}
// Shopify answered 200 with a JSON-RPC error or a tool error: only its numeric code, never its message or body.
function logProviderError(tool,result,started,now){
 const code=result?.error?.code;
 try{console.warn(JSON.stringify({kind:'shopify_catalog_read',tool,outcome:'provider_error',rpc_code:Number.isSafeInteger(code)?code:null,
  tool_error:!!result?.result?.isError,duration_ms:Math.max(0,now()-started)}));}catch{}
}
// A search that left malformed rows out: how many, by check, as fixed words. Never ids, titles or bodies.
function logSkipped(tool,counts,started,now){
 const skipped={};
 for(const [reason,count]of Object.entries(counts))if(READ_REFUSALS.includes(reason)&&Number.isSafeInteger(count)&&count>0)skipped[reason]=count;
 try{console.warn(JSON.stringify({kind:'shopify_catalog_read',tool,outcome:'rows_skipped',skipped,duration_ms:Math.max(0,now()-started)}));}catch{}
}
// Checkout links Shopify returned and Pot refused: how many, by check, as fixed words. Never a link, id or title. A
// refused link leaves its listing without a store checkout, which nothing said before (2026-12-24).
function logLinksRefused(tool,counts,started,now){
 const refused={};
 for(const [reason,count]of Object.entries(counts))if(LINK_REFUSALS.includes(reason)&&Number.isSafeInteger(count)&&count>0)refused[reason]=count;
 try{console.warn(JSON.stringify({kind:'shopify_catalog_read',tool,outcome:'checkout_links_refused',refused,duration_ms:Math.max(0,now()-started)}));}catch{}
}
function enabled(env=process.env){
 if(env.POKEMON_SHOPIFY_CATALOG_ENABLED===undefined||env.POKEMON_SHOPIFY_CATALOG_ENABLED==="false")return false;
 if(env.POKEMON_SHOPIFY_CATALOG_ENABLED!=="true")fail('invalid_shopify_configuration');
 const beta=require('./betaScope.cjs').betaScope(env);
 if(!beta?.readOnlyCrawl)fail('shopify_private_scope_required');
 return true;
}
async function readJson(response,signal){
 if(response.status===429)fail('shopify_rate_limited',{retryAfter:retryAfter(response)});
 if(!response.ok)fail('shopify_unavailable');
 const reader=response.body?.getReader();if(!reader)fail('shopify_unavailable');
 let length=0;const parts=[];
 try{for(;;){signal.throwIfAborted();const r=await reader.read();signal.throwIfAborted();if(r.done)break;length+=r.value.byteLength;if(length>2097152){void reader.cancel();fail('invalid_commerce_response',{reason:'body_over_limit'});}parts.push(r.value);}}
 finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{fail('invalid_commerce_response',{reason:'body_not_json'});}
}
async function readCatalog(catalog,{signal,fetchImpl=fetch,clock=Date.now}={}){
 const c=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(20000)]);
 const started=clock(),tool=catalog.id?'get_product':'search_catalog';
 // A shopper's request stopped before the read started is a failed read too, logged as such.
 try{c.throwIfAborted();}catch(error){logFailure(tool,signal,c,started,clock);throw logged(error);}
 catalog.context={address_country:'US',currency:'USD'};
 if(!catalog.id)catalog.filters={available:true,ships_to:{country:'US'}};
 // Documented keyless mode with our registered profile, not a sample profile,
 // token fallback, saved beauty catalog or merchant-URL fetch. One read only.
 let response,result;
 try{response=await fetchImpl(ENDPOINT,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal:c,headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:tool,arguments:{meta:{'ucp-agent':{profile:PROFILE}},catalog}}})});}
 catch(error){logFailure(tool,signal,c,started,clock);throw logged(error);}
 if(!response.ok)logRefusal(tool,response,started,clock);
 // Pot's own refusals are logged once elsewhere: a malformed body by the caller, an HTTP refusal above. Anything else
 // here (a body that stops, whatever its error code; a 200 with no body; a timeout) is a failed read, logged here
 // (review 2026-12-11, cardlog1: any string code used to count as Pot's own, so a reset socket logged nothing).
 try{result=await readJson(response,c);c.throwIfAborted();}
 catch(error){
  const own=error?.code==='invalid_commerce_response'||!response.ok&&(error?.code==='shopify_unavailable'||error?.code==='shopify_rate_limited');
  if(!own)logFailure(tool,signal,c,started,clock,response.ok&&!response.body?'empty_body':'network');
  // A malformed body is logged by the caller; an HTTP refusal was logged above.
  throw error?.code==='invalid_commerce_response'?error:logged(error);
 }
 // A JSON body that isn't an object (null, a number, a list) is malformed, not a crash with no reason logged.
 if(!result||typeof result!=='object'||Array.isArray(result))fail('invalid_commerce_response',{reason:'body_shape'});
 if(result.error||result.result?.isError){logProviderError(tool,result,started,clock);throw logged(Object.assign(Error('shopify_unavailable'),{code:'shopify_unavailable'}));}
 let sc=result.result?.structuredContent;
 if(!sc){try{const content=result.result?.content;if(!Array.isArray(content)||content.length!==1||content[0].type!=='text')fail('invalid_commerce_response');sc=JSON.parse(content[0].text);}catch{fail('invalid_commerce_response',{reason:'content_shape'});}}
 return sc;
}
async function query(p,{card,signal,fetchImpl=fetch,now=Date.now(),clock=Date.now}={}){
 shopifyRequest(p);
 if(card?.card_id!==p.card_id)fail('catalog_record_unavailable');
 const detail=p.shopify_request||null,product=p.shopify_product_request||null,grade=p.query.match(/\bPSA\s*(10|[1-9](?:\.5)?)\b/i)?.[1]||'';
 const english=card.language==='en'?englishMarketCoordinates(card):null;
 const query=english?[card.name,english.release,english.number,grade&&`PSA ${grade}`].filter(Boolean).join(' ').slice(0,240):cardResearchQuery(card,grade?`PSA ${grade}`:'');
 const catalog=detail?{id:detail.variant_id}:product?{id:product.product_id}:{query,pagination:{limit:20}};
 const started=clock(),tool=catalog.id?'get_product':'search_catalog';
 try{
  const sc=await readCatalog(catalog,{signal,fetchImpl,clock});
  let skipped=null,linksRefused=null;
  const value=normalizeCatalog(sc,card,{now,detail,product,cardNames:shopifyCardNames(card.name),onSkip:counts=>{skipped=counts;},onLinkRefused:counts=>{linksRefused=counts;}});
  try{require('./commerceContract.cjs').validateCommerceResponse('research',value);}
  catch(error){if(error&&typeof error==='object'&&!error.reason)error.reason='response_contract';throw error;}
  if(skipped)logSkipped(tool,skipped,started,clock);
  if(linksRefused)logLinksRefused(tool,linksRefused,started,clock);
  return value;
 }catch(error){logRefused(tool,error,started,clock);throw error;}
}
module.exports={enabled,query,readCatalog,logRefused,logSkipped,ENDPOINT,PROFILE,READ_REFUSALS};
