'use strict';
// Live persona tests (2026-11-26): every reply was in English, even to Chinese and Japanese shoppers. Pot now writes
// its own sentences in the shopper's language (replyLanguage.cjs). These tests keep the table true to the source and
// check the real conversation service replies in the shopper's language.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {messageLanguage,chatLanguage,localize,SENTENCES}=require('../src/lib/pokemon/replyLanguage.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {createCollectorClient}=require('../src/lib/pokemon/vendor/collectorClient.cjs');
const root=path.resolve(__dirname,'..');

test('the message language: Simplified, Traditional, Japanese, English, or no sign of one',()=>{
  for(const [text,lang] of [['推荐一张1500美元以内的PSA 9日版耿鬼','zh-Hans'],['推薦一張1500美元以內的PSA 9日版耿鬼','zh-Hant'],['耿鬼','zh-Hans'],
    ['帮我买这张','zh-Hans'],['價格降到1200美元的時候提醒我','zh-Hant'],['噴火龍','zh-Hant'],['寶可夢卡','zh-Hant'],['有冇PSA 10嘅皮卡丘','zh-Hant'],
    ['リザードン ex SAR 151 PSA10 いくら','ja'],['一番安いのはどれ？','ja'],['鑑定品 151','ja'],['未開封 BOX','ja'],['価格','ja'],['値段','ja'],['はい','ja'],
    ['我想買リザードン','zh-Hant'],['推荐 ゲンガー','zh-Hans'],['我想要Pikachu PSA 10','zh-Hans'],['我要PSA10的Charizard ex SV4A 349/190','zh-Hans'],
    ['Japanese Gengar PSA 9','en'],['https://jp.mercari.com/search?keyword=耿鬼','unknown'],['好','unknown'],['173/165','unknown'],['PSA 10','unknown'],['','unknown']])
    assert.equal(messageLanguage(text),lang,text);
});
test('the chat language: the latest typed message with a sign of one; a button press keeps it',()=>{
  assert.equal(chatLanguage([{role:'user',text:'推荐日版耿鬼',language:'zh-Hans'},{role:'assistant',text:'…'},{role:'user',text:'Set ja:S8B:271/184:holo as my current catalog target.'}]),'zh-Hans');
  assert.equal(chatLanguage([{role:'user',text:'推荐日版耿鬼'},{role:'user',text:'Compare a and b.'},{role:'user',text:'173/165'}]),'zh-Hans','older chats without a stored language');
  assert.equal(chatLanguage([{role:'user',text:'Show me Gengar'},{role:'user',text:'好'}]),'en');
  assert.equal(chatLanguage([]),'en');
});
test('every English sentence in the table is still written by Pot or the catalog, word for word',()=>{
  const dirs=[path.join(root,'src/lib/pokemon'),path.join(root,'commerce-backend/pokemon_index')];
  // The phone chat builds some answers from parts, so their rendered forms count as source too.
  const m=require('../src/lib/pokemon/mobileAgent.cjs');
  const built=[m.unsupportedAnswer('alerts'),m.unsupportedAnswer('alerts',{sold:false}),m.unsupportedAnswer('buying'),m.unsupportedAnswer('buying',{buyingOptions:false}),
    m.unsupportedAnswer('alerts',{listings:false}),m.unsupportedAnswer('buying',{listings:false}),m.priceHistoryNote(),m.priceHistoryNote({sold:false}),m.priceHistoryNote({listings:false}),
    m.gradeNotice('9'),m.gradeNotice('9',false),m.gradeOnlyNotice('9',{started:true}),m.gradeOnlyNotice('9',{listings:false,started:true}),m.gradeOnlyNotice('9')];
  const source=dirs.flatMap(d=>fs.readdirSync(d).filter(f=>/\.(cjs|py)$/.test(f)&&f!=='replyLanguage.cjs').map(f=>fs.readFileSync(path.join(d,f),'utf8'))).concat(built,
    fs.readFileSync(path.join(root,'src/components/creator/pokemon/shopper/MobileAgent.tsx'),'utf8')).join('\n');
  for(const [en] of SENTENCES)assert.ok(source.includes(en.trim()),'not in source any more: '+en.slice(0,70));
});
test('each row is complete, in the right script, and keeps button names and the New question command in English',()=>{
  const SIMPLIFIED=/[这个张买卖价钱们说么吗进东还没对样书车门问间时实现发经过让给关开点从会来见边应该种类专业无优质颜级鉴评]/u;
  const TRADITIONAL=/[這個張買賣價錢們說麼嗎進東還沒對樣書車門問間時實現發經過讓給關開點從會來見邊應該種類專業無優質顏級鑑評]/u;
  for(const [en,hans,hant,ja] of SENTENCES){
    assert.ok(hans&&hant&&ja,en);
    assert.doesNotMatch(hans,TRADITIONAL,'Traditional character in Simplified: '+hans);
    assert.doesNotMatch(hant,SIMPLIFIED,'Simplified character in Traditional: '+hant);
    for(const kept of ['Compare buying options','Recent sales','Open original listing','Listing details & photos','Store checkout','New question:','Details'])
      if(en.includes(kept))for(const t of [hans,hant,ja])assert.ok(t.includes(kept),kept+' kept in: '+t);
  }
});
test('templated sentences keep the card name, count, grade and the shopper\'s own words',()=>{
  assert.equal(localize('I couldn’t use “一番安いのはどれ？” to narrow the current results, so they are unchanged.','ja'),'「一番安いのはどれ？」では今の結果を絞り込めなかったので、結果は変わっていません。');
  assert.equal(localize('I read “耿鬼” as Gengar, “喷火龙” as Charizard for the catalog.','zh-Hans'),'我在目录里把“耿鬼”当作 Gengar，“喷火龙”当作 Charizard 来查。');
  assert.match(localize('Here are 5 source-backed options for your collection. Save any you want to revisit, or tell me what to change.','zh-Hant'),/^這裡有 5 個/);
  assert.match(localize('Here is one source-backed option for your collection. Save any you want to revisit, or tell me what to change.','ja'),/候補が 1 件/);
  assert.equal(localize('Got it: PSA 9. When you choose a card, Compare buying options looks for PSA 9 copies.','zh-Hans'),'好的：PSA 9。选好卡后，“Compare buying options”会找 PSA 9 的卡。');
  assert.match(localize('You’ve set ゲンガー as your current catalog target. Physical copy, price and availability remain unverified.','ja'),/^ゲンガー を現在の目標にしました/);
});
test('the shopper\'s quoted words and card names are never translated or re-spaced',()=>{
  assert.equal(localize('I couldn’t use “Tell me what you would like to explore next.” to narrow the current results, so they are unchanged.','ja'),
    '「Tell me what you would like to explore next.」では今の結果を絞り込めなかったので、結果は変わっていません。');
  assert.match(localize('You’ve set “「ピカチュウ」 SV2a” as your current catalog target. Physical copy, price and availability remain unverified.','ja'),/^“「ピカチュウ」 SV2a” を/);
  assert.equal(localize('I read “魔墙人偶” as Mr. Mime, “耿鬼” as Gengar for the catalog.','zh-Hans'),'我在目录里把“魔墙人偶”当作 Mr. Mime，“耿鬼”当作 Gengar 来查。');
});
test('English and unknown sentences are left exactly as written',()=>{
  const text='I read “耿鬼” as Gengar for the catalog.\n\nA catalog prompt Pot has no translation for.';
  assert.equal(localize(text,'en'),text);
  assert.equal(localize(text,'zh-Hans'),'我在目录里把“耿鬼”当作 Gengar 来查。\n\nA catalog prompt Pot has no translation for.');
});

