"use strict";
// Pre-pitch P0 regressions: the first example works, prices come first, released
// Shopify rows keep their place without keeping data, one clock, one scope line,
// and a transient page-load failure recovers with the same reads.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const harness=require('./helpers/shopifyHookHarness.cjs');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const shared=require('../src/lib/pokemon/mobileAgent.cjs');
const three=()=>normalizeCatalog({products:[product({id:'1'}),product({id:'2'}),product({id:'3'})]},card);
const empty=()=>null;
function compile(relative,resolve){const m={exports:{}},code=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/components/creator/pokemon/shopper',relative),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,Date,Set,Map,Intl,require(id){
  if(id==='react'||id==='react/jsx-runtime')return require(id);
  if(id.endsWith('.css'))return new Proxy({},{get:(_t,k)=>String(k)});
  if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));
  const value=resolve?.(id);if(value!==undefined)return value;
  if(id==='react-dom')return {flushSync:run=>run()};
  throw Error('Unexpected '+id);
 }});return m.exports.default;}
const Board=()=>compile('OfferEvidenceBoard.tsx');
function mobile(a,props){const Component=compile('MobileAgent.tsx',id=>id==='lucide-react'?new Proxy({},{get:()=>empty}):id==='next/link'?{__esModule:true,default:empty}:id==='./useMobileAgent'?{__esModule:true,default:()=>a}:id==='./OfferEvidenceBoard'?{__esModule:true,default:Board()}:id.endsWith('/LiveCollector')?{CurrentCards:({children})=>children,CatalogArtwork:empty}:id.startsWith('.')?{__esModule:true,default:empty}:undefined);
 return renderToStaticMarkup(React.createElement(Component,props));}
