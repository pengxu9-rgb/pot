"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const mount=require("./helpers/shopifyBuyingUiHarness.cjs");
const {catalogLanguageQuery}=require("../src/lib/pokemon/commerceChat.cjs");

test("explorer translates language names without discarding card or finish constraints",()=>{
  assert.equal(catalogLanguageQuery("Japanese shiny Pikachu SV4a 236/190"),"ja shiny Pikachu SV4a 236/190");
  assert.equal(catalogLanguageQuery("English Pikachu Master Ball mirror"),"en Pikachu Master Ball mirror");
  assert.equal(catalogLanguageQuery("Gust of Wind"),"Gust of Wind");
});

test("late searches cannot replace a newer printing; choices from separate queries keep their seller identity",async t=>{
  const events=[],requests=[];
  const card=(name,num)=>({card_id:"ja:SV4A:"+num+":holo",name,collector_number:num,language:"ja",set_code:"SV4A"});
  const pika=card("Pikachu","236/190"),mew=card("Mew ex","347/190");
  const state={compare:false,ready:true,cards:[],soldEnabled:false,grade:"",onSellers:c=>events.push(c.card_id)};
  const ui=mount("ShopperResearch.tsx",state,{
    "../../pokemonClient":{pokemonApi:(op,payload,signal)=>new Promise(resolve=>requests.push({op,payload,signal,resolve}))},
    "../live/LiveCollector":{CurrentCards:({children})=>children,CatalogArtwork:()=>null},
    "./useSoldReference":{__esModule:true,default:()=>({load(){},reset(){},forCard(){return {};}})},
    "./SoldReferencePanel":{__esModule:true,default:()=>null},
  });
  t.after(()=>ui.dispose());
  function start(q){
    ui.find(n=>n.type==="input")[0].props.onChange({target:{value:q}});
    ui.update({});
    ui.find(n=>n.type==="form")[0].props.onSubmit({preventDefault(){}});
    ui.update({});
  }
  async function reply(index,c){
    requests[index].resolve({cards:[c],total:1,offset:0,query:requests[index].payload.q});
    await new Promise(done=>setImmediate(done));
    ui.update({});
  }
  start("previous");start("Japanese shiny Pikachu SV4a 236/190");
  assert.equal(requests[0].signal.aborted,true);
  assert.equal(requests[1].op,"catalog/search");
  assert.equal(requests[1].payload.q,"ja shiny Pikachu SV4a 236/190");
  await reply(1,pika);await reply(0,mew);
  ui.click("Compare buying options");
  assert.deepEqual(events,[pika.card_id]);
  const pick=()=>{ui.find(n=>n.type==="button"&&"aria-pressed" in n.props)[0].props.onClick();ui.update({});};
  pick();start("Mew ex");await reply(2,mew);pick();
  ui.update({compare:true});
  assert.match(ui.html,/Pikachu/);assert.match(ui.html,/Mew ex/);
  for(const button of ui.find(n=>n.type==="button"&&n.props.children==="Compare buying options"))button.props.onClick();
  assert.deepEqual(events,[pika.card_id,pika.card_id,mew.card_id]);
});
