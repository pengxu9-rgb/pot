'use strict';
// Live persona test (2026-11-13): price questions ("what's the price history", "is 11100 yen a good deal?") went to
// the catalog search with their own words left in; the search needs every word to match, so it returned no card.
// The full query is unchanged (card names keep every word); when it matches nothing, a second query without the
// question's words is tried and the choice says so. A follow-up naming only the card on screen checks that card.
const test=require('node:test'),assert=require('node:assert/strict');
const {catalogQuery,questionlessQuery,asksPriceHistory,commerceIntent}=require('../src/lib/pokemon/commerceChat.cjs');
const {refersToCard,PRICE_HISTORY_NOTE}=require('../src/lib/pokemon/mobileAgent.cjs');
const n=t=>t.normalize('NFKC');
const pikachuAr={card_id:'ja:SV2A:173/165:holo',collector_number:'173/165',set_code:'SV2A',language:'ja',name:'ピカチュウ'};

test('the second query keeps only the card for price and deal questions, contractions included',()=>{
 for(const [text,expected] of [
  ['price history for pikachu SV2A 173/165 japanese','pikachu SV2A 173/165 ja'],
  ["what's the price history for pikachu SV2A 173/165",'pikachu SV2A 173/165'],
  ['what’s the price for pikachu SV2A 173/165?','pikachu SV2A 173/165'],
  ["I'm looking for prices on pikachu SV2A 173/165",'pikachu SV2A 173/165'],
  ['has the price of charizard ex SV03.5 199/165 gone up lately?','charizard ex SV03.5 199/165'],
  ['is 11100 yen a good deal for pikachu SV2A 173/165?','pikachu SV2A 173/165'],
  ['listings under ¥30,000 for pikachu SV2A 173/165 right now','pikachu SV2A 173/165'],
  ['1万円 price for pikachu SV2A 173/165','pikachu SV2A 173/165'],
  ['PSA 10 price for umbreon vmax evolving skies, is $300 fair?','umbreon vmax evolving skies'],
 ]){assert.notEqual(commerceIntent(text),null,text);assert.equal(questionlessQuery(n(text)),expected,text);}
});

test('the first, full query keeps every word of card names, as before',()=>{
 for(const [text,expected] of [
  ['price for pikachu team up','pikachu team up'],['price for vs seeker','vs seeker'],['price for radiant charizard pokemon go','radiant charizard pokemon go'],
  ['price for unown I','unown I'],["price for blaine's last resort","blaine's last resort"],['price for scoop up','scoop up'],
  ['price for gust of wind','gust of wind'],['price for path to the peak','path to peak'],['price for mime jr.','mime jr.'],
  ['price for great tusk ex','great tusk ex'],['listings for mr. mime','mr. mime'],
 ])assert.equal(catalogQuery(n(text)),expected,text);
 // The second query is tried only when this one matched nothing; even then it keeps these names.
 assert.equal(questionlessQuery(n('price for gust of wind')),'gust of wind');
 assert.equal(questionlessQuery(n('price for pikachu team up')),'pikachu team up');
});

test('only a follow-up that names the card on screen by its number is about that card',()=>{
 for(const text of ['the 173/165 one. has the price gone up or down lately? whats the price history',
  'is 11100 yen a good price for the 173/165? which listing is the best deal?','SV2A 173/165 prices','price for ja 173/165'])
  assert.equal(refersToCard(questionlessQuery(n(text)),pikachuAr),true,text);
 for(const text of ['price history?','price of the other one','which one is cheaper? price?','price for pikachu','price for pikachu SV2A 025/165',
  'price history for charizard ex SV03.5 199/165','price for SV2A 173/165 holo','prices for 172/165'])
  assert.equal(refersToCard(questionlessQuery(n(text)),pikachuAr),false,text);
 assert.equal(refersToCard('173/165',null),false,'no card on screen');
 assert.equal(refersToCard('173/165',{...pikachuAr,collector_number:''}),false);
});

test('price history questions are recognised by explicit phrases only',()=>{
 for(const text of ['price history for pikachu','has it gone up?','price trend over time','did the price go down','is it trending'])
  assert.equal(asksPriceHistory(text),true,text);
 for(const text of ['price for pikachu SV2A 173/165','which listing is the best deal?','recently listed pikachu','sold recently','find PSA 10 listings'])
  assert.equal(asksPriceHistory(text),false,text);
 assert.match(PRICE_HISTORY_NOTE,/doesn't keep its own price history/);assert.match(PRICE_HISTORY_NOTE,/Recent sales/);
});
