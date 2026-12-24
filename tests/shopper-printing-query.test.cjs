"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {createLiveCatalog}=require('../src/lib/pokemon/liveCatalog.cjs');
const {queryGraded}=require('../src/lib/pokemon/shopifyGraded.cjs');
const {singleTitleSpecies,printingSearch}=require('../src/lib/pokemon/shopperCatalogPrinting.cjs');
const {product,response}=require('./shopifyCatalogSamples.cjs');

const filters={language:'ja',grader:'PSA',grade:'10',currency:'USD',maxPriceExclusiveMinor:30000};
const row=(language,set_code,collector_number,variant,name)=>({card_id:[language,set_code,collector_number,variant].join(':'),
  language,set_code,collector_number,variant,name,provenance:'offline-catalog-regression',rights_reference:'test',match_eligible:variant!=='unverified'?1:0,display_allowed:0});
const dreepy=row('ja','M2A','211/193','holo','ドラメシヤ'),pikachu=row('ja','S10B','027/071','unverified','ピカチュウ');
const page=(q,cards,total=cards.length,offset=0)=>({query:q,cards,total,offset});
const market=async(title)=>{
 const p=product({amount:23000});p.title=p.variants[0].title=title;
 return (await queryGraded({platforms:['shopify'],shopify_graded_search:filters},{fetchImpl:async()=>Response.json(response([p]))})).offers[0];
};
function reader(output){
 const calls=[];
 const client=createLiveCatalog({baseUrl:'https://pokemon-commerce-index-test.us-west1.run.app',getIdToken:async()=>'test',
   fetchImpl:async url=>{const request=new URL(url);assert.equal(request.pathname,'/catalog-search');
     const params=request.searchParams;calls.push([params.get('q'),Number(params.get('limit')),Number(params.get('offset'))]);return Response.json(output(params));}});
 return {client,calls};
}

test('merchant Dreepy without a named set and the equivalent explorer query return the exact catalog listing choices',async()=>{
 const merchant=await market('Japanese Pokémon Dreepy 211/193 PSA 10');
 assert.equal(merchant.printingHint,'Dreepy 211/193');
 const dye=row('ja','M2A','132/193','normal','ドラメシヤ'),wrongName=row('ja','OTHER','211/193','normal','ライチュウ'),otherLanguage=row('en','SV02','211/193','holo','Raichu');
 const {client,calls}=reader(params=>page(params.get('q'),[dye,dreepy,wrongName,otherLanguage]));
 const q='ja '+merchant.printingHint,result=await client.search({q,offset:0,printing_lookup:true});
 // The number alone, in two halves the catalog can match: at most 33 cards share one, a popular name has hundreds.
 assert.deepEqual(calls,[['211/ /193',60,0]]);assert.equal(result.query,q);assert.equal(result.total,1);assert.deepEqual(result.cards,[dreepy]);
});
test('both marketplace and typed searches preserve the native Pikachu name, complete number and unresolved printing',async()=>{
 const merchant=await market('Pokémon Japanese Pikachu S10b 027/071 PSA 10');assert.equal(merchant.printingHint,'Pikachu S10B 027/071');
 for(const q of ['ja '+merchant.printingHint,'ja Pikachu S10b 27/71']){
  const {client,calls}=reader(params=>page(params.get('q'),[pikachu]));
  const result=await client.search({q,offset:0,printing_lookup:true});assert.deepEqual(result.cards,[pikachu]);assert.equal(result.cards[0].match_eligible,0);
  assert.match(calls[0][0],/^ja ピカチュウ S10B?\s(?:027\/071|27\/71)$/i);assert.equal(calls[0][1],12);
 }
});
test('uncertain species and other cards with the number never choose a printing; a popular name needs no set code',async()=>{
 assert.equal(singleTitleSpecies('Dreepy and Pikachu 211/193'),null);
 for(const q of ['ja 211/193','211/193','ja Dreepy Pikachu 211/193','ja not Pikachu S10B 027/071'])assert.equal(printingSearch(q),null);
 // 385 Japanese Pikachu used to end in "add the set code"; its number finds it.
 const {client,calls}=reader(params=>page(params.get('q'),params.get('q')==='027/ /071'?[row('ja','S10A','027/071','unverified','ゼブライカ'),pikachu]:[],params.get('q')==='027/ /071'?2:385));
 const result=await client.search({q:'ja Pikachu 027/071',offset:0,printing_lookup:true});assert.deepEqual(result.cards,[pikachu]);assert.equal(result.total,1);assert.equal(calls.length,1);
 // A page the catalog cut short is never read as every card with the number.
 const cut=reader(params=>page(params.get('q'),[pikachu],385));
 assert.deepEqual((await cut.client.search({q:'ja Pikachu 027/071',offset:0,printing_lookup:true,near:true})).searched,undefined);
 const ambiguous=row('ja','BSET','211/193','unverified','ドラメシヤ');
 const same=reader(params=>page(params.get('q'),[dreepy,ambiguous]));
 const all=await same.client.search({q:'ja Dreepy 211/193',offset:0,printing_lookup:true});assert.equal(all.total,2);assert.deepEqual(all.cards,[dreepy,ambiguous]);
});
test('other catalog callers keep the original query, page and request bounds; explicit coordinates reject mismatched rows',async()=>{
 const plain=reader(params=>page(params.get('q'),[],0));
 await plain.client.search({q:'ja Dreepy 211/193',offset:0});
 assert.deepEqual(plain.calls,[['ja Dreepy 211/193',12,0]]);
 for(const c of [dreepy,{...pikachu,name:'ライチュウ'},row('ja','OTHER','027/071','normal','ピカチュウ')]){
  const mismatch=reader(params=>page(params.get('q'),[c]));
  await assert.rejects(mismatch.client.search({q:'ja Pikachu S10b 027/071',offset:0,printing_lookup:true}),{code:'invalid_live_catalog_response'});
 }
 await assert.rejects(plain.client.search({q:'ja Dreepy 211/193',offset:0,printing_lookup:false}),{code:'invalid_catalog_request'});
});

