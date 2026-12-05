'use strict';
// Shopper UI for the private-beta Buy&Ship sandbox quote preview (product owner, 2026-11-21). Offline: the real hook, helpers
// and components run with React scheduling and IO replaced; no network, provider or cloud configuration is used.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const sample=require('./commerceSamples.cjs'),{readiness}=require('./sourceReadinessSamples.cjs'),{exactListing}=require('./listingEvidenceSamples.cjs');
const chat=require('../src/lib/pokemon/bnsChatState.cjs'),{validateCommerceResponse}=require('../src/lib/pokemon/commerceContract.cjs');
const clone=structuredClone,card=sample.research().card_id;
const SANDBOX_FORWARDERS=[{id:'buyship',label:'Buy & Ship',quote_available:true,manual_handoff_available:true}];
const MANUAL_FORWARDERS=[{id:'buyship',label:'Buy & Ship',quote_available:false,manual_handoff_available:true}];
const LABEL='Buy&amp;Ship sandbox · test quote, not a real price. No order or payment is made.';
const SANDBOX_BUTTON='>See delivered price with Buy&amp;Ship</button>',MANUAL_BUTTON='>Check with Buy&amp;Ship HK</button>';
const SLAB_CLAIM={company:'PSA',value:'10',certificate_verified:false,kind:'slab',evidence:'seller_title_claim',review_required:true,review_reasons:['source_review_required'],special_label:null};

function times(){const now=Date.now();return {before:new Date(now-1000).toISOString(),expires:new Date(now+300000).toISOString()};}
function seller(id,observed_at){return {id:'seller-'+id,display_name:null,url:null,evidence_ref:'fixture:seller',observed_at,reputation:null};}
function mercari(id='m11111111111',extra={}){const {before,expires}=times();
  return {...sample.offer(),offer_id:id,native_id:id,url:'https://jp.mercari.com/item/'+id,observed_at:before,fresh_until:expires,seller:seller(id,before),...extra};}
function snkr(id='67890'){const {before,expires}=times();
  return {...sample.offer(),offer_id:id,native_id:id,source:'snkrdunk',url:'https://snkrdunk.com/apparels/12345/used/'+id,observed_at:before,fresh_until:expires,seller:seller(id,before)};}
const slab=(id='m22222222222')=>mercari(id,{grade:clone(SLAB_CLAIM)});
// Listing reads enabled for both sandbox sources; eBay stays unconnected.
function readinessBoth(){return readiness().map(r=>r.source==='ebay_us'?r:{...r,status:'enabled',method:'crawl',listing_read_enabled:true,blocker:null,photo_display:'authorized_only'});}
function research(forwarders=SANDBOX_FORWARDERS,offers=[snkr(),mercari(),slab()]){
  return {...sample.research(),checked_at:times().before,platforms:[{source:'snkrdunk',status:'ok',message:'Offline source observation'},{source:'mercari',status:'ok',message:'Offline source observation'}],
    offers,forwarders,source_readiness:readinessBoth()};}

// Provider replies shaped like the sandbox backend's: a quote, a variant choice, or the manual URL.
function base(o,payload){return {product_url:o.url,offer:clone(o),checked_at:new Date().toISOString(),selection_id:payload.selection_id,destination:clone(payload.destination)};}
function variantReply(o,payload){return Object.assign(sample.handoff(),base(o,payload));}
function quoteReply(o,payload){
  const r=Object.assign(sample.preview(),base(o,payload)),b=r.quote.buyship;
  r.quote.listing={...clone(o),ask:{currency:o.currency,subunit_amount:o.price_minor},identity_status:chat.urlQuoteIdentityStatus(o)};
  Object.assign(b,{canonical_url:o.url,merchant_domain:new URL(o.url).hostname,quoted_at:new Date().toISOString(),expires_at:times().expires,destination:clone(payload.destination)});
  if(payload.variant_key)b.variant_key=payload.variant_key;
  return r;
}
function manualReply(o,payload,extra={}){const r=Object.assign(sample.handoff(),base(o,payload),{status:'manual_handoff_required',quote:null,
  message:'Copy this product URL into your forwarder. A live shipping quote is unavailable.'});delete r.provider_result;return Object.assign(r,extra);}
