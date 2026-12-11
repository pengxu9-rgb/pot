'use strict';
// "Prepare Buy&Ship details" answered 429 twice on 2026-11-12 (L8): Shopify's keyless catalog refused the
// fresh read the choice service makes before every buying action, and nothing said which limit fired.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const server=require('../src/lib/pokemon/shopifyCatalogServer.cjs');
const {card,now,response}=require('./shopifyCatalogSamples.cjs');
const harness=require('./helpers/shopifyHookHarness.cjs');
const conversation='11111111-1111-4111-8111-111111111111';
const detail=()=>({card_id:card.card_id,query:'Charizard PSA 10',platforms:['shopify'],
 shopify_request:{product_id:'gid://shopify/p/synthetic1',variant_id:'gid://shopify/ProductVariant/1',merchant_id:'gid://shopify/Shop/1'}});

function captureWarnings(t){
 const lines=[],original=console.warn;console.warn=line=>lines.push(line);t.after(()=>{console.warn=original;});return lines;
}

test('a refused catalog read logs the tool, status and Shopify wait, and carries the wait on the error',async t=>{
 const lines=captureWarnings(t);
 const refused=()=>new Response('{"error":"synthetic provider body"}',{status:429,headers:{'Retry-After':'30','X-RateLimit-Remaining':'0'}});
 await assert.rejects(server.query(detail(),{card,now,fetchImpl:async()=>refused()}),error=>error.code==='shopify_rate_limited'&&error.retryAfter===30);
 assert.equal(lines.length,1);const line=JSON.parse(lines[0]);
 assert.deepEqual({...line,duration_ms:0},{kind:'shopify_catalog_read',tool:'get_product',outcome:'rate_limited',http:429,retry_after_s:30,
  rate_limit_headers:['retry-after','x-ratelimit-remaining'],duration_ms:0});
 assert.doesNotMatch(lines[0],/synthetic provider body|gid:\/\/|Charizard/);
 // Only the delta-seconds form is read, and it is bounded.
 for(const [header,expected] of [['Wed, 12 Nov 2026 07:01:00 GMT',null],['0',1],['999999',3600],['-5',null],[null,null]]){
  const headers=header===null?{}:{'Retry-After':header};
  await assert.rejects(server.query(detail(),{card,now,fetchImpl:async()=>new Response('{}',{status:429,headers})}),error=>error.code==='shopify_rate_limited'&&error.retryAfter===expected);
 }
});

test('other refusals log as unavailable; a successful read logs nothing',async t=>{
 const lines=captureWarnings(t);
 await assert.rejects(server.query({card_id:card.card_id,query:'Charizard PSA 10',platforms:['shopify']},{card,now,fetchImpl:async()=>new Response('{}',{status:503})}),{code:'shopify_unavailable'});
 assert.equal(lines.length,1);assert.equal(JSON.parse(lines[0]).tool,'search_catalog');assert.equal(JSON.parse(lines[0]).outcome,'unavailable');assert.equal(JSON.parse(lines[0]).retry_after_s,null);
 await server.query({card_id:card.card_id,query:'Charizard PSA 10',platforms:['shopify']},{card,now,fetchImpl:async()=>new Response(JSON.stringify(response()))});
 assert.equal(lines.length,1);
});

const plain=value=>JSON.parse(JSON.stringify(value));
function route(error){
 const m={exports:{}},source=fs.readFileSync(path.resolve(__dirname,'../src/app/api/creator-agent/pokemon-collector/shopify-choice/route.ts'),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,Buffer,AbortSignal,Date,Error,Number,String,require(id){
  if(id==='next/server')return {NextResponse:{json:(value,options)=>({value,...options})}};
  if(id==='@/lib/pokemon/shopifyBuyingServer.cjs')return {enabled:()=>true};
  if(id==='@/lib/pokemon/demoRuntime')return {requestAllowed:()=>true,demoCookieName:()=>'session',validDemoSession:async()=>true,demoRuntime:()=>({directory:'synthetic',shopifyBuying:{async invoke(){throw error;}}})};
  throw Error('Unexpected '+id);
 }});
 const body=JSON.stringify({action:'bns',conversation_id:conversation});
 return m.exports.POST({headers:new Headers(),nextUrl:{search:''},cookies:{get:()=>({value:'synthetic-session'})},signal:new AbortController().signal,body:new ReadableStream({start(c){c.enqueue(Buffer.from(body));c.close();}})});
}

test('the choice route answers 429 with Shopify\'s wait as Retry-After and in the body, and nothing else',async()=>{
 const limited=extra=>Object.assign(Error('shopify_rate_limited'),{code:'shopify_rate_limited',...extra});
 let r=await route(limited({retryAfter:30}));
 assert.equal(r.status,429);assert.deepEqual(plain(r.value),{error:'shopify_rate_limited',retry_after:30});assert.equal(r.headers['Retry-After'],'30');assert.equal(r.headers['Cache-Control'],'no-store');
 for(const retryAfter of [undefined,null,0,3601,1.5,'30']){
  r=await route(limited({retryAfter}));
  assert.equal(r.status,429);assert.deepEqual(plain(r.value),{error:'shopify_rate_limited',retry_after:null});assert.equal(r.headers['Retry-After'],undefined);
 }
 r=await route(Object.assign(Error('x'),{code:'shopify_unavailable',retryAfter:30}));
 assert.equal(r.status,503);assert.deepEqual(plain(r.value),{error:'shopify_choice_unavailable'});
});

