"use strict";
// One list for every shop needs one currency to compare in. The rates are the European Central Bank's daily ones; a page
// never waits for them and never uses a set that looks broken.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const {usdMinor, fromEuro, FALLBACK_RATES, CURRENCIES} = require("../src/lib/pokemon/usdRates.cjs");
const {createRates, parse} = require("../src/lib/pokemon/usdRatesServer.cjs");

const file = (date, change = {}) => {
  const perEuro = {USD: 1.0701, JPY: 174.02, HKD: 8.39, GBP: 0.8371, AUD: 1.6412, CAD: 1.5362, SGD: 1.3894, KRW: 1427.52, CHF: 0.9249, CNY: 7.1433, SEK: 11.2, ...change};
  return `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube><Cube time='${date}'>${Object.entries(perEuro).map(([c, r]) => `<Cube currency='${c}' rate='${r}'/>`).join("")}</Cube></Cube></gesmes:Envelope>`;
};
const reply = (text, ok = true) => new Response(text, {status: ok ? 200 : 503}), NOW = Date.parse("2026-12-30T08:00:00Z");

test("each currency is worth its own number of cents; yen has none of its own", () => {
  const rates = fromEuro("2026-12-24", {EUR: 1, USD: 1.2, JPY: 180, HKD: 9.36});
  assert.deepEqual(usdMinor(15000, "JPY", rates), {minor: 10000, about: true}); assert.deepEqual(usdMinor(7800, "HKD", rates), {minor: 1000, about: true}); assert.deepEqual(usdMinor(1000, "EUR", rates), {minor: 1200, about: true});
  assert.deepEqual(usdMinor(12345, "USD", rates), {minor: 12345, about: false}, "a dollar price is never touched"); assert.deepEqual(usdMinor(12345, "USD", undefined), {minor: 12345, about: false});
});

test("no rate, no price: nothing is guessed", () => {
  for (const [minor, currency, rates] of [[100, "SEK", FALLBACK_RATES], [100, "JPY", undefined], [100, "JPY", {usd: {JPY: 1}}], [100, "constructor", FALLBACK_RATES], [null, "USD", FALLBACK_RATES], [1.5, "USD", FALLBACK_RATES], [100, "JPY", {...FALLBACK_RATES, usd: {JPY: 0}}], [100, "JPY", {...FALLBACK_RATES, usd: {JPY: Infinity}}]])
    assert.equal(usdMinor(minor, currency, rates), null, `${minor} ${currency}`);
  assert.ok(CURRENCIES.every(c => FALLBACK_RATES.usd[c] > 0));
});

test("the bank's file is read; one that is broken, or far from what Pot knows, is not", () => {
  const rates = parse(file("2026-12-28"), NOW); assert.equal(rates.date, "2026-12-28"); assert.ok(Math.abs(rates.usd.JPY - 1.0701 / 174.02) < 1e-9); assert.equal(rates.usd.SEK, undefined, "only the currencies Pot's shops use");
  for (const bad of ["", "<html>Maintenance</html>", file("2026-12-28", {USD: 0}), file("2026-12-28", {JPY: 1.7402}), file("2026-12-28", {HKD: 83.9}), file("28 December"),
    // Review 2026-12-25: a file with only the dollar in it, a day that doesn't exist and one far ahead were all taken.
    file("2026-12-28", {JPY: ""}), file("2026-99-99"), file("2026-02-30"), file("2099-01-01"), file(new Date(NOW + 86400_000).toISOString().slice(0, 10))]) assert.equal(parse(bad, NOW), null, bad.slice(0, 160));
  assert.equal(parse(file("2026-12-31"), Date.parse("2026-12-30T22:30:00Z")).date, "2026-12-31", "the bank's day begins before UTC's");
});

test("a page gets the last rates at once; an old set is read again behind it, never twice at a time", async () => {
  const start = Date.parse("2026-12-29T16:00:00Z"); let at = start, reads = 0, answer = async () => reply(file("2026-12-28")); const rates = createRates({now: () => at, enabled: () => true, fetch: (...a) => { reads++; return answer(...a); }});
  assert.equal(rates.current(), FALLBACK_RATES); assert.equal(rates.current(), FALLBACK_RATES); assert.equal(reads, 1); await rates.settled(); assert.equal(rates.current().date, "2026-12-28"); assert.equal(reads, 1);
  // Six hours later it is read again; a failure keeps the rates there are, and is tried again in ten minutes.
  at = start + 6 * 3600_000; answer = async () => { throw Error("down"); }; assert.equal(rates.current().date, "2026-12-28"); await rates.settled(); assert.equal(rates.current().date, "2026-12-28"); assert.equal(reads, 2);
  for (const broken of [reply("", false), reply("x".repeat(70_000)), reply(file("2026-12-29", {JPY: 9}))]) { at += 10 * 60_000; answer = async () => broken; rates.current(); await rates.settled(); assert.equal(rates.current().date, "2026-12-28"); }
  at += 10 * 60_000; answer = async () => reply(file("2026-12-22")); rates.current(); await rates.settled(); assert.equal(rates.current().date, "2026-12-28", "never an older day");
  at += 6 * 3600_000; answer = async () => reply(file("2026-12-29")); rates.current(); await rates.settled(); assert.equal(rates.current().date, "2026-12-29"); assert.equal(reads, 7);
});

test("a file too long is dropped as it arrives, never read to its end", async () => {
  let sent = 0; const endless = new ReadableStream({pull(c) { sent += 16_000; c.enqueue(new Uint8Array(16_000)); }});
  const rates = createRates({now: () => NOW, enabled: () => true, fetch: async () => new Response(endless)}); rates.current(); await rates.settled();
  assert.equal(rates.current(), FALLBACK_RATES); assert.ok(sent <= 112_000, sent + " bytes");
});

test("only the live server asks the bank, and the page passes its rates on", () => {
  const {usdRates} = require("../src/lib/pokemon/usdRatesServer.cjs"); assert.equal(usdRates.current(), FALLBACK_RATES); assert.equal(usdRates.settled(), null);
  assert.match(fs.readFileSync(path.resolve(__dirname, "../src/app/creator/pokemon-collector/shopper/page.tsx"), "utf8"), /rates=\{[^}]*usdRates\.current\(\)\}/);
});
