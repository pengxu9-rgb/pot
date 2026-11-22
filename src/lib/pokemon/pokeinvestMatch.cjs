"use strict";
// Sold-price reference from PokeInvest for one exact catalog printing (product owner, 2026-11-22).
// A wrong value is worse than none: a PokeInvest card is used only when its set, number, name and printing all
// match the catalog card exactly. Anything this file cannot prove gives "no value", never a near match.
const NAMES = require("./pokeinvestNames.json");

// PokeInvest set names, checked against its own search results in the 22 Nov trial. Japanese sets have no
// automatic match: a set is added here only after its name is seen on PokeInvest.
const SET_NAMES = {
  "ja:SV2A": "Japanese Scarlet & Violet 151", "ja:S8B": "Japanese VMAX Climax", "ja:SM12A": "Japanese Tag All Stars",
  "ja:M6A": "Japanese 30th Celebration", "ja:E1": "Japanese Expedition Expansion Pack", "ja:PCG1": "Japanese Flight of Legends",
  "ja:E4": "Japanese Split Earth", "ja:SM3H": "Japanese Battle Rainbow",
  "en:SV03.5": "Scarlet & Violet 151", "en:BASE1": "Base Set", "en:SWSH7": "Evolving Skies", "en:ME02": "Phantasmal Flames",
};
// Catalog printing -> the bracket PokeInvest writes in the card name ("" = no bracket). Printings missing here
// (Poké Ball mirror, cosmos holo, 1999-2000 copyright, set-logo stamps...) have no PokeInvest card of their own.
const PRINTING = {
  normal: "", holo: "", standard: "", holo_unlimited: "", normal_unlimited: "",
  reverse: "Reverse Holo", reverse_masterball: "Master Ball",
  normal_1st_edition: "1st Edition", holo_1st_edition: "1st Edition", holo_shadowless_1st_edition: "1st Edition",
  holo_shadowless: "Shadowless", normal_shadowless: "Shadowless",
};
const REGION = {"アローラ": "Alolan", "ガラル": "Galarian", "ヒスイ": "Hisuian", "パルデア": "Paldean"};
const SUFFIX = /^(.*?)(ex|EX|GX|V|VMAX|VSTAR)?$/;
// The rule for showing a number (doc "Pot card value and price history", proposed minimum).
const MIN_SALES = 5, MAX_WINDOW_DAYS = 90;

function japaneseName(name) {
  const parts = String(name || "").split(/[&＆]/);
  if (!parts.length || parts.length > 3) return null;
  const out = [];
  for (const [i, raw] of parts.entries()) {
    let word = raw.trim(), region = "";
    for (const [ja, en] of Object.entries(REGION)) if (word.startsWith(ja)) { region = en + " "; word = word.slice(ja.length).trim(); }
    // A tag-team suffix ("GX") belongs to the whole name, so only the last part may carry one.
    const [, species, suffix = ""] = word.match(SUFFIX);
    if (suffix && i !== parts.length - 1) return null;
    const english = NAMES[species.trim()];
    if (!english) return null;
    out.push(region + english + (suffix ? " " + suffix : ""));
  }
  return out.join(" & ");
}

// What to look for, or why there is nothing to look for. `setName` is the catalog's set name (English cards only).
function lookupPlan(card, setName = null) {
  if (!card || !["ja", "en"].includes(card.language)) return {refused: "unsupported_language"};
  const set = SET_NAMES[`${card.language}:${card.set_code}`] || (card.language === "en" && typeof setName === "string" && setName.trim() ? setName.trim() : null);
  if (!set) return {refused: "set_not_mapped"};
  if (!Object.hasOwn(PRINTING, card.variant)) return {refused: "printing_not_priced_separately"};
  const numerator = String(card.collector_number || "").split("/")[0];
  if (!/^[0-9]{1,4}$/.test(numerator)) return {refused: "number_not_supported"};
  const number = String(Number(numerator));
  const name = card.language === "ja" ? japaneseName(card.name) : (/^[\x20-\x7eé♀♂]{1,60}$/.test(card.name || "") ? card.name.trim() : null);
  if (!name) return {refused: "name_not_mapped"};
  const bracket = PRINTING[card.variant];
  return {query: `${name} ${number}`, set, expectedName: `${name}${bracket ? ` [${bracket}]` : ""} #${number}`};
}

const norm = s => String(s || "").toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
// Exactly one search candidate with the expected set and the expected name, bracket and number.
function pickCandidate(plan, candidates) {
  if (!plan || plan.refused || !Array.isArray(candidates)) return {refused: plan?.refused || "no_candidates"};
  const hits = candidates.filter(c => c && c.set === plan.set && norm(c.name) === norm(plan.expectedName) && /^pi_[0-9]{1,9}$/.test(c.id || ""));
  if (hits.length === 1) return {id: hits[0].id};
  return {refused: hits.length ? "ambiguous" : "not_found"};
}

const cents = v => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e7 ? Math.round(v * 100) : null);
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const date = v => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
function entry(kind, company, grade, b) {
  const sales = count(b?.sales), window = count(b?.window_days), median = cents(b?.median_usd);
  const enough = median !== null && sales !== null && window !== null && sales >= MIN_SALES && window <= MAX_WINDOW_DAYS;
  return {kind, company, grade, enough, sales, window_days: window, median_minor: enough ? median : null,
    low_minor: enough ? cents(b?.low_usd) : null, high_minor: enough ? cents(b?.high_usd) : null, newest_sale: date(b?.newest_sale?.date)};
}
// Sold medians for the matched card. A grade below the rule keeps its sale count and loses its number.
function referenceValues(prices) {
  if (!prices || typeof prices !== "object") return null;
  const out = [];
  if (prices.ungraded) out.push(entry("raw", null, null, prices.ungraded));
  for (const g of Array.isArray(prices.graded) ? prices.graded.slice(0, 80) : []) {
    if (typeof g?.grader !== "string" || typeof g?.grade !== "string" || !/^[A-Za-z]{2,10}$/.test(g.grader) || !/^[0-9]{1,2}(\.5)?$/.test(g.grade)) continue;
    out.push(entry("slab", g.grader.toUpperCase(), g.grade, g));
  }
  return out;
}
const PAGE = /^https:\/\/www\.pokeinvest\.io\/card\/[a-z0-9\-]{1,80}\/[a-z0-9\-]{1,120}$/;
module.exports = {lookupPlan, pickCandidate, referenceValues, japaneseName, SET_NAMES, PRINTING, MIN_SALES, MAX_WINDOW_DAYS, PAGE};
