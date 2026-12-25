'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const jsx=require('react/jsx-runtime');
const source=fs.readFileSync(path.join(__dirname,'../src/components/creator/pokemon/shopper/EbayInvitePanel.tsx'),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
function panel(fetch){
 const cells=[],effects=[],listeners=new Map(),m={exports:{}};let index=0;
 const hooks={
  useState(initial){const i=index++;if(!(i in cells))cells[i]=initial;return [cells[i],value=>{cells[i]=typeof value==='function'?value(cells[i]):value;}];},
  useRef(initial){const i=index++;return cells[i]??=( {current:initial} );},
  useEffect(effect,deps){const i=index++,old=cells[i];
   if(!old||old.deps.some((value,j)=>value!==deps[j])){old?.stop?.();effects.push(()=>{cells[i]={deps,stop:effect()};});}}
 };
 let expire,wait,now=0;const clock=class extends Date{constructor(...at){super(...(at.length?at:[Date.now()+now]));}static now(){return Date.now()+now;}};
 const window={addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name),setTimeout:(fn,ms)=>{expire=fn;wait=ms;return 1;},clearTimeout(){}};
 vm.runInNewContext(compiled,{module:m,exports:m.exports,fetch,window,document:window,Date:clock,Intl,URL,AbortController,require(name){
  if(name==='react')return hooks;
  if(name==='react/jsx-runtime')return jsx;
  if(name==='react-dom')return {flushSync:fn=>fn(),createPortal:(children,container)=>jsx.jsx('test-portal',{children,container})};
  if(name==='@/lib/pokemon/ebayRetryNotice.cjs')return require('../src/lib/pokemon/ebayRetryNotice.cjs');
  if(name==='@/lib/pokemon/listingEvidence.cjs')return require('../src/lib/pokemon/listingEvidence.cjs');
  if(name==='@/lib/pokemon/ebayPrintingMatch.cjs')return require('../src/lib/pokemon/ebayPrintingMatch.cjs');
  if(name==='next/link'||name==='./EbayOfferDetails')return ()=>null;
  if(name==='lucide-react')return {ArrowLeft:()=>null,Search:()=>null};
  if(name.endsWith('.css'))return {};
  throw Error(name);
 }});
 return {printing:m.exports.PrintingEbayOffers,hide:()=>listeners.get('pagehide')(),get wait(){return wait;},get ahead(){return now;},later:ms=>{now+=ms;},expire:()=>expire(),render(props){
  index=0;const result=m.exports.default(props);while(effects.length)effects.shift()();return result;
 }};
}
// The results element, wherever the panel's fragments put it.
function withResults(node){
 if(!node||typeof node!=='object')return null;
 if(typeof node.type==='function'&&node.props?.results)return node;
 for(const child of [node.props?.children].flat(Infinity)){const found=withResults(child);if(found)return found;}
 return null;
}
function find(node,type){
 if(!node||typeof node!=='object')return null;
 if(node.type===type)return node;
 for(const child of [node.props?.children].flat(Infinity)){const found=find(child,type);if(found)return found;}
 return null;
}
const card={name:'ピカチュウ',language:'ja',set_code:'SV4A',collector_number:'236/190',card_id:'ja:SV4A:236/190:unknown'};
test('the in-app comparison reuses only the fresh, title-matched eBay asks and clears with the source panel',async()=>{
 const {renderToStaticMarkup}=require('react-dom/server'),slot={};let reads=0;
 const offers=['Japanese Pikachu S SV4a 236/190 PSA 10','Japanese Pikachu S SV4a 236/190 PSA 10',
   'Japanese Pikachu S SV4a 236/190 PSA 9','Japanese Pikachu SV2a 025/165 PSA 10'].map((title,i)=>({
   title,priceMinor:[3000,8000,100,50][i],url:'https://www.ebay.com/itm/'+String(123456789010+i)}));
 const h=panel(async()=>{reads++;return Response.json({mode:'live',offers,observedAt:new Date(Date.now()+h.ahead).toISOString()});});
 const props=h.printing({card,grade:'10',comparisonSlot:slot}).props,render=()=>h.render(props);
 assert.equal(find(render(),'test-portal'),null);
 await find(render(),'form').props.onSubmit({preventDefault(){}});
 let portal=find(render(),'test-portal');
 assert.equal(portal.props.container,slot);const markup=renderToStaticMarkup(portal.props.children);
 assert.match(markup,/eBay US/);assert.match(markup,/2 listings matched by title/);assert.match(markup,/\$30\.00–\$80\.00 USD/);
 assert.match(markup,/unverified/);assert.doesNotMatch(markup,/1234567890|Japanese Pikachu|Buy here/);
 assert.equal(find(h.render({...props,comparisonSlot:null}),'test-portal'),null);assert.equal(reads,1);
 // A sleeping phone stops the timers, not the clock: it is looked at every few seconds (last look 2026-12-25).
 assert.ok(h.wait<=10000);h.expire();assert.ok(find(render(),'test-portal'),'a timer that is early changes nothing');
 h.later(300001);h.expire();assert.equal(find(render(),'test-portal'),null);
 await find(render(),'form').props.onSubmit({preventDefault(){}});assert.ok(find(render(),'test-portal'));
 h.hide();assert.equal(find(render(),'test-portal'),null);assert.equal(reads,2);
});
test('an explicit printing check sends only catalog search terms to the existing private eBay endpoint',async()=>{
 let release;const calls=[],h=panel(async(url,init)=>{calls.push({url,init});return await new Promise(resolve=>{release=resolve;});});
 const child=h.printing({card,grade:'10'}),view=h.render(child.props),submit=find(view,'form').props.onSubmit;
 assert.ok(child.key.includes(card.card_id));assert.equal(h.printing({card:{...card,language:'fr'}}),null);
 assert.equal(child.props.printing.query,'Pikachu 236/190 Shiny Treasure ex Japanese PSA 10');assert.equal(find(view,'input'),null);
 assert.equal(calls.length,0);
 const event={preventDefault(){}},first=submit(event);await submit(event);
 assert.equal(calls.length,1);assert.equal(calls[0].url,'/api/creator-agent/pokemon-collector/ebay-invite-offers');
 assert.deepEqual(JSON.parse(calls[0].init.body),{query:child.props.printing.query});
 assert.equal(calls[0].init.cache,'no-store');assert.equal(calls[0].init.credentials,'same-origin');
 h.hide();assert.ok(calls[0].init.signal.aborted);
 release(Response.json({mode:'live',offers:[],observedAt:new Date().toISOString()}));await first;
 assert.equal(calls.length,1);assert.equal(find(h.render(child.props),'form').props.children.props.children.props.disabled,false);
 const other=h.printing({card:{...card,card_id:card.card_id+'-holo'},grade:'10'});
 assert.notEqual(other.key,child.key);
});
test('printing panel keeps only corroborating titles before rendering; manual search keeps its original independent results',async()=>{
 const offers=['Pikachu M6a 036/103 Japanese','Japanese Pikachu S SV4a 236/190','Pikachu Japanese PSA 10'].map((title,i)=>({title,priceMinor:100+i,url:'https://www.ebay.com/itm/'+String(123456789001+i)}));
 const endpoint=async()=>Response.json({mode:'live',offers,observedAt:new Date().toISOString()});
 for(const standalonePage of [true,false]){
  const h=panel(endpoint),child=h.printing({card,standalonePage});
  await find(h.render(child.props),'form').props.onSubmit({preventDefault(){}});
  const view=h.render(child.props);
  const results=withResults(view).props.results;
  assert.deepEqual(Array.from(results.offers,o=>o.title),[offers[1].title]);
  assert.equal(!!find(view,'a'),standalonePage);
 }
 const h=panel(endpoint),props={mode:'live'};
 find(h.render(props),'input').props.onChange({target:{value:'Pikachu'}});
 await find(h.render(props),'form').props.onSubmit({preventDefault(){}});
 const section=find(h.render(props),'section'),status=section.props.children.flat(Infinity).find(n=>n?.type===jsx.Fragment);
 const results=status.props.children.find(n=>typeof n?.type==='function').props.results;
 assert.equal(results.offers.length,3);
});

