'use strict';
// Live demo test (2026-11-17): the first seller check on a new chat showed SNKRDUNK and Mercari as "Didn't respond",
// printed the raw "signal is aborted without reason" and asked to refresh the conversation, although the server had
// saved the check. The read-back after a recorded check has an 8 s limit, and a slow read discarded the result. These
// drive the real shopper hooks (only navigation and IO are substituted).
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const ROOT=path.resolve(__dirname,'..');
const localRequire=createRequire(path.resolve(ROOT,'package.json')),ts=localRequire('typescript');
const samples=require(path.resolve(ROOT,'tests/commerceSamples.cjs'));
const CARD={card_id:'ja:SV2A:173/165:holo',language:'ja',set_code:'SV2A',collector_number:'173/165',variant:'holo',name:'ピカチュウ',rarity:'AR'};
function harness({getDelays=[],researchDelay=30,busyAfter=false,researchError=null}={}){
  const cells=[],effects=[],requests=[],modules=new Map();let cursor=0,dirty=true,value,desired=null,version=1;
  const React={
    useState(initial){const i=cursor++;if(!cells[i])cells[i]={value:typeof initial==='function'?initial():initial};return[cells[i].value,next=>{cells[i].value=typeof next==='function'?next(cells[i].value):next;dirty=true;}];},
    useRef(initial){const i=cursor++;if(!cells[i])cells[i]={current:initial};return cells[i];},
    useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}},
    useCallback(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))cells[i]={deps,value:fn};return cells[i].value;}
  };
  let id='new-chat';
  const conv=()=>({id,version,title:'PSA 10',createdAt:1,updatedAt:2,expiresAt:Date.now()+60000,busy:false,messages:[],workspace:null});
  const wait=(ms,signal)=>new Promise((resolve,reject)=>{const t=setTimeout(resolve,ms);signal?.addEventListener('abort',()=>{clearTimeout(t);reject(signal.reason||Error('aborted'));},{once:true});});
  async function api(operation,payload,signal){
    requests.push({operation,at:Date.now(),version:payload?.conversation?.version});
    if(signal?.aborted)throw signal.reason||Error('Request aborted');
    if(operation==='bootstrap')return{synthetic_demo:false};
    if(['bookmark-list','chat-list'].includes(operation))return[];
    // The first question or seller check makes the chat, under the id the page chose.
    const made=payload?.create?payload:payload?.conversation?.create?payload.conversation:null;
    if(made){id=made.id;version=made.version;}
    if(operation==='chat-cancel')return{cancellation_requested:true};
    if(operation==='chat-send'){if(payload.version!==version)throw Object.assign(Error('This chat changed. Resume it before continuing.'),{code:'chat_version_conflict'});version++;return {...conv(),messages:[{id:'answer',role:'assistant',status:'accepted',text:'Catalog answer',createdAt:3}]};}
    if(operation==='chat-get'){await wait(getDelays.length?getDelays.shift():0,signal);return {...conv(),busy:busyAfter};}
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

test('a first seller check on a new chat keeps its result when the read-back is quick',async()=>{
  const h=harness();await h.settle();
  const p=h.value.researchCard(CARD,undefined,'10');await h.settle(300);await p;await h.settle();
  assert.deepEqual(ops(h),['commerce/research','chat-get']);
  assert.ok(h.value.flow.research);assert.equal(h.value.flow.error,'');assert.equal(h.value.error,'');assert.equal(h.value.ready,true);
});

test('a recorded check keeps its result when the read-back is slower than 8 s and the retry reads the chat',async()=>{
  const h=harness({getDelays:[8300]});await h.settle();
  const p=h.value.researchCard(CARD,undefined,'10');await h.settle(8800);await p;await h.settle(200);
  assert.ok(h.value.flow.research,'the saved listings stay on screen');assert.equal(h.value.flow.research.offers.length,1);
  assert.equal(h.value.flow.error,'');assert.equal(h.value.error,'','no raw abort text');assert.equal(h.value.ready,true,'the chat stays usable');
  assert.deepEqual(ops(h),['commerce/research','chat-get','chat-get']);
  assert.equal(h.value.thread.version,2,'the chat is current when the result is shown');
  const again=h.value.researchCard(CARD,undefined,'10');await h.settle(300);await again;await h.settle();
  assert.deepEqual(ops(h).slice(3),['commerce/research','chat-get'],'no extra read before the next check');
  assert.equal(h.requests.filter(r=>r.operation==='commerce/research').pop().version,2);
});

test('during the retried read-back nothing else is sent; afterwards a chat turn uses the current version',async()=>{
  const h=harness({getDelays:[8300,700]});await h.settle();
  const p=h.value.researchCard(CARD,undefined,'10');await h.settle(8450);
  await h.value.send('What makes this card rare?');await h.settle();
  assert.deepEqual(ops(h),['commerce/research','chat-get','chat-get'],'nothing sent while the chat is read');
  await h.settle(900);await p;await h.settle();
  assert.ok(h.value.flow.research);
  await h.value.send('What makes this card rare?');await h.settle(300);
  assert.equal(h.requests.filter(r=>r.operation==='chat-send').length,1);assert.equal(h.value.error,'','no version conflict');
  assert.equal(h.value.thread.messages.at(-1).text,'Catalog answer');
});

test('when the retry fails too, nothing continues from the result: the page needs a refresh, with a plain message',async()=>{
  const h=harness({getDelays:[8300,8300]});await h.settle();
  const p=h.value.researchCard(CARD,undefined,'10');await h.settle(17000);await p;await h.settle();
  assert.equal(h.value.flow.research,null,'an unsynced result is not shown or acted on');
  assert.equal(h.value.ready,false,'actions wait for a refresh');
  assert.equal(h.value.flow.error,'This check could not finish. Refresh before continuing.');assert.doesNotMatch(h.value.error,/aborted/i);
  await h.value.send('What makes this card rare?');await h.settle();
  assert.equal(h.requests.filter(r=>r.operation==='chat-send').length,0,'no stale-version turn');
  await h.value.refreshConversation();await h.settle(200);
  assert.equal(h.value.ready,true);assert.equal(h.value.thread.version,2,'Refresh opens the chat the check made');
  assert.equal(h.value.flow.error,'','Refresh clears its own instruction');assert.equal(h.value.error,'');
});

test('a check that itself fails still reports it, and an abort never shows its raw browser text',async()=>{
  const failed=harness({researchError:Object.assign(Error('Shopify temporarily limited this check.'),{code:'x'})});await failed.settle();
  const p=failed.value.researchCard(CARD,undefined,'10');await failed.settle(300);await p;await failed.settle();
  assert.equal(failed.value.flow.research,null);assert.equal(failed.value.flow.error,'Shopify temporarily limited this check.');
  const abort=new AbortController();abort.abort();
  const aborted=harness({researchError:abort.signal.reason});await aborted.settle();
  const q=aborted.value.researchCard(CARD,undefined,'10');await aborted.settle(300);await q;await aborted.settle();
  assert.equal(aborted.value.flow.error,'This check could not finish. Refresh before continuing.');
  assert.doesNotMatch(aborted.value.error,/aborted/i);
});

test('after Stop during a slow read-back, the old check is not read again',async()=>{
  const h=harness({getDelays:[8300]});await h.settle();
  const p=h.value.researchCard(CARD,undefined,'10');await h.settle(150);
  assert.deepEqual(ops(h),['commerce/research','chat-get']);
  await h.value.stop();await h.settle(8500);await p;await h.settle(300);
  assert.equal(ops(h).filter(o=>o==='chat-get').length,2,"the slow read and Stop's own read only");
  assert.ok(ops(h).includes('chat-cancel'));
});

// The transport alone, called the way the classic collector page calls it (no busy callback, its own signal).
function transportHook(gets){
  const cells=[];let cursor=0;const adopted=[],calls=[];let unavailable=0;
  const React={useRef(i){const k=cursor++;if(!cells[k])cells[k]={current:i};return cells[k];},useCallback(fn){const k=cursor++;if(!cells[k])cells[k]={value:fn};return cells[k].value;}};
  async function api(op,payload,signal){
    calls.push({op,at:Date.now(),version:payload?.conversation?.version});
    if(op==='chat-get'){const g=gets.shift()??0,d=typeof g==='number'?g:g.d;await new Promise((res,rej)=>{const t=setTimeout(res,d);signal?.addEventListener('abort',()=>{clearTimeout(t);rej(signal.reason);},{once:true});});return {id:payload.id,version:{A:3,B:9}[payload.id],busy:typeof g==='object'&&!!g.busy,messages:[]};}
    if(op.startsWith('commerce/')){await new Promise((res,rej)=>{const t=setTimeout(res,payload.slow?300:20);signal?.addEventListener('abort',()=>{clearTimeout(t);rej(signal.reason);},{once:true});});return {ok:op.slice(9)+'-for-'+payload.conversation.id};}
    throw Error(op);
  }
  const file=path.resolve(ROOT,'src/components/creator/pokemon/live/useConversationCommerce.ts'),m={exports:{}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports:m.exports,module:m,require(id){
    if(id==='react')return React;if(id==='../../pokemonClient')return{pokemonApi:api};if(id.startsWith('@/lib/'))return localRequire(path.resolve(ROOT,'src/lib',id.slice('@/lib/'.length)));throw Error(id);},AbortController,Promise,Error,Date,crypto:require('node:crypto').webcrypto,setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t;},clearTimeout});
  const render=thread=>{cursor=0;return m.exports.default(thread,v=>adopted.push(v),()=>unavailable++);};
  return {render,calls,adopted,get unavailable(){return unavailable;}};
}
const after=ms=>new Promise(r=>setTimeout(r,ms));

