"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const mount=require("./helpers/shopifyBuyingUiHarness.cjs");
const {gradedOfferScope}=require("../src/lib/pokemon/gradedOfferScope.cjs");
const card={card_id:"ja:SV4A:236/190:holo",name:"ピカチュウ",language:"ja",set_code:"SV4A",collector_number:"236/190"};
const intent={language:"ja",grader:"PSA",grade:"10",currency:"USD",priceMinor:30000,comparison:"lt",priceBasis:"item_ask"};
const source="https://www.ebay.com/itm/100000000001";

test("a broad USD ask distinguishes confirmed matches, unresolved original currencies, and excluded listings",()=>{
  const offer={card_id:card.card_id,price_minor:29999,currency:"USD",listing_quantity:1,grade:{kind:"slab",company:"PSA",value:"10"},
    identity_evidence:{status:"candidate",target_card_id:card.card_id,claims:{language:"ja"}}};
  const scope=(changes,search=intent)=>gradedOfferScope({...offer,...changes},card,search);
  assert.equal(scope({}),"matching"); assert.equal(scope({price_minor:30000}),"excluded");
  assert.equal(scope({price_minor:30000},{...intent,comparison:"lte"}),"matching");
  assert.equal(scope({currency:"JPY"}),"needs_check");
  assert.equal(scope({listing_quantity:null}),"needs_check");
  assert.equal(scope({listing_quantity:3}),"excluded");
  assert.equal(scope({identity_evidence:{status:"candidate",claims:{language:null}}}),"needs_check");
  assert.equal(scope({identity_evidence:{status:"candidate",claims:{language:"en"}}}),"excluded");
  assert.equal(scope({card_id:"ja:X:001/001:holo"}),"excluded");
  assert.equal(scope({identity_evidence:{status:"conflict"}}),"excluded");
  assert.equal(scope({grade:{kind:"slab",company:"PSA",value:"9"}}),"excluded");
  assert.equal(scope({price_minor:null}),"excluded");
});
test("picker keeps the graded language, ignores replaced searches and selects an actual catalog printing",async t=>{
  const requests=[],picks=[];
  const ui=mount("SellerPrintingPicker.tsx",{language:"ja",ready:true,sources:["SNKRDUNK","Mercari","Shopify stores"],onChoose:c=>picks.push(c)},{
    "../../pokemonClient":{pokemonApi:(op,input,signal)=>new Promise(resolve=>requests.push({op,input,signal,resolve}))}});
  t.after(()=>ui.dispose());
  const submit=text=>{
    ui.find(e=>e.type==="input")[0].props.onChange({target:{value:text}});ui.update({});
    ui.find(e=>e.type==="form")[0].props.onSubmit({preventDefault(){}});ui.update({});
  };
  submit("Charizard");submit("SV4a 236/190");assert.equal(requests[0].signal.aborted,true);
  assert.equal(requests[1].op,"catalog/search");assert.equal(requests[1].input.q,"ja SV4a 236/190");
  requests[1].resolve({cards:[card,{...card,card_id:"en:FOO:236/190:holo",language:"en"}],total:2,offset:0});
  requests[0].resolve({cards:[],offset:0,total:0});await new Promise(setImmediate);ui.update({});
  const choices=ui.find(e=>e.type==="button" && e.props.children?.some?.(c=>c?.props?.children==="Compare buying options →"));
  assert.equal(choices.length,1);choices[0].props.onClick();
  assert.deepEqual(picks,[card]);assert.match(ui.html,/SNKRDUNK · Mercari · Shopify stores/);
});
test("eBay listing titles open native details, retain a secondary original link and never offer a provider quote",t=>{
  const ui=mount("EbayOfferDetails.tsx",{offer:{title:"Japanese Pikachu PSA 10",url:source},description:"Japanese · PSA 10"},{});
  t.after(()=>ui.dispose());
  assert.equal(ui.find(e=>e.type==="summary")[0].props.children,"Japanese Pikachu PSA 10");
  const links=ui.find(e=>e.type==="a");
  assert.equal(links.length,1);assert.equal(links[0].props.href,source);
  assert.match(ui.html,/Shipping and tax are separate/);assert.doesNotMatch(ui.html,/Buy&amp;Ship|Place order/);
});

