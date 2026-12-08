"use strict";
const {createHash}=require("node:crypto");
const PROJECT="pivota-prod", SERVICE="pot-beta-app";
const STATE_BUCKET="pivota-prod-pot-beta-state-388293626878";
const IMAGE_BUCKET="pivota-prod-pot-beta-media-388293626878";
const APP_HOST="pot-beta-app-388293626878.us-west1.run.app";
const CATALOG_URL="https://pokemon-commerce-index-beta-388293626878.us-west1.run.app";
const CATALOG_AUDIENCE="https://pokemon-commerce-index-beta-gpx4jyrubq-uw.a.run.app";
const COOKIE="pokemon_pot_beta_session", RETENTION_MS=30*86400000;
// Private-beta Buy&Ship quote previews are pinned to Buy&Ship's sandbox and to Pot's egress relay (product owner, 2026-11-21).
const BNS_SANDBOX_BASE_URL="https://u2p-api-uat.buyandship.ai";
const BNS_SANDBOX_RELAY_URL="https://pot-bns-egress-388293626878.us-west1.run.app";
const BNS_SANDBOX_KEYS=["BNS_PARTNER_BASE_URL","BNS_PARTNER_CLIENT_ID","BNS_PARTNER_CLIENT_SECRET","BNS_EGRESS_RELAY_URL"];
function betaScope(env=process.env,now=Date.now()){
  if(env.POKEMON_CREATOR_BETA_MODE!=="true")return null;
  const manualMercariHandoff=env.POKEMON_COMMERCE_BETA_CRAWL==="mercari_manual_readonly_v1";
  const bnsSandboxPreview=env.POKEMON_COMMERCE_BETA_CRAWL==="bns_sandbox_preview_v1";
  const bnsSandboxOrders=env.POT_BNS_SANDBOX_ORDERS_ENABLED==="true";
  if(env.POT_BNS_SANDBOX_ORDERS_ENABLED!==undefined&&!["true","false"].includes(env.POT_BNS_SANDBOX_ORDERS_ENABLED)||
    bnsSandboxOrders&&!bnsSandboxPreview||Object.hasOwn(env,"POT_BNS_REVIEW_SIGNING_KEY")&&
    (!bnsSandboxOrders||!(/^[0-9a-f]{64}$/i.test(env.POT_BNS_REVIEW_SIGNING_KEY))||Object.hasOwn(env,"POKEMON_COMMERCE_TOKEN")))
    throw Error("invalid_beta_configuration");
  const readOnlyCrawl=manualMercariHandoff||bnsSandboxPreview||["snkrdunk_readonly_v1","marketplaces_readonly_v1"].includes(env.POKEMON_COMMERCE_BETA_CRAWL);
  // The parent and the sidecar receive these keys; Next never does (runtime.cjs removes them, and Next is the only
  // process that holds the sidecar's POKEMON_COMMERCE_URL/TOKEN, so the two never appear together). When present they
  // must name the sandbox and Pot's relay exactly. The sidecar requires all of them to start the mode.
  if(bnsSandboxPreview&&(Object.hasOwn(env,"BNS_PARTNER_BASE_URL")&&env.BNS_PARTNER_BASE_URL!==BNS_SANDBOX_BASE_URL||
    Object.hasOwn(env,"BNS_EGRESS_RELAY_URL")&&env.BNS_EGRESS_RELAY_URL!==BNS_SANDBOX_RELAY_URL||
    BNS_SANDBOX_KEYS.some(k=>Object.hasOwn(env,k))&&["POKEMON_COMMERCE_URL","POKEMON_COMMERCE_TOKEN"].some(k=>Object.hasOwn(env,k))))
    throw Error("invalid_beta_configuration");
  const readOnlyEbay=env.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED==="true";
  const managed=readOnlyCrawl||readOnlyEbay;
  if(readOnlyEbay&&(readOnlyCrawl||env.EBAY_DELETION_STATE_GUARD_ENABLED!=="true"||
    !["true","false"].includes(env.POKEMON_CREATOR_STATE_MAINTENANCE)))throw Error("invalid_beta_configuration");
  if(env.POKEMON_SHOPIFY_CATALOG_ENABLED!==undefined&&!["true","false"].includes(env.POKEMON_SHOPIFY_CATALOG_ENABLED)||env.POKEMON_SHOPIFY_CATALOG_ENABLED==="true"&&!readOnlyCrawl)throw Error("invalid_beta_configuration");
  if(env.POKEMON_SHOPIFY_BUYING_ENABLED!==undefined&&!["true","false"].includes(env.POKEMON_SHOPIFY_BUYING_ENABLED)||env.POKEMON_SHOPIFY_BUYING_ENABLED==="true"&&(!readOnlyCrawl||env.POKEMON_SHOPIFY_CATALOG_ENABLED!=="true"))throw Error("invalid_beta_configuration");
  if(env.POKEMON_COMMERCE_BETA_CRAWL!==undefined&&!readOnlyCrawl)throw Error("invalid_beta_configuration");
  // PokeInvest sold-price reference (Next only): an exact flag, read-only crawl beta only, key only when on.
  if(env.POKEMON_POKEINVEST_ENABLED!==undefined&&!["true","false"].includes(env.POKEMON_POKEINVEST_ENABLED)||
    env.POKEMON_POKEINVEST_ENABLED==="true"&&!readOnlyCrawl||env.POKEMON_POKEINVEST_ENABLED!=="true"&&Object.hasOwn(env,"POKEINVEST_API_KEY"))throw Error("invalid_beta_configuration");
  const off=["POKEMON_CREATOR_TEST_MODE","POKEMON_CREATOR_SYNTHETIC_DEMO","POKEMON_CREATOR_MANUAL_RESEARCH","POKEMON_PHYSICAL_FIXTURE_ENABLED","POKEMON_COMMERCE_FIXTURE","POKEMON_COMMERCE_BNS_ENABLED","POKEMON_COMMERCE_PSA_ENABLED","POKEMON_COMMERCE_BNS_URL_PREVIEW"];
  const absent=["POKEMON_CREATOR_STATE_ENDPOINT","POKEMON_CREATOR_STATE_STARTED_AT","POKEMON_CREATOR_STATE_EXPIRES_AT","POKEMON_CREATOR_IMAGE_ENDPOINT","POKEMON_COMMERCE_URL","POKEMON_COMMERCE_TOKEN","POKEMON_COMMERCE_PUBLIC_LISTING_URLS","POKEMON_COMMERCE_PUBLIC_REQUEST_BUDGET","POKEMON_COMMERCE_EBAY_BROWSE_URLS","POKEMON_COMMERCE_BROWSER_RENDERER","POKEMON_COMMERCE_BROWSER_PROBE","PSA_API_TOKEN","BNS_PARTNER_BASE_URL","BNS_PARTNER_CLIENT_ID","BNS_PARTNER_CLIENT_SECRET","BNS_EGRESS_RELAY_URL","POKEMON_COMMERCE_QUOTE_DB"];
  if(env.K_SERVICE!==SERVICE||env.GOOGLE_CLOUD_PROJECT!==PROJECT||
    env.POKEMON_CREATOR_GOOGLE_ONLY!=="true"||env.POKEMON_CREATOR_STATE_DRIVER!=="gcs"||
    env.POKEMON_CREATOR_STATE_BUCKET!==STATE_BUCKET||env.POKEMON_CREATOR_STATE_NAMESPACE!=="beta-v1"||
    env.POKEMON_CREATOR_IMAGE_DRIVER!=="gcs"||env.POKEMON_CREATOR_IMAGE_BUCKET!==IMAGE_BUCKET||
    env.POKEMON_CREATOR_IMAGE_NAMESPACE!=="ui-20261013-full-ea57651c"||
    env.POKEMON_CREATOR_CATALOG_URL!==CATALOG_URL||env.POKEMON_CREATOR_CATALOG_AUDIENCE!==CATALOG_AUDIENCE||
    env.POKEMON_COMMERCE_MANAGED_SIDECAR!==String(managed)||
    env.POKEMON_COMMERCE_CRAWL_ENABLED!==String(readOnlyCrawl)||off.some(k=>env[k]!=="false")||
    absent.some(k=>Object.hasOwn(env,k)&&!(managed&&["POKEMON_COMMERCE_URL","POKEMON_COMMERCE_TOKEN"].includes(k))&&
      !(bnsSandboxPreview&&BNS_SANDBOX_KEYS.includes(k)))||
    managed&&((env.POKEMON_COMMERCE_URL!==undefined||env.POKEMON_COMMERCE_TOKEN!==undefined)&&
      (env.POKEMON_COMMERCE_URL!=="http://127.0.0.1:8766"||!/^[a-f0-9]{64}$/.test(env.POKEMON_COMMERCE_TOKEN||""))))
    throw Error("invalid_beta_configuration");
  return {project:PROJECT,service:SERVICE,bucket:STATE_BUCKET,namespace:"beta-v1",imageBucket:IMAGE_BUCKET,
    imageNamespace:env.POKEMON_CREATOR_IMAGE_NAMESPACE,retentionMs:RETENTION_MS,readOnlyCrawl,readOnlyEbay,
    ebayReadAvailable:readOnlyEbay&&env.POKEMON_CREATOR_STATE_MAINTENANCE==="false"&&
      Date.parse(env.POKEMON_COMMERCE_EBAY_READ_UNTIL)>now,
    marketReadPreview: env.POT_SHOPPER_CANDIDATE_MARKET_READS==="true" && env.POT_SHOPPER_CANDIDATE_ENABLED==="true" &&
      env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED==="true" && env.POKEMON_COMMERCE_BETA_CRAWL==="marketplaces_readonly_v1" &&
      /^pot-beta-app-shopprev-[0-9a-f]{12}$/.test(env.K_REVISION||"") && Date.parse(env.POT_SHOPPER_CANDIDATE_UNTIL)>now &&
      Date.parse(env.POT_SHOPPER_CANDIDATE_UNTIL)-now<=2*60*60_000,
    shopifyBuying:env.POKEMON_SHOPIFY_BUYING_ENABLED==="true",manualMercariHandoff,bnsSandboxPreview,bnsSandboxOrders,
    invitedSandboxOrders:bnsSandboxOrders && env.POT_BNS_INVITED_SANDBOX_ORDERS==="true",
    researchSources:readOnlyEbay?["ebay_us"]:(manualMercariHandoff||bnsSandboxPreview||env.POKEMON_COMMERCE_BETA_CRAWL==="marketplaces_readonly_v1")?["snkrdunk","mercari"]:["snkrdunk"]};
}
function principalSession(principal){
  if(typeof principal!=="string"||!/^[a-f0-9]{64}$/.test(principal))throw Error("beta_account_required");
  const b=createHash("sha256").update("pot-beta-session-v1:"+principal).digest().subarray(0,16);
  b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  const v=b.toString("hex");return [v.slice(0,8),v.slice(8,12),v.slice(12,16),v.slice(16,20),v.slice(20)].join("-");
}
function bindPrincipalHeaders(headers,principal){
  const session=principalSession(principal);
  delete headers["x-pot-beta-iap"];
  delete headers["x-pot-entry-principal"];
  headers["x-pot-beta-principal"]=principal;
  headers.cookie=COOKIE+"="+session;
}
module.exports={betaScope,principalSession,bindPrincipalHeaders,BNS_SANDBOX_BASE_URL,BNS_SANDBOX_RELAY_URL,PROJECT,SERVICE,STATE_BUCKET,IMAGE_BUCKET,APP_HOST,CATALOG_URL,CATALOG_AUDIENCE,COOKIE,RETENTION_MS};