test('the transport keeps a result only once the retry read the chat; otherwise it fails and marks the page unavailable',async()=>{
  const ok=transportHook([8300,0]);const t=ok.render({id:'A',version:1,busy:false});
  assert.deepEqual(await t('commerce/research',{card_id:'x'}),{ok:'research-for-A'});
  assert.deepEqual(ok.adopted.map(a=>a.version),[3],'adopted before returning: no stale window');assert.equal(ok.unavailable,0);
  const bad=transportHook([8300,8300]);const u=bad.render({id:'A',version:1,busy:false});
  const out=await u('commerce/research',{card_id:'x'}).then(v=>({v}),e=>({e:e.message}));
  assert.deepEqual(out,{e:'This check could not finish. Refresh before continuing.'});assert.equal(bad.adopted.length,0);assert.equal(bad.unavailable,1);
});

test('a result is not returned once the conversation changed or the caller stopped during its read-back',async()=>{
  for(const change of ['invalidate','switch','abort']){
    const h=transportHook([300]);const t=h.render({id:'A',version:1,busy:false});const c=new AbortController();
    const p=t('commerce/research',{card_id:'x'},c.signal).then(v=>({v}),e=>({e:e.message}));
    await after(100);if(change==='invalidate')t.invalidate();else if(change==='switch')h.render({id:'B',version:7,busy:false});else c.abort();
    const out=await p;assert.ok(out.e,change+': rejected, got '+JSON.stringify(out));
    if(change!=='abort')assert.equal(h.adopted.length,0,change+': nothing adopted from the old read');
  }
});

