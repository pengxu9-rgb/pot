'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const sources = ['ebay_us', 'snkrdunk', 'mercari'];
const catalogStates = ['verified', 'unverified', 'absent', 'unmeasured'];
const selections = ['shopper_search', 'marketplace_listing', 'marketplace_product', 'curated_qa', 'catalog_control'];
const retrievals = ['retrieved', 'no_result', 'not_retrievable', 'not_attempted'];
const identityStates = ['exact', 'coordinates_only', 'wrong', 'contradictory', 'unknown'];
const stages = ['search', 'listing_detail'];
const scopeStates = ['single', 'bundle', 'unknown'];
const availableStates = ['available', 'sold', 'unknown'];
const gradeKinds = ['slab', 'raw', 'unknown'];

function counts(rows, values, key) {
  return Object.fromEntries(values.map(value => [value, rows.filter(row => row[key] === value).length]));
}

function completeEvidence(row) {
  return typeof row?.ref === 'string' && row.ref.trim() && typeof row.detail === 'string' && row.detail.trim();
}

function countOf(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.+(?:Z|[+-]\d{2}:\d{2}))?$/.test(value) && Number.isFinite(Date.parse(value));
}

function gradeKey(listing) {
  if (listing.grade_kind === 'slab' && listing.grader && listing.grade) {
    return ['slab', listing.grader.toUpperCase(), listing.grade, (listing.special_label || '').toLowerCase()].join(':');
  }
  if (listing.grade_kind === 'raw' && listing.condition) return 'raw:' + listing.condition.trim().toLowerCase();
  return null;
}

function validateCohort(cohort) {
  assert.equal(cohort?.schema, 'pot.marketplace-card-cohort.v1');
  assert.equal(cohort.cards?.length, 100, 'Expected 100 distinct Japanese card identity targets');
  const cards = new Map();
  for (const card of cohort.cards) {
    assert(card.card_id?.startsWith(`ja:${card.set_code}:${card.collector_number}:`), 'Card ID does not match its coordinates');
    assert(card.language === 'ja' && card.name && card.set_code && card.collector_number, 'Incomplete Japanese identity');
    assert(!cards.has(card.card_id), 'Duplicate identity ' + card.card_id);
    assert(catalogStates.includes(card.catalog_status) && selections.includes(card.selection), 'Unrecognized cohort state');
    assert(Array.isArray(card.case_types) && card.case_types.length && completeEvidence(card.evidence), 'Missing cohort provenance');
    cards.set(card.card_id, card);
  }
  return cards;
}

function validateAttempt(row, cards) {
  assert(cards.has(row?.card_id), 'Observation of identity outside the cohort ' + row?.card_id);
  assert(sources.includes(row.source) && stages.includes(row.stage) && retrievals.includes(row.result), 'Unknown retrieval state');
  assert(['observed', 'control'].includes(row.kind) && timestamp(row.date) && completeEvidence(row), 'Missing observation provenance');
  const listings = row.listings ?? [];
  assert(Array.isArray(listings), 'Expected reviewed listing array');
  const ids = new Set();
  for (const listing of listings) {
    assert(typeof listing.id === 'string' && listing.id && !ids.has(listing.id), 'Missing or duplicate listing ID within an observation');
    assert(identityStates.includes(listing.identity) && scopeStates.includes(listing.scope), 'Unknown listing adjudication');
    assert(gradeKinds.includes(listing.grade_kind) && availableStates.includes(listing.availability), 'Unknown grade or availability state');
    ids.add(listing.id);
  }
  // A source may allow retaining aggregate assessments without raw listing IDs or titles.
  const aggregate = row.aggregate ?? {};
  assert(Object.entries(aggregate).every(([kind, n]) => identityStates.includes(kind) && countOf(n)), 'Invalid aggregate adjudication');
  const aggregateCount = Object.values(aggregate).reduce((sum, count) => sum + count, 0);
  assert(row.returned == null || countOf(row.returned) && row.returned >= listings.length + aggregateCount, 'Invalid returned count');
  assert(row.result === 'retrieved' || !listings.length && !aggregateCount && !row.returned, 'Unretrieved response contains listings');
  return {...row, listings, aggregate};
}

function newest(attempts, group = row => row.stage) {
  const latest = new Map();
  for (const row of attempts) {
    const key = JSON.stringify([row.source, group(row), row.card_id]);
    const prior = latest.get(key);
    if (prior) assert(Date.parse(prior.date) !== Date.parse(row.date), 'Ambiguous latest observation for ' + key);
    if (!prior || Date.parse(prior.date) < Date.parse(row.date)) latest.set(key, row);
  }
  return [...latest.values()];
}

function sourceScore(rows, total) {
  const retrieved = rows.filter(row => row.result === 'retrieved');
  const assessed = retrieved.flatMap(row => row.listings);
  const identity = counts(assessed, identityStates, 'identity');
  let returned = 0;
  let returned_count_missing = 0;
  for (const row of retrieved) {
    for (const [kind, count] of Object.entries(row.aggregate)) identity[kind] += count;
    if (row.returned == null) returned_count_missing++;
    else returned += row.returned;
  }
  const classified = Object.values(identity).reduce((sum, count) => sum + count, 0);
  const countWithBreakdown = retrieved.filter(row => row.returned != null)
    .reduce((sum, row) => sum + row.listings.length + Object.values(row.aggregate).reduce((a,b) => a+b, 0), 0);
  return {
    cohort: total,
    unmeasured: total - rows.length,
    ...counts(rows, retrievals, 'result'),
    returned_where_count_recorded: returned,
    retrievals_without_return_count: returned_count_missing,
    returned_without_identity_assessment_where_count_recorded: returned - countWithBreakdown,
    identity_assessment: {...identity, classified},
    listing_scope: counts(assessed, scopeStates, 'scope'),
    listing_grade_kind: counts(assessed, gradeKinds, 'grade_kind'),
    identities_with_exact_single: retrieved.filter(row => row.listings.some(listing => listing.identity === 'exact' && listing.scope === 'single')).map(row => row.card_id),
  };
}