const gradeReviewReply=(o,payload)=>manualReply(o,payload,{quote_status:'grade_review_required',
  message:'Buy & Ship cannot quote a listing whose grade Pot has not verified. Copy this product URL into Buy & Ship.'});

test('sandbox availability needs exactly one Buy&Ship path with both a quote and a manual URL',()=>{
  assert.equal(chat.bnsSandboxAvailable(research()),true);
  for(const forwarders of [[],MANUAL_FORWARDERS,[{...SANDBOX_FORWARDERS[0],manual_handoff_available:false}],[{...SANDBOX_FORWARDERS[0],id:'other'}],[...SANDBOX_FORWARDERS,{id:'other',label:'Other',quote_available:true,manual_handoff_available:true}]])
    assert.equal(chat.bnsSandboxAvailable(research(forwarders)),false,JSON.stringify(forwarders));
  assert.equal(chat.bnsSandboxAvailable({...research(),mode:'synthetic_fixture'}),false);
  assert.equal(chat.mercariManualHandoffAvailable(research()),false,'the manual Mercari capability is a different mode');
});

test('SNKRDUNK and Mercari listings are eligible; other sources, stale or conflicting listings are not',()=>{
  const now=Date.now();
  assert.equal(chat.bnsSandboxListingAllowed(snkr(),card,now),true);
  assert.equal(chat.bnsSandboxListingAllowed(mercari(),card,now),true);
  // An unverified Mercari slab claim is eligible through the manual-URL rule (the server answers without a quote).
  assert.equal(chat.bnsSandboxListingAllowed(slab(),card,now),true);
  assert.equal(chat.bnsSandboxListingAllowed({...snkr(),grade:clone(SLAB_CLAIM)},card,now),false,'only Mercari slab claims use the manual-URL rule');
  for(const source of ['ebay_us','ebay','shopify'])assert.equal(chat.bnsSandboxListingAllowed({...snkr(),source},card,now),false,source);
  const stale={...mercari(),observed_at:new Date(now-7200000).toISOString(),fresh_until:new Date(now-3600000).toISOString()};
  assert.equal(chat.bnsSandboxListingAllowed(stale,card,now),false,'stale');
  assert.equal(chat.bnsSandboxListingAllowed({...mercari(),availability:'sold_out'},card,now),false,'sold');
  assert.equal(chat.bnsSandboxListingAllowed(exactListing(snkr(),'ja:SV2A:174/165:holo'),card,now),false,'a different printing');
  const conflict=exactListing(mercari());conflict.identity_evidence={...conflict.identity_evidence,status:'conflict',conflicting_fields:['collector_number'],matched_fields:conflict.identity_evidence.matched_fields.filter(f=>f!=='collector_number')};conflict.identity_status='conflict';
  assert.equal(chat.bnsSandboxListingAllowed(conflict,card,now),false,'conflicting identity');
  assert.equal(chat.bnsSandboxListingAllowed({...mercari(),synthetic:true},card,now),false,'synthetic');
  assert.equal(chat.bnsSandboxListingAllowed(mercari(),'',now),false,'no target');
});

test('sandbox destinations are Hong Kong, or the United States with an uppercase two-letter state',()=>{
  assert.deepEqual(chat.bnsSandboxDestination('HK',''),{country:'HK'});
  assert.deepEqual(chat.bnsSandboxDestination('HK','CA'),{country:'HK'});
  assert.deepEqual(chat.bnsSandboxDestination('US','CA'),{country:'US',state:'CA'});
  for(const [country,region] of [['US',''],['US','ca'],['US','C'],['US','CAL'],['US','C1'],['KR',''],['SG',''],['JP',''],['GB',''],['','']])
    assert.equal(chat.bnsSandboxDestination(country,region),null,country+'/'+region);
  assert.equal(chat.bnsSandboxDestinationValid({country:'HK'}),true);assert.equal(chat.bnsSandboxDestinationValid({country:'US',state:'NY'}),true);
  for(const d of [{country:'HK',state:'CA'},{country:'US'},{country:'US',state:'ny'},{country:'KR'},null])assert.equal(chat.bnsSandboxDestinationValid(d),false,JSON.stringify(d));
});

