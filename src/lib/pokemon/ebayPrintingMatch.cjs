'use strict';
const {ja: japaneseSpecies, dex: englishSpecies}=require('./pokeinvestNames.cjs');
const {japaneseName}=require('./pokeinvestMatch.cjs');
const {wordingCautions}=require('./likelyMatch.cjs');
const {englishMarketCoordinates}=require('./commerceChat.cjs');
const {nonCardMerchandise}=require('./shopifyCatalog.cjs');
const {japaneseCode}=require('./rarityTiers.cjs');
const {titleText:normalized,numberKey,setKey,mentions,COORDINATE:coordinate,RELEASE_NAMES:releaseNames,readTitle,setNames,compareTitle}=require('./titleClaims.cjs');

// The title is read in titleClaims.cjs, the same reader Shopify rows use; this file decides which reads keep an eBay
// listing in a printing search.
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const disallowed=new Set(['not the card itself','not an original card','more than one card or a choice of cards']);
const speciesNames=new Map([...Object.entries(japaneseSpecies),...Object.values(englishSpecies).map(name=>[name,name])].map(([name,canonical])=>[normalized(name).toLowerCase(),canonical]));
const speciesWords=[...speciesNames.keys()].sort((a,b)=>b.length-a.length);
const speciesPattern=new RegExp('(?<![a-z0-9\\p{Script=Katakana}ー])(?:'+speciesWords.map(escape).join('|')+')(?![a-z0-9\\p{Script=Katakana}ー])','giu');
const subjects=value=>new Set([...value.matchAll(speciesPattern)].map(hit=>speciesNames.get(hit[0].toLowerCase())));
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
  setNames:setNames(card),finish,
  rarity:normalized(card.rarity),grade:wantedGrade};
}
// Whether something a title says rules this printing out: another set, number, finish or language, another Pokémon,
// more than one card, or not a card at all. target.pokemon: who the card's name names, where the caller has read it (a
// Japanese name with its type written on, ミュウツーex, isn't read here).
function refusesPrinting(target,title,read=readTitle(title)){
 const text=read.text,fields=printingFields(target,read);
 // Every printing field the title names must be this printing's.
 if(['language','set_code','collector_number','finish','edition','rarity'].some(field=>['conflict','negated'].includes(fields[field].status)))return true;
 const namedTerms=[...target.names,...target.setNames,target.code].map(escape);
 const identityTerms=[...namedTerms,coordinate].join('|');
 if(new RegExp('\\b(?:not|except|excluding|without|unlike|instead of)\\s+(?:from\\s+)?(?:(?:the|a|an)\\s+)?#?(?:'+identityTerms+')(?![a-z0-9])','iu').test(text))return true;
 if(new RegExp('(?:'+identityTerms+')\\s*(?:では(?:ありません|ない|なく|無い)|じゃない)','iu').test(text))return true;
 if(nonCardMerchandise(text,target.names[0])||wordingCautions(text,target.names[0]).some(reason=>disallowed.has(reason)))return true;
 if(target.names.some(name=>new RegExp('(?:\\b(?:alolan|galarian|hisuian|paldean|dark|light|mega|radiant|flying|surfing|detective)\\s+|[\\p{L}]+[’\']s\\s+|の)'+escape(name)+'(?![a-z])','iu').test(text)))return true;
 const expected=new Set([...subjects(target.names.join(' ')),...(target.pokemon||[])]),found=subjects(text);
 if([...found].some(name=>!expected.has(name)))return true;
 const mechanic=/\b(?:ex|gx|vmax|vstar|v)\s*$/iu;
 if(!target.names.some(name=>mechanic.test(name)) && target.names.some(name=>
  new RegExp(escape(name)+'[ -]*(?:ex|gx|vmax|vstar|v)(?![a-z])','iu').test(text)))return true;
 return false;
}
const printingFields=(target,read)=>compareTitle(read,{language:target.language,code:target.code,number:target.number,finish:target.finish,setNames:target.setNames,
 rarity:target.language==='ja'?japaneseCode(target.rarity):null});
function matchesPrinting(target,title){
 if(!target||!normalized(title)||normalized(title).length>2000)return false;
 const read=readTitle(title),fields=printingFields(target,read);
 // The set and one number, this one, must be named, and the card's name.
 if(fields.set_code.status!=='match'||fields.collector_number.status!=='match'||!target.names.some(name=>mentions(read.text,name)))return false;
 if(refusesPrinting(target,title,read))return false;
 if(target.grade){
  const grade=read.grade;
  if(grade.company!=='PSA'||grade.value!==target.grade||grade.review_required)return false;
 }
 return true;
}
module.exports={printingSearch,matchesPrinting,refusesPrinting};
