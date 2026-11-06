"use strict";
const {catalogChatRequest}=require("./catalogChatRequest.cjs");

const OPERATION="external-candidate";
const SCHEMA="pokemon.external-listing-candidate.v1";
const usedListing=/^https:\/\/snkrdunk\.com\/apparels\/[0-9]{1,20}\/used\/[0-9]{1,20}(?![\s\S])/;
const fields=["schema","source","product_url","title","price_minor","currency","observed_at","fresh_until","availability","catalog_identity","grade_verification"];
const fail=code=>{throw Error(code);};

function exactQuery(text) {
  const q=catalogChatRequest(text)?.question;
  return q&&q.length<=200&&/^(Japanese|English) /u.test(q)?q:null;
}

function catalogSearchQuery(question, coordinatesOnly=false) {
  const tokens=question.split(" ");
  const language=tokens[0]==="Japanese"?"ja":"en";
  return [language,...(coordinatesOnly?tokens.slice(-2):tokens.slice(1))].join(" ");
}

function candidateRequest(text, urls) {
  if(urls.length!==1||!usedListing.test(urls[0])||!text.includes(urls[0]))return null;
  const catalog_query=exactQuery(text.replace(urls[0]," ").trim());
  return catalog_query?{catalog_query,product_url:urls[0]}:null;
}

function candidateScope(beta) {
  return beta?.readOnlyCrawl===true&&beta.externalCandidate===true;
}

function validateCandidate(value, expectedUrl, now=Date.now()) {
  const observed=Date.parse(value?.observed_at), expires=Date.parse(value?.fresh_until);
  if(!value||Object.keys(value).length!==fields.length||fields.some(k=>!Object.hasOwn(value,k))||
    value.schema!==SCHEMA||value.source!=="snkrdunk"||value.product_url!==expectedUrl||!usedListing.test(expectedUrl)||
    typeof value.title!=="string"||!value.title.trim()||value.title.length>2000||
    !Number.isSafeInteger(value.price_minor)||value.price_minor<0||typeof value.currency!=="string"||!/^[A-Z]{3}$/.test(value.currency)||
    typeof value.observed_at!=="string"||typeof value.fresh_until!=="string"||
    !Number.isFinite(observed)||!Number.isFinite(expires)||observed>now+5000||expires<=now||expires<=observed||expires-observed>300000||
    value.availability!=="available"||value.catalog_identity!=="unverified"||value.grade_verification!=="unverified")
    fail("invalid_commerce_response");
  return value;
}

async function checkCandidate(request,{beta,search,observe,signal}) {
  if(!candidateScope(beta))fail("read_only_scope");
  if(!request||Object.keys(request).length!==2||typeof request.product_url!=="string"||!usedListing.test(request.product_url)||
    typeof request.catalog_query!=="string"||exactQuery(request.catalog_query)!==request.catalog_query)
    fail("invalid_external_candidate_request");
  signal.throwIfAborted();
  // The search endpoint expects a language code. A second check of the
  // requested coordinates prevents an unknown alias or contradictory title
  // from creating a false "not indexed" result.
  for(const coordinatesOnly of [false,true]){
    const catalog=await search({q:catalogSearchQuery(request.catalog_query,coordinatesOnly),offset:0},signal);
    signal.throwIfAborted();
    if(catalog?.total!==0||!Array.isArray(catalog.cards)||catalog.cards.length!==0)fail("external_candidate_catalog_match");
  }
  const value=await observe({product_url:request.product_url});
  signal.throwIfAborted();
  return validateCandidate(value,request.product_url);
}
module.exports={OPERATION,candidateRequest,candidateScope,catalogSearchQuery,validateCandidate,checkCandidate};
