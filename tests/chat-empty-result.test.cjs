'use strict';
// Live walkthrough (2026-12-08): "PSA 10 Charizard ex SAR from Shiny Treasure ex" found no card and the chat answered
// in the catalog's own words ("Clarify the requested exclusions, referenced checklist or unresolved collection scope
// before choosing a target."). The next message, "Charizard ex Shiny Treasure ex", went to the catalog as a reply that
// narrows the earlier results; there were none, so the chat stayed stuck. The real conversation service and workspace;
// only the catalog is a stub that answers in the catalog's result shape.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {conversationText,emptyResult,CATALOG_SCOPE_FALLBACK}=require('../src/lib/pokemon/conversationText.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {localize}=require('../src/lib/pokemon/replyLanguage.cjs');
const REV='b'.repeat(64),CARD={card_id:'ja:SV4A:349/190:holo',name:'リザードンex',set_code:'SV4A',collector_number:'349/190'};
const JARGON='Clarify the requested exclusions, referenced checklist or unresolved collection scope before choosing a target.';
// What the catalog returns when it finds no card for the question and waits on scope.
const empty=(over={})=>({status:'evidence_or_scope_needed',discovery:{task:'printed_qualifier_scope_needed',cards:[]},candidate_cards:[],
  selection_blockers:['supported_catalog_scope_needed'],next_step:{field:'collection_evidence',prompt:JARGON},...over});

function harness(){
  const records=new Map(),calls=[];
  const store={async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},async list(){return [];},async delete(o,k,id){records.delete(o+'/'+k+'/'+id);}};
  const client={async advance({session,action,limit}){
    calls.push(structuredClone(action));
    const turns=[...(session?.turns||[]),action],goal=[...turns].reverse().find(t=>t.type==='ask')?.question||'';
    const found=/SV4a 349\/190|Shiny Treasure ex$/i.test(goal)&&!/SAR/.test(goal);
    const base=found?{status:'candidate_clarification_needed',discovery:{task:'character_cards',cards:[CARD]},candidate_cards:[CARD],selection_blockers:[],next_step:{field:'card_id',prompt:'Which card?'}}
      :action.type==='reply'?empty({status:'followup_clarification_needed',next_step:{field:'scope_or_new_question',prompt:'Clarify the language, printed release code, number or source-declared finish, or start a new collection question.'}}):empty();
    const result={...base,catalog_revision:REV,turn_count:turns.length,goal_question:goal,preferences:{},card_selection_blockers:{},selected_catalog_target:null,target_intent:null};
    return {status:'accepted',session:{schema:'pokemon.pivota-collector-session.v1',turns,limit,expected_revision:REV},result,next_step:result.next_step};
  }};
  const authenticate=async c=>({id:c.id}),workspace=createPrivateCollectorWorkspace({client,store:createMemoryStore(),authenticate});
  return {chats:createConversationService({workspace,authenticate,store}),calls,ctx:{id:'synthetic-empty-owner'}};
}
const send=(h,c,text,extra={})=>h.chats.send(h.ctx,{id:c.id,version:c.version,text,...extra});

test('a search that finds nothing says so in the shopper\'s words and how to search, not the catalog\'s scope prompt',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await send(h,c,'PSA 10 Charizard ex SAR from Shiny Treasure ex',{grade_kept:true});
  assert.deepEqual(h.calls,[{type:'ask',question:'Charizard ex SAR from Shiny Treasure ex'}],'the catalog is asked without the kept grade');
  const reply=c.messages.at(-1);
  assert.equal(reply.role,'assistant');assert.deepEqual(reply.cards,[]);
  assert.doesNotMatch(reply.text,/Clarify the requested exclusions|referenced checklist|collection scope/);
  assert.match(reply.text,/I couldn’t find “PSA 10 Charizard ex SAR from Shiny Treasure ex” in Pot’s catalog\./);
  assert.match(reply.text,/name, set code and number/);assert.match(reply.text,/Leave out rarity marks such as SAR/);
  assert.match(reply.text,/Your next message starts a new search\./);
});

