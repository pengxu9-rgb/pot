'use strict';
// Live persona test (2026-11-13): price questions returned "No catalog match". This drives the real shopper hooks
// (only navigation and IO are substituted) to check where each question goes: the catalog search (full query, then
// once without the question's words), or a check of the card already on screen.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const localRequire=createRequire(path.resolve(__dirname,'../package.json')),ts=localRequire('typescript');
const AR={card_id:'ja:SV2A:173/165:holo',language:'ja',set_code:'SV2A',collector_number:'173/165',variant:'holo',name:'ピカチュウ',rarity:'Illustration rare'};
const conversation=()=>({id:'current-chat',version:1,title:'Pikachu',createdAt:1,updatedAt:2,expiresAt:Date.now()+60000,busy:false,messages:[],workspace:null});

function harness(catalog){
  const cells=[],effects=[],requests=[],modules=new Map();let cursor=0,dirty=true,value,desired=null;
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
    if(operation==='chat-create'||operation==='chat-get')return conversation();
    if(operation==='catalog/search')return{cards:structuredClone(catalog[payload.q]||[]),total:(catalog[payload.q]||[]).length};
    // A seller check is recorded and then fails, so the next question can be asked.
    if(operation==='commerce/research')throw Object.assign(Error('synthetic seller check failure'),{code:'commerce_unavailable'});
    throw Error('Unexpected request: '+operation);
  }
  function load(relative){
    const filename=path.resolve(__dirname,'../src/components/creator/pokemon',relative);
    if(modules.has(filename))return modules.get(filename);
    const moduleValue={exports:{}},compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    vm.runInNewContext(compiled,{exports:moduleValue.exports,module:moduleValue,require(id){
      if(id==='./useShopifyCatalog')return require('./helpers/disabledShopifyHook.cjs');
      if(id==='./useSoldReference')return require('./helpers/disabledSoldReferenceHook.cjs');
      if(id==='react')return React;
      if(id==='next/navigation')return{useRouter:()=>({replace(){}}),useSearchParams:()=>({get:()=>desired})};
      if(id==='../../pokemonClient')return{pokemonApi:api};
      if(id==='../live/useCommerceFlow')return load('live/useCommerceFlow.ts');
      if(id==='../live/useConversationCommerce')return load('live/useConversationCommerce.ts');
      if(id.startsWith('@/lib/'))return localRequire(path.resolve(__dirname,'../src/lib',id.slice('@/lib/'.length)));
      throw Error('Unexpected import: '+id);
    },AbortController,Date,Set,Map,Error,crypto:require('node:crypto').webcrypto,setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t;},clearTimeout,
      window:{history:{replaceState(){}}}});
    modules.set(filename,moduleValue.exports);return moduleValue.exports;
  }
  const useMobileAgent=load('shopper/useMobileAgent.ts').default;
  const options={browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk','mercari']};
  function render(){cursor=0;dirty=false;value=useMobileAgent(options);while(effects.length)effects.shift()();return value;}
  async function settle(){for(let i=0;i<40;i++){if(dirty)render();await new Promise(resolve=>setImmediate(resolve));}if(dirty)render();return value;}
  const searches=()=>requests.filter(r=>r.operation==='catalog/search').map(r=>r.payload.q);
  const checks=()=>requests.filter(r=>r.operation==='commerce/research').map(r=>r.payload.card_id);
  return{requests,searches,checks,settle,get value(){return value;}};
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
  assert.match(h.value.notice,/doesn't record price history/);
  h.value.newChat();await h.settle();assert.equal(h.value.notice,'','New Chat clears the note');
  const again=harness({});await again.settle();await onScreen(again);
  await again.value.send('is 11100 yen a good price for the 173/165? which listing is the best deal?');await again.settle();
  assert.deepEqual(again.checks(),[AR.card_id,AR.card_id]);assert.equal(again.value.notice,'','not a history question');
});
test('anything else goes to the catalog search, not the card on screen: another card, "the other one", a grade',async()=>{
  // Each question is asked with the AR on screen; the full query first, a second try only when it differs.
  for(const [text,searches] of [['price of the other one',['of other one','other one']],['prices for pikachu SV2A 025/165',['pikachu SV2A 025/165']],
    ['PSA 10 price for the 173/165',['173/165']]]){
    const h=harness({});await h.settle();await onScreen(h);
    await h.value.send(text);await h.settle();
    assert.deepEqual(h.searches(),searches,text);assert.deepEqual(h.checks(),[AR.card_id],text+': no second check of the card on screen');
  }
});
