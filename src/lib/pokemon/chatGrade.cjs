'use strict';
// PSA can touch CJK text. A final full stop is punctuation, while a decimal
// followed by unsupported digits must never be read as a shorter grade.
const TYPED_GRADE = /(?<![a-z])psa\s*(\d{1,2})(?:\.([05]))?(?![a-z\d]|\.\d)/giu;
const NAMES_GRADE = new RegExp(TYPED_GRADE.source, 'iu');
const URL_PARTS = /((?:https?:\/\/|www\.)[^\s<>]+)/giu;
function prose(text) {
  return String(text ?? '').split(URL_PARTS).filter((_, i) => i % 2 === 0).join(' ').normalize('NFKC');
}
function typedPsaGrade(text) {
  const grades = [...prose(text).matchAll(TYPED_GRADE)].map(m => String(Number(m[1]) + (m[2] === '5' ? 0.5 : 0)));
  return grades.length && new Set(grades).size === 1 && Number(grades[0]) >= 1 && Number(grades[0]) <= 10 ? grades[0] : '';
}

const GRADING_WORDS = /(?<![a-z])(?:graded|slabs?|slabbed)(?![a-z])|鑑定(?:済み?|品)?|鉴定|评级|評級|スラブ/giu;
function withoutPsaGrade(text) {
  // Only ordinary text is normalized and stripped. URL paths and queries are
  // identifiers even when they contain a grade-shaped segment.
  const remaining = String(text ?? '').split(URL_PARTS).map((part, i) => i % 2 ? part :
    settled(part.normalize('NFKC')).replace(TYPED_GRADE, ' ').replace(GRADING_WORDS, ' ')
      .replace(/\s+([,，、.。!?！？])/gu, '$1')
      .replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu, '')
      .replace(/\s+/g, ' ')
  ).join('').replace(/^[\s,，、]+|[\s,，、]+$/gu, '').trim();
  return /^[\p{P}\s]*$/u.test(remaining) ? '' : remaining;
}