// The real component, transpiled; CSS modules become their class names.
function loadComponent(file,overrides={}){
  const m={exports:{}},code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(code,{module:m,exports:m.exports,Date,Intl,require(id){
    if(id in overrides)return overrides[id];
    if(id.endsWith('.module.css'))return {__esModule:true,default:new Proxy({},{get:(_,key)=>String(key)})};
    if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));
    if(id.startsWith('.'))return loadComponent(path.resolve(path.dirname(file),id+(fs.existsSync(path.resolve(path.dirname(file),id+'.tsx'))?'.tsx':'.ts')),overrides);
    return require(id);
  }});return m.exports;
}
const COMPONENTS=path.resolve(__dirname,'../src/components/creator/pokemon');
const Destination=loadComponent(path.join(COMPONENTS,'shopper/BnsSandboxDestination.tsx')).default;

test('the destination control offers only Hong Kong and the United States, and asks for a state for the US',()=>{
  const render=(country,region='')=>renderToStaticMarkup(React.createElement(Destination,{country,region,onCountry(){},onRegion(){}}));
  const hk=render('HK'),options=[...hk.matchAll(/<option value="([A-Z]*)"/g)].map(m=>m[1]);
  assert.deepEqual(options,['HK','US']);assert.match(hk,/Hong Kong/);assert.match(hk,/United States/);
  assert.doesNotMatch(hk,/US state|South Korea|Singapore|Japan|United Kingdom/);assert.doesNotMatch(hk,/role="status"/);
  const us=render('US');assert.match(us,/aria-label="Sandbox quote US state"/);assert.match(us,/maxLength="2"|maxlength="2"/i);assert.match(us,/Enter a two-letter US state/);
  assert.doesNotMatch(render('US','CA'),/Enter a two-letter US state/);
  // A saved preference outside the sandbox (for example Korea) is not shown as chosen: the shopper picks again.
  const other=render('KR');assert.match(other,/<option value="" disabled="" selected="">Choose destination<\/option>/);assert.match(other,/Choose Hong Kong or the United States/);assert.doesNotMatch(other,/South Korea/);
  // The state field keeps letters only, uppercased.
  const tree=Destination({country:'US',region:'',onCountry(){},onRegion:v=>seen.push(v)}),seen=[];
  const find=(node,pred)=>{if(!node||typeof node!=='object')return null;if(Array.isArray(node)){for(const c of node){const f=find(c,pred);if(f)return f;}return null;}if(pred(node))return node;return find(node.props?.children,pred);};
  find(tree,n=>n.type==='input').props.onChange({target:{value:'c1a'}});assert.deepEqual(seen,['CA']);
});

const Board=loadComponent(path.join(COMPONENTS,'shopper/OfferEvidenceBoard.tsx')).default;
function board(props){const r=props.research||research();return renderToStaticMarkup(React.createElement(Board,{research:r,offers:r.offers,cardId:r.card_id,clock:Date.now(),...props}));}
const count=(html,text)=>html.split(text).length-1;

test('each eligible SNKRDUNK and Mercari listing gets a sandbox quote button only in the sandbox mode',()=>{
  const sandbox=board({onSandboxQuote(){}});
  assert.equal(count(sandbox,SANDBOX_BUTTON),2,'only the two quotable listings');assert.equal(count(sandbox,MANUAL_BUTTON),0);
  assert.match(sandbox,/aria-label="See delivered price with Buy&amp;Ship: SNKRDUNK listing 67890"/);assert.match(sandbox,/aria-label="See delivered price with Buy&amp;Ship: Mercari listing m11111111111"/);
  assert.match(sandbox,/aria-label="Review Buy&amp;Ship manual handoff: Mercari listing m22222222222"/);
  // The manual Mercari mode keeps its own button, for Mercari only.
  const manual=board({research:research(MANUAL_FORWARDERS),onMercariReview(){}});
  assert.equal(count(manual,MANUAL_BUTTON),2);assert.equal(count(manual,'sandbox'),0);
  // Neither callback: neither button.
  const plain=board({});assert.equal(count(plain,SANDBOX_BUTTON),0);assert.equal(count(plain,MANUAL_BUTTON),0);
  // A source whose reads are off gets no button; stale listings get none either.
  const off=research();off.source_readiness=off.source_readiness.map(r=>r.source==='snkrdunk'?{...r,status:'configured_offline',listing_read_enabled:false,blocker:'source_disabled',photo_display:'not_approved'}:r);
  const offHtml=board({research:off,onSandboxQuote(){}});assert.equal(count(offHtml,SANDBOX_BUTTON),1);assert.doesNotMatch(offHtml,/sandbox quote: SNKRDUNK/);
  const stale=research(SANDBOX_FORWARDERS,[{...snkr(),observed_at:new Date(Date.now()-7200000).toISOString(),fresh_until:new Date(Date.now()-3600000).toISOString()}]);
  assert.equal(count(board({research:stale,onSandboxQuote(){}}),SANDBOX_BUTTON),0);
});

