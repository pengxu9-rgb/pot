'use strict';
// Live persona test (2026-11-26): "推荐一张1500美元以内的PSA 9日版耿鬼" found no Gengar: the catalog knows English and
// Japanese species names only. The conversation service now asks the catalog with Chinese species names in English
// and keeps the shopper's own words in the chat.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {catalogNames,namesNotice}=require('../src/lib/pokemon/chineseNames.cjs');
const data=require('../src/lib/pokemon/pokemon-species-names-zh-v1.json');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {createCollectorClient}=require('../src/lib/pokemon/vendor/collectorClient.cjs');

test('the name list covers every species in Simplified and Traditional Chinese, each name once',()=>{
  assert.equal(data.schema,'pot.pokemon-species-names.zh.v1');assert.equal(data.records.length,1025);
  const seen=new Map();
  for(const [dex,en,hans,hant] of data.records){
    assert.ok(Number.isInteger(dex)&&en&&hans&&hant,String(dex));
    for(const name of new Set([hans,hant])){assert.ok(!seen.has(name)||seen.get(name)===dex,name);seen.set(name,dex);}
  }
  for(const [dex,en,hans] of [[6,'Charizard','喷火龙'],[25,'Pikachu','皮卡丘'],[94,'Gengar','耿鬼'],[150,'Mewtwo','超梦'],[197,'Umbreon','月亮伊布']])
    assert.deepEqual(data.records[dex-1].slice(0,3),[dex,en,hans]);
});
test('Chinese species names are read as English names for the catalog',()=>{
  for(const [text,catalog] of [['推荐一张1500美元以内的日版耿鬼','推荐一张1500美元以内的日版 Gengar'],['耿鬼','Gengar'],['月亮伊布 vmax 215/203','Umbreon vmax 215/203'],
    ['喷火龙ex 201/165','Charizard ex 201/165'],['噴火龍 PSA 10','Charizard PSA 10'],['伊布和月亮伊布','Eevee 和 Umbreon'],['我想买一张的超梦','我想买一张的 Mewtwo']])
    assert.equal(catalogNames(text).text,catalog,text);
  assert.equal(namesNotice(catalogNames('耿鬼和耿鬼').names),'I searched the catalog for “耿鬼” as Gengar.');
});
test('everyday words that are also species names are read only in a message about cards, or alone',()=>{
  for(const text of ['梦幻联动的感觉','力气很大，怪力十足','九尾狐的传说'])assert.deepEqual(catalogNames(text).names,[],text);
  assert.equal(catalogNames('梦幻').text,'Mew');assert.equal(catalogNames('梦幻 ex 卡').text,'Mew ex 卡');assert.equal(catalogNames('日版九尾 PSA 10').text,'日版 Ninetales PSA 10');
});
test('text with no Chinese species name is left exactly as typed',()=>{
  for(const text of ['リザードン ex SAR 151','Japanese Gengar PSA 9','ピカチュウ SV2a 173/165。不要下单或付款','推荐一张卡'])assert.deepEqual(catalogNames(text).names,[],text);
});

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
  return{calls,chats:createConversationService({workspace,authenticate,store}),ctx:{id:'synthetic-chinese-names-owner'}};
}
test('the chat keeps the shopper\'s Chinese words; the catalog is asked in English and the reply says so',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'推荐一张日版喷火龙ex SV4A 349/190'});
  assert.equal(c.messages[0].text,'推荐一张日版喷火龙ex SV4A 349/190');assert.equal(c.messages[0].catalogText,'推荐一张日版 Charizard ex SV4A 349/190');
  assert.match(JSON.stringify(h.calls),/Charizard ex SV4A 349\/190/);assert.doesNotMatch(JSON.stringify(h.calls),/喷火龙/);
  assert.match(c.messages.at(-1).text,/^I searched the catalog for “喷火龙” as Charizard\./);
});
test('a Chinese name with a kept grade: both are applied for the catalog, the chat keeps both',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'日版喷火龙ex SV4A 349/190 PSA 10',grade_kept:true});
  assert.equal(c.messages[0].text,'日版喷火龙ex SV4A 349/190 PSA 10');assert.equal(c.messages[0].catalogText,'日版 Charizard ex SV4A 349/190');
  assert.doesNotMatch(JSON.stringify(h.calls),/PSA\s*10|喷火龙/);
});
