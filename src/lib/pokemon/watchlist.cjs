"use strict";
// The Watchlist: saved cards, the shopper's price target for each, and the
// cheapest exact match from the shopper's last check of that card.
//
// Targets are the server's price-alert preferences (one per card; JPY, HKD or
// USD; compared with the listing's asking price). Pot does not check prices in
// the background yet, so "last check" is what this browser saw the last time
// the shopper opened the card: public listing facts only (card, price,
// currency, platform, time), never personal details.
const {money} = require("./mobileAgent.cjs");

const KEY = "pot.watch.last-check.v1";
const MAX_CARDS = 100;
const KEEP_MS = 7 * 86400000;
const TARGET_CURRENCIES = ["JPY", "USD", "HKD"];
const MARKET = {JPY: "JP", USD: "US", HKD: "HK"};
const CARD_ID = /^(ja|en):[^\s:|]+:[^\s:|]+:[^\s:|]+$/;
// A price seen within this long still belongs to the check that saw it, though its buying window (minutes, for
// Shopify) has closed. Walkthrough 3 (2026-12-09): the check was saved again a minute later, the Shopify rows had
// gone stale, and the Watchlist kept only SNKRDUNK ¥190,000 of a check that also found $277.
const SAME_CHECK_MS = 30 * 60000;

function ago(at, clock) {
  const minutes = Math.max(0, Math.floor((clock - at) / 60000));
  if (minutes < 1) return "Checked just now";
  if (minutes < 60) return `Checked ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Checked ${hours} h ago`;
  return `Checked ${Math.floor(hours / 24)} days ago`;
}

function validPrice(p) {
  return !!p && typeof p === "object" && Number.isSafeInteger(p.minor) && p.minor > 0 &&
    typeof p.currency === "string" && /^[A-Z]{3}$/.test(p.currency) &&
    typeof p.platform === "string" && p.platform.length > 0 && p.platform.length <= 40 &&
    (p.check === undefined || p.check === true) &&
    (p.fee_minor === undefined || Number.isSafeInteger(p.fee_minor) && p.fee_minor > p.minor);
}

function validCheck(c, clock) {
  return !!c && typeof c === "object" && typeof c.card_id === "string" && CARD_ID.test(c.card_id) && c.card_id.length <= 240 &&
    Number.isFinite(c.at) && c.at <= clock + 60000 && clock - c.at < KEEP_MS &&
    Array.isArray(c.prices) && c.prices.length > 0 && c.prices.length <= 8 && c.prices.every(validPrice);
}

// The cheapest exact match in each currency from one card-hub list. Asking
// prices only: a target is compared with the ask, as the server stores it.
// The check is dated by when the listings were observed (the oldest of the
// prices kept), so offers restored from an earlier conversation never read as new.
// Live walkthrough (2026-12-08): real cards rarely have an exact match, so the Watchlist kept saying "Not checked yet"
// after a check. With no priced exact match, the cheapest listings that need checking are kept instead, marked
// check: true; they are shown as such and never mark a target as reached.
function lastCheckFrom(list, cardId, clock) {
  // A listing seen long ago is no last check, exact or not; one this check saw is, even once its buying window closes.
  const recent = row => {const seen = Date.parse(row.offer?.observed_at || ""); return Number.isFinite(seen) && (!row.fresh?.stale || clock - seen <= SAME_CHECK_MS);};
  // An ask the hub marks far below the rest is never the card's price, nor a target reached (walkthrough 4: $40).
  // eBay listings the hub read live by title are shown, never kept as the card's last price (ebayHubOffers.cjs).
  // Nor is one the page itself won't call the best (re-check 2026-12-25): a doubtful one is kept only where there is no
  // other, as one to check, and one much cheaper than the others never.
  const priced = rows => (rows || []).filter(row => row.price && !row.farBelow && !row.low && recent(row) && row.offer?.ebay_title_match !== true);
  // An exact match whose only gap is that its buying window closed is still the exact match this check found.
  const onlyStale = row => Array.isArray(row.reasons) && row.reasons.length === 1 && row.reasons[0] === "stale";
  const exact = priced([...(list?.exact || []), ...(list?.check || []).filter(onlyStale)]).filter(row => !row.doubt);
  const toCheck = exact.length ? [] : priced([...(list?.exact || []), ...(list?.check || [])]), sound = toCheck.filter(row => !row.doubt);
  const check = sound.length ? sound : toCheck;
  const best = new Map();
  for (const row of exact.length ? exact : check) {
    const seen = Date.parse(row.offer?.observed_at || "");
    if (!row.price || !Number.isFinite(seen)) continue;
    // Targets compare with the seller's ask. The hub row leads with SNKRDUNK's price including its 3.5% fee, so that is
    // kept beside the ask (live walkthrough 2026-12-09: the Watchlist showed the bare ¥99,900 for a row at ~¥103,397).
    const fee = row.estimate && row.estimate.currency === row.price.currency && Number.isSafeInteger(row.estimate.minor) &&
      row.estimate.minor > row.price.minor ? row.estimate.minor : null;
    const held = best.get(row.price.currency);
    if (!held || row.price.minor < held.minor) best.set(row.price.currency, {minor: row.price.minor, currency: row.price.currency, platform: row.platform, seen,
      ...(fee ? {fee_minor: fee} : {}), ...(exact.length ? {} : {check: true})});
  }
  if (!best.size || !CARD_ID.test(cardId || "")) return null;
  const kept = [...best.values()].slice(0, 8);
  const at = Math.min(clock, ...kept.map(p => p.seen));
  return {card_id: cardId, at, prices: kept.map(({seen, ...p}) => p)};
}

