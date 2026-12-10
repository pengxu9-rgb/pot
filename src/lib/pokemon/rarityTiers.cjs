"use strict";
// One table of rarity tiers, read three ways (architecture review 2026-12-09, step 3: rarity names lived in three tables
// that had drifted apart):
// - a Japanese card's stored rarity → its code and label (rarityLabel.cjs, ebayPrintingMatch.cjs);
// - a mark the shopper types ("Mew ex SAR") → the catalog rarity names it may mean, to order cards (rarityMark.cjs);
// - words and codes in a seller's title → the codes they name, to refuse another tier (ebayPrintingMatch.cjs).
//
// japanese: catalog names that mean this tier on a Japanese card. The card-data provider names Japanese Scarlet & Violet
//   rarities with English tiers, and some are wrong for the Japanese card: walkthrough 4 (2026-12-09) showed Mew ex
//   195/165 (SR) as "Ultra Rare" and the gold 208/165 (UR) as "Mega Hyper Rare", a Mega-era name. Some sets store the
//   bare code instead (walkthrough 6: Super Electric Breaker reads "SAR", "SR", "RR"); a code reads as itself.
// label: shown after the code ("SAR · Special Art Rare"); a tier without one shows the stored value.
// mark: catalog names a typed mark may mean on any other card. Ordering only: names differ by provider and language,
//   so "Ultra Rare" may be an English SR or UR. A tier with no mark names is no mark ("S" is too common a word).
// title: words a seller writes for this tier, and every code those words can mean. "Ultra Rare" and "Secret Rare" mean
//   different tiers across languages and eras, so they are not read. titleCode: the bare code counts in a title.
const TIERS = Object.freeze([
  {code: "SAR", label: "Special Art Rare", japanese: [/^special (?:illustration|art) rare$/], mark: [/^special illustration rare$/],
    title: {words: /\bspecial[\s-]+(?:illustration|art)[\s-]+rare\b/iu, codes: ["SAR"]}, titleCode: true},
  {code: "AR", label: "Art Rare", japanese: [/^(?:illustration|art) rare$/], mark: [/^illustration rare$/],
    title: {words: /(?<!special[\s-]+)\b(?:illustration|art)[\s-]+rare\b/iu, codes: ["AR"]}, titleCode: true},
  {code: "SR", label: "Super Rare", japanese: [/^(?:super|ultra) rare$/], mark: [/^super rare$/, /^ultra rare$/],
    title: {words: /(?<!shiny[\s-]+)\bsuper[\s-]+rare\b/iu, codes: ["SR"]}, titleCode: true},
  // "Hyper Rare" is the gold UR in Japanese sets and HR in English ones: a title saying it can mean either.
  {code: "UR", label: "gold", japanese: [/^(?:mega )?hyper rare$/], mark: [/hyper rare$/, /^ultra rare$/],
    title: {words: /\bhyper[\s-]+rare\b/iu, codes: ["UR", "HR"]}, titleCode: true},
  // English-market sellers call the Japanese gold UR "HR" too ("Mew ex 208/165 Gold HR"): the bare code can mean either.
  {code: "HR", label: null, japanese: [], mark: [/hyper rare$/], titleCode: true, titleCodes: ["HR", "UR"]},
  {code: "RR", label: "Double Rare", japanese: [/^double rare$/], mark: [/^double rare$/],
    title: {words: /\bdouble[\s-]+rare\b/iu, codes: ["RR"]}, titleCode: true},
  {code: "RRR", label: null, japanese: [], mark: [/^triple rare$/], titleCode: true},
  {code: "S", label: null, japanese: [], mark: [], titleCode: false},
  {code: "SSR", label: null, japanese: [], mark: [], title: {words: /\bshiny[\s-]+super[\s-]+rare\b/iu, codes: ["SSR"]}, titleCode: true},
  {code: "CHR", label: null, japanese: [], mark: [/^character (?:holo )?rare$/], titleCode: false},
  {code: "CSR", label: null, japanese: [], mark: [/^character super rare$/], titleCode: false},
  {code: "ACE", label: null, japanese: [], mark: [/^ace spec rare$/], titleCode: false},
]);
// Codes a stored Japanese rarity may be written as. CHR, CSR and ACE are read from names only, as before.
const JAPANESE_CODES = new Set(["S", "AR", "SAR", "SR", "RR", "RRR", "HR", "UR", "SSR"]);
const byCode = new Map(TIERS.map(t => [t.code, t]));
const text = value => typeof value === "string" ? value.normalize("NFKC").trim() : "";

// The code of a rarity stored on a Japanese card, or null.
function japaneseCode(value) {
  const raw = text(value);
  if (JAPANESE_CODES.has(raw.toUpperCase())) return raw.toUpperCase();
  const name = raw.toLowerCase();
  return TIERS.find(t => t.japanese.some(pattern => pattern.test(name)))?.code ?? null;
}
// "SAR · Special Art Rare" for a code with a label, otherwise null.
function codeLabel(code) {
  const label = byCode.get(code)?.label;
  return label ? `${code} · ${label}` : null;
}
// Whether a catalog rarity name may be what a typed mark means (cards whose code is not shown).
function markMayName(mark, rarity) {
  const name = text(rarity).toLowerCase();
  return !!name && (byCode.get(mark)?.mark || []).some(pattern => pattern.test(name));
}
// The codes a seller's title names: one list per code or rarity phrase it contains, each the codes that phrase can mean.
// A word the seller denies ("not SR") or a shipping time ("Ships in 24 HR") names no tier (review of the Shopify rarity
// field, 2026-12-10: since then a rarity conflict sets a Shopify row aside, not only an eBay listing).
function titleRarities(title) {
  const raw = typeof title === "string" ? title : "";
  const found = [...raw.matchAll(TITLE_CODE)].map(hit => byCode.get(hit[1]).titleCodes || [hit[1]]);
  for (const [words, codes] of TITLE_WORDS) if (words.test(raw)) found.push(codes);
  return found;
}
const NOT_NAMED = String.raw`(?<!\b(?:not|no|non|without)[\s-]+)(?<!\b(?:in|within)\s+\d{1,3}\s*)`;
const TITLE_CODE = new RegExp(`${NOT_NAMED}\\b(${TIERS.filter(t => t.titleCode).map(t => t.code).sort((a, b) => b.length - a.length).join("|")})\\b`, "g");
const TITLE_WORDS = TIERS.filter(t => t.title).map(t => [new RegExp(NOT_NAMED + t.title.words.source, t.title.words.flags), t.title.codes]);
const MARK_NAMES = Object.freeze(TIERS.filter(t => t.mark.length).map(t => t.code));

module.exports = {TIERS, MARK_NAMES, japaneseCode, codeLabel, markMayName, titleRarities};
