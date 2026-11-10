'use strict';

const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const test=require('node:test');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createCollectorClient}=require('../src/lib/pokemon/vendor/collectorClient.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {TEST_BUCKET,TEST_SERVICE}=require('../src/lib/pokemon/cloudTestScope.cjs');
const {createRuntimeModelRouter,modelConfiguration,MODEL_CALL_LIMIT}=require('../src/lib/pokemon/modelRuntime.cjs');

const TURN='Could you recommend Japanese Pikachu cards please?';
const QUESTION='Japanese Pikachu cards';
const CARD='ja:SV4A:348/190:holo';
const ROOT=path.resolve(__dirname,'..');
const modelEnv=Object.freeze({
  POKEMON_CREATOR_MODEL_ENABLED:'true',POKEMON_CREATOR_MODEL_PROVIDER:'vertex',
  POKEMON_CREATOR_MODEL_PROJECT:'pivota-staging',POKEMON_CREATOR_MODEL_ID:'gemini-3.5-flash-lite',
  POKEMON_CREATOR_MODEL_LOCATION:'global',
});

function stagingEnv(){
  const now=Date.now();
  return {...modelEnv,K_SERVICE:TEST_SERVICE,GOOGLE_CLOUD_PROJECT:'pivota-staging',
    POKEMON_CREATOR_TEST_MODE:'true',POKEMON_CREATOR_GOOGLE_ONLY:'true',
    POKEMON_CREATOR_STATE_DRIVER:'gcs',POKEMON_CREATOR_STATE_BUCKET:TEST_BUCKET,
    POKEMON_CREATOR_STATE_NAMESPACE:'ui-model-test',
    POKEMON_CREATOR_STATE_STARTED_AT:new Date(now-1000).toISOString(),
    POKEMON_CREATOR_STATE_EXPIRES_AT:new Date(now+60000).toISOString()};
}

function json(value,status=200,headers={}){
  return new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json',...headers}});
}

function harness({env=stagingEnv(),proposal={intent:'catalog_search',question:QUESTION},status=200,onProvider}={}){
  const records=new Map(),events=[],calls=[],observed=[];
  const authenticate=async()=>({id:'isolated-test-owner'});
  const interpretCatalogQuestion=createRuntimeModelRouter({env,fetchImpl:async(url,options)=>{
    if(url==='http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'){
      observed.push('metadata');
      assert.equal(options.headers['Metadata-Flavor'],'Google');
      return json({access_token:'offline.test.token.only',token_type:'Bearer',expires_in:300},200,{'metadata-flavor':'Google'});
    }
    observed.push('vertex');
    assert.equal(url,'https://aiplatform.googleapis.com/v1/projects/pivota-staging/locations/global/publishers/google/models/gemini-3.5-flash-lite:generateContent');
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    assert.deepEqual(JSON.parse(JSON.parse(options.body).contents[0].parts[0].text),{text:TURN});
    const doc=[...records.values()][0];
    assert.equal(doc.pending,true);
    assert.equal(doc.modelCalls,1,'reservation is stored before Vertex');
    if(onProvider)await onProvider(options.signal);
    return json({candidates:[{finishReason:'STOP',content:{role:'model',parts:[{text:JSON.stringify(proposal)}]}}]},status);
  }});
  const client=createCollectorClient({baseUrl:'http://127.0.0.1',allowLoopback:true,maxAttempts:1,fetchImpl:async(url,options)=>{
    assert.equal(new URL(url).pathname,'/collector-journey');
    observed.push('catalog');
    const request=JSON.parse(options.body);
    calls.push(request);
    const result=spawnSync('python3',['-B','-m','tests.chat_identity_rehearsal'],{
      cwd:path.join(ROOT,'commerce-backend'),input:JSON.stringify({operation:'replay',request}),
      encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr);
    const body=JSON.parse(result.stdout);
    return json(body,body.error?400:200);
  }});
  const workspace=createPrivateCollectorWorkspace({client,authenticate,store:createMemoryStore()});
  const store={
    async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},
    async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},
    async list(){return[];},
  };
  const chats=createConversationService({workspace,store,authenticate,interpretCatalogQuestion,onModelEvent:event=>events.push(event)});
  const ctx={};
  return {chats,ctx,events,calls,records,observed};
}

async function turn(h,text=TURN,options){
  const {id,version}=await h.chats.create(h.ctx,{});
  return h.chats.send(h.ctx,{id,version,text},options);
}

