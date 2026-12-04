"use strict";
// Sold-price reference from PokeInvest for one exact catalog printing (product owner, 2026-11-22).
// A wrong value is worse than none: a PokeInvest card is used only when its set, number, name and printing all
// match the catalog card exactly. Anything this file cannot prove gives "no value", never a near match.
const {ja: NAMES, dex: DEX} = require("./pokeinvestNames.cjs");
// From the reviewed catalog: numbers where two catalog printings would ask PokeInvest for the same card, and sets
// that also hold 1st edition or shadowless printings (there a plain "normal"/"holo" record says no edition).
const PRINTINGS = require("./pokeinvestPrintings.cjs");
const AMBIGUOUS = new Set(PRINTINGS.ambiguous), EDITION_SETS = new Set(PRINTINGS.edition_sets);
// "058/102", "58/102" and "58" are one number.
const numberKey = n => String(n || "").split("/").map(p => /^[0-9]+$/.test(p) ? String(Number(p)) : p).join("/");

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
const PLAIN = new Set(["normal", "holo", "standard"]);
// Lookalikes whose sales are known not to sit under the plain card's PokeInvest price (product owner, 22 Nov: "relax the
// lookalike rule for Japanese 151 commons"). In the 22 Nov trial none of the 20 sales behind Japanese 151 Pikachu
// #25 and none of the 18 behind Charmander #4 named a Poké Ball mirror. Only that pair, only that set.
const MIX_ALLOWED = {"ja:SV2A": {normal: ["reverse_pokeball"]}};
const mixAllowed = (setKey, variant, sibling) => !!MIX_ALLOWED[setKey]?.[variant]?.includes(sibling);
// The PokeInvest card a relaxed lookalike's sales go to; the relaxation needs it present at the same number.
const MIX_LABEL = {reverse_pokeball: "Reverse"};
// Other PokeInvest labels seen at the same number in a set, for printings Pot knows there (22 Nov search test:
// Japanese 151 lists "[Master Ball]" and "[Reverse]" beside each plain common; that set has no ordinary reverse holo,
// so "[Reverse]" is its Poké Ball mirror). They let the plain card through the label check; they price nothing.
const SET_LABELS = {"ja:SV2A": ["Reverse"]};
const REGION = {"アローラ": "Alolan", "ガラル": "Galarian", "ヒスイ": "Hisuian", "パルデア": "Paldean"};
const SUFFIX = /^(.*?)(ex|EX|GX|V|VMAX|VSTAR)?$/;
// The rule for showing a number (doc "Pot card value and price history", proposed minimum).
const MIN_SALES = 5, MAX_WINDOW_DAYS = 90;

// English name of a Japanese card, and the English species it names (for the Pokédex cross-check).
function japaneseName(name) {
  const parts = String(name || "").split(/[&＆]/);
  if (!parts.length || parts.length > 3) return null;
  const out = [], species = [];
  for (const [i, raw] of parts.entries()) {
    let word = raw.trim(), region = "";
    for (const [ja, en] of Object.entries(REGION)) if (word.startsWith(ja)) { region = en + " "; word = word.slice(ja.length).trim(); }
    // A tag-team suffix ("GX") belongs to the whole name, so only the last part may carry one.
    const [, base, suffix = ""] = word.match(SUFFIX);
    if (suffix && i !== parts.length - 1) return null;
    const english = Object.hasOwn(NAMES, base.trim()) ? NAMES[base.trim()] : null;
    if (!english) return null;
    out.push(region + english + (suffix ? " " + suffix : "")); species.push(english);
  }
  return {name: out.join(" & "), species};
}

// The catalog's own review state for this card. Anything still under review, quarantined or overridden gets no number.
function identityConfirmed(detail) {
  const c = detail?.card;
  if (!c) return false;
  if (["title_review", "identity_review"].some(k => Object.hasOwn(c, k)) || c.variant_dimension_hold) return false;
  if (["identity_hold", "held_source_scan_evidence"].includes(c.media_availability?.status)) return false;
  if (detail.identity_exception) return false;
  return !["different_text_observed", "reading_hold"].includes(detail.number_context?.observed_printed_number?.status);
}
const dexIds = detail => (Array.isArray(detail?.discovery_facets) ? detail.discovery_facets : [])
  .filter(f => f?.facet_type === "dex_id" && /^[0-9]{1,4}$/.test(f.value)).map(f => String(Number(f.value)));

// The provider's unbracketed #21 page and its separate [1st Edition] page
// are reviewed Unlimited / 1st Edition price references for this exact card.
function supportsUnlimitedReference(card, detail) {
  if (card?.card_id !== "en:BASE5:021/082:normal" || card.name !== "Dark Charizard" ||
      card.language !== "en" || card.set_code !== "BASE5" || card.collector_number !== "021/082" ||
      card.variant !== "normal" || !Array.isArray(detail?.variants_at_number) || detail.variants_at_number.length !== 2) return false;
  return ["normal","normal_1st_edition"].every(variant => detail.variants_at_number.some(
    row=>row?.variant===variant && row?.card_id==="en:BASE5:021/082:"+variant));
}

