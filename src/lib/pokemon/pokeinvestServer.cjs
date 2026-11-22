"use strict";
// Server-side PokeInvest read for one catalog card (product owner, 2026-11-22: "Build the PokeInvest reference value").
// One keyless search, then one keyed price read; never a retry. Answers stay in this process's memory for ten
// minutes at most (the free plan allows 1,000 calls a month) and are never written to chat history or passed to
// agents: PokeInvest's terms forbid redistribution, and its free key asks for "Prices by PokeInvest" wherever shown.
const {lookupPlan, pickCandidate, referenceValues, MIN_SALES, MAX_WINDOW_DAYS, PAGE} = require("./pokeinvestMatch.cjs");
const ORIGIN = "https://www.pokeinvest.io";
const TTL_MS = 10 * 60000, MAX_CACHE = 500, DAILY_KEYED = 30, CALL_MS = 10000, MAX_BYTES = 524288;
const fail = (code, extra = {}) => { throw Object.assign(Error(code), {code, ...extra}); };
const cache = new Map();
let day = "", keyedToday = 0;

function enabled(env = process.env) {
  const v = env.POKEMON_POKEINVEST_ENABLED;
  if (v === undefined || v === "false") return false;
  if (v !== "true") fail("invalid_pokeinvest_configuration");
  if (!require("./betaScope.cjs").betaScope(env)?.readOnlyCrawl) fail("pokeinvest_private_scope_required");
  if (!/^[A-Za-z0-9_\-]{16,128}$/.test(env.POKEINVEST_API_KEY || "")) fail("pokeinvest_not_configured");
  return true;
}

// One line per failed read: which call, the HTTP status and how long it took, never bodies or the key.
function logRefusal(call, outcome, status, started, clock) {
  try { console.warn(JSON.stringify({kind: "pokeinvest_read", call, outcome, http: Number.isInteger(status) ? status : null, duration_ms: Math.max(0, clock() - started)})); } catch {}
}

async function readJson(response, signal) {
  const reader = response.body?.getReader(); if (!reader) fail("pokeinvest_unavailable");
  let length = 0; const parts = [];
  try { for (;;) { signal.throwIfAborted(); const r = await reader.read(); if (r.done) break; length += r.value.byteLength; if (length > MAX_BYTES) { void reader.cancel(); fail("pokeinvest_unavailable"); } parts.push(r.value); } }
  finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { fail("pokeinvest_unavailable"); }
}

async function get(path, {call, key, signal, fetchImpl, clock}) {
  const c = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(CALL_MS)]), started = clock();
  let response;
  try {
    response = await fetchImpl(ORIGIN + path, {method: "GET", redirect: "error", cache: "no-store", credentials: "omit", signal: c,
      headers: {Accept: "application/json", "User-Agent": "pot-card-shopper/1", ...(key ? {"X-API-Key": key} : {})}});
  } catch (e) { if (signal?.aborted) throw e; logRefusal(call, "network", null, started, clock); fail("pokeinvest_unavailable"); }
  if (response.status === 404) return null;
  if (!response.ok) { logRefusal(call, response.status === 429 ? "rate_limited" : "unavailable", response.status, started, clock); fail(response.status === 429 ? "pokeinvest_rate_limited" : "pokeinvest_unavailable"); }
  return readJson(response, c);
}

function result(card, status, extra = {}, now) {
  return {schema: "pot.sold-reference.v1", card_id: card.card_id, status, checked_at: new Date(now).toISOString(), currency: "USD",
    basis: "completed_sales", rule: {min_sales: MIN_SALES, max_window_days: MAX_WINDOW_DAYS},
    source: {name: "PokeInvest", attribution: "Prices by PokeInvest", url: ORIGIN}, ...extra};
}

// card: the liveCatalog card record; setName: its set name from the same record.
async function reference(card, {setName = null, signal, fetchImpl = fetch, env = process.env, clock = Date.now} = {}) {
  if (!card?.card_id) fail("catalog_record_unavailable");
  const now = clock(), hit = cache.get(card.card_id);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const remember = value => { cache.delete(card.card_id); cache.set(card.card_id, {at: now, value}); while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value); return value; };
  const plan = lookupPlan(card, setName);
  if (plan.refused) return remember(result(card, "no_match", {reason: plan.refused}, now));
  const found = await get(`/api/search?${new URLSearchParams({q: plan.query, limit: "25"})}`, {call: "search", signal, fetchImpl, clock});
  const pick = pickCandidate(plan, found?.cards);
  if (pick.refused) return remember(result(card, "no_match", {reason: pick.refused}, now));
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== day) { day = today; keyedToday = 0; }
  if (keyedToday >= DAILY_KEYED) fail("pokeinvest_daily_limit");
  keyedToday++;
  const prices = await get(`/api/prices/${pick.id}`, {call: "prices", key: env.POKEINVEST_API_KEY, signal, fetchImpl, clock});
  if (!prices || prices.pokeinvest_id !== pick.id) return remember(result(card, "no_match", {reason: "not_found"}, now));
  const values = referenceValues(prices);
  if (!values) fail("pokeinvest_unavailable");
  const page = typeof prices.page_url === "string" && PAGE.test(prices.page_url) ? prices.page_url : null;
  return remember(result(card, "matched", {pokeinvest: {id: pick.id, name: String(prices.name || "").slice(0, 120), set: plan.set, page_url: page}, values}, now));
}

const _reset = () => { cache.clear(); day = ""; keyedToday = 0; };
module.exports = {enabled, reference, ORIGIN, TTL_MS, DAILY_KEYED, _reset};
