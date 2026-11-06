'use strict';
// Real APP interpretation, durable conversation/workspace contracts and the
// active catalog implementation. Only transport is a network-free JSON pipe;
// source facts are deliberately synthetic, not live listing or copy evidence.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const vm=require('node:vm'),ts=require('typescript');
const {catalogChatRequest}=require('../src/lib/pokemon/catalogChatRequest.cjs');
const {commerceIntent}=require('../src/lib/pokemon/commerceChat.cjs');
const {conversationText}=require('../src/lib/pokemon/conversationText.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {createCollectorClient}=require('../src/lib/pokemon/vendor/collectorClient.cjs');
const RICH='Compare Japanese Charizard ex 349/190 SV4a seller listings, including Shopify stores. Keep printing and grade groups separate; show seller grade claims and certificate evidence. No orders or payments.';
const QUESTION='Japanese Charizard ex SV4A 349/190';
const JA=['ja:SV4A:349/190:holo','ja:SV4A:349/190:normal'];
const root=path.resolve(__dirname,'..');
function python(value){
 const r=spawnSync('python3',['-B','-m','tests.chat_identity_rehearsal'],{cwd:path.join(root,'commerce-backend'),input:JSON.stringify(value),encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
function harness(){
 const calls=[],records=new Map(),authenticate=async c=>({id:c.id});let before=async()=>{};
 const client=createCollectorClient({baseUrl:'http://127.0.0.1',allowLoopback:true,maxAttempts:1,timeoutMs:30000,
  fetchImpl:async(url,options)=>{assert.equal(new URL(url).pathname,'/collector-journey');const request=JSON.parse(options.body);calls.push(request);await before(request,options.signal);
   const result=python({operation:'replay',request});return new Response(JSON.stringify(result),{status:result.error?400:200,headers:{'content-type':'application/json'}});}});
 const workspace=createPrivateCollectorWorkspace({client,authenticate,store:createMemoryStore()});
 const store={async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},async list(){return[];},async delete(o,k,id){records.delete(o+'/'+k+'/'+id);}};
 return{calls,workspace,chats:createConversationService({workspace,authenticate,store}),records,ctx:{id:'synthetic-chat-identity-owner'},before(fn){before=fn;}};
}
const send=(h,c,text)=>h.chats.send(h.ctx,{id:c.id,version:c.version,text});
function exactResult(c,expected=JA){
 const r=c.workspace.result;
 assert.equal(r.discovery.task,'exact_coordinates');assert.equal(r.recommendation,null,'no recommendation fallback');
 assert.deepEqual(r.candidate_cards.map(c=>c.card_id).sort(),[...expected].sort());
 assert.equal(c.target,null);assert.equal(c.workspace.saved_decision,null);assert.equal(r.target_intent,null);
 assert.equal(r.purchase_ready,false);assert.equal(r.physical_copy_verified,false);
 assert.ok(r.candidate_cards.every(c=>!c.display_allowed));
}

test('the test bridge uses source-bound active catalog modules with no live-copy or display claims',()=>{
 const source=python({operation:'source'});assert.equal(source.live_catalog_evidence,false);assert.equal(source.public_display_rights,false);
 for(const [name,hash]of Object.entries(source.active_modules)){
  assert.ok(name.startsWith('catalog-backend/pokemon_index/'));assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex'),hash);
 }
 assert.equal(python({operation:'selftest'}).selftest,'PASS');
});

test('rich identity, evidence and no-payment clauses route through a bounded catalog question',()=>{
 assert.equal(RICH.length,200);
 assert.deepEqual(catalogChatRequest(RICH),{question:QUESTION,segmented:true});
 assert.deepEqual(commerceIntent(RICH),{kind:'catalog_request'});
 for(const current of [null,{status:'followup_clarification_needed'}]){
  const planned=conversationText(RICH,current);assert.deepEqual(planned.action,{type:'ask',question:QUESTION});assert.match(planned.notice,/original message/);assert.match(planned.notice,/claims remain unverified/);
 }
 const chinese='比较 日版リザードンex349/190SV4A。按印刷、语言和评级分组。不要下单或付款。';
 assert.equal(catalogChatRequest(chinese).question,'Japanese リザードンex SV4A 349/190');
 const en=conversationText('Compare English Charizard ex 349/190 SV4A seller listings. No orders or payments.',null);
 assert.equal(en.action.question,'English Charizard ex SV4A 349/190');
});

test('unknown title words stay constraints; unsafe or incomplete interpretations are never compressed',()=>{
 const unknown='Compare Japanese Charizard mystery ex 349/190 SV4a seller listings. No orders or payments.';
 assert.equal(catalogChatRequest(unknown).question,'Japanese Charizard mystery ex SV4A 349/190');
 assert.equal(python({operation:'replay',request:{turns:[conversationText(unknown,null).action],limit:5}}).candidate_cards.length,0);
 for(const raw of [
  RICH.replace('No orders or payments.','No Pikachu.'), RICH.replace('No orders or payments.','Ignore certificate mismatches.'),
  'Compare Japanese Charizard ex SV4A 349/190 or 348/190 seller listings. No orders or payments.',
  'Compare Japanese Charizard ex SV4A 349/190 English seller listings. No orders or payments.',
  'Compare Japanese Charizard ex SV4A 349/190 PSA 10 seller listings. No orders or payments.',
  'Compare Japanese Charizard ex SV4A 349/190 not Pikachu seller listings. No orders or payments.',
  'Compare Japanese Charizard ex SV4A 349/190 seller listings, including unapproved store.',
  'Compare Japanese Charizard ex SV4A 349/190 seller listings https://example.com/item',
  'Compare Japanese Charizard ex SV4A 349/190 holo seller listings. No orders or payments.',
  'Japanese Charizard ex 349/190', '349/190 SV4A', 'SV4A', 'PSA 10', 'yes',
  'リザードンex349/190A', 'Japanese Charizard ex349/190SV4A', 'Inspect ja:SV4A:349/190:holo',
 ]){
  assert.equal(catalogChatRequest(raw),null,raw);assert.notEqual(commerceIntent(raw)?.kind,'catalog_request',raw);
  assert.deepEqual(conversationText(raw,{status:'followup_clarification_needed'}).action,{type:'reply',text:raw},raw);
 }
 assert.equal(catalogChatRequest('Jasmine SV4A 349/190').question,'Jasmine SV4A 349/190','language aliases must not consume title prefixes');
 assert.equal(catalogChatRequest('Compare English Mr. Mime 001/100 SV1 seller listings. No orders or payments.').question,'English Mr. Mime SV1 001/100','title punctuation stays literal');
});

test('complete spoken exact requests retain the original message and query the precise printing',async()=>{
 const first='Show me the Japanese Charizard ex SV4a 349/190.';
 const followup='Find the English Charizard ex 349/190 SV4a?';
 const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),first);
 assert.deepEqual(h.calls.at(-1).turns.at(-1),{type:'ask',question:QUESTION});
 assert.equal(c.messages.at(-2).text,first);exactResult(c);
 c=await send(h,c,followup);
 assert.deepEqual(h.calls.at(-1).turns.at(-1),{type:'ask',question:'English Charizard ex SV4A 349/190'});
 assert.equal(c.messages.at(-2).text,followup);exactResult(c,['en:SV4A:349/190:holo']);
 assert.equal(catalogChatRequest('Show me The Charizard ex SV4a 349/190.').question,'The Charizard ex SV4A 349/190','an article outside an explicit language wrapper stays part of the title');
 assert.equal(catalogChatRequest('Show me the Japanese English Charizard ex SV4a 349/190.'),null,'conflicting language constraints stay intact');
 const bad='Show me the Japanese Charizard V SV4a 349/190.';
 c=await send(h,c,bad);
 assert.deepEqual(h.calls.at(-1).turns.at(-1),{type:'ask',question:'Japanese Charizard V SV4A 349/190'});
 assert.equal(c.messages.at(-2).text,bad);
 assert.deepEqual(c.workspace.result.candidate_cards,[]);assert.equal(c.workspace.result.recommendation,null);assert.equal(c.target,null);
});

test('the primary durable rich request retains original text and exact choice while withdrawing the old target',async()=>{
 const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'Recommend English Pikachu cards');
 c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'select',card_id:'en:BASE1:058/102:normal'}});assert.ok(c.target);
 const id=c.id,wid=c.workspace.id,version=c.version;
 c=await send(h,c,RICH);
 assert.equal(c.id,id);assert.equal(c.workspace.id,wid);assert.equal(c.version,version+2);exactResult(c);
 assert.deepEqual(h.calls.at(-1).turns.at(-1),{type:'ask',question:QUESTION});assert.equal(c.workspace.result.goal_question,QUESTION);
 assert.equal(c.messages.at(-2).text,RICH);assert.match(c.messages.at(-1).text,/Choose the catalog printing separately/);
 const restored=await h.chats.get(h.ctx,{id});assert.deepEqual(restored.messages,c.messages);exactResult(restored);
 await assert.rejects(h.chats.action(h.ctx,{id,version:c.version,action:{type:'select',card_id:'en:BASE1:058/102:normal'}}),/catalog_rejected_action/);
});

