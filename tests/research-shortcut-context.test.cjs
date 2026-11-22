'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {researchShortcutCard,cardResearchQuery}=require('../src/lib/pokemon/mobileAgent.cjs');
const charizard={card_id:'ja:SV4A:349/190:holo',name:'リザードンex',set_code:'SV4A',collector_number:'349/190',language:'ja'},pikachu={card_id:'ja:PMCG1:035/102:normal',name:'ピカチュウ',set_code:'PMCG1',collector_number:'035/102',language:'ja'},revision='c'.repeat(64);
const context=(cards=[charizard])=>({workspace:{version:4,needs_reconfirmation:false,result:{catalog_revision:revision,candidate_cards:cards}},message:{role:'assistant',status:'accepted',workspaceVersion:4,catalogRevision:revision,cards}});
test('PSA shortcut uses the current exact Charizard printing instead of a Pikachu starter',()=>{const c=researchShortcutCard(context());assert.equal(c.card_id,charizard.card_id);assert.equal(cardResearchQuery(c,'PSA 10'),'リザードンex SV4A 349/190 PSA 10');});
test('historical or failed catalog messages cannot restore a withdrawn target',()=>{
 for(const edit of [c=>c.workspace.result=null,c=>c.workspace.needs_reconfirmation=true,c=>c.workspace.busy=true,c=>c.message.catalogRevision='d'.repeat(64),c=>c.message.workspaceVersion=3,c=>c.message.status='failed',c=>c.message.cards=[pikachu],c=>c.workspace.result.candidate_cards=[],c=>delete c.workspace]){
  const c=context();edit(c);assert.equal(researchShortcutCard(c),null);
 }
});
test('multiple current printings need explicit current target or same-card research',()=>{const c=context([charizard,pikachu]);assert.equal(researchShortcutCard(c),null);assert.equal(researchShortcutCard({...c,targetId:charizard.card_id}).card_id,charizard.card_id);assert.equal(researchShortcutCard({...c,targetId:'missing'}),null);assert.equal(researchShortcutCard({...c,activeCard:charizard,researchCardId:charizard.card_id}).card_id,charizard.card_id);assert.equal(researchShortcutCard({...c,activeCard:charizard,researchCardId:pikachu.card_id}),null);});
test('a new draft takes precedence and cannot borrow an older active printing',()=>{const c={...context(),activeCard:charizard,researchCardId:charizard.card_id};for(const cards of [[],[charizard,pikachu]])assert.equal(researchShortcutCard({...c,draft:{cards}}),null);assert.equal(researchShortcutCard({...c,draft:{cards:[pikachu]}}).card_id,pikachu.card_id);assert.equal(researchShortcutCard({...c,workspace:{needs_reconfirmation:true,result:null},draft:{cards:[pikachu]}}),null);});

// Exercise the actual hook; only React scheduling, navigation and I/O are fake.
function runtime(relative,dependencies={}){
  const cells=[],effects=[],modules=new Map();let cursor=0,dirty=true,value;
  const hooks={
    useState(initial){const i=cursor++;if(!(i in cells))cells[i]={value:typeof initial==='function'?initial():initial};return[cells[i].value,next=>{cells[i].value=typeof next==='function'?next(cells[i].value):next;dirty=true;}];},
    useRef(initial){const i=cursor++;if(!(i in cells))cells[i]={current:initial};return cells[i];},
    useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}},
    useCallback(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))cells[i]={deps,value:fn};return cells[i].value;}
  };
  function load(file){
    file=path.resolve(__dirname,'../src/components/creator/pokemon',file);if(modules.has(file))return modules.get(file).exports;
    const m={exports:{}};modules.set(file,m);const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    vm.runInNewContext(code,{module:m,exports:m.exports,require(id){
      if(id==='./useShopifyCatalog')return require('./helpers/disabledShopifyHook.cjs');
      if(id==='./useSoldReference')return require('./helpers/disabledSoldReferenceHook.cjs');
      if(id==='react')return hooks;if(id in dependencies)return dependencies[id];
      if(id==='next/navigation')return{useRouter:()=>({replace(){}}),useSearchParams:()=>({get:()=>null})};
      if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));
      throw Error('Unexpected dependency '+id);
    },Date,AbortController,Set,Map,Error,crypto:require('node:crypto').webcrypto,setTimeout:()=>0,clearTimeout(){}});
    return m.exports;
  }
  const hook=load(relative).default;
  function render(){cursor=0;dirty=false;value=hook(dependencies.props);while(effects.length)effects.shift()();return value;}
  return {get value(){return value;},render,async settle(){for(let i=0;i<24;i++){if(dirty)render();await Promise.resolve();}if(dirty)render();return value;},dispose(){for(const c of cells)c?.cleanup?.();}};
}

function shortcutHarness(cards=[charizard],{reconfirm=false}={}){
 const requests=[],research=[],grades=[],c=context(cards),thread={id:'current-chat',version:1,busy:false,messages:[{id:'catalog-message',...c.message}],workspace:{...c.workspace,needs_reconfirmation:reconfirm}};
 const flow={running:{current:false},pending:'',error:'',grade:'9',research:null,country:'HK',region:'',bindingKey:'',reset(){flow.research=null;},setGrade(value){grades.push(value);},setCountry(){},setRegion(){},async researchOffers(payload){research.push(structuredClone(payload));flow.research={card_id:payload.card_id};}};
 const api=async(operation,payload)=>{requests.push({operation,payload});if(operation==='bootstrap')return{};if(['bookmark-list','chat-list'].includes(operation))return[];if(operation==='chat-create')return thread;if(operation==='chat-send')return thread;throw Error('Unexpected API '+operation);};
 const h=runtime('shopper/useMobileAgent.ts',{'../../pokemonClient':{pokemonApi:api},'../live/useCommerceFlow':{__esModule:true,default:()=>flow},'../live/useConversationCommerce':{__esModule:true,default:()=>()=>{}},props:{browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk']}});
 return {...h,get value(){return h.value;},requests,research,grades,async open(){await h.settle();await h.value.send('Recommend Japanese Charizard cards');await h.settle();}};
}
test('actual quick action binds Charizard plus explicit PSA10 without reinterpreting a Pikachu query or stale PSA9',async t=>{
 const h=shortcutHarness();t.after(()=>h.dispose());await h.open();await h.value.researchPsa10();await h.settle();
 assert.equal(h.research.length,1);assert.equal(h.research[0].card_id,charizard.card_id);assert.equal(h.research[0].query,'リザードンex SV4A 349/190 PSA 10');assert.deepEqual(h.research[0].platforms,['snkrdunk']);assert.equal(h.research[0].product_urls,undefined);assert.equal(h.requests.filter(r=>r.operation==='chat-send').length,1);assert.equal(h.grades.at(-1),'10');
});
test('actual ambiguous or withdrawn workspace refuses quick research without fallback',async t=>{
 for(const [cards,options] of [[[charizard,pikachu],{}],[[charizard],{reconfirm:true}], [[],{}]]){
  const h=shortcutHarness(cards,options);t.after(()=>h.dispose());await h.open();await h.value.researchPsa10();await h.settle();assert.equal(h.research.length,0);assert.match(h.value.error,/Choose an exact|catalog changed/i);
 }
});
