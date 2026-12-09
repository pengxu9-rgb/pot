'use strict';

// A small request grammar, not a title/alias matcher. Only completely consumed
// instructions may be separated from one complete card identity. Unknown text
// stays with the catalog's existing strict interpretation and clarification.
const CATALOG_COMMAND = /^(?:(?:please\s+)?(?:recommend|find|show(?:\s+me)?|search(?:\s+for)?|compare)\s+|(?:比较|比較|对比|對比|查找|推荐|推薦)\s*(?:一[张張]\s*)?)/iu;
const AUXILIARY = [
  /^(?:please\s+)?keep (?:printing and grade|printing, language and grade|printing, language, grade and currency) groups separate$/i,
  /^(?:please\s+)?show seller grade claims and certificate evidence$/i,
  /^(?:please\s+)?show seller grade claims and (?:seller )?photo provenance$/i,
  /^(?:no orders or payments|do not place orders or make payments|don't place orders or make payments)$/i,
  /^(?:保持同印刷和评级分组|按印刷、语言和评级分组|展示卖家评级声明和证书证据|不下单不付款|不要下单或付款)$/u,
];
const IDENTITY_NEGATION = /\b(?:not|no|except|avoid|exclude|without|never|instead|rather|don[’']t|do not|cannot|can[’']t|same|more|another|other|these|those|this|that|and|or|vs|versus)\b|不要|不是|排除|除外|ではない|말고|제외/iu;
const COPY_OR_ACTION = /\b(?:psa|bgs|cgc|ars|pgc|grade[ds]?|grading|cert(?:ificate)?s?|authentic\w*|verify|verified|seller|merchant|stores?|offers?|listings?|price[sd]?|shipping|payment|checkout|budget|buy|purchase|select|choose|confirm|holo\w*|reverse|foil|normal|master\s*ball|pok[eé]\s*ball)\b/iu;
// Whole trailing phrases only: "の値段は", "の相場はいくらですか", "はいくら", "いくら", "的价格", "多少钱".
const PRICE_SUFFIX = /\s*(?:(?:の)?(?:値段|価格|相場)(?:は|って)?(?:いくら)?|(?:は|って)?いくら)(?:ですか|でしょうか|ですかね)?$|\s*(?:的)?(?:价格|價格|价钱|價錢|多少钱|多少錢)(?:是多少)?(?:呢)?$/u;
// A grade written without a space ("PSA10") and a marketplace name are scope, not part of a card's identity; the word
// boundary in COPY_OR_ACTION misses the first. Either one keeps the message on its existing research path.
const GRADE_OR_MARKET = /\b(?:psa|bgs|cgc|ars|pgc)\s*\d|\b(?:snkrdunk|mercari|ebay|shopify|yahoo)\b/iu;
// Rarity marks and a market/country tag are never a release code ("…SARの相場", "…JP いくら").
const NOT_RELEASE = /^(?:EX|GX|V|VMAX|VSTAR|BREAK|CARDS?|JAPANESE|ENGLISH|JA|EN|JP|US|AR|SAR|SR|UR|HR|RR|RRR|CHR|CSR|SSR|PR|TR|ACE|SEC)$/u;
const RARITY_IN_NAME = /(?:^|\s)(?:AR|SAR|SR|UR|HR|RR|RRR|CHR|CSR|SSR|ACE|SEC|PR|TR)(?=\s|$)/u;
// A token shaped like a set code ("SV2a", "S12a", "SM12A") inside the name means the words were read in the wrong order.
const RELEASE_SHAPED = /(?:^|\s)[a-z]{1,5}\d{1,2}[a-z]?(?:\.\d)?(?=\s|$)/iu;
const NUMBER = '\\d{1,3}/[a-z0-9-]{1,32}';
const RELEASE = '[a-z][a-z0-9.\\-]{0,31}';
const NAME = "[\\p{L}\\p{M}][\\p{L}\\p{M}\\p{N} '’・.\\-]{0,79}?";
const SET_FIRST = new RegExp(`^(${NAME})\\s+(${RELEASE})\\s+(${NUMBER})$`, 'iu');
const NUMBER_FIRST = new RegExp(`^(${NAME})\\s+(${NUMBER})\\s+(${RELEASE})$`, 'iu');
// Compact Japanese text is common; consume the complete coordinate pair only.
const COMPACT = new RegExp(`^([\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}][\\p{L}\\p{M}\\p{N} '’・.\\-]{0,79}?)\\s*(\\d{1,3}/\\d{1,3})\\s*((?=[a-z0-9.\\-]*\\d)${RELEASE})$`, 'iu');

function catalogChatRequest(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 2000) return null;
  const text = input.normalize('NFKC').trim();
  // IDs, URLs, controls and explicit physical-copy qualifiers have their own
  // existing paths. Never edit or reconstruct them through this grammar.
  if (/[\r\n<>\\:]|https?:|www\./iu.test(text)) return null;
  let identity = text.replace(/[.!?。！？;；]+$/u, ''), segmented = false, price = false;
  // A Japanese or Chinese price question around one complete card ("ピカチュウ SV2a 173/165 いくら？",
  // "…の相場は", "…多少钱"). Only this anchored trailing phrase is removed. The catalog still resolves the card, and
  // its price comes from the listings and sold prices shown for it; nothing here states a price.
  const stripPrice = () => {
    const priced = identity.replace(PRICE_SUFFIX, '');
    if (priced !== identity && priced.trim()) { identity = priced.trim(); price = true; }
  };
  stripPrice();
  // Remove only an anchored, recognized trailing instruction. Splitting every
  // sentence would also split literal names such as Mr. Mime.
  for (;;) {
    const tail=/(?:[.!?]\s+|[;。；]\s*)([^.!?;。；]+)$/u.exec(identity);
    if(!tail||!AUXILIARY.some(rule=>rule.test(tail[1].trim())))break;
    identity=identity.slice(0,tail.index).trim();segmented=true;
  }
  // "…いくら。不要下单或付款": the price phrase is last only once the instruction is removed.
  if (!price) stripPrice();
  identity = identity.replace(CATALOG_COMMAND, '');
  // Consume a complete, recognized market-action wrapper, never isolated words.
  const before = identity;
  identity = identity.replace(/^(?:seller|merchant) (?:listings|offers) for\s+/iu, '')
    .replace(/\s+(?:seller|merchant) (?:listings|offers)(?:,\s*including Shopify stores)?$/iu, '');
  segmented ||= before !== identity;
  if (IDENTITY_NEGATION.test(identity) || COPY_OR_ACTION.test(identity) || GRADE_OR_MARKET.test(identity)) return null;
  const numbers = [...identity.matchAll(new RegExp(NUMBER, 'giu'))];
  if (numbers.length !== 1) return null;
  let language = '';
  const languageMatch = /^(?:(Japanese|English|ja|en)\s+|(日本語版?|英語版?|日文版?|日版|英文版?|英版)\s*)/iu.exec(identity);
  if (languageMatch) {
    const key = (languageMatch[1]||languageMatch[2]).toLowerCase();
    language = /^(?:japanese|ja|日本語版?|日文版?|日版)$/u.test(key) ? 'Japanese' : 'English';
    identity = identity.slice(languageMatch[0].length);
  }
  // A second language is material, not a presentation instruction.
  if (/\b(?:Japanese|English|ja|en)\b|日本語|英語|日文|日版|英文|英版/iu.test(identity)) return null;
  let match = SET_FIRST.exec(identity), name, release, number;
  if (match) [, name, release, number] = match;
  else if ((match = NUMBER_FIRST.exec(identity)) || (match = COMPACT.exec(identity))) [, name, number, release] = match;
  else return null;
  name = name.trim();
  if (!SET_FIRST.test(identity) && RELEASE_SHAPED.test(name)) return null;
  // "リザードンex SAR SV2a 201/165 いくら": a rarity mark would become a title word the catalog applies strictly. A price
  // question keeps its earlier handling there (the catalog's own reply) rather than drop a word the shopper typed.
  if (price && RARITY_IN_NAME.test(name)) return null;
  // A title suffix or genre word cannot double as the missing release. For
  // alphabetic codes require their explicit code form; arbitrary prose is not
  // a complete coordinate. The catalog still establishes whether it exists.
  if(NOT_RELEASE.test(release.toUpperCase())||!/\d/u.test(release)&&!/^[A-Z]{2,8}$/u.test(release))return null;
  // A suffix is a literal part of the title; the backend still validates its
  // species, printing, language and every unknown title word against evidence.
  if (!/[\p{L}]/u.test(name) || /\b(?:Japanese|English|ja|en)\b/iu.test(release)) return null;
  const question = [language, name, release.toUpperCase(), number].filter(Boolean).join(' ');
  return price ? {question, segmented, price} : {question, segmented};
}

// True when text carries a negation, a physical-copy qualifier or a market action: scope that a restart would drop.
const hardQualifier = text => typeof text === 'string' && (IDENTITY_NEGATION.test(text.normalize('NFKC')) || COPY_OR_ACTION.test(text.normalize('NFKC')) || GRADE_OR_MARKET.test(text.normalize('NFKC')));

// True when text names a grade, a market or a physical-copy, printing or purchase detail (no negation check).
const copyScope = text => typeof text === 'string' && (COPY_OR_ACTION.test(text.normalize('NFKC')) || GRADE_OR_MARKET.test(text.normalize('NFKC')));

module.exports = {catalogChatRequest, hardQualifier, copyScope, CATALOG_COMMAND};