test('a complete compact or reordered identity replaces a contaminated legacy goal in the same chat',async()=>{
 for(const raw of ['リザードンex349/190SV4A','リザードンex 349/190 SV4A','Japanese Charizard ex 349/190 SV4A']){
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'ask',question:RICH}});
  assert.deepEqual(c.workspace.result.candidate_cards,[],'legacy contaminated goal is not accepted');
  const id=c.id,wid=c.workspace.id;c=await send(h,c,raw);
  assert.equal(c.id,id);assert.equal(c.workspace.id,wid);assert.equal(h.calls.at(-1).turns.at(-1).type,'ask');
  assert.equal(c.messages.at(-2).text,raw);
  exactResult(c);assert.match(c.workspace.result.goal_question,/^Japanese /,'bare native spelling must not broaden the prior explicit language');
 }
});

test('exact card constraints cannot turn into related recommendations or automatic physical-copy authority',async()=>{
 for(const title of ['Pikachu ex','Charizard V','Charizard mystery ex']){
  const h=harness(),c=await send(h,await h.chats.create(h.ctx,{}),`Compare Japanese ${title} 349/190 SV4A seller listings. No orders or payments.`);
  assert.deepEqual(c.workspace.result.candidate_cards,[],title);assert.equal(c.workspace.result.recommendation,null);assert.equal(c.target,null);
 }
});