function python(value){
  const r=spawnSync('python3',['-B','-m','tests.chat_identity_rehearsal'],{cwd:path.join(root,'commerce-backend'),input:JSON.stringify(value),encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
function harness(){
  const records=new Map(),authenticate=async c=>({id:c.id});
  const client=createCollectorClient({baseUrl:'http://127.0.0.1',allowLoopback:true,maxAttempts:1,timeoutMs:30000,
    fetchImpl:async(url,options)=>{const result=python({operation:'replay',request:JSON.parse(options.body)});
      return new Response(JSON.stringify(result),{status:result.error?400:200,headers:{'content-type':'application/json'}});}});
  const workspace=createPrivateCollectorWorkspace({client,authenticate,store:createMemoryStore()});
  const store={async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},async list(){return[];},async delete(o,k,id){records.delete(o+'/'+k+'/'+id);}};
  return{chats:createConversationService({workspace,authenticate,store}),ctx:{id:'synthetic-reply-language-owner'}};
}
test('the conversation service replies in the shopper\'s language and keeps English for English',async()=>{
  for(const [text,start,lang] of [['推荐一张日版喷火龙ex SV4A 349/190',/^我在目录里把“喷火龙”当作 Charizard 来查。/,'zh-Hans'],['推薦一張日版噴火龍ex SV4A 349/190',/^我在目錄裡把「噴火龍」當作 Charizard 來查。/,'zh-Hant'],
    ['Japanese Charizard ex SV4A 349/190',/^(?!.*[我目])/u,'en']]){
    const h=harness();let c=await h.chats.create(h.ctx,{});
    c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text});
    assert.equal(c.messages[0].text,text);assert.equal(c.messages[0].language,lang);assert.match(c.messages.at(-1).text,start,c.messages.at(-1).text);
  }
});
test('a follow-up with no sign of a language keeps the chat\'s language',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'推荐一张日版喷火龙ex SV4A 349/190'});
  c=await h.chats.send(h.ctx,{id:c.id,version:c.version,text:'好'});
  const user=c.messages.filter(m=>m.role==='user').at(-1),reply=c.messages.at(-1).text;
  assert.equal(user.language,'zh-Hans');assert.match(reply,/^我没法用“好”来缩小当前结果/,reply);
});

