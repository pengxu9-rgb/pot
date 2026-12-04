"use strict";
// Server-side PokeInvest read for one catalog card (product owner, 2026-11-22: "Build the PokeInvest reference value").
// Up to four keyless searches (narrowest first), then one keyed price read; never a retry. Answers stay in this process's memory for ten
// minutes at most (the free plan allows 1,000 calls a month; the beta app runs one instance, so 25 keyed reads a day is the cap) and are never written to chat history or passed to
// agents: PokeInvest's terms forbid redistribution, and its free key asks for "Prices by PokeInvest" wherever shown.
const {lookupPlan, pickCandidate, sameCard, referenceValues, MIN_SALES, MAX_WINDOW_DAYS, PAGE} = require("./pokeinvestMatch.cjs");
const ORIGIN = "https://www.pokeinvest.io";
const TTL_MS = 10 * 60000, MAX_CACHE = 500, DAILY_KEYED = 25, CALL_MS = 10000, MAX_BYTES = 524288;
const {editionChoices, historyGradeValid, weeklyMedians} = require("./pokeinvestHistory.cjs");
const fail = (code, extra = {}) => { throw Object.assign(Error(code), {code, ...extra}); };
const cache = new Map(), inflight = new Map();
// keyedToday counts keyed reads this UTC day in this instance; a rejected key switches the feature off for the day.
let day = "", keyedToday = 0, keyRejectedDay = "";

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

async function readJson(response, signal, call, started, clock) {
  const reader = response.body?.getReader(); if (!reader) fail("pokeinvest_unavailable");
  let length = 0; const parts = [];
  try { for (;;) { signal.throwIfAborted(); const r = await reader.read(); if (r.done) break; length += r.value.byteLength; if (length > MAX_BYTES) { void reader.cancel(); fail("pokeinvest_unavailable"); } parts.push(r.value); } }
  catch (e) { if (e?.code === "pokeinvest_unavailable") throw e; void reader.cancel().catch(() => {}); logRefusal(call, "body", response.status, started, clock); fail("pokeinvest_unavailable"); }
  finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { fail("pokeinvest_unavailable"); }
}
const drain = response => { try { void response.body?.cancel().catch(() => {}); } catch {} };

async function get(path, {call, key, signal, fetchImpl, clock}) {
  const c = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(CALL_MS)]), started = clock();
  let response;
  try {
    response = await fetchImpl(ORIGIN + path, {method: "GET", redirect: "error", cache: "no-store", credentials: "omit", signal: c,
      headers: {Accept: "application/json", "User-Agent": "pot-card-shopper/1", ...(key ? {"X-API-Key": key} : {})}});
  } catch (e) { if (signal?.aborted) throw e; logRefusal(call, "network", null, started, clock); fail("pokeinvest_unavailable"); }
  if (response.status === 404) { drain(response); return null; }
  if (!response.ok) {
    drain(response);
    logRefusal(call, response.status === 429 ? "rate_limited" : response.status === 401 ? "key_rejected" : "unavailable", response.status, started, clock);
    fail(response.status === 429 ? "pokeinvest_rate_limited" : response.status === 401 ? "pokeinvest_key_rejected" : "pokeinvest_unavailable");
  }
  return readJson(response, c, call, started, clock);
}

function result(card, status, extra = {}, now) {
  return {schema: "pot.sold-reference.v1", card_id: card.card_id, status, checked_at: new Date(now).toISOString(), currency: "USD",
    basis: "completed_sales", rule: {min_sales: MIN_SALES, max_window_days: MAX_WINDOW_DAYS},
    source: {name: "PokeInvest", attribution: "Prices by PokeInvest", url: ORIGIN}, ...extra};
}