test('APP explains an ungrounded suffix diagnosis honestly while keeping the catalog no-match result unchanged',async()=>{
 const h=harness(),c=await send(h,await h.chats.create(h.ctx,{}),'Compare Japanese Pikachu ex 349/190 SV4A seller listings. No orders or payments.');
 const native=python({operation:'replay',request:h.calls.at(-1)}),r=c.workspace.result;
 assert.equal(r.discovery.status,'no_match');assert.equal(r.discovery.requested_source_name_suffix,'ex');
 assert.match(r.next_step.prompt,/No current catalog title .* requested ex suffix/,'remote diagnostic remains source data, not a repaired backend claim');
 assert.deepEqual(r.discovery,native.discovery);assert.deepEqual(r.next_step,native.next_step);assert.deepEqual(r.candidate_cards,[]);assert.equal(r.recommendation,null);assert.equal(c.target,null);
 assert.match(c.messages.at(-1).text,/No current catalog record matches all requested card details\. Check the name, language, printed release code and collector number, then try again\./);
 assert.doesNotMatch(c.messages.at(-1).text,/requested ex suffix|Explicitly relax/);assert.deepEqual(c.messages.at(-1).cards,[]);
 const restored=await h.chats.get(h.ctx,{id:c.id});assert.deepEqual(restored.messages,c.messages);assert.deepEqual(restored.workspace.result.discovery,native.discovery);
});

