'use strict';
// L4 (2026-11-12): on the shopper page "Copy listing URL" rendered rgb(53,65,47) text on its rgb(52,67,44) fill. The shopper's
// `.stage button{color:inherit}` has the same specificity as `.review button` and its stylesheet loads later, so it won.
// This resolves the colours a review button gets from the two real stylesheets, with the shopper's loaded last.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),postcss=require('postcss');
const root=path.resolve(__dirname,'../src/components/creator/pokemon');
const sheets=['live/BnsReview.module.css','shopper/MobileAgent.module.css'];  // load order on the shopper page: child first

function split(list){const out=[];let depth=0,start=0;for(let i=0;i<list.length;i++){const c=list[i];if(c==='(')depth++;else if(c===')')depth--;else if(c===','&&!depth){out.push(list.slice(start,i).trim());start=i+1;}}out.push(list.slice(start).trim());return out;}
// Specificity of one complex selector, as [ids, classes/attributes/pseudo-classes, elements]; :is/:not take their argument's maximum, :where is 0.
function specificity(selector){
 const s=[0,0,0];let i=0;
 while(i<selector.length){
  const c=selector[i];
  if(c==='#'){s[0]++;i++;while(/[\w-]/.test(selector[i]||''))i++;}
  else if(c==='.'){s[1]++;i++;while(/[\w-]/.test(selector[i]||''))i++;}
  else if(c==='['){s[1]++;i=selector.indexOf(']',i)+1;}
  else if(c===':'){
   const element=selector[i+1]===':';i+=element?2:1;let name='';while(/[\w-]/.test(selector[i]||''))name+=selector[i++];
   let args=null;if(selector[i]==='('){let depth=1,j=i+1;while(depth){if(selector[j]==='(')depth++;else if(selector[j]===')')depth--;j++;}args=selector.slice(i+1,j-1);i=j;}
   if(element)s[2]++;else if(name==='where'){}else if(['is','not','has'].includes(name)&&args){const best=split(args).map(specificity).sort(compare).pop();for(let k=0;k<3;k++)s[k]+=best[k];}else s[1]++;
  }else if(/[a-zA-Z]/.test(c)){s[2]++;while(/[\w-]/.test(selector[i]||''))i++;}
  else i++;
 }
 return s;
}
function compare(a,b){for(let k=0;k<3;k++)if(a[k]!==b[k])return a[k]-b[k];return 0;}
// Does a pseudo-class chain hold for a plain button in this state? Only the state pseudo-classes are modelled; hover/focus never hold.
function holds(pseudos,state){
 let i=0;while(i<pseudos.length){
  const m=/^:([\w-]+)/.exec(pseudos.slice(i));if(!m)return false;i+=m[0].length;let args=null;
  if(pseudos[i]==='('){let depth=1,j=i+1;while(depth){if(pseudos[j]==='(')depth++;else if(pseudos[j]===')')depth--;j++;}args=pseudos.slice(i+1,j-1);i=j;}
  if(m[1]==='enabled'&&state!=='enabled')return false;else if(m[1]==='disabled'&&state!=='disabled')return false;
  else if(['is','where'].includes(m[1])){if(!split(args).some(a=>holds(a,state)))return false;}
  else if(!['enabled','disabled'].includes(m[1]))return false;
 }
 return true;
}
// A review button sits inside `.review`, which sits inside `.stage`.
function appliesToReviewButton(selector,state){const m=/^\.(stage|review)\s+button((?::[\w-]+(?:\([^)]*\))?)*)$/.exec(selector.replace(/\s+/g,' ').trim());return !!m&&holds(m[2],state);}
function resolve(property,state){
 let best=null,order=0;
 for(const sheet of sheets){
  const css=postcss.parse(fs.readFileSync(path.join(root,sheet),'utf8'));
  css.walkRules(rule=>{rule.walkDecls(decl=>{
   if(decl.prop!==property)return;
   for(const selector of split(rule.selector)){if(!appliesToReviewButton(selector,state))continue;const s=specificity(selector),o=order++;
    if(!best||compare(s,best.s)>=0)best={s,o,value:decl.value.trim(),selector,sheet};}
  });});
 }
 return best;
}
const hex=value=>{const m=/#([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(value);if(!m)return null;const h=m[1].length===3?m[1].replace(/./g,c=>c+c):m[1];return [0,2,4].map(k=>parseInt(h.slice(k,k+2),16));};
const luminance=rgb=>{const [r,g,b]=rgb.map(v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4;});return .2126*r+.7152*g+.0722*b;};
const contrast=(a,b)=>{const [x,y]=[luminance(a),luminance(b)].sort((p,q)=>q-p);return (x+.05)/(y+.05);};

test('the specificity helper reads the selectors these sheets use',()=>{
 assert.deepEqual(specificity('.review button'),[0,1,1]);assert.deepEqual(specificity('.stage button'),[0,1,1]);
 assert.deepEqual(specificity('.review button:is(:enabled,:disabled)'),[0,2,1]);assert.deepEqual(specificity(':where(.stage) button'),[0,0,1]);
 assert.equal(appliesToReviewButton('.review button:disabled','enabled'),false);assert.equal(appliesToReviewButton('.review button:hover','enabled'),false);
 assert.equal(appliesToReviewButton('.qualitySummary>button','enabled'),false);
});

for(const state of ['enabled','disabled']){
 test(`an ${state} review button on the shopper page has readable text on its fill`,()=>{
  const color=resolve('color',state),fill=resolve('background',state);
  assert.ok(color&&fill,'both properties resolve');
  assert.notEqual(color.value,'inherit',`text colour comes from ${color.sheet} "${color.selector}"`);
  const text=hex(color.value),background=hex(fill.value);assert.ok(text&&background,`${color.value} on ${fill.value}`);
  const ratio=contrast(text,background);
  assert.ok(ratio>=4.5,`${color.value} on ${fill.value} is ${ratio.toFixed(2)}:1, below WCAG AA 4.5:1`);
 });
}
