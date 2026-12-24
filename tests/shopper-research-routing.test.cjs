'use strict';
// Live persona test (2026-11-13): price questions returned "No catalog match". This drives the real shopper hooks
// (only navigation and IO are substituted) to check where each question goes: the catalog search (full query, then
// once without the question's words), or a check of the card already on screen.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const localRequire=createRequire(path.resolve(__dirname,'../package.json')),ts=localRequire('typescript');
const shared=require('../src/lib/pokemon/mobileAgent.cjs');
const requestRecord=require('../src/lib/pokemon/shopperRequest.cjs'),localTurn=require('../src/lib/pokemon/localTurn.cjs');
// The turn Pot answered without the catalog: kept in the chat as its last pair (localTurn.cjs), or shown on the page
// beside the message when it is not kept.
// A note the fake server refuses once as written by another tab, as the server does on a version conflict.
let noteConflicts=0;
// A chat message the fake server refuses before recording it, as when the server cannot be reached.
let sendFailures=0;
// The requests made since `before`, other than keeping an answered turn in the chat (and making the chat for it).
function asked(h,before){return h.requests.slice(before).filter(r=>!(r.operation==='chat-action'&&r.payload.action?.type==='note')&&r.operation!=='chat-create').map(r=>r.operation);}
const savedGrade=chat=>requestRecord.savedPsaGrade(chat?.workspace?.result?.preferences);
function answered(h){
  if(h.value.localTurn)return h.value.localTurn;
  const m=h.value.thread?.messages||[],[asked,answer]=m.slice(-2);
  return asked?.local&&answer?.local?{asked:asked.text,answer:answer.text,lang:asked.language}:null;
}
const AR={card_id:'ja:SV2A:173/165:holo',language:'ja',set_code:'SV2A',collector_number:'173/165',variant:'holo',name:'ピカチュウ',rarity:'Illustration rare'};
// Cards the catalog agent's reply carries (none unless a test sets them).
let replyCards=[];
const conversation=()=>({id:'current-chat',version:1,title:'Pikachu',createdAt:1,updatedAt:2,expiresAt:Date.now()+60000,busy:false,messages:[],workspace:null});

function harness(catalog,extra={},savedThread=null,onChatAction=null,firstWorkspace=null){
  const cells=[],effects=[],requests=[],modules=new Map();let cursor=0,dirty=true,value,desired=savedThread?.id||null,thread=savedThread;
  const React={
    useState(initial){const i=cursor++;if(!cells[i])cells[i]={value:typeof initial==='function'?initial():initial};return[cells[i].value,next=>{cells[i].value=typeof next==='function'?next(cells[i].value):next;dirty=true;}];},
    useRef(initial){const i=cursor++;if(!cells[i])cells[i]={current:initial};return cells[i];},
    useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}},
    useCallback(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))cells[i]={deps,value:fn};return cells[i].value;}
  };
  async function api(operation,payload,signal){
    requests.push({operation,payload});
    if(signal?.aborted)throw Error('Request aborted');
    if(operation==='bootstrap')return{synthetic_demo:false};
    if(['bookmark-list','chat-list'].includes(operation))return[];
    if(operation==='chat-get')return thread??conversation();
    // The first question or note makes the chat, under the id the page chose.
    if(payload?.create){assert.equal(thread,null);thread={...conversation(),id:payload.id,version:0};}
    // The catalog agent answers every message it is sent; the harness records the text it received.
    // As the server does: the shopper's words are read into the chat's request, and a turn the page answered is kept
    // with its answer (localTurn.cjs).
    if(operation==='chat-action'&&payload.action?.type==='note'){const before=thread??conversation(),a=payload.action;
      if(noteConflicts>0){noteConflicts--;thread={...before,version:before.version+1};throw Object.assign(Error('chat_version_conflict'),{code:'chat_version_conflict'});}
      const recorded=localTurn.record(a.kind,a.text,a.answer,{messages:before.messages,request:requestRecord.currentShopperRequest(before.shopper_request),savedGrade:savedGrade(before),messageId:'n'+before.version});
      if(!recorded)throw Object.assign(Error('invalid_chat_request'),{code:'invalid_chat_request'});
      thread={...before,version:before.version+1,shopper_request:recorded.request,messages:[...before.messages,...localTurn.turnMessages(a.kind,a.text,a.answer,{messages:before.messages,ids:['n'+before.version,'r'+before.version],time:3})]};
      return thread;}
    if(operation==='chat-send'&&sendFailures>0){sendFailures--;throw Object.assign(Error('synthetic send failure'),{code:'chat_unavailable'});}
    if(operation==='chat-send'){const before=thread??conversation();thread={...before,workspace:before.workspace??firstWorkspace,version:before.version+1,
      shopper_request:requestRecord.foldShopperRequest(requestRecord.currentShopperRequest(before.shopper_request),payload.text,{messageId:'u'+before.version,savedGrade:savedGrade(before)}),messages:[...before.messages,
      {id:'u'+before.version,role:'user',text:payload.text,createdAt:3},{id:'a'+before.version,role:'assistant',status:'accepted',text:'ok',createdAt:4,cards:structuredClone(replyCards)}]};return thread;}
    // Saved preferences, once applied, replace the grade and limit typed in the chat, as on the server.
    if(operation==='chat-action' && onChatAction){thread=onChatAction(thread,payload);
      if(payload.action?.type==='preferences')thread={...thread,shopper_request:requestRecord.afterPreferences(requestRecord.currentShopperRequest(thread.shopper_request))};return thread;}
    if(operation==='catalog/search')return{cards:structuredClone(catalog[payload.q]||[]),total:(catalog[payload.q]||[]).length};
    // A seller check is recorded and then fails, so the next question can be asked.
    if(operation==='commerce/research'&&payload.conversation?.create)thread={...conversation(),id:payload.conversation.id};
    if(operation==='commerce/research')throw Object.assign(Error('synthetic seller check failure'),{code:'commerce_unavailable'});
    throw Error('Unexpected request: '+operation);
  }
  function load(relative){
    const filename=path.resolve(__dirname,'../src/components/creator/pokemon',relative);
    if(modules.has(filename))return modules.get(filename);
    const moduleValue={exports:{}},compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    vm.runInNewContext(compiled,{exports:moduleValue.exports,module:moduleValue,require(id){
      if(id==='./useShopifyCatalog')return extra.shopifyEnabled ? load('shopper/useShopifyCatalog.ts') : require('./helpers/disabledShopifyHook.cjs');
      if(id==='./useSoldReference')return require('./helpers/disabledSoldReferenceHook.cjs');
      if(id==='react')return React;
      if(id==='next/navigation')return{useRouter:()=>({replace(){}}),useSearchParams:()=>({get:()=>desired})};
      if(id==='../../pokemonClient')return{pokemonApi:api};
      if(id==='../live/useCommerceFlow')return load('live/useCommerceFlow.ts');
      if(id==='../live/useConversationCommerce')return load('live/useConversationCommerce.ts');
      if(id.startsWith('@/lib/'))return localRequire(path.resolve(__dirname,'../src/lib',id.slice('@/lib/'.length)));
      throw Error('Unexpected import: '+id);
    },AbortController,Date,Set,Map,Error,crypto:require('node:crypto').webcrypto,setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t;},clearTimeout,
      document:{visibilityState:"visible",addEventListener(){},removeEventListener(){}},window:{history:{replaceState(){}},addEventListener(){},removeEventListener(){}}});
    modules.set(filename,moduleValue.exports);return moduleValue.exports;
  }
  const useMobileAgent=load('shopper/useMobileAgent.ts').default;
  const options={browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk','mercari'],...extra};
  function render(){cursor=0;dirty=false;value=useMobileAgent(options);while(effects.length)effects.shift()();return value;}
  async function settle(){for(let i=0;i<40;i++){if(dirty)render();await new Promise(resolve=>setImmediate(resolve));}if(dirty)render();return value;}
  const searches=()=>requests.filter(r=>r.operation==='catalog/search').map(r=>r.payload.q);
  const checks=()=>requests.filter(r=>r.operation==='commerce/research').map(r=>r.payload.card_id);
  const agent=()=>requests.filter(r=>r.operation==='chat-send').map(r=>r.payload.text);
  const gradeKept=()=>requests.filter(r=>r.operation==='chat-send').map(r=>r.payload.grade_kept===true);
  const researchQueries=()=>requests.filter(r=>r.operation==='commerce/research').map(r=>r.payload.query);
  return{requests,searches,checks,agent,gradeKept,researchQueries,settle,setCustomGradeFilter(filter){options.customGradeFilter=filter;dirty=true;},replaceServer(value){thread=value;},get value(){return value;}};
}
async function onScreen(h){
  // The shopper opened seller listings for the AR: that card is now on screen.
  await h.value.researchCard(AR);await h.settle();
  assert.equal(h.value.card?.card_id,AR.card_id);assert.deepEqual(h.checks(),[AR.card_id]);
}