function agent(overrides={}){const flow={research:null,clock:Date.now(),grade:'10',pending:'',error:'',currency:'all',country:'HK',rows:[],certificateResults:{}};return {flow,shopify:{research:null,released:null,pending:false,error:'',notice:'',detail(){},check(){}},card,sheet:'compare',cards:[],messages:[],bookmarks:[],history:[],compareIds:[],feedback:{},ready:true,pending:'',error:'',thread:null,...overrides};}
const preview={browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk'],shopifyEnabled:true};
// Compose the actual parent and board with their existing state/effect harnesses.
// Unlike SSR, this runs the real visible-count callback before inspecting the
// channel strip and history copy. Only IO and browser layout are absent.
function clientMobile(a,props=preview){
 const component=require('./helpers/shopifyBuyingUiHarness.cjs'),board=require('./helpers/comparisonBoardHarness.cjs'),jsx=require('react/jsx-runtime'),choices=[];
 const Comparison=()=>null;let currentBoard;
 const render=(method,type,values,key)=>{if(type!==Comparison)return jsx[method](type,values,key);if(currentBoard)currentBoard.update(values);else currentBoard=board(values);return currentBoard.tree;};
 const dependencies={'react/jsx-runtime':{...jsx,jsx:(...args)=>render('jsx',...args),jsxs:(...args)=>render('jsxs',...args)},'next/link':{__esModule:true,default:empty},'lucide-react':new Proxy({},{get:()=>empty}),'./useMobileAgent':{__esModule:true,default:()=>a},'./useShopifyChoice':{__esModule:true,default:()=>({pending:false,result:{choice:null},choose(offer){choices.push(offer.offer_id);},release(){}})},'./OfferEvidenceBoard':{__esModule:true,default:Comparison},'./ShopifyBuyingPaths':{__esModule:true,default:empty},'./OfferJourney':{__esModule:true,default:empty},'../live/LiveCollector':{CurrentCards:({children})=>children,CatalogArtwork:empty},'../live/PsaCertificate':{__esModule:true,default:empty},'../live/CertificateEvidence':{__esModule:true,default:empty},'../live/BnsReview':{__esModule:true,default:empty}};
 const ui=component('MobileAgent.tsx',props,dependencies);
 return {get html(){return ui.html;},get board(){return currentBoard;},choices,filter(name,value){currentBoard.filter(name,value);ui.update({});},dispose(){currentBoard?.dispose();ui.dispose();}};
}

test('the first-screen research example is the verified exact printing with an explicit PSA 10 grade',()=>{
 const {text,label}=shared.WELCOME_RESEARCH;
 assert.equal(shared.commerceIntent(text)?.kind,'research');
 assert.equal(shared.catalogQuery(text),'Charizard ex SV4a 349/190');
 assert.equal(shared.requestedResearchGrade(text,{}),'10');
 assert.match(label,/349\/190 PSA 10/);
 const html=mobile(agent({sheet:null,card:null}),{readOnlyOffers:true,readOnlySources:['snkrdunk'],shopifyEnabled:true});
 assert.ok(html.includes(label));assert.doesNotMatch(html,/Pikachu 173\/165|Find Pikachu PSA 10 seller claims/);
});

test('restored research shows an explicit fresh-listings action without reviving seller evidence',()=>{
 for(const ready of [true,false]){
  const html=mobile(agent({sheet:null,ready,restoredResearchAnchor:true}),preview);
  const notice=html.slice(html.indexOf('aria-label="Restored research printing"'),html.indexOf('Check fresh listings')+20);
  assert.match(notice,/Check this card for current seller listings/);
  assert.equal(notice.includes('disabled=""'),!ready);
  assert.doesNotMatch(notice,/https:|verified certificate|selection_id/);
 }
 const html=mobile(agent({sheet:null,restoredResearchAnchor:false}),preview);
 assert.doesNotMatch(html,/Restored research printing/);
});

test('the read-only preview states its scope once and never as browsing-beta or cross-channel read-only copy',()=>{
 for(const sheet of [null,'compare']){const html=mobile(agent({sheet,shopify:{...agent().shopify,research:three()}}),preview);
  assert.equal(html.split('No quotes or orders yet').length-1,1,sheet||'chat');
  assert.match(html,/Private preview · Item prices from SNKRDUNK and Shopify stores · No quotes or orders yet/);
  assert.doesNotMatch(html,/Cross-channel read-only|INVITE-ONLY BROWSING BETA|browsing beta|Live source access has not been confirmed/);}
});

test('the default comparison displays returned observations with zero-comparable warnings and guarded actions',t=>{
 const screen=clientMobile(agent({shopify:{...agent().shopify,research:three()}}));t.after(()=>screen.dispose());const html=screen.html;
 const quality=html.indexOf('No comparable prices yet'),about=html.indexOf('About these prices');
 assert.ok(quality>0&&about>quality,'quality verdict precedes the explanations');
 assert.ok(html.indexOf('aria-label="Shopify stores listing ')>quality,'zero-comparable warning precedes the first visible unverified listing and item price');
 assert.equal(screen.board.find(n=>n.type==='article').length,3);assert.match(html,/cdn\.shopify|Check listing/);
 assert.match(html,/Shopify stores · Needs checking/);assert.match(html,/Check the finish and edition/);assert.match(html,/Certificate number missing/);assert.match(html,/No comparable prices yet<\/strong> · 3 to check/);
 assert.doesNotMatch(html,/Pin to compare|Lowest in this sample|Price range|aria-label="Select listing|>Buying options</);
 for(const text of ['How grades and certificate checks affect comparison','The card image is for reference','Quotes after you choose','Shopify prices are current for 60 seconds; listings stay on screen for 10 minutes'])assert.ok(html.indexOf(text)>about,text);
 assert.ok(html.indexOf('Channel status')<quality,'channel strip precedes quality verdict');
 assert.match(html,/Shopify stores<\/strong><span[^>]*><span[^>]*>3 listings/);assert.match(html,/3 Shopify listings/);
 assert.doesNotMatch(html,/Read-only seller observations|Compare item asks/);
});

test('pending channels say Checking… instead of an unconfirmed-access warning',()=>{
 const html=mobile(agent({pending:'research',flow:{...agent().flow,pending:'research'},shopify:{...agent().shopify,pending:true}}),preview);
 assert.equal(html.split('Checking…').length-1,2);assert.doesNotMatch(html,/has not been confirmed|unavailable/);
});

test('one viewer clock: no fixed KST or CST zone anywhere and relative listing ages',t=>{
 const r=three(),screen=clientMobile(agent({shopify:{...agent().shopify,research:r},messages:[{id:'e',role:'assistant',status:'accepted',text:'Research recorded',commerce:{schema:'pokemon.chat-commerce-summary.v1',actor:'user_action',operation:'research',started_at:r.checked_at,recorded_at:r.checked_at,status:'researched',requires_refresh:true,card_id:card.card_id,offer_count:3,platforms:[{source:'snkrdunk',status:'researched'}]}}]}));t.after(()=>screen.dispose());const html=screen.html;
 assert.doesNotMatch(html,/ KST| CST/);assert.match(html,/No comparable prices yet/);
 assert.match(html,/3 listings from SNKRDUNK saved to history\. 3 Shopify stores listings shown live, not saved\./);
});

test('released Shopify rows leave a data-free placeholder and a Refresh Shopify action in place',()=>{
 const r=three(),html=renderToStaticMarkup(React.createElement(Board(),{offers:[],cardId:card.card_id,research:r,clock:Date.now(),shopifyReleased:{count:3,reason:'expired'},onShopifyReadAgain(){}}));
 assert.match(html,/Shopify prices expired\./);
 const block=html.slice(html.indexOf('aria-label="Shopify stores listings"'),html.indexOf('About these prices'));
 assert.match(block,/>Refresh Shopify</);assert.doesNotMatch(block,/unavailable/);
 for(const o of r.offers){assert.ok(!html.includes(o.title),'no title');assert.ok(!html.includes(o.url),'no URL');}
 assert.doesNotMatch(html,/\$|USD|cdn\.shopify|<img/);
 assert.equal((block.match(/<div aria-hidden="true"><\/div>/g)||[]).length,3,'one empty placeholder per released row');
 assert.doesNotMatch(html,/No qualified listings in this view/);
});

test('a later channel is appended below rows already on screen',()=>{
 const r=three(),snkr={...r.offers[0],offer_id:'snkrdunk:1',source:'snkrdunk',native_id:'snk-1',title:'SNKRDUNK row',currency:'JPY',price_minor:99880,url:'https://snkrdunk.com/en/trading-cards/1',shopify_catalog:undefined};
 const order=first=>{const html=renderToStaticMarkup(React.createElement(Board(),{initialSection:'all',offers:[snkr,...r.offers],cardId:card.card_id,research:r,clock:Date.now(),shopifyFirst:first}));return html.indexOf('aria-label="Shopify stores listings"')<html.indexOf('snk-1');};
 assert.equal(order(true),true);assert.equal(order(false),false);
});

test('hiding keeps rows, navigation clears the view and a fresh search clears the closed placeholder',async t=>{
 {const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>three()}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
  h.hide();await h.settle();assert.equal(h.value.research.offers.length,3,'a tab switch keeps a completed list');assert.equal(h.value.released,null);}
 {const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>three()}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
  h.pagehide();await h.settle();assert.equal(h.value.research,null);assert.equal(h.value.released,null);assert.equal(h.value.error,'');}
 const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>three()}});t.after(()=>h.dispose());await h.settle();await h.value.check(card.card_id,'PSA 10');await h.settle();
 h.value.release('closed');await h.settle();assert.deepEqual({...h.value.released},{count:3,reason:'closed'});
 await h.value.check(card.card_id,'PSA 10');await h.settle();assert.equal(h.value.released,null,'a successful full read replaces the placeholder');
});

