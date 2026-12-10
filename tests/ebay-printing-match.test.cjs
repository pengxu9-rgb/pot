'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {printingSearch,matchesPrinting}=require('../src/lib/pokemon/ebayPrintingMatch.cjs');
const aliases=require('../commerce-backend/pokemon_index/collector-release-name-aliases-v1.json');
const card={name:'ピカチュウ',language:'ja',set_code:'SV4A',collector_number:'236/190',card_id:'ja:SV4A:236/190:holo',set_name:'シャイニートレジャーex',rarity:'S'};
const target=printingSearch(card);
test('catalog aliases build a single US marketplace query and do not weaken the required subject or printed number',()=>{
 const alias=aliases.records.find(r=>r.language==='ja'&&r.set_code==='SV4A').alias;
 assert.equal(target.query,'Pikachu 236/190 '+alias+' Japanese');
 for(const title of ['Pikachu 236/190 Shiny Treasure ex Japanese','Pokémon Pikachu S [SV4a 236/190] Japanese',
  'ピカチュウ ＳＶ４ａ ＃０２３６／０１９０ 日本語','Pikachu Shiny Treasure ex #0236 / 0190 not graded',
  'Pikachu #236 SV4a 236/190 PSA Cert #99999999 Japanese'])assert.equal(matchesPrinting(target,title),true,title);
 for(const title of ['Pikachu M6a 036/103 Japanese','Pikachu SV4A 036/103','Pikachu Shiny Treasure ex 236/190 & 036/103',
  'Pikachu SV4a 236/190 #036','Pikachu M6a 236/190 Japanese','Pikachu SV4a M6a 236/190','Pikachu 236/190 Shiny Treasure ex Evolving Skies',
  'Pikachu SV4a Japanese #236','SV4a 236/190 Japanese','Pikachu Japanese 236/190','Pikachu SV4a cert #236/190',
  'Pikachu SV4a 236/190 English','Pikachu SV4a 236/190 Japanese/Korean','Pikachu Shiny Treasure ex 236/190 Not Japanese',
  'Pikachu 236/190 SV4a PSA 10 case only','Pikachu SV4a 236/190 booster pack','Pikachu SV4a 236/190 two-card lot',
  'Charizard SV4a 236/190','Pikachu and Charizard SV4a 236/190','Pikachu VMAX SV4a 236/190','Surfing Pikachu SV4a 236/190',
  "Ash’s Pikachu SV4a 236/190",'Mewtwo SV4a 236/190','Pikachu SV4a 236/190 Master Ball mirror','Pikachu Sv4a 236/190 Non-Holo',
  'Pikachu SV4a 236/190 1st Edition','Pikachu SV4a 236/190 SAR','Not the 236/190 Pikachu from Shiny Treasure ex Japanese',
  'Pikachu Shiny Treasure ex 236/190 Japanese NOT 236/190','Pikachu 236/190 not Shiny Treasure ex Japanese',
  'ピカチュウ SV4a 236/190 ではありません 日本語'])assert.equal(matchesPrinting(target,title),false,title);
});
test('requested grade, editions, species prefixes and numbers without denominators need their own evidence',()=>{
 const grade=printingSearch(card,'10');
 for(const title of ['Pikachu SV4a 236/190 PSA 10','Pikachu SV4a 236/190 PSA GEM MINT 10'])assert.ok(matchesPrinting(grade,title));
 for(const title of ['Pikachu SV4a 236/190','Pikachu SV4a 236/190 PSA 9','Pikachu SV4a 236/190 PSA 10 candidate',
  'Pikachu SV4a 236/190 BGS 10'])assert.equal(matchesPrinting(grade,title),false);
 const mew=printingSearch({...card,name:'ミュウ',collector_number:'P001',card_id:'ja:SV4A:P001:normal'});
 assert.ok(matchesPrinting(mew,'Japanese Mew SV4a #P001'));
 for(const title of ['Mewtwo SV4a #P001','Mew SV4a P001','Mew SV4a #P001/2','Mew SV4a #P001 #P002','Mew SV4a #P001 holo'])assert.equal(matchesPrinting(mew,title),false,title);
});
test('printed promo numbers preserve their alphabetic series denominators',()=>{
 for(const [language,set,number] of [['ja','S-P','001/S-P'],['ja','SV-P','024/SV-P'],['en','MEP','001/mep'],
  ['en','TEST','CC001/00025'],['en','TEST','XY150A/000211'],['en','TEST','DAR/103'],['en','SMA','SV49/SV94'],['en','EXU','!/028'],['en','EXU','?/028']]){
  const promo=printingSearch({name:language==='ja'?'ピカチュウ':'Pikachu',language,set_code:set,collector_number:number,card_id:[language,set,number,'normal'].join(':')});
  const title='Pikachu '+set+' '+number+' '+(language==='ja'?'Japanese':'English');
  assert.ok(matchesPrinting(promo,title),title);
  for(const other of ['036/103','001/XYZ','001/S-PX','002/'+set])assert.equal(matchesPrinting(promo,title+' '+other),false,other);
 }
});

