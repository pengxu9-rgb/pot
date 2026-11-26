'use strict';
// Chinese Pokémon names for the catalog. The catalog knows species by their English and Japanese names only, so
// "推荐一张日版耿鬼" found nothing (live persona test, 2026-11-26). The conversation service asks the catalog with each
// Chinese species name replaced by its English name; the chat keeps the shopper's own words. Names come from PokeAPI
// (pokemon-species-names-zh-v1.json, Simplified and Traditional), the same source as the English/Japanese list.
const {records}=require('./pokemon-species-names-zh-v1.json');
const NAMES=new Map();
for(const [,english,hans,hant] of records)for(const name of [hans,hant])NAMES.set(name.normalize('NFKC'),english);
// Longest first, so 月亮伊布 (Umbreon) is read before 伊布 (Eevee) and 超梦 (Mewtwo) is not split.
const ORDERED=[...NAMES.keys()].sort((a,b)=>b.length-a.length||(a<b?-1:a>b?1:0));
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const PATTERN=new RegExp(ORDERED.map(escape).join('|'),'gu');
// Species names that are also everyday words (怪力 "great strength", 月石 "moonstone", 梦幻 "dreamlike", 九尾 "nine-tailed
// fox", 波波 a nickname…). They are read as Pokémon only in a message about cards, or as the whole message.
const EVERYDAY=new Set(['怪力','腕力','豪力','月石','天蝎','天蠍','地鼠','毛球','梦幻','夢幻','雷公','炎帝','九尾','六尾','波波','嘟嘟','皮皮','蛋蛋','臭泥','拉达','拉達','咕咕','喵喵','牙牙','土王','沼王','水君','凤王','鳳王','快龙','快龍']);
const CARD_CONTEXT=/卡|宝可梦|寶可夢|神奇宝贝|神奇寶貝|精灵|精靈|psa|bgs|cgc|日版|美版|英文版|中文版|简中|繁中|评级|評級|鉴定|鑑定|(?<![a-z])(?:ex|gx|v|vmax|vstar|sar|ar|sr|ur|chr|csr)(?![a-z])|\d{1,3}\s*\/\s*\d{1,3}/iu;
// Returns the text for the catalog, and the names read ([[chinese, english]]), or the text unchanged.
function catalogNames(value){
  const text=String(value??'').normalize('NFKC');
  if(!/\p{Script=Han}/u.test(text))return {text,names:[]};
  const whole=text.replace(/[\s.,!?。，、！？]+/gu,'');
  const context=CARD_CONTEXT.test(text);
  const names=[];
  const replaced=text.replace(PATTERN,(match,offset)=>{
    if(EVERYDAY.has(match)&&!context&&whole!==match)return match;
    const english=NAMES.get(match);names.push([match,english]);
    const before=offset>0&&!/\s/u.test(text[offset-1]),after=offset+match.length<text.length&&!/\s/u.test(text[offset+match.length]);
    return (before?' ':'')+english+(after?' ':'');
  });
  return {text:replaced.replace(/\s+/g,' ').trim(),names};
}
function namesNotice(names){
  const unique=[...new Map(names.map(([zh,en])=>[zh,en])).entries()];
  return unique.length?'I searched the catalog for '+unique.map(([zh,en])=>'“'+zh+'” as '+en).join(', ')+'.':'';
}
module.exports={catalogNames,namesNotice};
