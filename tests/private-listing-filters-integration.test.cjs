"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const React=require("react"),{renderToStaticMarkup}=require("react-dom/server");
const component=require("./helpers/shopifyBuyingUiHarness.cjs");
const sample=require("./commerceSamples.cjs"),{product}=require("./shopifyCatalogSamples.cjs");
const {normalizeCatalog}=require("../src/lib/pokemon/shopifyCatalog.cjs");
const {defaultOfferFilters}=require("../src/lib/pokemon/shopperOfferFilters.cjs");

// Mount the two real page layers. Network-backed agent state and order submission
// are replaced at their component boundaries so this test cannot place an order.
const empty=()=>null,asModule=component=>({__esModule:true,default:component});
const Board=()=>null,Order=()=>null,Review=()=>null,ShopifyPaths=()=>null;
// A saved choice names the card it was saved for, as the server's reference does.
const ref=offer=>({...offer.shopify_catalog,card_id:offer.card_id});
function find(tree,type){
  if(Array.isArray(tree))return tree.flatMap(node=>find(node,type));
  if(!React.isValidElement(tree))return [];
  return [...(tree.type===type?[tree]:[]),...find(tree.props.children,type)];
}
function page(t) {
  const features={browsingBeta:true,readOnlyOffers:true,readOnlySources:["snkrdunk","mercari"],
    shopifyEnabled:true,shopifyBuyingEnabled:true,bnsSandboxPreview:true,bnsSandboxOrders:true,orderPartition:"offline-preview"};
  const holder=component("PrivateShopper.tsx",features,{"./MobileAgent":asModule(empty),"./PrivateWorkspace":asModule(empty),
    "./PartnerHandoff":{},"./ShopperOfferFilters":asModule(empty)});
  const clock=Date.parse("2026-10-22T01:05:00Z"),chosen=sample.offer(),receipt=sample.preview();
  const card={card_id:sample.research().card_id,name:"Pikachu",language:"ja",set_code:"SV2A",collector_number:"173/165"};
  const snkr=(id,grade)=>({...chosen,offer_id:id,source:"snkrdunk",native_id:id,
    url:"https://snkrdunk.com/apparels/12345/used/"+id,grade:{...chosen.grade,value:grade}});
  const offers=[chosen,snkr("53001","10"),snkr("53002","9"),
    {...chosen,offer_id:"mercari9",grade:{...chosen.grade,value:"9"}}];
  const products=["10","9"].map((grade,i)=>{
    const p=product({id:String(i+1),number:"173/165"});
    p.title=p.variants[0].title="Synthetic Japanese Pikachu SV2A 173/165 PSA "+grade;
    return p;
  });
  const shop=normalizeCatalog({products},card,{now:clock});
  const shop9=shop.offers.find(o=>o.grade.value==="9"),shop10=shop.offers.find(o=>o.grade.value==="10");
  receipt.sandbox_order_recipient={country:"HK"};
  receipt.sandbox_order_review="fixture-review";
  const flow={research:{...sample.research(),offers},chosen,selection:sample.selection(),receipt,clock,
    grade:"10",currency:"JPY",country:"HK",region:"",pending:"",rows:offers,certificateResults:{}};
  const state={flow,card,ready:true,sheet:"compare",pending:"",error:"",thread:{id:"offline-chat"},messages:[],
    cards:[],history:[],bookmarks:[],compareIds:[],feedback:{},shopify:{research:shop,pending:false,hidden:false}};
  const shopChoice={result:{choice:null},pending:false,release(){}};
  let choiceArgs,agentArgs;
  const deps={"next/link":asModule(empty),"lucide-react":new Proxy({},{get:()=>empty}),
    "./useMobileAgent":asModule(args=>{agentArgs=args;return state;}),"./useShopifyChoice":asModule(args=>{choiceArgs=args;return shopChoice;}),
    "./OfferEvidenceBoard":asModule(Board),"./ShopifyBuyingPaths":asModule(ShopifyPaths),
    "./BnsSandboxOrder":{...asModule(Order),BnsSandboxResume:empty},"../live/BnsReview":asModule(Review),
    "./PrivateDecisionReview":asModule(empty),"./BnsSandboxDestination":asModule(empty),"./OfferJourney":asModule(empty),
    "../live/LiveCollector":{CurrentCards:({children})=>children,CatalogArtwork:empty},
    "../live/PsaCertificate":asModule(empty),"../live/CertificateEvidence":asModule(empty)};
  const mobile=component("MobileAgent.tsx",holder.tree.props,deps);
  t.after(()=>{mobile.dispose();holder.dispose();});
  const render=()=>mobile.update(holder.tree.props);
  const workspace=()=>mobile.tree.props.children.props;
  const sheet=(part)=>find(workspace().dialog,part);
  return {sheet,state,clock,shopChoice,shop9,shop10,chosen,receipt,render,
    view:()=>renderToStaticMarkup(workspace().dialog),workspace,
    board:()=>sheet(Board)[0].props,choiceArgs:()=>choiceArgs,
    activeGradeFilter:()=>agentArgs.customGradeFilter,
    rerenderFilters(){holder.update({});render();},
    filters(patch={}){
      holder.tree.props.listingFilters.controls.props.onChange({...defaultOfferFilters(),...patch});
      holder.update({});render();
    }};
}