test('a single-variant recheck replaces that one row and keeps the others on screen',async t=>{
 let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++n===1?three():normalizeCatalog({products:[product({id:'2'})]},card)}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();const target=h.value.research.offers[1];
 const before=h.value.research,others=[before.offers[0],before.offers[2]];
 h.value.detail(target);await h.settle();
 // 2026-11-12: rechecking one listing no longer throws the rest of the list away.
 assert.equal(h.value.research.offers.length,3);assert.equal(h.value.released,null);assert.equal(n,2);
 assert.equal(h.value.research.offers[0],others[0]);assert.equal(h.value.research.offers[2],others[1]);
 assert.equal(h.value.research.offers[1].offer_id,target.offer_id);assert.notEqual(h.value.research.offers[1],target,'the rechecked row is the fresh response');
 assert.equal(h.value.research.checked_at,before.checked_at,'a one-row recheck preserves the other listings’ observation time');
 h.expire();await h.settle();assert.equal(h.value.released,null);assert.equal(h.value.research.offers.length,3);
});

function bootHarness(api,shopify=require('./helpers/disabledShopifyHook.cjs')){const flow={running:{current:false},grade:'',country:'HK',region:'',research:null,bindingKey:'',error:'',pending:'',rows:[],async researchOffers(){},reset(){},setError(){},setGrade(v){this.grade=v;},setCountry(){},setRegion(){},clearStoppedError(){}};
 return harness('shopper/useMobileAgent.ts',{props:{},api,dependencies:{'../live/useCommerceFlow':{__esModule:true,default:()=>flow},'../live/useConversationCommerce':{__esModule:true,default:()=>()=>{throw Error('commerce must not run');}},'./useShopifyCatalog':shopify}});}
