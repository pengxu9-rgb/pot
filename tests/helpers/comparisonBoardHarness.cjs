"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),ts=require("typescript"),React=require("react");
const {renderToStaticMarkup}=require("react-dom/server");
function walk(node,predicate,result=[]){if(Array.isArray(node))node.forEach(n=>walk(n,predicate,result));else if(React.isValidElement(node)){if(predicate(node))result.push(node);walk(node.props.children,predicate,result);}return result;}
module.exports=function boardHarness(initial){
  const cells=[],effects=[];let cursor=0,dirty=false,tree,props=initial;
  const hooks={...React,
    useState(v){const i=cursor++;if(!(i in cells))cells[i]={value:typeof v==="function"?v():v};return[cells[i].value,n=>{const next=typeof n==="function"?n(cells[i].value):n;if(!Object.is(next,cells[i].value)){cells[i].value=next;dirty=true;}}];},
    useRef(v){const i=cursor++;if(!(i in cells))cells[i]={current:v};return cells[i];},
    useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||!deps||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}}
  };
  const file=path.resolve(__dirname,"../../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx"),m={exports:{}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,
    {module:m,exports:m.exports,Date,Set,Map,require(id){if(id==="react")return hooks;if(id.endsWith(".css"))return {__esModule:true,default:new Proxy({},{get:(_,k)=>String(k)})};if(id.startsWith("@/lib/"))return require(path.resolve(__dirname,"../../src/lib",id.slice(6)));return require(id);}});
  function render(){let attempts=0;do{if(++attempts>12)throw Error("board render did not settle");cursor=0;dirty=false;tree=m.exports.default(props);while(effects.length)effects.shift()();}while(dirty);return tree;}
  render();return {get tree(){return tree;},get html(){return renderToStaticMarkup(tree);},find:fn=>walk(tree,fn),
    expandListingPhotos(){
      const panels=walk(tree,n=>n.type==="details" && typeof n.props.onToggle==="function");
      if(!panels.length)throw Error("No listing details to expand");
      for(const panel of panels){
        const target={open:true};
        panel.props.onToggle({target,currentTarget:target});
      }
      render();
    },
    update(next){props={...props,...next};render();},click(label){const button=walk(tree,n=>n.type==="button"&&renderToStaticMarkup(React.createElement(React.Fragment,null,n.props.children))===label)[0];if(!button||button.props.disabled)throw Error("No enabled button: "+label);button.props.onClick();render();},
    filter(label,value){walk(tree,n=>n.type==="select"&&n.props["aria-label"]===label)[0].props.onChange({target:{value}});render();},
    dispose(){for(const cell of cells)cell?.cleanup?.();}};
};
