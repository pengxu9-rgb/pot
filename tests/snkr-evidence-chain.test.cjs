'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const {validateOffer,validateCommerceResponse}=require('../src/lib/pokemon/commerceContract.cjs');
const {sellerSummaryView,sellerView}=require('../src/lib/pokemon/sellerEvidence.cjs');
const {catalogCoordinateView}=require('../src/lib/pokemon/listingEvidence.cjs');
const {offerEvidence,listingCoverage,canSelectForTarget,comparableAskStats,groupComparableOffers}=require('../src/lib/pokemon/offerEvidence.cjs');
const code=`import json,contextlib
from unittest.mock import patch
from tests.test_snkr_evidence_chain import make_report,TARGET,SUMMARY
with contextlib.ExitStack() as stack:
 for name in ('socket.create_connection','socket.socket.connect','socket.getaddrinfo'):
  stack.enter_context(patch(name,side_effect=AssertionError('offline source fixture only')))
 reports=[make_report()[1],make_report(target={**TARGET,'collector_number':'2/100'})[1],make_report(summary={**SUMMARY,'isIdentified':False,'completedTransactionsSummary':'取引完了 0 / 発送までの平均日数 不明'})[1]]
 print(json.dumps(reports))`;
const child=spawnSync('python3',['-B','-c',code],{cwd:path.resolve(__dirname,'../commerce-backend'),encoding:'utf8',timeout:10000});
assert.equal(child.status,0,child.stderr);const [report,conflictReport,zeroReport]=JSON.parse(child.stdout),offer=report.offers[0],clock=Date.parse(report.checked_at),card=report.card_id;

test('real Python crawl/normalize output passes the browser contract and preserves anonymous summary semantics',()=>{
 for(const value of [report,conflictReport,zeroReport])assert.equal(validateCommerceResponse('research',value),value);
 assert.equal(offer.seller,null);assert.equal(sellerView(offer).reported,false);assert.equal(sellerView(offer).identityKey,null);
 assert.equal(sellerView(offer).label,'Seller identity not disclosed');
 assert.match(sellerSummaryView(offer).lines.join(' · '),/12 completed transactions reported by SNKRDUNK/);
 assert.match(sellerSummaryView(offer).lines.join(' · '),/Platform reports account ID check/);
 assert.match(sellerSummaryView(zeroReport.offers[0]).lines.join(' · '),/0 completed transactions/);
 assert.doesNotMatch(sellerSummaryView(offer).lines.join(' · '),/12 reviews|trust score|verified seller/);
 const second={...structuredClone(offer),offer_id:'second-offer',native_id:'5679',url:offer.url.replace('/5678','/5679')};
 second.platform_product_reference.listing_url=second.url;second.seller_summary.listing_url=second.url;
 const coverage=listingCoverage([offer,second]);assert.equal(coverage.listings,2);assert.equal(coverage.reportedSellerIdentities,0);assert.equal(coverage.listingsWithoutSellerIdentity,2);
});

test('coordinate matching stays separate from printing and blocks conflicts without weakening quote selection checks',()=>{
 const c=catalogCoordinateView(offer);assert.equal(c.status,'coordinates_match');assert.deepEqual(c.matched_fields,['set_code','collector_number']);
 assert.deepEqual(c.missing_fields,['language','finish','edition']);assert.equal(c.printing_verified,false);assert.equal(c.physical_copy_verified,false);
 assert.equal(offerEvidence(offer,clock).priceComparable,false);assert.equal(comparableAskStats(groupComparableOffers([offer],card,clock)[0],clock),null);
 const bad=conflictReport.offers[0];assert.equal(offerEvidence(bad,clock).canSelect,false);assert.equal(canSelectForTarget(bad,card,clock),false);
 assert.equal(offer.grade.certificate_verified,false);assert.equal(offer.certificate.physical_authenticity,'not_verified');
});

test('malformed, cross-listing, cross-capture and forged-positive evidence is rejected at the browser boundary',()=>{
 for(const changes of [{listing_url:offer.url+'0'},{observed_at:'2026-11-02T01:00:00.000001Z'},{evidence_ref:'other-capture'},
   {completed_transactions:-1},{completed_transactions:1.5},{completed_transactions:true},{account_id_check_reported:'true'},
   {summary_parse_status:'missing'},{seller_id:'invented'}])assert.throws(()=>validateOffer({...offer,seller_summary:{...offer.seller_summary,...changes}}),/invalid_commerce_response/);
 for(const changes of [{status:'exact_match'},{printing_verified:true},{physical_copy_verified:true},{target_card_id:'ja:OTHER:1:holo'},
   {matched_fields:['set_code','collector_number','language']},{missing_fields:[]},{catalog_evidence_ref:'wrong-catalog'}]){
  const forged={...offer,catalog_coordinate_match:{...offer.catalog_coordinate_match,...changes}};
  assert.throws(()=>validateOffer(forged),/invalid_commerce_response/);assert.equal(offerEvidence(forged,clock).canSelect,false);
 }
 assert.throws(()=>validateOffer({...offer,source:'mercari'}),/invalid_commerce_response/);
});

test('actual comparison UI distinguishes anonymous platform metrics, partial coordinate match and unverified certificates',()=>{
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),ts=require('typescript'),m={exports:{}};
 const file=path.resolve(__dirname,'../src/components/creator/pokemon/shopper/OfferEvidenceBoard.tsx');
 const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText;
 vm.runInNewContext(compiled,{module:m,exports:m.exports,Date,Intl,require(id){if(id.endsWith('.css'))return {__esModule:true,default:new Proxy({},{get:(_o,k)=>String(k)})};if(id.startsWith('@/lib/'))return require(path.resolve(__dirname,'../src/lib',id.slice(6)));return require(id);}});
 const html=renderToStaticMarkup(React.createElement(m.exports.default,{initialSection:"all",offers:[offer],research:report,cardId:card,clock}));
 const row=html.match(/<article\b[\s\S]*?<\/article>/)[0];
 const [summary,details]=row.split('<details class="details">');
 for(const text of ['Seller identity not disclosed','PSA 10 · seller claim','Certificate number missing','Set and number match SNKRDUNK’s product page · check the language, finish and edition','JPY · item price'])assert.ok(summary.includes(text),text);
 assert.doesNotMatch(summary,/completed transactions|average dispatch|account ID check|\bseller ID\b|set and card number match|why this price is not ranked/i);
 assert.match(details,/^<summary>Listing details &amp; photos/);
 for(const text of ['12 completed transactions reported by SNKRDUNK','The platform did not share a seller ID','Set and card number match the catalog','language, finish, edition','Authenticity not verified'])assert.ok(details.includes(text),text);
 assert.doesNotMatch(html,/verified seller|Card details match<\/span>|Rating 12|12 reviews|trust score|Lowest in this sample|Pin to compare/i);
});
