'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const {createRequire}=require('node:module'),local=createRequire(path.resolve(__dirname,'../package.json'));
const c=require('../src/lib/pokemon/commerceContract.cjs'),h=require('../src/lib/pokemon/commerceHistory.cjs'),{officialCertificateUrl}=require('../src/lib/pokemon/certificateEvidence.cjs');
const sample=require('./commerceSamples.cjs'),{photo}=require('./listingEvidenceSamples.cjs');
const clock=Date.parse('2026-10-31T08:00:01Z');
function offer(){const o={...sample.offer(),observed_at:'2026-10-31T08:00:00Z',fresh_until:'2026-10-31T08:05:00Z'};o.listing_photos=[photo(o)];return o;}
const payload=o=>({card_id:sample.research().card_id,offer_id:o.offer_id,expected_observed_at:o.observed_at,expected_price_minor:o.price_minor,currency:o.currency});
function response(){const o=offer();return {schema:'pokemon.agent-commerce.v1',mode:'on_demand_research',checked_at:'2026-10-31T08:00:01Z',purchasable:false,purchase_action:null,order_created:false,offer:o,evidence:{schema:'pokemon.certificate-evidence.v1',offer_id:o.offer_id,source:o.source,native_id:o.native_id,listing_url:o.url,listing_observed_at:o.observed_at,checked_at:'2026-10-31T08:00:01Z',expires_at:o.fresh_until,status:'candidate_found',candidates:[{number:'00001234',basis:'photo_ocr',photo_url:o.listing_photos[0].url,evidence_ref:'photo-ocr:sha256:'+'a'.repeat(64),confidence:99,requires_confirmation:true}],psa_queried:false,certificate_verified:false,physical_authenticity_verified:false}};}
test('private read scope admits retained-photo reading and continues to deny PSA, orders and handoff',()=>{
 const env={POKEMON_COMMERCE_BETA_CRAWL:'marketplaces_readonly_v1'};
 assert.equal(c.publicReadOperationAllowed('read-certificate',env),true);
 for(const op of ['psa','select','handoff','order','payment'])assert.equal(c.publicReadOperationAllowed(op,env),false);
 const {apiPattern}=require('../cloud/pokemon/runtime/api-path.cjs');assert.ok(apiPattern.test('/api/creator-agent/pokemon-collector/commerce/read-certificate'));
 for(const suffix of ['read-certificate?url=https://evil.invalid','read-certificate/extra','order','payment'])assert.equal(apiPattern.test('/api/creator-agent/pokemon-collector/commerce/'+suffix),false);
 for(const key of ['priority','photo_url','certificate_number','cache_approval','limit'])assert.throws(()=>c.validateCommerceRequest('read-certificate',{...payload(offer()),[key]:'injected'}));
});
test('OCR evidence cannot substitute another photo, offer, number or verified flag',()=>{
 c.validateCommerceResponse('read-certificate',response());
 for(const edit of [r=>r.evidence.offer_id='other',r=>r.evidence.certificate_verified=true,r=>r.evidence.psa_queried=true,r=>r.evidence.candidates[0].requires_confirmation=false,r=>r.evidence.candidates[0].photo_url='https://evil.invalid/x.jpg',r=>r.evidence.candidates[0].confidence=40,r=>r.evidence.candidates[0].number='１２３４５６７８',r=>r.evidence.status='number_conflict']){
  const r=response();edit(r);assert.throws(()=>c.validateCommerceResponse('read-certificate',r));
 }
 assert.equal(officialCertificateUrl('00001234'),'https://www.psacard.com/cert/00001234/psa');assert.equal(officialCertificateUrl('12345678/../../evil'),null);
});
function researched(){let d={id:randomUUID(),version:0,title:'Offline',messages:[]};const request={card_id:sample.research().card_id,query:'Pikachu',platforms:['mercari']},r={...sample.research(),offers:[offer()]};const p=h.begin(d,{version:d.version,request_id:randomUUID(),operation:'research',request},clock);return h.finish(p,{event_id:p.commercePending.id,operation:'research',request,response:r},clock);}
test('number reading uses the conversation ledger and preserves its original offer/selection authority',()=>{
 const d=researched(),request=payload(offer());
 const held=h.begin(d,{version:d.version,request_id:randomUUID(),operation:'read-certificate',request},clock);
 const done=h.finish(held,{event_id:held.commercePending.id,operation:'read-certificate',request,response:response()},clock);
 assert.deepEqual(done.commerceAnchor,d.commerceAnchor);assert.equal(done.messages.at(-1).commerce.status,'certificate_number_read');assert.match(done.messages.at(-1).text,/PSA was not queried/);
 assert.equal(done.commerceAnchor.selection_hash,undefined);
 assert.throws(()=>h.begin(d,{version:d.version,request_id:randomUUID(),operation:'read-certificate',request:{...request,offer_id:'other-owner'}},clock));
 const changed=response();changed.offer.title='Another item';assert.throws(()=>h.finish(held,{event_id:held.commercePending.id,operation:'read-certificate',request,response:changed},clock));
});
function panel({value=response(),onUseNumber}={}){
 const cells=[],effects=[],calls=[];let cursor=0,dirty=true,tree;
 const hooks={...React,useState(initial){const i=cursor++;if(!(i in cells))cells[i]={value:initial};return[cells[i].value,v=>{cells[i].value=typeof v==='function'?v(cells[i].value):v;dirty=true;}];},useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>v!==old.deps[j])){cells[i]={deps,cleanup:old?.cleanup};effects.push(()=>{old?.cleanup?.();cells[i].cleanup=fn();});}}};
 const file=path.resolve(__dirname,'../src/components/creator/pokemon/live/CertificateEvidence.tsx'),exports={};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{exports,require:n=>n==='react'?hooks:n.endsWith('.module.css')?new Proxy({},{get:(_,k)=>String(k)}):n.startsWith('@/')?local(path.resolve(__dirname,'../src',n.slice(2))):local(n),AbortController,Date:class extends Date{static now(){return clock;}},Set,Error});
 const transport=async(op,p)=>{calls.push({op,p});return structuredClone(value);};
 return {calls,get tree(){return tree;},async settle(){for(let j=0;j<20;j++){if(dirty){cursor=0;dirty=false;tree=exports.default({offer:offer(),cardId:sample.research().card_id,transport,onUseNumber});while(effects.length)effects.shift()();}await Promise.resolve();}},html(){return renderToStaticMarkup(tree);},dispose(){for(const cell of cells)cell?.cleanup?.();}};
}
function find(node,predicate){if(!node)return null;if(Array.isArray(node)){for(const n of node){const f=find(n,predicate);if(f)return f;}return null;}if(typeof node!=='object')return null;if(predicate(node))return node;return find(node.props?.children,predicate);}
test('actual evidence panel performs one read, exposes manual verification and never auto-queries PSA',async t=>{
 const p=panel();t.after(()=>p.dispose());await p.settle();assert.deepEqual(p.calls.map(c=>c.op),['commerce/read-certificate']);assert.match(p.html(),/PSA API queries used: 0/);assert.match(p.html(),/OCR candidate/);assert.match(p.html(),/www.psacard.com\/cert\/00001234\/psa/);assert.doesNotMatch(p.html(),/Use this number for a separate PSA lookup/);
});
test('even an enabled separate lookup requires confirmation; conflicts never expose that action',async t=>{
 const used=[],p=panel({onUseNumber:v=>used.push(v)});t.after(()=>p.dispose());await p.settle();let button=find(p.tree,n=>n.type==='button');assert.equal(button.props.disabled,true);
 find(p.tree,n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});await p.settle();button=find(p.tree,n=>n.type==='button');assert.equal(button.props.disabled,false);button.props.onClick();assert.deepEqual(used,['00001234']);assert.equal(p.calls.length,1);
 const value=response();value.evidence.candidates.push({...value.evidence.candidates[0],number:'87654321'});value.evidence.status='number_conflict';const conflict=panel({value,onUseNumber:()=>assert.fail('conflict cannot continue')});t.after(()=>conflict.dispose());await conflict.settle();assert.match(conflict.html(),/Conflicting numbers/);assert.doesNotMatch(conflict.html(),/Use this number for a separate PSA lookup/);
});