test('Dark Charizard uses the marketed release name and the printed number, including unpadded auction titles',()=>{
 const card={language:'en', name:'Dark Charizard', set_name:'Team Rocket', set_code:'BASE5', collector_number:'021/082', card_id:'en:BASE5:021/082:normal'};
 const target=printingSearch(card);
 assert.equal(target.query,'Dark Charizard 21/82 Team Rocket English');
 for(const title of ['Dark Charizard 21/82 Team Rocket Unlimited Non-Holo Pokémon TCG','Dark Charizard 021/082 Team Rocket English']){
  // A seller's unlimited claim remains evidence on the offer; the catalog's
  // unspecified-edition card never asserts that it is the selected edition.
  assert.equal(matchesPrinting(target,title),true);
 }
 assert.equal(matchesPrinting(target,'Dark Charizard 4/82 Holo Team Rocket (English)'),false);
 assert.equal(matchesPrinting(target,'Dark Charizard Team Rocket 21/82 Holo'),false);
 assert.equal(matchesPrinting(target,'Dark Charizard Team Rocket 21/82 Japanese'),false);
 assert.equal(matchesPrinting(target,'Dark Charizard Team Rocket 21/82 Unlimited 1st Edition'),false);
 const limited=printingSearch({...card,card_id:card.card_id+'_1st_edition'});
 assert.match(limited.query,/Team Rocket 1st Edition English$/);
 assert.ok(matchesPrinting(limited,'Dark Charizard Team Rocket Non Holo 21/82 1st Edition English'));
 assert.equal(matchesPrinting(limited,'Dark Charizard Team Rocket 21/82 Unlimited English'),false);
});

test('explicit ball-pattern searches and Japanese seller shorthand distinguish the 025/165 mirrors',()=>{
 const card={language:'ja',name:'ピカチュウ',set_code:'SV2A',collector_number:'025/165'};
 const master=printingSearch({...card,card_id:'ja:SV2A:025/165:reverse_masterball'});
 const poke=printingSearch({...card,card_id:'ja:SV2A:025/165:reverse_pokeball'});
 assert.match(master.query,/Master Ball Mirror/);
 assert.match(poke.query,/Poké Ball Mirror/);
 for(const [title,wanted] of [
  ['ピカチュウ 025/165 C SV2a モンボミラー',poke],
  ['ピカチュウ 025/165 C SV2a マスボミラー',master],
 ]) {
   assert.ok(matchesPrinting(wanted,title));
   assert.equal(matchesPrinting(wanted===master?poke:master,title),false);
 }
 // Generic mirror titles are still eligible as coordinate candidates. The
 // results panel labels their finish unverified instead of calling them exact.
 assert.ok(matchesPrinting(master,'Pikachu 025/165 SV2a Reverse Holo Japanese'));
});

// Walkthrough 4 (2026-12-09): the catalog names Mew ex 205/165's rarity in words ("Special illustration rare"), so a
// title "Mew ex Hyper Rare … 205/165" (a gold 208/165 in the photo) was kept and set the low end of the eBay range.
test('rarity words in a title must agree with the catalog rarity, given as a code or in words', () => {
  const {printingSearch: search, matchesPrinting: matches} = require('../src/lib/pokemon/ebayPrintingMatch.cjs');
  const mew = rarity => search({name: 'ミュウex', language: 'ja', set_code: 'SV2A', collector_number: '205/165', set_name: 'ポケモンカード151',
    card_id: 'ja:SV2A:205/165:holo', rarity}, '10');
  for (const rarity of ['Special illustration rare', 'SAR']) {
    const t = mew(rarity);
    assert.equal(matches(t, 'Pokemon TCG 2023 Mew ex Hyper Rare Holo PSA 10 Scarlet & Violet 151 205/165 Japanese'), false, rarity + ': hyper rare');
    assert.equal(matches(t, 'Mew ex 205/165 Japanese 151 SV2a Illustration Rare PSA 10'), false, rarity + ': illustration rare');
    assert.equal(matches(t, 'Full-Art Mew ex sv2a Pokemon 151 SAR Special Art Rare Japanese 205/165 PSA 10'), true, rarity + ': SAR words');
    assert.equal(matches(t, '2023 Pokemon SV2a 151 Mew ex Special Illustration Rare Holo JP PSA 10 205/165'), true, rarity + ': SIR words');
    assert.equal(matches(t, 'Pokemon Mew ex 205/165 Japanese 151 SV2a PSA 10'), true, rarity + ': no rarity named');
  }
  // A gold target accepts "Hyper Rare" and refuses "Special Art Rare".
  const gold = search({name: 'ミュウex', language: 'ja', set_code: 'SV2A', collector_number: '208/165', set_name: 'ポケモンカード151',
    card_id: 'ja:SV2A:208/165:holo', rarity: 'Mega Hyper Rare'}, '10');
  assert.equal(matches(gold, 'Mew ex Hyper Rare Gold 208/165 SV2a Japanese PSA 10'), true);
  assert.equal(matches(gold, 'Mew ex Special Art Rare 208/165 SV2a Japanese PSA 10'), false);
  // A Japanese card stored as the code HR accepts "Hyper Rare" too: the words mean UR or HR.
  assert.equal(matches(mew('HR'), 'Mew ex Hyper Rare 205/165 SV2a Japanese PSA 10'), true);
  assert.equal(matches(mew('HR'), 'Mew ex SAR 205/165 SV2a Japanese PSA 10'), false);
  // A rarity the catalog doesn't name in a known way checks nothing, as before.
  assert.equal(matches(mew('Promo'), 'Mew ex Hyper Rare 205/165 SV2a Japanese PSA 10'), true);
});
