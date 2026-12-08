"use strict";
const http=require("node:http"),https=require("node:https"),{randomBytes,randomInt,createHash,createHmac,timingSafeEqual}=require("node:crypto");
const zlib=require("node:zlib"),{pipeline}=require("node:stream");
const {createBetaRouteGuard,config}=require("./access.cjs");
const {pagePathAllowed}=require("../page-path.cjs");
const {ENTRY_HOST,APP_HOST,UAT_ENTRY_HOST,UAT_APP_HOST,marketCandidateEnabled,gradedCandidateEnabled,candidateBodyLimit,candidateWindow,candidateRequest,candidateBody}=require("../shopper-candidate.cjs");
if(process.env.K_SERVICE!=="pot-beta"||process.env.GOOGLE_CLOUD_PROJECT!=="pivota-prod")throw Error("invalid_beta_configuration");
const SEARCH_PAGE="/creator/pokemon-collector/ebay";
const SEARCH_API="/api/creator-agent/pokemon-collector/ebay-invite-offers";
const SHOPPER="/creator/pokemon-collector/shopper";
const SEARCH_SURFACE="x-pot-ebay-search-surface";
const flag=process.env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED;
if(flag!==undefined&&flag!=="false"&&flag!=="true")throw Error("invalid_ebay_invite_preview_configuration");
const preview=flag==="true";
const regularOrigin="https://pot.pivota.cc";
const regularHost=new URL(regularOrigin).host;
const regionalOrigin="https://pot-beta-388293626878.us-west1.run.app";
const appOrigin="https://pot-beta-app-388293626878.us-west1.run.app";
const retainedUpstream=config.publicOrigin===regularOrigin&&config.upstream===appOrigin&&
 config.upstreamAudience==="https://pot-beta-app-gpx4jyrubq-uw.a.run.app"&&config.upstreamOrigin==="http://127.0.0.1:9015";
const candidateExpiry=candidateWindow(process.env,"pot-beta");
const shopperCandidate=candidateExpiry!==null;
const marketCandidate=marketCandidateEnabled(process.env);
const gradedCandidate=gradedCandidateEnabled(process.env);
const orderUat=process.env.POT_BNS_SANDBOX_ORDERS_ENABLED==="true";
const invitedOrders=process.env.POT_BNS_INVITED_SANDBOX_ORDERS==="true";
if(invitedOrders&&!retainedUpstream)throw Error("invalid_invited_sandbox_configuration");
const candidateHost=orderUat?UAT_ENTRY_HOST:ENTRY_HOST;
const regularSearch=!preview&&!shopperCandidate&&retainedUpstream&&process.env.POT_EBAY_SEARCH_ENABLED==="true";
const retainedOrigins=Array.isArray(config.alternatePublicOrigins)&&config.alternatePublicOrigins.length===1&&
 config.alternatePublicOrigins[0]===regionalOrigin;
