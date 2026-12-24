'use strict';
// Live persona rerun (2026-11-26): the phone chat took "PSA 9" out of the shopper's message before sending it, so the
// chat showed words the shopper never typed. The chat now records the shopper's own words, and the conversation
// service asks the catalog without the grade only when the page says it keeps the grade and taking it out keeps the
// meaning (checked here again). Real conversation service and catalog journey; only transport is a local JSON pipe.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {createCollectorClient}=require('../src/lib/pokemon/vendor/collectorClient.cjs');
const root=path.resolve(__dirname,'..');
function python(value){
  const r=spawnSync('python3',['-B','-m','tests.chat_identity_rehearsal'],{cwd:path.join(root,'commerce-backend'),input:JSON.stringify(value),encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
function harness(){
  const calls=[],records=new Map(),authenticate=async c=>({id:c.id});
  const client=createCollectorClient({baseUrl:'http://127.0.0.1',allowLoopback:true,maxAttempts:1,timeoutMs:30000,
    fetchImpl:async(url,options)=>{const request=JSON.parse(options.body);calls.push(request);const result=python({operation:'replay',request});
      return new Response(JSON.stringify(result),{status:result.error?400:200,headers:{'content-type':'application/json'}});}});
  const workspace=createPrivateCollectorWorkspace({client,authenticate,store:createMemoryStore()});
  const store={async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},async list(){return[];},async delete(o,k,id){records.delete(o+'/'+k+'/'+id);}};
  return{calls,chats:createConversationService({workspace,authenticate,store}),ctx:{id:'synthetic-grade-kept-owner'}};
}
const asked=calls=>JSON.stringify(calls);

test('the chat keeps the shopper\'s own words; the catalog is asked without the kept grade',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'Japanese Charizard ex SV4A 349/190 PSA 10',grade_kept:true});
  assert.equal(c.messages[0].role,'user');assert.equal(c.messages[0].text,'Japanese Charizard ex SV4A 349/190 PSA 10');
  assert.ok(h.calls.length>0);assert.doesNotMatch(asked(h.calls),/PSA\s*10/i,'no grade reaches the catalog');
  assert.match(asked(h.calls),/Japanese リザードンex SV4A 349\/190/,'a Japanese card is asked for by its Japanese name');
  assert.equal(c.messages.at(-1).role,'assistant');assert.equal(c.messages.at(-1).status,'accepted');
  assert.equal(c.messages[0].catalogText,'Japanese リザードンex SV4A 349/190','what the catalog was asked is kept for the next turn');
  assert.equal(c.title,'Japanese Charizard ex SV4A 349/190 PSA 10');
});
test('a reply the catalog cannot use quotes the shopper\'s own words, grade included',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'Japanese Charizard ex SV4A 349/190'});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'the shiny one with nice centering PSA 10',grade_kept:true});
  const reply=c.messages.at(-1).text;
  assert.match(reply,/I couldn’t use “the shiny one with nice centering PSA 10”/,reply);
});
test('without the flag, the message reaches the catalog as typed',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'Japanese Charizard ex SV4A 349/190 PSA 10'});
  assert.match(asked(h.calls),/PSA 10/);
});
test('the flag is refused where taking the grade out would change the meaning, or with no grade at all',async()=>{
  for(const text of ['Umbreon but not PSA 10','BGS 9.5 or PSA 10 Umbreon','Japanese Charizard ex SV4A 349/190','PSA 10']){
    const h=harness();const c=await h.chats.create(h.ctx,{});
    await assert.rejects(h.chats.send(h.ctx,{id:c.id,version:c.version,text,grade_kept:true}),e=>e.code==='invalid_chat_request',text);
    assert.equal(h.calls.length,0,text);
  }
  const h=harness();const c=await h.chats.create(h.ctx,{});
  await assert.rejects(h.chats.send(h.ctx,{id:c.id,version:c.version,text:'Gengar PSA 9',grade_kept:'yes'}),e=>e.code==='invalid_chat_request');
});