test('only the first visible quotable card gets an automatic delivered-price read',()=>{
  const rendered=[];
  const html=board({cardLayout:true,onSandboxQuote(){},renderDeliveryPreview(offer){
    rendered.push(offer.offer_id);return "Preview mount";
  }});
  assert.equal(rendered.length,1);
  assert.ok(["67890","m11111111111"].includes(rendered[0]));
  assert.equal(count(html,"Preview mount"),1);
  assert.equal(count(board({cardLayout:true,renderDeliveryPreview(){return "Preview mount";}}),"Preview mount"),0);
});

// Real commerce hook with React scheduling and IO replaced (as in live-offer-journey).
function flowHarness({flags={bnsSandboxPreview:true},forwarders=SANDBOX_FORWARDERS,offers=[snkr(),mercari(),slab()],reply}={}){
  const cells=[],effects=[],requests=[],selections=new Map();let cursor=0,dirty=true,value;
  const hooks={useState(initial){const i=cursor++;if(!(i in cells))cells[i]={value:typeof initial==='function'?initial():initial};return[cells[i].value,next=>{cells[i].value=typeof next==='function'?next(cells[i].value):next;dirty=true;}];},
    useRef(initial){const i=cursor++;if(!(i in cells))cells[i]={current:initial};return cells[i];},
    useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}}};
  const data=research(forwarders,offers);
  async function transport(operation,payload){requests.push({operation,payload:clone(payload)});
    if(operation==='commerce/research')return clone(data);
    if(operation==='commerce/select'){const o=offers.find(x=>x.offer_id===payload.offer_id),id='selection-'+o.offer_id;selections.set(id,o);return {...sample.selection(),selection_id:id,expires_at:times().expires,offer:clone(o)};}
    if(operation==='commerce/handoff'){const o=selections.get(payload.selection_id);return reply(o,payload,requests.filter(r=>r.operation==='commerce/handoff').length);}
    throw Error('Unexpected transport operation '+operation);
  }
  const file=path.resolve(COMPONENTS,'live/useCommerceFlow.ts'),m={exports:{}},code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(code,{module:m,exports:m.exports,Date,AbortController,Error,Set,Map,setTimeout:()=>0,clearTimeout(){},require(id){if(id==='react')return hooks;if(id==='../../pokemonClient')return {pokemonApi:transport};if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));throw Error(id);}});
  function update(){cursor=0;dirty=false;value=m.exports.default({transport,...flags});while(effects.length)effects.shift()();}
  async function settle(){for(let n=0;n<20;n++){if(dirty)update();await Promise.resolve();}if(dirty)update();}
  return {requests,offers,get value(){return value;},settle,
    async research(){await settle();await value.researchOffers({card_id:data.card_id,query:'Pikachu',platforms:['snkrdunk','mercari']});await settle();},
    async quote(id){await value.prepareHandoff(id);await settle();},
    ops(){return requests.map(r=>r.operation);},dispose(){cells.forEach(c=>c?.cleanup?.());}};
}

