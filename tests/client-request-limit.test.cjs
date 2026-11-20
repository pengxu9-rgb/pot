'use strict';
// No page request may wait forever (live 2026-11-17: a chat reply complete at both Pot services never reached the
// page, which waited with no limit). pokemonApi ends any request still outstanding at CLIENT_LIMIT_MS.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const localRequire=createRequire(path.resolve(__dirname,'../package.json')),ts=localRequire('typescript');
function load(fetchImpl){
  const file=path.resolve(__dirname,'../src/components/creator/pokemonClient.ts'),m={exports:{}};
  const timers=[],live=new Set();
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports:m.exports,module:m,
    require(id){if(id.startsWith('@/lib/'))return localRequire(path.resolve(__dirname,'../src/lib',id.slice('@/lib/'.length)));throw Error('Unexpected import: '+id);},
    fetch:fetchImpl,AbortController,Error,JSON,Number,Promise,crypto:require('node:crypto').webcrypto,
    // The 65 s limit runs at 1/1000 speed here; record what was asked for. Not unref'd: a pending limit timer is the
    // only thing keeping the event loop alive while a stalled request waits, and node:test cancels the file without it.
    setTimeout:(fn,ms)=>{timers.push(ms);const t=setTimeout(fn,ms/1000);live.add(t);return t;},clearTimeout:t=>{live.delete(t);clearTimeout(t);}});
  return {...m.exports,timers,live};
}
const stalled=(url,init)=>new Promise((_,rej)=>init.signal.addEventListener('abort',()=>rej(init.signal.reason),{once:true}));
const ok=body=>async()=>({ok:true,status:200,json:async()=>body});

test('a request still outstanding at the limit ends with a plain error',async()=>{
  const c=load(stalled);
  await assert.rejects(c.pokemonApi('chat-send',{}),e=>e.message===c.CLIENT_LIMIT_TEXT&&e.code==='client_timeout');
  assert.equal(c.CLIENT_LIMIT_MS,65000);assert.ok(c.timers.includes(65000));
});

test('a reply whose body never finishes arriving is ended too',async()=>{
  const c=load(async(url,init)=>({ok:true,status:200,json:()=>new Promise((_,rej)=>init.signal.addEventListener('abort',()=>rej(init.signal.reason),{once:true}))}));
  await assert.rejects(c.pokemonApi('chat-send',{}),e=>e.code==='client_timeout');
});

test('normal replies and errors are unchanged, and the limit timer is always cleared',async()=>{
  const c=load(ok({id:'c'}));assert.deepEqual(await c.pokemonApi('chat-get',{id:'c'}),{id:'c'});
  assert.equal(c.live.size,0,'the limit timer is cleared after a reply');
  const bad=load(async()=>({ok:false,status:409,json:async()=>({error:'catalog_timeout'})}));
  await assert.rejects(bad.pokemonApi('chat-send',{}),e=>e.code==='catalog_timeout');
});

test("the caller's own Stop still ends the request with the caller's reason, not the limit text",async()=>{
  const c=load(stalled);const stop=new AbortController();
  const began=Date.now();const p=c.pokemonApi('chat-send',{},stop.signal);setTimeout(()=>stop.abort(),5);
  await assert.rejects(p,e=>e.name==='AbortError');
  assert.ok(Date.now()-began<40,'Stop ends the request at once, not at the limit ('+(Date.now()-began)+' ms)');assert.equal(c.live.size,0);
  const pre=new AbortController();pre.abort();let called=false;
  const d=load(async(u,init)=>{called=true;if(init.signal.aborted)throw init.signal.reason;return {ok:true,json:async()=>({})};});
  await assert.rejects(d.pokemonApi('chat-send',{},pre.signal));
});