test('the next operation waits for the whole read-back of the previous one',async()=>{
  const h=transportHook([8300,600]);const t=h.render({id:'A',version:1,busy:false});
  const first=t('commerce/research',{card_id:'x'});await after(50);const second=t('commerce/research',{card_id:'x'});
  await first.catch(()=>{});await second.catch(()=>{});
  const gets=h.calls.filter(c=>c.op==='chat-get'),research=h.calls.filter(c=>c.op==='commerce/research');
  assert.ok(research[1].at>=gets[1].at+550,'sent after the retried read finished');
});

test('a result is not returned when the conversation changes or the caller stops during the retried read',async()=>{
  for(const change of ['invalidate','switch','abort']){
    const h=transportHook([8300,1500]);const t=h.render({id:'A',version:1,busy:false});const c=new AbortController();
    const p=t('commerce/research',{card_id:'x'},c.signal).then(v=>({v}),e=>({e:e.message}));
    await after(8450);if(change==='invalidate')t.invalidate();else if(change==='switch')h.render({id:'B',version:7,busy:false});else c.abort();
    const out=await p;assert.ok(out.e,change+': rejected, got '+JSON.stringify(out));
    assert.equal(h.calls.filter(x=>x.op==='chat-get').length,2,change);
  }
});

test('after Stop, the next check still keeps its result when only its read-back was slow',async()=>{
  // Stop leaves the chat marked for sync, so the next check reads it first; that read must not stand in for the
  // read-back after the check.
  const h=harness({getDelays:[0,0,0,8300,0]});await h.settle();
  const first=h.value.researchCard(CARD,undefined,'10');await h.settle(300);await first;await h.settle();
  await h.value.stop();await h.settle(300);
  const before=ops(h).length;
  const second=h.value.researchCard(CARD,undefined,'10');await h.settle(9200);await second;await h.settle();
  assert.deepEqual(ops(h).slice(before),['chat-get','commerce/research','chat-get','chat-get'],'pre-read, check, slow read-back, retry');
  assert.ok(h.value.flow.research,'kept');assert.equal(h.value.flow.error,'');assert.equal(h.value.ready,true);
  await h.value.send('What makes this card rare?');await h.settle(300);
  assert.equal(h.value.error,'','the next turn uses the current version');assert.equal(h.value.thread.messages.at(-1).text,'Catalog answer');
});