test('the English Team Rocket name and full displayed number select both 21/82 editions and never the 4/82 holo', async () => {
 const base=row('en','BASE5','021/082','normal','Dark Charizard');
 const first=row('en','BASE5','021/082','normal_1st_edition','Dark Charizard');
 const holo=row('en','BASE5','004/082','holo','Dark Charizard');
 const otherSet=row('en','BASE6','021/082','normal','Dark Charizard');
 const otherName=row('en','BASE5','021/082','unverified','Charizard');
 for (const q of ['en Dark Charizard Team Rocket 021/082','en Dark Charizard BASE5 21/82']) {
  const {client,calls}=reader(p=>page(p.get('q'),[base,first,holo,otherSet,otherName]));
  const result=await client.search({q,offset:0,printing_lookup:true});
  assert.deepEqual(calls,[['en Dark Charizard',36,0]]);
  assert.deepEqual(result.cards,[base,first]);
  assert.equal(result.total,2);
 }
});

test('Ask Pot resolves the same Team Rocket printing choices as Explorer', async () => {
  const {catalogSearchCommand} = require('../src/lib/pokemon/mobileAgent.cjs');
  const {query} = catalogSearchCommand('English Dark Charizard Team Rocket 021/082');
  assert.equal(catalogSearchCommand('Find English Dark Charizard Team Rocket 021/082').query, query);
  const target = row('en','BASE5','021/082','normal','Dark Charizard');
  const edition = row('en','BASE5','021/082','normal_1st_edition','Dark Charizard');
  const other = row('en','BASE5','004/082','holo','Dark Charizard');
  const {client} = reader(params => page(params.get('q'), [target, edition, other]));
  assert.deepEqual((await client.search({q:query, offset:0, printing_lookup:true})).cards, [target, edition]);
  assert.equal(catalogSearchCommand('English not Dark Charizard Team Rocket 021/082'), null);
});
