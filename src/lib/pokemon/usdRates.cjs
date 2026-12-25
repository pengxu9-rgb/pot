"use strict";
// What another currency is worth in US dollars, so one list can hold every shop's offers for a card, cheapest first. For
// comparing only: the shopper pays the shop's own price in its own currency, and no order, limit or quote reads these.
const RATES = "pot.usd-rates.v1";
const DECIMALS = {JPY: 0, KRW: 0}; // the others have two
// The European Central Bank's reference rates (units for one euro), for a page asked for before the first read.
const FALLBACK = {date: "2026-12-24", perEuro: {USD: 1.0695, JPY: 173.21, HKD: 8.3825, GBP: 0.83718, EUR: 1, AUD: 1.6412, CAD: 1.5362, SGD: 1.3894, KRW: 1427.52, CHF: 0.9249, CNY: 7.1433}};

function fromEuro(date, perEuro) {
  const usd = {};
  for (const [currency, units] of Object.entries(perEuro)) if (units > 0) usd[currency] = perEuro.USD / units;
  return {schema: RATES, date, usd};
}
const FALLBACK_RATES = fromEuro(FALLBACK.date, FALLBACK.perEuro);

// {minor, about}: cents, and whether they were converted; null where Pot has no rate, which is never guessed.
function usdMinor(minor, currency, rates) {
  if (!Number.isSafeInteger(minor)) return null;
  if (currency === "USD") return {minor, about: false};
  const rate = rates?.schema === RATES && Object.hasOwn(rates.usd || {}, currency) ? rates.usd[currency] : null;
  if (!(rate > 0) || !Number.isFinite(rate)) return null;
  return {minor: Math.round(minor / 10 ** (DECIMALS[currency] ?? 2) * rate * 100), about: true};
}

module.exports = {usdMinor, fromEuro, FALLBACK_RATES, RATES, CURRENCIES: Object.keys(FALLBACK.perEuro)};
