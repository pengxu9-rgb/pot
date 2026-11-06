'use strict';

const {betaScope}=require('./betaScope.cjs');
const {cloudTestScope}=require('./cloudTestScope.cjs');
const {
  createVertexInterpreter,createMetadataAccessToken,DEFAULT_MODEL,DEFAULT_LOCATION,
}=require('./geminiVertex.cjs');

const MODEL_CALL_LIMIT=20;
const MODEL_TIMEOUT_MS=2500;
const MODEL_MIN_WINDOW_MS=250;
const CATALOG_RESERVE_MS=31500;
const RESPONSE_SCHEMA={
  type:'OBJECT',
  required:['intent','question'],
  properties:{
    intent:{type:'STRING',enum:['catalog_search','unchanged']},
    question:{type:'STRING'},
  },
};
const SYSTEM_INSTRUCTION='Classify a private Pokémon catalog request. When it asks to see or recommend cards, return intent catalog_search and copy the complete card phrase, including language and the word cards, verbatim from the current message. Omit only the command and trailing politeness such as please or for me. Otherwise return intent unchanged and an empty question. Output only the requested JSON. Never add facts, invent a card, or infer an offer, price, or purchase action.';

function catalogModelCandidate(text,action){
  // The existing chat grammar decides whether this turn may start a search.
  // Allow the model to extract only an exact slice of a low-risk card request.
  if(action?.type!=='ask'||action.question!==text||typeof text!=='string'||text.length>240)return null;
  const match=/^(?:(?:(?:could|can|would) you|please)\s+)?(show me|recommend|find|search for)\s+(.+?)(?:\s+(?:please|for me))?[.!?]?$/iu.exec(text);
  const phrase=match?.[2];
  if(!phrase||!/^(?:[\p{L}\p{M}][\p{L}\p{M}'’.-]*\s+){1,8}cards?$/iu.test(phrase)||
    /\b(?:not|no|except|without|instead|exclude|avoid|and|or|these|those|this|that|same|more|another|different|other|better|best|cheapest|psa|bgs|cgc|grade|graded|offers?|prices?|sellers?|buy|purchase|payment|orders?|shipping|checkout|budget|holo|foil|reverse|normal)\b/iu.test(phrase))return null;
  const question=match[1].toLowerCase()==='recommend'?'Recommend '+phrase:phrase;
  return {phrase,question};
}

function modelConfiguration(env=process.env){
  if(env.POKEMON_CREATOR_MODEL_ENABLED===undefined||env.POKEMON_CREATOR_MODEL_ENABLED==='false')return null;
  if(env.POKEMON_CREATOR_MODEL_ENABLED!=='true'||env.POKEMON_CREATOR_MODEL_PROVIDER!=='vertex'||
    env.POKEMON_CREATOR_MODEL_ID!==DEFAULT_MODEL||env.POKEMON_CREATOR_MODEL_LOCATION!==DEFAULT_LOCATION)
    throw Error('invalid_model_configuration');
  const scope=betaScope(env);
  const stagingOff=[
    'POKEMON_CREATOR_SYNTHETIC_DEMO','POKEMON_CREATOR_MANUAL_RESEARCH','POKEMON_PHYSICAL_FIXTURE_ENABLED',
    'POKEMON_COMMERCE_FIXTURE','POKEMON_COMMERCE_MANAGED_SIDECAR','POKEMON_COMMERCE_CRAWL_ENABLED',
    'POKEMON_COMMERCE_BNS_ENABLED','POKEMON_COMMERCE_PSA_ENABLED','POKEMON_COMMERCE_BNS_URL_PREVIEW',
    'POKEMON_SHOPIFY_CATALOG_ENABLED','POKEMON_SHOPIFY_BUYING_ENABLED',
  ];
  const stagingAbsent=[
    'POKEMON_COMMERCE_BETA_CRAWL','POKEMON_COMMERCE_URL','POKEMON_COMMERCE_TOKEN',
    'PSA_API_TOKEN','BNS_PARTNER_BASE_URL','BNS_PARTNER_CLIENT_ID','BNS_PARTNER_CLIENT_SECRET',
  ];
  const staging=cloudTestScope(env)&&stagingOff.every(key=>env[key]===undefined||env[key]==='false')&&
    stagingAbsent.every(key=>!Object.hasOwn(env,key));
  const project=scope?.project||(staging?'pivota-staging':null);
  if(!project||env.POKEMON_CREATOR_MODEL_PROJECT!==project)throw Error('invalid_model_configuration');
  return {project,model:DEFAULT_MODEL,location:DEFAULT_LOCATION,timeoutMs:MODEL_TIMEOUT_MS,maxOutputTokens:128};
}

function createRuntimeModelRouter({env=process.env,fetchImpl=globalThis.fetch,getAccessToken}={}){
  const config=modelConfiguration(env);
  if(!config)return null;
  const client=createVertexInterpreter({
    ...config,fetchImpl,getAccessToken:getAccessToken||createMetadataAccessToken({fetchImpl}),
    responseSchema:RESPONSE_SCHEMA,systemInstruction:SYSTEM_INSTRUCTION,
  });
  return async function interpretCatalogQuestion(text,candidate,options){
    const proposal=await client.interpret({text},options);
    if(Object.keys(proposal).sort().join(',')==='intent,question'&&proposal.intent==='catalog_search'&&proposal.question===candidate)
      return candidate;
    return null;
  };
}

module.exports={
  catalogModelCandidate,modelConfiguration,createRuntimeModelRouter,
  MODEL_CALL_LIMIT,MODEL_TIMEOUT_MS,MODEL_MIN_WINDOW_MS,CATALOG_RESERVE_MS,
};