// card: the liveCatalog card record; setName: its set name; detail: the catalog card detail (review state, facets).
// One read per card at a time: a second caller for the same card waits for the first answer.
function reference(card, options = {}) {
  if (!card?.card_id) fail("catalog_record_unavailable");
  const clock = options.clock || Date.now, now = clock(), key = JSON.stringify([card.card_id, options.edition, options.historyGrade]), hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return Promise.resolve(hit.value);
  if (inflight.has(key)) return inflight.get(key);
  const run = read(card, {...options, clock, key}).finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

async function read(card, {setName = null, detail = null, fetchImpl = fetch, env = process.env, clock, edition, historyGrade, readCard, key}) {
  const now = clock();
  const remember = value => { cache.delete(key); cache.set(key, {at: now, value}); while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value); return value; };
  const choices = editionChoices(card, detail);
  if ((edition !== undefined && !Object.hasOwn(choices, edition)) || (historyGrade !== undefined && !historyGradeValid(historyGrade))) fail("invalid_commerce_request");
  const fields = {edition_choices: Object.keys(choices), ...(edition ? {edition} : {})};
  const lookup = edition && choices[edition] !== card.card_id ? await readCard(choices[edition]) : detail;
  if (edition && (lookup?.card?.card_id !== choices[edition] || ["set_code","collector_number","language","name"].some(k=>lookup.card[k] !== card[k]))) fail("catalog_record_unavailable");
  const plan = lookupPlan(edition ? lookup.card : card, lookup?.set?.name || setName, lookup, {unlimitedReference: edition === "unlimited"});
  if (plan.refused) return remember(result(card, "no_match", {...fields,reason: plan.refused}, now));
  // Bound by its own time limit, not one shopper's request: a second shopper may be waiting on this answer.
  const search = q => get(`/api/search?${new URLSearchParams({q, limit: "25"})}`, {call: "search", fetchImpl, clock});
  // Narrowest search first; a later one runs only if the earlier found no such card (all keyless).
  let pick = {refused: "not_found"};
  let listingPage = null;
  for (const q of plan.queries) {
    const cards = (await search(q))?.cards;
    pick = pickCandidate(plan, cards);
    if (pick.id) {
      const url = cards.find(candidate=>candidate?.id === pick.id)?.page_url;
      if (typeof url === "string" && PAGE.test(url)) listingPage = url;
    }
    if (pick.refused !== "not_found") break;
  }
  // Two specific provider records were checked against the released English #21 card.
  // A new or replaced source ID must be reviewed before it can drive this edition choice.
  if (edition && card.card_id === "en:BASE5:021/082:normal" && pick.id &&
      pick.id !== (edition === "unlimited" ? "pi_48959" : "pi_48961")) pick = {refused:"not_found"};
  if (pick.refused) return remember(result(card, "no_match", {...fields,reason: pick.refused}, now));
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== day) { day = today; keyedToday = 0; }
  if (keyRejectedDay === today) fail("pokeinvest_unavailable");
  if (keyedToday >= DAILY_KEYED) fail("pokeinvest_daily_limit");
  keyedToday++;
  // The keyed read is paid for once started: it runs to its own time limit even if the shopper leaves, and its
  // answer is kept for the next ten minutes.
  let prices;
  // PokeInvest uses RAW in both the query and the returned grade groups.
  const providerGrade = historyGrade === "Ungraded" ? "RAW" : historyGrade;
  const path = providerGrade ? `/api/price-history/${pick.id}?${new URLSearchParams({grade: providerGrade})}` : `/api/prices/${pick.id}`;
  try { prices = await get(path, {call: historyGrade ? "price-history" : "prices", key: env.POKEINVEST_API_KEY, fetchImpl, clock}); }
  catch (e) { if (e?.code === "pokeinvest_key_rejected") { keyRejectedDay = today; fail("pokeinvest_unavailable"); } throw e; }
  if (!prices || prices.pokeinvest_id !== pick.id || !sameCard(plan, prices)) return remember(result(card, "no_match", {...fields,reason: "not_found"}, now));
  if (historyGrade) {
    const points = weeklyMedians(prices, providerGrade, now);
    if (!points) fail("pokeinvest_unavailable");
    return remember(result(card, "matched", {...fields, pokeinvest: {id: pick.id, name: prices.name, set: plan.set, page_url: listingPage},
      history: {grade: historyGrade, points}}, now));
  }
  const values = referenceValues(prices);
  if (!values) fail("pokeinvest_unavailable");
  const page = typeof prices.page_url === "string" && PAGE.test(prices.page_url) ? prices.page_url : null;
  return remember(result(card, "matched", {...fields,pokeinvest: {id: pick.id, name: String(prices.name).slice(0, 120), set: plan.set, page_url: page}, values}, now));
}

const _reset = () => { cache.clear(); inflight.clear(); day = ""; keyedToday = 0; keyRejectedDay = ""; };
module.exports = {enabled, reference, ORIGIN, TTL_MS, DAILY_KEYED, _reset};
