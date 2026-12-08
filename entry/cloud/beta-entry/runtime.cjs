"use strict";
const http=require("node:http"),https=require("node:https"),{randomBytes,createHash}=require("node:crypto");
const {createBetaRouteGuard,config}=require("./access.cjs");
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
// Pot is open: no sign-in. Each browser gets a random session cookie, and the shopper account is derived from it.
// Nothing the browser sends names an account directly; only this entry may call the app (Cloud Run IAM).
const SESSION="__Host-pot_session";
function browserSession(raw){
  if(typeof raw!=="string")return null;
  const found=raw.split(";").map(s=>s.trim()).filter(s=>s.startsWith(SESSION+"="));
  if(found.length!==1)return null;
  const value=found[0].slice(SESSION.length+1);
  return /^[A-Za-z0-9_-]{43}$/.test(value)?value:null;
}
const browserPrincipal=session=>createHash("sha256").update("pot-browser-account-v1:"+session).digest("hex");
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
function fail(res,status,error){if(res.headersSent){res.destroy();return;}res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify({error}));}
const server=http.createServer(async(req,res)=>{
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
  if(req.url==="/health"){res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(JSON.stringify({ok:true,mode:"open_browsing_beta",orders_enabled:false,payments_enabled:false,marketplace_enabled:false,bns_enabled:false,psa_enabled:false}));return;}
  const bodyLimit=shopperCandidate?candidateBodyLimit(req.method,req.url,orderUat,gradedCandidate,marketCandidate):262144;
  if(Number(req.headers["content-length"]||0)>bodyLimit){fail(res,413,"request_too_large");return;}
  const chunks=[];let size=0;
  try{for await(const b of req){size+=b.length;if(size>bodyLimit){fail(res,413,"request_too_large");return;}chunks.push(b);}}catch{fail(res,400,"request_unavailable");return;}
  const body=Buffer.concat(chunks);
  if(shopperCandidate&&req.method==="POST"&&!candidateBody(body,req.url,orderUat,gradedCandidate,marketCandidate)){fail(res,400,"request_unavailable");return;}
  let auth;try{auth=await identity();}catch{fail(res,503,"beta_unavailable");return;}
  let session=browserSession(req.headers.cookie),minted=null;
  if(!session)session=minted=randomBytes(32).toString("base64url");
  if(shopperCandidate&&Date.now()>=candidateExpiry){fail(res,404,"route_unavailable");return;}
  // No browser cookie, caller identity header or browser-supplied search surface crosses over: the app receives
  // only the account derived here from the session cookie.
  const headers={Authorization:"Bearer "+auth,Host:upstream.host,"Accept-Encoding":"identity","X-Pot-Entry-Principal":browserPrincipal(session)};
  if(invitedOrderSurface)headers["x-pot-invited-order-surface"]="regular";
  if(preview&&searchRoute)headers[SEARCH_SURFACE]="preview";
  else if(gradedCandidate&&(searchRoute||shopper))headers[SEARCH_SURFACE]="candidate-graded";
  else if(regular&&(searchRoute||shopper))headers[SEARCH_SURFACE]="regular";
  if(req.method==="POST")Object.assign(headers,{Origin:config.upstreamOrigin,"Content-Type":"application/json","X-Collector-Intent":"decision"});
  const target=https.request({hostname:upstream.hostname,path:req.url==="/"?SHOPPER:req.url,method:req.method,headers},reply=>{
    const output={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin","X-Frame-Options":"DENY"};
    for(const key of ["content-type","content-encoding","content-length","vary","retry-after"])if(reply.headers[key])output[key]=reply.headers[key];
    if(minted)output["Set-Cookie"]=SESSION+"="+minted+"; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax";
    if(reply.headers.location){const value=reply.headers.location;if(value.startsWith("/")&&!value.startsWith("//"))output.Location=value;else{reply.resume();fail(res,502,"beta_unavailable");return;}}
    res.writeHead(reply.statusCode,output);reply.pipe(res);reply.on("error",()=>fail(res,502,"beta_unavailable"));
  });
  const timer=setTimeout(()=>{target.destroy();fail(res,504,"beta_timeout");},55000);
  res.once("close",()=>{clearTimeout(timer);if(!res.writableEnded)target.destroy();});
  target.on("error",()=>{clearTimeout(timer);fail(res,502,"beta_unavailable");});target.end(body);
});
server.headersTimeout=10000;server.requestTimeout=60000;server.listen(Number(process.env.PORT||8080),"0.0.0.0",()=>process.stdout.write("pot_beta_entry_ready\n"));
process.on("SIGTERM",()=>{server.close();setTimeout(()=>process.exit(0),1500).unref();});