test('the selected printing keeps its artwork slot when the shortlist already contains one hundred other cards',async t=>{
 const bookmarks=Array.from({length:100},(_,i)=>({card:{...card,card_id:`ja:SYN:${i+1}/100:holo`}}));
 const h=bootHarness(async op=>{
  if(op==='bootstrap')return {synthetic_demo:false};
  if(op==='bookmark-list')return bookmarks;
  if(op==='chat-list')return [];
  throw Error('Unexpected ' + op);
 });
 t.after(()=>h.dispose());await h.settle();assert.equal(h.value.cards.length,100);
 await h.value.researchCard(card,[]);await h.settle();
 assert.equal(h.value.card.card_id,card.card_id);
 assert.equal(h.value.cards.length,100);
 assert.ok(h.value.cards.some(row=>row.card_id===card.card_id));
 assert.deepEqual(Array.from(h.value.cards.slice(0,99),row=>row.card_id),bookmarks.slice(0,99).map(b=>b.card.card_id));
});
const limited=()=>Object.assign(Error('The beta could not check its usage limit. Please try again shortly.'),{code:'beta_limit_unavailable'});

test('page load retries a usage-limit race once with the same reads and never shows the error',async t=>{
 const calls=[];let boots=0;const h=bootHarness(async op=>{calls.push(op);if(op==='bootstrap'){if(++boots<2)throw limited();return {synthetic_demo:false};}if(op==='bookmark-list'||op==='chat-list')return [];throw Error('unexpected '+op);});t.after(()=>h.dispose());
 await h.settle();assert.equal(h.value.ready,false);assert.equal(h.value.error,'');
 h.expire();await h.settle();
 assert.equal(boots,2);assert.equal(h.value.ready,true);assert.equal(h.value.error,'');
 assert.deepEqual(calls,['bootstrap','bootstrap','bookmark-list','chat-list']);
});

test('a failed attempt aborts its sibling reads, and state errors are not re-retried by the page loop',async t=>{
 const signals=[];let lists=0;const h=bootHarness(async (op,_p,signal)=>{if(op==='bootstrap')return {synthetic_demo:false};if(op==='bookmark-list'){signals.push(signal);return new Promise(()=>{});}if(op==='chat-list'){lists++;throw limited();}throw Error('unexpected '+op);});t.after(()=>h.dispose());
 await h.settle();assert.equal(signals[0].aborted,true,'the hanging sibling read is aborted');
 h.expire();await h.settle();assert.equal(lists,2);assert.equal(signals.length,2);assert.equal(signals[1].aborted,true);assert.match(h.value.error,/usage limit/);
 let boots=0;const state=bootHarness(async op=>{boots++;throw Object.assign(Error('state'),{code:'state_unavailable'});});t.after(()=>state.dispose());
 await state.settle();assert.equal(boots,1);assert.match(state.value.error,/state/);
});

test('after retries are spent, Try again reloads the session instead of dead-ending',async t=>{
 let boots=0,fail=true;const h=bootHarness(async op=>{if(op==='bootstrap'){boots++;if(fail)throw limited();return {synthetic_demo:false};}if(op==='bookmark-list'||op==='chat-list')return [];throw Error('unexpected '+op);});t.after(()=>h.dispose());
 await h.settle();h.expire();await h.settle();
 assert.equal(boots,2);assert.equal(h.value.ready,false);assert.match(h.value.error,/usage limit/);
 fail=false;await h.value.refreshConversation();await h.settle();
 assert.equal(boots,3);assert.equal(h.value.ready,true);assert.equal(h.value.error,'');
 const other=bootHarness(async op=>{if(op==='bootstrap')throw Object.assign(Error('denied'),{code:'beta_sign_in_required'});return [];});t.after(()=>other.dispose());
 await other.settle();assert.match(other.value.error,/denied/,'non-transient failures are not retried');
});