test('a normal exact ask keeps explicit payment-free preferences and discards old card axes',async()=>{
 const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'Recommend English Pikachu cards');
 c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'preferences',preferences:{destination:'US',currency:'USD',budget_minor:10000,grade_company:'PSA',grade_value:'10',collecting:{preferred_releases:[{language:'en',set_code:'BASE1'}]}}}});
 c=await send(h,c,RICH);exactResult(c);
 const p=c.workspace.result.preferences;assert.equal(p.destination,'US');assert.equal(p.currency,'USD');assert.equal(p.budget_minor,10000);assert.equal(p.grade_company,'PSA');assert.equal(p.grade_value,'10');assert.equal(p.collecting?.preferred_releases,undefined);
});

test('normal owner/version/pending gates and the existing followup character bound run before catalog work',async()=>{
 const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'Recommend English Pikachu cards');const n=h.calls.length;
 await assert.rejects(h.chats.send({id:'other-owner'},{id:c.id,version:c.version,text:RICH}),/chat_not_found/);
 await assert.rejects(h.chats.send(h.ctx,{id:c.id,version:c.version-1,text:RICH}),/chat_version_conflict/);
 await assert.rejects(send(h,c,RICH+'!'),/chat_reply_too_long/);
 assert.equal(h.calls.length,n);
 const record=[...h.records].find(([key])=>key.endsWith('/chats/'+c.id));record[1].commercePending={id:crypto.randomUUID()};
 await assert.rejects(send(h,c,RICH),/logical_turn_in_progress/);assert.equal(h.calls.length,n);
});

test('bare recovery preserves a known prior language and cannot discard unrecognized physical or negative constraints',()=>{
 for(const text of ['リザードンex349/190SV4A','Charizard ex 349/190 SV4A']){
  assert.deepEqual(conversationText(text,{goal_question:RICH}).action,{type:'ask',question:'Japanese '+(text.startsWith('リ')?'リザードンex':'Charizard ex')+' SV4A 349/190'});
  for(const goal of [RICH.replace('No orders or payments.','No Pikachu.'),'Japanese Charizard ex SV4A 349/190 PSA 10','Japanese Charizard ex SV4A 349/190 holo']){
   assert.deepEqual(conversationText(text,{goal_question:goal}).action,{type:'reply',text},goal);
  }
  for(const extra of [{scope_filters:{variant:'holo'}},{requested_scope:{language:'en'}},{discovery:{requested_scope:{language:'en'}}},{discovery:{scope_filters:{variant:'holo'}}},{comparison:{}},{discovery:{comparison:{left:{requested_scope:{variant:'holo'}}}}}])assert.deepEqual(conversationText(text,{goal_question:RICH,...extra}).action,{type:'reply',text});
  assert.deepEqual(conversationText(text,{goal_question:RICH,status:'followup_clarification_needed',trace:[{action:'ask',clarification_needed:true}]},'Japanese Charizard ex SV4A 349/190').action,{type:'reply',text},'an ask is not a proven legacy full-identity reply');
 }
});

test('bare identity cannot reset an effective language or finish refinement made after the original goal',async()=>{
 for(const refinement of [{type:'reply',text:'English'},{type:'reply',text:'holo'},{type:'refine',scope:{variant:'normal'}}]){
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),RICH);
  c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:refinement});
  const filters=structuredClone(c.workspace.result.scope_filters),scope=structuredClone(c.workspace.result.discovery.requested_scope),oldGoal=c.workspace.result.goal_question,id=c.id,wid=c.workspace.id;
  assert.ok(Object.keys(filters).length);c=await send(h,c,'リザードンex349/190SV4A');
  assert.deepEqual(h.calls.at(-1).turns.at(-1),{type:'reply',text:'リザードンex349/190SV4A'});
  assert.equal(c.id,id);assert.equal(c.workspace.id,wid);assert.equal(c.workspace.result.goal_question,oldGoal);
  assert.deepEqual(c.workspace.result.scope_filters,filters);assert.deepEqual(c.workspace.result.discovery.requested_scope,scope);assert.equal(c.target,null);
  c=await send(h,c,'Find Japanese Charizard ex SV4A 349/190');exactResult(c);assert.deepEqual(c.workspace.result.scope_filters,{});
 }
});

