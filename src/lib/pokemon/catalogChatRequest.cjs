'use strict';

// A small request grammar, not a title/alias matcher. Only completely consumed
// instructions may be separated from one complete card identity. Unknown text
// stays with the catalog's existing strict interpretation and clarification.
const AUXILIARY = [
  /^(?:please\s+)?keep (?:printing and grade|printing, language and grade|printing, language, grade and currency) groups separate$/i,
  /^(?:please\s+)?show seller grade claims and certificate evidence$/i,
  /^(?:please\s+)?show seller grade claims and (?:seller )?photo provenance$/i,
  /^(?:no orders or payments|do not place orders or make payments|don't place orders or make payments)$/i,
  /^(?:保持同印刷和评级分组|按印刷、语言和评级分组|展示卖家评级声明和证书证据|不下单不付款|不要下单或付款)$/u,
];
const IDENTITY_NEGATION = /\b(?:not|no|except|avoid|exclude|without|never|instead|rather|don[’']t|do not|cannot|can[’']t|same|more|another|other|these|those|this|that|and|or|vs|versus)\b|不要|不是|排除|除外|ではない|말고|제외/iu;
const COPY_OR_ACTION = /\b(?:psa|bgs|cgc|ars|pgc|grade[ds]?|grading|cert(?:ificate)?s?|authentic\w*|verify|verified|seller|merchant|stores?|offers?|listings?|price[sd]?|shipping|payment|checkout|budget|buy|purchase|select|choose|confirm|holo\w*|reverse|foil|normal|master\s*ball|pok[eé]\s*ball)\b/iu;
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
  let identity = text.replace(/[.!?。！？;；]+$/u, ''), segmented = false;
  // Remove only an anchored, recognized trailing instruction. Splitting every
  // sentence would also split literal names such as Mr. Mime.
  for (;;) {
    const tail=/(?:[.!?]\s+|[;。；]\s*)([^.!?;。；]+)$/u.exec(identity);
    if(!tail||!AUXILIARY.some(rule=>rule.test(tail[1].trim())))break;
    identity=identity.slice(0,tail.index).trim();segmented=true;
  }
  const command = /^(?:(?:please\s+)?(recommend|find|show(?:\s+me)?|search(?:\s+for)?|compare)\s+|(?:比较|对比|查找|推荐)\s*)/iu.exec(identity);
  if (command) {
    identity = identity.slice(command[0].length);
    // "Show me the Japanese …" wraps an explicit language, while "The …"
    // can be part of a literal title. Only consume the former after Show/Find.
    if (/^(?:find|show\b)/iu.test(command[1] || '')) {
      identity = identity.replace(/^the\s+(?=(?:Japanese|English|ja|en)\s+)/iu, '');
    }
  }
  // Consume a complete, recognized market-action wrapper, never isolated words.
  const before = identity;
  identity = identity.replace(/^(?:seller|merchant) (?:listings|offers) for\s+/iu, '')
    .replace(/\s+(?:seller|merchant) (?:listings|offers)(?:,\s*including Shopify stores)?$/iu, '');
  segmented ||= before !== identity;
  if (IDENTITY_NEGATION.test(identity) || COPY_OR_ACTION.test(identity)) return null;
  const numbers = [...identity.matchAll(new RegExp(NUMBER, 'giu'))];
  if (numbers.length !== 1) return null;
  let language = '';
  const languageMatch = /^(?:(Japanese|English|ja|en)\s+|(日本語|英語|日文|日版|英文|英版)\s*)/iu.exec(identity);
  if (languageMatch) {
    const key = (languageMatch[1]||languageMatch[2]).toLowerCase();
    language = /^(?:japanese|ja|日本語|日文|日版)$/u.test(key) ? 'Japanese' : 'English';
    identity = identity.slice(languageMatch[0].length);
  }
  // A second language is material, not a presentation instruction.
  if (/\b(?:Japanese|English|ja|en)\b|日本語|英語|日文|日版|英文|英版/iu.test(identity)) return null;
  let match = SET_FIRST.exec(identity), name, release, number;
  if (match) [, name, release, number] = match;
  else if ((match = NUMBER_FIRST.exec(identity)) || (match = COMPACT.exec(identity))) [, name, number, release] = match;
  else return null;
  name = name.trim();
  // A title suffix or genre word cannot double as the missing release. For
  // alphabetic codes require their explicit code form; arbitrary prose is not
  // a complete coordinate. The catalog still establishes whether it exists.
  if(!/\d/u.test(release)&&(!/^[A-Z]{2,8}$/u.test(release)||/^(?:EX|GX|V|VMAX|VSTAR|BREAK|CARDS?|JAPANESE|ENGLISH|JA|EN)$/u.test(release)))return null;
  // A suffix is a literal part of the title; the backend still validates its
  // species, printing, language and every unknown title word against evidence.
  if (!/[\p{L}]/u.test(name) || /\b(?:Japanese|English|ja|en)\b/iu.test(release)) return null;
  const question = [language, name, release.toUpperCase(), number].filter(Boolean).join(' ');
  return {question, segmented};
}

module.exports = {catalogChatRequest};
