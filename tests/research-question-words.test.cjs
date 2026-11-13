'use strict';
// Live persona test (2026-11-13): price questions ("has the price gone up lately?", "which listing is the best deal?")
// went to the catalog search with their question words left in, and the search, which needs every word to match,
// returned no card. Question words, quoted amounts and sentence punctuation are now removed; card identity is kept.
const test=require('node:test'),assert=require('node:assert/strict');
const {catalogQuery,asksPriceHistory,commerceIntent}=require('../src/lib/pokemon/commerceChat.cjs');
const {refersToCard,PRICE_HISTORY_NOTE}=require('../src/lib/pokemon/mobileAgent.cjs');
const q=t=>catalogQuery(t.normalize('NFKC'));
const pikachuAr={card_id:'ja:SV2A:173/165:holo',collector_number:'173/165',set_code:'SV2A',language:'ja',name:'ピカチュウ'};

test('price and deal questions leave only the card for the catalog search',()=>{
 // Each left-hand message is a research request, so it reaches this query builder.
 for(const [text,expected] of [
  ['price history for pikachu SV2A 173/165 japanese','pikachu SV2A 173/165 ja'],
  ['has the price of charizard ex SV03.5 199/165 gone up lately?','charizard ex SV03.5 199/165'],
  ['is 11100 yen a good price for the 173/165? which listing is the best deal?','173/165'],
  ['whats the cheapest price for pikachu SV2A 173/165 right now','pikachu SV2A 173/165'],
  ['show me listings under ¥30,000 for pikachu SV2A 173/165','pikachu SV2A 173/165'],
  ['PSA 10 price for umbreon vmax evolving skies, is $300 fair?','umbreon vmax evolving skies'],
 ]){assert.equal(commerceIntent(text)?.kind,'research',text);assert.equal(q(text),expected,text);}
});

test('card identity survives: set codes with dots, numbers with slashes, names that contain dots or common words',()=>{
 assert.equal(q('prices for charizard ex SV03.5 199/165?'),'charizard ex SV03.5 199/165');
 assert.equal(q('listings for mr. mime'),'mr. mime');
 assert.equal(q('price for great tusk ex'),'great tusk ex');
 assert.equal(q('price for pikachu ja AR 151'),'pikachu ja AR 151','rarity words and set names are left to the catalog');
 assert.equal(q('price for gold pikachu SWSH12.5 160/159.'),'gold pikachu SWSH12.5 160/159');
});

test('a follow-up that names only the card on screen is about that card; anything more is not',()=>{
 for(const text of ['the 173/165 one. has the price gone up or down lately? whats the price history',
  'is 11100 yen a good price for the 173/165? which listing is the best deal?','price history?','SV2A 173/165 prices','price for the ja one'])
  assert.equal(refersToCard(q(text),pikachuAr),true,text);
 for(const text of ['price for pikachu SV2A 025/165','price history for charizard ex SV03.5 199/165','price for SV2A 173/165 holo','prices for 172/165'])
  assert.equal(refersToCard(q(text),pikachuAr),false,text);
 assert.equal(refersToCard('',null),false,'no card on screen');
});

test('price history questions are recognised and get a plain note',()=>{
 for(const text of ['price history for pikachu','has it gone up lately?','price trend over time','価格の推移は？','has the price gone down recently'])
  assert.equal(asksPriceHistory(text),true,text);
 for(const text of ['price for pikachu SV2A 173/165','which listing is the best deal?','find PSA 10 listings'])
  assert.equal(asksPriceHistory(text),false,text);
 assert.match(PRICE_HISTORY_NOTE,/doesn't record price history/);
});