test('after both reads failed and a Refresh, the next slow read-back keeps its result',async()=>{
  const h=harness({getDelays:[8300,8300,0,0,8300,0]});await h.settle();
  const first=h.value.researchCard(CARD,undefined,'10');await h.settle(17000);await first;await h.settle();
  assert.equal(h.value.ready,false);
  await h.value.refreshConversation();await h.settle(200);assert.equal(h.value.ready,true);assert.equal(h.value.flow.error,'');
  const before=ops(h).length;
  const second=h.value.researchCard(CARD,undefined,'10');await h.settle(9200);await second;await h.settle();
  assert.deepEqual(ops(h).slice(before),['chat-get','commerce/research','chat-get','chat-get']);
  assert.ok(h.value.flow.research);assert.equal(h.value.ready,true);
});

test('select then handoff continue on the synced chat after a slow read-back, and a busy first read with a clear retry also keeps the result',async()=>{
  const h=transportHook([8300,0]);const t=h.render({id:'A',version:3,busy:false});
  assert.deepEqual(await t('commerce/select',{offer_id:'o'}),{ok:'select-for-A'});
  h.render({id:'A',version:3,busy:false});
  assert.deepEqual(await t('commerce/handoff',{offer_id:'o'}),{ok:'handoff-for-A'});
  assert.deepEqual(h.calls.map(c=>c.op),['commerce/select','chat-get','chat-get','commerce/handoff','chat-get'],'no extra read before the handoff');
  assert.equal(h.unavailable,0);
  const b=transportHook([{d:0,busy:true},0]);const u=b.render({id:'A',version:1,busy:false});
  assert.deepEqual(await u('commerce/research',{card_id:'x'}),{ok:'research-for-A'});
  assert.deepEqual(b.adopted.map(a=>a.busy),[true,false],'adopted the busy read, then the settled one');
  const c=transportHook([{d:0,busy:true},{d:0,busy:true}]);const v=c.render({id:'A',version:1,busy:false});
  const out=await v('commerce/research',{card_id:'x'}).then(x=>({x}),e=>({e:e.message}));
  assert.match(out.e,/still settling/,'a retry that is still busy fails as before');
});

test('a timed-out read reaches every caller as plain text, never as the browser abort',async()=>{
  const h=transportHook([8300,8300]);const t=h.render({id:'A',version:1,busy:false});
  const out=await t('commerce/read-certificate',{offer_id:'o'}).then(v=>({v}),e=>({name:e.name,message:e.message}));
  assert.deepEqual(out,{name:'Error',message:'This check could not finish. Refresh before continuing.'});
  // The caller's own Stop aborts the operation: that abort is the caller's, so it is not turned into the timeout text.
  const stop=transportHook([0]);const u=stop.render({id:'A',version:1,busy:false});const c=new AbortController();
  const p=u('commerce/research',{card_id:'x',slow:true},c.signal).then(v=>({v}),e=>({name:e.name,message:e.message}));await after(100);c.abort();
  const stopped=await p;assert.equal(stopped.name,'AbortError','the caller sees its own abort');
  assert.notEqual(stopped.message,'This check could not finish. Refresh before continuing.');
});