const NEGATION = /\b(?:not|no|never|without|except|instead|rather|avoid|exclude\w*|don['’]?t|do\s+not)\b|不要|不是|不想|唔(?:好|要|想|係)|(?:别|別)(?=[买買要选選找看给給推用拿帮幫])|除了|排除|除外|以外|じゃない|ではない|以外で|なし|말고|제외/iu;
const OTHER_SCALE = /(?<![a-z])(?:bgs|cgc|ars|pgc|tag|ace|beckett)(?![a-z])/iu;
// Listings take one exact grade. Keep alternatives, ranges and comparisons in
// the catalog question, including forms that omit PSA before the second value.
const LOWER_OR_UPPER = /(?:\b(?:at\s+(?:least|most)|between|above|below|under|over|minimum|maximum)(?:\s+(?:a|of))?|[<>≤≥]|至少|最多|高[于於]|低[于於])\s*$/iu;
const OPEN_END = /^\s*(?:\+(?!\s*\d)|以上|以下|未満|(?:or|and|&)\s+(?:better|worse|higher|lower|up|down|above|below)\b)/iu;
const JOIN = String.raw`(?:\b(?:or|and|to|versus|vs|through)\b\.?|[&/〜～~–—-]|或者?|至|到)`;
const NUMBER = String.raw`(?:10(?:\.0)?|[1-9](?:\.[05])?)`;
const RIGHT_CHOICE = new RegExp(String.raw`^[\s,，]*${JOIN}\s*(?:psa\s*)?${NUMBER}(?![a-z\d]|\.\d)`, 'iu');
const LEFT_CHOICE = new RegExp(String.raw`(?<![a-z\d./])${NUMBER}\s*${JOIN}\s*$`, 'iu');
const AMOUNT_OR_NUMBER = /^\s*(?:\/\s*[a-z\d]|(?:usd|eur|gbp|hkd|jpy|cad|aud|sgd|krw|cny|rmb|yen|yuan|dollars?|bucks|pounds?|euros?)\b|[円元蚊¥￥$€£])/iu;
const AMOUNT_PREFIX = /(?:[¥￥$€£/]|\b(?:usd|eur|gbp|hkd|jpy|cad|aud|sgd|krw|cny|rmb))\s*$/iu;
// An additive count with its own copy unit supplies a quantity alongside the grade.
const COPY_COUNT = /^[\s,，]*(?:and\b|&)\s*\d+\s+cop(?:y|ies)\b/iu;
const COMPARES_GRADES = /\b(?:both|compar(?:e|ing|ison)|contrast|difference|side\s+by\s+side)\b|比较|比較|对比|對比/iu;
function gradeRange(text) {
  const value = prose(text);
  for (const grade of value.matchAll(TYPED_GRADE)) {
    const before = value.slice(0, grade.index), after = value.slice(grade.index + grade[0].length);
    if (LOWER_OR_UPPER.test(before) || OPEN_END.test(after)) return true;
    const right = RIGHT_CHOICE.exec(after);
    if (right) {
      const copyCount = COPY_COUNT.test(after) && !COMPARES_GRADES.test(value);
      if (!copyCount && !AMOUNT_OR_NUMBER.test(after.slice(right[0].length))) return true;
    }
    const left = LEFT_CHOICE.exec(before);
    if (left && !AMOUNT_PREFIX.test(before.slice(0, left.index))) return true;
  }
  return false;
}
// "PSA 10, no raw", "not CGC/BGS", "裸卡不要": copies ruled out beside the grade that is wanted. They take nothing from it.
const OTHER_COPY = String.raw`(?:raw(?!\s+fury)(?![a-z])|un-?graded|loose|(?:bgs|cgc|sgc|ars|pgc|tag(?!\s*team)|ace|beckett)(?![a-z])(?:\s*\d{1,2}(?:\.5)?(?!\d))?|未鑑定|素体|裸卡|生卡)(?:\s+(?:cards?|cop(?:y|ies)|ones?|slabs?)(?![a-z]))?`;
const OTHER_COPIES = String.raw`${OTHER_COPY}(?:\s*(?:,|/|、|&|(?:and|or|nor)(?![a-z])|和|或|や)\s*(?:(?:no|not)\s+)?${OTHER_COPY})*`;
const NOT_OTHERS = new RegExp(String.raw`(?:(?<![a-z])(?:(?:and|but|also|just|please|pls)\s+)*(?:not?|non|never|without|except|excluding|avoid|skip|rather\s+than|instead\s+of|(?:don['’]?t|do\s+not)\s+(?:want|need|like))[\s-]+(?:(?:an?|any|the)\s+)?|不要|不收|不想要)\s*${OTHER_COPIES}|${OTHER_COPIES}\s*(?:は|も)?(?:なし|いらない|不要|以外|じゃなくて|じゃない|ではなく(?:て)?|除外)|${OTHER_COPIES}\s+(?:is|are)\s*(?:not?|n['’]?t)\s+(?:any\s+)?(?:good|wanted|ok(?:ay)?|fine|for\s+me|acceptable|needed|necessary)(?:\s+for\s+me)?(?![a-z])`, 'giu');
const withoutOthers = text => prose(text).replace(NOT_OTHERS, ' ');
// "not PSA 10, PSA 9", "PSA 9 instead of PSA 10": the grade that is not denied.
const DENIED_PSA = /(?:(?<![a-z])(?:not?|never|without|except|instead\s+of|rather\s+than|(?:don['’]?t|do\s+not)\s+(?:want|need))\s+(?:an?\s+|the\s+)?|不要|不是)psa\s*\d{1,2}(?:\.[05])?(?![\d.])|psa\s*\d{1,2}(?:\.[05])?\s*(?:じゃなくて|ではなく(?:て)?)/giu;
const settled = text => { const left = text.replace(DENIED_PSA, ' '); return NAMES_GRADE.test(left) ? left : text; };
// A "no" or "not" is about the grade only where it stands in the grade's own part of the message: "PSA 10, not the
// Japanese one" still asks for PSA 10, "Umbreon but not PSA 10" and "PSA 10 not needed" do not.
const PARTS = /[,;!?，。；！？、()（）]|\.(?!\d)|(?<![a-z])but(?![a-z])/iu;
const ABOUT_CARD = /(?<![a-z])(?:not?|non)[\s-]+(?:the\s+|an?\s+)?(?:japanese|jpn?|english|eng?)(?![a-z])/giu;
const CHANGED_TO = /(?<![a-z])(?:instead(?!\s+of)|rather(?!\s+than))(?![a-z])/giu; // "the Japanese PSA 9 instead"
const NOT_NEEDED = /^\W*(?:(?:is|it['’]?s|does)\s*)?(?:not|n['’]?t|isn['’]?t|doesn['’]?t|no\s+longer|don['’]?t)\s+(?:need|necess|requir|want|matter|care|import)/iu;
// "PSA 10? No, too expensive", "PSA 10, no thanks": refused in the next words. "Is a PSA 10 too expensive?" only asks.
const REFUSED = /^[\s,.!…、，。-]*[?？]?[\s,.!…、，。-]*(?:(?:no|nope|nah)(?=\s*(?:$|[,.!;…、，。])|\s+(?:thanks?|thank\s+you|thx|ty|way)(?![a-z]))|not\s+(?:interested|really|for\s+me)(?![a-z])|(?:(?:it|that)(?:['’]?s|\s+is)\s+|is\s+|way\s+|just\s+)*too\s+(?:expensive|much|pricey|high)(?![a-z])(?!\s*[?？])|(?:[はも]?(?:いらない|要らない)|不要了?|不用了?|算了|太[贵貴]|結構です|いいえ|高すぎ))/iu;
function negatesGrade(value) {
  return [...value.matchAll(TYPED_GRADE)].some(grade => {
    const before = value.slice(0, grade.index).split(PARTS).at(-1), after = value.slice(grade.index + grade[0].length);
    return NEGATION.test((before + ' PSA ' + after.split(PARTS)[0]).replace(ABOUT_CARD, ' ').replace(CHANGED_TO, ' ')) || NOT_NEEDED.test(after) || REFUSED.test(after);
  });
}
function keptGrade(text) {
  const value = settled(withoutOthers(text));
  return negatesGrade(value) || OTHER_SCALE.test(value) || gradeRange(value) ? '' : typedPsaGrade(value);
}
// A copy that is not to be a PSA one: another grader, a grade with no grader, ungraded, or any grade at all. The PSA grade
// asked for earlier is not that copy's.
const OTHER_GRADE = /(?<![a-z])(?:bgs|cgc|sgc|beckett)(?![a-z])|(?<![a-z])(?:ars|pgc|tag|ace)\s*(?:[a-z]+\s+)?\d{1,2}(?![\d/])|(?<![a-z])(?:raw(?!\s+fury)|un[\s-]?graded|non[\s-]?graded|not\s+graded|(?:no|any|without(?:\s+an?y?)?|(?:forget|ignore|drop|skip|never\s?mind)(?:\s+about)?(?:\s+the)?)\s+(?:grad(?:e|es|ing)|slabs?)|(?:no|not)\s+psa)(?![a-z])|(?<![a-z])(?:graded?|gem\s*(?:mint|mt)|mint|pristine)\s*(?:at\s+|an?\s+)?(?:10|[1-9](?:\.5)?)(?![\d/])|未鑑定|素体|裸卡|生卡|未(?:评级|評級)|(?:任何|不限|不要)(?:评级|評級)/iu;
const otherGrade = text => !keptGrade(text) && OTHER_GRADE.test(withoutOthers(text));
// "PSA only", "must be graded", "no raw": a graded copy still, at the grade asked for before.
const staysGraded = text => !NAMES_GRADE.test(prose(text)) && !otherGrade(text) && !OTHER_SCALE.test(withoutOthers(text)) &&
  (withoutOthers(text) !== prose(text) || /(?<![a-z])(?:psa|graded|slab(?:s|bed))(?![a-z])/iu.test(prose(text)));
// Scope a withdrawal to the grade itself. A negative instruction about a
// purchase or another card need not erase an existing preference.
const DECLINES_GRADE = /(?:\b(?:not|except|avoid|exclude|without|no|(?:don['’]?t|do\s+not|no\s+longer)\s+want)|不要|不想要|排除|[别別][买買]|唔要|唔想要?)\s*(?:(?:a|any|the)\s+)?psa\s*\d+(?:\.\d+)?/iu;
const POSTPOSED_EXCLUSION = /psa\s*\d+(?:\.\d+)?\s*(?:じゃない|ではない|以外|除外|말고|제외)/iu;
// A price or accessory can be the object of “don't want”. The grade itself
// must finish the object, optionally with a card noun and an ending.
const GRADE_OBJECT_END = /^\s*(?:cards?|cop(?:y|ies)|slabs?|listings?|(?:的|嘅)?卡(?:牌)?)?\s*(?:any\s?more|again|please|了|啦)?\s*(?:$|[,.;!?，。！？；]|but\b)/iu;
function withdrawsGrade(text, grade) {
  if (!grade || typedPsaGrade(text) !== grade) return false;
  const value = prose(text);
  const declined = DECLINES_GRADE.exec(value);
  if (declined && GRADE_OBJECT_END.test(value.slice(declined.index + declined[0].length))) return true;
  return POSTPOSED_EXCLUSION.test(value);
}
module.exports = { typedPsaGrade, withoutPsaGrade, keptGrade, withdrawsGrade, gradeRange, otherGrade, staysGraded, NOT_OTHERS, NEGATION };
