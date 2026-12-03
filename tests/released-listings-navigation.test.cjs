'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
function walk(node,predicate,result=[]){if(Array.isArray(node))node.forEach(n=>walk(n,predicate,result));else if(React.isValidElement(node)){if(predicate(node))result.push(node);walk(node.props.children,predicate,result);}return result;}
function board(props){
 const hooks={...React,useState:v=>[typeof v==="function"?v():v,()=>{}],useRef:v=>({current:v}),useEffect(){}},m={exports:{}},file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx');
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{module:m,exports:m.exports,Date,Set,Map,require(id){if(id==='react')return hooks;if(id==='react/jsx-runtime')return require(id);if(id.endsWith('.css'))return {__esModule:true,default:new Proxy({},{get:(_,k)=>String(k)})};if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));throw Error('Unexpected '+id);}});
 return m.exports.default({initialSection:"all",...props});
}
function props(extra={}){const r=normalizeCatalog({products:[product()]},card);const retained={...r.offers[0],offer_id:'snkrdunk:1',source:'snkrdunk',native_id:'12345',title:'Synthetic retained listing',url:'https://snkrdunk.com/apparels/123/used/12345',shopify_catalog:undefined};return{offers:[retained],cardId:card.card_id,clock:Date.now(),research:r,shopifyBlockHeight:{current:6000},shopifyReleased:{count:10,reason:'expired'},onShopifyReadAgain(){},...extra};}

test('expired, stopped and pending channel blocks retain measured space and a data-free recovery route',()=>{
 for(const shopifyFirst of [true,false])for(const state of [{shopifyReleased:{count:10,reason:'expired'}},{shopifyReleased:{count:10,reason:'stopped'}},{shopifyReleased:null,shopifyPending:true}]){
  const p=props({...state,shopifyFirst}),tree=board(p),html=renderToStaticMarkup(tree),held=walk(tree,n=>n.type==='section'&&n.props['aria-label']==='Shopify stores listings')[0];
  assert.equal(held.props.style.minHeight,6000);assert.match(held.props.className,/\bheld\b/);assert.match(html,/Show other listings/);
  const text=renderToStaticMarkup(held);assert.doesNotMatch(text,/Synthetic seller|cdn\.shopify|synthetic-cards|\$|<img/);
  assert.match(text,state.shopifyPending?/Checking Shopify listings/:state.shopifyReleased.reason==='stopped'?/Shopify check stopped/:/Shopify prices expired/);
  if(!state.shopifyPending)assert.match(text,/Refresh Shopify<\/button>/);
  const jump=walk(held,n=>n.type==='button'&&n.props.children==='Show other listings')[0],target=walk(tree,n=>n.type==='section'&&n.props.tabIndex===-1&&n.props['aria-label']!=='Shopify stores listings')[0],calls=[];
  target.ref.current={scrollIntoView:o=>calls.push(['scroll',JSON.parse(JSON.stringify(o))]),focus:o=>calls.push(['focus',JSON.parse(JSON.stringify(o))])};
  jump.props.onClick();assert.deepEqual(calls,[['scroll',{block:'start',behavior:'auto'}],['focus',{preventScroll:true}]]);
  target.ref.current=null;assert.doesNotThrow(()=>jump.props.onClick(),'a removed target cannot trigger a read or crash');
 }
});

test('recovery navigation is absent without another visible channel and live groups keep normal layout',()=>{
 const empty=board(props({offers:[]}));assert.equal(walk(empty,n=>n.type==='button'&&n.props.children==='Show other listings').length,0);
 const r=normalizeCatalog({products:[product()]},card),live=board(props({offers:r.offers,shopifyReleased:null})),section=walk(live,n=>n.type==='section'&&n.props['aria-label']==='Shopify stores listings')[0];
 assert.doesNotMatch(section.props.className,/\bheld\b/);assert.equal(section.props.style,undefined);
});

// A single-variant recheck may retain one fresh row and release the other nine.
test('a partial recheck also avoids stretching the remaining row across the old height',()=>{
 const r=normalizeCatalog({products:[product()]},card),tree=board(props({offers:r.offers,shopifyReleased:{count:9,reason:'recheck'}}));
 const held=walk(tree,n=>n.type==='section'&&n.props['aria-label']==='Shopify stores listings')[0];
 assert.equal(held.props.style.minHeight,6000);assert.match(held.props.className,/\bheld\b/);
 assert.equal(walk(held,n=>n.type==='article').length,1);
 const notice=walk(held,n=>n.props.role==='status')[0],html=renderToStaticMarkup(notice);
 assert.match(html,/Refresh Shopify to see the other listings again/);assert.doesNotMatch(html,/Synthetic seller|cdn\.shopify|synthetic-cards|<img/);
});
