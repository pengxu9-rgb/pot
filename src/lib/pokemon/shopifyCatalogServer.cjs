"use strict";
const {shopifyRequest,normalizeCatalog}=require('./shopifyCatalog.cjs');
const fs=require('node:fs'),path=require('node:path');
let species;
function speciesNames(){
 if(species)return species;
 const relative='commerce-backend/pokemon_index/pokemon-species-names-en-ja-v1.json';
 // The source checkout contains both services. The composed private image
 // installs this reviewed commerce asset alongside the Next application.
 for(const root of [process.cwd(),path.dirname(process.cwd()),path.resolve(__dirname,'../../..')]){
  try{
   const data=JSON.parse(fs.readFileSync(path.join(root,relative),'utf8'));
   if(data.schema==='pot.pokemon-species-names.en-ja.v1'&&data.records?.length===1025){species=data.records;return species;}
  }catch(error){if(error.code!=='ENOENT')throw error;}
 }
 return [];
}
const ENDPOINT="https://catalog.shopify.com/api/ucp/mcp",PROFILE="https://ucp.pivota.cc/.well-known/ucp-agent";
const fail=(code,extra={})=>{throw Object.assign(Error(code),{code,...extra});};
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
 try{for(;;){signal.throwIfAborted();const r=await reader.read();signal.throwIfAborted();if(r.done)break;length+=r.value.byteLength;if(length>2097152){void reader.cancel();fail('invalid_commerce_response');}parts.push(r.value);}}
 finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{fail('invalid_commerce_response');}
}
async function readCatalog(catalog,{signal,fetchImpl=fetch,clock=Date.now}={}){
 const c=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(20000)]);c.throwIfAborted();
 catalog.context={address_country:'US',currency:'USD'};
 if(!catalog.id)catalog.filters={available:true,ships_to:{country:'US'}};
 // Documented keyless mode with our registered profile, not a sample profile,
 // token fallback, saved beauty catalog or merchant-URL fetch. One read only.
 const started=clock(),tool=catalog.id?'get_product':'search_catalog';
 const response=await fetchImpl(ENDPOINT,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal:c,headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:tool,arguments:{meta:{'ucp-agent':{profile:PROFILE}},catalog}}})});
 if(!response.ok)logRefusal(tool,response,started,clock);
 const result=await readJson(response,c);c.throwIfAborted();
 if(result.error||result.result?.isError)fail('shopify_unavailable');
 let sc=result.result?.structuredContent;
 if(!sc){try{const content=result.result?.content;if(!Array.isArray(content)||content.length!==1||content[0].type!=='text')fail('invalid_commerce_response');sc=JSON.parse(content[0].text);}catch{fail('invalid_commerce_response');}}
 return sc;
}
async function query(p,{card,signal,fetchImpl=fetch,now=Date.now(),clock=Date.now}={}){
 shopifyRequest(p);
 if(card?.card_id!==p.card_id)fail('catalog_record_unavailable');
 const detail=p.shopify_request||null,product=p.shopify_product_request||null,grade=p.query.match(/\bPSA\s*(10|[1-9](?:\.5)?)\b/i)?.[1]||'';
 const catalog=detail?{id:detail.variant_id}:product?{id:product.product_id}:{query:require('./commerceChat.cjs').cardResearchQuery(card,grade?`PSA ${grade}`:''),pagination:{limit:20}};
 const sc=await readCatalog(catalog,{signal,fetchImpl,clock});
 const value=normalizeCatalog(sc,card,{now,detail,product,cardNames:shopifyCardNames(card.name)});
 require('./commerceContract.cjs').validateCommerceResponse('research',value);
 return value;
}
module.exports={enabled,query,readCatalog,ENDPOINT,PROFILE};