test('a printing search can advance past a page with zero title matches', async () => {
 const terms=[];
 const h=panel(async (_url,options)=>{
  const body=JSON.parse(options.body);
  terms.push(body);
  const offset=body.offset||0;
  return Response.json({mode:'live',offers:[],observedAt:new Date().toISOString(),
    coverage:{source:'ebay_us',maxListings:3,offset,nextOffset:offset?null:3,pageStatus:offset?'end':'more'}});
 });
 const props=h.printing({card,grade:'10'}).props;
 await find(h.render(props),'form').props.onSubmit({preventDefault(){}});
 const nav=find(h.render(props),'nav');
 assert.ok(nav);
 const next=find(nav,'button');
 assert.equal(next.props.children,'Check more listings');
 await next.props.onClick();
 await new Promise(setImmediate);
 assert.equal(find(find(h.render(props),'nav'),'button').props.children,'Previous listings');
 assert.deepEqual(terms,[{query:terms[0].query},{query:terms[0].query,offset:3}]);
});

test('search-limit notices render the applicable wait for provider and local budgets', async () => {
 const {ebayRetryNotice}=require('../src/lib/pokemon/ebayRetryNotice.cjs');
 const reply=(code,wait)=>Response.json({error:code},{status:429,headers:{'retry-after':wait}});
 assert.equal(await ebayRetryNotice(reply('ebay_upstream_usage_limit','75')),'eBay is limiting requests. Try again in 2 minutes.');
 assert.equal(await ebayRetryNotice(reply('beta_usage_limit','7200')),'The eBay search limit was reached. Try again in 2 hours.');
});

