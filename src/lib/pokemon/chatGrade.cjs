'use strict';
// Shared by the phone chat and the conversation service: which PSA grade a chat message asks for, and the message
// without it for the catalog agent. The chat keeps the shopper's own words; only the catalog request drops the grade.
// A PSA grade typed in a chat message ("PSA 9", "psa10", "PSA 10.0", "推荐psa10的皮卡丘"). Latin-letter lookarounds, not \b,
// so a grade written against CJK text is still found. Only PSA: it is the one scale seller listings are compared on here.
const TYPED_GRADE = /(?<![a-z])psa\s*(\d{1,2})(?:\.([05]))?(?![\d.])/giu;
function typedPsaGrade(text) {
  const grades = [...String(text ?? "").normalize("NFKC").matchAll(TYPED_GRADE)].map(m => m[1] + (m[2] === "5" ? ".5" : ""));
  // Two different grades ("PSA 9 or 10") are a choice the shopper still has to make: none is applied.
  return grades.length && new Set(grades).size === 1 && Number(grades[0]) >= 1 && Number(grades[0]) <= 10 ? grades[0] : "";
}
// The message without its PSA grade and the grading words beside it ("slab", "graded", 鑑定), for the catalog agent:
// the catalog lists card printings, not graded copies, and stops at any grading word. Pot keeps the grade for the
// seller-listing check instead. Only for a message whose grade is kept: see keptGrade.
const GRADING_WORDS = /(?<![a-z])(?:graded|slabs?|slabbed)(?![a-z])|鑑定(?:済み?|品)?|鉴定|评级|評級|スラブ/giu;
function withoutPsaGrade(text) {
  return String(text ?? "").normalize("NFKC").replace(TYPED_GRADE, " ").replace(GRADING_WORDS, " ").replace(/\s+([,，、.。!?！？])/gu, "$1")
    // No space is left between Chinese or Japanese characters where the grade was ("以内的PSA 9日版" → "以内的日版").
    .replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu, "")
    .replace(/\s+/g, " ").replace(/^[\s,，、]+|[\s,，、]+$/gu, "").trim();
}
// The grade to take out of a message and keep, or "": never when the message also names another grading scale or
// says what it does not want, since taking the grade out would change or reverse what was asked ("not PSA 10").
const NEGATION = /\b(?:not|no|never|without|except|instead|rather|avoid|exclude\w*|don['’]?t|do\s+not)\b|不要|不是|不想|(?:别|別)(?=[买買要选選找看给給推用拿帮幫])|除了|排除|除外|以外|じゃない|ではない|以外で|なし|말고|제외/iu;
const OTHER_SCALE = /(?<![a-z])(?:bgs|cgc|ars|pgc|tag|ace|beckett)(?![a-z])/iu;
function keptGrade(text) {
  const value = String(text ?? "").normalize("NFKC");
  return NEGATION.test(value) || OTHER_SCALE.test(value) ? "" : typedPsaGrade(value);
}
module.exports = { typedPsaGrade, withoutPsaGrade, keptGrade, NEGATION };