test('quote review opens at admission even when the provider is slow or fails',async t=>{
  let rejectQuote;
  const h=flowHarness({reply:()=>new Promise((_,reject)=>{rejectQuote=reject;})});
  t.after(()=>h.dispose());
  await h.research();
  let opened=0;
  const openReview=()=>{opened++;};
  await h.value.prepareHandoff('unknown-listing',openReview);
  assert.equal(opened,0);
  const request=h.value.prepareHandoff(h.offers[0].offer_id,openReview);
  await h.settle();
  assert.equal(opened,1);
  assert.equal(h.value.pending,'handoff');
  assert.equal(h.value.receipt,null);
  rejectQuote(Error('Provider unavailable'));
  await request;
  await h.settle();
  assert.equal(opened,1);
  assert.equal(h.value.error,'Provider unavailable');
});

test('a sandbox quote selects the listing, then asks Buy&Ship for the chosen destination; a variant goes on the next request',async t=>{
  const h=flowHarness({reply:(o,payload,n)=>n===1?variantReply(o,payload):quoteReply(o,payload)});t.after(()=>h.dispose());await h.research();
  const [listing]=h.offers;
  // United States without a valid state, or any other country, never sends a request.
  h.value.setCountry('US');await h.settle();await h.quote(listing.offer_id);
  assert.deepEqual(h.ops(),['commerce/research']);assert.match(h.value.error,/two-letter US state/);
  h.value.setRegion('ca');await h.settle();await h.quote(listing.offer_id);assert.deepEqual(h.ops(),['commerce/research']);
  h.value.setCountry('KR');await h.settle();await h.quote(listing.offer_id);assert.deepEqual(h.ops(),['commerce/research']);assert.match(h.value.error,/Hong Kong or the United States/);
  h.value.setCountry('US');await h.settle();h.value.setRegion('CA');await h.settle();
  // Only the per-listing request runs in this mode.
  await h.value.prepareHandoff();await h.settle();assert.deepEqual(h.ops(),['commerce/research']);
  await h.quote(listing.offer_id);
  assert.equal(h.value.error,'');assert.deepEqual(h.ops(),['commerce/research','commerce/select','commerce/handoff']);
  assert.deepEqual(h.requests[1].payload,{card_id:card,offer_id:listing.offer_id,expected_observed_at:listing.observed_at,expected_price_minor:listing.price_minor,currency:'JPY'});
  assert.deepEqual(h.requests[2].payload,{selection_id:'selection-67890',forwarder:'buyship',destination:{country:'US',state:'CA'}});
  assert.equal(h.value.receipt.status,'variant_selection_required');assert.equal(h.value.chosen.offer_id,listing.offer_id);
  // An option must be chosen explicitly; then the same selection is reused and the option is sent.
  await h.quote(listing.offer_id);assert.equal(h.requests.length,3);assert.match(h.value.error,/Choose an in-stock listing option/);
  h.value.pickVariant(0);await h.settle();assert.equal(h.value.variantKey,'sku-1');assert.equal(h.requests.length,3,'choosing an option sends nothing');
  await h.quote(listing.offer_id);
  assert.equal(h.value.error,'');assert.deepEqual(h.ops(),['commerce/research','commerce/select','commerce/handoff','commerce/handoff']);
  assert.deepEqual(h.requests[3].payload,{selection_id:'selection-67890',forwarder:'buyship',destination:{country:'US',state:'CA'},variant_key:'sku-1'});
  assert.equal(h.value.receipt.status,'quote_ready_for_review');assert.equal(h.value.receipt.order_created,false);assert.equal(h.value.receipt.quote.buyship.variant_key,'sku-1');
  assert.ok(h.requests.every(r=>!/order|pay|psa|recheck/.test(r.operation)));
});

test('a Hong Kong quote, a listing switch after a variant reply, and the manual URL for an unverified Mercari slab claim',async t=>{
  const h=flowHarness({reply:(o,payload)=>o.grade.review_required?gradeReviewReply(o,payload):o.source==='snkrdunk'?variantReply(o,payload):quoteReply(o,payload)});t.after(()=>h.dispose());await h.research();
  const [snkrListing,mercariListing,slabListing]=h.offers;
  await h.quote(snkrListing.offer_id);assert.equal(h.value.receipt.status,'variant_selection_required');
  // Another listing starts fresh: its own selection, and no option from the previous listing.
  await h.quote(mercariListing.offer_id);
  assert.equal(h.value.error,'');assert.deepEqual(h.ops().slice(-2),['commerce/select','commerce/handoff']);
  assert.deepEqual(h.requests.at(-1).payload,{selection_id:'selection-m11111111111',forwarder:'buyship',destination:{country:'HK'}});
  assert.equal(h.value.receipt.status,'quote_ready_for_review');assert.deepEqual(h.value.receipt.quote.buyship.destination,{country:'HK'});
  await h.quote(slabListing.offer_id);
  assert.equal(h.value.error,'');assert.deepEqual(h.requests.at(-1).payload,{selection_id:'selection-m22222222222',forwarder:'buyship',destination:{country:'HK'}});
  assert.equal(h.value.receipt.status,'manual_handoff_required');assert.equal(h.value.receipt.quote,null);assert.equal(h.value.receipt.product_url,slabListing.url);
});

