'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),{createRequire}=require('node:module');
const {validateOffer}=require('../src/lib/pokemon/commerceContract.cjs');
const {groupComparableOffers,offerEvidence,offerSection,listingObservations,comparableAskStats}=require('../src/lib/pokemon/offerEvidence.cjs');
const clock=Date.parse('2026-10-31T00:00:00Z'),stamp=new Date(clock).toISOString(),target='ja:S12A:013/172:holo';
function offer(product='103074',listing='47052026',code='S12A',number='13/172'){
 const url=`https://snkrdunk.com/apparels/${product}/used/${listing}`;
 return {offer_id:listing,source:'snkrdunk',native_id:listing,url,title:'OFFLINE captured product-field fixture',price_minor:7999,currency:'JPY',availability:'available',observed_at:stamp,fresh_until:new Date(clock+300000).toISOString(),scope:'listing',identity_status:'unverified_candidate',card_id:null,listing_quantity:1,
 grade:{company:'PSA',value:'10',kind:'slab',certificate_verified:false},platform_product_reference:{schema:'pokemon.platform-product-reference.v1',source:'snkrdunk',source_product_id:product,listing_url:url,observed_at:stamp,evidence_ref:'offline:captured-product-fields',basis:'path_bound_product_fields',status:'reported',set_code:code,collector_number:number,catalog_match_verified:false,physical_copy_verified:false}};
}
test('platform coordinates remain discovery references without comparable-price authority',()=>{
 const a=offer(),b=offer('103074','47052027');validateOffer(a);const groups=groupComparableOffers([a,b],target,clock);
 assert.equal(groups.length,1);assert.equal(groups[0].priceComparable,false);assert.equal(comparableAskStats(groups[0],clock),null);assert.equal(offerSection(a,clock,{},target),'review');
 assert.equal(offerEvidence(a,clock).identityLabel,'Catalog match unverified');assert.equal(offerEvidence(a,clock).platformProduct.set_code,'S12A');
 const different=offer('162095','51736994','SV4A','349/190');assert.equal(groupComparableOffers([a,different],target,clock).length,2);
 assert.equal(groupComparableOffers([a,{...b,grade:{...b.grade,value:'9'}}],target,clock).length,2);
});
test('cross-listing references, future observations and invented verification claims fail validation',()=>{
 for(const [key,value] of [['listing_url','https://snkrdunk.com/apparels/162095/used/51736994'],['source_product_id','162095'],['catalog_match_verified',true],['physical_copy_verified',true],['collector_number','013/172'],['set_code','s12a'],['observed_at','2099-01-01T00:00:00Z']]){
  const a=offer();a.platform_product_reference[key]=value;assert.throws(()=>validateOffer(a),undefined,key);
 }
 const a=offer();a.identity_status='exact_match';a.card_id=target;assert.throws(()=>validateOffer(a));
});
test('contradictory product fields and duplicate observations retain selection checks',()=>{
 const a=offer(),b=structuredClone(a);b.platform_product_reference.set_code='SV4A';assert.equal(listingObservations([a,b]).conflictingListings,1);
 const conflict=offer();Object.assign(conflict.platform_product_reference,{status:'conflict',set_code:null,collector_number:null});validateOffer(conflict);
 assert.equal(offerEvidence(conflict,clock).reviewRequired,true);assert.equal(offerEvidence(conflict,clock).canSelect,false);
});
test('actual comparison component labels product reference separately from catalog and physical proof',()=>{
 const file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx'),requireHere=createRequire(file),exports={};
 const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;
 vm.runInNewContext(compiled,{exports,require:n=>n.endsWith('.module.css')?new Proxy({},{get:(_,k)=>String(k)}):n.startsWith('@/')?requireHere(path.resolve(__dirname,'../src',n.slice(2))):requireHere(n),Date,console});
 const html=renderToStaticMarkup(React.createElement(exports.default,{initialSection:"all",offers:[offer()],cardId:target,clock}));
 for(const text of ['Platform product reference','SNKRDUNK #103074','S12A','13/172','Exact printing, language, finish and edition are not established','Product-page fields are discovery evidence','language','physical copy'])assert.ok(html.toLowerCase().includes(text.toLowerCase()),text);
 assert.ok(!html.includes('Lowest in this sample'));assert.ok(!html.includes('Matches language, set, number'));
});