test("closing a listing discards its photo panel; opening again requires a fresh photo expansion",t=>{
  const Photos=()=>null,ui=mount("EbayOfferDetails.tsx",{offer:{title:"Pikachu",url:source,photoUrls:["https://i.ebayimg.com/images/g/test/s-l500.jpg"]}},
    {"./EbayListingPhotos":{__esModule:true,default:Photos}});
  t.after(()=>ui.dispose());
  const panels=()=>ui.find(e=>e.type===Photos).length;
  function toggle(open){const element={open};ui.find(e=>e.type==="details")[0].props.onToggle({target:element,currentTarget:element});ui.update({});}
  assert.equal(panels(),0);toggle(true);assert.equal(panels(),1);toggle(false);assert.equal(panels(),0);toggle(true);assert.equal(panels(),1);
});

test("market selection determines exactly which services receive a request, including refresh and no markets",async t=>{
  const harness=require("./helpers/shopifyHookHarness.cjs"),calls=[];
  const {normalizeCatalog}=require("../src/lib/pokemon/shopifyCatalog.cjs");
  const props={browsingBeta:true,readOnlyOffers:true,readOnlySources:["snkrdunk","mercari"],shopifyEnabled:true,selectedMarketSources:["shopify"]};
  const flow={running:{current:false},grade:"",pending:"",research:null,reset(){this.research=null;},setGrade(){},setCountry(){},setRegion(){},
    async researchOffers(p){calls.push([...p.platforms]);this.research={card_id:p.card_id};}};
  const api=async(op,p)=>{
    if(op==="bootstrap")return{};if(["bookmark-list","chat-list"].includes(op))return [];
    if(op==="commerce/research"){calls.push([...p.platforms]);return normalizeCatalog({products:[]},card);}
    assert.fail("Unexpected request "+op);
  };
  const h=harness("shopper/useMobileAgent.ts",{props,api,dependencies:{"../live/useCommerceFlow":{__esModule:true,default:()=>flow},
    "../live/useConversationCommerce":{__esModule:true,default:()=>()=>assert.fail("Chat creation was unexpected")}}});
  t.after(()=>h.dispose());await h.settle();
  async function check(selected,expected){
    props.selectedMarketSources=selected;h.render();await h.settle();calls.length=0;
    await h.value.researchCard(card,[],"10");await h.settle();
    assert.deepEqual(calls,expected);assert.deepEqual([...h.value.requestedMarkets.sources],expected.flat());
  }
  await check(["shopify"],[["shopify"]]);
  await check(["mercari"],[["mercari"]]);assert.equal(h.value.shopify.research,null);
  await check([],[]);assert.equal(flow.research,null);
  await check(["snkrdunk","mercari","shopify"],[["snkrdunk","mercari"],["shopify"]]);
  await check(["shopify"],[["shopify"]]);assert.equal(flow.research,null);
});