// What to look for, or why there is nothing to look for. `setName` is the catalog's set name (English cards only);
// `detail` is the catalog card detail (review state, Pokédex facets, printings at this number). It is required: without
// it none of the live checks can run.
function lookupPlan(card, setName, detail, {unlimitedReference = false} = {}) {
  if (!card || !["ja", "en"].includes(card.language)) return {refused: "unsupported_language"};
  if (!detail || detail.card?.card_id !== card.card_id || !Array.isArray(detail.variants_at_number)) return {refused: "catalog_detail_missing"};
  if (!identityConfirmed(detail)) return {refused: "catalog_identity_unconfirmed"};
  const setKey = `${card.language}:${card.set_code}`;
  const set = SET_NAMES[setKey] || (card.language === "en" && typeof setName === "string" && setName.trim() ? setName.trim() : null);
  if (!set) return {refused: "set_not_mapped"};
  if (!Object.hasOwn(PRINTING, card.variant)) return {refused: "printing_not_priced_separately"};
  if (AMBIGUOUS.has(`${setKey}:${numberKey(card.collector_number)}`)) return {refused: "printing_ambiguous"};
  const selectedUnlimited = unlimitedReference && supportsUnlimitedReference(card, detail);
  if (!selectedUnlimited && EDITION_SETS.has(setKey) && PLAIN.has(card.variant)) return {refused: "edition_not_stated"};
  // The live catalog's own list of printings at this number decides too, so a printing added after the table was
  // built is still caught.
  const siblings = detail.variants_at_number.filter(v => v && v.card_id !== card.card_id && typeof v.variant === "string");
  if (siblings.some(v => Object.hasOwn(PRINTING, v.variant) && PRINTING[v.variant] === PRINTING[card.variant])) return {refused: "printing_ambiguous"};
  if (!selectedUnlimited && PLAIN.has(card.variant) && siblings.some(v => /1st_edition|shadowless/.test(v.variant))) return {refused: "edition_not_stated"};
  // A lookalike PokeInvest doesn't price on its own (Poké Ball mirror, cosmos, stamps...) may be sold under this card's
  // price, plain or reverse. Only the Master Ball mirror is proven to have its own PokeInvest card (22 Nov trial).
  if (card.variant !== "reverse_masterball" && siblings.some(v => !Object.hasOwn(PRINTING, v.variant) && !mixAllowed(setKey, card.variant, v.variant))) return {refused: "lookalike_not_priced_separately"};
  // A relaxed lookalike holds only if PokeInvest lists it as its own card at this number (checked on the search answer).
  const requiredLabels = card.variant === "reverse_masterball" ? [] : [...new Set(siblings.filter(v => !Object.hasOwn(PRINTING, v.variant)).map(v => MIX_LABEL[v.variant] || "(no PokeInvest card known)"))];
  const numerator = String(card.collector_number || "").split("/")[0];
  if (!/^[0-9]{1,4}$/.test(numerator)) return {refused: "number_not_supported"};
  const number = String(Number(numerator));
  let name = null;
  if (card.language === "ja") {
    const parsed = japaneseName(card.name), ids = dexIds(detail);
    // The Japanese name and the card's own Pokédex numbers must name the same species.
    if (parsed && (!ids.length || [...parsed.species].sort().join("|") !== ids.map(id => DEX[id] || "?").sort().join("|"))) return {refused: "name_not_mapped"};
    name = parsed?.name || null;
  } else if (/^[A-Za-z0-9 .'’:\-éÉ♀♂&]{1,60}$/.test(card.name || "")) name = card.name.trim().replace(/\s+/g, " ");
  if (!name) return {refused: "name_not_mapped"};
  const bracket = PRINTING[card.variant];
  // Popular names fill the 25 search results; the printing's own words reach its card ("Pikachu Master Ball 25").
  // Popular names fill the 25 search results; the set's own name narrows them to that set ("Pikachu 25 Japanese
  // Scarlet & Violet 151" returned 3 cards, 22 Nov), and the printing's words reach its card ("Pikachu Master Ball 25").
  // Searches run in this order until one finds the card; each is keyless.
  const words = [`${name}${bracket ? " " + bracket : ""} ${number} ${set}`, ...(bracket ? [`${name} ${number} ${set}`] : []),
    `${name}${bracket ? " " + bracket : ""} ${number}`, ...(bracket ? [`${name} ${number}`] : [])];
  return {queries: words, query: words[0], requiredLabels, set, setKey, verifiedSet: Object.hasOwn(SET_NAMES, setKey), base: name, number, expectedName: `${name}${bracket ? ` [${bracket}]` : ""} #${number}`};
}

const norm = s => String(s || "").toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
// Exactly one search candidate with the expected set and the expected name, bracket and number. The other cards PokeInvest
// lists for the same name and number in that set must all be lookalikes Pot knows; any other label ("[Holo]", "[Stamped]")
// means the plain card may be a different printing. A full result page from a set Pot hasn't checked may hide one.
const KNOWN_BRACKETS = new Set(Object.values(PRINTING));
const SEARCH_LIMIT = 25;
function pickCandidate(plan, candidates) {
  if (!plan || plan.refused || !Array.isArray(candidates)) return {refused: plan?.refused || "no_candidates"};
  // A full page may hide another printing of this card beyond it, in any set.
  if (candidates.length >= SEARCH_LIMIT) return {refused: "search_incomplete"};
  const head = norm(plan.base), same = [];
  for (const c of candidates) {
    if (!c || c.set !== plan.set || typeof c.name !== "string") continue;
    const n = norm(c.name);
    if (n !== head && !n.startsWith(head + " ")) continue;
    // PokeInvest may write the number padded or with a denominator ("#095", "#95/203"): compare it like the catalog does.
    const m = n.match(/^(.*?)\s*#\s*([0-9a-z\/\-]{1,20})$/);
    if (!m) return {refused: "printing_ambiguous"};
    if (numberKey(m[2]).split("/")[0] !== plan.number) continue;
    same.push({c, rest: m[1].slice(head.length).trim()});
  }
  const label = rest => rest === "" ? "" : /^\[[^\]]{1,40}\]$/.test(rest) ? rest.slice(1, -1) : null;
  const known = [...KNOWN_BRACKETS, ...(SET_LABELS[plan.setKey] || [])];
  if (same.some(({rest}) => { const b = label(rest); return b === null || !known.some(k => norm(k) === b); })) return {refused: "printing_ambiguous"};
  if ((plan.requiredLabels || []).some(l => !same.some(({rest}) => label(rest) === norm(l)))) return {refused: "lookalike_not_priced_separately"};
  const want = norm(plan.expectedName).replace(/\s*#[^#]*$/, "");
  const hits = same.filter(({c}) => norm(c.name).replace(/\s*#[^#]*$/, "") === want && /^pi_[0-9]{1,9}$/.test(c.id || "")).map(({c}) => c);
  if (hits.length === 1) return {id: hits[0].id};
  return {refused: hits.length ? "ambiguous" : "not_found"};
}

// The price answer must describe the card that was asked for. Its price answers name the set with a "Pokemon " prefix that search results don't carry (seen in the 22 Nov trial).
const sameCard = (plan, prices) => norm(prices?.name) === norm(plan.expectedName) &&
  typeof prices?.set_name === "string" && [plan.set, "Pokemon " + plan.set].includes(prices.set_name);

const cents = v => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e7 ? Math.round(v * 100) : null);
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const date = v => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
function entry(kind, company, grade, b, duplicated = false) {
  const sales = count(b?.sales), window = count(b?.window_days), median = cents(b?.median_usd);
  const enough = !duplicated && median !== null && sales !== null && window !== null && sales >= MIN_SALES && window <= MAX_WINDOW_DAYS;
  return {kind, company, grade, enough, sales: duplicated ? null : sales, window_days: duplicated ? null : window, median_minor: enough ? median : null,
    low_minor: enough ? cents(b?.low_usd) : null, high_minor: enough ? cents(b?.high_usd) : null, newest_sale: duplicated ? null : date(b?.newest_sale?.date)};
}
// Sold medians for the matched card. A grade below the rule keeps its sale count and loses its number; a grade that
// appears twice (two different PSA 10 rows) shows neither.
function referenceValues(prices) {
  if (!prices || typeof prices !== "object") return null;
  const out = [];
  if (prices.ungraded) out.push(entry("raw", null, null, prices.ungraded));
  const graded = (Array.isArray(prices.graded) ? prices.graded.slice(0, 80) : [])
    .filter(g => typeof g?.grader === "string" && typeof g?.grade === "string" && /^[A-Za-z]{2,10}$/.test(g.grader) && /^[0-9]{1,2}(\.5)?$/.test(g.grade));
  const seen = new Map();
  for (const g of graded) { const k = g.grader.toUpperCase() + ":" + g.grade; seen.set(k, (seen.get(k) || 0) + 1); }
  for (const [k, n] of seen) { const g = graded.find(x => x.grader.toUpperCase() + ":" + x.grade === k); out.push(entry("slab", g.grader.toUpperCase(), g.grade, g, n > 1)); }
  return out;
}
const PAGE = /^https:\/\/www\.pokeinvest\.io\/card\/[a-z0-9\-]{1,80}\/[a-z0-9\-]{1,120}$/;
module.exports = {numberKey, SEARCH_LIMIT, lookupPlan, supportsUnlimitedReference, pickCandidate, sameCard, referenceValues, japaneseName, identityConfirmed, SET_NAMES, PRINTING, MIN_SALES, MAX_WINDOW_DAYS, PAGE};
