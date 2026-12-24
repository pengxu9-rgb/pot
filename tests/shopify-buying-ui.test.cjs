'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const harness=require('./helpers/shopifyHookHarness.cjs'),component=require('./helpers/shopifyBuyingUiHarness.cjs'),board=require('./helpers/comparisonBoardHarness.cjs');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs'),{fingerprint,warnings}=require('../src/lib/pokemon/shopifyBuying.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const conversation='11111111-1111-4111-8111-111111111111',choiceId='22222222-2222-4222-8222-222222222222';
const empty=(version=0)=>({schema:'pokemon.shopify-choice.v1',status:'empty',version,busy:false,choice:null});
const fresh=(changes={})=>normalizeCatalog({products:[product(changes)]},card);
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
async function selected(offer,version=2,status='selected'){
 const now=Date.now();return {schema:'pokemon.shopify-choice.v1',status,version,busy:false,choice:{choice_id:choiceId,version,conversation_id:conversation,card_id:card.card_id,
  product_id:offer.shopify_catalog.product_id,variant_id:offer.shopify_catalog.variant_id,merchant_id:offer.shopify_catalog.merchant_id,fingerprint:await fingerprint(offer),candidate_fingerprint:null,observed_at:offer.observed_at,selected_at:new Date(now).toISOString(),expires_at:new Date(now+1800000).toISOString(),retention_expires_at:new Date(now+86400000).toISOString()},offer,warnings:warnings(offer)};
}
function options(offers,transport,extra={}){return {enabled:true,conversationId:conversation,cardId:card.card_id,offers,requestedGrade:'10',transport,...extra};}
function assertReferenceOnly(result){assert.equal(result.offer,undefined);assert.equal(result.direct,undefined);assert.equal(result.bns,undefined);assert.ok(result.choice);assert.doesNotMatch(JSON.stringify(result),/Synthetic seller|cdn\.shopify|synthetic-cards|price_minor|listing_photos/);}

test('actual choice hook restores only owner reference, selects exact visible IDs, and releases raw output without losing intent',async t=>{
 const offers=fresh().offers,response=await selected(offers[0]),calls=[];
 const h=harness('shopper/useShopifyChoice.ts',{props:options(offers,async(op,p)=>{calls.push({op,p});return p.action==='current'?empty():response;})});t.after(()=>h.dispose());await h.settle();
 assert.deepEqual(calls.map(x=>x.p.action),['current']);await h.value.choose(offers[0]);await h.settle();
 assert.equal(calls.length,2);assert.equal(calls[1].op,'shopify-choice');assert.equal(calls[1].p.expected_fingerprint,await fingerprint(offers[0]));assert.equal(calls[1].p.merchant_id,offers[0].shopify_catalog.merchant_id);
 assert.equal(calls[1].p.offer,undefined);assert.equal(calls[1].p.title,undefined);assert.ok(h.value.result.offer);
 h.hide();await h.settle();assertReferenceOnly(h.value.result);h.show();await h.settle();assert.equal(calls.length,2,'visibility never rechecks');
 const restored={...h.value.result};const reloadCalls=[];
 const reload=harness('shopper/useShopifyChoice.ts',{props:options([],async(op,p)=>{reloadCalls.push({op,p});return restored;})});t.after(()=>reload.dispose());await reload.settle();
 assertReferenceOnly(reload.value.result);assert.equal(reloadCalls.length,1);assert.equal(reloadCalls[0].p.action,'current');assert.equal(reloadCalls[0].p.product_id,undefined);
});

test('closed or hidden panel still restores only the owner reference and rejects raw data in a restore',async t=>{
 const response=await selected(fresh().offers[0]),referenceOnly={...response,status:'needs_recheck'};delete referenceOnly.offer;delete referenceOnly.warnings;
 const storage=deferred();let signal,calls=0;
 const h=harness('shopper/useShopifyChoice.ts',{props:options([],async(_op,_p,s)=>{signal=s;calls++;return storage.promise;})});t.after(()=>h.dispose());await h.settle();h.value.release();h.hide();await h.settle();assert.equal(signal.aborted,false);
 storage.resolve(referenceOnly);await h.settle();assertReferenceOnly(h.value.result);assert.equal(calls,1);
 const bad=harness('shopper/useShopifyChoice.ts',{props:options([],async()=>response)});t.after(()=>bad.dispose());await bad.settle();assert.equal(bad.value.result.choice,null);assert.equal(bad.value.result.offer,undefined);assert.match(bad.value.error,/could not be checked/);
});

test('actual hook handles a source-supplied checkout and manual HK/US BNS as separate explicit actions',async t=>{
 const p=product();p.variants[0].checkout_url='https://synthetic-cards.example.org/cart/1:1';p.variants[0].eligible={native_checkout:true};p.variants[0].requires={selling_plan:false,components:false};
 const offers=normalizeCatalog({products:[p]},card).offers,response=await selected(offers[0]),calls=[];
 const h=harness('shopper/useShopifyChoice.ts',{props:options(offers,async(_op,request)=>{calls.push(request);if(request.action==='current')return empty();if(request.action==='direct')return {...response,status:'direct_ready',direct:{status:'ready',checkout_url:offers[0].shopify_catalog.checkout_url}};if(request.action==='bns')return {...response,status:'bns_manual',bns:await require('../src/lib/pokemon/shopifyBnsBridge.cjs').prepareBnsHandoff({offer:offers[0],card_id:card.card_id,destination:request.destination,now:Date.now()})};return response;})});t.after(()=>h.dispose());await h.settle();await h.value.choose(offers[0]);await h.settle();await h.value.direct();await h.settle();assert.equal(h.value.result.status,'direct_ready');assert.notEqual(h.value.result.direct.checkout_url,h.value.result.offer.url);
 for(const destination of [{country:'HK'},{country:'US',state:'CA'}]){await h.value.bns(destination);await h.settle();assert.equal(h.value.result.status,'bns_manual');assert.equal(h.value.result.bns.handoff.quote,null);assert.equal(h.value.result.bns.handoff.order_created,false);assert.deepEqual(h.value.result.bns.handoff.destination,destination);}
 assert.deepEqual(calls.map(x=>x.action),['current','select','direct','bns','bns']);
});

test('actual hook and service complete both paths when every fresh source URL has a new tracking ID',async t=>{
 const now=Date.now(),rows=new Map([['chats/'+conversation,{id:conversation,version:1,expiresAt:now+86400000,pending:null,commercePending:null}]]);let serial=0,amount=10000,reads=0;
 function research(){const p=product({amount}),v=p.variants[0];v.url=`https://synthetic-cards.example.org/products/card-1?variant=1&_gsid=read-${++serial}&utm_source=shopify&utm_medium=catalog`;v.checkout_url='https://synthetic-cards.example.org/cart/1:1';v.eligible={native_checkout:true};v.requires={selling_plan:false,components:false};return normalizeCatalog({products:[p]},card,{now});}
 const service=require('../src/lib/pokemon/shopifyBuyingServer.cjs').createService({authenticate:async()=>({id:'synthetic-owner'}),isEnabled:()=>true,now:()=>now,
  store:{async get(_owner,kind,id){return structuredClone(rows.get(kind+'/'+id)||null);},async put(_owner,kind,id,value){rows.set(kind+'/'+id,structuredClone(value));}},getCard:async()=>({card}),readOffer:async()=>{reads++;return research();},quoteBns:args=>require('../src/lib/pokemon/shopifyBnsBridge.cjs').prepareBnsHandoff({...args,now})});
 const offers=research().offers,requests=[],h=harness('shopper/useShopifyChoice.ts',{props:options(offers,async(_op,p)=>{requests.push(p.action);return service.invoke({},p);})});t.after(()=>h.dispose());await h.settle();
 await h.value.choose(offers[0]);await h.settle();assert.equal(h.value.result.status,'selected');assert.equal(h.value.error,'');
 await h.value.direct();await h.settle();assert.equal(h.value.result.status,'direct_ready');
 amount=12000;await h.value.recheck();await h.settle();assert.equal(h.value.result.status,'needs_confirmation');
 await h.value.confirm();await h.settle();assert.equal(h.value.result.status,'selected');assert.equal(h.value.result.offer.price_minor,12000);
 for(const destination of [{country:'HK'},{country:'US',state:'CA'}]){await h.value.bns(destination);await h.settle();assert.equal(h.value.result.status,'bns_manual');assert.equal(h.value.result.bns.handoff.product_url,h.value.result.offer.url);assert.deepEqual(h.value.result.bns.handoff.destination,destination);assert.equal(h.value.result.bns.handoff.quote,null);assert.equal(h.value.result.bns.handoff.order_created,false);}
 const beforeRestore=reads;h.value.release();await h.settle();await h.value.restore();await h.settle();assert.equal(reads,beforeRestore);assertReferenceOnly(h.value.result);
 assert.deepEqual(requests,['current','select','direct','recheck','confirm','bns','bns','current']);assert.equal(h.value.error,'');
});

test('feature off, hidden actions, stale rows, excluded and sold offers cannot start a selection',async t=>{
 const offers=fresh().offers;let calls=0;
 const props=options(offers,async()=>{calls++;return empty();},{enabled:false}),h=harness('shopper/useShopifyChoice.ts',{props});t.after(()=>h.dispose());await h.settle();await h.value.choose(offers[0]);assert.equal(calls,0);
 props.enabled=true;h.render();await h.settle();assert.equal(calls,1);h.hide({dispatch:false});await h.value.choose(offers[0]);await h.settle();assert.equal(calls,1);h.show();await h.settle();
 props.offers=[];h.render();await h.settle();await h.value.choose(offers[0]);assert.equal(calls,1);
 for(const bad of [fresh({available:false}).offers[0],{...offers[0],identity_status:'identity_conflict'},{...offers[0],grade:{kind:'slab',company:'PSA',value:'9',certificate_verified:false}}]){
  props.offers=[bad];h.render();await h.settle();await h.value.choose(bad);assert.equal(calls,1);
 }
});

test('60-second release, card change, Stop release and disable cancel late path results',async t=>{
 for(const trigger of ['expire','card','stop','disable','hide']){
  const offers=fresh().offers,response=await selected(offers[0]),late=deferred();let signal;
  const props=options(offers,async(_op,p,s)=>{if(p.action==='current')return empty();if(p.action==='select')return response;signal=s;return late.promise;});
  const h=harness('shopper/useShopifyChoice.ts',{props});t.after(()=>h.dispose());await h.settle();await h.value.choose(offers[0]);await h.settle();const pending=h.value.direct();await h.settle();
  if(trigger==='expire'){late.resolve({...response,status:'direct_unavailable',direct:{status:'unavailable',checkout_url:null}});await pending;await h.settle();h.expire();}
  else if(trigger==='card'){props.cardId='ja:SV4A:348/190:holo';h.render();}
  else if(trigger==='disable'){props.enabled=false;h.render();}
  else if(trigger==='hide')h.hide();else h.value.release();
  await h.settle();if(trigger!=='expire'){assert.equal(signal.aborted,true);late.resolve({...response,status:'direct_unavailable',direct:{status:'unavailable',checkout_url:null}});await pending;await h.settle();}
  assert.equal(h.value.result.direct,undefined);assert.equal(h.value.result.offer,undefined);
  if(trigger!=='disable')assert.ok(h.value.result.choice);else assert.equal(h.value.result.choice,null);
 }
});

test('changed evidence needs explicit fingerprint confirmation and a newer choice or clear defeats late handoffs',async t=>{
 const offers=[...fresh().offers,...fresh({id:'2',shop:'2'}).offers],original=await selected(offers[0]),changedOffer=fresh({amount:12000}).offers[0],changed=await selected(changedOffer,4,'needs_confirmation');
 changed.choice.fingerprint=original.choice.fingerprint;changed.choice.candidate_fingerprint=await fingerprint(changedOffer);
 const late=deferred(),calls=[];
 const props=options(offers,async(_op,p)=>{calls.push(p);if(p.action==='current')return empty();if(p.action==='select')return p.variant_id===offers[1].shopify_catalog.variant_id?selected(offers[1],8):original;if(p.action==='recheck')return changed;if(p.action==='confirm')return selected(changedOffer,6);if(p.action==='clear')return empty(9);return late.promise;});
 const h=harness('shopper/useShopifyChoice.ts',{props});t.after(()=>h.dispose());await h.settle();await h.value.choose(offers[0]);await h.settle();await h.value.recheck();await h.settle();assert.equal(h.value.result.status,'needs_confirmation');
 await h.value.confirm();await h.settle();assert.equal(calls.find(x=>x.action==='confirm').expected_fingerprint,await fingerprint(changedOffer));assert.equal(h.value.result.status,'selected');
 const pending=h.value.direct();await h.settle();await h.value.choose(offers[1]);await h.settle();const selectedMerchant=h.value.result.choice.merchant_id;
 late.resolve({...original,status:'direct_unavailable',direct:{status:'unavailable',checkout_url:null}});await pending;await h.settle();assert.equal(h.value.result.choice.merchant_id,selectedMerchant);assert.equal(h.value.result.direct,undefined);
 await h.value.clear();await h.settle();assert.equal(h.value.result.choice,null);assert.equal(h.value.result.version,9);
});

test('actual buying panel has two explicit entries and never calls a path just by selecting its tab',async t=>{
 const offers=fresh().offers,response=await selected(offers[0]),calls=[];
 const h=harness('shopper/useShopifyChoice.ts',{props:options(offers,async(_op,p)=>{calls.push(p);return p.action==='current'?empty():response;})});t.after(()=>h.dispose());await h.settle();await h.value.choose(offers[0]);await h.settle();
 const ui=component('ShopifyBuyingPaths.tsx',{controller:h.value});t.after(()=>ui.dispose());
 assert.match(ui.html,/Buy from the store/);assert.match(ui.html,/Use Buy&amp;Ship/);assert.match(ui.html,/Pot hasn’t verified this card\. Check its version, grade and photos on the listing\./);assert.equal((ui.html.match(/<li>/g)||[]).filter(Boolean).length-(ui.html.match(/<li><a/g)||[]).length,1,"one caution, not a list of everything unknown");assert.doesNotMatch(ui.html,/Not quoted/);
 ui.click('Buy from the store');assert.equal(calls.length,2);assert.match(ui.html,/Check store checkout/);assert.doesNotMatch(ui.html,/>Open merchant checkout/);
 ui.click('Use Buy&Ship');assert.equal(calls.length,2);assert.match(ui.html,/Prepare Buy&amp;Ship details/);assert.doesNotMatch(ui.html,/Place order|Pay now|Lowest in this sample/);
 h.hide();await h.settle();ui.update({controller:h.value});assert.doesNotMatch(ui.html,/Synthetic Japanese|\$100/);assertReferenceOnly(h.value.result);
});

test('manual BNS and unavailable direct paths render honestly with distinct product, quote and shipping amounts',async t=>{
 const offer=fresh().offers[0],response=await selected(offer,4,'bns_manual');response.bns={status:'manual',code:'manual_handoff',message:'Manual URL review only.',entry_url:'https://www.buyandship.today/account/v2020/buyforyou/new/',handoff:{schema:'pokemon.commerce-handoff.v1',status:'manual_handoff_required',mode:'on_demand_research',product_url:offer.url,forwarder:{id:'buyship',label:'Buy&Ship'},message:'Manual URL review only.',quote:null,order_created:false,purchasable:false,purchase_action:null}};
 const controller={result:response,pending:'',error:'',hidden:false,clear(){},release(){},restore(){},recheck(){},confirm(){},direct(){},bns(){}};
 const ui=component('ShopifyBuyingPaths.tsx',{controller});t.after(()=>ui.dispose());ui.click('Use Buy&Ship');
 assert.match(ui.html,/Copy details for Buy&amp;Ship/);assert.match(ui.html,/Copy buying details/);assert.match(ui.html,/Open Buy&amp;Ship request form/);assert.match(ui.html,/one card/);assert.doesNotMatch(ui.html,/provider accepted|Quote ready|Pay now/);
 const changed={...response,status:'needs_confirmation',bns:undefined};ui.update({controller:{...controller,result:changed}});assert.match(ui.html,/The offer changed/);assert.ok(ui.find(n=>n.type==='button'&&n.props.children==='Prepare Buy&Ship details')[0].props.disabled);
 ui.update({controller:{...controller,result:{...response,status:'direct_unavailable',bns:undefined,direct:{status:'unavailable',checkout_url:null}}}});ui.click('Buy from the store');assert.match(ui.html,/Checkout link unavailable/);assert.doesNotMatch(ui.html,/>Open merchant checkout/);assert.match(ui.html,/View merchant product page/);
});

test('actual changed-evidence review visibly exposes certificate-only and grade-only changes before confirmation',async t=>{
 for(const change of ['certificate','grade']){
  const original=fresh().offers[0],offer=structuredClone(original);
  if(change==='certificate'){offer.certificate_number_claim='87654321';offer.certificate={number_claim:'87654321',status:'not_checked',physical_authenticity:'not_verified'};}
  else{offer.grade={...offer.grade,company:'BGS',value:'9.5',special_label:'black_label'};}
  const value=await selected(offer,4,'needs_confirmation');value.choice.fingerprint=await fingerprint(original);value.choice.candidate_fingerprint=await fingerprint(offer);let confirmed=0;
  const controller={result:value,pending:'',error:'',hidden:false,clear(){},release(){},restore(){},recheck(){},confirm(){confirmed++;},direct(){},bns(){},guard(){return true;}};
  const ui=component('ShopifyBuyingPaths.tsx',{controller});t.after(()=>ui.dispose());const beforeConfirm=ui.html.split('Confirm changes')[0];
  const details=ui.find(n=>n.type==='details'&&n.props['aria-label']==='Current merchant evidence')[0];assert.equal(details.props.open,true);
  assert.match(beforeConfirm,change==='certificate'?/87654321/:/BGS 9.5 · black label/);assert.match(beforeConfirm,/not verified with the grader/);assert.match(beforeConfirm,/Availability/);assert.match(beforeConfirm,/Card quantity/);assert.match(beforeConfirm,/Printing remains unverified/);assert.match(beforeConfirm,/actual-copy photos are not confirmed/);assert.match(beforeConfirm,/alt="Store photo 1"/);assert.doesNotMatch(beforeConfirm,/observed 20\d\d-|Source: /);assert.match(beforeConfirm,/src="https:\/\/cdn\.shopify/);
  ui.click('Confirm changes');assert.equal(confirmed,1);assert.doesNotMatch(ui.html,/Lowest in this sample|Authenticated copy|Certificate verified/);
 }
});

test('choice authority bounds the timer and stale direct/product/photo clicks fail closed after expiry or hidden state',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 for(const reason of ['deadline','hidden','context']){
  const p=product();p.variants[0].checkout_url='https://synthetic-cards.example.org/cart/1:1';p.variants[0].eligible={native_checkout:true};p.variants[0].requires={selling_plan:false,components:false};
  const offers=normalizeCatalog({products:[p]},card,{now}).offers,value=await selected(offers[0]);value.choice.expires_at=new Date(now+1000).toISOString();const ready={...value,status:'direct_ready',direct:{status:'ready',checkout_url:offers[0].shopify_catalog.checkout_url}};
  let calls=0;const props=options(offers,async(_op,payload)=>{calls++;return payload.action==='current'?empty():payload.action==='direct'?ready:value;});
  const h=harness('shopper/useShopifyChoice.ts',{props});t.after(()=>h.dispose());await h.settle();await h.value.choose(offers[0]);await h.settle();await h.value.direct();await h.settle();assert.deepEqual(h.timerDelays(),[1000]);
  const ui=component('ShopifyBuyingPaths.tsx',{controller:h.value});t.after(()=>ui.dispose());ui.click('Buy from the store');const links=ui.find(n=>n.type==='a');assert.ok(links.some(n=>n.props.children==='Open merchant checkout ↗'));
  if(reason==='deadline')now+=1500;else if(reason==='hidden')h.hide({dispatch:false});else{props.conversationId='33333333-3333-4333-8333-333333333333';h.render();}
  for(const link of links){let prevented=false;link.props.onClick({preventDefault(){prevented=true;}});assert.equal(prevented,true);}
  await h.settle();assert.equal(h.value.result.direct,undefined);assert.equal(h.value.result.offer,undefined);assert.equal(calls,reason==='context'?4:3);
 }
});

test('manual BNS copy and entry clicks reject expired authority and a different requested destination',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 for(const reason of ['expired','destination']){
  const offers=fresh().offers,value=await selected(offers[0]);value.choice.expires_at=new Date(now+1000).toISOString();const destination=reason==='destination'?{country:'US',state:'CA'}:{country:'HK'};
  const manual={...value,status:'bns_manual',bns:await require('../src/lib/pokemon/shopifyBnsBridge.cjs').prepareBnsHandoff({offer:offers[0],card_id:card.card_id,destination,now})};
  const h=harness('shopper/useShopifyChoice.ts',{props:options(offers,async(_op,p)=>p.action==='current'?empty():p.action==='bns'?manual:value)});t.after(()=>h.dispose());await h.settle();await h.value.choose(offers[0]);await h.settle();await h.value.bns(destination);await h.settle();assert.deepEqual(h.timerDelays(),[1000]);
  const copied=[],ui=component('ShopifyBuyingPaths.tsx',{controller:h.value},{},{navigator:{clipboard:{async writeText(text){copied.push(text);}}}});t.after(()=>ui.dispose());ui.click('Use Buy&Ship');const entry=ui.find(n=>n.type==='a'&&n.props.href===manual.bns.entry_url)[0],copy=ui.find(n=>n.type==='button'&&n.props.children==='Copy buying details')[0];assert.ok(entry);assert.ok(copy);
  // The panel opens at the place the details were prepared for (review 2026-12-24), so only the rule itself can meet another.
  if(reason==='destination'){assert.equal(ui.find(n=>n.type==='select')[0].props.value,'US');assert.equal(h.value.guard(h.value.result,'copy',{country:'HK'}),false);assert.equal(h.value.guard(h.value.result,'bns',{country:'HK'}),false);await h.settle();}
  if(reason==='expired')now+=1500;
  copy.props.onClick();let prevented=false;entry.props.onClick({preventDefault(){prevented=true;}});await h.settle();assert.equal(prevented,true);assert.equal(copied.length,0);assert.equal(h.value.result.bns,undefined);
 }
});