// Live walkthrough (2026-12-08): eBay was the one platform the card hub checked only on request.
test('in the card hub the printing panel searches eBay once when it opens, with the catalog search terms', async () => {
 const calls=[];const h=panel(async(url,init)=>{calls.push(JSON.parse(init.body));return Response.json({mode:'live',offers:[],observedAt:new Date().toISOString()});});
 const child=h.printing({card,grade:'10',autoSearch:true});
 h.render(child.props);await new Promise(r=>setTimeout(r,0));h.render(child.props);h.render(child.props);
 assert.equal(calls.length,1,'one search per opened panel, not one per render');
 assert.match(calls[0].query,/Pikachu/,'the English name the catalog search terms use');assert.match(calls[0].query,/236\/190/);
 const quiet=[];const g=panel(async(url,init)=>{quiet.push(init);return Response.json({mode:'live',offers:[],observedAt:new Date().toISOString()});});
 g.render(g.printing({card,grade:'10'}).props);await new Promise(r=>setTimeout(r,0));
 assert.equal(quiet.length,0,'outside the hub it still waits for Search eBay');
});

// Live walkthrough (2026-12-09): the hub searched eBay on open, yet a yellow "Check eBay listings" button stayed beside
// the results it had already shown.
test('after the hub search on open, no search button sits beside the results', async () => {
 const h=panel(async()=>Response.json({mode:'live',offers:[],observedAt:new Date().toISOString()}));
 const child=h.printing({card,grade:'10',autoSearch:true});
 h.render(child.props);await new Promise(r=>setTimeout(r,0));
 assert.equal(find(h.render(child.props),'form'),null,'results shown: no button');
 const manual=panel(async()=>Response.json({mode:'live',offers:[],observedAt:new Date().toISOString()}));
 const props=manual.printing({card,grade:'10'}).props;
 await find(manual.render(props),'form').props.onSubmit({preventDefault(){}});
 assert.ok(find(manual.render(props),'form'),'outside the hub the search button stays');
});

