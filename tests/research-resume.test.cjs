'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const shared=require('../src/lib/pokemon/mobileAgent.cjs'),history=require('../src/lib/pokemon/commerceHistory.cjs');
const harness=require('./helpers/shopifyHookHarness.cjs'),samples=require('./commerceSamples.cjs');
const A='ja:SV4A:349/190:holo',B='ja:SV2A:173/165:holo';
const card=id=>({card_id:id,name:'Synthetic catalog card',language:'ja',set_code:id.split(':')[1],collector_number:id.split(':')[2]});
function message(id=A){return {id:randomUUID(),role:'assistant',status:'accepted',text:'History only',commerce:{schema:'pokemon.chat-commerce-summary.v1',actor:'user_action',operation:'research',status:'researched',requires_refresh:true,card_id:id,started_at:'2026-11-02T00:00:00Z',recorded_at:'2026-11-02T00:00:01Z'}};}
const chat=(id='A',messages=[message()],grade='10')=>({id,version:2,title:'Offline restore',messages,busy:false,requiresRestart:false,workspace:null,target:null,research_resume:{event_id:messages[0]?.id,card_id:messages[0]?.commerce?.card_id,grade_filter:grade}});

test('history preserves the requested grade filter independently of returned seller claims, and accepts legacy summaries',()=>{
 const request={card_id:B,query:'Pikachu SV2A 173/165 PSA 9',platforms:['mercari']},base={id:randomUUID(),version:0,messages:[],title:'New chat'};
 const began=history.begin(base,{version:0,request_id:randomUUID(),operation:'research',request},Date.parse('2026-10-22T01:00:00Z'));
 const done=history.finish(began,{event_id:began.commercePending.id,operation:'research',request,response:samples.research()},Date.parse('2026-10-22T01:00:01Z'));
 assert.equal(done.researchResume.grade_filter,'9');assert.equal(Object.hasOwn(done.messages[0].commerce,'grade_filter'),false);assert.deepEqual(history.resumeContext(done),done.researchResume);assert.equal(samples.research().offers[0].grade.value,'10');
 const legacy={...message().commerce};delete legacy.grade_filter;assert.doesNotThrow(()=>history.validateSummary(legacy));
 for(const grade of ['11','PSA 10',{},'10; pay'])assert.throws(()=>history.validateSummary({...message().commerce,grade_filter:grade}),/invalid_commerce_history/);
});

test('resume context is metadata only, respects explicit all-grades and rejects obsolete, busy or malformed intent',()=>{
 assert.deepEqual(shared.researchResumeContext(chat()),{cardId:A,grade:'10'});
 const all=chat('A',[message(A,'')],'');all.workspace={result:{preferences:{grade_company:'PSA',grade_value:'9'}}};assert.equal(shared.researchResumeContext(all).grade,'');
 const legacy=chat();delete legacy.research_resume;legacy.workspace={result:{preferences:{grade_company:'PSA',grade_value:'9'}}};assert.equal(shared.researchResumeContext(legacy).grade,'9');
 for(const value of [{...chat(),busy:true},{...chat(),requiresRestart:true},chat('A',[message(),{role:'user',text:'A different card'}]),chat('A',[message('https://bad.example/card')]),chat('A',[message(A,'11')],'11')])assert.equal(shared.researchResumeContext(value),null);
 const interrupted=chat();interrupted.messages[0].status='failed';interrupted.messages[0].commerce.status='interrupted';assert.deepEqual(shared.researchResumeContext(interrupted),{cardId:A,grade:'10'});
});