// Unreadable or tampered storage reads as empty; it never throws into the page.
function readChecks(storage, clock) {
  try {
    const parsed = JSON.parse(storage?.getItem(KEY) || "[]");
    if (!Array.isArray(parsed)) return {};
    const out = {};
    for (const c of parsed.slice(0, MAX_CARDS)) if (validCheck(c, clock)) out[c.card_id] = c;
    return out;
  } catch {
    return {};
  }
}

function writeCheck(storage, check, clock) {
  if (!validCheck(check, clock)) return readChecks(storage, clock);
  const kept = Object.values(readChecks(storage, clock)).filter(c => c.card_id !== check.card_id);
  const next = [check, ...kept].sort((a, b) => b.at - a.at).slice(0, MAX_CARDS);
  try { storage?.setItem(KEY, JSON.stringify(next)); } catch { /* A full or blocked store keeps the page working. */ }
  return Object.fromEntries(next.map(c => [c.card_id, c]));
}

function gradeCondition(grade) {
  return /^(10|[1-9](\.5)?)$/.test(grade || "")
    ? {kind: "graded", description: null, grade_company: "PSA", grade}
    : {kind: "unspecified", description: null, grade_company: null, grade: null};
}

// The alert-add / alert-update payload for a target. Saving a target is the
// shopper's consent to have this price watched.
function targetPayload({id, cardId, existing, minor, currency, grade}) {
  if (!TARGET_CURRENCIES.includes(currency) || !Number.isSafeInteger(minor) || minor <= 0 || minor > 1000000000)
    throw Error("invalid_target");
  return {
    id,
    ...(existing ? {version: existing.version} : {card_id: cardId}),
    condition: existing ? existing.condition : gradeCondition(grade),
    market: MARKET[currency],
    currency,
    threshold_minor: minor,
    monitoring_consent: true,
  };
}

function targetView(alert) {
  if (!alert) return null;
  const c = alert.condition;
  return {id: alert.id, version: alert.version, condition: c, minor: alert.threshold_minor, currency: alert.currency,
    label: money(alert.threshold_minor, alert.currency),
    grade: c?.kind === "graded" && c.grade_company && c.grade ? `${c.grade_company} ${c.grade}` : c?.kind === "raw" ? "Ungraded" : null};
}

// One row per saved card. Cards whose last check met the target come first,
// then the most recently saved.
function watchRows({bookmarks = [], alerts = [], checks = {}, clock = Date.now()} = {}) {
  const newestAlert = new Map();
  for (const a of alerts) {
    const held = newestAlert.get(a.card_id);
    if (!held || (a.updatedAt || 0) > (held.updatedAt || 0)) newestAlert.set(a.card_id, a);
  }
  const rows = bookmarks.map(b => {
    const cardId = b.card.card_id;
    const target = targetView(newestAlert.get(cardId));
    const check = checks[cardId] || null;
    const prices = check ? check.prices.map(p => ({...p, label: money(p.minor, p.currency),
      ...(p.fee_minor ? {feeLabel: "~" + money(p.fee_minor, p.currency) + " with fee"} : {})})) : [];
    const shown = (target && prices.find(p => p.currency === target.currency)) || prices[0] || null;
    const comparable = !!(target && shown && shown.currency === target.currency);
    const hit = comparable && !shown.check && shown.minor <= target.minor;
    let status;
    if (!target) status = {tone: "none", text: "Set a target"};
    else if (!check) status = {tone: "none", text: `Target ${target.label}`};
    else if (!comparable) status = {tone: "none", text: `Target ${target.label} · no ${target.currency} offer in your last check`};
    else if (hit) status = {tone: "hit", text: `Target ${target.label} · reached`};
    else if (shown.check && shown.minor <= target.minor) status = {tone: "none", text: `Target ${target.label} · a listing to check is under it`};
    else status = {tone: "none", text: `Target ${target.label} · ${money(shown.minor - target.minor, target.currency)} to go`};
    return {id: b.id, card: b.card, savedAt: b.savedAt, target, checked: check ? ago(check.at, clock) : null, shown, others: prices.filter(p => p !== shown), hit, status};
  });
  return rows.sort((a, b) => Number(b.hit) - Number(a.hit) || (b.savedAt || 0) - (a.savedAt || 0));
}

module.exports = {KEY, TARGET_CURRENCIES, lastCheckFrom, readChecks, writeCheck, targetPayload, targetView, watchRows, gradeCondition};