// Live check (2026-12-09): in the hub the full eBay grid also sat under the offers (and under an open offer), repeating
// the summary under the headline. The grid now opens from the summary.
test('in the card hub the eBay grid opens from the summary, and outside it stays as it was', async () => {
 const {renderToStaticMarkup}=require('react-dom/server'),slot={};
 const offers=['Japanese Pikachu S SV4a 236/190 PSA 10','Japanese Pikachu S SV4a 236/190 PSA 10'].map((title,i)=>({title,priceMinor:[3000,8000][i],url:'https://www.ebay.com/itm/'+String(123456789010+i)}));
 const live=()=>Response.json({mode:'live',offers,observedAt:new Date().toISOString()});
 const h=panel(async()=>live());
 const props=h.printing({card,grade:'10',comparisonSlot:slot,autoSearch:true}).props;
 h.render(props);await new Promise(r=>setTimeout(r,0));
 let view=h.render(props),summary=find(view,'test-portal').props.children;
 assert.equal(find(view,'h3'),null,'no grid under the hub until asked');
 assert.match(renderToStaticMarkup(summary),/aria-expanded="false"[^>]*>See eBay listings/);
 summary.props.onReview();
 view=h.render(props);summary=find(view,'test-portal').props.children;
 assert.ok(find(view,'h3'),'the grid opens');
 assert.match(renderToStaticMarkup(summary),/aria-expanded="true"[^>]*>Hide eBay listings/);
 summary.props.onReview();
 assert.equal(find(h.render(props),'h3'),null,'and closes again');
 // Outside the hub: the grid shows with the results and the summary only points to it.
 const page=panel(async()=>live()),plain=page.printing({card,grade:'10',comparisonSlot:slot}).props;
 await find(page.render(plain),'form').props.onSubmit({preventDefault(){}});
 view=page.render(plain);
 assert.ok(find(view,'h3'));
 const markup=renderToStaticMarkup(find(view,'test-portal').props.children);
 assert.match(markup,/>See eBay listings</);assert.doesNotMatch(markup,/aria-expanded/);
});

// Walkthrough 3 (2026-12-09): a listing titled "#205/165" showed the gold 208/165 in its photo.
test('the printing grid says its listings matched by title only and asks for a photo check; a manual search does not',async()=>{
 const offers=[{title:'Japanese Pikachu S SV4a 236/190',priceMinor:100,url:'https://www.ebay.com/itm/123456789001'}];
 const endpoint=async()=>Response.json({mode:'live',offers,observedAt:new Date().toISOString()});
 const all=(node,out=[])=>{if(node&&typeof node==='object'){out.push(node);for(const c of [node.props?.children].flat(Infinity))all(c,out);}return out;};
 const textOf=node=>all(node).flatMap(n=>[n.props?.children].flat(Infinity).filter(c=>typeof c==='string')).join(' ');
 const grid=view=>{const el=all(view).find(n=>typeof n.type==='function'&&n.props?.results&&'printing' in n.props);return el.type(el.props);};
 const h=panel(endpoint),child=h.printing({card,standalonePage:true});
 await find(h.render(child.props),'form').props.onSubmit({preventDefault(){}});
 assert.match(textOf(grid(h.render(child.props))),/Matched by the seller’s title only\. Check each photo before buying: a photo can show a different printing\./);
 const m=panel(endpoint),props={mode:'live'};
 find(m.render(props),'input').props.onChange({target:{value:'Pikachu'}});
 await find(m.render(props),'form').props.onSubmit({preventDefault(){}});
 assert.doesNotMatch(textOf(grid(m.render(props))),/Matched by the seller’s title only/);
});
