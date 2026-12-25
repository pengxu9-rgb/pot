"use strict";
// The rates the shopper page is given (usdRates.cjs), read from the European Central Bank's public daily file. A page
// never waits for them: it gets the last ones read, and an old set is read again behind it.
const {fromEuro, FALLBACK_RATES, CURRENCIES} = require("./usdRates.cjs");
const URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
const AGAIN_MS = 6 * 3600_000, RETRY_MS = 10 * 60_000, TIMEOUT_MS = 5000, MAX_BYTES = 64_000;

// A day that exists and has begun (the bank's days are ahead of UTC by an hour or two).
const past = (date, now) => { const at = Date.parse(date + "T00:00:00Z"); return Number.isFinite(at) && new Date(at).toISOString().startsWith(date) && at <= now + 3 * 3600_000; };

function parse(xml, now = Date.now()) {
  const date = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1], perEuro = {EUR: 1};
  for (const [, currency, rate] of xml.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"](\d+(?:\.\d+)?)['"]/g))
    if (CURRENCIES.includes(currency) && Number(rate) > 0) perEuro[currency] = Number(rate);
  // A file that leaves one out is broken too: its shops' offers would lose their place in the list.
  const rates = date && past(date, now) && CURRENCIES.every(currency => perEuro[currency]) ? fromEuro(date, perEuro) : null;
  // A rate far from the one Pot knows is a broken file, not a market.
  return rates && Object.entries(rates.usd).every(([currency, value]) => value > FALLBACK_RATES.usd[currency] / 3 && value < FALLBACK_RATES.usd[currency] * 3) ? rates : null;
}

// The file is a few kilobytes: more than MAX_BYTES is never read.
async function text(reply) {
  const parts = []; let size = 0;
  for await (const part of reply.body || []) { size += part.byteLength; if (size > MAX_BYTES) throw Error("too long"); parts.push(part); }
  return Buffer.concat(parts).toString("utf8");
}

function createRates({fetch: get = (...a) => globalThis.fetch(...a), now = Date.now, enabled = () => process.env.NODE_ENV === "production"} = {}) {
  let rates = FALLBACK_RATES, next = 0, reading = null;
  async function read() {
    try {
      const reply = await get(URL, {signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store", redirect: "error"});
      const found = reply.ok ? parse(await text(reply), now()) : null;
      if (!found) throw Error("unreadable");
      if (found.date >= rates.date) rates = found;
      next = now() + AGAIN_MS;
    } catch { next = now() + RETRY_MS; }
    finally { reading = null; }
  }
  return {current() { if (enabled() && !reading && now() >= next) reading = read(); return rates; }, settled: () => reading};
}

module.exports = {createRates, parse, usdRates: createRates()};