test("the private comparison intersects marketplace and grade choices with Shopify variants and the active buying path",t=>{
  const h=page(t);
  assert.equal(h.workspace().offerCount,6);
  h.filters({markets:["snkrdunk","shopify"],grades:["PSA:9"],estimateSnkrdunkFee:true});
  assert.deepEqual(h.board().offers.map(o=>o.offer_id),["53002",h.shop9.offer_id]);
  assert.equal(h.board().shopifyReturnedCount,1);
  // PSA 9 alone is still a PSA 9 search (walkthrough 6, 2026-12-09: a one-grade filter searched with no grade).
  assert.equal(h.board().requestedPsaGrade,"9");
  assert.equal(h.choiceArgs().requestedGrade,"9");
  assert.equal(h.activeGradeFilter().researchGrade,"9");
  assert.equal(h.board().showSnkrdunkFeeEstimate,true);
  assert.equal(h.workspace().offerCount,2);
  // A saved listing outside the filters still shows, so it can be cleared, but offers no buying path (filteredOut;
  // review 2026-12-11: hidden, its choose results and Review selected Shopify offer showed nothing).
  h.shopChoice.result.choice=ref(h.shop10);h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["filters"],"the pre-filter Shopify variant may not continue");
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.refreshable),[false],"its search row is outside: Refresh offers, not the listing");
  h.shopChoice.result.choice=ref(h.shop9);h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),[null],"the matching Shopify variant keeps its buying path");
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.savedCard),[null],"only another card's choice names a card");
  // The listing as Pot last read it decides too: a recheck that shows a PSA 10 title is outside a PSA 9 filter, even if
  // the search row said PSA 9 (review 2026-12-11, panel1).
  h.shopChoice.result.offer=h.shop10;h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["filters"],"the fresh read is outside the filters");
  h.shopChoice.result.offer=h.shop9;h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),[null]);
  delete h.shopChoice.result.offer;
  // Once the panel releases the offer (60 s, a hidden tab), the listing as Pot last read it still decides, not the
  // older search row (review 2026-12-11, cardlog1).
  h.shopChoice.lastRead=h.shop10;h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["filters"],"the last read is still outside the filters");
  // Pot's remembered read set it aside, so reading the listing again may bring it back (review 2026-12-11, verlog1);
  // a search row isn't Pot's read, so it isn't offered then (newest1).
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.refreshable),[false],"no source given: not Pot's read");
  h.shopChoice.lastReadSource="read";h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>[p.props.refreshable,p.props.justRead]),[[true,false]]);
  h.shopChoice.lastReadSource="row";h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>[p.props.refreshable,p.props.justRead]),[[false,false]],"a search row isn't Pot's read");
  // Read just now and still outside: Refresh stays, held until the read is released, instead of vanishing for a
  // minute (review 2026-12-11, readsrc1).
  h.shopChoice.lastReadSource="server";h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>[p.props.refreshable,p.props.justRead]),[[true,true]],"read just now");
  delete h.shopChoice.lastReadSource;
  h.shopChoice.lastRead=h.shop9;h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),[null]);
  delete h.shopChoice.lastRead;
  // A choice saved for another card doesn't continue on this one; the note names that card when Pot has shown it.
  h.shopChoice.result.choice={...ref(h.shop9),card_id:"another-card"};h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["other_card"]);
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.savedCard),[null],"a card Pot hasn't shown is not named");
  h.state.bookmarks=[{id:"b1",card:{card_id:"another-card",name:"Synthetic Other",collector_number:"9/9"}}];h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.savedCard),["Synthetic Other 9/9"]);
  h.state.bookmarks=[];h.state.cards=[{card_id:"another-card",name:"Synthetic Shown",collector_number:"8/9"}];h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.savedCard),["Synthetic Shown 8/9"]);
  // The open card's own name and number: the label goes on until it tells them apart (review 2026-12-11, lastread1).
  h.state.cards=[{card_id:"another-card",name:h.state.card.name,collector_number:h.state.card.collector_number,set_code:"SYN9",language:"ja"}];h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.savedCard),[`${h.state.card.name} ${h.state.card.collector_number} · SYN9`]);
  // Only another card's choice names a card: this card's choice, shown among the results, doesn't.
  h.shopChoice.result.choice=ref(h.shop9);h.state.cards=[{card_id:h.state.card.card_id,name:"Synthetic This",collector_number:"1/9"}];h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>[p.props.filteredOut,p.props.savedCard]),[[null,null]]);
  h.shopChoice.result.choice={...ref(h.shop9),card_id:"another-card"};
  h.state.cards=[];
  // Under the filters, a listing the current offers don't name at all can't be judged: it is not_listed.
  h.shopChoice.result.choice={...ref(h.shop9),variant_id:"gid://shopify/ProductVariant/999999"};h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["not_listed"]);
  h.shopChoice.result.choice=ref(h.shop9);h.render();
  h.filters({markets:["snkrdunk","shopify"],grades:["PSA:9","PSA:10"]});
  assert.equal(h.board().requestedPsaGrade,"","two grades search with no grade");
  assert.equal(h.choiceArgs().requestedGrade,"");
  h.filters({markets:["snkrdunk"],grades:["PSA:9"]});
  assert.deepEqual(h.board().offers.map(o=>o.offer_id),["53002"]);
  assert.equal(h.board().shopifyReturnedCount,0);
  assert.equal(h.board().onShopifyReveal,undefined);
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["filters"],"Shopify filtered out: the saved choice can only be cleared");
  h.shopChoice.result.choice=null;h.render();
  assert.equal(h.sheet(ShopifyPaths).length,0,"and with no saved choice, no panel");
  h.shopChoice.pending="select";h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),[null],"a check in progress still shows");
  h.shopChoice.pending="";h.shopChoice.error="This listing’s check is over a minute old. Refresh offers, then choose it again.";h.render();
  assert.equal(h.sheet(ShopifyPaths).length,1,"and so does its message");
  h.shopChoice.error="";
  h.shopChoice.result.choice=ref(h.shop9);
  h.filters({markets:[],grades:null});
  assert.equal(h.workspace().offerCount,0);
  assert.deepEqual(h.board().offers,[]);
  h.filters();
  assert.equal(h.workspace().offerCount,6);
  assert.equal(h.board().shopifyReturnedCount,2);
  assert.equal(h.board().requestedPsaGrade,"10");
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),[null]);
  // A graded (PSA 9) search judges the listing as last read too: the row matches, a recheck that reads PSA 10 doesn't.
  Object.assign(h.shop9,{listing_quantity:1,currency:"USD",identity_evidence:{...h.shop9.identity_evidence,claims:{...h.shop9.identity_evidence?.claims,language:"ja"}}});
  h.state.gradedOfferSearch={cardId:h.state.card.card_id,intent:{language:"ja",grade:"9",comparison:"lte",priceMinor:Number.MAX_SAFE_INTEGER}};h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),[null],"the PSA 9 row is in the graded scope");
  h.shopChoice.result.offer={...h.shop9,grade:h.shop10.grade};h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["filters"],"its fresh read as PSA 10 is not");
  h.shopChoice.result.offer={...h.shop9,listing_quantity:null};h.render();
  assert.deepEqual(h.sheet(ShopifyPaths).map(p=>p.props.filteredOut),["filters"],"nor one that now needs checking, while those are folded away");
  delete h.shopChoice.result.offer;delete h.state.gradedOfferSearch;
});

