'use strict';
const {ja: japaneseSpecies, dex: englishSpecies}=require('./pokeinvestNames.cjs');
const {japaneseName,SET_NAMES}=require('./pokeinvestMatch.cjs');
const {wordingCautions}=require('./likelyMatch.cjs');
const {englishMarketCoordinates}=require('./commerceChat.cjs');
const {gradeClaim,nonCardMerchandise}=require('./shopifyCatalog.cjs');

// This rendering is checked against the catalog's reviewed release-name record in tests.
const releaseNames={...SET_NAMES,'ja:SV4A':'Shiny Treasure ex'};
const normalized=value=>typeof value==='string'?value.normalize('NFKC').trim():'';
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const stripPadding=digits=>digits.replace(/^0+(?=\d)/u,'');
const numberKey=value=>normalized(value).toUpperCase().replace(/\s+/g,'').replace(/\d+/g,stripPadding);
const setKey=value=>normalized(value).toUpperCase().replace(/\d+/g,stripPadding);
const coordinatePart='[a-z0-9]{1,16}(?:-[a-z0-9]{1,10})?';
const coordinate='(?:'+coordinatePart+'|[!?])\\s*\\/\\s*'+coordinatePart;
const numbers=new RegExp('(?<![a-z0-9/-])('+coordinate+')(?![a-z0-9/-])','giu');
const markedNumbers=new RegExp('(?:#|\\bno\\.?\\s+)\\s*('+coordinatePart+')(?![a-z0-9/-])','giu');
const setCodes=/(?<![a-z0-9])(?:SV|SM|SWSH|XY|CP|BW|DP|PCG|BASE|ME|M|S|E)\d{1,2}(?:\.\d{1,2})?[a-z]?(?![a-z0-9])/giu;
const languages={
 ja:/\b(?:Japanese|JPN|JP|JA)\b|日本語|日(?:本)?版|日文/iu,
 en:/\b(?:English|ENG|EN)\b|英語|英文|英版/iu,
 other:/\b(?:Chinese|CHS|CHT|Korean|KOR|KR|French|FRA|FR|German|GER|DE|Italian|ITA|Spanish|ESP|Portuguese|POR|Thai|Indonesian)\b|中文|韓[国國]語|韩文|韓文|简中|繁中/iu
};
const disallowed=new Set(['not the card itself','not an original card','more than one card or a choice of cards']);
const finishes=[
 [/master[\s-]*ball|マスターボール|マスボ(?=ミラー|柄)/iu,'masterball'],[/pok[ée][\s-]*ball|モンスターボール|モンボ(?=ミラー|柄)/iu,'pokeball'],
 [/\breverse(?:[ -]+(?:holo|foil))?\b|リバースホロ|ミラー/iu,'reverse'],
 [/\b(?:non[ -]?holo(?:graphic)?|non[ -]?foil)\b|ノンホロ/iu,'normal'],
 [/\b(?:(?:1st|first)[ -]edition|1ed)\b|初版/iu,'1st_edition'],[/\bunlimited\b/iu,'unlimited'],
 [/\bshadowless\b/iu,'shadowless'],[/\bcosmos? holo\b/iu,'cosmos'],[/\bstamped\b/iu,'stamp'],
];
const speciesNames=new Map([...Object.entries(japaneseSpecies),...Object.values(englishSpecies).map(name=>[name,name])].map(([name,canonical])=>[normalized(name).toLowerCase(),canonical]));
const speciesWords=[...speciesNames.keys()].sort((a,b)=>b.length-a.length);
const speciesPattern=new RegExp('(?<![a-z0-9\\p{Script=Katakana}ー])(?:'+speciesWords.map(escape).join('|')+')(?![a-z0-9\\p{Script=Katakana}ー])','giu');
const subjects=value=>new Set([...value.matchAll(speciesPattern)].map(hit=>speciesNames.get(hit[0].toLowerCase())));
function mentions(text,word){
 if(!word)return false;
 const pattern=escape(word).replace(/\s+/g,'\\s+');
 return new RegExp('(?<![a-z0-9\\p{Script=Katakana}ー])'+pattern+'(?![a-z0-9\\p{Script=Katakana}ー])','iu').test(text);
}
function printingSearch(card,grade=''){
 const name=normalized(card?.name),code=normalized(card?.set_code),number=normalized(card?.collector_number);
 if(!name||!code||!number||!['ja','en'].includes(card?.language))return null;
 const translation=card.language==='ja'?japaneseName(name)?.name:null;
 const alias=normalized(releaseNames[card.language+':'+code.toUpperCase()]).replace(/^Japanese\s+/i,'');
 const language=card.language==='ja'?'Japanese':'English';
 const wantedGrade=/^(?:10|[1-9](?:\.5)?)$/.test(grade)?grade:'';
 const finish=normalized(card.card_id).split(':')[3]||'';
 const english=card.language==='en'?englishMarketCoordinates(card):null;
 const edition=finish.endsWith('_1st_edition')?'1st Edition':finish.endsWith('_unlimited')?'Unlimited':'';
 const mirror=finish==='reverse_masterball'?'Master Ball Mirror':finish==='reverse_pokeball'?'Poké Ball Mirror':'';
 const query=[translation||name,english?.number||number,alias||english?.release||code,edition,mirror,language,wantedGrade&&'PSA '+wantedGrade].filter(Boolean).join(' ');
 if(query.length>120)return null;
 return {query,names:[...new Set([name,translation].filter(Boolean))],language:card.language,number:numberKey(number),code:setKey(code),
  setNames:[...new Set([normalized(card.set_name),alias].filter(Boolean))],finish,
  rarity:normalized(card.rarity),grade:wantedGrade};
}
// Japanese rarity codes, from the catalog's code or its English name for the rarity. "Ultra Rare" is the English name
// of the Japanese SR tier; "Mega Hyper Rare" is a gold card (UR) whatever the era.
const RARITY_NAMES=[[/^special (?:illustration|art) rare$/,'SAR'],[/^(?:illustration|art) rare$/,'AR'],[/^(?:super|ultra) rare$/,'SR'],
 [/^double rare$/,'RR'],[/^(?:mega )?hyper rare$/,'UR']];