test('a Mercari listing with unknown stock is quotable on the client, as the backend quotes it',async t=>{
  // The backend's URL preview quotes Mercari listings whose availability is "unknown"; the client must accept that quote.
  const unknown=mercari('m33333333333',{availability:'unknown'});
  assert.equal(chat.bnsSandboxQuotable(unknown,card,Date.now()),true);
  assert.equal(chat.bnsSandboxQuotable(slab(),card,Date.now()),false,'an unverified slab claim is never quotable');
  const h=flowHarness({offers:[unknown],reply:(o,payload)=>quoteReply(o,payload)});t.after(()=>h.dispose());await h.research();
  await h.quote(h.offers[0].offer_id);
  assert.equal(h.value.error,'');assert.equal(h.value.receipt.status,'quote_ready_for_review');
});

test('sandbox replies that do not match the listing, destination or grade rule are refused',async t=>{
  const cases=[
    ['a quote for an unverified slab claim',2,(o,p)=>quoteReply(o,p)],
    ['a manual reply for an unverified slab claim without the grade-review marker',2,(o,p)=>manualReply(o,p)],
    ['another destination',0,(o,p)=>quoteReply(o,{...p,destination:{country:'US',state:'NY'}})],
    ['another selection',0,(o,p)=>quoteReply(o,{...p,selection_id:'selection-other'})],
    ['another forwarder',0,(o,p)=>({...quoteReply(o,p),forwarder:{id:'other',label:'Other'}})],
    ['a manual reply without a destination',1,(o,p)=>{const r=manualReply(o,p);delete r.destination;return r;}],
  ];
  for(const [name,index,reply] of cases){
    const h=flowHarness({reply});t.after(()=>h.dispose());await h.research();await h.quote(h.offers[index].offer_id);
    assert.equal(h.value.receipt,null,name);assert.equal(h.value.selection,null,name);assert.ok(h.value.error,name);
  }
  // A provider refusal with the manual URL is a valid sandbox answer for a quotable listing.
  const h=flowHarness({reply:(o,p)=>manualReply(o,p,{provider_result:sample.refusal('merchant_unreachable',{}),status:'manual_handoff_required',quote_status:'merchant_unreachable'})});t.after(()=>h.dispose());
  await h.research();await h.quote(h.offers[1].offer_id);assert.equal(h.value.error,'');assert.equal(h.value.receipt.provider_result.code,'merchant_unreachable');
});

test('the manual Mercari mode and the standard mode keep their request paths',async t=>{
  const manual=flowHarness({flags:{manualMercariHandoff:true},forwarders:MANUAL_FORWARDERS,reply:(o,p)=>manualReply(o,p)});t.after(()=>manual.dispose());await manual.research();
  await manual.quote(manual.offers[0].offer_id);assert.deepEqual(manual.ops(),['commerce/research'],'SNKRDUNK has no manual Mercari request');assert.match(manual.value.error,/Refresh this Mercari listing/);
  manual.value.setCountry('US');await manual.settle();manual.value.setRegion('CA');await manual.settle();
  await manual.quote(manual.offers[1].offer_id);assert.equal(manual.value.error,'');
  assert.deepEqual(manual.requests.at(-1).payload,{selection_id:'selection-m11111111111',forwarder:'buyship',destination:{country:'HK'}},'the manual mode is Hong Kong only, whatever the destination state');
  assert.equal(manual.value.receipt.status,'manual_handoff_required');
  // Outside both beta modes a per-listing request does nothing.
  const plain=flowHarness({flags:{},reply:(o,p)=>quoteReply(o,p)});t.after(()=>plain.dispose());await plain.research();
  await plain.quote(plain.offers[1].offer_id);assert.deepEqual(plain.ops(),['commerce/research']);assert.equal(plain.value.error,'');
});