test('a choice between grades cannot be recorded as one kept grade', async () => {
  const h = harness();
  const c = await h.chats.create(h.ctx, {});
  await assert.rejects(
    h.chats.send(h.ctx, {id: c.id, version: c.version, text: 'Pikachu PSA 9 or 10', grade_kept: true}),
    error => error.code === 'invalid_chat_request',
  );
  assert.equal(h.calls.length, 0);
});

test('a minimum grade cannot be recorded as an exact seller filter', async () => {
  const h = harness();
  const c = await h.chats.create(h.ctx, {});
  await assert.rejects(
    h.chats.send(h.ctx, {id: c.id, version: c.version, text: 'Pikachu PSA 8 and up', grade_kept: true}),
    error => error.code === 'invalid_chat_request',
  );
  assert.equal(h.calls.length, 0);
});

test('a grade that identifies a species in Chinese is still available to the name reader', async () => {
  const h = harness();
  let c = await h.chats.create(h.ctx, {});
  const text = '想找梦幻 PSA 9';
  c = await h.chats.send(h.ctx, {id: c.id, version: c.version, text, grade_kept: true});
  assert.equal(c.messages[0].text, text);
  assert.match(h.calls[0].turns[0].question, /Mew/u);
  assert.doesNotMatch(h.calls[0].turns[0].question, /PSA/u);
});

test('compact Chinese coordinates resolve the same printings as the English coordinates', async () => {
  async function resolve(text) {
    const h = harness();
    let c = await h.chats.create(h.ctx, {});
    c = await h.chats.send(h.ctx, {id: c.id, version: c.version, text});
    assert.equal(c.messages[0].text, text);
    return c.messages.at(-1).cards.map(card => card.card_id).sort();
  }
  const spaced = await resolve('Japanese Charizard ex SV4A 349/190');
  assert.deepEqual(spaced, ['ja:SV4A:349/190:holo', 'ja:SV4A:349/190:normal']);
  assert.deepEqual(await resolve('日版喷火龙ex349/190SV4A'), spaced);
});

test('a requested copy count after an exact grade stays in the catalog question', async () => {
  const h = harness();
  let chat = await h.chats.create(h.ctx, {});
  const text = 'Please find Pikachu PSA 9 and 2 copies if possible';
  chat = await h.chats.send(h.ctx, {id: chat.id, version: chat.version, text, grade_kept: true});
  assert.equal(chat.messages[0].text, text);
  assert.equal(h.calls[0].turns[0].question, 'Please find Pikachu and 2 copies if possible');
  const {keptGrade, gradeRange} = require('../src/lib/pokemon/chatGrade.cjs');
  for (const text of ['PSA 9 and PSA 10 copies', 'PSA 9 or 10 copies', 'PSA 9 and 8.5',
    'Compare PSA 9 and 10 copies', 'Show me both PSA 9 and 10 copies']) {
    assert.equal(keptGrade(text), '', text);
    assert.equal(gradeRange(text), true, text);
  }
});

test('a negative preference withdraws only the grade it directly rejects', () => {
  const {withdrawsGrade} = require('../src/lib/pokemon/chatGrade.cjs');
  for (const text of ["I don't want PSA 9 anymore", 'I no longer want a PSA 9', '我不想要 PSA 9', '我唔想要 PSA 9', 'Avoid PSA 9 copies', '唔要 PSA 9 嘅卡']) {
    assert.equal(withdrawsGrade(text, '9'), true, text);
    assert.equal(withdrawsGrade(text, '10'), false, text);
  }
  for (const text of ["I don't want a sleeve for PSA 9", "I don't want PSA 9 prices to go up", '我不想等 PSA 9 降价', '我不想要 PSA 9 的卡套',
    '不要 PSA 9 的价格', '唔要 PSA 9 嘅價錢', 'Avoid PSA 9 prices, they are too high']) {
    assert.equal(withdrawsGrade(text, '9'), false, text);
  }
});
