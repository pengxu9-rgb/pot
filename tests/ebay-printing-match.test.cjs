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