test('a price-history question that matches nothing in full is searched once more without its own words',async()=>{
  const h=harness({'pikachu SV2A 173/165 ja':[AR]});await h.settle();
  await h.value.send('price history for pikachu SV2A 173/165 japanese');await h.settle();
  assert.deepEqual(h.searches(),['history pikachu SV2A 173/165 ja','pikachu SV2A 173/165 ja']);
  assert.deepEqual(h.value.draft.cards.map(c=>c.card_id),[AR.card_id]);assert.equal(h.value.draft.relaxed,'pikachu SV2A 173/165 ja');
  assert.equal(h.value.notice,'','no note beside a choice: nothing was checked');assert.deepEqual(h.checks(),[]);
});
test('a full query that matches is used as it is, with no second search',async()=>{
  const team={...AR,card_id:'en:SM9:033/181:holo',name:'Pikachu & Zekrom GX',set_code:'SM9',collector_number:'033/181'};
  const h=harness({'pikachu team up':[team]});await h.settle();
  await h.value.send('price for pikachu team up');await h.settle();
  assert.deepEqual(h.searches(),['pikachu team up']);assert.equal(h.value.draft.relaxed,undefined);
});
test('a follow-up naming the card on screen by its number checks that card, and a history question gets the note',async()=>{
  const h=harness({});await h.settle();await onScreen(h);
  await h.value.send('the 173/165 one. has the price gone up or down lately?');await h.settle();
  assert.deepEqual(h.checks(),[AR.card_id,AR.card_id]);assert.deepEqual(h.searches(),[]);
  assert.match(answered(h).answer,/doesn't keep its own price history/);assert.equal(answered(h).asked,'the 173/165 one. has the price gone up or down lately?');
  h.value.newChat();await h.settle();assert.equal(answered(h),null,'New Chat clears the answer');
  const again=harness({});await again.settle();await onScreen(again);
  await again.value.send('is 11100 yen a good price for the 173/165? which listing is the best deal?');await again.settle();
  assert.deepEqual(again.checks(),[AR.card_id,AR.card_id]);assert.equal(again.value.notice,'','not a history question');
});
test('anything else goes to the catalog search, not the card on screen: another card, "the other one", a grade',async()=>{
  // Each question is asked with the AR on screen; the full query first. A second try without the question's words is
  // made only when it still names a printing by number. Nothing matched here, so each goes on to the catalog agent,
  // without its PSA grade.
  for(const [text,searches,agent] of [['price of the other one',['of other one'],'price of the other one'],
    ['prices for pikachu SV2A 025/165',['pikachu SV2A 025/165'],'prices for pikachu SV2A 025/165'],
    ['PSA 10 price for the 173/165',['173/165'],'PSA 10 price for the 173/165']]){
    const h=harness({});await h.settle();await onScreen(h);
    await h.value.send(text);await h.settle();
    assert.deepEqual(h.searches(),searches,text);assert.deepEqual(h.checks(),[AR.card_id],text+': no second check of the card on screen');
    assert.deepEqual(h.agent(),[agent],text);
  }
});

// Live persona test (2026-11-26): a first message with a grade, a price or a buying word went to the catalog search
// box. When it matched nothing, the shopper saw "No catalog match" and the chat kept nothing; when the search dropped
// words, it showed unrelated cards (Treasure Tracker for "track this price", Cottonee for "I want to buy this one").
test('a first message with a grade that the catalog search cannot match goes to the catalog agent; the grade is kept for listings',async()=>{
  // The chat records the shopper's own words; the server asks the catalog without the grade (grade_kept). The second
  // column is what the server sends the catalog (chatGrade.withoutPsaGrade).
  for(const [text,agent] of [['Japanese Gengar PSA 9 under $1500, any art is fine','Japanese Gengar under $1500, any art is fine'],
    ['推荐一张1500美元以内的PSA 9日版耿鬼','推荐一张1500美元以内的日版耿鬼'],['Moonbreon PSA 10','Moonbreon'],
    ['Umbreon VMAX alt art PSA 10 Evolving Skies','Umbreon VMAX alt art Evolving Skies'],['リザードン ex SAR 151 PSA10 いくら','リザードン ex SAR 151 いくら'],
    ['Moonbreon PSA 10 slab price','Moonbreon price']]){
    const h=harness({});await h.settle();
    await h.value.send(text);await h.settle();
    assert.deepEqual(h.agent(),[text],text+': the shopper\'s own words');assert.deepEqual(h.gradeKept(),[true],text);
    assert.equal(shared.withoutPsaGrade(text),agent,text);assert.equal(h.value.draft,null,text+': no "No catalog match" box');
    assert.equal(h.value.typedGrade,shared.typedPsaGrade(text),text+': the header shows the grade');
    assert.equal(h.value.flow.grade,shared.typedPsaGrade(text),text+': the grade is kept for the listing check');
    // The answer showed no cards, so there is nothing to choose and no grade note (live walkthrough 2026-12-09).
    assert.equal(h.value.notice||null,null,text+': no grade note after an answer without cards');
  }
  // An answer with cards gets the note, in the shopper's language: Chinese and Japanese messages get it in Chinese or Japanese.
  replyCards=[AR];
  try{
    for(const text of ['Japanese Gengar PSA 9 under $1500, any art is fine','推荐一张1500美元以内的PSA 9日版耿鬼','リザードン ex SAR 151 PSA10 いくら']){
      const h=harness({});await h.settle();await h.value.send(text);await h.settle();
      assert.equal(h.value.notice,shared.localize(shared.gradeNotice(shared.typedPsaGrade(text)),shared.messageLanguage(text)),text);
    }
  }finally{replyCards=[];}
});
test('the kept grade is used when the shopper then checks seller listings for a card',async()=>{
  const h=harness({});await h.settle();
  await h.value.send('Japanese Gengar PSA 9 under $1500');await h.settle();
  const gengar={...AR,card_id:'ja:S8B:271/184:holo',name:'ゲンガーVMAX',set_code:'S8B',collector_number:'271/184'};
  await h.value.researchCard(gengar);await h.settle();
  assert.deepEqual(h.checks(),[gengar.card_id]);assert.match(h.researchQueries()[0],/PSA 9$/);
  h.value.newChat();await h.settle();assert.equal(h.value.flow.grade,'','New Chat drops the typed grade');
});
test('chat refreshes use the selected grade filter before querying either seller service',async()=>{
  const h=harness({}, {shopifyEnabled:true});
  await h.settle();
  await h.value.send('Japanese Gengar PSA 10 under $1500');await h.settle();
  await h.value.researchCard(AR);await h.settle();
  const checkQueries=()=>h.requests.filter(r=>r.operation==='commerce/research').map(r=>r.payload);
  const assertBoth=(queries,grade)=>{
    assert.equal(queries.length,2);
    assert.deepEqual(queries.map(q=>q.platforms.join(',')).sort(),['shopify','snkrdunk,mercari']);
    for(const q of queries)assert.equal(q.query,shared.cardResearchQuery(AR,grade));
  };
  assertBoth(checkQueries(),'PSA 10');
  const selections=[];
  h.setCustomGradeFilter({selectPsaGrade(grade){selections.push(grade);return grade!=='9.5';}});
  await h.settle();
  await h.value.send('refresh offers');await h.settle();
  assertBoth(checkQueries().slice(2),'');
  await h.value.send('actually PSA 9 instead');await h.settle();
  assertBoth(checkQueries().slice(4),'PSA 9');
  await h.value.send('the 173/165 one. has the price gone up or down lately?');await h.settle();
  assertBoth(checkQueries().slice(6),'');
  assert.deepEqual(selections,['9'],'only the explicit grade command changes the filter');
  await h.value.send('PSA 9.5');await h.settle();
  assert.deepEqual(selections,['9','9.5']);
  assert.match(answered(h).answer,/unavailable in the Grade filter/);
  assert.equal(checkQueries().length,8,'unsupported filter grade triggers no new query');
});
test('an exact printing with a grade still opens the printing choice from the catalog search',async()=>{
  const h=harness({'Charizard ex SV3 223/197':[{...AR,card_id:'en:SV3:223/197:holo',name:'Charizard ex',set_code:'SV3',collector_number:'223/197'}]});await h.settle();
  await h.value.send('Charizard ex SV3 223/197 psa 10 on ebay');await h.settle();
  assert.deepEqual(h.agent(),[]);assert.equal(h.value.draft.cards.length,1);assert.equal(h.value.draft.grade,'10');
});
test('alerts, tracking and buying get a plain answer and search nothing; the card on screen stays',async()=>{
  for(const [text,kind] of [['track this price for me','alerts'],['价格降到1200美元的时候提醒我','alerts'],['notify me when it drops below $200','alerts'],
    ['track the price of Charizard 151 SAR','alerts'],['値下がりしたら教えて','alerts'],['I want to buy this one','buying'],['can you buy it for me','buying'],
    ['帮我买这张','buying'],['これを買いたい','buying'],['place an order','buying']]){
    const h=harness({});await h.settle();await onScreen(h);
    await h.value.send(text);await h.settle();
    assert.deepEqual(h.searches(),[],text);assert.deepEqual(h.agent(),[],text);assert.deepEqual(h.checks(),[AR.card_id],text);
    assert.equal(h.value.card?.card_id,AR.card_id,text+': the card on screen stays');
    // Shown as the shopper's line and Pot's answer (fields compared: the hook runs in its own VM context).
    assert.equal(answered(h)?.asked,text,text);assert.equal(answered(h)?.answer,shared.localize(shared.unsupportedAnswer(kind,{sold:false,buyingOptions:false}),shared.messageLanguage(text)),text);
  }
});
test('a buying word that names a card to find is still a search',async()=>{
  for(const text of ['I want to buy a PSA 10 Pikachu','where can I buy Charizard ex SV3 223/197'])assert.equal(shared.unsupportedAsk(text),null,text);
  assert.equal(shared.unsupportedAsk('Treasure Tracker SV8.5 131/131'),null,'a card name is not a tracking request');
});
test('Ask Pot directs buyers to in-app test quotes only for selected supported marketplaces',async()=>{
  for(const [markets,available] of [[['mercari'],true],[['snkrdunk'],true],[['ebay_us'],false]]){
    const h=harness({},{bnsSandboxPreview:true,soldReferenceEnabled:true,selectedMarketSources:markets});
    await h.settle();
    await h.value.send('帮我买这张');await h.settle();
    assert.equal(answered(h).answer.includes('Buy&Ship 测试报价'),available);
    assert.deepEqual(h.checks(),[]);assert.deepEqual(h.agent(),[]);
  }
  const note=shared.localize(shared.priceHistoryNote(),'zh-Hans');
  assert.match(note,/版别.*评级.*PokeInvest/);
  assert.doesNotMatch(shared.priceHistoryNote({sold:false}),/PokeInvest/);
});
test('"has it gone up lately?" about the card on screen gets the price-history note and no new check',async()=>{
  const h=harness({});await h.settle();await onScreen(h);
  await h.value.send('has it gone up lately?');await h.settle();
  assert.deepEqual(h.checks(),[AR.card_id]);assert.deepEqual(h.agent(),[]);assert.match(answered(h).answer,/doesn't keep its own price history/);assert.equal(answered(h).asked,'has it gone up lately?');
});
test('a message that only changes the grade rechecks the card on screen at that grade',async()=>{
  for(const text of ['actually PSA 9 instead','PSA 9','改成PSA 9','PSA9にして']){
    const h=harness({});await h.settle();await onScreen(h);
    await h.value.send(text);await h.settle();
    assert.deepEqual(h.checks(),[AR.card_id,AR.card_id],text);assert.match(h.researchQueries()[1],/PSA 9$/,text);
    assert.deepEqual(h.agent(),[],text);assert.deepEqual(h.searches(),[],text);
  }
  const none=harness({});await none.settle();
  await none.value.send('PSA 10');await none.settle();
  assert.deepEqual(none.searches(),[]);assert.deepEqual(none.agent(),[]);assert.equal(none.value.flow.grade,'10');
  assert.match(answered(none).answer,/Which card or character/);assert.equal(none.value.typedGrade,'10');
  for(const text of ['PSA 9 or 10','PSA 9 Gengar','psa 10 pikachu please'])assert.equal(shared.gradeOnlyChange(text),'',text);
});

// Review of the first version (2026-11-26): requests that are not alerts or purchases, and messages whose meaning
// depends on the grade.
test('keptGrade refuses every negation commerceIntent knows',()=>{
  for(const text of ['Umbreon PSA 10 排除 SAR','Umbreon PSA 10 SAR除外','Umbreon PSA 10 말고','Umbreon PSA 10 제외'])assert.equal(shared.keptGrade(text),'',text);
});
test('card searches, advice, sorting, shipment tracking, links and "no orders" instructions are not alert or buying requests',()=>{
  for(const text of ['ピカチュウ SV2a 173/165。不要下单或付款','皮卡丘 SV2a 173/165。不下单不付款','check out this listing https://jp.mercari.com/item/m123',
    'https://example.com/a?utm_medium=notification','Charizard ex SV4a 349/190 buy it now on ebay','should I buy this?','is it worth it to buy this',
    'would you buy it',"I don't want to buy it yet",'买这张划算吗','これ買うべき？','カードを買ってきた','order these by price','order them by grade',
    '下单之前看看评级','help me track down a PSA 10 Umbreon','do they ship with tracking','remind me which set this was','check out this card'])
    assert.equal(shared.unsupportedAsk(text),null,text);
  for(const text of ['let me know if it drops','tell me when it gets cheaper','keep an eye on this','watch this card for me','降价了告诉我','安くなったら教えて','set a price alert'])
    assert.equal(shared.unsupportedAsk(text),'alerts',text);
  for(const text of ['buy me this','get it for me','代购','帮我拍下','add it to my cart','please buy it'])assert.equal(shared.unsupportedAsk(text),'buying',text);
});
test('a complete card question with a "no orders" instruction still reaches the catalog agent unchanged',async()=>{
  const h=harness({});await h.settle();
  await h.value.send('ピカチュウ SV2a 173/165。不要下单或付款');await h.settle();
  assert.deepEqual(h.agent(),['ピカチュウ SV2a 173/165。不要下单或付款']);assert.equal(h.value.notice,'');
});
test('a grade is never taken out of a message that says what it does not want or names another scale',async()=>{
  for(const text of ['Show me Umbreon but not PSA 10','BGS 9.5 or PSA 10 Umbreon','PSA 10 皮卡丘 排除 SAR']){
    const h=harness({});await h.settle();
    await h.value.send(text);await h.settle();
    assert.deepEqual(h.agent(),[text],text);assert.deepEqual(h.gradeKept(),[false],text);assert.equal(h.value.flow.grade,'',text);assert.doesNotMatch(h.value.notice,/looks for PSA/,text);
  }
});
test('a typed grade reaches the printing choice on screen, and the next printing choice',async()=>{
  const gengar={...AR,card_id:'ja:S8B:271/184:holo',name:'ゲンガーVMAX',set_code:'S8B',collector_number:'271/184'};
  const h=harness({'Gengar VMAX S8b 271/184':[gengar]});await h.settle();
  await h.value.send('Gengar VMAX S8b 271/184 price');await h.settle();
  assert.equal(h.value.draft.grade,'');
  await h.value.send('PSA 9');await h.settle();
  assert.equal(h.value.draft.grade,'9','the box on screen takes the grade');assert.deepEqual(h.checks(),[]);
  const next=harness({'Gengar VMAX S8b 271/184':[gengar]});await next.settle();
  await next.value.send('Japanese Gengar PSA 9 under $1500');await next.settle();
  await next.value.send('Gengar VMAX S8b 271/184 price');await next.settle();
  assert.equal(next.value.draft.grade,'9','a grade typed earlier in the chat');
});
test('the same grade typed twice stays in force',async()=>{
  const h=harness({});await h.settle();
  await h.value.send('Japanese Gengar PSA 9');await h.settle();
  await h.value.send('Gengar PSA 9 under $1500');await h.settle();
  assert.equal(h.value.flow.grade,'9');assert.deepEqual(h.agent(),['Japanese Gengar PSA 9','Gengar PSA 9 under $1500']);assert.deepEqual(h.gradeKept(),[true,true]);
});
test('a grade question about the card on screen that names nothing else rechecks it at that grade',async()=>{
  for(const text of ['how much is a PSA 9?','PSA 9 price?','PSA 9 instead of 10','check PSA 9 instead','只看PSA 9','PSA9でお願い']){
    const h=harness({});await h.settle();await onScreen(h);
    await h.value.send(text);await h.settle();
    assert.deepEqual(h.checks(),[AR.card_id,AR.card_id],text);assert.match(h.researchQueries()[1],/PSA 9$/,text);assert.deepEqual(h.agent(),[],text);
  }
});
test('where seller listings are off, the answers do not point at them',async()=>{
  const h=harness({},{readOnlyOffers:false});await h.settle();
  await h.value.send('track this price for me');await h.settle();
  assert.equal(answered(h).answer,shared.UNSUPPORTED_TEXT_NO_LISTINGS.alerts);
  await h.value.send('Japanese Gengar');await h.settle();
  await h.value.send('PSA 9');await h.settle();
  assert.match(answered(h).answer,/Seller listings are off/);assert.doesNotMatch(answered(h).answer,/Compare buying options/);
});

test('the next message clears an earlier answer pair, and New Chat clears the typed grade from the header',async()=>{
  const h=harness({});await h.settle();await onScreen(h);
  await h.value.send('track this price for me');await h.settle();assert.ok(answered(h));
  await h.value.send('PSA 9');await h.settle();
  assert.equal(answered(h).asked,'PSA 9');assert.match(answered(h).answer,/filtered to PSA 9 claims/);assert.equal(h.value.typedGrade,'9');
  h.value.newChat();await h.settle();assert.equal(answered(h),null);assert.equal(h.value.typedGrade,'');
});

test('the answers name only what the page shows: Recent sales and Store checkout when enabled',()=>{
  assert.doesNotMatch(shared.unsupportedAnswer('buying',{sold:false,buyingOptions:false}),/Store checkout/);
  assert.match(shared.unsupportedAnswer('buying'),/Store checkout/);assert.match(shared.unsupportedAnswer('buying'),/Listing details & photos/);
  assert.doesNotMatch(shared.unsupportedAnswer('alerts',{sold:false}),/sold prices/);assert.match(shared.unsupportedAnswer('alerts'),/recent sold prices/);
  assert.doesNotMatch(shared.priceHistoryNote({sold:false}),/Recent sales/);assert.match(shared.priceHistoryNote(),/Recent sales/);
  assert.doesNotMatch(shared.priceHistoryNote({listings:false}),/Compare buying options/);
});
test('a new seller-listing check clears an older answer pair',async()=>{
  const h=harness({});await h.settle();await onScreen(h);
  await h.value.send('track this price for me');await h.settle();assert.ok(answered(h));
  await h.value.researchCard(AR);await h.settle();
  // The answer is kept in the chat (localTurn.cjs); nothing is shown beside the new check.
  assert.equal(h.value.localTurn,null,'Compare buying options again clears the earlier answer');
  assert.ok(h.value.thread.messages.some(m=>m.role==='assistant'&&m.local==='unsupported'),'the answer stays in the chat');
});
test('a typed grade in an exact printing question shows in the header',async()=>{
  const h=harness({'pikachu SV2A 173/165':[AR]});await h.settle();
  await h.value.send('pikachu SV2A 173/165 PSA 9 price');await h.settle();
  assert.equal(h.value.draft.grade,'9');assert.equal(h.value.typedGrade,'9');
});

test('the answer pair is written in the shopper\'s language: Chinese and Japanese answers, English stays English',async()=>{
  for(const [text,start] of [['帮我买这张',/^Pot 目前还不能帮你买卡/],['幫我買這張',/^Pot 目前還不能幫你買卡/],['値下がりしたら教えて',/^Pot はまだ価格の追跡/],['I want to buy this one',/^Pot can't buy a card/]]){
    const h=harness({});await h.settle();await onScreen(h);
    await h.value.send(text);await h.settle();
    assert.match(answered(h).answer,start,text);
  }
  const g=harness({});await g.settle();await onScreen(g);
  await g.value.send('改成PSA 9');await g.settle();assert.match(answered(g).answer,/^这张卡的卖家报价现在只显示标注 PSA 9 的。$/);
  // A message with no sign of a language ("PSA 9") keeps the chat's: here, the shopper wrote in Chinese before.
  const k=harness({});await k.settle();
  await k.value.send('推荐日版耿鬼');await k.settle();await k.value.researchCard(AR);await k.settle();
  await k.value.send('PSA 9');await k.settle();assert.equal(answered(k).lang,'zh-Hans');assert.match(answered(k).answer,/^这张卡的卖家报价/);
});
test('Traditional Chinese buying and alert requests get the answer; advice, sorting and everyday 別 words do not',()=>{
  for(const text of ['幫我買這張','我要買這張','追蹤價格','降價了告訴我','代購','帮我拍下'])assert.ok(shared.unsupportedAsk(text),text);
  for(const text of ['有便宜的告訴我','比較便宜的版本告訴我一下','幫我拍一張照片','幫我拍賣','幫我買哪張比較好？','我要買這張嗎？','給我買的建議','代購哪家好','別幫我買'])
    assert.equal(shared.unsupportedAsk(text),null,text);
  for(const text of ['別のカードでPSA 10','特別イラストのピカチュウ PSA 10','特別版的PSA 10皮卡丘','PSA 10 别的版本'])assert.equal(shared.keptGrade(text),'10',text);
  assert.equal(shared.keptGrade('别买 PSA 10'),'');
});

// Cross-check the outbound listing query as well as the header. A catalog miss
// can otherwise leave a filter behind even when chat-send preserved the words.
for (const text of ['别买 PSA 10', 'PSA 10じゃないカード', '唔要 PSA 10 嘅卡',
  '卡号 173/165，PSA 9 或 10', 'PSA 9 or better under $100',
  'What does https://cards.example.invalid/item/PSA10 mean?']) {
  test('no exact grade is selected from ' + text, async () => {
    const h = harness({});
    await h.settle();
    await h.value.send(text);
    await h.settle();
    const header = h.value.typedGrade;
    await h.value.researchCard(AR);
    await h.settle();
    assert.deepEqual({
      header,
      kept: h.gradeKept().includes(true),
      sellerGrade: h.researchQueries().some(query => /PSA \d/.test(query)),
    }, {header: '', kept: false, sellerGrade: false});
  });
}

test('explicitly withdrawing the last grade stops the next seller check using it', async () => {
  for (const text of ['not PSA 9', "I don't want PSA 9 anymore", '我不想要 PSA 9']) {
    const h = harness({});
    await h.settle();
    await h.value.send('PSA 9');
    await h.settle();
    await h.value.send(text);
    await h.settle();
    await h.value.researchCard(AR);
    await h.settle();
    assert.doesNotMatch(h.researchQueries().at(-1), /PSA 9/, text);
  }
});

test('a sentence-final period leaves the requested grade available for listings', async () => {
  const h = harness({});
  await h.settle();
  await h.value.send('English card PSA 9.');
  await h.settle();
  assert.equal(h.value.typedGrade, '9');
});

test('a decimal whole grade starts a conversation the same way as the integer grade', async () => {
  const h = harness({});
  await h.settle();
  await h.value.send('PSA 9.0');
  await h.settle();
  assert.deepEqual([h.value.error, h.value.typedGrade, answered(h)?.asked], ['', '9', 'PSA 9.0']);
});

for (const text of ['可以幫我買這張嗎？', 'would you buy it for me?']) {
  test('polite purchase request answers in place: ' + text, async () => {
    const h = harness({});
    await h.settle();
    await onScreen(h);
    await h.value.send(text);
    await h.settle();
    assert.equal(answered(h)?.answer, shared.localize(
      shared.unsupportedAnswer('buying', {buyingOptions: false}), shared.messageLanguage(text)));
    assert.equal(h.value.card?.card_id, AR.card_id);
    assert.deepEqual(h.searches(), []);
    assert.deepEqual(h.agent(), []);
  });
}

for (const [text, kind] of [['提醒我一下，這張是哪一版？', 'alerts'], ['唔好幫我買呢張', 'buying']]) {
  test('preserve the request without an unrelated capability answer: ' + text, async () => {
    const h = harness({});
    await h.settle();
    await onScreen(h);
    await h.value.send(text);
    await h.settle();
    assert.notEqual(answered(h)?.answer, shared.localize(
      shared.unsupportedAnswer(kind, {buyingOptions: false, sold: false}), shared.messageLanguage(text)));
  });
}

test('a neutral grade reply inherits Traditional Chinese from the preceding local message', async () => {
  const h = harness({});
  await h.settle();
  await h.value.send('幫我買這張');
  await h.settle();
  assert.equal(answered(h).lang, 'zh-Hant');
  await h.value.send('PSA 9');
  await h.settle();
  assert.equal(answered(h).lang, 'zh-Hant');
});

test('a card question with a grade still reaches the catalog when seller listings are off', async () => {
  const h = harness({}, {readOnlyOffers: false});
  await h.settle();
  await h.value.send('English card PSA 9');
  await h.settle();
  assert.deepEqual(h.agent(), ['English card PSA 9']);
  assert.equal(h.value.sheet, null);
  assert.deepEqual(h.checks(), []);
});

for (const text of ['這張卡的價格走勢如何？', 'このカードの価格は上がった？']) {
  test('price history about the card on screen gets the local history answer: ' + text, async () => {
    const h = harness({});
    await h.settle();
    await onScreen(h);
    await h.value.send(text);
    await h.settle();
    assert.equal(answered(h)?.answer,
      shared.localize(shared.priceHistoryNote({sold: false}), shared.messageLanguage(text)));
    assert.equal(h.value.card?.card_id, AR.card_id);
  });
}

test('Cantonese conditional price alert keeps the card and receives the Traditional answer', async () => {
  const h = harness({});
  await h.settle();
  await onScreen(h);
  await h.value.send('如果平咗就通知我');
  await h.settle();
  assert.equal(answered(h).answer, shared.localize(shared.unsupportedAnswer('alerts', {sold: false}), 'zh-Hant'));
  assert.equal(h.value.card?.card_id, AR.card_id);
  assert.deepEqual(h.agent(), []);
});

test('nickname and budget remain intact in a mixed first message with an explicit grade', async () => {
  const text = 'Moonbreon PSA 9 under $80';
  const h = harness({});
  await h.settle();
  await h.value.send(text);
  await h.settle();
  assert.deepEqual(h.agent(), [text]);
  assert.deepEqual(h.gradeKept(), [true]);
  assert.equal(shared.withoutPsaGrade(text), 'Moonbreon under $80');
});

for (const text of ['not PSA 10', '不要 PSA 10']) {
  test('a fresh exclusion leaves the listing grade empty: ' + text, async () => {
    const h = harness({});
    await h.settle();
    await h.value.send(text);
    await h.settle();
    assert.deepEqual(h.agent(), [text]);
    assert.deepEqual(h.gradeKept(), [false]);
    assert.equal(h.value.typedGrade, '');
  });
}

async function selectPrintingFromSearch() {
  const query = 'Sample card XA1 173/165';
  const card = {...AR, name: 'Sample card', set_code: 'XA1', card_id: 'ja:XA1:173/165:holo'};
  const h = harness({[query]: [card]});
  await h.settle();
  await h.value.send(query + ' price');
  await h.settle();
  assert.equal(h.value.thread, null);
  await h.value.researchCard(h.value.draft.cards[0]);
  await h.settle();
  h.value.setSheet(null);
  await h.settle();
  assert.equal(h.value.card?.card_id, card.card_id);
  assert.equal(h.value.thread?.workspace, null);
  return {h, card};
}

test('buying advice about the selected printing retains a printing reference', async () => {
  const {h, card} = await selectPrintingFromSearch();
  const before = h.requests.length;
  await h.value.send('should I buy this?');
  await h.settle();
  const operations = h.requests.slice(before);
  const referencesPrinting = operations.some(({payload}) =>
    JSON.stringify(payload).includes(card.card_id) || JSON.stringify(payload).includes(card.collector_number));
  assert.ok(referencesPrinting || h.value.card?.card_id === card.card_id,
    'the advice turn lost the selected printing in both the UI and its requests');
});

test('an instruction to purchase the same selected printing gets the local buying answer', async () => {
  const {h, card} = await selectPrintingFromSearch();
  const before = h.requests.length;
  await h.value.send('please buy it for me');
  await h.settle();
  assert.equal(answered(h)?.answer, shared.unsupportedAnswer('buying', {buyingOptions: false}));
  assert.equal(h.value.card?.card_id, card.card_id);
  assert.deepEqual(asked(h, before), []);
});


test('a reminder about the selected printing shows its catalog facts without another lookup', async () => {
  const {h, card} = await selectPrintingFromSearch();
  const before = h.requests.length;
  await h.value.send('提醒我一下，這張是哪一版？');
  await h.settle();
  assert.equal(answered(h)?.answer, [card.name, card.set_code, card.collector_number, 'Holo'].join(' · '));
  assert.equal(h.value.card?.card_id, card.card_id);
  assert.deepEqual(asked(h, before), []);
});

test('a withdrawal overrides the saved grade in the header and next listing query for this chat', async () => {
  const saved = {...conversation(), workspace: {version: 1, result: {preferences: {grade_company: 'PSA', grade_value: '9'}}}};
  const h = harness({}, {}, saved);
  await h.settle();
  assert.equal(h.value.gradeBrief, 'PSA 9');
  await h.value.send('not PSA 9');
  await h.settle();
  assert.equal(h.value.gradeBrief, 'Any grade · this chat');
  assert.equal(h.value.gradePreference, 'PSA 9', 'the saved preference is still available in settings');
  await h.value.researchCard(AR);
  await h.settle();
  assert.doesNotMatch(h.researchQueries().at(-1), /PSA 9/);
});


test('a price or collector number beside an exact grade never becomes the other end of a grade range', async () => {
  for (const text of ['Pikachu SV2A 173/165 PSA 9 and 1500 yen max', 'Pikachu PSA 9 and 5 USD max',
    'Sample card PSA 9 or 5/165', 'Sample card 3/5 or PSA 9', 'Please find Pikachu PSA 9 and 2 copies if possible']) {
    const h = harness({});
    await h.settle();
    await h.value.send(text);
    await h.settle();
    assert.equal(h.value.typedGrade, '9', text);
    assert.deepEqual(h.gradeKept(), [true], text);
  }
  for (const text of ['PSA 9 or 10', 'PSA 9 and 5', '8.5 to PSA 9', 'PSA 9 或 10']) {
    assert.equal(shared.keptGrade(text), '', text);
  }
});

test('asking for history at a grade keeps the selected card and makes no listing request', async () => {
  const h = harness({});
  await h.settle();
  await onScreen(h);
  const before = h.requests.length;
  await h.value.send('PSA 9 price history?');
  await h.settle();
  assert.equal(answered(h)?.answer, shared.priceHistoryNote({sold: false}));
  assert.equal(h.value.card?.card_id, AR.card_id);
  assert.deepEqual(asked(h, before), []);
});

test('a selection phrase next to a product URL retains the research link', () => {
  const {productUrl} = require('./commerceSamples.cjs');
  for (const command of ['select 1', 'pick variant 2']) {
    const text = command + ' ' + productUrl;
    assert.deepEqual(shared.commerceIntent(text), {kind: 'research', text, product_urls: [productUrl]});
  }
});

test('a future price or restock alert in Chinese keeps the selected card', async () => {
  assert.equal(shared.unsupportedAsk('提醒我這張卡現在有貨嗎？'), null);
  for (const [text, language] of [
    ['价格低于100元时通知我', 'zh-Hans'],
    ['如果價格低過100元，請通知我', 'zh-Hant'],
    ['提醒我價格低於100元的時候再看', 'zh-Hant'],
    ['补货时提醒我', 'zh-Hans'],
    ['有貨的時候通知我', 'zh-Hant'],
    ['現在沒貨，補貨時通知我', 'zh-Hant'],
  ]) {
    const h = harness({});
    await h.settle();
    await onScreen(h);
    const before = h.requests.length;
    await h.value.send(text);
    await h.settle();
    assert.equal(answered(h)?.answer, shared.localize(shared.unsupportedAnswer('alerts', {sold: false}), language), text);
    assert.equal(h.value.card?.card_id, AR.card_id);
    assert.deepEqual(asked(h, before), []);
  }
});


test('a failed preference save preserves a withdrawn grade until a save succeeds', async () => {
  const saved = {...conversation(), workspace:{version:1, result:{preferences:{grade_company:'PSA',grade_value:'9'}}}};
  let fail = true;
  const h = harness({}, {}, saved, (thread, {action}) => {
    if (fail) throw Error('preference save failed');
    return {...thread,version:thread.version+1,workspace:{version:2,result:{preferences:action.preferences}}};
  });
  await h.settle();
  await h.value.send('not PSA 9');
  await h.settle();
  assert.equal(h.value.gradeBrief,'Any grade · this chat');
  await h.value.updatePreferences(100,'USD','PSA 8','HK','');
  await h.settle();
  assert.match(h.value.error,/preference save failed/);
  assert.equal(h.value.gradeBrief,'Any grade · this chat');
  await h.value.researchCard(AR);
  await h.settle();
  assert.doesNotMatch(h.researchQueries().at(-1),/PSA/);
  fail = false;
  await h.value.updatePreferences(100,'USD','PSA 8','HK','');
  await h.settle();
  assert.equal(h.value.gradeBrief,'PSA 8');
  await h.value.researchCard(AR);
  await h.settle();
  assert.match(h.researchQueries().at(-1),/PSA 8$/);
});

test('a script-neutral species after a local Traditional turn keeps the next neutral reply Traditional', async () => {
  const original = {...conversation(), messages:[{id:'user-original',role:'user',text:'Show me cards',language:'en'}]};
  const h = harness({}, {}, original);
  await h.settle();
  await h.value.send('幫我買這張');
  await h.settle();
  assert.equal(answered(h).lang,'zh-Hant');
  await h.value.send('耿鬼');
  await h.settle();
  assert.deepEqual(h.agent(),['耿鬼']);
  await h.value.send('PSA 9');
  await h.settle();
  assert.equal(answered(h).lang,'zh-Hant');
});

test('a newer typed turn on refresh sets the language of the next neutral reply', async () => {
  const original = {...conversation(), messages:[{id:'u1',role:'user',text:'Show me cards',language:'en'}]};
  const h = harness({}, {}, original);
  await h.settle();
  await h.value.send('幫我買這張');
  await h.settle();
  await h.value.refreshConversation(); // No new user turn; the local language still applies.
  await h.settle();
  await h.value.send('PSA 9');
  await h.settle();
  assert.equal(answered(h).lang,'zh-Hant');
  h.replaceServer({...original,version:2,messages:[...original.messages,
    {id:'u2',role:'user',text:'ピカチュウが欲しい',language:'ja'},{id:'a2',role:'assistant',text:'どのカードですか？'}]});
  await h.value.refreshConversation();
  await h.settle();
  await h.value.send('PSA 8');
  await h.settle();
  assert.equal(answered(h).lang,'ja');
});

test('a shopper asking for both a purchase and a price alert gets both limits without sending a request', async () => {
  for (const text of [
    'Please buy it for me and notify me when the price drops below $45.',
    'Notify me if the price drops and would you buy it for me?',
    '可以幫我買這張嗎？降價時通知我。',
    '如果降到100元通知我，也可以幫我買這張嗎？',
  ]) {
    const h = harness({});
    await h.settle();
    const initialRequests = h.requests.length;
    await h.value.send(text);
    await h.settle();
    assert.deepEqual(asked(h, initialRequests), [], text);
    assert.equal(shared.unsupportedAsk(text), 'buying_and_alerts');
    assert.equal(answered(h).answer, shared.localize(shared.unsupportedAnswer('buying_and_alerts'), shared.messageLanguage(text)));
  }
  assert.equal(shared.unsupportedAsk('Should I buy this, and notify me if the price drops?'), 'alerts');
  for (const listings of [true, false]) {
    const answer = shared.unsupportedAnswer('buying_and_alerts', {listings});
    assert.match(answer, /can't buy a card for you/i);
    assert.match(answer, /track prices or send alerts/i);
    assert.equal(answer.includes('Compare buying options'), listings);
    for (const lang of ['zh-Hans', 'zh-Hant', 'ja']) assert.doesNotMatch(shared.localize(answer, lang), /can't buy/);
  }
});

test('a mistyped standalone grade gets local guidance and keeps the current grade until corrected', async () => {
  const h = harness({});
  await h.settle();
  await h.value.send('PSA 9');
  await h.settle();
  const initialRequests = h.requests.length;
  for (const text of ['PSA 12', 'PSA 0', 'PSA 11', 'PSA 10.5', 'PSA 9.7', 'PSA -1']) {
    await h.value.send(text);
    await h.settle();
    assert.match(answered(h).answer, /PSA grade from 1 to 10/);
    assert.equal(h.value.typedGrade, '9', text);
    assert.equal(h.value.flow.grade, '9', text);
  }
  await h.value.send('Go with PSA 8.5 please');
  await h.settle();
  assert.equal(h.value.typedGrade, '8.5');
  assert.match(answered(h).answer, /Got it: PSA 8.5/);
  assert.deepEqual(asked(h, initialRequests), []);
  for (const text of ['not PSA 10', 'PSA 9 or 10', 'PSA 12345678', 'PSA 12 Pikachu', 'PSA 12%', 'https://example.invalid/PSA12']) {
    assert.equal(shared.requestedStandaloneGrade(text), undefined, text);
  }
});

test('applying a delivered budget from new or explorer-only chat starts its actual brief before saving exact preferences',async()=>{
  for(const existing of [null,conversation()]){
    const workspace={version:1,result:{preferences:{}}};
    const h=harness({}, {}, existing, (thread,{action})=>({...thread,version:thread.version+1,
      workspace:{version:2,result:{preferences:action.preferences}}}),workspace);
    await h.settle();
    await h.value.updatePreferences(15000,'USD','','US','CA',true);
    await h.settle();
    assert.equal(h.value.budget,15000);assert.equal(h.value.budgetCurrency,'USD');
    const writes=h.requests.filter(r=>['chat-create','chat-send','chat-action'].includes(r.operation));
    assert.deepEqual(writes.map(r=>r.operation),['chat-send','chat-action']);
    assert.equal(writes.at(-2).payload.id,writes.at(-1).payload.id);
    assert.equal(writes.at(-1).payload.action.preferences.budget_minor,15000);
  }
});

test('a grade change written while another tab wrote the chat is sent again and kept, and eBay words stay on the page', async () => {
  const h = harness({});
  await h.settle();
  await h.value.send('Pikachu ex');await h.settle();
  noteConflicts = 1;
  await h.value.send('actually PSA 9');await h.settle();
  assert.equal(noteConflicts, 0);
  assert.equal(h.value.typedGrade, '9', 'the chat keeps the grade');
  assert.equal(h.value.localTurn, null, 'kept, not shown as unsaved');
  assert.equal(h.requests.filter(r => r.operation === 'chat-action' && r.payload.action?.type === 'note').length, 2);
  const notes = h.requests.length;
  const messages = h.value.thread.messages.length;
  await h.value.send('can you buy it on ebay for me?');await h.settle();
  assert.deepEqual(h.requests.slice(notes).map(r => r.operation), ['chat-action'], 'read into the request');
  assert.equal(h.value.thread.messages.length, messages, 'its words are not kept');
  assert.match(answered(h).answer, /Pot can't buy a card for you/);
  assert.equal(h.value.localTurn.asked, 'can you buy it on ebay for me?', 'shown beside the message, unsaved');
});

test('a grade typed in the chat outranks the saved grade at every seller check and a withdrawal, until preferences are saved', async () => {
  const saved = {...conversation(), workspace:{version:1, result:{preferences:{grade_company:'PSA',grade_value:'9'}}}};
  const h = harness({}, {}, saved, (thread, {action}) =>
    ({...thread,version:thread.version+1,workspace:{version:2,result:{preferences:action.preferences}}}));
  await h.settle();
  await h.value.send('actually PSA 10');await h.settle();
  assert.equal(h.value.gradeBrief, 'PSA 10 · this chat');
  await h.value.researchCard(AR);await h.settle();
  assert.match(h.researchQueries().at(-1), /PSA 10/);
  assert.equal(h.value.flow.grade, '10');
  await h.value.send('not PSA 10');await h.settle();
  assert.equal(h.value.gradeBrief, 'Any grade · this chat', 'withdrawing the chat grade, not the saved one');
  assert.equal(h.value.flow.grade, '', 'the card on screen stops filtering to the withdrawn chat grade');
  await h.value.researchCard(AR);await h.settle();
  assert.doesNotMatch(h.researchQueries().at(-1), /PSA/);
  await h.value.updatePreferences(100,'USD','PSA 8','HK','');await h.settle();
  assert.equal(h.value.gradeBrief, 'PSA 8');
  await h.value.researchCard({...AR, card_id:'ja:SV2A:172/165:holo', collector_number:'172/165'});await h.settle();
  assert.match(h.researchQueries().at(-1), /PSA 8/, 'saved preferences replace the chat grade');
});

test('a withdrawal of the chat grade that never reaches the server still stops the card on screen filtering to it', async () => {
  const saved = {...conversation(), workspace:{version:1, result:{preferences:{grade_company:'PSA',grade_value:'9'}}}};
  const h = harness({}, {}, saved);
  await h.settle();
  await h.value.send('actually PSA 10');await h.settle();
  await h.value.researchCard(AR);await h.settle();
  assert.equal(h.value.flow.grade, '10');
  sendFailures = 1;
  await h.value.send('not PSA 10');await h.settle();
  assert.equal(sendFailures, 0, 'the message was sent and refused');
  assert.equal(h.value.flow.grade, '', 'the chat grade (10) is withdrawn on screen, not the saved one (9)');
});