if(preview&&(!retainedUpstream||!retainedOrigins))throw Error("invalid_ebay_invite_preview_configuration");
if(shopperCandidate&&(preview||!retainedUpstream||!retainedOrigins))throw Error("invalid_shopper_candidate_configuration");
// Email sign-in (2026-12-08). A shopper signs in with a 6-digit code sent to their email; the account is derived
// from the address, which is never stored. The signed-in session is an HMAC-signed cookie; only this entry may call the
// app (Cloud Run IAM), and the app receives only the derived account.
const SESSION="__Host-pot_session",CHALLENGE="__Host-pot_challenge",SESSION_SECONDS=30*86400,CHALLENGE_SECONDS=600;
const sessionKey=Buffer.from(process.env.POT_SESSION_KEY||"","base64url");
const resendKey=process.env.RESEND_API_KEY||"";
const signInFrom=process.env.POT_SIGN_IN_FROM||"";
if(sessionKey.length<32||!/^\S{8,}$/.test(resendKey)||!/^[^<>\r\n"]{1,64} <[a-z0-9._-]+@pivota\.cc>$/.test(signInFrom))
  throw Error("invalid_sign_in_configuration");
const mac=text=>createHmac("sha256",sessionKey).update(text).digest("base64url");
const same=(a,b)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const seconds=()=>Math.floor(Date.now()/1000);
function cookieValue(raw,name){
  if(typeof raw!=="string")return null;
  const found=raw.split(";").map(s=>s.trim()).filter(s=>s.startsWith(name+"="));
  return found.length===1?found[0].slice(name.length+1):null;
}
function signedAccount(raw){
  const m=/^v1\.([a-f0-9]{64})\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(cookieValue(raw,SESSION)||"");
  if(!m||Number(m[2])<=seconds()||!same(m[3],mac("pot-session-v1|"+m[1]+"|"+m[2])))return null;
  return m[1];
}
const cookie=(name,value,maxAge)=>name+"="+value+"; Path=/; Max-Age="+maxAge+"; Secure; HttpOnly; SameSite=Lax";
function sessionCookie(account){const exp=seconds()+SESSION_SECONDS;return cookie(SESSION,"v1."+account+"."+exp+"."+mac("pot-session-v1|"+account+"|"+exp),SESSION_SECONDS);}
const emailAccount=email=>createHash("sha256").update("pot-email-account-v1:"+email).digest("hex");
function normalEmail(value){
  if(typeof value!=="string")return null;
  const email=value.trim().toLowerCase();
  return email.length<=254&&/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)?email:null;
}
// Fixed-window limits kept in memory per instance (pot-beta runs at most two). Google's front end appends
// "<client>, <front-end hop>" to X-Forwarded-For, so the client is the second-to-last entry (checked live 12-08:
// the last entry was the same for two different clients); anything earlier is client-supplied.
function limiter(rules){
  const hits=new Map();
  return key=>{
    const t=Date.now();
    if(hits.size>50000)for(const [k,v] of hits)if(v.until<=t)hits.delete(k);
    const rows=rules.map(rule=>{const id=rule.name+"|"+key;let row=hits.get(id);if(!row||row.until<=t){row={until:t+rule.ms,count:0};hits.set(id,row);}return [rule,row];});
    for(const [rule,row] of rows)if(row.count>=rule.max)return Math.max(1,Math.ceil((row.until-t)/1000));
    for(const [,row] of rows)row.count++;
    return 0;
  };
}
const MINUTE=60000,DAY=86400000;
const ipPosts=limiter([{name:"minute",ms:MINUTE,max:60},{name:"day",ms:DAY,max:2000}]);
const ipCodes=limiter([{name:"ten",ms:10*MINUTE,max:5},{name:"day",ms:DAY,max:20}]);
const accountCodes=limiter([{name:"ten",ms:10*MINUTE,max:3},{name:"day",ms:DAY,max:10}]);
const ipChecks=limiter([{name:"ten",ms:10*MINUTE,max:10},{name:"day",ms:DAY,max:100}]);
const codeChecks=limiter([{name:"challenge",ms:CHALLENGE_SECONDS*1000,max:5}]);
function clientIp(req){
  const chain=String(req.headers["x-forwarded-for"]||"").split(",").map(s=>s.trim()).filter(Boolean);
  return (chain.length>=2?chain.at(-2):chain[0])||req.socket?.remoteAddress||"unknown";
}
function limited(res,retry){if(res.headersSent){res.destroy();return;}res.writeHead(429,{"Content-Type":"application/json","Cache-Control":"no-store","Retry-After":String(retry)});res.end(JSON.stringify({error:"rate_limited"}));}
async function sendCode(email,code){
  const response=await fetch(new URL("https://api.resend.com/emails"),{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
    headers:{Authorization:"Bearer "+resendKey,"Content-Type":"application/json"},
    body:JSON.stringify({from:signInFrom,to:[email],subject:"Your Pot sign-in code: "+code,
      text:"Your Pot sign-in code is "+code+".\n\nIt expires in 10 minutes. If you didn't ask for it, you can ignore this email.",
      html:'<div style="font-family:Inter,Arial,sans-serif;color:#14120a"><p>Your Pot sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">'+code+'</p><p>It expires in 10 minutes. If you didn\'t ask for it, you can ignore this email.</p></div>'})});
  if(!response.ok)throw Error("email_unavailable");
}
const AUTH=new Set(["/auth/email/start","/auth/email/verify","/auth/sign-out"]);
function signInPage(signOut){
  const nonce=randomBytes(16).toString("base64");
  const title=signOut?"Sign out of Pot":"Sign in to Pot";
  const body=signOut
    ?'<p class="lead">You can sign back in any time with your email.</p><button id="out" type="button">Sign out</button><p id="msg" role="status"></p>'
    :'<p class="lead">Enter your email and we\'ll send you a 6-digit code.</p>'+
     '<form id="start"><label for="email">Email</label><input id="email" type="email" autocomplete="email" inputmode="email" required maxlength="254"><button type="submit">Send code</button></form>'+
     '<form id="verify" hidden><label for="code">6-digit code</label><input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><button type="submit">Sign in</button><button id="again" class="link" type="button">Use a different email</button></form>'+
     '<p id="msg" role="status"></p>';
  const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title>'+
    '<style nonce="'+nonce+'">*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0d10;color:#f2f3f5;font:16px/1.5 Inter,system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;padding:24px}'+
    'main{width:100%;max-width:380px;background:#15171c;border:1px solid #2a2e37;border-radius:16px;padding:28px 24px}'+
    '.mark{width:36px;height:36px;border-radius:9px;background:#f5c451;color:#14120a;font-weight:800;display:grid;place-items:center;font-size:18px;margin-bottom:18px}'+
    'h1{font-size:22px;margin:0 0 6px}.lead{color:#9ba1ad;margin:0 0 20px}label{display:block;font-size:14px;color:#9ba1ad;margin-bottom:6px}'+
    'input{width:100%;padding:12px 14px;border-radius:10px;border:1px solid #3a3f4a;background:#121418;color:#f2f3f5;font:inherit;margin-bottom:14px}'+
    'input:focus,button:focus-visible{outline:2px solid #ffe08a;outline-offset:2px}'+
    'button{width:100%;padding:12px 14px;border:0;border-radius:10px;background:#f5c451;color:#14120a;font:inherit;font-weight:700;cursor:pointer}'+
    'button:hover{background:#ffd36e}button:disabled{opacity:.6;cursor:default}.link{background:none;color:#9ba1ad;font-weight:500;margin-top:10px}.link:hover{background:none;color:#f2f3f5}'+
    '#msg{min-height:24px;margin:14px 0 0;color:#9ba1ad;font-size:14px}#msg.error{color:#f28b7d}</style></head><body><main><div class="mark" aria-hidden="true">P</div><h1>'+title+'</h1>'+body+'</main>'+
    '<script nonce="'+nonce+'">(()=>{const $=id=>document.getElementById(id),msg=$("msg");'+
    'const say=(t,bad)=>{msg.textContent=t;msg.className=bad?"error":"";};'+
    'const post=async(path,data)=>{const r=await fetch(path,{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json","x-collector-intent":"decision"},body:JSON.stringify(data)});let j={};try{j=await r.json();}catch{}return{ok:r.ok,status:r.status,error:j.error};};'+
    'const words={rate_limited:"Too many tries. Wait a few minutes and try again.",invalid_email:"Enter a valid email address.",email_unavailable:"We couldn\'t send the email. Try again shortly.",sign_in_code_invalid:"That code isn\'t right. Check the email and try again.",sign_in_code_expired:"That code expired. Send a new one."};'+
    'const wrong=r=>say(words[r.error]||"Something went wrong. Try again.",true);'+
    'if($("out")){$("out").onclick=async()=>{$("out").disabled=true;const r=await post("/auth/sign-out",{});if(r.ok){say("Signed out.");location.replace("/");}else{$("out").disabled=false;wrong(r);}};return;}'+
    '$("start").onsubmit=async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;say("Sending…");const r=await post("/auth/email/start",{email:$("email").value});b.disabled=false;'+
    'if(r.ok){$("start").hidden=true;$("verify").hidden=false;$("code").focus();say("We sent a code to "+$("email").value.trim()+".");}else wrong(r);};'+
    '$("verify").onsubmit=async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;say("Checking…");const r=await post("/auth/email/verify",{code:$("code").value.trim()});'+
    'if(r.ok){say("Signed in.");location.reload();}else{b.disabled=false;wrong(r);}};'+
    '$("again").onclick=()=>{$("verify").hidden=true;$("start").hidden=false;$("code").value="";say("");$("email").focus();};})();</script></body></html>';
  return {html,csp:"default-src 'none'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"};
}
function page(res,status,{html,csp},headers={}){
  res.writeHead(status,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":csp,"X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin","X-Frame-Options":"DENY",...headers});
  res.end(html);
}
function json(res,status,value,headers={}){res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...headers});res.end(JSON.stringify(value));}
let publicOrigin=config.publicOrigin;
let appUpstream=config.upstream;
if(preview){
 publicOrigin="https://ebay-invite-preview---pot-beta-388293626878.us-west1.run.app";
 appUpstream="https://ebay-invite-preview---pot-beta-app-388293626878.us-west1.run.app";
}else if(shopperCandidate){
 publicOrigin="https://"+candidateHost;
 appUpstream="https://"+(orderUat?UAT_APP_HOST:APP_HOST);
}
const routeAllowed=preview||shopperCandidate?createBetaRouteGuard({...config,publicOrigin,alternatePublicOrigins:[]}):createBetaRouteGuard();
const upstream=new URL(appUpstream);
const authOrigins=new Map([publicOrigin,...(preview||shopperCandidate?[]:config.alternatePublicOrigins)].map(origin=>[new URL(origin).host,origin]));
async function authRoute(req,res,pathname){
  const origin=authOrigins.get(req.headers.host);
  if(!origin||req.url!==pathname){fail(res,404,"route_unavailable");return;}
  if(req.method==="GET"&&pathname==="/auth/sign-out"){page(res,200,signInPage(true));return;}
  if(req.method!=="POST"||req.headers.origin!==origin||req.headers["x-collector-intent"]!=="decision"||
     !/^application\/json(?:;|$)/i.test(req.headers["content-type"]||"")){fail(res,404,"route_unavailable");return;}
  if(Number(req.headers["content-length"]||0)>1024){fail(res,413,"request_too_large");return;}
  const chunks=[];let size=0;
  try{for await(const b of req){size+=b.length;if(size>1024){fail(res,413,"request_too_large");return;}chunks.push(b);}}catch{fail(res,400,"request_unavailable");return;}
  let data;try{data=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{data=null;}
  if(!data||typeof data!=="object"||Array.isArray(data)){fail(res,400,"request_unavailable");return;}
  if(pathname==="/auth/sign-out"){json(res,200,{signed_out:true},{"Set-Cookie":[cookie(SESSION,"",0),cookie(CHALLENGE,"",0)]});return;}
  if(pathname==="/auth/email/start"){
    const email=normalEmail(data.email);
    if(!email){fail(res,400,"invalid_email");return;}
    const account=emailAccount(email);
    const retry=ipCodes(clientIp(req))||accountCodes(account);
    if(retry){limited(res,retry);return;}
    const code=String(randomInt(0,1000000)).padStart(6,"0"),nonce=randomBytes(12).toString("base64url"),exp=seconds()+CHALLENGE_SECONDS;
    try{await sendCode(email,code);}catch{fail(res,502,"email_unavailable");return;}
    json(res,200,{sent:true},{"Set-Cookie":cookie(CHALLENGE,"v1."+account+"."+exp+"."+nonce+"."+mac("pot-challenge-v1|"+account+"|"+exp+"|"+nonce+"|"+code),CHALLENGE_SECONDS)});
    return;
  }
  const code=typeof data.code==="string"?data.code.trim():"";
  if(!/^\d{6}$/.test(code)){fail(res,400,"sign_in_code_invalid");return;}
  const retry=ipChecks(clientIp(req));
  if(retry){limited(res,retry);return;}
  const m=/^v1\.([a-f0-9]{64})\.(\d{10})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(cookieValue(req.headers.cookie,CHALLENGE)||"");
  if(!m||Number(m[2])<=seconds()){fail(res,401,"sign_in_code_expired");return;}
  const tries=codeChecks(m[3]);
  if(tries){limited(res,tries);return;}
  if(!same(m[4],mac("pot-challenge-v1|"+m[1]+"|"+m[2]+"|"+m[3]+"|"+code))){fail(res,401,"sign_in_code_invalid");return;}
  json(res,200,{signed_in:true},{"Set-Cookie":[sessionCookie(m[1]),cookie(CHALLENGE,"",0)]});
}
const previewRoute=req=>{
 if(req.method==="POST")return req.url===SEARCH_API;
 if(req.method!=="GET")return false;
 if(req.url===SEARCH_PAGE||req.url==="/health")return true;
 return req.url.startsWith("/_next/static/")&&!req.url.includes("?")&&
   require("../asset-path.cjs").staticAssetAllowed(req.url);
};
let token,until=0,inFlight;
async function identity(){
  if(token&&Date.now()<until)return token;
  if(!inFlight)inFlight=(async()=>{
    const u=new URL("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity");u.searchParams.set("audience",config.upstreamAudience);
    const response=await fetch(u,{headers:{"Metadata-Flavor":"Google"},signal:AbortSignal.timeout(5000),redirect:"error"});
    if(!response.ok)throw Error("beta_unavailable");
    const raw=await response.text(),parts=raw.split(".");if(parts.length!==3)throw Error("beta_unavailable");
    const claims=JSON.parse(Buffer.from(parts[1],"base64url").toString());
    if(claims.aud!==config.upstreamAudience||!Number.isFinite(claims.exp)||claims.exp*1000<Date.now()+120000)throw Error("beta_unavailable");
    token=raw;until=claims.exp*1000-120000;return token;
  })().finally(()=>{inFlight=null;});return inFlight;
}
// Next's build files under /_next/static/ sit at paths that carry the build id or a content hash, so a path's bytes never
// change. A signed-in browser may keep them for a year ("private": no shared cache). Only an exact build-file path (no
// query, no escapes, no dot segments, no doubled slashes) that the app answered 200 and marked immutable itself qualifies;
// every other reply, HTML and API included, stays "private, no-store" and uncompressed as before.
const IMMUTABLE_ASSET=/^\/_next\/static\/(?:[A-Za-z0-9_\[\]-]+\/)+[A-Za-z0-9_\[\]-][A-Za-z0-9_.\[\]-]*\.(?:js|css|woff2?|ttf|otf|svg|png|jpe?g|gif|webp|avif|ico)$/;
const COMPRESSIBLE=/^(?:text\/(?:javascript|css)|application\/(?:javascript|json)|image\/svg\+xml|font\/(?:ttf|otf))\s*(?:;|$)/i;
const immutableAsset=(req,reply)=>req.method==="GET"&&typeof req.url==="string"&&IMMUTABLE_ASSET.test(req.url)&&
  reply.statusCode===200&&String(reply.headers["cache-control"]||"").split(",").some(s=>s.trim().toLowerCase()==="immutable");
function assetEncoding(accept){
  const weight=new Map();
  for(const part of (typeof accept==="string"?accept:"").toLowerCase().split(",")){
    const [name,...params]=part.split(";").map(s=>s.trim());
    if(!name)continue;
    const q=params.find(s=>/^q=/.test(s));
    weight.set(name,q===undefined?1:/^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(q)?Number(q.slice(2)):0);
  }
  const allowed=name=>(weight.get(name)??weight.get("*")??0)>0;
  return allowed("br")?"br":allowed("gzip")?"gzip":null;
}
function sendAsset(req,res,reply,output){
  output["Cache-Control"]="private, max-age=31536000, immutable";
  const vary=(output.vary||"").split(",").map(s=>s.trim()).filter(Boolean);
  if(!vary.some(s=>s.toLowerCase()==="accept-encoding"))vary.push("Accept-Encoding");
  output.vary=vary.join(", ");
  const encoding=!reply.headers["content-encoding"]&&COMPRESSIBLE.test(reply.headers["content-type"]||"")?assetEncoding(req.headers["accept-encoding"]):null;
  if(!encoding){res.writeHead(reply.statusCode,output);reply.pipe(res);reply.on("error",()=>fail(res,502,"beta_unavailable"));return;}
  const size=Number(reply.headers["content-length"]);
  const encoder=encoding==="br"?zlib.createBrotliCompress({params:{[zlib.constants.BROTLI_PARAM_QUALITY]:5,
    [zlib.constants.BROTLI_PARAM_MODE]:zlib.constants.BROTLI_MODE_TEXT,...(Number.isSafeInteger(size)&&size>0&&{[zlib.constants.BROTLI_PARAM_SIZE_HINT]:size})}}):
    zlib.createGzip({level:6});
  delete output["content-length"];
  output["content-encoding"]=encoding;
  res.writeHead(reply.statusCode,output);
  pipeline(reply,encoder,res,error=>{if(error)res.destroy();});
}
function fail(res,status,error){if(res.headersSent){res.destroy();return;}res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify({error}));}
const server=http.createServer(async(req,res)=>{
  if(req.method==="POST"){const retry=ipPosts(clientIp(req));if(retry){limited(res,retry);return;}}
  let authPath=null;try{authPath=new URL(req.url,regularOrigin).pathname;}catch{}
  if(authPath&&AUTH.has(authPath)){await authRoute(req,res,authPath);return;}
  if(!routeAllowed(req)||(preview&&!previewRoute(req))||
     (shopperCandidate&&!candidateRequest(req,candidateHost,candidateExpiry,Date.now(),gradedCandidate,marketCandidate))){fail(res,404,"route_unavailable");return;}
  const pathname=new URL(req.url,regularOrigin).pathname;
  const invitedOrderSurface=invitedOrders&&req.headers.host===regularHost;
  if(!shopperCandidate&&!invitedOrderSurface&&/^\/api\/creator-agent\/pokemon-collector\/commerce\/sandbox-order(?:-status)?$/.test(pathname)){
    fail(res,404,"route_unavailable");return;
  }
  if(pathname==="/api/creator-agent/pokemon-collector/commerce/quote-preview"&&!invitedOrderSurface){fail(res,404,"route_unavailable");return;}
  const searchRoute=pathname===SEARCH_PAGE||pathname===SEARCH_API;
  const regular=regularSearch&&req.headers.host===regularHost;
  const exactSearch=(req.method==="GET"&&req.url===SEARCH_PAGE)||(req.method==="POST"&&req.url===SEARCH_API);
  if(searchRoute&&(!exactSearch||(!preview&&!regular&&!(gradedCandidate&&req.method==="POST"&&req.url===SEARCH_API)))){fail(res,404,"route_unavailable");return;}
  const shopper=req.method==="GET"&&(req.url==="/"||req.url===SHOPPER||req.url.startsWith(SHOPPER+"?"));
  if(req.url==="/health"){res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(JSON.stringify({ok:true,mode:"email_sign_in_beta",orders_enabled:false,payments_enabled:false,marketplace_enabled:false,bns_enabled:false,psa_enabled:false}));return;}
  const account=signedAccount(req.headers.cookie);
  if(!account){
    if(req.method==="GET"&&(req.url==="/"||pagePathAllowed(pathname))){page(res,200,signInPage(false));return;}
    fail(res,401,"beta_sign_in_required");return;
  }
  const bodyLimit=shopperCandidate?candidateBodyLimit(req.method,req.url,orderUat,gradedCandidate,marketCandidate):262144;
  if(Number(req.headers["content-length"]||0)>bodyLimit){fail(res,413,"request_too_large");return;}
  const chunks=[];let size=0;
  try{for await(const b of req){size+=b.length;if(size>bodyLimit){fail(res,413,"request_too_large");return;}chunks.push(b);}}catch{fail(res,400,"request_unavailable");return;}
  const body=Buffer.concat(chunks);
  if(shopperCandidate&&req.method==="POST"&&!candidateBody(body,req.url,orderUat,gradedCandidate,marketCandidate)){fail(res,400,"request_unavailable");return;}
  let auth;try{auth=await identity();}catch{fail(res,503,"beta_unavailable");return;}
  if(shopperCandidate&&Date.now()>=candidateExpiry){fail(res,404,"route_unavailable");return;}
  // No browser cookie, caller identity header or browser-supplied search surface crosses over: the app receives
  // only the account from the signed session.
  const headers={Authorization:"Bearer "+auth,Host:upstream.host,"Accept-Encoding":"identity","X-Pot-Entry-Principal":account};
  if(invitedOrderSurface)headers["x-pot-invited-order-surface"]="regular";
  if(preview&&searchRoute)headers[SEARCH_SURFACE]="preview";
  else if(gradedCandidate&&(searchRoute||shopper))headers[SEARCH_SURFACE]="candidate-graded";
  else if(regular&&(searchRoute||shopper))headers[SEARCH_SURFACE]="regular";
  if(req.method==="POST")Object.assign(headers,{Origin:config.upstreamOrigin,"Content-Type":"application/json","X-Collector-Intent":"decision"});
  const target=https.request({hostname:upstream.hostname,path:req.url==="/"?SHOPPER:req.url,method:req.method,headers},reply=>{
    const output={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin","X-Frame-Options":"DENY"};
    for(const key of ["content-type","content-encoding","content-length","vary","retry-after"])if(reply.headers[key])output[key]=reply.headers[key];
    if(reply.headers.location){const value=reply.headers.location;if(value.startsWith("/")&&!value.startsWith("//"))output.Location=value;else{reply.resume();fail(res,502,"beta_unavailable");return;}}
    if(immutableAsset(req,reply)){sendAsset(req,res,reply,output);return;}
    res.writeHead(reply.statusCode,output);reply.pipe(res);reply.on("error",()=>fail(res,502,"beta_unavailable"));
  });
  const timer=setTimeout(()=>{target.destroy();fail(res,504,"beta_timeout");},55000);
  res.once("close",()=>{clearTimeout(timer);if(!res.writableEnded)target.destroy();});
  target.on("error",()=>{clearTimeout(timer);fail(res,502,"beta_unavailable");});target.end(body);
});
server.headersTimeout=10000;server.requestTimeout=60000;server.listen(Number(process.env.PORT||8080),"0.0.0.0",()=>process.stdout.write("pot_beta_entry_ready\n"));
process.on("SIGTERM",()=>{server.close();setTimeout(()=>process.exit(0),1500).unref();});