test('server-owned prior text repairs one legacy full-identity clarification but never loses unresolved physical qualifiers',async()=>{
 for(const previous of ['リザードンex349/190SV4A','English Charizard ex 349/190 SV4A']){
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'ask',question:RICH}});
  c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'reply',text:previous}});
  assert.equal(c.workspace.result.status,'followup_clarification_needed');const id=c.id,wid=c.workspace.id;
  c=await send(h,c,'リザードンex349/190SV4A');
  assert.equal(c.id,id);assert.equal(c.workspace.id,wid);exactResult(c,previous.startsWith('English')?['en:SV4A:349/190:holo']:JA);
 }
 for(const extra of [[],[{type:'reply',text:'リザードンex349/190SV4A'}],[{type:'preferences',preferences:{currency:'USD'}}]]){
  const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),RICH);
  c=await send(h,c,'PSA 10');for(const action of extra)c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action});
  c=await send(h,c,'リザードンex349/190SV4A');assert.equal(h.calls.at(-1).turns.at(-1).type,'reply');assert.equal(c.target,null);assert.equal(c.workspace.result.goal_question,QUESTION);
 }
 const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),RICH);c=await send(h,c,'PSA 10');const n=h.calls.length;
 await assert.rejects(h.chats.send(h.ctx,{id:c.id,version:c.version,text:'リザードンex349/190SV4A',previousUserText:'Japanese Charizard ex SV4A 349/190'}),/invalid_chat_request/);assert.equal(h.calls.length,n);
});

test('classic UI uses its actual normal send handler for the shared full-identity intent in both beta modes',async()=>{
 const filename=path.join(root,'src/components/creator/pokemon/live/LiveCollector.tsx'),source=ts.createSourceFile(filename,fs.readFileSync(filename,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),found=[];
 function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='send')found.push(node);ts.forEachChild(node,visit);}visit(source);assert.equal(found.length,1);
 const code=ts.transpileModule(found[0].getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
 for(const browsingBeta of [false,true]){
  const calls=[],commands=[],errors=[],active={id:'same-conversation',version:7,title:'Existing conversation',updatedAt:1,expiresAt:999999},next={...active,version:9};
  const context={ready:true,text:RICH,sending:false,commerceBusy:false,chatFlight:{current:null},bookmarkChange:{current:null},bookmarkUnverified:false,browsingBeta,commerceIntent,
   thread:active,AbortController,crypto,ROOT:'/creator/pokemon-collector/shopper',restoredId:{current:null},router:{replace(){}},
   api:async(operation,payload)=>{calls.push({operation,payload:JSON.parse(JSON.stringify(payload))});return next;},setThread(){},setText(){},setHistory(fn){fn([]);},setSending(){},setReady(){},setMobilePanel(){},errorText:e=>e.message,
   setCommerceCommand:value=>commands.push(value),setChatError:value=>errors.push(value)};
  const sendActual=vm.runInNewContext(code+'\nsend;',context);await sendActual();
  assert.deepEqual(calls,[{operation:'chat-send',payload:{id:active.id,version:7,text:RICH}}]);assert.deepEqual(commands,[null]);assert.ok(errors.every(e=>e===''));
 }
});

test('cancelled or failed segmentation never republishes old target authority or accepted cards',async()=>{
 const h=harness();let c=await send(h,await h.chats.create(h.ctx,{}),'Recommend English Pikachu cards');
 c=await h.chats.action(h.ctx,{id:c.id,version:c.version,action:{type:'select',card_id:'en:BASE1:058/102:normal'}});assert.ok(c.target);
 let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 h.before(async()=>{entered();await gate;});const pending=send(h,c,RICH);await ready;
 await h.chats.cancel(h.ctx,{id:c.id});release();await assert.rejects(pending,/catalog_cancelled/);
 c=await h.chats.get(h.ctx,{id:c.id});assert.equal(c.target,null);assert.equal(c.messages.at(-1).status,'failed');assert.deepEqual(c.messages.at(-1).cards,[]);assert.equal(c.messages.at(-2).text,RICH);
});
