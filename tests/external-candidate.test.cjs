"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path");
const {spawnSync}=require("node:child_process");
const {OPERATION,candidateRequest,catalogSearchQuery,checkCandidate,validateCandidate}=require("../src/lib/pokemon/externalCandidate.cjs");
const {publicReadOperationAllowed}=require("../src/lib/pokemon/commerceContract.cjs");
const {apiPattern}=require("../cloud/pokemon/runtime/api-path.cjs");
const {withReadRetry}=require("../src/lib/pokemon/readRetry.cjs");

const url="https://snkrdunk.com/apparels/123/used/456";
const query="Japanese Charizard ex SV4A 353/190";
const request={catalog_query:query,product_url:url};
const beta={readOnlyCrawl:true,externalCandidate:true};
const signal=new AbortController().signal;
const report=()=>({schema:"pokemon.external-listing-candidate.v1",source:"snkrdunk",product_url:url,title:"Seller title",
  price_minor:16200,currency:"JPY",observed_at:new Date().toISOString(),fresh_until:new Date(Date.now()+60000).toISOString(),
  availability:"available",catalog_identity:"unverified",grade_verification:"unverified"});

test("the prompt must identify one complete printing and contain exactly one canonical listing URL",()=>{
  assert.deepEqual(candidateRequest(query+" "+url,[url]),request);
  for(const [text,urls] of [
    [url,[url]],["Charizard 350/190 "+url,[url]],["Charizard SV4A 350/190 "+url,[url]],
    [query+" and Blastoise "+url,[url]],[query+" 351/190 "+url,[url]],[query+" "+url+" "+url,[url,url]],
    [query+" "+url+"?token=foo",[url+"?token=foo"]],[query+" "+url,[url.replace("snkrdunk.com","elsewhere.example")]],
    [query+" "+url,[url+"\n"]],
  ])assert.equal(candidateRequest(text,urls),null,text);
});

test("authenticated-scope route observes once after a confirmed catalog miss and sends only the URL",async()=>{
  const calls=[];
  const row=report();
  assert.deepEqual(await checkCandidate(request,{beta,signal,search:async p=>{
    calls.push(["catalog",p]);return {total:0,cards:[]};
  },observe:async p=>{calls.push(["seller",p]);return row;}}),row);
  assert.deepEqual(calls,[["catalog",{q:"ja Charizard ex SV4A 353/190",offset:0}],["catalog",{q:"ja SV4A 353/190",offset:0}],["seller",{product_url:url}]]);
});

test("actual catalog coordinate check blocks false misses from language spelling and ungrounded titles",async()=>{
  const indexed="Japanese リザードンex SV4A 349/190";
  const calls=[];
  const search=async({q})=>{
    calls.push(q);
    const run=spawnSync("python3",["-B","-m","tests.chat_identity_rehearsal"],{
      cwd:path.resolve(__dirname,"../commerce-backend"),encoding:"utf8",timeout:15000,
      input:JSON.stringify({operation:"search",query:q}),
    });
    assert.ifError(run.error);assert.equal(run.status,0,run.stderr);return JSON.parse(run.stdout);
  };
  assert.equal((await search({q:indexed})).total,0);
  assert.equal((await search({q:catalogSearchQuery(indexed)})).total,2);
  for(const [catalog_query,expected] of [
    [indexed,["ja リザードンex SV4A 349/190"]],
    ["Japanese Unknown ex SV4A 349/190",["ja Unknown ex SV4A 349/190","ja SV4A 349/190"]],
  ]){
    calls.length=0;
    await assert.rejects(checkCandidate({catalog_query,product_url:url},{beta,signal,search,observe:async()=>assert.fail("seller read after false catalog miss")}),/external_candidate_catalog_match/);
    assert.deepEqual(calls,expected);
  }
  calls.length=0;
  assert.equal((await checkCandidate(request,{beta,signal,search,observe:async()=>report()})).product_url,url);
  assert.deepEqual(calls,["ja Charizard ex SV4A 353/190","ja SV4A 353/190"]);
});

test("unapproved scope, catalog hits, malformed responses and cancellation do not dispatch seller work",async()=>{
  const observe=async()=>assert.fail("seller work must not run");
  const empty=async()=>({total:0,cards:[]});
  for(const scope of [null,{readOnlyCrawl:false,externalCandidate:true},{readOnlyCrawl:true,externalCandidate:false}]){
    await assert.rejects(checkCandidate(request,{beta:scope,signal,search:observe,observe}),/read_only_scope/);
  }
  for(const result of [{total:1,cards:[{}]},{total:1,cards:[]},{total:0,cards:[{}]},{}]){
    await assert.rejects(checkCandidate(request,{beta,signal,search:async()=>result,observe}),/external_candidate_catalog_match/);
  }
  await assert.rejects(checkCandidate({...request,offer_id:"forged"},{beta,signal,search:observe,observe}),/invalid_external_candidate_request/);
  const controller=new AbortController();
  await assert.rejects(checkCandidate(request,{beta,signal:controller.signal,observe,search:async()=>{controller.abort();return empty();}}),{name:"AbortError"});
  const duringRead=new AbortController();
  await assert.rejects(checkCandidate(request,{beta,signal:duringRead.signal,search:empty,observe:async()=>{
    duringRead.abort();return report();
  }}),{name:"AbortError"});
});

test("scope excludes selection and handoff, and transport and evidence cannot silently be reused",async()=>{
  const prefix="/api/creator-agent/pokemon-collector/commerce/";
  assert.equal(apiPattern.test(prefix+OPERATION),true);
  assert.equal(apiPattern.test(prefix+OPERATION+"/extra"),false);
  assert.equal(publicReadOperationAllowed(OPERATION,{}),false);
  const env={POKEMON_COMMERCE_BETA_CRAWL:"snkrdunk_readonly_v1"};
  assert.equal(publicReadOperationAllowed(OPERATION,env),true);
  assert.equal(publicReadOperationAllowed(OPERATION,{POKEMON_COMMERCE_BETA_CRAWL:"marketplaces_readonly_v1"}),false);
  for(const op of ["select","handoff","psa"])assert.equal(publicReadOperationAllowed(op,env),false);
  const row=report();
  for(const changed of [{card_id:"invented"},{offer_id:"forged"},{availability:"sold_out"},
    {grade_verification:"verified"},{product_url:url+"/different"},{fresh_until:row.observed_at}]){
    assert.throws(()=>validateCandidate({...row,...changed},url),/invalid_commerce_response/);
  }
  let sends=0;
  await assert.rejects(withReadRetry("commerce/"+OPERATION,async()=>{
    sends++;throw Object.assign(Error("state_timeout"),{code:"state_timeout"});
  },signal),/state_timeout/);
  assert.equal(sends,1);
});