test("a filtered-out Buy&Ship seller loses its quote, checkout and selected-listing link until filters are reset",t=>{
  const h=page(t);
  h.state.sheet="handoff";h.render();
  assert.equal(h.sheet(Order)[0].props.review,h.receipt.sandbox_order_review);
  const originalQuote=h.sheet(Order)[0].props.quote;
  for(const patch of [{markets:["snkrdunk"]},{grades:["PSA:9"]}]) {
    h.filters(patch);
    assert.equal(h.sheet(Review).length,0);
    assert.equal(h.sheet(Order).length,0);
    assert.match(h.view(),/selected seller is outside your current filters/);
    h.state.sheet="compare";h.render();
    assert.doesNotMatch(h.view(),/aria-label="Listing link"/);
    h.filters();
    assert.match(h.view(),/aria-label="Listing link"/);
    h.state.sheet="handoff";h.render();
    assert.equal(h.sheet(Review).length,1);
    assert.equal(h.sheet(Order)[0].props.quote,originalQuote);
    assert.equal(h.sheet(Order)[0].props.listing,h.chosen);
  }
});

test("a PSA grade selected in chat updates the grade choices and keeps marketplaces and fee estimate",t=>{
  const h=page(t);
  assert.equal(h.activeGradeFilter(),undefined);
  h.filters({markets:["snkrdunk"],grades:["BGS:9.5","PSA:10"],estimateSnkrdunkFee:true});
  assert.equal(h.activeGradeFilter().selectPsaGrade("9.5"),false);
  h.rerenderFilters();
  assert.deepEqual(Array.from(h.workspace().listingFilters.controls.props.value.grades),["BGS:9.5","PSA:10"]);
  assert.equal(h.activeGradeFilter().selectPsaGrade("9"),true);
  h.rerenderFilters();
  const choices=h.workspace().listingFilters.controls.props.value;
  assert.deepEqual(Array.from(choices.grades),["PSA:9"]);
  assert.deepEqual(Array.from(choices.markets),["snkrdunk"]);
  assert.equal(choices.estimateSnkrdunkFee,true);
  assert.deepEqual(h.board().offers.map(o=>o.offer_id),["53002"]);
});