const BnsReview=loadComponent(path.join(COMPONENTS,'live/BnsReview.tsx')).default;
function review(props){return renderToStaticMarkup(React.createElement(BnsReview,{clock:Date.now(),...props}));}
const payload=(destination={country:'HK'})=>({selection_id:'selection-x',forwarder:'buyship',destination});

test('the sandbox review shows the test-quote label with the quote, the option choice and the manual URL',()=>{
  const o=snkr(),quote=quoteReply(o,payload({country:'US',state:'CA'}));validateCommerceResponse('handoff',quote);
  const html=review({receipt:quote,selectedOffer:o,bnsSandboxPreview:true,allowManual:true,country:'US',region:'CA'});
  assert.ok(!html.includes(LABEL));assert.match(html,/Review provider quote/);assert.match(html,/Destination: US · CA · quantity one/);assert.match(html,/Copy listing URL/);
  assert.doesNotMatch(html,/Buying service unavailable|PSA certificate|Pay now|Place order/);
  const variants=review({receipt:variantReply(o,payload()),selectedOffer:o,bnsSandboxPreview:true,variantKey:'sku-1',allowManual:true});
  assert.ok(!variants.includes(LABEL));assert.match(variants,/type="radio"/);assert.match(variants,/Check quote for this option/);
  const manual=review({receipt:gradeReviewReply(slab(),payload()),selectedOffer:slab(),bnsSandboxPreview:true,allowManual:true,country:'HK'});
  assert.ok(!manual.includes(LABEL));assert.match(manual,/Grade Pot has not verified|grade Pot has not verified/);assert.match(manual,/<details class="link" open="">/);
  assert.match(manual,/value="https:\/\/jp.mercari.com\/item\/m22222222222"/);assert.match(manual,/Copy listing URL/);assert.match(manual,/Open Buy&amp;Ship request entry/);
  // The standard review is unchanged without the flag.
  assert.doesNotMatch(review({receipt:quote,selectedOffer:o,allowManual:true,country:'US',region:'CA'}),/sandbox/);
});

test('the shopper sees the supplier fee and delivered total on a current-format test quote',()=>{
  const o=snkr(),receipt=quoteReply(o,payload());
  const b=receipt.quote.buyship;
  b.components.supplier_fee={currency:b.currency,subunit_amount:100};
  b.grand_total.subunit_amount+=100;
  const html=review({receipt,selectedOffer:o,bnsSandboxPreview:true});
  assert.match(html,/<dt>Supplier fee<\/dt><dd>[^<]*1[^<]*HKD/);
  assert.match(html,/Quoted delivered total/);
  assert.doesNotMatch(html,/scope unconfirmed|final coverage unconfirmed|actual package weight/i);
});

test('the manual Mercari review renders without any sandbox wording',()=>{
  const o=mercari(),receipt=manualReply(o,payload());
  const html=review({receipt,selectedOffer:o,allowManual:true,country:'HK',manualMercariHandoff:true});
  assert.doesNotMatch(html,/sandbox/i);assert.match(html,/Manual URL handoff/);assert.match(html,/Mercari item price/);assert.match(html,/<details class="link" open="">/);assert.match(html,/Open Buy&amp;Ship request entry/);
  assert.equal(html,review({receipt,selectedOffer:o,allowManual:true,country:'HK',manualMercariHandoff:true,bnsSandboxPreview:false}));
});