function conversationTransport(api,allow=true) {
  const path=require("node:path"),fs=require("node:fs"),ts=require("typescript"),vm=require("node:vm");
  const refs=[];let index=0;
  const hooks={useRef(initial){return refs[index++]??(refs[index-1]={current:initial});},
    useCallback(fn){return fn;}};
  const exports={};
  const script=ts.transpileModule(fs.readFileSync(path.join(__dirname,"../src/components/creator/pokemon/live/useConversationCommerce.ts"),"utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(script,{exports,require:id=>id==="react"?hooks:{pokemonApi:api},crypto:require("node:crypto"),AbortController,setTimeout,clearTimeout});
  return function render(thread=null){index=0;return exports.default(thread,()=>{},()=>{},undefined,allow);};
}
test("a full chat opens one temporary research chain, with separate action IDs and no saved transaction",async()=>{
  const calls=[],capacity=Object.assign(Error("Saved chats are full"),{code:"workspace_retention_limit"});
  const render=conversationTransport(async(op,body)=>{calls.push([op,body]);if(op==="chat-create"||body.conversation?.create)throw capacity;return {operation:op};});
  const transport=render(),offer="snkrdunk:1234";
  await transport("commerce/research",{card_id:card.card_id,platforms:["snkrdunk","mercari"]});
  await transport("commerce/select",{card_id:card.card_id,offer_id:offer});
  await transport("commerce/handoff",{selection_id:"chosen-listing",destination:{country:"HK"}});
  assert.deepEqual(calls.map(([op])=>op),["commerce/research","commerce/research","commerce/select","commerce/handoff"],"the full list is found by the check itself");
  assert.equal(calls[0][1].conversation.create,true);
  const actions=calls.slice(1).map(([,body])=>body.comparison_action);
  assert.ok(actions.every(id=>/^[a-f0-9-]{36}$/.test(id)));assert.equal(new Set(actions).size,3);
  assert.ok(calls.slice(1).every(([,body])=>!("conversation" in body)));assert.equal(transport.isTemporaryComparison(),true);
  await assert.rejects(transport("commerce/read-certificate",{}),{code:"workspace_retention_limit"});
  transport.invalidate();assert.equal(transport.isTemporaryComparison(),false);
  await assert.rejects(transport("commerce/select",{offer_id:offer}),{code:"workspace_retention_limit"});
});
test("another chat failure, a disabled workspace or a provider error cannot replay the research request",async()=>{
  for (const [allow,code,expected] of [[false,"workspace_retention_limit",0],[true,"state_unavailable",0],[true,"workspace_retention_limit",1]]) {
    const calls=[];
    // The chat was never made (its read says so), so nothing was asked of a marketplace.
    const transport=conversationTransport(async(op,body)=>{if(op==="chat-get")throw Object.assign(Error("missing"),{code:"chat_not_found"});
      if(body.conversation?.create)throw Object.assign(Error(code),{code});calls.push(op);throw Error("market unavailable");},allow)();
    await assert.rejects(transport("commerce/research",{card_id:card.card_id}),failure=>{
      assert.equal(failure.sellerResearchNotStarted===true,expected===0);return true;});
    assert.equal(calls.filter(op=>op==="commerce/research").length,expected);
  }
});
test("a failed chat admission is distinguished from an unanswered marketplace",()=>{
  const {mergeResearch}=require("../src/lib/pokemon/shopifyCatalog.cjs");
  const {comparisonChannels}=require("../src/lib/pokemon/comparisonChannels.cjs");
  const result=mergeResearch(null,{card_id:card.card_id,offers:[],platforms:[{source:"shopify",status:"researched",method:"api"}]},card.card_id,
    {requestedSources:["snkrdunk","mercari"],primaryNotStarted:true,primaryError:"Open an existing chat."});
  const coverage=comparisonChannels(result);
  for(const source of ["snkrdunk","mercari"]){
    const row=coverage.rows.find(r=>r.source===source);
    assert.equal(row.state,"Check not started");assert.equal(row.method,"No request sent");
  }
});

test("private side-by-side inspection keeps different currencies and uncertain Shopify printing evidence visible separately",t=>{
  const board=require("./helpers/comparisonBoardHarness.cjs");
  const {clock,listing}=require("./comparisonQualitySamples.cjs");
  const {card:target,product}=require("./shopifyCatalogSamples.cjs");
  const shop=require("../src/lib/pokemon/shopifyCatalog.cjs").normalizeCatalog({products:[product()]},target,{now:clock}).offers[0];
  const local=listing("local"),wrong=listing("wrong",{listing_quantity:3});
  const h=board({offers:[shop,local,wrong],cardId:target.card_id,clock,requestedPsaGrade:"10",filteredMarkets:true});
  t.after(()=>h.dispose());
  assert.equal(h.find(el=>el.type==="button"&&el.props.children==="Compare details").length,2);
  h.click("Compare details");h.click("Compare details");
  const table=h.html.match(/aria-label="Pinned offer comparison"[\s\S]*?<\/table>/)[0];
  assert.match(table,/Compare 2\/2 offers/);assert.match(table,/JPY/);assert.match(table,/USD/);assert.match(table,/Shopify stores/);
  assert.match(table,/Seller did not specify/);assert.doesNotMatch(table,/Lowest|Convert|See delivered price with Buy&amp;Ship/);
  h.update({offers:[local,wrong]});assert.doesNotMatch(h.html,/Compare 2\/2 offers|Shopify stores · #/);
});

test("the separate printing eBay check follows the live access flag, marketplace choice and a representable grade",t=>{
  const Empty=()=>null,mod={__esModule:true,default:Empty},PrintingEbayOffers=()=>null;
  const view=mount("PrivateShopper.tsx",{browsingBeta:true,readOnlyOffers:true,readOnlySources:["snkrdunk","mercari"],shopifyEnabled:true,ebayInviteOffersAvailable:true},{
    "./MobileAgent":mod,"./ShopperOfferFilters":mod,"./PrivateWorkspace":mod,"./PartnerHandoff":{},"./EbayInvitePanel":{PrintingEbayOffers}});
  t.after(()=>view.dispose());
  const filters=()=>view.tree.props.listingFilters;
  const choices=(markets,grades)=>{filters().controls.props.onChange({markets,grades,estimateSnkrdunkFee:false});view.update({});};
  choices(["ebay_us"],null);assert.deepEqual([...filters().marketSources],[]);assert.equal(filters().printingEbayOffers(card,"9").props.grade,"9");
  choices(["ebay_us"],["PSA:10"]);assert.equal(filters().printingEbayOffers(card,"9").props.grade,"10");
  for(const [markets,grades] of [[["mercari"],null],[["ebay_us"],["BGS:10"]],[["ebay_us"],["PSA:9","PSA:10"]],[[],null]]){
    choices(markets,grades);assert.equal(filters().printingEbayOffers,undefined);
  }
  choices(null,null);view.update({ebayInviteOffersAvailable:false});assert.equal(filters().printingEbayOffers,undefined);
});

test("opening the first exact-card comparison keeps the broad results until the shopper changes chats",t=>{
  const Empty=()=>null,mod={__esModule:true,default:Empty},Turn=()=>null,turn={question:"Japanese PSA 10 under $300",intent,offset:0,status:"searching"};
  let clears=0,selected=0;const offers=[];
  const agent={ready:true,sheet:null,thread:null,messages:[],bookmarks:[],cards:[],flow:{grade:"10"}};
  const filters={marketSources:["mercari"],allowsGrade:()=>true};
  const props={agent,listingFilters:filters,onMarketResearch(chosen,scope,seen){assert.equal(chosen,card);assert.equal(scope,intent);assert.equal(seen,offers);selected++;},
    input:"",onInput(){},onSubmit(){},canAct:true,canFindSellers:true,ebaySearch:true};
  const clear=()=>{clears++;};
  const {window}=globalThis;
  const h=mount("PrivateWorkspace.tsx",props,{"./ShopperShell":{...mod,ShopperWelcome:Empty,shopperStyles:{}},
    "./GradedListingSearch":{useGradedListingSearch:()=>({turn,clear})},"./ProductResults":{__esModule:true,default:Turn},
    "./ShopperResearch":mod,"./SellerPrintingPicker":mod,"./ShopperOrders":mod,
    "./PartnerHandoff":{PartnerRequestBanner:Empty}},{window:window||{location:{hash:""},addEventListener(){},removeEventListener(){}}});
  t.after(()=>h.dispose());const original=clears;
  h.find(n=>n.type===Turn)[0].props.onCard(card,intent,offers);assert.equal(selected,1);
  h.update({agent:{...agent,sheet:"compare",thread:{id:"research-chat"},gradedOfferSearch:{cardId:card.card_id,intent}}});
  assert.equal(clears,original);
  h.update({agent:{...agent,sheet:"compare",thread:{id:"other-chat"},gradedOfferSearch:{cardId:card.card_id,intent}}});
  assert.equal(clears,original+1);
});

test("the private Dark Charizard comparison displays both available Shopify cards up front",t=>{
  const board=require("./helpers/comparisonBoardHarness.cjs");
  const {clock}=require("./comparisonQualitySamples.cjs");
  const {product}=require("./shopifyCatalogSamples.cjs");
  const {normalizeCatalog}=require("../src/lib/pokemon/shopifyCatalog.cjs");
  const React=require("react");
  const target={card_id:"en:BASE5:021/082:normal",name:"Dark Charizard",language:"en",set_code:"BASE5",collector_number:"021/082"};
  const merchants=[product(),product({id:"3",shop:"3"})];
  for(const merchant of merchants)merchant.title=merchant.variants[0].title="Pokémon Dark Charizard Team Rocket 21/82";
  merchants[1].media=[];
  merchants[1].variants[0].media=[];
  const research=normalizeCatalog({products:merchants},target,{now:clock});
  assert.equal(research.offers.length,2);
  const h=board({offers:research.offers,research,cardLayout:true,filteredMarkets:true,shopifyReturnedCount:2,
    cardId:target.card_id,clock,requestedPsaGrade:"10",referenceArtwork:React.createElement("img",{src:"/card-reference.png",alt:""})});
  t.after(()=>h.dispose());
  const cards=h.find(e=>e.type==="article");
  assert.equal(cards.length,2);
  assert.match(h.html,/Shopify stores · Merchant image/);
  assert.match(h.html,/Shopify stores · Card reference/);
  assert.match(h.html,/Grade unknown/);
  assert.equal(h.find(e=>e.type==="a"&&e.props.children==="View listing ↗").length,2);
  assert.doesNotMatch(h.html,/Show Shopify listings|Lowest of|Buy here/);
  const firstCard=h.html.match(/<article\b[^>]*>[\s\S]*?<\/article>/)?.[0]||"";
  const details=firstCard.indexOf("<details");
  assert.ok(details>0);
  for(const label of ["View listing", "Grade unknown"]){
    assert.ok(firstCard.indexOf(label)>=0 && firstCard.indexOf(label)<details,label+" is visible before listing details");
  }
  assert.match(firstCard.slice(0,details),/Check the language, set, finish and edition/);
  assert.match(firstCard.slice(details),/Compare details/);
  assert.ok(h.html.indexOf("Offer sort order")>h.html.lastIndexOf("</article>"));

});

test("merchant thumbnail failure tries each image of the same observation before its catalog reference",t=>{
  const board=require("./helpers/comparisonBoardHarness.cjs");
  const {card,product}=require("./shopifyCatalogSamples.cjs");
  const {normalizeCatalog}=require("../src/lib/pokemon/shopifyCatalog.cjs");
  const React=require("react"), merchant=product();
  const media=merchant.variants[0].media, first=media[0].url;
  const second=first.replace("front","back");
  media.push({...media[0],url:second});
  const now=Date.now(), research=normalizeCatalog({products:[merchant]},card,{now});
  assert.equal(research.offers[0].listing_photos.length,2);
  const h=board({offers:research.offers,research,cardId:card.card_id,cardLayout:true,clock:now,
    referenceArtwork:React.createElement("img",{src:"/card-reference.png",alt:""})});
  t.after(()=>h.dispose());
  const image=url=>h.find(node=>node.type==="img"&&node.props.src===url)[0];
  const failure=image(first).props.onError;failure();h.update({});
  assert.ok(image(second));assert.match(h.html,/Shopify stores · Merchant image/);
  failure();h.update({});assert.ok(image(second),"a repeated error for the first image cannot skip the second");
  image(second).props.onError();h.update({});assert.ok(image("/card-reference.png"));
  assert.match(h.html,/Shopify stores · Card reference/);
  const next=normalizeCatalog({products:[merchant]},card,{now:now+1000});
  h.update({offers:next.offers,research:next,clock:now+1000});assert.ok(image(first));
});

test("the eBay offer card exposes live image provenance, seller grade, uncertainty, and the original listing",t=>{
  const React=require("react");
  const offer={title:"Pokémon Dark Charizard 21/82 Team Rocket PSA 9",url:source,priceMinor:8500,
    photoUrls:["https://i.ebayimg.com/images/g/test/front.jpg","https://i.ebayimg.com/images/g/test/back.jpg"]};
  const h=mount("EbayOfferDetails.tsx",{offer,featured:true,
    matchReason:"Seller title matches the card name, set and number.",referenceArtwork:React.createElement("img",{src:"/card-reference.png",alt:""})});
  t.after(()=>h.dispose());
  assert.match(h.html,/eBay US · Listing photo/);
  assert.match(h.html,/PSA 9 · seller claim/);
  assert.doesNotMatch(h.html,/finish and edition unverified|does not verify/i);
  assert.match(h.html,/\$85\.00/);
  assert.equal(h.find(e=>e.type==="a"&&e.props.children==="View listing ↗")[0].props.href,source);
  h.find(e=>e.type==="button"&&e.props["aria-label"]==="Review eBay listing and photos")[0].props.onClick();
  h.update({});
  assert.equal(h.find(e=>e.type==="details")[0].props.open,true);
  const failFirst=h.find(e=>e.type==="img"&&e.props.src===offer.photoUrls[0])[0].props.onError;
  failFirst();h.update({});failFirst();h.update({});
  assert.match(h.html,/eBay US · Listing photo/);
  h.find(e=>e.type==="img"&&e.props.src===offer.photoUrls[1])[0].props.onError();
  h.update({});
  assert.match(h.html,/eBay US · Card reference/);
});