test('closing the comparison releases Shopify rows to a placeholder instead of a full reset',async t=>{
 const calls=[],spy={research:null,released:null,pending:false,error:'',notice:'',running:{current:false},reset(){calls.push('reset');},release(r){calls.push('release:'+r);},async check(){},detail(){}};
 const h=bootHarness(async op=>op==='bootstrap'?{synthetic_demo:false}:[],{__esModule:true,default:()=>spy});t.after(()=>h.dispose());
 await h.settle();h.value.setSheet('compare');await h.settle();calls.length=0;h.value.setSheet(null);await h.settle();
 assert.deepEqual(calls,['release:closed']);
});

test('a failed or interrupted single-variant recheck leaves the list as it was',async t=>{
 let n=0;const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>{if(++n===1)return three();throw Error('Shopify did not complete this check.');}}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();const list=h.value.research;h.value.detail(list.offers[1]);await h.settle();
 assert.equal(h.value.research,list,'a failed recheck changes no row');assert.equal(h.value.released,null);assert.equal(h.value.pending,false);
 assert.match(h.value.notice,/could not be rechecked/);assert.equal(h.value.error,'');assert.equal(h.value.readState,'complete','a failed recheck does not mark the whole Shopify read as failed');
 const hold=new Promise(()=>{});let m=0;const g=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>++m===1?three():hold}});t.after(()=>g.dispose());await g.settle();
 await g.value.check(card.card_id,'PSA 10');await g.settle();const kept=g.value.research;void g.value.detail(kept.offers[1]);await g.settle();assert.equal(g.value.pending,true);g.hide();await g.settle();
 // Hiding aborts the recheck in flight and keeps the list; nothing is requested again on return.
 assert.equal(g.value.research,kept);assert.equal(g.value.released,null);assert.equal(g.value.pending,false);assert.equal(g.value.readState,'interrupted');
 g.show();await g.settle();assert.equal(m,2);assert.equal(g.value.research,kept);
});

test('an expired zero-listing Shopify read keeps the empty-result messages visible',()=>{
 const r=normalizeCatalog({products:[]},card),html=mobile(agent({flow:{...agent().flow,research:{...r,offers:[],platforms:[{source:'snkrdunk',status:'no_results',method:'crawl',message:'No listings.'}]}},shopify:{...agent().shopify,released:{count:0,reason:'expired'}}}),preview);
 assert.match(html,/No listings found in this check/);assert.match(html,/No listings to show yet/);assert.match(html,/>Refresh Shopify</);assert.doesNotMatch(html,/0 Shopify listings|<article|cdn\.shopify/);
});

test('released results prompt refresh without a zero listing count',()=>{
 const html=renderToStaticMarkup(React.createElement(Board(),{offers:[],cardId:card.card_id,research:three(),clock:Date.now(),shopifyReleased:{count:1,reason:'closed'}}));
 assert.match(html,/Refresh Shopify to see current listings/);assert.doesNotMatch(html,/Shopify stores <span>0/);
});


test('measured Shopify height survives close, expiry and hide without retaining row content; a new context clears it',async t=>{
 for(const reason of ['closed','expired','hidden']){
  const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async()=>three()}});t.after(()=>h.dispose());await h.settle();
  await h.value.check(card.card_id,'PSA 10');await h.settle();const height=h.value.blockHeight;height.current=1907;
  h.value.release(reason);await h.settle();
  assert.equal(h.value.blockHeight,height,'the layout ref survives the panel lifecycle');assert.equal(height.current,1907);
  assert.equal(h.value.research,null);assert.deepEqual({...h.value.released},{count:3,reason});
  await h.value.check(card.card_id,'PSA 10');await h.settle();assert.equal(height.current,1907,'same-printing read holds the space until fresh rows are measured');
  h.value.reset();await h.settle();assert.equal(height.current,0);assert.equal(h.value.released,null);assert.equal(h.value.research,null);
 }
});