test('durable intent survives a new service instance, remains owner-scoped and is readable by the old history schema',async()=>{
 const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
 const records=new Map(),store={async get(owner,kind,id){return structuredClone(records.get(owner+'/'+kind+'/'+id)||null);},async put(owner,kind,id,value){records.set(owner+'/'+kind+'/'+id,structuredClone(value));},async list(owner,kind){return [...records].filter(([key])=>key.startsWith(owner+'/'+kind+'/')).map(([,value])=>structuredClone(value));}};
 const time=Date.parse('2026-10-22T01:00:00Z'),authenticate=async ctx=>({id:ctx.id});
 const make=()=>createConversationService({store,authenticate,workspace:{},now:()=>time});
 const ctx={id:'synthetic-owner'},service=make(),created=await service.create(ctx,{}),request={card_id:B,query:'Pikachu SV2A 173/165 PSA 9',platforms:['mercari']};
 const begun=await service.beginCommerce(ctx,{id:created.id,version:created.version,request_id:randomUUID(),operation:'research',request});
 assert.equal((await make().get(ctx,{id:created.id})).research_resume,undefined,'pending intent cannot restore');
 await service.finishCommerce(ctx,{id:created.id,event_id:begun.event_id,operation:'research',request,response:samples.research()});
 const restored=await make().get(ctx,{id:created.id});
 assert.deepEqual(restored.research_resume,{event_id:begun.event_id,card_id:B,grade_filter:'9'});
 assert.equal(restored.target,null);assert.equal(restored.messages[0].commerce.offer_count,samples.research().offers.length);
 assert.equal(Object.hasOwn(restored.messages[0].commerce,'grade_filter'),false);
 await assert.rejects(make().get({id:'another-owner'},{id:created.id}),/chat_not_found/);
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module'),mod={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'helpers/commerce-history-v1-a7b3797.source.cjs'),'utf8'),{module:mod,exports:mod.exports,require:createRequire(require.resolve('../src/lib/pokemon/commerceHistory.cjs')),Date});
 assert.doesNotThrow(()=>mod.exports.publicMessages(structuredClone(restored.messages)),'rollback reader accepts the unchanged summary');
 const stored=[...records.values()][0];stored.messages.push({id:randomUUID(),role:'user',text:'A different printing'});
 assert.equal(history.resumeContext(stored),null,'a newer catalog turn supersedes old research metadata');
 stored.messages.pop();stored.researchResume.event_id=randomUUID();assert.equal(history.resumeContext(stored),null,'cannot borrow another event intent');
});

function boot({read=async id=>({card:card(id)}),initial='A'}={}){
 let desired=initial;const calls=[],flow={running:{current:false},grade:'',country:'HK',region:'',research:null,bindingKey:'',error:'',pending:'',rows:[],reset(){this.research=null;},async researchOffers(payload){calls.push({op:'commerce/research',payload});},setError(){},setGrade(v){this.grade=v;},setCountry(){},setRegion(){},clearStoppedError(){}};
 const h=harness('shopper/useMobileAgent.ts',{props:{readOnlyOffers:true},api:async(op,payload,signal)=>{calls.push({op,payload,signal});if(op==='bootstrap')return {synthetic_demo:false};if(op==='bookmark-list'||op==='chat-list')return [];if(op==='chat-get')return chat(payload.id,[message(payload.id==='A'?A:B)]);if(op==='catalog/card')return read(payload.card_id,signal);throw Error('Unexpected '+op);},dependencies:{'next/navigation':{useRouter:()=>({replace(){}}),useSearchParams:()=>({get:()=>desired})},'../live/useCommerceFlow':{__esModule:true,default:()=>flow},'../live/useConversationCommerce':{__esModule:true,default:()=>()=>{throw Error('No commerce may run during restore');}},'./useShopifyCatalog':require('./helpers/disabledShopifyHook.cjs')}});
 return {h,calls,flow,navigate(id){desired=id;h.render();}};
}

test('reload restores a fresh exact catalog printing and requested filter without seller reads or selection authority',async t=>{
 const {h,calls,flow}=boot();t.after(()=>h.dispose());await h.settle();
 assert.equal(h.value.ready,true);assert.equal(h.value.card.card_id,A);assert.equal(h.value.restoredResearchAnchor,true);assert.equal(flow.grade,'10');assert.equal(flow.research,null);assert.equal(h.value.thread.target,null);assert.equal(h.value.sheet,null);
 assert.deepEqual(calls.map(c=>c.op),['bootstrap','chat-get','bookmark-list','chat-list','catalog/card'],'the chat first: the lists would hold it up');
 assert.deepEqual({...calls.at(-1).payload},{card_id:A});
 await h.value.researchCard(h.value.card);await h.settle();assert.equal(h.value.restoredResearchAnchor,false);assert.match(calls.at(-1).payload.query,/PSA 10$/);assert.equal(calls.at(-1).payload.card_id,A);assert.equal(calls.at(-1).payload.product_urls,undefined);
});

test('mismatched or unavailable catalog restore is disclosed and never replaced with historical card data',async t=>{
 for(const read of [async()=>({card:card(B)}),async()=>{throw Error('state_timeout');}]){
  const {h}=boot({read});t.after(()=>h.dispose());await h.settle();assert.equal(h.value.ready,true,'conversation remains usable');assert.equal(h.value.card,null);assert.equal(h.value.restoredResearchAnchor,false);assert.match(h.value.error,/could not be restored/);
 }
});

test('late anchor reads cannot restore a previous conversation after navigation',async t=>{
 let release;const held=new Promise(resolve=>{release=resolve;});const {h,navigate}=boot({read:async id=>id===A?held:{card:card(id)}});t.after(()=>h.dispose());await h.settle();assert.equal(h.value.ready,false);
 navigate('B');await h.settle();assert.equal(h.value.card.card_id,B);release({card:card(A)});await h.settle();assert.equal(h.value.thread.id,'B');assert.equal(h.value.card.card_id,B);
});
