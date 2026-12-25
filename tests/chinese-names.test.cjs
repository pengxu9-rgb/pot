'use strict';
// Live persona test (2026-11-26): "推荐一张1500美元以内的PSA 9日版耿鬼" found no Gengar: the catalog knows English and
// Japanese species names only. The conversation service now asks the catalog with Chinese species names in English
// and keeps the shopper's own words in the chat.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {catalogNames,namesNotice}=require('../src/lib/pokemon/chineseNames.cjs');
const data=require('../src/lib/pokemon/pokemonSpeciesNamesZh.cjs');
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
  assert.equal(namesNotice(catalogNames('耿鬼和耿鬼').names),'I read “耿鬼” as Gengar for the catalog.');
});
test('everyday words and personal names that are also species names are read only alone or beside a card mark',()=>{
  // Review 2026-11-26: a card word anywhere in the message used to be enough.
  for(const text of ['梦幻联动的感觉','力气很大，怪力十足','九尾狐的传说','推荐一张梦幻风格的卡','想要梦幻般的卡面','推荐一张超梦幻的闪卡','夢幻の鑑定品',
    '卖家凯西的卡','布鲁克林的卖家 卡','嘟嘟噜 卡','宝可梦卡 皮皮虾','牙牙学语的卡'])assert.deepEqual(catalogNames(text).names,[],text);
  for(const [text,catalog] of [['梦幻','Mew'],['“九尾”','“Ninetales”'],['梦幻 ex 卡','Mew ex 卡'],['梦幻ex','Mew ex'],['日版九尾 PSA 10','日版 Ninetales PSA 10'],['我想要快龙','我想要 Dragonite']])
    assert.equal(catalogNames(text).text,catalog,text);
});
test('links, line breaks and punctuation are left as typed',()=>{
  const link='https://jp.mercari.com/search?keyword=耿鬼 PSA10';assert.equal(catalogNames(link).text,link);
  assert.equal(catalogNames('喷火龙ex\nSV4A 349/190').text,'Charizard ex\nSV4A 349/190');
  assert.equal(catalogNames('耿鬼，  有吗？').text,'Gengar，  有吗？');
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
test('the chat keeps the shopper\'s Chinese words; the catalog is asked by the card\'s own name and the reply says how it read them',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'推荐一张日版喷火龙ex SV4A 349/190'});
  assert.equal(c.messages[0].text,'推荐一张日版喷火龙ex SV4A 349/190');assert.equal(c.messages[0].catalogText,'推荐一张日版 リザードンex SV4A 349/190');
  assert.match(JSON.stringify(h.calls),/リザードンex SV4A 349\/190/);assert.doesNotMatch(JSON.stringify(h.calls),/喷火龙/);
  assert.deepEqual(c.messages.at(-1).cards.map(card=>card.card_id).sort(),['ja:SV4A:349/190:holo','ja:SV4A:349/190:normal']);
  // The note is written in the shopper's language (replyLanguage.cjs).
  assert.match(c.messages.at(-1).text,/^我在目录里把“喷火龙”当作 Charizard 来查。/);
});
test('a Chinese name with a kept grade: both are applied for the catalog, the chat keeps both',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'日版喷火龙ex SV4A 349/190 PSA 10',grade_kept:true});
  assert.equal(c.messages[0].text,'日版喷火龙ex SV4A 349/190 PSA 10');assert.equal(c.messages[0].catalogText,'日版 リザードンex SV4A 349/190');
  assert.doesNotMatch(JSON.stringify(h.calls),/PSA\s*10|喷火龙/);
});

test('compact Chinese coordinates keep the printing identity, and translation respects the reply length limit',async()=>{
  const {catalogChatRequest}=require('../src/lib/pokemon/catalogChatRequest.cjs');
  assert.ok(catalogChatRequest('耿鬼173/165SV2a'));assert.equal(catalogChatRequest(catalogNames('耿鬼173/165SV2a').text),null,'the English form is not a compact identity');
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'喷火龙349/190SV4A'});
  assert.equal(c.messages[0].text,'喷火龙349/190SV4A');
  assert.equal(h.calls[0].turns[0].question,'リザードン SV4A 349/190');
  assert.match(c.messages.at(-1).text,/Charizard/);
  const long='只要日版的'+'耿鬼、喷火龙、皮卡丘、'.repeat(9)+'最好是近几年的卡';assert.ok(long.length<=200&&catalogNames(long).text.length>200);
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:long});
  assert.equal(c.messages.at(-2).text,long);assert.equal(c.messages.at(-2).catalogText,undefined,'not lengthened past the reply limit');
});

test('Traditional Chinese recommendation and compact restart keep the exact printing', async () => {
  const h=harness();
  let chat=await h.chats.create(h.ctx,{});
  for (const text of ['推薦一張日版噴火龍ex SV4A 349/190','New question: 日版噴火龍ex３４９／１９０ＳＶ４Ａ 的價格是多少？']) {
    chat=await h.chats.send(h.ctx,{id:chat.id,version:chat.version,text});
    assert.equal(chat.messages.at(-2).text,text);
    assert.deepEqual(chat.messages.at(-1).cards.map(card=>card.card_id).sort(),['ja:SV4A:349/190:holo','ja:SV4A:349/190:normal']);
  }
  assert.match(chat.messages.at(-1).text,/Compare buying options/);
});

test('a Chinese recommendation without a printing language includes all matching languages', async () => {
  const h=harness();
  let chat=await h.chats.create(h.ctx,{});
  chat=await h.chats.send(h.ctx,{id:chat.id,version:chat.version,text:'推薦一張噴火龍ex SV4A 349/190'});
  assert.deepEqual(chat.messages.at(-1).cards.map(card=>card.card_id).sort(),[
    'en:SV4A:349/190:holo','ja:SV4A:349/190:holo','ja:SV4A:349/190:normal'
  ]);
});