test('board review-choice callback is separate from legacy selection and rejects sold or excluded rows',()=>{
 const good=fresh(),sold=fresh({id:'2',available:false}),bad={...fresh({id:'3'}).offers[0],grade:{kind:'slab',company:'PSA',value:'9',certificate_verified:false}},chosen=[];
 const ui=board({offers:[...good.offers,...sold.offers,bad],cardId:card.card_id,research:good,clock:Date.now(),requestedPsaGrade:'10',initialSection:'all',onShopifyChoose:o=>chosen.push(o)});
 try{const buttons=ui.find(n=>n.type==='button'&&n.props.children==='Buying options');assert.equal(buttons.length,3);assert.equal(buttons.filter(n=>!n.props.disabled).length,1);for(const n of buttons)n.props.onClick();assert.deepEqual(chosen,[good.offers[0]]);assert.doesNotMatch(ui.html,/Select listing|Lowest in this sample/);}finally{ui.dispose();}
});

test('a listing past the 60-second price window offers a live recheck of that variant instead of buying options',()=>{
 const good=fresh(),rechecked=[],chosen=[],later=Date.parse(good.offers[0].fresh_until)+90000;
 const props={offers:good.offers,cardId:card.card_id,research:good,requestedPsaGrade:'10',initialSection:'all',onShopifyChoose:o=>chosen.push(o),onShopifyDetail:o=>rechecked.push(o)};
 const now=board({...props,clock:Date.now()});
 try{assert.equal(now.find(n=>n.type==='button'&&n.props.children==='Buying options'&&!n.props.disabled).length,1);assert.equal(now.find(n=>n.type==='button'&&n.props.children==='Recheck price').length,0);}finally{now.dispose();}
 const stale=board({...props,clock:later});
 try{
  assert.equal(stale.find(n=>n.type==='button'&&n.props.children==='Buying options').length,0);
  const recheck=stale.find(n=>n.type==='button'&&n.props.children==='Recheck price');assert.equal(recheck.length,1);assert.equal(recheck[0].props.disabled,false);
  recheck[0].props.onClick();assert.deepEqual(rechecked,[good.offers[0]]);assert.deepEqual(chosen,[]);assert.match(stale.html,/recheck price/);
 }finally{stale.dispose();}
 // Sold and excluded rows never get the recheck action, stale or not.
 const sold=fresh({id:'2',available:false}),bad={...fresh({id:'3'}).offers[0],grade:{kind:'slab',company:'PSA',value:'9',certificate_verified:false}};
 const gated=board({...props,offers:[...good.offers,...sold.offers,bad],clock:later});
 try{assert.equal(gated.find(n=>n.type==='button'&&n.props.children==='Recheck price').length,1);assert.equal(gated.find(n=>n.type==='button'&&n.props.children==='Buying options').length,2);assert.ok(gated.find(n=>n.type==='button'&&n.props.children==='Buying options').every(n=>n.props.disabled));}finally{gated.dispose();}
 // A row whose check time cannot be read (client clock behind the observation) offers neither buying nor a detail read.
 const skew=board({...props,clock:Date.parse(good.offers[0].observed_at)-5000});
 try{const d=skew.find(n=>n.type==='button'&&/Check listing|Recheck price & photos/.test(String(n.props.children)));assert.equal(d.length,1);assert.equal(!!d[0].props.disabled,true);assert.equal(skew.find(n=>n.type==='button'&&n.props.children==='Recheck price').length,0);}finally{skew.dispose();}
 // While another action is running, every action on a stale row is disabled, including both recheck controls.
 const busyBoard=board({...props,busy:true,clock:later});
 try{const controls=busyBoard.find(n=>n.type==='button'&&/^(Recheck price|Recheck price & photos)$/.test(String(n.props.children)));assert.equal(controls.length,2);assert.ok(controls.every(n=>n.props.disabled===true));}finally{busyBoard.dispose();}
 // Without a recheck handler the stale row keeps a disabled buying button rather than a dead-end action.
 const bare=board({...props,onShopifyDetail:undefined,clock:later});
 try{const b=bare.find(n=>n.type==='button'&&n.props.children==='Buying options');assert.equal(b.length,1);assert.equal(!!b[0].props.disabled,true);}finally{bare.dispose();}
});

