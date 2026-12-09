'use strict';
// Walkthrough 7 (2026-12-09), "Umbreon VMAX alt art Evolving Skies PSA 9 under $1500": the alt art was the sixth of
// six cards with five shown; a follow-up naming "Umbreon VMAX 215/203" was refused for want of a set code; the
// "$1500" was dropped; and nothing called 215/203 the alt art. Card records below copy the live catalog's fields.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {askedFirst}=require('../src/lib/pokemon/rarityMark.cjs');
const {rarityLabel,isAltArt}=require('../src/lib/pokemon/rarityLabel.cjs');
const {conversationText}=require('../src/lib/pokemon/conversationText.cjs');
const {typedPriceCap}=require('../src/lib/pokemon/broadShoppingIntent.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const {createCollectorClient}=require('../src/lib/pokemon/vendor/collectorClient.cjs');

const card=(name,number,rarity,variant,set='SWSH7',setName='Evolving Skies')=>({card_id:`en:${set}:${number}:${variant}`,name,
  collector_number:number,rarity,variant,set_code:set,set_name:setName,language:'en'});
const UMBREON=[card('Umbreon V','094/203','Holo Rare V','holo'),card('Umbreon VMAX','095/203','Holo Rare VMAX','holo'),
  card('Umbreon V','188/203','Ultra Rare','holo'),card('Umbreon V','189/203','Ultra Rare','holo'),
  card('Umbreon VMAX','214/203','Secret Rare','holo_rainbow'),card('Umbreon VMAX','215/203','Secret Rare','holo')];
const numbers=cards=>cards.map(c=>c.collector_number);

test('the shopper\'s words order the cards: the named name first, and the alt art first when asked',()=>{
  assert.deepEqual(numbers(askedFirst(UMBREON,'Umbreon VMAX alt art Evolving Skies PSA 9 under $1500')),
    ['215/203','095/203','214/203','094/203','188/203','189/203']);
  assert.deepEqual(numbers(askedFirst(UMBREON,'Umbreon VMAX Evolving Skies')),['095/203','214/203','215/203','094/203','188/203','189/203']);
  // "Umbreon V" is not inside "Umbreon VMAX": the V cards go first.
  assert.deepEqual(numbers(askedFirst(UMBREON,'Umbreon V Evolving Skies')),['094/203','188/203','189/203','095/203','214/203','215/203']);
  // Nothing named, or every card named: the catalog's order stays. No card is ever removed.
  assert.deepEqual(numbers(askedFirst(UMBREON,'Umbreon Evolving Skies')),numbers(UMBREON));
  assert.deepEqual(numbers(askedFirst(UMBREON,undefined)),numbers(UMBREON));
  assert.equal(askedFirst(UMBREON,'Umbreon VMAX alternate art').length,6);
  assert.deepEqual(numbers(askedFirst(UMBREON,'umbreon vmax alt-art')).slice(0,1),['215/203']);
});

test('a rarity mark still orders first among cards of one name',()=>{
  const mew=[card('Mew ex','151/165','Double Rare','holo','SV3pt5','151'),card('Mew ex','205/165','Special Illustration Rare','holo','SV3pt5','151')];
  assert.deepEqual(numbers(askedFirst(mew,'Mew ex SAR 151 PSA 10')),['205/165','151/165']);
});

test('a Sword & Shield VMAX secret rare that is not the rainbow reads as the alternate art; nothing else does',()=>{
  assert.equal(rarityLabel(UMBREON[5]),'Secret Rare · Alternate art');
  assert.equal(rarityLabel(UMBREON[4]),'Secret Rare','the rainbow');
  assert.equal(rarityLabel(UMBREON[1]),'Holo Rare VMAX');
  assert.equal(rarityLabel(UMBREON[3]),'Ultra Rare','a V alt art cannot be told from its full art in this data');
  assert.equal(isAltArt(card('Lugia VSTAR','211/195','Secret Rare','holo_gold','SWSH12','Silver Tempest')),false);
  assert.equal(isAltArt(card('Gengar VMAX','271/264','Secret Rare','holo','SWSH8','Fusion Strike')),true);
  assert.equal(isAltArt({...UMBREON[5],language:'ja',card_id:'ja:S6a:095/069:holo',set_code:'S6a'}),false,'English sets only');
  assert.equal(isAltArt(card('Charizard ex','223/197','Special Illustration Rare','holo','SV3','Obsidian Flames')),false);
});

test('the hub header tags the alternate art beside its printing',()=>{
  const source=require('node:fs').readFileSync(path.join(__dirname,'../src/components/creator/pokemon/shopper/MobileAgent.tsx'),'utf8');
  assert.match(source,/\{isAltArt\(a\.card\)&&<> <span className=\{s\.grade\}>Alt art<\/span><\/>\}/);
});

const shown={goal_question:'Umbreon VMAX alt art Evolving Skies PSA 9 under $1500',status:'recommendation_ready',
  candidate_cards:UMBREON.slice(0,5),trace:[{action:'ask'}]};
test('a card named by the set\'s number after a one-set list is asked with that set',()=>{
  for(const text of ['None of these is the alt art. I want the Umbreon VMAX 215/203','Umbreon VMAX 215/203','I\'m looking for the Umbreon VMAX 215/203.',
    'What about Umbreon VMAX 215/203?']){
    const r=conversationText(text,shown,'Umbreon VMAX alt art Evolving Skies PSA 9 under $1500');
    assert.deepEqual(r.action,{type:'ask',question:'English Umbreon VMAX SWSH7 215/203'},text);
    assert.match(r.notice,/using Evolving Skies, the set of the cards shown/,text);
  }
});

test('the set is not borrowed when the number, the list or the message says otherwise',()=>{
  const reply=(text,result=shown)=>conversationText(text,result,'x').action.type;
  assert.equal(reply('I want the Umbreon VMAX 215/198'),'reply','another set\'s total');
  assert.equal(reply('Not the Umbreon VMAX 215/203'),'reply','a negation');
  assert.equal(reply('Japanese please. Umbreon VMAX 215/203'),'reply','a language the new question would drop');
  assert.equal(reply('Holo only. Umbreon VMAX 215/203'),'reply','a printing');
  assert.equal(reply('First edition. Umbreon VMAX 215/203'),'reply','an edition');
  assert.equal(reply('On eBay. Umbreon VMAX 215/203'),'reply','a market');
  const mixed={...shown,candidate_cards:[...UMBREON.slice(0,2),card('Umbreon VMAX','095/198','Holo Rare','holo','SWSH6','Chilling Reign')]};
  assert.equal(reply('Umbreon VMAX 215/203',mixed),'reply','the list spans two sets');
});

test('one US dollar amount with a bound is the chat\'s price limit; anything else is none',()=>{
  assert.deepEqual(typedPriceCap('Umbreon VMAX alt art Evolving Skies PSA 9 under $1500'),{minor:150000,currency:'USD'});
  assert.deepEqual(typedPriceCap('Charizard up to 1,500 USD'),{minor:150000,currency:'USD'});
  assert.deepEqual(typedPriceCap('Mew ex $40 or less'),{minor:4000,currency:'USD'});
  assert.deepEqual(typedPriceCap('budget $300 for Pikachu'),{minor:30000,currency:'USD'});
  assert.deepEqual(typedPriceCap('Gengar under $99.5'),{minor:9950,currency:'USD'});
  for(const text of ['Pikachu $20','Pikachu under HK$500','between $100 and $200','PSA 10 under 1500','Pikachu under CA$40','Pikachu under 500 HKD'])
    assert.equal(typedPriceCap(text),null,text);
});

test('the chat-typed limit reaches the hub and reads as this chat\'s',()=>{
  const fs=require('node:fs'),dir=path.join(__dirname,'../src/components/creator/pokemon/shopper/');
  const agent=fs.readFileSync(dir+'MobileAgent.tsx','utf8'),hook=fs.readFileSync(dir+'useMobileAgent.ts','utf8');
  assert.match(agent,/const hubBudget=a\.typedBudget\?\?\(hasBudget/);
  assert.match(agent,/\(a\.typedBudget\?" · this chat":""\)/);
  assert.match(hook,/const cap=shared\.typedPriceCap\(text\);if\(cap&&canAct\(\)\)setTypedBudget\(cap\);/);
  assert.match(hook,/if\(grade===null\)setTypedBudget\(null\);/,'cleared with the typed grade');
});

test('the catalog is asked for eight cards',async()=>{
  const root=path.resolve(__dirname,'..'),calls=[],records=new Map(),authenticate=async c=>({id:c.id});
  const python=value=>{const r=spawnSync('python3',['-B','-m','tests.chat_identity_rehearsal'],{cwd:path.join(root,'commerce-backend'),input:JSON.stringify(value),encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
    assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
  const client=createCollectorClient({baseUrl:'http://127.0.0.1',allowLoopback:true,maxAttempts:1,timeoutMs:30000,
    fetchImpl:async(url,options)=>{const request=JSON.parse(options.body);calls.push(request);const result=python({operation:'replay',request});
      return new Response(JSON.stringify(result),{status:result.error?400:200,headers:{'content-type':'application/json'}});}});
  const workspace=createPrivateCollectorWorkspace({client,authenticate,store:createMemoryStore()});
  const store={async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},async list(){return[];},async delete(o,k,id){records.delete(o+'/'+k+'/'+id);}};
  const chats=createConversationService({workspace,authenticate,store}),ctx={id:'synthetic-walk7-owner'};
  let c=await chats.create(ctx,{});
  c=await chats.send(ctx,{id:c.id,version:c.version,text:'Japanese Charizard ex SV4A 349/190'});
  assert.ok(calls.length>0);assert.ok(calls.every(call=>call.limit===8),JSON.stringify(calls.map(call=>call.limit)));
  assert.equal(c.messages.at(-1).status,'accepted');
});
