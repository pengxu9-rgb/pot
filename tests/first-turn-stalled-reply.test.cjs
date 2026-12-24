'use strict';
// Live demo test (2026-11-17): the first message after a page load stayed "thinking" for minutes. chat-send had
// answered 200 in 4.1 s at both Pot services and the chat had recorded the answer (a reload showed it), but the reply
// never reached the page and the page waited on it with no limit. These drive the real shopper hooks.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const ROOT=path.resolve(__dirname,'..');
const localRequire=createRequire(path.resolve(ROOT,'package.json')),ts=localRequire('typescript');
const samples=require(path.resolve(ROOT,'tests/commerceSamples.cjs'));
const CARD={card_id:'ja:SV2A:173/165:holo',language:'ja',set_code:'SV2A',collector_number:'173/165',variant:'holo',name:'ピカチュウ',rarity:'AR'};
function harness({getDelays=[],researchDelay=30,busyAfter=false,researchError=null,stallSend=false,stallGet=false,otherWriter=0,stallGets=0,recordOnSend=true,stallAction=false,workspace=null,sendError=null,answerCards=false}={}){
  const cells=[],effects=[],requests=[],modules=new Map();let cursor=0,dirty=true,value,desired=null,version=1,recorded=false,gets=0;
  const React={
    useState(initial){const i=cursor++;if(!cells[i])cells[i]={value:typeof initial==='function'?initial():initial};return[cells[i].value,next=>{cells[i].value=typeof next==='function'?next(cells[i].value):next;dirty=true;}];},
    useRef(initial){const i=cursor++;if(!cells[i])cells[i]={current:initial};return cells[i];},
    useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}},
    useCallback(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))cells[i]={deps,value:fn};return cells[i].value;}
  };
  let id='new-chat';
  const conv=()=>({id,version,title:'PSA 10',createdAt:1,updatedAt:2,expiresAt:Date.now()+60000,busy:false,messages:[],workspace});
  const wait=(ms,signal)=>new Promise((resolve,reject)=>{const t=setTimeout(resolve,ms);signal?.addEventListener('abort',()=>{clearTimeout(t);reject(signal.reason||Error('aborted'));},{once:true});});
  async function api(operation,payload,signal){
    requests.push({operation,at:Date.now(),version:payload?.conversation?.version,payload});
    if(signal?.aborted)throw signal.reason||Error('Request aborted');
    if(operation==='bootstrap')return{synthetic_demo:false};
    if(['bookmark-list','chat-list'].includes(operation))return[];
    if(operation==='bookmark-add')return{};
    // The first question or seller check makes the chat, under the id the page chose.
    const made=payload?.create?payload:payload?.conversation?.create?payload.conversation:null;
    if(made){id=made.id;version=made.version;}
    if(operation==='chat-cancel')return{cancellation_requested:true};
    if(operation==='chat-send'&&sendError)throw sendError;
    if(operation==='chat-action'&&stallAction)return new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason),{once:true}));
    if(operation==='chat-send'&&stallSend){if(recordOnSend){version+=2;recorded=true;}return new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason),{once:true}));}
    if(operation==='chat-send'){if(payload.version!==version)throw Object.assign(Error('This chat changed. Resume it before continuing.'),{code:'chat_version_conflict'});version++;return {...conv(),messages:[{id:'answer',role:'assistant',status:'accepted',text:'Catalog answer',createdAt:3,...(answerCards?{cards:[CARD]}:{})}]};}
    if(operation==='chat-get'){if(stallGet||stallGets-->0)return new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason),{once:true}));await wait(getDelays.length?getDelays.shift():0,signal);gets++;
      // otherWriter: another tab's turn is in the chat; for the first `otherWriter` reads it is the only new turn.
      const theirs=otherWriter?[{id:'bu',role:'user',status:'accepted',text:'Charizard from another tab',createdAt:2},{id:'ba',role:'assistant',status:'accepted',text:'Answer to the other tab',createdAt:2}]:[];
      const ours=recorded&&gets>otherWriter?[{id:'u',role:'user',status:'accepted',text:'Recommend Japanese Pikachu cards',createdAt:2},{id:'answer',role:'assistant',status:'accepted',text:'Catalog answer',createdAt:3}]:[];
      return {...conv(),busy:busyAfter,messages:[...theirs,...ours]};}
    if(operation==='commerce/research'){await wait(researchDelay,signal);if(researchError)throw researchError;version+=2;return {...samples.research(),card_id:CARD.card_id};}
    throw Error('Unexpected request: '+operation);
  }
  function load(relative){
    const filename=path.resolve(ROOT,'src/components/creator/pokemon',relative);
    if(modules.has(filename))return modules.get(filename);
    const moduleValue={exports:{}},compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    vm.runInNewContext(compiled,{exports:moduleValue.exports,module:moduleValue,require(id){
      if(id==='./useShopifyCatalog')return require(path.resolve(ROOT,'tests/helpers/disabledShopifyHook.cjs'));
      if(id==='./useSoldReference')return require(path.resolve(ROOT,'tests/helpers/disabledSoldReferenceHook.cjs'));
      if(id==='react')return React;
      if(id==='next/navigation')return{useRouter:()=>({replace(){}}),useSearchParams:()=>({get:()=>desired})};
      if(id==='../../pokemonClient')return{pokemonApi:api};
      if(id==='../live/useCommerceFlow')return load('live/useCommerceFlow.ts');
      if(id==='../live/useConversationCommerce')return load('live/useConversationCommerce.ts');
      if(id.startsWith('@/lib/'))return localRequire(path.resolve(ROOT,'src/lib',id.slice('@/lib/'.length)));
      throw Error('Unexpected import: '+id);
    },AbortController,Date,Set,Map,Error,crypto:require('node:crypto').webcrypto,setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t;},clearTimeout,
      // The browser updates useSearchParams after replaceState, which re-runs the conversation effect.
      window:{history:{replaceState(_s,_t,url){desired=new URL(url,'https://x').searchParams.get('conversation');dirty=true;}}}});
    modules.set(filename,moduleValue.exports);return moduleValue.exports;
  }
  const useMobileAgent=load('shopper/useMobileAgent.ts').default;
  const options={readOnlyOffers:true,readOnlySources:['snkrdunk','mercari']};
  function render(){cursor=0;dirty=false;value=useMobileAgent(options);while(effects.length)effects.shift()();return value;}
  async function settle(ms=0){const end=Date.now()+ms;for(let i=0;i<60||Date.now()<end;i++){if(dirty)render();await new Promise(r=>setTimeout(r,ms?20:0));}if(dirty)render();return value;}
  return{requests,settle,get value(){return value;}};
}
const ops=h=>h.requests.map(r=>r.operation).filter(o=>!['bootstrap','bookmark-list','chat-list'].includes(o));