test('authority-only total photo removal settles the read without relaxing other evidence bindings',()=>{
 const d=researched(),request=payload(offer()),held=h.begin(d,{version:d.version,request_id:randomUUID(),operation:'read-certificate',request},clock);
 function redacted(){const r=response();r.offer.listing_photos=[];r.evidence.candidates=[];r.evidence.status='number_not_read';r.source_readiness=require('./sourceReadinessSamples.cjs').readiness({enabled:true}).map(v=>v.source===r.offer.source?{...v,photo_display:'not_approved'}:v);return r;}
 const r=redacted(),done=h.finish(held,{event_id:held.commercePending.id,operation:'read-certificate',request,response:r},clock);
 assert.equal(done.commercePending,null);assert.equal(done.messages.at(-1).commerce.status,'certificate_number_read');assert.deepEqual(done.commerceAnchor,d.commerceAnchor);
 for(const edit of [r=>delete r.source_readiness,r=>r.source_readiness.find(v=>v.source===r.offer.source).photo_display='authorized_only',r=>r.offer.title+=' changed',r=>r.offer.grade.value='9',r=>r.offer.seller_condition='Changed condition',r=>r.offer.certificate_number_claim='11111111',r=>r.offer.listing_photos=[{...offer().listing_photos[0],url:'https://static.mercdn.net/item/detail/orig/photos/m99999999999_1.jpg'}]]){
  const v=redacted();edit(v);assert.throws(()=>h.finish(held,{event_id:held.commercePending.id,operation:'read-certificate',request,response:v},clock));
 }
});
