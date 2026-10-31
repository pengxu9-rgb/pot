'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const ts=require('typescript'),React=require('react'),{randomUUID}=require('crypto');
const history=require('../src/lib/pokemon/commerceHistory.cjs'),sample=require('./commerceSamples.cjs');
const root=path.resolve(__dirname,'../src'),now=Date.now();
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};}
const flush=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};
function hooks(){let index=0;const cells=[],effects=[];return{cells,effects,begin(){index=0;},React:{...React,
 useRef(v){const i=index++;return cells[i]||(cells[i]={current:v});},
 useState(v){const i=index++;if(!(i in cells))cells[i]={value:v};return[cells[i].value,v=>{cells[i].value=typeof v==='function'?v(cells[i].value):v;}];},
 useCallback(f,deps){const i=index++,old=cells[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))cells[i]={deps,value:f};return cells[i].value;},
 useEffect(fn,deps){const i=index++,old=cells[i];if(!old||deps.some((v,j)=>v!==old.deps[j])){cells[i]={deps};effects.push(()=>{old?.cleanup?.();cells[i].cleanup=fn();});}}
}};}
function harness({leaveBusy=false}={}){
 const offer={...sample.offer(),observed_at:new Date(now-1000).toISOString(),fresh_until:new Date(now+300000).toISOString()},research={...sample.research(),offers:[offer]};
 let doc={id:randomUUID(),version:0,title:'Offline regression',messages:[]},held=history.begin(doc,{version:0,request_id:randomUUID(),operation:'research',request:{card_id:research.card_id,query:'Pikachu',platforms:['mercari']}},now);
 doc=history.finish(held,{event_id:held.commercePending.id,operation:'research',request:{card_id:research.card_id,query:'Pikachu',platforms:['mercari']},response:research},now);
 let adopted=doc,unavailable=0,first=true,oldFinish,readGate=null,failRead=false;const calls=[],versions=[],adoptions=[];
 const publicDoc=()=>structuredClone({...doc,busy:!!doc.commercePending});
 const payload={card_id:research.card_id,offer_id:offer.offer_id,expected_observed_at:offer.observed_at,expected_price_minor:offer.price_minor,currency:offer.currency};
 function finish(error){if(!doc.commercePending)return;const event_id=doc.commercePending.id;doc=history.finish(doc,{event_id,operation:'read-certificate',request:payload,...(error?{error}:{response:response()})},now);}
 function response(){return{schema:'pokemon.agent-commerce.v1',mode:'on_demand_research',order_created:false,purchasable:false,purchase_action:null,offer,checked_at:new Date(now).toISOString(),evidence:{schema:'pokemon.certificate-evidence.v1',offer_id:offer.offer_id,source:offer.source,native_id:offer.native_id,listing_url:offer.url,listing_observed_at:offer.observed_at,checked_at:new Date(now).toISOString(),expires_at:offer.fresh_until,status:'number_not_read',candidates:[],psa_queried:false,certificate_verified:false,physical_authenticity_verified:false}};}
 async function api(op,p,signal){
  calls.push(op);if(signal?.aborted)throw Error('aborted');
  if(op==='chat-get'){if(failRead){failRead=false;throw Error('read failed');}if(readGate){const gate=readGate;readGate=null;return await gate.promise;}return publicDoc();}
  if(op==='chat-cancel'){finish('cancelled');return{};}
  assert.equal(op,'commerce/read-certificate');versions.push(p.conversation.version);
  doc=history.begin(doc,{version:p.conversation.version,request_id:p.conversation.request_id,operation:'read-certificate',request:payload},now);
  if(first){first=false;return new Promise((resolve,reject)=>{oldFinish=()=>resolve(response());signal.addEventListener('abort',()=>{if(!leaveBusy)finish('cancelled');reject(Error('aborted'));},{once:true});});}
  finish();return response();
 }
 function load(relative,h){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,relative),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>id==='react'?h.React:id.includes('pokemonClient')?{pokemonApi:api}:id.endsWith('.module.css')?{__esModule:true,default:{}}:id.startsWith('@/')?require(path.join(root,id.slice(2))):require(id),crypto:{randomUUID},AbortController,setTimeout,clearTimeout,Date,Set,Error});return m.exports.default;}
 const h=hooks(),useTransport=load('components/creator/pokemon/live/useConversationCommerce.ts',h);
 function render(thread=adopted){h.begin();return useTransport(thread,v=>{adopted=v;adoptions.push(v);},()=>unavailable++);}
 const transport=render();
 return{transport,payload,versions,calls,adoptions,get doc(){return publicDoc();},get adopted(){return adopted;},get unavailable(){return unavailable;},finish,render,
  gateRead(){readGate=deferred();return readGate;},failNextRead(){failRead=true;},resolveOld(){oldFinish();},
  panel(){const ph=hooks(),Panel=load('components/creator/pokemon/live/CertificateEvidence.tsx',ph);ph.begin();Panel({offer,cardId:research.card_id,transport});while(ph.effects.length)ph.effects.shift()();return{cells:ph.cells,close(){for(const c of ph.cells)c.cleanup?.();}};}
 };
}
test('close and immediate reopen wait for independent recovery and admit the current version',async()=>{
 const h=harness(),first=h.panel();await flush();assert.deepEqual(h.versions,[2]);const gate=h.gateRead();first.close();const second=h.panel();await flush();assert.deepEqual(h.versions,[2]);
 gate.resolve(h.doc);await flush();assert.deepEqual(h.versions,[2,4]);assert.equal(second.cells[1].value,'');assert.equal(h.adopted.version,6);assert.equal(h.calls.includes('chat-cancel'),false);second.close();
});
test('server still busy after abort blocks admission until canonical state settles',async()=>{
 const h=harness({leaveBusy:true}),c=new AbortController(),first=h.transport('commerce/read-certificate',h.payload,c.signal);await flush();c.abort();await assert.rejects(first);assert.equal(h.adopted.busy,true);
 await assert.rejects(h.transport('commerce/read-certificate',h.payload),/still settling/);assert.deepEqual(h.versions,[2]);h.finish('cancelled');await h.transport('commerce/read-certificate',h.payload);assert.deepEqual(h.versions,[2,4]);
});
test('failed abort recovery cannot permit a stale admission on retry',async()=>{
 const h=harness(),c=new AbortController(),first=h.transport('commerce/read-certificate',h.payload,c.signal);await flush();h.failNextRead();c.abort();await assert.rejects(first);assert.equal(h.unavailable,1);
 await h.transport('commerce/read-certificate',h.payload);assert.deepEqual(h.versions,[2,4]);
});
test('late aborted recovery cannot overwrite a conversation after switch away and back',async()=>{
 const h=harness(),c=new AbortController(),first=h.transport('commerce/read-certificate',h.payload,c.signal);await flush();const gate=h.gateRead();c.abort();await flush();
 const a=h.doc;h.render({...a,id:randomUUID()});h.render(a);const before=h.adoptions.length;gate.resolve(a);await assert.rejects(first);assert.equal(h.adoptions.length,before);assert.equal(h.unavailable,0);
});
test('explicit Stop prevents the late old response from overwriting its canonical version',async()=>{
 const h=harness(),c=new AbortController(),first=h.transport('commerce/read-certificate',h.payload,c.signal);await flush();await h.transport.cancel();const count=h.adoptions.length;h.resolveOld();await assert.rejects(first,/conversation changed/);assert.equal(h.adoptions.length,count);
 await h.transport('commerce/read-certificate',h.payload);assert.deepEqual(h.versions,[2,4]);
});