test('a first message whose reply never arrives shows the recorded answer after a short wait',async()=>{
  const h=harness({stallSend:true});await h.settle();
  const began=Date.now();const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(13500);
  assert.equal(h.value.pending,'','no longer thinking');
  assert.ok(Date.now()-began<14500);
  assert.equal(h.value.thread.messages.at(-1).text,'Catalog answer','the answer the server recorded');
  assert.equal(h.value.error,'');assert.equal(h.value.ready,true);
  assert.deepEqual(ops(h),['chat-send','chat-get'],'one recovery read');
  await p;
  await h.value.send('What makes this card rare?');await h.settle(300);
  assert.equal(h.requests.filter(r=>r.operation==='chat-send').length,2,'the page is usable again');
});

test('when neither the reply nor the chat can be read, the turn ends with a message and Refresh',async()=>{
  const h=harness({stallSend:true,stallGet:true});await h.settle();
  const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(58000);
  assert.equal(h.value.pending,'agent','still waiting before the limit');
  await h.settle(9000);
  assert.equal(h.value.pending,'','the wait ended');assert.equal(h.value.ready,false,'Refresh is offered');
  assert.ok(h.value.thread?.id,'the new chat is the page\'s, so Refresh can open it');
  assert.equal(h.value.error,'This reply is taking too long to arrive. Refresh the conversation to see it.');
  await p;
});

