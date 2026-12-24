"use strict";
// What a shopper's message says about one card, beside its name: number, set, language, card type and finish. Grades,
// prices and the words of the question itself are set aside, so none of them can keep a card from being found (live
// 2026-12-24: "Umbreon VMAX 215/203 Evolving Skies PSA 10" showed no card). Used by the page and by the card search.
const {questionlessQuery} = require("./commerceChat.cjs");
const {NEGATION, NOT_OTHERS} = require("./chatGrade.cjs");
const {setsNamed, codeSets} = require("./cardSets.cjs");
const {looksIn} = require("./rarityMark.cjs");
const {ja: JA_NAMES, dex: DEX_NAMES} = require("./pokeinvestNames.cjs");

// "PSA 10", "BGS 9.5", "PSA 9 or 10", "at least PSA 9", "PSA 9+", "graded 10", "near mint", "no PSA".
const GRADES = /(?:(?<![a-z])(?:at\s+least|at\s+most|above|below|over|under|between|minimum|maximum|no|not|without)\s+(?:an?\s+)?)?(?<![a-z])(?:psa|bgs|cgc|ars|pgc|sgc|tag|ace|beckett)\s*(?:(?:gem|pristine|black\s*label)\s*(?:mint|mt)?\s*)?\d{1,2}(?:\.\d)?(?!\d|\/(?!(?:10|[1-9])(?!\d)))(?:\s*(?:\+|(?:or|and|&)\s+(?:better|higher|above|up|lower|below|worse)(?![a-z])|(?:or|and|to|&|[-–~\/])\s*(?:psa\s*)?(?:10|[1-9](?:\.5)?)(?![\d./])|(?:or|and|&|\/)\s*(?=(?:psa|bgs|cgc|ars|sgc|beckett)\s*\d)))?|(?<![a-z])(?:(?:no|not|without(?:\s+an?y?)?|non-?|any|(?:forget|ignore|drop|skip|never\s?mind)(?:\s+about)?(?:\s+the)?)\s*)?(?:graded?|grading|gem\s*(?:mint|mt)|near\s*mint|mint|slab(?:s|bed)?|un-?graded|raw(?!\s+fury)|pristine|psa|bgs|cgc|sgc|beckett)(?![a-z])(?:\s+(?:at\s+|an?\s+)?(?:10|[1-9](?:\.5)?)(?![\d/]))?|鑑定(?:済み?|品)?|鉴定|评级|評級/giu;
// "a 10", "9.5": a grade with no word for it, once prices are out of the way.
const BARE_GRADE = /(?<![a-z\d])an?\s(?:10|[1-9])(?:\.5)?(?![\d./])|(?<![a-z\d./])(?:10|[1-9])\.5(?![\d/])/giu;
// Prices as shoppers write them, ranges and either side of the number: "$100-150", "95$", "around 100", "300 max".
const SIGN = String.raw`(?:(?<![a-z])(?:us|hk|ca?|au?|nz|sg?|nt|rm|s)\s?)?[$¥￥€£₩₹฿]`;
const UNIT = String.raw`(?:[$¥￥€£₩₹฿](?!\s?\d)|(?:usd|hkd|jpy|sgd|cad|aud|nzd|gbp|eur|krw|twd|cny|rmb|thb|php|myr|idr|inr|mxn|brl|chf|sek|(?:us|hk|hong\s+kong|canadian|australian|aussie|singapore|new\s+zealand|american)?\s*(?:dollars?|bucks?)|quid|pounds?|euros?|yen|yuan|won|pesos?|ringgit|baht|francs?|rupees?|grand)(?![a-z])|円|元|ドル|ユーロ|ウォン|日元|美元|美金|[港人][币幣民](?:[币幣])?|块钱?|塊錢?|刀|蚊|원)`;
const N = String.raw`\d[\d,]*(?:\.\d+)?\s?(?:k(?![a-z])|[万萬千])?`;
const TO = String.raw`\s?(?:-|–|—|~|〜|to|and|till?|or|到|至|から)\s?`;
const CAP = String.raw`(?:under|below|less than|up to|at most|no more than|not more than|max(?:imum)?(?: of)?|within|over|above|more than|at least|from|(?<!what )(?<!how )about|around|approx(?:imately)?|roughly|circa|near(?:ly)?|like|for|spend(?:ing)?|pay(?:ing)?|offer(?:ing)?|(?:budget|limit|price|range|cap|spend)(?: (?:is|of|at|around|about|up to|max|under|below|like|now))*|between)`;
const END = String.raw`(?:\s?(?:max(?:imum)?|tops|or\s(?:less|under|below|so|(?:best|nearest)\soffer)|obo|以下|以[内內]|まで|未満|左右)(?![a-z]))`;
// "no limit", "forget the budget", "any price".
const NO_LIMIT = String.raw`(?:(?<![a-z])(?:(?:no|without(?:\s+an?y?)?|forget|ignore|drop|remove|skip|never\s?mind|lift|cancel)(?:\s+about)?(?:\s+(?:the|my|that|a|any))?(?:\s+(?:price|spending|money))?\s+(?:limit|budget|cap)|any\s+(?:price|budget)|(?:limit|budget|price)\s+(?:does(?:n['’]?t|\s+not)\s+matter|is(?:n['’]?t|\s+not)\s+(?:an?\s+)?(?:issue|important|problem|concern)|is\s+no\s+(?:issue|object))|money\s+(?:is\s+)?no\s+object)(?=\s*(?:$|[,.;!?)。、，！]|(?:please|pls|now|then|any\s?more|at\s+all)(?![a-z])))|(?:不限|没有|沒有|无|無|取消|不要)(?:预算|預算|价格|價格|价钱|價錢)?(?:上限|限制|预算|預算)|不限(?:价格?|價格?)|(?:预算|預算|价格|價格)(?:不限|无所谓|無所謂|没关系|沒關係)|(?:予算|上限|価格)(?:は)?(?:なし|無し|ない|問わない|問いません|気にしない)|いくらでも(?:いい|OK|大丈夫)?)`;
const MONEY = new RegExp([
  String.raw`(?:[<>≤≥~≈]\s?|(?<![a-z])${CAP}\s?:?\s?)?${SIGN}\s?${N}(?![\d/])(?:${TO}${SIGN}?\s?${N}(?![\d/]))?(?:\s?${UNIT})?${END}?`,
  String.raw`(?:(?<![a-z])${CAP}\s?:?\s?)?(?<![\d/a-z#.])${N}(?:\s?${UNIT})?${TO}${SIGN}?\s?${N}\s?${UNIT}${END}?`,
  String.raw`(?:(?<![a-z])${CAP}\s?:?\s?)?(?<![\d/a-z#.])${N}\s?${UNIT}${END}?`,
  String.raw`(?<![a-z])${CAP}\s?:?\s?(?!(?:19|20)\d\d(?!\d))${N}(?![\d/a-z])(?:${TO}${N}(?![\d/]))?${END}?`,
  String.raw`[<>≤≥~≈]\s?${N}(?![\d/])${END}?`, String.raw`(?<![\d/a-z#.])${N}${END}`, NO_LIMIT, String.raw`(?<![a-z])(?:budget|limit)(?![a-z])`,
].map(part => `(?:${part})`).join("|"), "giu");
// What else a number in a message can be. Beside any of these a bare one is not taken for a card's number.
const PRICED = new RegExp(String.raw`${SIGN}|(?<![a-z])${UNIT}|(?<![a-z])(?:prices?|priced|budget|cheap\w*|cost\w*|spend\w*|pay\w*|offer\w*|under|below|over|above|around|between|max|tops|limit|afford\w*|less|more|deal|worth|cash|asking|each|apiece|a\spiece)(?![a-z])|多少|价|價|预算|預算|予算|値段|いくら`, "iu");
const COUNTED = /(?<![a-z\d/.])(?:\d{1,3}\s?x|x\s?\d{1,3}|1\s?card|\d{1,3}\s?(?:cop(?:y|ies)|pcs|pieces|cards|of|張|张|枚))(?![a-z\d/])|(?<!\d)(?:19|20)\d\d(?!\d)/iu;
const asksNoLimit = value => new RegExp(NO_LIMIT, "iu").test(spoken(value));
const EVERY_COUNT = new RegExp(COUNTED.source, "giu");
// A number in a set's own name ("151", "Base Set 2", "POP Series 5", "McDonald's 2021"), hidden while prices, counts and
// grades are read. With money or a limit word right beside it, or in a range, "151" is an amount.
const LIMITED = String.raw`(?<![a-z])(?:under|below|less\sthan|up\sto|at\s(?:most|least)|not?\smore\sthan|not\sover|over|above|more\sthan|max(?:imum)?(?:\sof)?|within|between|around|about|approx(?:imately)?|roughly|asking|cash|spend(?:ing)?|pay(?:ing)?|offer(?:ing)?|(?:budget|limit|price)(?:\s(?:is|of))?)`;
const SET_NUMBER = new RegExp([
  String.raw`(?<!(?:${SIGN}|[<>≤≥~≈]|${LIMITED}|\d\s?(?:[-–—~〜]|to|and|or))\s?)(?<![a-z\d#/.])151(?![a-z\d/]|\.\d)` +
    String.raw`(?!\s?(?:${UNIT}|(?:or\s(?:less|under|below|so|(?:best|nearest)\soffer)|obo)(?![a-z])|以下|以[内內]|まで|未満|左右|(?:max(?:imum)?|tops)(?![a-z])(?!\s*(?:of\s|is\s)?(?:${SIGN})?\s?\d)|to\s\d|(?:[-–—~〜]|to)\s?(?:${SIGN}\s?\d|\d[\d,]*\s?${UNIT})))`,
  String.raw`(?<=(?<![a-z])base\sset\s)2(?![\d/])`, String.raw`(?<=(?<![a-z])pop(?:\sseries)?\s)[1-9](?![\d/])`,
  String.raw`(?<=(?<![a-z])mcdonald'?s(?:\scollection)?\s)20\d\d(?!\d)|(?<!\d)20\d\d(?=\smcdonald'?s(?![a-z]))`,
].join("|"), "giu");
const hidden = text => text.replace(SET_NUMBER, all => all.replace(/\d/gu, d => String.fromCharCode(0xE000 + Number(d))));
const shown = text => text.replace(/[\uE000-\uE009]/gu, c => String(c.charCodeAt(0) - 0xE000));
// The text without what these patterns match, a set's own number kept.
const without = (text, ...patterns) => shown(patterns.reduce((rest, pattern) => rest.replace(pattern, " "), hidden(text)));
// "before 12/31" is a day, and so is "12/31" where no card has that number (cardQuestion.cjs).
const DAY = String.raw`(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])(?:\/(?:20)?\d\d)?(?![\d/])`;
const DATED = new RegExp(String.raw`(?<![a-z])(?:before|by|until|till|after|on|due|arrive\w*|arriving|deliver\w*|ship\w*|need(?:ed)?)\s(?:\w+\s)?(?<![\d/])${DAY}`, "giu"), LOOKS_DATED = new RegExp(`^${DAY}$`, "u");
const NUMBER = /(?<![a-z\d/])#?([a-z]{0,4}\d{1,3}[a-z]?)\s?\/\s?((?:[a-z]{1,4})?\d{1,3}|[a-z\d]{1,3}-p|mep)(?![a-z\d/])/giu;
const PROMO_NUMBER = /^(?:(?:tg|gg|rc)\d{1,2}|(?:swsh|sm|xy|bw|hgss|svp?)\d{3})$/iu;
const LANGUAGE = {ja: /(?<![a-z])(?:japanese|japan|jpn?|ja)(?![a-z])|日本語版?|日本版|日文版?|日版/giu, en: /(?<![a-z])(?:english|eng?)(?![a-z])|英語版?|英语版?|英文版?|英版/giu};
// Not the "EX" of the set EX10, nor the start of a Japanese word (VSTARユニバース).
const TYPE = /(?<![a-z])(v[\s-]?max+|v[\s-]?star|ex|gx|v)(?![a-z\d\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/giu;
// [as said, in a card's variant, the word to ask the catalog for: none for the plain ones]
const FINISH = [[/(?<![a-z\d])(?:1st|first)\s+ed(?:ition|\.)?(?![a-z])/giu, /1st_edition/u, "1st_edition"], [/(?<![a-z])shadowless(?![a-z])/giu, /shadowless/u, "shadowless"], [/(?<![a-z])unlimited(?![a-z])/giu, /unlimited/u, "unlimited"],
  [/(?<![a-z])master\s?ball(?![a-z])|マスターボール|大[师師]球/giu, /masterball/u, "masterball"], [/(?<![a-z])pok[eé]\s?ball(?![a-z])|モンスターボール|精[灵靈]球/giu, /pokeball/u, "pokeball"],
  [/(?<![a-z])(?:non[\s-]?holo|normal)(?![a-z])/giu, /^(?:normal|standard)/u], [/(?<![a-z])reverse(?:[\s-]holo)?(?![a-z])|ミラー/giu, /reverse/u, "reverse"],
  [/(?<![a-z])rainbow(?:\s+rare)?(?![a-z])/giu, /rainbow/u, "rainbow"], [/(?<![a-z])(?:holo(?:graphic|foil)?|foil)(?![a-z])/giu, /^holo/u]];
// Art and rarity order the cards shown (rarityMark.cjs); the catalog names them too unevenly to rule a card out.
const RARITY = /(?<![a-z])(?:(?:alt(?:ernate|ernative)?|full)[\s-]*(?:full[\s-]*)?arts?|alt(?:ernate|ernative)?|(?:special\s+)?(?:illustration|art)\s+rare|(?:secret|hyper|ultra|double|triple|super|character\s+super|character)\s+rare|sar|sir|chr|csr|ssr|rrr|rr|ar|sr|ur|hr|ir)(?![a-z])/giu;
const NOISE = new Set(("pokemon pokémon tcg card cards one ones version versions ver print prints printing printings set sets copy copies number no in to of with by any some got get there available " +
  "really also then now actually maybe please hi hello about if at my i we us or your all every sale selling sell order looks like something anything new question mean means go going").split(" "));
// Of those, the ones said of a card's number too: "card number 215", "the 215/203 one".
const CARD_WORDS = new Set("pokemon pokémon tcg card cards one ones the version versions ver print prints printing printings number no of in from set".split(" "));
const CJK_NOISE = /カード|ポケカ|卡牌|宝可梦|寶可夢|推荐|推薦|一[张張]|[这這那][张張个個]|[请請]|帮我|幫我|我想|想要|想买|想買|有没有|有沒有|欲しい|ほしい|探して(?:います|る)?|ください|教えて|ありますか|ですか|[找买買卡的呢吗嗎]|(?<=\p{L})[のをはが](?=\s|$)/gu;

const plain = value => String(value ?? "").normalize("NFKC").toLowerCase().replace(/é/gu, "e").replace(/['’]/gu, "'");
const digits = value => plain(value).replace(/\d+/gu, n => String(Number(n)));
// Cards in other languages: Pot's catalog has none.
const FOREIGN = /(?<![a-z])(?:(?:simplified|traditional)\s+)?(?:korean|chinese|mandarin|thai|indonesian|vietnamese|german|french|italian|spanish|portuguese|dutch|russian|polish)(?![a-z])|[韩韓][版国國]版?|韓国語版?|한국어?판?|한글판|中文版?|[简簡繁]中版?|(?:简|簡|繁)[体體]中?文?版?|[台臺]版|泰[文版]版?|印尼版|ドイツ語版?|フランス語版?|イタリア語版?/giu;
const spoken = value => String(value ?? "").normalize("NFKC").replace(/\s+/gu, " ").replace(NOT_OTHERS, " no raw ").replace(/\s+/gu, " ").replace(/[’‘]/gu, "'")
  .replace(/(?<![a-z])no\s(?:trades?|fakes?|prox(?:y|ies)|reprints?|returns?|rush|hurry|lowballs?|scams?)(?![a-z])/giu, " ")
  .replace(/(?<![a-z])(swsh|sm|sv|me)\s(?=\d{1,2}\.5(?!\d))/giu, "$1")
  // "V MAX" first: "MAX 215" would read as a price limit.
  .replace(/(?<![a-z])v[ -](max|star)(?![a-z])/giu, "V$1");
// The catalog has two languages, so for a search not the one is the other. Kept words stay as they were said.
const oneLanguage = text => text.replace(/(?<![a-z])(?:not?|non|isn't|except|excluding)[ -](?:the |in |an? )?(japanese|japan|jpn?|ja|english|eng?)(?![a-z])/giu, (all, name) => /^j/iu.test(name) ? " english " : " japanese ");
// An answer that puts an earlier one right: "japanese instead", "no, the second one", "actually the rainbow", "やっぱり日本語版",
// "换成日文的". Left: what it asks for now.
const CORRECTS = /^(?:(?:no+|nope|nah)(?=\s*[,.!;…—-]|\s+(?:the|i|it['’]?s|wait|sorry|actually|make|show|give|rather|instead)(?![a-z]))|(?:sorry|oops|wait|hmm+|well|actually|on\s+second\s+thoughts?|i\s+mean(?:t)?|rather(?!\s+than)|instead(?!\s+of)|make\s+(?:it|that)|(?:change|switch|go\s+back)\s+(?:(?:it|that)\s+)?to|i(?:['’]?d|\s+would)\s+rather(?:\s+(?:have|want|see|take|get|like))?|i\s+(?:would\s+)?prefer|i['’]d\s+prefer)(?![a-z])|不对|不對|错了|錯了|不(?=[,，、。\s])|算了|还是|還是|换成|換成|改成|改为|改為|やっぱり?|いや(?=[,，、。\s]|やっぱ)|違う|違います|ごめん(?:なさい)?|すみません|じゃあ)[\s,，、.。!！;…—-]*/iu;
const INSTEAD = /[\s,]*(?<![a-z])(?:instead|rather|after\s+all)[\s.!]*$/iu;
const ASKS_FOR = /^(?:(?:give\s+me|show\s+me|let['’]?s\s+(?:see|do|take|go\s+(?:with|for)))(?![a-z])|我?想?要(?:的是)?)\s*/iu;
const CORRECTED = /[\s,，]*(?:(?<![a-z])(?:instead|rather|after\s+all|then|please|pls)(?![a-z])|(?:に(?:変えて|変更|して|します)|で)(?:ください|お願いします)?|吧|好了)[\s.!。！]*$/iu;
const settle = (value, ...patterns) => {
  let text = String(value ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim(), before;
  do { before = text; for (const pattern of patterns) text = text.replace(pattern, "").trim(); } while (text !== before);
  return text || String(value ?? "").trim();
};
const corrected = value => settle(value, CORRECTS, INSTEAD, ASKS_FOR, CORRECTED);
// The same for a card asked for anew: "Charizard ex 199/165 instead", "no, Umbreon VMAX 215/203".
const righted = value => settle(value, CORRECTS, INSTEAD);
const putsRight = value => { const text = String(value ?? "").normalize("NFKC").trim(); return CORRECTS.test(text) || INSTEAD.test(text); };
// language: the last one named, so an answer ("the English one") replaces what was asked first. dropped: bare
// numbers beside a price, a grade, a year, a count or a sentence's other words, which may be one of those and not the card's.
function readWords(value) {
  let text = hidden(oneLanguage(spoken(righted(value)))).replace(/^ ?["“'「]?new (?:collection )?question ?[:：]?/iu, " ");
  const said = text, take = (pattern, note = () => {}) => { text = text.replace(pattern, (...match) => { note(...match); return " "; }); };
  let graded = false;
  take(GRADES, () => { graded = true; }); take(MONEY); take(BARE_GRADE, () => { graded = true; }); take(DATED);
  const priced = PRICED.test(said) || COUNTED.test(text);
  take(EVERY_COUNT); text = shown(text);
  text = text.replace(/((?<![a-z])(?:v\s?max|v\s?star|ex|gx|v))(?=\d{1,3}\/)/giu, "$1 ");
  const numbers = new Map();
  take(NUMBER, (all, n, total) => numbers.set(digits(n) + "/" + digits(total), {n, total, ...(LOOKS_DATED.test(n + "/" + total) ? {dated: true} : {})}));
  if (numbers.size > 1) for (const [key, number] of numbers) if (number.dated && numbers.size > 1) numbers.delete(key);
  // Said in a sentence ("Umbreon VMAX 95, is that fair?"), a bare number may be anything.
  const asked = words => words.match(/\p{L}+/gu)?.length || 0, before = asked(text);
  text = questionlessQuery(text);
  let sentence = asked(text) < before, chat = false;
  text = text.replace(/[()[\]{}。、！？!?,，;:：「」“”"・·•]+/gu, " ");
  const capitals = /\p{Ll}/u.test(String(value));
  let {named, rest} = setsNamed(text, {letters: numbers.size === 1 && capitals});
  if (named.length && !/\p{L}/u.test(rest.replace(TYPE, " "))) ({named, rest} = setsNamed(text));
  text = rest;
  let foreign = false; take(FOREIGN, () => { foreign = true; });
  const languages = [];
  for (const [code, pattern] of Object.entries(LANGUAGE)) take(pattern, (...match) => languages.push([match.at(-2), code]));
  take(RARITY);
  const finish = [];
  for (const [pattern, variant, wire] of FINISH) take(pattern, () => finish.push({test: text => variant.test(text), wire}));
  let type = null;
  take(TYPE, (all, name) => { type = name.toLowerCase().replace(/[\s-]/gu, "").replace(/x+$/u, "x"); });
  take(CJK_NOISE, word => { sentence ||= !/^(?:カード|ポケカ|卡牌?|宝可梦|寶可夢|[のをはが的])$/u.test(word); });
  // "SVP085", as promos are written on other sites; the card itself says SVP and 085.
  text = text.replace(/(?<![a-z\d])(svp|mep)-?(?=\d{3}(?![\d/]))/giu, "$1 ");
  const bare = [], names = [];
  let afterCode = false;
  for (const token of text.split(/\s+/u)) {
    const word = token.replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}♀♂'.]+$/gu, "").replace(/(?<=\p{L}{3})\.$/u, "");
    if (!word || NOISE.has(plain(word))) { chat ||= /\p{L}/u.test(word) && !CARD_WORDS.has(plain(word)); continue; }
    const at = /^#?(\d{1,3})$/u.exec(word)?.[1] || (PROMO_NUMBER.test(word) ? word : null), code = codeSets(word),
      // "SVP 056", "SV2a 173": a number right behind its set's code is the card's, as printed.
      marked = word.startsWith("#") || PROMO_NUMBER.test(word) || afterCode && /^(?:0\d\d?|\d{3})$/u.test(word);
    afterCode = !!code;
    if (code) named.push({words: word, sets: code});
    else if (at) { bare.push({n: at, total: null, marked}); chat ||= !marked && /[^\d.]/u.test(token); } // "150+", "@150"
    else {
      // "umbreonvmax", "mewex": the type written onto a known name.
      const joined = !isKnownName(word) && /^(.{3,}?)(vmax+|vstar|ex|gx|v)$/iu.exec(word);
      if (joined && isKnownName(joined[1])) { names.push(joined[1]); type ||= joined[2].toLowerCase().replace(/x+$/u, "x"); } else names.push(word);
    }
  }
  const doubt = priced || graded || chat || sentence && names.length > 0, dropped = bare.filter(b => doubt && !b.marked).map(b => b.n), sure = bare.filter(b => !doubt || b.marked);
  const marked = sure.filter(b => b.marked), only = sure.length === 1 ? sure[0] : marked.length === 1 ? marked[0] : null;
  return {number: numbers.size === 1 ? [...numbers.values()][0] : numbers.size ? null : only, several: numbers.size > 1 || !numbers.size && !only && sure.length > 1,
    language: languages.sort((a, b) => a[0] - b[0]).at(-1)?.[1] || null, sets: named, type, finish, names, dropped, foreign};
}
// The question for the card search: no grade, price, day or count, nor a number that may be one of those. hint: that number;
// it picks no card, but the cards that have it come first.
function searchWords(value) {
  const words = readWords(value);
  let q = without(oneLanguage(withoutGradeOrPrice(righted(value))), DATED, EVERY_COUNT);
  for (const n of words.dropped) q = q.replace(new RegExp(`(?<![\\d/#.\\p{L}])${n}(?![\\d/.\\p{L}])`, "u"), " ");
  return {q: q.replace(/\s+/gu, " ").trim(), hint: words.dropped.length === 1 && Number(words.dropped[0]) > 10 ? words.dropped[0] : null};
}

const typeOf = card => /(?<![a-z])(vmax|vstar|ex|gx|v)$/u.exec(plain(card?.name).trim())?.[1] || null;
function numberFits(card, number) {
  const [n, total = ""] = digits(card?.collector_number).split("/"), wanted = digits(number.n), all = number.total === null ? null : digits(number.total);
  const letters = /^[a-z]+/u.exec(wanted)?.[0];
  return n === wanted && (all === null || all === total || !!letters && all === letters + total);
}
const setKey = card => `${card?.language}:${String(card?.set_code || "").toUpperCase()}`;
// The sets the words leave open: every set named must hold the card ("Pokemon 151, SV2a"); where none can, the last does.
function openSets(named) {
  return named.reduce((open, {sets}) => { if (!open) return sets; const both = open.filter(set => sets.includes(set)); return both.length ? both : sets; }, null);
}
// Which of these words the card does not carry: [] fits them all, null when it is another number.
function missing(card, words) {
  if (words.number && !numberFits(card, words.number)) return null;
  const sets = openSets(words.sets), out = [];
  if (words.language && card.language !== words.language) out.push("language");
  if (sets && !sets.includes(setKey(card))) out.push("set");
  if (words.type && typeOf(card) !== words.type) out.push("type");
  return out;
}
const carried = (card, words) => words.finish.filter(f => f.test(card.variant)).length;
const finishFirst = (cards, words) => words.finish.length ? [...cards].sort((a, b) => carried(b, words) - carried(a, words)) : cards;

// "excluding Surging Sparks", "besides 199/165", "anything but": the search only knows what to look for.
const EXCLUDES = /(?<![a-z])(?:exclud\w*|besides?|(?:other|rather)\s+than|(?:aside|apart)\s+from|sans|(?:any|all|every)(?:thing)?(?![a-z]).{0,60}(?<![a-z])(?:but|save|bar)|leave\s+(?:out|off|aside)|(?:is|are|was|were|ai)n['’]?t|minus|skip\w*|omit\w*|ignor\w*|leav\w*\s+out)(?![a-z])|を?除[くい]|抜き|より前|빼고/iu;
// The shopper has the card, and asks for another or for a buyer.
const OWNED = /(?<![a-z])(?:already\s+(?:have|own|got)|(?:i|we)\s+own|selling|sell\s+(?:my|this|it|a|an|the)|trade\s+(?:my|in))(?![a-z])/iu;
const OTHER_TALK = /https?:|www\.|[\r\n<>\\]|(?<![a-z])(?:ja|en):|(?<![a-z])(?:compar(?:e|ing|ison)|versus|vs|or|and|difference|cert(?:ificate)?|similar|more|another|other|same|which|why|better|(?:cards?|something|anything|one)\s+like)(?![a-z])|比较|比較|对比|對比|还是|還是|または|それとも/iu;
// Words about a Pokémon's cards in general, never part of a card's name: those questions are the catalog agent's.
const NOT_A_NAME = /^(?:who|artist|illustrat\w*|when|where|dr[ae]w\w*|best|most|new(?:est)?|old(?:est)?|latest|popular|cute(?:st)?|cool|rar(?:e|est|er)|valu\w*|invest\w*|collect\w*|story|box(?:es)?|boosters?|packs?|sealed|decks?|recent|sold|sales?|every\w*|recommend\w*|suggest\w*)$/u;
function readable(value) {
  if (typeof value !== "string" || value.length > 200) return false;
  const talk = setsNamed(oneLanguage(withoutGradeOrPrice(righted(value)))).rest;
  return !OTHER_TALK.test(talk) && !NEGATION.test(talk) && !EXCLUDES.test(talk) && !OWNED.test(talk);
}
// The message rules out a set, number, language or look ("but not Evolving Skies"): the catalog agent may show it all the same.
function rulesOut(value) {
  const text = withoutGradeOrPrice(value);
  return [NEGATION, EXCLUDES].some(pattern => {
    const at = pattern.exec(text);
    if (!at) return false;
    const after = text.slice(at.index + at[0].length), rest = /\p{L}|\d/u.test(after) ? after : text.slice(0, at.index), words = readWords(rest);
    return !!(words.number || words.sets.length || words.language || words.finish.length || looksIn(rest).said.length);
  });
}
// Whitespace first: long runs of it would make the price pattern slow.
const withoutGradeOrPrice = value => without(spoken(value), GRADES, MONEY, BARE_GRADE).replace(/\s+/gu, " ").trim();
// The message names one printing, or a few, by number, set or card type: the card search can show them at once.
function namesPrinting(value) {
  if (!readable(value)) return false;
  const words = readWords(value);
  if (words.several) return false;
  if (words.number?.total) return true;
  if (!words.names.length || words.names.length > 5 || words.names.some(word => NOT_A_NAME.test(plain(word)))) return false;
  // A known name with a word more can be a card's whole name ("Shining Mew"); alone, it is every card of it.
  return !!(words.sets.length || words.type || words.finish.some(f => f.wire) || words.number && (words.number.marked || /[a-z]/iu.test(words.number.n)) || words.names.length > 1 && words.names.some(isKnownName));
}
// Japanese cards of well-known characters who are not Pokémon carry only their Japanese name.
const PEOPLE = [["Iono", "ナンジャモ"], ["Lillie", "リーリエ"], ["Cynthia", "シロナ"], ["Marnie", "マリィ"], ["Erika", "エリカ"], ["Misty", "カスミ"], ["Serena", "セレナ"], ["Acerola", "アセロラ"],
  ["Penny", "ボタン"], ["Miriam", "ミモザ"], ["Nemona", "ネモ"], ["Rosa", "メイ"], ["Elesa", "カミツレ"], ["Skyla", "フウロ"], ["Sabrina", "ナツメ"], ["Carmine", "ゼイユ"], ["Kieran", "スグリ"], ["Lana", "スイレン"],
  ["Mallow", "マオ"], ["Raihan", "キバナ"], ["Leon", "ダンデ"], ["Bea", "サイトウ"], ["Nessa", "ルリナ"], ["Steven", "ダイゴ"], ["Giovanni", "サカキ"]];
let known = null;
function isKnownName(word) {
  known ||= new Set([...Object.values(DEX_NAMES), ...Object.keys(JA_NAMES), ...PEOPLE.flat()].map(plain));
  return known.has(plain(word).replace(/'s$/u, ""));
}
// The question gives a card's name and its full number, so the search can say for certain that there is no such card.
function namesOne(value) {
  const words = readWords(value);
  return !!words.number?.total && !words.number.dated && words.names.length > 0;
}
// A question about a card of its own, not about the cards already shown.
function asksForCard(value) {
  const words = readWords(value);
  return !refines(value) && !onlyTerms(value) && !!(words.number?.total || words.number?.marked || words.type || words.sets.length || words.names.some(isKnownName));
}
// "make it under $300", "raw instead", "ungraded": a new grade or price and nothing else.
const TERMS_FILLER = /(?<![a-z])(?:make|change|switch|keep|set|do|go|it|that|this|to|with|in|for|and|but|ok(?:ay)?|now|actually|only|just|please|pls|plz|thanks?|thx|instead|rather|my|is|are|the|an?|one|ones|copy|copies|cards?|fine|good|too|i|i'd|like|want|prefer|let's|show|me|then)(?![a-z])|[,.!?\s]|也可以|就行|就好|吧|の|で|が(?:いい)?|に(?:して)?|を?お願いします|ください|改成|换成|換成|要|我/giu;
function onlyTerms(value) {
  const text = hidden(spoken(value)), left = withoutGradeOrPrice(value).replace(TERMS_FILLER, "");
  return text && !left && (text.search(GRADES) >= 0 || text.search(MONEY) >= 0) ? {price: text.search(MONEY) >= 0, grade: text.search(GRADES) >= 0} : null;
}
// The message only says which of the cards asked about: "the Japanese one", "SV2a", "215/203", "English, holo".
function refines(value) {
  if (!readable(value)) return null;
  const words = readWords(value);
  // "2" or "10" alone may be a place in the list or a grade.
  if (words.number?.total === null && !words.number.marked && !/\d{3}|[a-z]/iu.test(words.number.n)) return null;
  return !words.several && !words.names.length && (words.number || words.language || words.sets.length || words.type || words.finish.length) ? words : null;
}
// The question an answer is read with: a number or finish in the answer takes the place of the question's own.
function askedAgain(about, value) {
  const words = readWords(value);let text = String(about ?? "");
  if (words.finish.length) for (const [pattern] of FINISH) text = text.replace(pattern, " ");
  if (words.number) text = without(withoutGradeOrPrice(text), NUMBER, /(?<![\p{L}\p{N}./])#?\d{1,3}(?![\p{L}\p{N}/]|\.\d)/giu);
  return text.replace(/\s+/gu, " ").trim();
}
// The cards shown that carry every such word, or [].
function narrow(cards, words) {
  return cards.filter(card => missing(card, words)?.length === 0 && words.finish.every(f => f.test(card.variant)));
}

// A place in the list as shown: "the first one", "2nd", "the last one", "第一张", "2番目の". A bare number may be a grade
// up to 10, so only 11 and 12 can be a place.
const ORDINALS = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth".split(" ");
const PLACE = new RegExp(`^(?:(?:ok|yes|so|then|actually|maybe|just|what about|how about|show me|give me|let's see|i want|i'd like|i'll take|i mean|i meant)[ ,]+)*(?:the )?(?:(${ORDINALS.join("|")})|(\\d{1,2})(?:st|nd|rd|th)|(last))(?: (?:one|card|printing|option|choice|result|version))?(?: please)?[.!?]*$`, "iu");
const PLACE_CJK = /^(?:我?[要看选選]|我想[要看])?第([一二两兩三四五六七八九十]{1,2}|\d{1,2})[张張个個款](?:卡)?[吧呢。！!？?]*$|^([一二三四五六七八九十]{1,2}|\d{1,2})(?:番目|つ目|枚目)(?:の?(?:方|ほう|やつ|もの|カード))?[をではが]?(?:お願いします|ください)?[。！!？?]*$/u;
const FIRST_CJK = /^最初の?(?:方|ほう|やつ|もの|カード)?[をではが]?[。！!？?]*$/u, LAST_CJK = /^(?:最[后後]一?[张張个個](?:卡)?|最後の?(?:方|ほう|やつ|もの|カード)?)[をではが吧]?[。！!？?]*$/u;
const HAN = "一二三四五六七八九十";
const count = text => /^\d+$/u.test(text) ? Number(text) : text.replace(/[两兩]/gu, "二").split("").reduce((n, c) => c === "十" ? (n || 1) * 10 : n % 10 ? 0 : n + HAN.indexOf(c) + 1, 0);
function placeIn(said) {
  const at = PLACE.exec(said), cjk = PLACE_CJK.exec(said);
  if (at) return at[3] ? -1 : at[1] ? ORDINALS.indexOf(at[1].toLowerCase()) + 1 : Number(at[2]);
  return cjk ? count(cjk[1] || cjk[2]) : FIRST_CJK.test(said) ? 1 : LAST_CJK.test(said) ? -1 : null;
}
// A message about the cards shown and nothing else: a place in the list, or art and rarity words with, at most, the
// language, set, number or finish of the ones meant. "Which one is the alt art?" says what "alt art" does.
const ASKS_WHICH = /^(?:(?:ok|so|and|but),? )?(?:(?:which|what|where)(?: (?:ones?|cards?))?(?: (?:is|are|has|have))?|(?:is|are) (?:there|any)(?: any)?|哪一?[张張个個款]?是|有没有|有沒有|どれが|どっちが|どの(?:カード)?が)(?![a-z])/iu;
const POINTER = /の?(?:方|ほう|やつ|もの)|が(?:いい|良い)(?:です)?|ありますか|お願いします|にして|[那这這呢嗰]?一?[张張个個款]|我?就?[要看选選有]|[のをではが是]/gu;
function aboutChoices(value) {
  const text = typeof value === "string" ? value.normalize("NFKC").replace(/[’‘]/gu, "'").replace(/\s+/gu, " ").trim() : "";
  if (!text || text.length > 80) return null;
  const place = placeIn(text), bare = /^1[12]$/u.test(text);
  if (place !== null || bare) return {place: bare ? Number(text) : place, bare};
  const said = text.replace(ASKS_WHICH, " "), looks = looksIn(said);
  if (!looks.said.length || !readable(said)) return null;
  const words = readWords(looks.rest.replace(POINTER, " "));
  return words.several || words.names.length ? null : {looks, words, plain: !words.number && !words.language && !words.sets.length && !words.type && !words.finish.length};
}

module.exports = {asksNoLimit, corrected, putsRight, askedAgain, aboutChoices, rulesOut, asksForCard, onlyTerms, searchWords, withoutGradeOrPrice, readWords, missing, openSets, finishFirst, namesPrinting, namesOne, refines, narrow, plain, typeOf, PEOPLE};