async function shopperMessages(...texts) {
  const {chats, ctx} = harness();
  let chat = await chats.create(ctx, {});
  for (const text of texts) chat = await chats.send(ctx, {id: chat.id, version: chat.version, text});
  return chat.messages;
}

const japanesePrintings = ['ja:SV4A:349/190:holo', 'ja:SV4A:349/190:normal'];
function printingIds(messages) {
  return messages.at(-1).cards.map(card => card.card_id).sort();
}

test('a Traditional recommendation and a bare coordinate keep the same reply script', async () => {
  const messages = await shopperMessages('推薦日版皮卡丘 SV4A 348/190', '348/190');
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.language), ['zh-Hant', 'zh-Hant']);
  const replies = messages.filter(m => m.role === 'assistant');
  assert.deepEqual(replies[0].cards.map(card => card.card_id), ['ja:SV4A:348/190:holo']);
  assert.match(replies[0].text, /目錄/);
  assert.match(replies[1].text, /[這個張買賣價錢沒錄裡選]/u);
  assert.equal(messageLanguage('推荐日版皮卡丘 SV4A 348/190'), 'zh-Hans');
  assert.equal(messageLanguage('推薦されたピカチュウ SV4A 348/190'), 'ja');
});

test('an explicit Japanese printing resolves when its name and language are written in Chinese', async () => {
  const control = await shopperMessages('Japanese Charizard ex SV4A 349/190');
  assert.deepEqual(printingIds(control), japanesePrintings);
  const messages = await shopperMessages('日版喷火龙ex SV4A 349/190');
  assert.deepEqual(printingIds(messages), japanesePrintings);
});

test('an exact price question resolves the same two printings in both Chinese scripts', async () => {
  const simplified = await shopperMessages('日版喷火龙ex SV4A 349/190 的价格是多少？');
  assert.deepEqual(printingIds(simplified), japanesePrintings);
  const traditional = await shopperMessages('日版噴火龍ex SV4A 349/190 的價格是多少？');
  assert.deepEqual(printingIds(traditional), japanesePrintings);
  assert.match(traditional.at(-1).text, /Compare buying options/);
});

test('every distinct spelling in the shipped name table resolves to its full species', () => {
  const {records} = require('../src/lib/pokemon/pokemonSpeciesNamesZh.cjs');
  const {catalogNames} = require('../src/lib/pokemon/chineseNames.cjs');
  const wrong = [];
  for (const [, expected, simplified, traditional] of records) {
    for (const spelling of new Set([simplified, traditional])) {
      const translated = catalogNames(spelling);
      if (translated.text !== expected || translated.names.length !== 1 ||
          translated.names[0][0] !== spelling || translated.names[0][1] !== expected) {
        wrong.push({spelling, expected, actual: translated.text});
      }
    }
  }
  assert.deepEqual(wrong, []);
});