test('the board lists likely matches in price order, labels them unverified and warns on a suspect listing',()=>{
 const en={card_id:'en:SV03.5:199/165:holo',name:'Charizard ex',language:'en',set_code:'SV03.5',collector_number:'199/165'},now=Date.now();
 const rows=[['Charizard ex - 199/165',32500],['Charizard ex (199/165) [Scarlet & Violet 151]',23520],['199/165 Charizard EX - Pokemon TCG',41900],['Charizard ex 199/165 - NM READ FIRST PIC',1500]];
 const research=normalizeCatalog({products:rows.map(([title,amount],i)=>({id:'gid://shopify/p/synthetic'+i,title,description:{plain:''},media:[],variants:[{id:'gid://shopify/ProductVariant/'+(i+1),title,url:`https://synthetic-store-${i}.example.org/products/card?variant=${i+1}`,price:{amount,currency:'USD'},availability:{available:true},seller:{id:'gid://shopify/Shop/'+(i+1),name:'Synthetic store '+i,url:`https://synthetic-store-${i}.example.org`}}]}))},en,{now});
 const ui=board({offers:research.offers,cardId:en.card_id,cardName:en.name,research,clock:now,initialSection:'all',onShopifyChoose(){}});
 try{
  assert.match(ui.html,/Likely the same card, not verified:<\/strong> 3 listings \(No grade stated\) from \$235\.20 to \$419\.00\. 1 left out with a warning\./);
  // The line-up itself is an ordered list in price order, whatever order the rows below are in.
  const list=/<ol aria-label="Likely matches by price, No grade stated, USD">(.*?)<\/ol>/s.exec(ui.html);assert.ok(list);
  assert.deepEqual([...list[1].matchAll(/<li><strong>\$([0-9.]+)<\/strong> · (Synthetic store \d)/g)].map(m=>m[1]+' '+m[2]),['235.20 Synthetic store 1','325.00 Synthetic store 0','419.00 Synthetic store 2']);
  assert.doesNotMatch(list[1],/15\.00/,'the cautioned listing is not in the line-up');
  assert.match(ui.html,/Lowest of 3 likely matches · not verified/);assert.match(ui.html,/#3 of 3 likely matches by price · not verified/);
  assert.match(ui.html,/Check before buying: seller points to the photos or description/);
  // The exact-comparison claims stay off, and no text promises a sort control.
  assert.match(ui.html,/No comparable prices yet/);assert.doesNotMatch(ui.html,/Lowest in this sample/);assert.doesNotMatch(ui.html,/Sort by price/);
 }finally{ui.dispose();}
 // The chosen card's own name is never a warning: "Custom Catcher" listings are lined up, not accused.
 const cc={card_id:'en:SM8:171/214:normal',name:'Custom Catcher',language:'en',set_code:'SM8',collector_number:'171/214'};
 const r2=normalizeCatalog({products:[300,350,400].map((amount,i)=>({id:'gid://shopify/p/cc'+i,title:'Custom Catcher 171/214',description:{plain:''},media:[],variants:[{id:'gid://shopify/ProductVariant/'+(i+11),title:'Custom Catcher 171/214',url:`https://synthetic-store-${i}.example.org/products/cc?variant=${i+11}`,price:{amount,currency:'USD'},availability:{available:true},seller:{id:'gid://shopify/Shop/'+(i+1),name:'Synthetic store '+i,url:`https://synthetic-store-${i}.example.org`}}]}))},cc,{now});
 const ui2=board({offers:r2.offers,cardId:cc.card_id,cardName:cc.name,research:r2,clock:now,initialSection:'all',onShopifyChoose(){}});
 try{assert.doesNotMatch(ui2.html,/Check before buying/);assert.match(ui2.html,/Lowest of 3 likely matches/);}finally{ui2.dispose();}
});

test('actual MobileAgent exposes the distinct review action in read-only mode only behind the flag',async t=>{
 const offers=fresh().offers,calls=[],h=harness('shopper/useShopifyChoice.ts',{props:options(offers,async(_op,p)=>{calls.push(p);return p.action==='current'?empty():selected(offers[0]);})});t.after(()=>h.dispose());await h.settle();
 const emptyComponent=()=>null,Board=()=>null,Paths=()=>null;
 const agent={ready:true,pending:'',error:'',thread:{id:conversation},card,sheet:'compare',cards:[],messages:[],bookmarks:[],history:[],compareIds:[],feedback:{},flow:{research:null,clock:Date.now(),grade:'10',pending:'',error:'',currency:'JPY',country:'HK',rows:[],certificateResults:{}},shopify:{research:fresh(),pending:false,error:'',notice:'',hidden:false,detail(){},product(){}}};
 // Use exactly the live objects the board is displaying, so the hook can reject stale rows.
 agent.shopify.research.offers=offers;
 const dependencies={'next/link':{__esModule:true,default:emptyComponent},'lucide-react':new Proxy({},{get:()=>emptyComponent}),'./useMobileAgent':{__esModule:true,default:()=>agent},'./useShopifyChoice':{__esModule:true,default:()=>h.value},'./ShopifyBuyingPaths':{__esModule:true,default:Paths},'./OfferEvidenceBoard':{__esModule:true,default:Board},'./OfferJourney':{__esModule:true,default:emptyComponent},'../live/LiveCollector':{CurrentCards:({children})=>children,CatalogArtwork:emptyComponent},'../live/PsaCertificate':{__esModule:true,default:emptyComponent},'../live/CertificateEvidence':{__esModule:true,default:emptyComponent},'../live/BnsReview':{__esModule:true,default:emptyComponent}};
 const props={browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk'],shopifyEnabled:true,shopifyBuyingEnabled:false};
 const ui=component('MobileAgent.tsx',props,dependencies);t.after(()=>ui.dispose());assert.equal(ui.find(n=>n.type===Board)[0].props.onShopifyChoose,undefined);assert.equal(ui.find(n=>n.type===Paths).length,0);
 ui.update({shopifyBuyingEnabled:true});const boardProps=ui.find(n=>n.type===Board)[0].props;assert.equal(boardProps.onSelect,undefined);assert.equal(typeof boardProps.onShopifyChoose,'function');await boardProps.onShopifyChoose(offers[0]);await h.settle();ui.update({});assert.ok(h.value.result.choice);assert.equal(calls.filter(p=>p.action==='select').length,1);assert.equal(ui.find(n=>n.type===Paths)[0].props.controller.result.choice.merchant_id,offers[0].shopify_catalog.merchant_id);
});

test('responsive panel declares one-column390px layout and keeps long references breakable',()=>{
 const css=fs.readFileSync(path.resolve(__dirname,'../src/components/creator/pokemon/shopper/ShopifyBuyingPaths.module.css'),'utf8');
 assert.match(css,/@media\(max-width:600px\)/);assert.match(css,/\.costs,\.paths\{grid-template-columns:minmax\(0,1fr\)\}/);assert.match(css,/overflow-wrap:anywhere/);assert.match(css,/grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});