test('the next message after a search that found nothing is a new search, and finds the card',async()=>{
  const h=harness();let c=await h.chats.create(h.ctx,{});
  c=await send(h,c,'PSA 10 Charizard ex SAR from Shiny Treasure ex',{grade_kept:true});
  c=await send(h,c,'Charizard ex Shiny Treasure ex');
  assert.deepEqual(h.calls.at(-1),{type:'ask',question:'Charizard ex Shiny Treasure ex'},'asked as a new question, not a reply');
  const reply=c.messages.at(-1);
  assert.equal(reply.cards.length,1);assert.equal(reply.cards[0].card_id,CARD.card_id);
  assert.doesNotMatch(reply.text,/couldn’t use|narrow the current results/);
  // The earlier question named no language, so there is nothing to say about what was not kept (walkthrough 12-09).
  assert.doesNotMatch(reply.text,/carried over|named a language/);
  // A complete identity typed there is a new question too, in the catalog's request form.
  const h2=harness();let d=await h2.chats.create(h2.ctx,{});
  d=await send(h2,d,'Charizard ex SAR from Shiny Treasure ex');d=await send(h2,d,'Charizard ex SV4a 349/190');
  assert.equal(h2.calls.at(-1).type,'ask');assert.match(h2.calls.at(-1).question,/Charizard ex SV4a 349\/190/);
  assert.equal(d.messages.at(-1).cards.length,1);
});

test('the fallback Pot reads is the catalog journey\'s own, word for word',()=>{
  assert.equal(CATALOG_SCOPE_FALLBACK,JARGON);
  const engine=fs.readFileSync(path.resolve(__dirname,'../commerce-backend/pokemon_index/collector_journey.py'),'utf8');
  assert.ok(engine.includes("or '"+CATALOG_SCOPE_FALLBACK+"'"),'collector_journey.py no longer falls back to this prompt');
});

test('only an answer with nothing to narrow restarts; every other answer keeps its reply handling',()=>{
  assert.equal(emptyResult(empty()),true);
  const card={card_id:CARD.card_id};
  for(const [why,result] of [
    ['a card is shown',empty({candidate_cards:[card]})],
    ['discovery lists cards',empty({discovery:{task:'printed_qualifier_scope_needed',cards:[card]}})],
    ['an inventory is open',empty({inventory:{items:[]}})],
    ['another blocker',empty({selection_blockers:['supported_catalog_scope_needed','exact_printing_needed']})],
    ['no blocker',empty({selection_blockers:[]})],
    ['a filter is in force',empty({scope_filters:{language:'ja'}})],
    ['a comparison is open',empty({discovery:{task:'printed_qualifier_scope_needed',cards:[],comparison:{left:'a',right:'b'}}})],
    ['Pot asked which character',empty({discovery:{task:'need_character_or_coordinates',cards:[]}})],
    ['a price question needs a card',empty({discovery:{task:'market_evidence_needed',cards:[]}})],
    ['a target is set',empty({status:'catalog_target_selected'})],
    ['a reply the catalog could not use',empty({status:'followup_clarification_needed',next_step:{field:'scope_or_new_question',prompt:'Clarify the language.'}})],
    ['the catalog asks which base printing',empty({next_step:{field:'collection_evidence',prompt:'This catalog cannot verify edition or a graded copy. Which base printing should we explore before reviewing copy evidence?'}})],
  ]){
    assert.equal(emptyResult(result),false,why);
    assert.equal(conversationText('the shiny one',result).action.type,'reply',why);
  }
  // A long message is never a way past the reply length boundary.
  assert.equal(conversationText('x'.repeat(201),empty()).action.type,'reply');
  // "New question:" keeps its own handling.
  assert.deepEqual(conversationText('New question: Charizard ex SV4a 349/190',empty()).action.type,'ask');
});

test('the not-found reply is written in the shopper\'s language, their own words kept',()=>{
  const text='I couldn’t find “リザードン SAR” in Pot’s catalog. Search with the card’s name, set code and number as printed at the bottom of the card, for example “Charizard ex SV4a 349/190” or “ピカチュウ SV2a 173/165”. Leave out rarity marks such as SAR and grades such as PSA 10: you choose the grade when you compare offers. Your next message starts a new search.';
  for(const lang of ['zh-Hans','zh-Hant','ja']){
    const out=localize(text,lang);
    assert.doesNotMatch(out,/couldn’t find|Search with|Your next message/,lang);assert.match(out,/リザードン SAR/,lang);assert.match(out,/SV4a 349\/190/,lang);
  }
});