function client(fetchImpl){
 const m={exports:{}},root=path.resolve(__dirname,'..');
 const code=ts.transpileModule(fs.readFileSync(path.join(root,'src/components/creator/pokemonClient.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,fetch:fetchImpl,crypto:{randomUUID:()=>'00000000-0000-4000-8000-000000000000'},Error,Number,Object,setTimeout,clearTimeout,AbortController,
  require:id=>id.startsWith('@/')?require(path.join(root,'src',id.slice(2))):require(id)});
 return m.exports.pokemonApi;
}

test('the client keeps the server\'s wait on the error it throws',async()=>{
 const api=client(async()=>new Response(JSON.stringify({error:'shopify_rate_limited',retry_after:30}),{status:429}));
 await assert.rejects(api('shopify-choice',{action:'bns'}),error=>error.code==='shopify_rate_limited'&&error.retryAfter===30&&/Shopify temporarily limited/.test(error.message));
 const unknown=client(async()=>new Response(JSON.stringify({error:'shopify_rate_limited',retry_after:null}),{status:429}));
 await assert.rejects(unknown('shopify-choice',{action:'bns'}),error=>error.code==='shopify_rate_limited'&&!('retryAfter' in error));
});

// The beta usage limit sends its wait only in the Retry-After header (live 2026-12-11, newest1: Retry-After 43966).
test('the client takes the wait from Retry-After when the body has none, and only a plain whole number of seconds',async()=>{
 const reply=(header,body={error:'beta_usage_limit'})=>client(async()=>new Response(JSON.stringify(body),{status:429,headers:header===null?{}:{'Retry-After':header}}));
 await assert.rejects(reply('43966')('shopify-choice',{action:'current'}),error=>error.code==='beta_usage_limit'&&error.retryAfter===43966);
 await assert.rejects(reply(' 40 ')('shopify-choice',{action:'current'}),error=>error.retryAfter===40);
 for(const header of [null,'0','-5','1.5','abc','Wed, 21 Oct 2026 07:28:00 GMT','1234567'])
  await assert.rejects(reply(header)('shopify-choice',{action:'current'}),error=>error.code==='beta_usage_limit'&&!('retryAfter' in error),String(header));
 await assert.rejects(reply('900',{error:'shopify_rate_limited',retry_after:30})('shopify-choice',{action:'bns'}),error=>error.retryAfter===30,'the body wins');
});

test('the choice panel says Shopify is limiting checks and how long to wait, instead of a generic failure',async t=>{
 const options=transport=>({enabled:true,conversationId:conversation,cardId:card.card_id,offers:[],requestedGrade:'10',transport});
 for(const [failure,expected] of [
  [{code:'shopify_rate_limited',retryAfter:30},/^Shopify is limiting listing checks right now\. Your choice is saved; reopen it and check again in about 30 seconds\.$/],
  [{code:'shopify_rate_limited',retryAfter:600},/check again in about 10 minutes\.$/],
  [{code:'shopify_rate_limited'},/check again in a minute\.$/],
  [{code:'shopify_unavailable',retryAfter:30},/^This choice could not be checked\. Reopen the saved choice or try again explicitly\.$/]]){
  const h=harness('shopper/useShopifyChoice.ts',{props:options(async()=>{throw Object.assign(Error('refused'),failure);})});
  t.after(()=>h.dispose());await h.settle();
  assert.match(h.value.error,expected);assert.equal(h.value.result.offer,undefined);
 }
});

// Live check (2026-12-09): Check now on the Watchlist starts a price check; the saved-choice read at the same moment got
// 409 logical_turn_in_progress and the hub said "This choice could not be checked".
const retries=h=>h.timerDelays().filter(ms=>ms===3000).length;
test('a saved-choice read refused while a check runs is read again, not shown as a failed choice', async t => {
  let calls = 0;
  const transport = async (_op, payload) => {
    calls++;
    assert.equal(payload.action, 'current');
    if (calls < 3) throw Object.assign(Error('busy'), {code: 'logical_turn_in_progress'});
    return {schema: 'pokemon.shopify-choice.v1', status: 'empty', version: 0, busy: false, choice: null};
  };
  const h = harness('shopper/useShopifyChoice.ts', {props: {enabled: true, conversationId: conversation, cardId: card.card_id, offers: [], requestedGrade: '10', transport}});
  t.after(() => h.dispose()); await h.settle();
  assert.equal(h.value.error, '', 'no failed-choice message while the check runs');
  assert.equal(calls, 1); assert.equal(retries(h), 1);
  // A card change releases the panel; the pending read still happens.
  h.value.release(); await h.settle();
  h.advance(3000); await h.settle();
  assert.equal(calls, 2); assert.equal(h.value.error, '');
  h.advance(3000); await h.settle();
  assert.equal(calls, 3); assert.equal(h.value.error, ''); assert.equal(h.value.result.status, 'empty');
  assert.equal(retries(h), 0, 'no more reads once one succeeds');
});

test('a check that never finishes ends in a plain note, not a failed choice', async t => {
  let calls = 0;
  const transport = async () => {calls++; throw Object.assign(Error('busy'), {code: 'logical_turn_in_progress'});};
  const h = harness('shopper/useShopifyChoice.ts', {props: {enabled: true, conversationId: conversation, cardId: card.card_id, offers: [], requestedGrade: '10', transport}});
  t.after(() => h.dispose()); await h.settle();
  for (let i = 0; i < 15; i++) {assert.equal(h.value.error, ''); h.advance(3000); await h.settle();}
  assert.equal(calls, 16); assert.equal(retries(h), 0);
  assert.equal(h.value.error, 'Your saved Shopify choice can be reopened once the current check finishes.');
});