test('a different printing clears measured height before IO and a late response cannot restore released rows',async t=>{
 let finish;const signals=[];const h=harness('shopper/useShopifyCatalog.ts',{props:{enabled:true,transport:async(_op,_payload,signal)=>{signals.push(signal);if(signals.length===1)return three();return new Promise(resolve=>{finish=resolve;});}}});t.after(()=>h.dispose());await h.settle();
 await h.value.check(card.card_id,'PSA 10');await h.settle();h.value.blockHeight.current=1907;
 void h.value.check('en:OTHER:1/2:holo','another printing');await h.settle();assert.equal(h.value.blockHeight.current,0);
 h.value.release('closed');await h.settle();assert.equal(signals[1].aborted,true);finish(three());await h.settle();assert.equal(h.value.research,null,'generation and abort checks still reject late data');
});

test('requested grades retain review/excluded groups while real visible counts follow explicit view filters',t=>{
 const products=Array.from({length:10},(_,i)=>product({id:String(i+1)}));for(const p of products.slice(7)){p.title=p.title.replace('PSA 10','PSA 9');p.variants[0].title=p.variants[0].title.replace('PSA 10','PSA 9');}
 const r=normalizeCatalog({products},card),commerce={schema:'pokemon.chat-commerce-summary.v1',actor:'user_action',operation:'research',started_at:r.checked_at,recorded_at:r.checked_at,status:'researched',requires_refresh:true,card_id:card.card_id,offer_count:3,platforms:[{source:'snkrdunk',status:'researched'}]};
 for(const [grade,count]of [['10',7],['9',3],['',10]]){
  const screen=clientMobile(agent({thread:{id:'11111111-1111-4111-8111-111111111111'},flow:{...agent().flow,grade},shopify:{...agent().shopify,research:r},messages:[{id:'e',role:'assistant',status:'accepted',text:'Research recorded',commerce}]}),{...preview,shopifyBuyingEnabled:true});t.after(()=>screen.dispose());const html=screen.html;
  assert.equal(screen.board.find(n=>n.type==='article').length,10,'all observations are visible in separate status groups');
  assert.ok(html.includes(`${count} to check`));
  if(count<10)assert.ok(html.includes(`${10-count} excluded`));
  assert.ok(html.includes('10 Shopify stores listings shown live, not saved.'));
  assert.match(html,/3 listings from SNKRDUNK saved to history/);
  assert.ok(html.includes('10 Shopify listings'));assert.match(html,/No comparable prices yet/);assert.doesNotMatch(html,/Lowest in this sample|Pin to compare/);
  const choices=screen.board.find(n=>n.type==='button'&&n.props.children==='Buying options');assert.equal(choices.length,10);assert.equal(choices.filter(n=>n.props.disabled).length,10-count);
  for(const choice of choices.filter(n=>n.props.disabled))choice.props.onClick();assert.equal(screen.choices.length,0,'forced grade-mismatch clicks cannot create a buying-path intent');
  screen.filter('Offer status filter','available');assert.equal(screen.board.find(n=>n.type==='article').length,0);assert.match(screen.html,/10 listings · 0 shown/);assert.match(screen.html,/0 Shopify stores listings shown live, not saved \(10 returned before filters\)/);
  screen.filter('Offer status filter','review');assert.equal(screen.board.find(n=>n.type==='article').length,count);assert.ok(screen.html.includes(`${count} Shopify stores ${count===1?'listing':'listings'} shown live, not saved`));
  assert.ok(screen.html.includes(`${count} to check`));if(count<10)assert.ok(screen.html.includes(`${10-count} excluded`));assert.match(screen.html,/3 listings from SNKRDUNK saved to history/);
  assert.doesNotMatch(screen.html,/Lowest in this sample|Pin to compare/);
 }
});


test('released Shopify rows keep their measured block even when no other channel returned research',()=>{
 const html=mobile(agent({flow:{...agent().flow,error:'Primary channel did not respond'},shopify:{...agent().shopify,released:{count:7,reason:'closed'},blockHeight:{current:1907}}}),preview);
 assert.match(html,/aria-label="Shopify stores listings"[^>]*min-height:1907px/);
 assert.match(html,/Refresh Shopify to see current listings/);
 assert.doesNotMatch(html,/Ready to check listings|Synthetic seller|\$100/);
});
