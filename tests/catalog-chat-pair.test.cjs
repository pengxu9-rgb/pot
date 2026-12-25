'use strict';
// Run the real text interpretation, persistence, connector validation and Python
// catalog replay together. Only the transport is replaced by a local JSON pipe.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {createCollectorClient}=require('../src/lib/pokemon/vendor/collectorClient.cjs');
const {catalogQuery,cardResearchQuery,commerceIntent}=require('../src/lib/pokemon/commerceChat.cjs');
function python(value){
  const r=spawnSync('python3',['-B','-m','tests.catalog_chat_rehearsal'],{cwd:path.resolve(__dirname,'../commerce-backend'),input:JSON.stringify(value),encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
function harness(){
  const calls=[],records=new Map(),authenticate=async c=>({id:c.id});
  let rejectNextRevision=false;
  const client=createCollectorClient({baseUrl:'http://127.0.0.1',allowLoopback:true,maxAttempts:1,timeoutMs:30000,
    fetchImpl:async(url,options)=>{assert.equal(new URL(url).pathname,'/collector-journey');const request=JSON.parse(options.body);calls.push(request);
      if(rejectNextRevision){rejectNextRevision=false;assert.ok(request.expected_revision);return new Response(JSON.stringify({error:'catalog or journey policy changed; replay without the old revision and reconfirm the target'}),{status:400,headers:{'content-type':'application/json'}});}
      const result=python({operation:'replay',request});return new Response(JSON.stringify(result),{status:result.error?400:200,headers:{'content-type':'application/json'}});}});
  const workspace=createPrivateCollectorWorkspace({client,authenticate,store:createMemoryStore()});
  const store={async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},async list(){return[];},async delete(o,k,id){records.delete(o+'/'+k+'/'+id);}};
  return{calls,workspace,chats:createConversationService({workspace,authenticate,store}),ctx:{id:'offline-catalog-test'},rejectNextRevision(){rejectNextRevision=true;}};
}
const send=(h,c,text)=>h.chats.send(h.ctx,{id:c.id,version:c.version,text});
test('a real connector revision rejection is shown in chat, withdraws authority and requires an explicit new ask',async()=>{
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'pikacu card');
  c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'select',card_id:c.workspace.result.candidate_cards[0].card_id}});assert.ok(c.target);
  h.rejectNextRevision();c=await send(h,c,'Recommend English Charizard ex SV4A 349/190');
  assert.equal(c.workspace.result,null);assert.equal(c.target,null);assert.equal(c.workspace.saved_decision,null);assert.equal(c.workspace.needs_reconfirmation,true);
  assert.equal(c.messages.at(-1).text,'The catalog changed. Start the collection question again and reconfirm the target.');
  assert.deepEqual(c.messages.at(-1).cards,[]);assert.equal(c.messages.at(-1).selectionAllowed,false);
  const restored=await h.chats.get(h.ctx,{id:c.id});assert.equal(restored.messages.at(-1).text,c.messages.at(-1).text);assert.equal(restored.target,null);
  c=await send(h,c,'Recommend English Charizard ex SV4A 349/190');
  assert.equal(h.calls.at(-1).expected_revision,undefined);assert.equal(c.workspace.result.discovery.task,'exact_coordinates');assert.equal(c.workspace.result.recommendation,null);
  assert.deepEqual(c.workspace.result.candidate_cards.map(r=>r.card_id),['en:SV4A:349/190:holo']);assert.equal(c.target,null);
});
test('Pikachu → explicit exact Charizard request persists the new goal and withdraws the prior target',async()=>{
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'pikacu card');
  assert.ok(c.workspace.result.candidate_cards.length);assert.ok(c.workspace.result.candidate_cards.every(r=>/Pikachu|ピカチュウ/.test(r.name)));
  c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'select',card_id:c.workspace.result.candidate_cards[0].card_id}});
  assert.ok(c.target);const id=c.id,wid=c.workspace.id;
  c=await send(h,c,'Recommend English Charizard ex SV4a 349/190');
  assert.equal(c.id,id);assert.equal(c.workspace.id,wid);assert.equal(h.calls.at(-1).turns.at(-1).type,'ask');
  assert.equal(c.workspace.result.goal_question,'Recommend English Charizard ex SV4a 349/190');
  assert.equal(c.workspace.result.discovery.task,'exact_coordinates');assert.equal(c.workspace.result.recommendation,null,'the primary exact path must not accept a soft fallback');
  assert.ok(c.workspace.result.candidate_cards.length);
  assert.deepEqual(new Set(c.workspace.result.candidate_cards.map(r=>r.card_id)),new Set(['en:SV4A:349/190:holo']));
  assert.equal(c.target,null);assert.equal(c.workspace.saved_decision,null);assert.equal(c.workspace.result.target_intent,null);
  assert.equal(c.workspace.result.purchase_ready,false);assert.equal(c.workspace.result.physical_copy_verified,false);
  const restored=await h.chats.get(h.ctx,{id:c.id});assert.deepEqual(restored.messages,c.messages);assert.equal(restored.workspace.result.goal_question,c.workspace.result.goal_question);
  await assert.rejects(h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'select',card_id:'ja:BASE1:058/102:normal'}}),/catalog_rejected_action/);
});
test('seller research retains coordinates and refuses an unsupported bilingual alias without inventing target facets',()=>{
  const url='https://snkrdunk.com/apparels/162095/used/51736994';
  const text='Find seller listings for Japanese Charizard ex SV4a 349/190 '+url,intent=commerceIntent(text);
  assert.equal(intent.kind,'research');assert.deepEqual(intent.product_urls,[url]);
  const q=catalogQuery(text);assert.equal(q,'ja Charizard ex SV4a 349/190');
  assert.equal(python({operation:'search',query:q}).total,0,'synthetic target intentionally lacks native dex and reviewed source-name affiliation');
  const r=python({operation:'search',query:'ja リザードンex SV4A 349/190'});assert.equal(r.total,2);
  assert.ok(r.cards.every(c=>c.language==='ja'&&c.set_code==='SV4A'&&c.collector_number==='349/190'&&c.name==='リザードンex'));
  for(const c of r.cards){assert.equal(Boolean(c.display_allowed),false);assert.match(cardResearchQuery(c,'PSA 10'),/SV4A 349\/190 PSA 10/);}
  for(const query of ['Pikachu ex SV4A 349/190','Charizard V SV4A 349/190','Charizard ex SV4A 348/190','Charizard ex SV4A 349/190 mystery','Charizard ex SV4A 349/190 en ja','Mew SV4A 350/190','en Mew MEW 001/165','Charizard ex SV4A 349/190 SV4A 348/190','en Charizard V 349/190 SV4A','en Charizard V 349/190'])assert.equal(python({operation:'search',query}).total,0,query);
  assert.equal(python({operation:'search',query:'en Charizard ex 349/190 SV4A'}).total,1);
  const unknown=python({operation:'search',query:'Charizard ex SV4A 349/190'});assert.equal(unknown.total,1,'only the English native title is grounded in this synthetic catalog');
  const graded='Recommend Japanese Charizard ex SV4a 349/190 PSA 10';assert.equal(commerceIntent(graded).kind,'research');assert.equal(catalogQuery(graded),'ja Charizard ex SV4a 349/190');
  assert.equal(python({operation:'search',query:'ja Charizard ex SV4A 349/190',stale_target:true}).total,0,'a stale target dex6 cannot label a renamed Pikachu as Charizard');
  assert.equal(python({operation:'search',query:'Mew 350/190',query_params:{set_code:'SV4A'}}).total,0,'explicit set_code does not consume the Mew card name as release MEW');
});
test('new recommendation drops previous goal axes while retaining explicit payment-free preferences',async()=>{
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'Recommend Japanese Pikachu cards');
  c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'preferences',preferences:{destination:'US',currency:'USD',budget_minor:10000,collecting:{preferred_releases:[{language:'ja',set_code:'BASE1'}],preferred_illustrators:[]}}}});
  c=await send(h,c,'Recommend Japanese Charizard cards');
  const r=c.workspace.result;assert.ok(r.candidate_cards.length);
  assert.ok(r.candidate_cards.every(c=>/Charizard|リザードン/.test(c.name)),'previous release preference must not reintroduce Pikachu');
  assert.deepEqual(r.preferences.collecting.preferred_dex_ids,[6]);assert.equal(r.preferences.collecting.preferred_releases,undefined);
  assert.equal(r.preferences.destination,'US');assert.equal(r.preferences.budget_minor,10000);assert.equal(r.preferences.currency,'USD');
  assert.equal(r.purchase_ready,false);assert.equal(r.target_intent,null);
});
test('an unresolved follow-up shows its clarification instead of announcing the previous cards as new recommendations',async()=>{
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'pikacu card');
  c=await send(h,c,'Recommend more cards');
  assert.equal(c.workspace.result.status,'followup_clarification_needed');
  // The reply says the text could not be used and that the results are unchanged, then gives the catalog's own prompt
  // and a way to look up a different card.
  const said=c.messages.at(-1).text;assert.ok(said.startsWith('I couldn’t use “Recommend more cards” to narrow the current results, so they are unchanged. '+c.workspace.result.next_step.prompt));
  assert.match(said,/To look up a different card, type “New question:” followed by its name, set code and number \(for example “New question: Pikachu SV2a 025\/165”\), or start a new chat\.$/);
  assert.doesNotMatch(c.messages.at(-1).text,/Here are .*source-backed options/);
  assert.equal(c.workspace.result.target_intent,null);
});
// Against the real catalog replay. Production, 2026-11-12: after a loose first question, an exact card came back as
// the same list.
test('a complete identity leaves a loose first question; where a filter is in force the hint that is shown works',async()=>{
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'Pikachu');
  const shown=c.workspace.result.candidate_cards.map(card=>card.card_id);
  c=await send(h,c,'Charizard ex SV4A 349/190');
  assert.equal(c.workspace.result.goal_question,'リザードンex SV4A 349/190');assert.notDeepEqual(c.workspace.result.candidate_cards.map(card=>card.card_id),shown);
  assert.ok(c.workspace.result.candidate_cards.every(card=>/SV4A:349\/190/.test(card.card_id)));assert.match(c.messages.at(-1).text,/new catalog question/);
  // A message the catalog could not use in between does not block it either.
  const p=harness();let d=await send(p,await p.chats.create(p.ctx,{}),'Pikachu');d=await send(p,d,'the first one');
  assert.equal(d.workspace.result.status,'followup_clarification_needed');
  d=await send(p,d,'Charizard ex SV4A 349/190');assert.equal(d.workspace.result.goal_question,'リザードンex SV4A 349/190');assert.ok(d.workspace.result.candidate_cards.length>0);
  // A language named in a loose first question is not carried: the card is found, and the reply says nothing was carried.
  const j=harness();let k=await send(j,await j.chats.create(j.ctx,{}),'Japanese Pikachu');k=await send(j,k,'Charizard ex SV4A 349/190');
  assert.equal(k.workspace.result.goal_question,'リザードンex SV4A 349/190');assert.ok(k.workspace.result.candidate_cards.length>0,'not a silent no-match');assert.match(k.messages.at(-1).text,/Your earlier question named a language; this search doesn’t keep it\./);
  // With a language filter applied, another complete card is still a new question (owner's rule 2026-12-24). Words the
  // catalog cannot use are refused with a form that does restart, and that form works.
  const f=harness();let e=await send(f,await f.chats.create(f.ctx,{}),'Pikachu');e=await send(f,e,'Japanese');
  assert.deepEqual(e.workspace.result.scope_filters,{language:'ja'});
  const n=await send(f,e,'Charizard ex SV4A 349/190');assert.equal(n.workspace.result.goal_question,'リザードンex SV4A 349/190');assert.deepEqual(n.workspace.result.scope_filters,{});assert.ok(n.workspace.result.candidate_cards.length>0);
  e=await send(f,await send(f,n,'New question: Pikachu'),'the shiny one');assert.equal(e.workspace.result.status,'followup_clarification_needed');
  const hint=e.messages.at(-1).text;assert.match(hint,/^I couldn’t use “the shiny one” to narrow the current results, so they are unchanged\./);
  const example=/type “(New question:)” followed by/.exec(hint)[1];
  // The number-first form and the quoted form copied from the hint work as well.
  let g=await send(f,e,'“New question:” Charizard ex 349/190 SV4A');assert.equal(g.workspace.result.goal_question,'リザードンex SV4A 349/190');assert.notEqual(g.workspace.result.status,'followup_clarification_needed');assert.ok(g.workspace.result.candidate_cards.length>0);
});
test('a long unusable reply is quoted up to 80 characters without splitting a character',async()=>{
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'pikacu card');
  const typed='q'.repeat(79)+'😀'+'z'.repeat(60);c=await send(h,c,typed);
  assert.equal(c.workspace.result.status,'followup_clarification_needed');const said=c.messages.at(-1).text;
  assert.ok(said.startsWith('I couldn’t use “'+'q'.repeat(79)+'😀” to narrow'),'quoted to the 80th character, emoji intact');assert.equal(said.includes('z'),false);assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])/.test(said),false);
});
test('exact chat goals cannot regain wrong candidates through later preferences or scope changes',()=>{
  for(const question of ['Recommend English Pikachu ex SV4A 349/190','Recommend English Charizard V SV4A 349/190','Recommend English Potion SV4A 349/190','Recommend English Charizard mystery SV4A 349/190']){
    const turns=[{type:'ask',question}];assert.deepEqual(python({operation:'replay',request:{turns,limit:5}}).candidate_cards,[]);
    turns.push({type:'preferences',preferences:{collecting:{preferred_dex_ids:[6],preferred_releases:[{language:'en',set_code:'SV4A'}]}}});
    for(const more of [[],[{type:'refine',scope:{language:'en'}}],[{type:'inventory',owned_items:[]}]]){
      const r=python({operation:'replay',request:{turns:[...turns,...more],limit:5}});assert.deepEqual(r.candidate_cards,[],question);assert.equal(r.target_intent,null);
    }
  }
  for(const narrowing of [[{type:'reply',text:'SV4A'},{type:'reply',text:'349/190'}],[{type:'refine',scope:{set_code:'SV4A',collector_number:'349/190'}}]]){
    const turns=[{type:'ask',question:'Recommend English Pikachu cards'},...narrowing,{type:'preferences',preferences:{collecting:{preferred_releases:[{language:'en',set_code:'SV4A'}]}}}];
    const r=python({operation:'replay',request:{turns,limit:5}});assert.deepEqual(r.candidate_cards,[]);assert.equal(r.recommendation,null);assert.equal(r.discovery.task,'exact_coordinates');
  }
});
test('explicit followups replace old coordinates and finish while preserving the name',()=>{
  for(const steps of [[{type:'refine',scope:{set_code:'SV4A',collector_number:'348/190'}}],[{type:'reply',text:'SV4A'},{type:'reply',text:'348/190'}]]){
    const turns=[{type:'ask',question:'Recommend Japanese Pikachu BASE1 058/102'},...steps];
    const r=python({operation:'replay',request:{turns,limit:5}});assert.deepEqual(r.candidate_cards.map(c=>c.card_id),['ja:SV4A:348/190:holo']);assert.equal(r.recommendation,null);
  }
  const turns=[{type:'ask',question:'Recommend Japanese リザードンex SV4A 349/190 holo'},{type:'refine',scope:{variant:'normal'}}];
  const r=python({operation:'replay',request:{turns,limit:5}});assert.deepEqual(r.candidate_cards.map(c=>c.card_id),['ja:SV4A:349/190:normal']);
  const wrong=python({operation:'replay',request:{turns:[{type:'ask',question:'Recommend English Mew MEW 001/165'}],limit:5}});assert.deepEqual(wrong.candidate_cards,[]);
});
