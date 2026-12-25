'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
function walk(node,predicate,result=[]){if(Array.isArray(node))node.forEach(n=>walk(n,predicate,result));else if(React.isValidElement(node)){if(predicate(node))result.push(node);walk(node.props.children,predicate,result);}return result;}
module.exports=function componentHarness(name,initial,dependencies={},environment={}){
 const cells=[],effects=[];let cursor=0,dirty=false,tree,props=initial;
 const hooks={...React,useId(){return "id";},useContext(context){return environment.contextValue?.(context) ?? null;},useState(v){const i=cursor++;if(!(i in cells))cells[i]={value:typeof v==='function'?v():v};return[cells[i].value,n=>{const next=typeof n==='function'?n(cells[i].value):n;if(!Object.is(next,cells[i].value)){cells[i].value=next;dirty=true;}}];},useCallback(fn,deps){
    const i=cursor++,old=cells[i];
    if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))cells[i]={deps,value:fn};
    return cells[i].value;
  },useRef(v){const i=cursor++;if(!(i in cells))cells[i]={current:v};return cells[i];},useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||!deps||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}}};
 const directory=path.resolve(__dirname,'../../src/components/creator/pokemon/shopper');
 function load(file){
  const m={exports:{}};
  const compilerOptions={module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true};
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions}).outputText;
  vm.runInNewContext(code,{module:m,exports:m.exports,Date,Set,Map,Intl,AbortSignal,AbortController,Event,window:environment.window,fetch:environment.fetch,
   navigator:environment.navigator||{clipboard:{async writeText(){throw Error('clipboard unavailable in offline harness');}}},
   require(id){
    if(id==='react')return hooks;
    if(id in dependencies)return dependencies[id];
    if(id.endsWith('.css'))return {__esModule:true,default:new Proxy({},{get:(_,k)=>String(k)})};
    if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../../src/lib',id.slice(6)));
    if(id.startsWith('./')){
     const sibling=path.resolve(path.dirname(file),id+'.tsx');
     if(fs.existsSync(sibling))return load(sibling);
    }
    return require(id);
   }});
  return m.exports;
 }
 hooks.useLayoutEffect=hooks.useEffect;
 const component=load(path.resolve(directory,name))[environment.exportName || "default"];
 function render(){let attempts=0;do{if(++attempts>12)throw Error('component did not settle');cursor=0;dirty=false;tree=component(props);while(effects.length)effects.shift()();}while(dirty);}
 render();return {get tree(){return tree;},get html(){return renderToStaticMarkup(tree);},find:fn=>walk(tree,fn),update(next){props={...props,...next};render();},click(label){const node=walk(tree,n=>n.type==='button'&&(renderToStaticMarkup(React.createElement(React.Fragment,null,n.props.children))===label||walk(n.props.children,c=>c.type==='strong'&&c.props.children===label).length))[0];if(!node||node.props.disabled)throw Error('No enabled button: '+label);node.props.onClick();render();},dispose(){for(const cell of cells)cell?.cleanup?.();}};
};
