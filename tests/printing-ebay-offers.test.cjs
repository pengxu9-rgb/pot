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
 let expire;
 const window={addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name),setTimeout:fn=>{expire=fn;return 1;},clearTimeout(){}};
 vm.runInNewContext(compiled,{module:m,exports:m.exports,fetch,window,document:window,Date,Intl,URL,AbortController,require(name){
  if(name==='react')return hooks;
  if(name==='react/jsx-runtime')return jsx;
  if(name==='react-dom')return {flushSync:fn=>fn(),createPortal:(children,container)=>jsx.jsx('test-portal',{children,container})};
  if(name==='@/lib/pokemon/listingEvidence.cjs')return require('../src/lib/pokemon/listingEvidence.cjs');
  if(name==='@/lib/pokemon/ebayPrintingMatch.cjs')return require('../src/lib/pokemon/ebayPrintingMatch.cjs');
  if(name==='next/link'||name==='./EbayOfferDetails')return ()=>null;
  if(name==='lucide-react')return {ArrowLeft:()=>null,Search:()=>null};
  if(name.endsWith('.css'))return {};
  throw Error(name);
 }});
 return {printing:m.exports.PrintingEbayOffers,hide:()=>listeners.get('pagehide')(),expire:()=>expire(),render(props){
  index=0;const result=m.exports.default(props);while(effects.length)effects.shift()();return result;
 }};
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
 const h=panel(async()=>{reads++;return Response.json({mode:'live',offers,observedAt:new Date().toISOString()});});
 const props=h.printing({card,grade:'10',comparisonSlot:slot}).props,render=()=>h.render(props);
 assert.equal(find(render(),'test-portal'),null);
 await find(render(),'form').props.onSubmit({preventDefault(){}});
 let portal=find(render(),'test-portal');
 assert.equal(portal.props.container,slot);const markup=renderToStaticMarkup(portal.props.children);
 assert.match(markup,/eBay US/);assert.match(markup,/2 title matches/);assert.match(markup,/\$30\.00–\$80\.00 USD/);
 assert.match(markup,/unverified/);assert.doesNotMatch(markup,/1234567890|Japanese Pikachu|Buy here/);
 assert.equal(find(h.render({...props,comparisonSlot:null}),'test-portal'),null);assert.equal(reads,1);
 h.expire();assert.equal(find(render(),'test-portal'),null);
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
  const section=view.props.children.flat(Infinity).find(n=>n?.type===jsx.Fragment);
  const results=section.props.children.find(n=>typeof n?.type==='function').props.results;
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