test('model defaults off and accepts only the reviewed private service, project and model',()=>{
  assert.equal(modelConfiguration({}),null);
  assert.equal(modelConfiguration({...modelEnv,POKEMON_CREATOR_MODEL_ENABLED:'false'}),null);
  assert.equal(modelConfiguration(stagingEnv()).project,'pivota-staging');
  for(const override of [
    {K_SERVICE:'creator-ui'},
    {POKEMON_CREATOR_MODEL_PROJECT:'pivota-prod'},
    {POKEMON_CREATOR_MODEL_LOCATION:'us-west1'},
    {POKEMON_CREATOR_MODEL_ID:'some-other-model'},
    {POKEMON_CREATOR_STATE_EXPIRES_AT:new Date(Date.now()-1).toISOString()},
    {POKEMON_CREATOR_SYNTHETIC_DEMO:'true'},
    {POKEMON_PHYSICAL_FIXTURE_ENABLED:'true'},
    {POKEMON_COMMERCE_BNS_ENABLED:'true'},
    {POKEMON_COMMERCE_PSA_ENABLED:'true'},
    {BNS_PARTNER_BASE_URL:'https://example.invalid'},
  ])assert.throws(()=>modelConfiguration({...stagingEnv(),...override}),/invalid_model_configuration/);
});

test('an admitted mock Vertex phrase reaches the real catalog and renders source-backed cards',async()=>{
  const h=harness();
  const result=await turn(h);
  assert.deepEqual(h.observed,['metadata','vertex','catalog']);
  assert.deepEqual(h.events,[{outcome:'attempted',code:'vertex'},{outcome:'accepted',code:'catalog_search'}]);
  assert.deepEqual(h.calls[0].turns,[{type:'ask',question:'Recommend '+QUESTION}]);
  assert.equal(result.messages.at(-2).text,TURN);
  assert.deepEqual(result.messages.at(-1).cards.map(card=>card.card_id),[CARD]);
  assert.deepEqual(result.workspace.result.recommendation.items.map(item=>item.card_id),[CARD]);
  assert.deepEqual(result.messages.at(-1).reasons[CARD],['Matches your character preference.']);
  assert.equal(result.workspace.result.purchase_ready,false);
  assert.equal(result.target,null);
  assert.equal(Object.hasOwn(result,'modelCalls'),false);
});

test('off, exhausted and short-deadline turns keep the original catalog path',async()=>{
  const off=harness({env:{}});
  await turn(off);
  const short=harness();
  await turn(short,TURN,{deadline:Date.now()+31000});
  const exhausted=harness();
  const c=await exhausted.chats.create(exhausted.ctx,{});
  [...exhausted.records.values()][0].modelCalls=MODEL_CALL_LIMIT;
  await exhausted.chats.send(exhausted.ctx,{id:c.id,version:c.version,text:TURN});
  for(const h of [off,short,exhausted]){
    assert.deepEqual(h.observed,['catalog']);
    assert.deepEqual(h.events,[]);
    assert.deepEqual(h.calls[0].turns,[{type:'ask',question:TURN}]);
  }
});

test('provider failure and unauthorized proposal preserve the deterministic question with no retry',async()=>{
  for(const config of [
    {status:403},
    {proposal:{intent:'catalog_search',question:'English Pikachu cards'}},
    {proposal:{intent:'catalog_search',question:QUESTION,tool:'seller_research'}},
  ]){
    const h=harness(config);
    await turn(h);
    assert.deepEqual(h.observed,['metadata','vertex','catalog']);
    assert.equal(h.events[1].outcome,'fallback');
    assert.equal(h.calls[0].turns[0].question,TURN);
  }
});

test('exact, commercial, link and correction messages never reach Vertex',async()=>{
  for(const text of [
    'Show me the Japanese Charizard ex SV4a 349/190.',
    'Find Japanese Pikachu cards under $300',
    'Find Pikachu cards https://example.com/item',
    'Show me English and Japanese Pikachu cards',
    'Show me not Japanese Pikachu cards',
    'Please use the same cards',
    'Recommend Japanese pikacu cards',
  ]){
    const h=harness();
    const result=await turn(h,text);
    assert.deepEqual(h.observed,['catalog'],text);
    assert.deepEqual(h.events,[],text);
    if(text.includes('pikacu')){
      assert.equal(h.calls[0].turns[0].question,'Recommend Japanese Pikachu cards');
      assert.match(result.messages.at(-1).text,/I interpreted/);
    }
  }
});

test('cancelling a Vertex turn prevents a subsequent catalog call',async()=>{
  const controller=new AbortController();
  const h=harness({onProvider:()=>{controller.abort();}});
  await assert.rejects(turn(h,TURN,{signal:controller.signal}),/catalog_cancelled/);
  assert.deepEqual(h.observed,['metadata','vertex']);
  assert.equal(h.events[1].code,'cancelled');
});