test('a newer chat written by another tab is not shown as this message\'s answer',async()=>{
  // The first two recovery reads see only the other tab's turn; the third sees this turn's own message and answer.
  const h=harness({stallSend:true,otherWriter:2});await h.settle();
  const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(13000);
  assert.equal(h.value.pending,'agent','the other tab\'s answer is not adopted');
  await h.settle(6500);
  assert.equal(h.value.pending,'');
  const texts=h.value.thread.messages.map(m=>m.text);
  assert.ok(texts.includes('Recommend Japanese Pikachu cards')&&texts.includes('Catalog answer'),JSON.stringify(texts));
  await p;
});

test('a recovery read that stalls too does not stop the recovery',async()=>{
  const h=harness({stallSend:true,stallGets:1});await h.settle();
  const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(26500);
  assert.equal(h.value.pending,'');assert.equal(h.value.error,'');
  assert.equal(h.value.thread.messages.at(-1).text,'Catalog answer');await p;
});

test('after the limit, a chat that recorded this turn is shown without an error',async()=>{
  // Every recovery read stalls (at 12, 25, 38 and 51 s); the read after the limit answers with the recorded turn.
  const h=harness({stallSend:true,stallGets:4});await h.settle();
  const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(61500);await p;await h.settle();
  assert.equal(h.value.pending,'');assert.equal(h.value.error,'','the recorded answer is the result');
  assert.equal(h.value.thread.messages.at(-1).text,'Catalog answer');assert.equal(h.value.ready,true);
});

test('after the limit, a chat with no trace of the message says to send it again',async()=>{
  const h=harness({stallSend:true,recordOnSend:false});await h.settle();
  const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(61500);await p;await h.settle();
  assert.equal(h.value.pending,'');assert.equal(h.value.error,'Your message did not reach Pot. Send it again.');
  assert.equal(h.value.ready,true,'the page stays usable');
});

test('a catalog action whose reply never arrives ends at the limit, with its final read bounded',async()=>{
  const h=harness({stallAction:true,stallGets:100,workspace:{version:1}});await h.settle();
  await h.value.send('Recommend Japanese Pikachu cards');await h.settle(300);
  assert.ok(h.value.thread?.workspace,'a chat with a workspace');
  const began=Date.now();const p=h.value.catalogAction({type:'page',offset:5});await h.settle(58000);
  assert.equal(h.value.pending,'agent','still waiting before the limit');
  await h.settle(8000);assert.equal(h.value.pending,'');assert.ok(Date.now()-began<67000);
  assert.match(h.value.error,/taking too long to arrive/);await p;
});

test('a send refused at once keeps the usual time to read the chat back, so the page stays usable',async()=>{
  // The read waits about 8 s on the server behind another operation (beyond the 5 s used only after a stalled reply).
  const h=harness({sendError:Object.assign(Error('Another turn is in progress.'),{code:'logical_turn_in_progress'}),getDelays:[8000]});await h.settle();
  const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(9000);await p;await h.settle();
  assert.equal(h.value.pending,'');assert.equal(h.value.ready,true,'the read finished and was adopted');
  assert.equal(h.value.error,'Another turn is in progress.');
});

// Live walkthrough (2026-12-08) follow-ups.
test('the message being sent shows in the chat while Pot thinks, and goes once the turn ends',async()=>{
  const h=harness({stallSend:true});await h.settle();
  const p=h.value.send('Recommend Japanese Pikachu cards');await h.settle(200);
  assert.equal(h.value.pending,'agent');
  assert.equal(h.value.sending?.text,'Recommend Japanese Pikachu cards');
  await h.settle(13500);await p;
  assert.equal(h.value.pending,'');assert.equal(h.value.sending,null);
});

test('Watch on a card from an answer in this chat saves it from that answer, without asking the catalog again',async()=>{
  const h=harness({answerCards:true});await h.settle();
  await h.value.send('Recommend Japanese Pikachu cards');await h.settle();
  const before=h.requests.length;
  await h.value.saveCard(CARD);await h.settle();
  const after=h.requests.slice(before).map(r=>r.operation);
  assert.ok(!after.includes('chat-send'),'no second catalog turn: '+after.join(','));
  const add=h.requests.slice(before).find(r=>r.operation==='bookmark-add');
  assert.deepEqual(JSON.parse(JSON.stringify(add.payload)),{conversation_id:h.value.thread.id,message_id:'answer',card_id:CARD.card_id});
});
