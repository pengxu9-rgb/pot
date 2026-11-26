'use strict';
// Chinese Pokémon names for the catalog. The catalog knows species by their English and Japanese names only, so
// "推荐一张日版耿鬼" found nothing (live persona test, 2026-11-26). The conversation service asks the catalog with each
// Chinese species name replaced by its English name; the chat keeps the shopper's own words. Names come from PokeAPI
// (pokemonSpeciesNamesZh.cjs, Simplified and Traditional), the same source as the English/Japanese list.
const {records}=require('./pokemonSpeciesNamesZh.cjs');
const NAMES=new Map();
// Match both the published spelling (such as 多邊獸Ｚ) and its keyboard equivalent.
// The replacement offsets still refer to the original text, including its punctuation.
for(const [,english,hans,hant] of records)for(const name of [hans,hant]){
  NAMES.set(name,english);
  NAMES.set(name.normalize('NFKC'),english);
}
// Longest first, so 月亮伊布 (Umbreon) is read before 伊布 (Eevee) and 超梦 (Mewtwo) is not split.
const ORDERED=[...NAMES.keys()].sort((a,b)=>b.length-a.length||(a<b?-1:a>b?1:0));
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const PATTERN=new RegExp(ORDERED.map(escape).join('|'),'gu');
// Species names that are also everyday words or common personal names (怪力 "great strength", 梦幻 "dreamy", 九尾
// "nine-tailed fox", 凯西 Casey, 布鲁 in 布鲁克林…). They are read as Pokémon only as the whole message, or right next to
// a card mark: a language before (日版九尾), a card suffix or grade after (梦幻ex, 梦幻 V, 九尾 PSA 10), or a number.
const EVERYDAY=new Set(['怪力','腕力','豪力','月石','天蝎','天蠍','地鼠','毛球','梦幻','夢幻','雷公','炎帝','九尾','六尾','波波','嘟嘟',
  '皮皮','蛋蛋','臭泥','拉达','拉達','咕咕','喵喵','牙牙','土王','沼王','水君','凤王','鳳王','凯西','凱西','布鲁','布魯']);
const MARK_BEFORE=/(?:日版|美版|英文版|中文版|日文版|简中|繁中|簡中|日版的|美版的)\s*$/u;
const MARK_AFTER=/^\s*(?:(?:ex|gx|v|vmax|vstar|sar|ar|sr|ur|chr|csr|psa)(?![a-z])|\d{1,3}\s*\/\s*\d{1,3})/iu;
const GRADE_BEFORE=/(?<![a-z])psa\s*(?:10(?:\.0)?|[1-9](?:\.[05])?)\s*(?:的\s*)?$/iu;
const LINK=/https?:\/\/|www\./iu;
// A match the next everyday word overlaps ("超梦幻" is 超 + 梦幻 "super dreamy", not Mewtwo): left as typed.
function overlapped(text,offset,length){
  for(const word of EVERYDAY){
    for(let start=offset+1;start<offset+length;start++)if(text.startsWith(word,start)&&start+word.length>offset+length)return true;
  }
  return false;
}
// Returns the text for the catalog and the names read ([[chinese, english]]). Text with no name, or with a link, is
// returned exactly as typed; only spaces this adds beside an inserted English name are new.
function catalogNames(value){
  const text=String(value??'');
  if(LINK.test(text)||!/\p{Script=Han}/u.test(text))return {text,names:[]};
  const whole=text.replace(/[\s.,!?。，、！？~～“”"'‘’「」…]+/gu,'');
  const names=[];
  const replaced=text.replace(PATTERN,(match,offset)=>{
    if(overlapped(text,offset,match.length))return match;
    if(EVERYDAY.has(match)&&whole!==match){
      const left=text.slice(0,offset),right=text.slice(offset+match.length);
      // In “PSA 9 梦幻” the grade qualifies the name. In “PSA 9 梦幻风格” it qualifies a style request.
      const gradedName=GRADE_BEFORE.test(left)&&/^\s*(?:[，。、！？,.!?]|$)/u.test(right);
      if(!gradedName&&!MARK_BEFORE.test(left)&&!MARK_AFTER.test(right))return match;
    }
    const english=NAMES.get(match);names.push([match,english]);
    // A space only between the inserted name and a letter or digit (日版 Gengar, Charizard ex), never beside punctuation.
    const before=offset>0&&/[\p{L}\p{N}]/u.test(text[offset-1]),after=offset+match.length<text.length&&/[\p{L}\p{N}]/u.test(text[offset+match.length]);
    return (before?' ':'')+english+(after?' ':'');
  });
  return {text:names.length?replaced:text,names};
}
// Said before the reply, also when the turn does not finish: it states how the message was read, not a search result.
function namesNotice(names){
  const unique=[...new Map(names.map(([zh,en])=>[zh,en])).entries()];
  return unique.length?'I read '+unique.map(([zh,en])=>'“'+zh+'” as '+en).join(', ')+' for the catalog.':'';
}
module.exports={catalogNames,namesNotice};
