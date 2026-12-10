'use strict';
// One reader for what a seller's title says about a printing. Shopify rows (shopifyCatalog.cjs) and the eBay printing
// filter (ebayPrintingMatch.cjs) used to read titles their own ways, and on the same 68 walkthrough titles they
// disagreed on 28 (2026-12-10): Shopify missed a second set ("SV4a M6a"), any set outside SV/S/XY/CP ("SWSH11"), a
// "#036" beside "236/190", Korean or Chinese, a "Master Ball mirror" or "Reverse Holo", and read "PSA GEM MINT 10" as
// no grade; eBay missed "Pokemon Card 151" because the catalog spells it "Pokémon". Both now read titles here, and
// what each does with a field (a Shopify row is set aside, an eBay listing is left out of the search) stays with them.
const {SET_NAMES}=require('./pokeinvestMatch.cjs');
const {japaneseCode,titleRarities}=require('./rarityTiers.cjs');

// The catalog's reviewed release names, as sellers write them ("Shiny Treasure ex", not "Japanese Shiny Treasure ex").
const RELEASE_NAMES={...SET_NAMES,'ja:SV4A':'Shiny Treasure ex'};
// NFKC, and Latin accents dropped ("Pokémon" reads as "Pokemon"). Only marks on a Latin letter go: a katakana sound
// mark is a different letter.
const titleText=value=>typeof value==='string'?value.normalize('NFD').replace(/([A-Za-z])[\u0300-\u036f]+/g,'$1').normalize('NFKC').trim():'';
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const stripPadding=digits=>digits.replace(/^0+(?=\d)/u,'');
const numberKey=value=>titleText(value).toUpperCase().replace(/\s+/g,'').replace(/\d+/g,stripPadding);
const setKey=value=>titleText(value).toUpperCase().replace(/\d+/g,stripPadding);
const coordinatePart='[a-z0-9]{1,16}(?:-[a-z0-9]{1,10})?';
const COORDINATE='(?:'+coordinatePart+'|[!?])\\s*\\/\\s*'+coordinatePart;
const NUMBERS=new RegExp('(?<![a-z0-9/-])('+COORDINATE+')(?![a-z0-9/-])','giu');
const MARKED_NUMBERS=new RegExp('(?:#|\\bno\\.?\\s+)\\s*('+coordinatePart+')(?![a-z0-9/-])','giu');
const SET_CODES=/(?<![a-z0-9])(?:SV|SM|SWSH|XY|CP|BW|DP|PCG|BASE|ME|M|S|E)\d{1,2}(?:\.\d{1,2})?[a-z]?(?![a-z0-9])/giu;
// A Sword & Shield Black Star promo number ("SWSH203") is the promo set (catalog SWSHP) when no other set is named.
const PROMO=/\bSWSH\s?-?[0-9]{3}\b/i;
// Language words, by the code the identity record uses. "zh" (Chinese, script unsaid), "th" and "id" have no code
// there: they still say the title is not the language asked for.
const LANGUAGES=[
 ['ja',/\b(?:Japanese|JPN|JP|JA)\b|日本語|日(?:本)?版|日文/iu],
 ['en',/\b(?:English|ENG|EN)\b|英語|英文|英版/iu],
 ['ko',/\b(?:Korean|KOR|KR)\b|韓[国國]語|韩文|韓文/iu],
 ['zh-Hans',/\bCHS\b|简中/iu],
 ['zh-Hant',/\bCHT\b|繁中/iu],
 ['zh',/\bChinese\b|中文/iu],
 ['fr',/\b(?:French|FRA|FR)\b/iu],
 ['de',/\b(?:German|GER|DE)\b/iu],
 ['it',/\b(?:Italian|ITA)\b/iu],
 ['es',/\b(?:Spanish|ESP)\b/iu],
 ['pt',/\b(?:Portuguese|POR)\b/iu],
 ['th',/\bThai\b/iu],
 ['id',/\bIndonesian\b/iu],
];
const LANGUAGE_NEGATED=/\b(?:not|no|non|except|excluding|without)\s+(?:Japanese|JPN|JP|English|ENG)\b|非日文|不是日文|日本語ではない|非英文/iu;
const COORDINATE_NEGATED=/\b(?:not|except|excluding|without)\s+(?:SV\d|S\d|XY\d|CP\d|[0-9]+\/)/i;
// Finish and edition words. The first six are what eBay always compared; the order is kept.
const FINISHES=[
 [/master[\s-]*ball|マスターボール|マスボ(?=ミラー|柄)/iu,'masterball'],[/pok[ée][\s-]*ball|モンスターボール|モンボ(?=ミラー|柄)/iu,'pokeball'],
 [/\breverse(?:[ -]+(?:holo|foil))?\b|リバースホロ|ミラー/iu,'reverse'],
 [/\b(?:non[ -]?holo(?:graphic)?|non[ -]?foil)\b|ノンホロ/iu,'normal'],
 [/\b(?:(?:1st|first)[ -]edition|1ed)\b|初版/iu,'1st_edition'],[/\bunlimited\b/iu,'unlimited'],
 [/\bshadowless\b/iu,'shadowless'],[/\bcosmos? holo\b/iu,'cosmos'],[/\bstamped\b/iu,'stamp'],
];
const EDITIONS=new Set(['1st_edition','unlimited']);
const HOLO_WORD=/\b(?:holo(?:graphic)?|foil)\b/iu;
// A grade out of ten or a grade pair ("PSA 10/10", "PSA 10 / PSA 9"), a certificate or serial number, or a Pokédex number is not a
// collector number. The full suite caught "PSA 10 / PSA 9" read as a number "10/PSA" (2026-12-10).
const NOT_A_NUMBER=/\b(?:PSA|BGS|CGC|ARS)\s*\d+(?:\.5)?\s*\/\s*(?:10|(?:PSA|BGS|CGC|ARS)\s*\d+(?:\.5)?)\b|\b(?:cert(?:ificate)?|serial|pok[ée]dex)\s*(?:no\.?|number|#)?\s*[a-z\d]+(?:\s*\/\s*[a-z\d]+)?/giu;

function mentions(text,word){
 if(!word)return false;
 const pattern=escape(titleText(word)).replace(/\s+/g,'\\s+');
 return new RegExp('(?<![a-z0-9\\p{Script=Katakana}ー])'+pattern+'(?![a-z0-9\\p{Script=Katakana}ー])','iu').test(text);
}

// The grade a title claims. "PSA GEM MINT 10", "PSA Mint 9" and "BGS Gem Mint 9.5" are the grade with its label word
// (the eBay filter and the eBay detail panel each dropped the word; the hub's eBay rows and Shopify did not).
function gradeClaim(title){
 const raw=titleText(title),s=raw.replace(/\b(PSA|BGS|CGC|ARS)[ -]+(?:graded[ -]+)?(?:gem[ -]?(?:mint|mt)|mint)[ -]+(?=\d)/giu,'$1 ');
 const found=[...s.matchAll(/\b(PSA|BGS|CGC|ARS)\s*(10|[1-9](?:\.5)?)\b(?![.\d])/gi)].map(m=>[m[1].toUpperCase(),m[2]]),unique=[...new Set(found.map(v=>v.join(':')))];
 const qualified=found.length>0&&(/\b(?:not|no|non|ungraded|raw|potential|candidate|possible|regrade|submit|submission|expected|equivalent|estimate|chance)\b|未鑑定|未鉴定|不是|非PSA|ではありません|相当/i.test(s)||/\b(?:PSA|BGS|CGC|ARS)\s*\d+(?:\.\d+)?\s*(?:\/|or\b|[-–])\s*(?:(?:PSA|BGS|CGC|ARS)\s*)?\d/i.test(s));
 const special=/\b(?:black label|pristine|perfect)\b/i.exec(raw)?.[0]?.toLowerCase()||null;
 return {company:unique.length===1&&!qualified?found[0][0]:null,value:unique.length===1&&!qualified?found[0][1]:null,kind:unique.length===1&&!qualified?"slab":"unknown",certificate_verified:false,evidence:unique.length>1||qualified?"ambiguous_seller_title_claim":unique.length?"seller_title_claim":"no_grade_claim",review_required:unique.length>1||qualified,review_reasons:[...(unique.length>1?["ambiguous_grade_claim"]:[]),...(qualified?["grade_claim_qualified"]:[])],special_label:special};
}

// A certificate number the seller wrote right after the grade ("PSA 10 105988558", "PSA 10 #105988558", "PSA 10 Cert
// 105988558"). Walkthrough 6 (2026-12-09) showed that title as "Not in the seller's text". One grade and one such
// number only; it stays a seller claim, not a checked certificate.
function titleCertificate(title){
 const s=titleText(title),grade=gradeClaim(s);
 if(grade.kind!=="slab"||grade.company!=="PSA")return null;
 const found=[...new Set([...s.matchAll(/\bPSA\s*(?:10|[1-9](?:\.5)?)\s+(?:#\s*|cert(?:ificate)?\s*(?:no\.?|number|#)?\s*)?([0-9]{8,10})\b/gi)].map(m=>m[1]))];
 return found.length===1&&[...s.matchAll(/\b[0-9]{8,10}\b/g)].length===1?found[0]:null;
}

// Everything a title says, with no card in mind.
function readTitle(title){
 const text=titleText(title);
 const releaseText=text.replace(NUMBERS,' ').replace(MARKED_NUMBERS,' ');
 const setCodes=[...new Set([...releaseText.matchAll(SET_CODES)].map(hit=>setKey(hit[0])))];
 const evidence=text.replace(NOT_A_NUMBER,' ');
 const numbers=[...new Set([...evidence.matchAll(NUMBERS)].map(hit=>numberKey(hit[1])))];
 // A marked number has a digit ("No Reserve" is no number), and a long run of digits after "#" is a certificate or
 // listing number, not the card's ("PSA 10 #105988558").
 const marked=[...new Set([...evidence.matchAll(MARKED_NUMBERS)].map(hit=>numberKey(hit[1])).filter(value=>/\d/u.test(value)&&!/^\d{6,}$/.test(value)))];
 return {
  text,
  languages:LANGUAGES.filter(([,pattern])=>pattern.test(text)).map(([code])=>code),
  languageNegated:LANGUAGE_NEGATED.test(text),
  coordinateNegated:COORDINATE_NEGATED.test(text),
  // A promo number is read with full numbers removed ("SWSH 189/203" is no promo) but "#SWSH203" kept.
  setCodes:setCodes.length?setCodes:PROMO.test(text.replace(NUMBERS,' '))?['SWSHP']:[],
  numbers,marked,
  finishes:FINISHES.filter(([pattern])=>pattern.test(text)).map(([,finish])=>finish),
  holo:HOLO_WORD.test(text)&&!FINISHES[3][0].test(text),
  rarities:titleRarities(text),
  grade:gradeClaim(text),
 };
}

// The names a title may use for the card's set: the catalog's, the reviewed release name, and for a Japanese set named
// "ポケモンカード…" ("Pokémon Card…") the same words in English. Live 2026-12-10: the catalog names Japanese 151
// "ポケモンカード151" and eBay sellers write "Pokemon Card 151".
function setNames(card){
 const code=titleText(card?.set_code),own=titleText(card?.set_name);
 const alias=titleText(RELEASE_NAMES[card?.language+':'+code.toUpperCase()]).replace(/^Japanese\s+/i,'');
 const english=/ポケモンカード/u.test(own)?own.replace(/ポケモンカード\s*/gu,'Pokemon Card ').trim():'';
 return [...new Set([own,alias,english].filter(Boolean))];
}

// The printing a title is compared with, from a catalog card.
function printingTarget(card){
 const code=titleText(card?.set_code),number=titleText(card?.collector_number);
 if(!code||!number||!['ja','en'].includes(card?.language))return null;
 return {language:card.language,code:setKey(code),number:numberKey(number),finish:titleText(card.card_id).split(':')[3]||'',
  setNames:setNames(card),
  rarity:card.language==='ja'?japaneseCode(titleText(card.rarity)):null};
}

// Per field, whether the title names the target's value ("match"), names another ("conflict", with the value it
// names), names several ("unclear"), denies a language ("negated"), or says nothing either way (null).
function compareTitle(read,target){
 const verdict=(status,claim=null)=>({status,claim});
 const out={};
 // Language: any other language named sets it apart ("Japanese/Korean" may be the Korean card).
 const others=read.languages.filter(code=>code!==target.language);
 out.language=read.languageNegated?verdict('negated'):others.length?verdict('conflict',others[0]):read.languages.includes(target.language)?verdict('match',target.language):verdict(null);
 // Set: another set code, or another release's name, sets it apart. A release name inside the target's own set
 // name ("Scarlet & Violet 151" in "Japanese Scarlet & Violet 151") is the target's.
 const otherCode=read.setCodes.find(code=>code!==target.code);
 const otherRelease=Object.entries(RELEASE_NAMES).find(([key,name])=>{
  const known=name.replace(/^Japanese\s+/i,'');
  return setKey(key.split(':')[1])!==target.code&&!target.setNames.some(value=>value.toLowerCase().includes(known.toLowerCase()))&&mentions(read.text,known);
 });
 const namesSet=read.setCodes.includes(target.code)||mentions(read.text,target.code)||target.setNames.some(name=>mentions(read.text,name));
 out.set_code=otherCode?verdict('conflict',otherCode):otherRelease?verdict('conflict',setKey(otherRelease[0].split(':')[1])):namesSet?verdict('match',target.code):verdict(null);
 // Number: every number the title names, a "#094" read as the part before the target's "/". One number that is the
 // target's matches; one that is not conflicts; two different ones are unclear ("349/190 #094", "#12 #349": Shopify
 // used to trust the full number and eBay to drop the listing). A bare "#349" for 349/190 is no claim on its own.
 const full=read.numbers.filter(claim=>/\d/u.test(claim)||claim===target.number);
 const slash=target.number.includes('/'),prefix=target.number.split('/')[0];
 const named=[...new Set([...full,...read.marked.map(claim=>slash&&claim===prefix?target.number:claim)])];
 out.collector_number=named.length>1?verdict('unclear'):named.length===0?verdict(null):named[0]!==target.number?verdict('conflict',named[0]):
  slash&&!full.length?verdict(null):verdict('match',target.number);
 // Finish and edition: a word the target's finish does not carry sets it apart, as does both editions at once.
 // Team Rocket's plain catalog entry names no edition, so a seller's edition there is no conflict.
 const unspecifiedEdition=target.language==='en'&&target.code==='BASE5'&&['normal','holo'].includes(target.finish);
 const editions=read.finishes.filter(finish=>EDITIONS.has(finish));
 const wrongFinish=read.finishes.find(finish=>!(unspecifiedEdition&&EDITIONS.has(finish))&&!target.finish.includes(finish));
 const holoOnPlain=target.finish.startsWith('normal')&&read.holo;
 out.finish=editions.length>1?verdict('conflict','both editions'):wrongFinish?verdict('conflict',wrongFinish):holoOnPlain?verdict('conflict','holo'):
  read.finishes.some(finish=>!EDITIONS.has(finish))||read.holo?verdict('match',target.finish):verdict(null);
 out.edition=editions.length===1?verdict(target.finish.includes(editions[0])?'match':unspecifiedEdition?null:'conflict',editions[0]):verdict(null);
 // Rarity (Japanese printings): rarity words count as their codes. Walkthrough 4 (2026-12-09): "Mew ex Hyper Rare
 // … 205/165" was the gold 208/165.
 // A conflict's claim is the codes of the first rarity word that rules the card out ("Hyper Rare" is UR or HR: "UR/HR").
 const otherRarity=target.rarity?read.rarities.find(codes=>!codes.includes(target.rarity)):null;
 out.rarity=target.rarity&&read.rarities.length?otherRarity?verdict('conflict',otherRarity.join('/')):verdict('match',target.rarity):verdict(null);
 return out;
}

module.exports={titleText,numberKey,setKey,mentions,COORDINATE,RELEASE_NAMES,gradeClaim,titleCertificate,readTitle,setNames,printingTarget,compareTitle};