function rarityCode(value){
 const text=normalized(value);
 if(/^(?:S|AR|SAR|SR|RR|RRR|HR|UR|SSR)$/.test(text.toUpperCase()))return text.toUpperCase();
 const hit=RARITY_NAMES.find(([pattern])=>pattern.test(text.toLowerCase()));
 return hit?hit[1]:null;
}
// Rarity words a seller writes, and the codes each can mean. "Ultra Rare" and "Secret Rare" mean different tiers
// across languages and eras, so they are not read.
const RARITY_WORDS=[[/\bspecial\s+(?:illustration|art)\s+rare\b/iu,['SAR']],[/(?<!special\s)\b(?:illustration|art)\s+rare\b/iu,['AR']],
 [/\bhyper\s+rare\b/iu,['UR','HR']],[/\bdouble\s+rare\b/iu,['RR']],[/\bsuper\s+rare\b/iu,['SR']]];
function matchesPrinting(target,title){
 const text=normalized(title);
 if(!target||!text||text.length>2000||languages.other.test(text)||languages[target.language==='ja'?'en':'ja'].test(text))return false;
 if(/\b(?:not|non|except|excluding)\s+(?:Japanese|JPN|English|ENG)\b|日本語ではない|非日文|非英文/iu.test(text))return false;
 const namedTerms=[...target.names,...target.setNames,target.code].map(escape);
 const identityTerms=[...namedTerms,coordinate].join('|');
 if(new RegExp('\\b(?:not|except|excluding|without|unlike|instead of)\\s+(?:from\\s+)?(?:(?:the|a|an)\\s+)?#?(?:'+identityTerms+')(?![a-z0-9])','iu').test(text))return false;
 if(new RegExp('(?:'+identityTerms+')\\s*(?:では(?:ありません|ない|なく|無い)|じゃない)','iu').test(text))return false;
 if(nonCardMerchandise(text,target.names[0])||wordingCautions(text,target.names[0]).some(reason=>disallowed.has(reason)))return false;
 // Prefixes in collector numbers such as SV49/SV94 are not release codes.
 const releaseText=text.replace(numbers,' ').replace(markedNumbers,' ');
 const seenSets=[...releaseText.matchAll(setCodes)].map(hit=>setKey(hit[0]));
 if(seenSets.some(code=>code!==target.code))return false;
 const hasSet=seenSets.includes(target.code)||mentions(text,target.code)||target.setNames.some(name=>mentions(text,name));
 if(!hasSet)return false;
 if(Object.entries(releaseNames).some(([key,name])=>{
  const known=name.replace(/^Japanese\s+/i,'');
  return setKey(key.split(':')[1])!==target.code&&!target.setNames.some(value=>value.toLowerCase().includes(known.toLowerCase()))&&mentions(text,known);
 }))return false;
 const evidence=text.replace(/\b(?:PSA|BGS|CGC|ARS)\s*\d+(?:\.5)?\s*\/\s*10\b|\b(?:cert(?:ificate)?|serial|pok[ée]dex)\s*(?:no\.?|number|#)?\s*[a-z\d]+(?:\s*\/\s*[a-z\d]+)?/giu,' ');
 // NM/Mint and English/Japanese are not printed coordinates. Catalog numbers
 // may have letters on either side, e.g. DAR/103, XY150A/000211 or 001/S-P.
 const claims=[...evidence.matchAll(numbers)].map(hit=>numberKey(hit[1])).filter(claim=>/\d/u.test(claim)||claim===target.number);
 const marked=[...evidence.matchAll(markedNumbers)].map(hit=>numberKey(hit[1]));
 if(target.number.includes('/')){
  if(!claims.length||claims.some(number=>number!==target.number)||marked.some(number=>number!==target.number.split('/')[0]))return false;
 }else{
  if(claims.length||!marked.length||marked.some(number=>number!==target.number))return false;
 }
 if(!target.names.some(name=>mentions(text,name)))return false;
 if(target.names.some(name=>new RegExp('(?:\\b(?:alolan|galarian|hisuian|paldean|dark|light|mega|radiant|flying|surfing|detective)\\s+|[\\p{L}]+[’\']s\\s+|の)'+escape(name)+'(?![a-z])','iu').test(text)))return false;
 const expected=subjects(target.names.join(' ')),found=subjects(text);
 if([...found].some(name=>!expected.has(name)))return false;
 const mechanic=/\b(?:ex|gx|vmax|vstar|v)\s*$/iu;
 if(!target.names.some(name=>mechanic.test(name)) && target.names.some(name=>
  new RegExp(escape(name)+'[ -]*(?:ex|gx|vmax|vstar|v)(?![a-z])','iu').test(text)))return false;
 // Team Rocket's plain catalog entry has no edition claim. Retain a seller's
 // explicit edition as a candidate here; an explicit target edition still rejects the other edition.
 const unspecifiedEdition=target.language==='en'&&target.code==='BASE5'&&['normal','holo'].includes(target.finish);
 const editionClaims=finishes.slice(4,6).filter(([pattern])=>pattern.test(text));
 if(editionClaims.length>1)return false;
 for(const [pattern,finish] of finishes){
  if(unspecifiedEdition&&['1st_edition','unlimited'].includes(finish))continue;
  if(pattern.test(text)&&!target.finish.includes(finish))return false;
 }
 if(target.finish.startsWith('normal')&&/\b(?:holo(?:graphic)?|foil)\b/iu.test(text)&&!finishes[3][0].test(text))return false;
 const rarity=target.language==='ja'?rarityCode(target.rarity):null;
 if(rarity){
  const rarities=[...text.matchAll(/\b(AR|SAR|SR|RR|RRR|HR|UR|SSR)\b/g)].map(hit=>[hit[1]]);
  // Walkthrough 4 (2026-12-09): "Mew ex Hyper Rare … 205/165" was the gold 208/165, and the catalog names 205/165's
  // rarity in words, so the code check above never ran. Rarity words in a title count as their codes.
  for(const [pattern,codes] of RARITY_WORDS)if(pattern.test(text))rarities.push(codes);
  if(rarities.some(codes=>!codes.includes(rarity)))return false;
 }
 if(target.grade){
  const grade=gradeClaim(text.replace(/\bPSA[ -]+(?:graded[ -]+)?(?:gem[ -]?(?:mint|mt)|mint)[ -]+/giu,'PSA '));
  if(grade.company!=='PSA'||grade.value!==target.grade||grade.review_required)return false;
 }
 return true;
}
module.exports={printingSearch,matchesPrinting};