function gradePairs(rows) {
  const windows = new Map();
  for (const row of newest(rows.filter(row => row.batch && ['retrieved', 'no_result'].includes(row.result))
    , row => row.batch)) {
    const key = JSON.stringify([row.card_id, row.batch]);
    if (!windows.has(key)) windows.set(key, []);
    windows.get(key).push(row);
  }
  const paired = new Set();
  const availableGroups = new Map();
  const pairedWindows = [];
  for (const window of windows.values()) {
    for (const [index, first] of window.entries()) {
      for (const second of window.slice(index + 1)) {
        const grades = [first, second].map(row => new Set(row.listings
          .filter(listing => listing.identity === 'exact' && listing.scope === 'single' && listing.availability === 'available')
          .map(gradeKey).filter(Boolean)));
        const shared = [...grades[0]].filter(grade => grades[1].has(grade));
        paired.add(first.card_id);
        pairedWindows.push({card_id:first.card_id, batch:first.batch, sources:[first.source, second.source].sort(), cohorts:shared});
        if (shared.length) {
          if (!availableGroups.has(first.card_id)) availableGroups.set(first.card_id, new Set());
          for (const grade of shared) availableGroups.get(first.card_id).add(grade);
        }
      }
    }
  }
  return {
    paired_same_window_searches: [...paired],
    paired_windows: pairedWindows,
    available_equivalent_offers: [...availableGroups].map(([card_id, cohorts]) => ({card_id, cohorts:[...cohorts]})),
  };
}

function quoteScore(quotes, attempts, cards) {
  const reviewed = [];
  for (const quote of quotes) {
    assert(cards.has(quote.card_id) && quote.provider === 'buyship_uat' && sources.includes(quote.source), 'Unsupported quote evidence');
    assert(timestamp(quote.date) && completeEvidence(quote), 'Missing quote provenance');
    assert(typeof quote.listing_id === 'string' && quote.listing_id && countOf(quote.quantity) && quote.quantity > 0 &&
      typeof quote.destination === 'string' && quote.destination, 'Missing selected quote identity');
    const selected = attempts.some(row => row.card_id === quote.card_id && row.source === quote.source &&
      row.result === 'retrieved' && Date.parse(row.date) <= Date.parse(quote.date) && row.listings.some(listing => listing.id === quote.listing_id));
    const status = !quote.returned_listing_id || quote.returned_quantity == null ? 'unresolved' :
      (quote.listing_id !== quote.returned_listing_id || quote.quantity !== quote.returned_quantity) ? 'mismatch' :
      !selected ? 'missing_listing_observation' :
      countOf(quote.total_minor) && /^[A-Z]{3}$/.test(quote.currency) ? 'same_selected_listing' : 'unresolved';
    reviewed.push({...quote, status});
  }
  return {assessed: reviewed.length, ...counts(reviewed, ['same_selected_listing', 'unresolved', 'mismatch', 'missing_listing_observation'], 'status'), reviewed};
}

function score(cohort, evidence) {
  const cards = validateCohort(cohort);
  assert.equal(evidence?.schema, 'pot.marketplace-card-observations.v1');
  const all = evidence.attempts.map(attempt => validateAttempt(attempt, cards));
  const attempts = all.filter(attempt => attempt.kind === 'observed');
  const observed = newest(attempts);
  const search = observed.filter(row => row.stage === 'search');
  const detail = observed.filter(row => row.stage === 'listing_detail');
  const summarize = rows => Object.fromEntries(sources.map(source => [source, sourceScore(rows.filter(row => row.source === source), cards.size)]));
  const catalog = [...cards.values()];
  return {
    schema: 'pot.marketplace-card-identity-benchmark-result.v1',
    cohort_size: cards.size,
    cohort_selection: counts(catalog, selections, 'selection'),
    catalog_status: counts(catalog, catalogStates, 'catalog_status'),
    case_types: Object.fromEntries([...new Set(catalog.flatMap(card => card.case_types))].sort().map(caseType => [caseType, catalog.filter(card => card.case_types.includes(caseType)).length])),
    observed_searches: summarize(search),
    observed_listing_detail_reads: summarize(detail),
    equivalent_offers: gradePairs(attempts.filter(row => row.stage === 'search')),
    buyship_test_quotes: quoteScore(evidence.quotes, attempts, cards),
    recorded_controls: all.length - attempts.length,
    superseded_observations: attempts.length - observed.length,
    by_identity: catalog.map(card => ({
      card_id: card.card_id,
      catalog_status: card.catalog_status,
      retrieval: Object.fromEntries(sources.map(source => {
        const row = search.find(attempt => attempt.source === source && attempt.card_id === card.card_id);
        return [source, row ? {result: row.result, returned: row.returned ?? null, date: row.date, ref: row.ref} : {result: 'unmeasured'}];
      })),
    })),
  };
}

if (require.main === module) {
  const details=path.join(__dirname,'../docs/review/marketplace-card-identity');
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const [cohort=path.join(details,'cohort.json'), evidence=path.join(details,'observations.json')]=process.argv.slice(2);
  process.stdout.write(JSON.stringify(score(read(cohort),read(evidence)),null,2)+'\n');
}
module.exports={score};