for (const text of ['不要皮卡丘', '唔要皮卡丘', 'ピカチュウじゃないカード', 'Anything except Pikachu']) {
  test('a species exclusion cannot recommend the excluded cards: ' + text, async () => {
    const messages = await shopperMessages(text);
    const excludedCards = printingIds(messages).filter(id =>
      ['en:BASE1:058/102:normal', 'ja:SV4A:348/190:holo'].includes(id));
    assert.deepEqual(excludedCards, [], messages.at(-1).text);
  });
}

for (const [text, language, script] of [
  ['有冇未開封嘅卡？', 'zh-Hant', /哪個|目錄/],
  ['我想收藏「ひかるコイキング」', 'zh-Hans', /哪个|目录/],
  ['相場', 'ja', /価格/],
]) {
  test('reply language follows the language of the question: ' + text, async () => {
    const messages = await shopperMessages(text);
    assert.equal(messages[0].language, language);
    assert.match(messages.at(-1).text, script);
  });
}

for (const text of ['SV4A 349/190', '耿鬼']) {
  test('script-neutral shopping identifiers preserve an established Traditional chat: ' + text, async () => {
    const messages = await shopperMessages('我想睇噴火龍嘅卡', text);
    assert.ok(messages[1].cards.length > 0);
    assert.equal(messages[0].language, 'zh-Hant');
    assert.equal(messages[2].language, 'zh-Hant');
    assert.match(messages.at(-1).text, /選|沒|縮|這|範圍|目錄/);
  });
}

test('a Cantonese shopper can reuse the English restart command to reach the requested card', async () => {
  const text = 'New question: 日版皮卡丘 SV4A 348/190';
  const messages = await shopperMessages('我想睇噴火龍嘅卡', text);
  assert.equal(messages.at(-2).text, text);
  assert.deepEqual(printingIds(messages), ['ja:SV4A:348/190:holo']);
});

test('the spelling correction note is localized while the original and corrected names stay intact', async () => {
  const text = '我想找 pikacu 的卡';
  const messages = await shopperMessages(text);
  assert.equal(messages.at(-2).text, text);
  const note = messages.at(-1).text.split('\n\n')[0];
  assert.match(note, /pikacu/i);
  assert.match(note, /Pikachu/);
  assert.match(note, /\p{Script=Han}/u);
  assert.doesNotMatch(note, /I interpreted|Your original message/);
});

test('whole-species exclusion forms retain the named exclusion', async () => {
  for (const text of ['No Pikachu cards', '不要皮卡丘卡', '我唔要皮卡丘嘅卡', 'ピカチュウ以外のカード']) {
    const {chats, ctx} = harness();
    let chat = await chats.create(ctx, {});
    chat = await chats.send(ctx, {id: chat.id, version: chat.version, text});
    assert.equal(chat.messages.at(-2).text, text);
    assert.deepEqual(chat.workspace.result.preferences.collecting.excluded_dex_ids, [25]);
    assert.deepEqual(printingIds(chat.messages), []);
  }
});

test('a plain species exclusion uses the catalog exclusion while preserving the recommendation goal', async () => {
  const {chats, ctx} = harness();
  const goal = 'Recommend Japanese Pikachu cards';
  let chat = await chats.create(ctx, {});
  chat = await chats.send(ctx, {id: chat.id, version: chat.version, text: goal});
  assert.deepEqual(printingIds(chat.messages), ['ja:SV4A:348/190:holo']);
  const text = 'Anything except Pikachu';
  chat = await chats.send(ctx, {id: chat.id, version: chat.version, text});
  assert.equal(chat.messages.at(-2).text, text);
  assert.equal(chat.workspace.result.goal_question, goal);
  assert.deepEqual(chat.workspace.result.preferences.collecting.excluded_dex_ids, [25]);
  assert.deepEqual(printingIds(chat.messages), []);
});