// The whole shopper page with a stubbed agent state: which mode shows which controls.
function page({mode='sandbox',sheet='compare',receipt=null,chosen=null}={}){
  const sandbox=mode==='sandbox',r=research(sandbox?SANDBOX_FORWARDERS:MANUAL_FORWARDERS);
  const state={ready:true,pending:'',error:'',thread:{workspace:{result:{candidate_cards:[],preferences:{}}}},messages:[],cards:[],history:[],bookmarks:[],compareIds:[],feedback:{},sheet,budget:null,budgetCurrency:null,gradePreference:'',
    card:{card_id:r.card_id,name:'Pikachu',collector_number:'173/165',set_code:'SV2A',language:'ja'},
    flow:{research:r,receipt,country:'US',region:'CA',bindingKey:'',rows:r.offers,clock:Date.now(),grade:'',currency:'JPY',forwarder:'buyship',certificateResults:{},
      selection:chosen?{...sample.selection(),expires_at:times().expires,offer:clone(chosen)}:null,selectionExpired:false,chosen,variantKey:'',variantExpired:false,pickVariant(){},setCountry(){},setRegion(){}}};
  const Agent=loadComponent(path.join(COMPONENTS,'shopper/MobileAgent.tsx'),{
    './useShopifyChoice':{__esModule:true,default:()=>null},'./useMobileAgent':{__esModule:true,default:()=>state},
    'next/link':{__esModule:true,default:({children,...props})=>React.createElement('a',props,children)},
    '../live/LiveCollector':{CurrentCards:({children})=>children,CatalogArtwork:()=>null},'../live/PsaCertificate':{__esModule:true,default:()=>null}}).default;
  return renderToStaticMarkup(React.createElement(Agent,{browsingBeta:true,readOnlyOffers:true,readOnlySources:['snkrdunk','mercari'],manualMercariHandoff:!sandbox,bnsSandboxPreview:sandbox}));
}

test('the shopper page shows sandbox controls only in the sandbox mode and keeps PSA, orders and payment hidden',()=>{
  const sandbox=page();
  assert.equal(count(sandbox,SANDBOX_BUTTON),2);assert.equal(count(sandbox,MANUAL_BUTTON),0);
  assert.match(sandbox,/aria-label="Sandbox quote destination"/);assert.match(sandbox,/aria-label="Sandbox quote US state"/);
  assert.match(sandbox,/Delivery quotes via Buy&amp;Ship/);
  assert.doesNotMatch(sandbox,/aria-label="Buying path"|Listing-check destination|Look up a PSA certificate record|Check BNS quote|Prepare URL handoff/);
  const manual=page({mode:'manual'});
  assert.equal(count(manual,MANUAL_BUTTON),2);assert.equal(count(manual,SANDBOX_BUTTON),0);assert.doesNotMatch(manual,/sandbox/i);
  assert.match(manual,/Check eligible Mercari listings with Buy&amp;Ship Hong Kong/);assert.match(manual,/No quotes or orders yet/);
});

test('a sandbox receipt opens the review with its label instead of the unavailable notice',()=>{
  const o=snkr(),html=page({sheet:'handoff',chosen:o,receipt:quoteReply(o,payload({country:'US',state:'CA'}))});
  assert.ok(!html.includes(LABEL));assert.match(html,/Review provider quote/);assert.match(html,/Back to listings/);
  assert.doesNotMatch(html,/Buying service unavailable|Look up a PSA certificate record/);
  // With no receipt on screen (for example while an option is being quoted) the sheet says so, still without the notice.
  const waiting=page({sheet:'handoff',chosen:o});assert.match(waiting,/Quote unavailable/);assert.doesNotMatch(waiting,/Buying service unavailable/);
  // The manual Mercari mode keeps its notice for a sheet without its own receipt.
  assert.match(page({mode:'manual',sheet:'handoff'}),/Buying service unavailable/);
});

test('order recovery remains accessible after the listing or quote expires',()=>{
  const o=snkr(),receipt=quoteReply(o,payload());
  const recovery=React.createElement('button',null,'Refresh existing order');
  for(const selectionExpiresAt of [new Date(0).toISOString(),undefined]){
    const clock=selectionExpiresAt?Date.now():Date.parse(receipt.quote.buyship.expires_at)+1;
    const html=review({receipt,clock,selectedOffer:o,selectionExpiresAt,bnsSandboxPreview:true,sandboxOrderAvailable:true,children:recovery});
    assert.match(html,/data-review-state="expired"/);
    assert.match(html,/Refresh existing order/);
    assert.ok(html.indexOf('Refresh existing order')<html.indexOf('Selected listing URL'));
  }
});
