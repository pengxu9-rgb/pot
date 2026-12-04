"use strict";
const {identityConfirmed, supportsUnlimitedReference, MIN_SALES, MAX_WINDOW_DAYS} = require("./pokeinvestMatch.cjs");

function editionChoices(card, detail) {
  if (!detail || !identityConfirmed(detail) || detail.card?.card_id !== card.card_id ||
      !["holo","normal"].includes(card.variant) || !Array.isArray(detail.variants_at_number)) return {};
  const variant = card.variant + "_1st_edition";
  const prefix = [card.language, card.set_code, card.collector_number].join(":") + ":";
  if (card.card_id !== prefix + card.variant ||
      !detail.variants_at_number.some(v => v.variant === variant && v.card_id === prefix + variant)) return {};
  const choices = {first: prefix + variant};
  // Reviewed against the two printing-specific Team Rocket #21 source pages.
  // Unlimited is a shopper's choice of reference only. The original record's
  // edition and the seller's copy remain unspecified.
  if (supportsUnlimitedReference(card, detail)) choices.unlimited = card.card_id;
  return choices;
}

const historyGradeValid = grade => typeof grade === "string" && /^(Ungraded|(?:PSA|CGC|BGS|TAG|ACE|SGC) (?:10|[1-9](?:\.5)?))$/.test(grade);

function weeklyMedians(response, grade, now) {
  const groups = response?.grades;
  if (response?.currency !== "USD" || !groups || typeof groups !== "object" || Array.isArray(groups)) return null;
  const names = Object.keys(groups).filter(key => key.toLowerCase() === grade.toLowerCase());
  if (!names.length) return [];
  const rows = groups[names[0]];
  if (names.length !== 1 || !Array.isArray(rows)) return null;
  const latest = new Date(now).toISOString().slice(0, 10);
  const byDay = new Map();
  for (const row of rows) {
    if (!row || row.basis !== "median" || !Number.isSafeInteger(row.sales) || row.sales < MIN_SALES ||
        !Number.isSafeInteger(row.window_days) || row.window_days < 1 || row.window_days > MAX_WINDOW_DAYS ||
        !Number.isFinite(row.price_usd) || row.price_usd <= 0 || row.price_usd >= 1e7 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || row.date > latest) continue;
    const stamp = Date.parse(row.date + "T00:00:00Z");
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10) !== row.date) continue;
    const price = Math.round(row.price_usd*100);
    const previous = byDay.get(row.date);
    if (previous === null) continue;
    if (previous && (previous.price_minor !== price || previous.sales !== row.sales || previous.window_days !== row.window_days)) byDay.set(row.date, null);
    else byDay.set(row.date, {date:row.date, price_minor:price, sales:row.sales, window_days:row.window_days});
  }
  return [...byDay.values()].filter(Boolean).sort((a,b)=>a.date.localeCompare(b.date)).slice(-260);
}
module.exports = {editionChoices, historyGradeValid, weeklyMedians};