test('an exclusion after exact coordinates keeps the printing scope and asks for clarification', async () => {
  const {chats, ctx} = harness();
  const goal = 'Japanese Pikachu SV4A 348/190';
  let chat = await chats.create(ctx, {});
  chat = await chats.send(ctx, {id: chat.id, version: chat.version, text: goal});
  assert.deepEqual(printingIds(chat.messages), ['ja:SV4A:348/190:holo']);
  chat = await chats.send(ctx, {id: chat.id, version: chat.version, text: 'Anything except Pikachu'});
  assert.equal(chat.workspace.result.goal_question, 'Japanese ピカチュウ SV4A 348/190', 'asked for by the name the Japanese card prints');
  assert.equal(chat.workspace.result.status, 'followup_clarification_needed');
  assert.equal(chat.workspace.result.selection_allowed, false);
  assert.deepEqual(printingIds(chat.messages), []);
  assert.deepEqual(chat.messages[1].cards.map(card => card.card_id), ['ja:SV4A:348/190:holo']);
  assert.match(chat.messages.at(-1).text, /New question:/);
});

test('positive species wording and an ambiguous list do not set a species exclusion', async () => {
  const {chats, ctx} = harness();
  for (const text of ['Japanese Pikachu cards', 'Anything except Pikachu or Charizard']) {
    let chat = await chats.create(ctx, {});
    chat = await chats.send(ctx, {id: chat.id, version: chat.version, text});
    assert.equal(chat.workspace.result.goal_question, text);
    assert.equal(chat.workspace.result.preferences.collecting?.excluded_dex_ids, undefined);
    if (text === 'Japanese Pikachu cards') {
      assert.deepEqual(printingIds(chat.messages), ['ja:SV4A:348/190:holo']);
    } else {
      assert.deepEqual(printingIds(chat.messages), []);
    }
  }
});

test('excluding another species keeps both unrelated exact printings visible', async () => {
  const {chats,ctx}=harness();
  let chat=await chats.create(ctx,{});
  for(const text of ['Japanese Charizard ex SV4A 349/190','Anything except Pikachu']) {
    chat=await chats.send(ctx,{id:chat.id,version:chat.version,text});
    assert.deepEqual(printingIds(chat.messages),japanesePrintings);
  }
});

test('a declined exclusion survives clarification and finish replies and clears on a fresh goal', async () => {
  const {chats,ctx}=harness();
  let chat=await chats.create(ctx,{});
  const exact='Japanese Pikachu SV4A 348/190';
  const send=async text=>{ chat=await chats.send(ctx,{id:chat.id,version:chat.version,text}); };
  await send(exact);
  for(const text of ['Anything except Pikachu','Which one?','holo']) {
    await send(text);
    assert.deepEqual(printingIds(chat.messages),[],text);
    assert.match(chat.messages.at(-1).text,/New question:/,text);
    assert.deepEqual(chat.workspace.result.candidate_cards,[],text);
    assert.equal(chat.workspace.result.selection_allowed,false,text);
  }
  chat=await chats.action(ctx,{id:chat.id,version:chat.version,action:{type:'preferences',preferences:{budget_minor:3500,currency:'USD'}}});
  assert.equal(chat.workspace.result.preferences.budget_minor,3500);
  assert.equal(chat.workspace.result.preferences.currency,'USD');
  assert.match(chat.messages.at(-1).text,/updated your preferences/);
  assert.deepEqual(printingIds(chat.messages),[]);
  chat=await chats.action(ctx,{id:chat.id,version:chat.version,action:{type:'clear_target'}});
  chat=await chats.get(ctx,{id:chat.id});
  assert.deepEqual(chat.workspace.result.candidate_cards,[]);
  await assert.rejects(chats.action(ctx,{id:chat.id,version:chat.version,action:{type:'select',card_id:'ja:SV4A:348/190:holo'}}));
  await send('New question: '+exact);
  assert.deepEqual(printingIds(chat.messages),['ja:SV4A:348/190:holo']);
});

test('a Chinese recommendation and printing label retain the shopper language beside a native card name', () => {
  for (const [message, expected] of [
    ['推薦日版ピカチュウ SV4A 348/190', 'zh-Hant'],
    ['推荐日版ピカチュウ SV4A 348/190', 'zh-Hans'],
    ['推薦日文版ピカチュウ SV4A 348/190', 'zh-Hant'],
    ['推薦英文版ピカチュウ SV4A 348/190', 'zh-Hant'],
    ['推薦 日本語版ピカチュウ SV4A 348/190', 'ja'],
  ]) {
    assert.equal(messageLanguage(message), expected);
    assert.equal(chatLanguage([{role:'user',text:message},{role:'user',text:'348/190'}]), expected);
  }
});
