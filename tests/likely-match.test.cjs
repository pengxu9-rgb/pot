'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {comparisonAssessment}=require('../src/lib/pokemon/comparisonQuality.cjs');
const {wordingCautions,likelyMatches}=require('../src/lib/pokemon/likelyMatch.cjs');
// Synthetic stores. Titles and prices mirror the shape of the 2026-11-12 production read for
// en:SV03.5:199/165 (18 listings, one at $15 among $235-$425); no real store name is used.
const card={card_id:'en:SV03.5:199/165:holo',name:'Charizard ex',language:'en',set_code:'SV03.5',collector_number:'199/165'};
function read(rows,now=Date.now()){
 const products=rows.map(([title,amount,currency='USD',available=true],i)=>({id:'gid://shopify/p/synthetic'+i,title,description:{plain:''},media:[],
  variants:[{id:'gid://shopify/ProductVariant/'+(i+1),title,url:`https://synthetic-store-${i}.example.org/products/card?variant=${i+1}`,price:{amount,currency},availability:{available},
   seller:{id:'gid://shopify/Shop/'+(i+1),name:'Synthetic store '+i,url:`https://synthetic-store-${i}.example.org`}}]}));
 const offers=normalizeCatalog({products},card,{now}).offers;
 const sectionOf=o=>comparisonAssessment(o,card.card_id,now,undefined,'').section;
 return {offers,sectionOf,now,byTitle:t=>offers.find(o=>o.title===t)};
}
const live=[
 ['Charizard ex (199/165) [Scarlet & Violet 151]',23520],['Charizard ex - 199/165',32500],['Charizard ex – 199/165 NM',28700],['199/165 Charizard EX - Pokemon TCG',41900],
 ['Charizard ex Special Illustration Rare 199/165 Pokémon 151 - NM READ FIRST PIC',1500],
 ['Pokemon TCG 2023 Charizard EX Scarlet & Violet 151, 199/165, PSA 9 Mint',35000],
 ['Charizard ex - 006/165 - Double Rare',799],['Charizard ex - 199/165',1199,'CAD'],
];
test('title wording that means "not a normal copy of this card" is named, and ordinary titles are not',()=>{
 for(const [title,label] of [
  ['Charizard ex 199/165 PROXY custom card','not an original card'],['Charizard ex 199/165 - NM READ FIRST PIC','seller points to the photos or description'],
  ['Charizard ex 199/165 creased, see description','damage mentioned'],['Charizard ex 199/165 lot of 10 cards','more than one card or a choice of cards'],
  ['Choose your card: Charizard ex 199/165','more than one card or a choice of cards'],['empty PSA 10 slab label only Charizard ex 199/165','not the card itself'],
  ['リザードンex 199/165 オリカ','not an original card'],['リザードンex PSA10 ケースのみ 空スラブ','not the card itself'],['リザードンex 199/165 傷あり','damage mentioned'],
 ])assert.ok(wordingCautions(title).includes(label),title);
 for(const title of ['Charizard ex (199/165) [Scarlet & Violet 151]','Pokemon TCG 2023 Charizard EX Scarlet & Violet 151, 199/165, PSA 9 Mint','Charizard ex - 199/165 - NM','リザードンex SAR SV4a 349/190 PSA10',
  'Charizard ex 199/165 Holo Rare','Charizard ex 199/165 HP 330','Charizard ex 199/165 Lightly Played'])assert.deepEqual(wordingCautions(title),[],title);
 assert.deepEqual(wordingCautions(undefined),[]);
});
test('the suspect $15 listing is cautioned and kept out of the ranking; the like-for-like listings are lined up by price',()=>{
 const r=read(live),view=likelyMatches(r.offers,{cardId:card.card_id,clock:r.now,sectionOf:r.sectionOf});
 const cheap=view.byId.get(r.byTitle(live[4][0]).offer_id);
 assert.deepEqual(cheap.cautions,['seller points to the photos or description','price far below the other listings']);assert.equal(cheap.rank,null);assert.equal(cheap.lowest,false);
 assert.equal(view.groups.length,1);const g=view.groups[0];
 assert.deepEqual({currency:g.currency,grade:g.grade,count:g.count,min:g.minimum_minor,max:g.maximum_minor,cautioned:g.cautioned},{currency:'USD',grade:'ungraded',count:4,min:23520,max:41900,cautioned:1});
 const lowest=view.byId.get(r.byTitle(live[0][0]).offer_id);assert.equal(lowest.lowest,true);assert.equal(lowest.rank,1);assert.deepEqual(lowest.cautions,[]);
 assert.equal(view.byId.get(r.byTitle(live[3][0]).offer_id).rank,4);
});
test('a likely-match group never mixes grades, currencies, other card numbers or unavailable listings',()=>{
 const r=read(live),view=likelyMatches(r.offers,{cardId:card.card_id,clock:r.now,sectionOf:r.sectionOf}),ranked=new Set(view.groups.flatMap(g=>g.offer_ids));
 const psa9=r.byTitle(live[5][0]),other=r.byTitle(live[6][0]),cad=r.offers.find(o=>o.currency==='CAD');
 for(const o of [psa9,other,cad]){assert.equal(ranked.has(o.offer_id),false,o.title);assert.equal(view.byId.get(o.offer_id).rank,null);}
 // The $7.99 listing is a different card number: it is excluded by the board, so it is neither ranked nor used as a price reference.
 assert.equal(r.sectionOf(other),'excluded');assert.equal(view.byId.get(other.offer_id).lowPrice,false);
 const sold=read([...live.slice(0,4),['Charizard ex - 199/165 sold',100,'USD',false]]),v2=likelyMatches(sold.offers,{cardId:card.card_id,clock:sold.now,sectionOf:sold.sectionOf});
 assert.equal(v2.groups[0].count,4);assert.equal(v2.groups[0].minimum_minor,23520);
});
test('small or spoiled samples make no claim',()=>{
 const two=read(live.slice(0,2));assert.deepEqual(likelyMatches(two.offers,{cardId:card.card_id,clock:two.now,sectionOf:two.sectionOf}).groups,[]);
 // Three listings where two are cautioned leave one clean row: nothing to line up, and no "lowest" badge.
 const spoiled=read([['Charizard ex 199/165',30000],['Charizard ex 199/165 proxy',29000],['Charizard ex 199/165 lot of 3',31000]]),v=likelyMatches(spoiled.offers,{cardId:card.card_id,clock:spoiled.now,sectionOf:spoiled.sectionOf});
 assert.deepEqual(v.groups,[]);assert.ok([...v.byId.values()].every(e=>e.lowest===false));
 // Another card, a missing section function and malformed input are all inert.
 const r=read(live);assert.deepEqual(likelyMatches(r.offers,{cardId:'ja:SV4A:349/190:holo',clock:r.now,sectionOf:r.sectionOf}).groups,[]);
 assert.deepEqual(likelyMatches(r.offers,{cardId:card.card_id}).groups,[]);assert.deepEqual(likelyMatches(null,{sectionOf(){}}).groups,[]);
});
test('an even price spread is not an outlier, and a high price is never cautioned',()=>{
 const r=read([['Charizard ex 199/165',20000],['Charizard ex - 199/165',26000],['Charizard ex – 199/165',31000],['199/165 Charizard ex',90000]]),v=likelyMatches(r.offers,{cardId:card.card_id,clock:r.now,sectionOf:r.sectionOf});
 assert.equal(v.groups[0].count,4);assert.ok([...v.byId.values()].every(e=>e.cautions.length===0));
});
