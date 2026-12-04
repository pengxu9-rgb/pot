"use strict";
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
module.exports=function harness(relative,{props={},api=async()=>{},dependencies={}}={}){
 const cells=[],effects=[],modules=new Map(),listeners=new Map(),windowListeners=new Map(),timers=new Map();let cursor=0,dirty=true,value,nextTimer=0;
 const document={visibilityState:'visible',addEventListener:(k,fn)=>listeners.set(k,fn),removeEventListener:(k,fn)=>{if(listeners.get(k)===fn)listeners.delete(k);}};
 const window={history:{replaceState(){}},addEventListener:(k,fn)=>windowListeners.set(k,fn),removeEventListener:(k,fn)=>{if(windowListeners.get(k)===fn)windowListeners.delete(k);}};
 const react={useState(initial){const i=cursor++;if(!(i in cells))cells[i]={value:typeof initial==='function'?initial():initial};return[cells[i].value,n=>{cells[i].value=typeof n==='function'?n(cells[i].value):n;dirty=true;}];},useRef(initial){const i=cursor++;if(!(i in cells))cells[i]={current:initial};return cells[i];},useCallback(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))cells[i]={deps,value:fn};return cells[i].value;},useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j]))){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{cells[i].cleanup?.();cells[i].cleanup=fn();});}}};
 function load(file){
  if(modules.has(file))return modules.get(file).exports;
  const module={exports:{}};modules.set(file,module);
  const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(compiled,{module,exports:module.exports,require(id){
   if(id==='react')return react;if(id in dependencies)return dependencies[id];
   if(id.endsWith('pokemonClient'))return {pokemonApi:api};
   if(id==='next/navigation')return{useRouter:()=>({replace(){}}),useSearchParams:()=>({get:()=>null})};
   if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../../src/lib',id.slice(6)));
   if(id.startsWith('.')){const p=path.resolve(path.dirname(file),id);return load(p+(fs.existsSync(p+'.ts')?'.ts':'.tsx'));}
   throw Error('Unexpected hook dependency '+id);
  },document,window,Date,AbortController,Set,Map,Error,crypto:require('node:crypto').webcrypto,setTimeout:(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  return module.exports;
 }
 const hook=load(path.resolve(__dirname,'../../src/components/creator/pokemon',relative)).default;
 function render(){cursor=0;dirty=false;value=hook(props);while(effects.length)effects.shift()();return value;}
 return {get value(){return value;},timerDelays(){return [...timers.values()].map(timer=>timer.ms);},render,async settle(){for(let i=0;i<24;i++){if(dirty)render();await Promise.resolve();}if(dirty)render();return value;},hide({dispatch=true}={}){document.visibilityState='hidden';if(dispatch)listeners.get('visibilitychange')?.();},show(event='visibilitychange', persisted=false){document.visibilityState='visible';(event==='visibilitychange'?listeners:windowListeners).get(event)?.({type:event,persisted});},pagehide(persisted=false){windowListeners.get('pagehide')?.({type:'pagehide',persisted});},expire(){for(const [id,{fn}]of [...timers]){timers.delete(id);fn();}},advance(maxMs){for(const [id,{fn,ms}]of [...timers])if(ms<=maxMs){timers.delete(id);fn();}},dispose(){for(const cell of cells)cell?.cleanup?.();}};
};
