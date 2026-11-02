"use strict";
const {shopifyRequest,normalizeCatalog}=require('./shopifyCatalog.cjs');
const ENDPOINT="https://catalog.shopify.com/api/ucp/mcp",PROFILE="https://ucp.pivota.cc/.well-known/ucp-agent";
const fail=code=>{throw Object.assign(Error(code),{code});};
function enabled(env=process.env){
 if(env.POKEMON_SHOPIFY_CATALOG_ENABLED===undefined||env.POKEMON_SHOPIFY_CATALOG_ENABLED==="false")return false;
 if(env.POKEMON_SHOPIFY_CATALOG_ENABLED!=="true")fail('invalid_shopify_configuration');
 const beta=require('./betaScope.cjs').betaScope(env);
 if(!beta?.readOnlyCrawl)fail('shopify_private_scope_required');
 return true;
}
async function readJson(response,signal){
 if(response.status===429)fail('shopify_rate_limited');
 if(!response.ok)fail('shopify_unavailable');
 const reader=response.body?.getReader();if(!reader)fail('shopify_unavailable');
 let length=0;const parts=[];
 try{for(;;){signal.throwIfAborted();const r=await reader.read();signal.throwIfAborted();if(r.done)break;length+=r.value.byteLength;if(length>2097152){void reader.cancel();fail('invalid_commerce_response');}parts.push(r.value);}}
 finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{fail('invalid_commerce_response');}
}
async function query(p,{card,signal,fetchImpl=fetch,now=Date.now()}={}){
 shopifyRequest(p);
 if(card?.card_id!==p.card_id)fail('catalog_record_unavailable');
 const c=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(20000)]);c.throwIfAborted();
 const detail=p.shopify_request||null,product=p.shopify_product_request||null,grade=p.query.match(/\bPSA\s*(10|[1-9](?:\.5)?)\b/i)?.[1]||'';
 const catalog=detail?{id:detail.variant_id}:product?{id:product.product_id}:{query:require('./commerceChat.cjs').cardResearchQuery(card,grade?`PSA ${grade}`:''),pagination:{limit:20}};
 catalog.context={address_country:'US',currency:'USD'};
 if(!detail&&!product)catalog.filters={available:true,ships_to:{country:'US'}};
 // Documented keyless mode with our registered profile, not a sample profile,
 // token fallback, saved beauty catalog or merchant-URL fetch. One read only.
 const response=await fetchImpl(ENDPOINT,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal:c,headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:detail||product?'get_product':'search_catalog',arguments:{meta:{'ucp-agent':{profile:PROFILE}},catalog}}})});
 const result=await readJson(response,c);c.throwIfAborted();
 if(result.error||result.result?.isError)fail('shopify_unavailable');
 let sc=result.result?.structuredContent;
 if(!sc){try{const content=result.result?.content;if(!Array.isArray(content)||content.length!==1||content[0].type!=='text')fail('invalid_commerce_response');sc=JSON.parse(content[0].text);}catch{fail('invalid_commerce_response');}}
 const value=normalizeCatalog(sc,card,{now,detail,product});
 require('./commerceContract.cjs').validateCommerceResponse('research',value);
 return value;
}
module.exports={enabled,query,ENDPOINT,PROFILE};
