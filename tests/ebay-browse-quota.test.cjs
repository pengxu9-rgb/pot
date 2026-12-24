'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBetaQuota } = require('../src/lib/pokemon/betaQuota.cjs');
const { PROVIDER_CALLS_PER_SEARCH: N } = require('../src/lib/pokemon/ebaySearchConfig.cjs');

test('one search costs a token call, a search call and one detail call per listing', () => assert.equal(N, 12));

const config = { scope: 'beta', bucket: 'synthetic-quota', namespace: 'beta-v1' };
const ebayKey = 'beta-v1/rate/ebay-browse.json';
const principal = 'a'.repeat(64);
const secondPrincipal = 'b'.repeat(64);
const ebayAccountKey = 'beta-v1/rate/ebay-account-' + principal + '.json';
const secondAccountKey = 'beta-v1/rate/ebay-account-' + secondPrincipal + '.json';
const defaultPolicy = { minute: 3 * N, day: 6 * N };
const code = expected => error => error.code === expected;

function storage() {
  const rows = new Map();
  const operations = [];
  const backend = {
    async read(key) {
      operations.push(['read', key]);
      return structuredClone(rows.get(key) || null);
    },
    async write(key, value, generation) {
      operations.push(['write', key, generation]);
      if ((rows.get(key)?.generation || '0') !== generation) {
        operations.push(['conflict', key, generation]);
        throw Object.assign(Error('state_version_conflict'), { code: 'state_version_conflict' });
      }
      const next = String(Number(generation) + 1);
      rows.set(key, { generation: next, value: structuredClone(value) });
      return next;
    },
  };
  return { rows, operations, backend };
}

function quota(backend, overrides = {}) {
  return createBetaQuota({ config, backend, now: () => 600_000, ebayPolicy: defaultPolicy, ...overrides });
}

test('regular eBay admits exactly one search of calls against its own account and global objects', async () => {
  const s = storage();
  const limits = { minute: N, day: 4 * N };
  const q = quota(s.backend, { ebayPolicy: limits });
  limits.minute = 4 * N;
  await q.admitEbay({ principal });
  await assert.rejects(q.admitEbay({ principal }), code('beta_usage_limit'));
  await q.admit(principal);
  const expected = { minute: 10, day: 0, minuteCount: N, dayCount: N };
  assert.deepEqual(s.rows.get(ebayKey).value, expected);
  assert.deepEqual(s.rows.get(ebayAccountKey).value, expected);
  assert.equal(s.rows.get('beta-v1/rate/global.json').value.minuteCount, 1);
  assert.equal(s.rows.get('beta-v1/rate/account-' + principal + '.json').value.dayCount, 8, 'one counted block, apart from eBay');
});

test('regular eBay requires explicit valid limits and absent policy consumes no storage', async () => {
  const s = storage();
  const q = createBetaQuota({ config, backend: s.backend });
  await assert.rejects(q.admitEbay({ principal }), error => error.code === 'beta_limit_unavailable' && error.reason === 'ebay_policy_missing');
  for (const invalid of [null, {}, { minute: N }, { minute: N - 1, day: N }, { minute: N, day: N - 1 }, { minute: 5, day: 100 },
    { minute: N + 0.5, day: 2 * N }, { minute: String(N), day: 2 * N }, { minute: N, day: Infinity },
    { minute: Number.MAX_SAFE_INTEGER + 1, day: 2 * N }]) {
    assert.throws(() => quota(s.backend, { ebayPolicy: invalid }), /invalid_ebay_quota_policy/);
  }
  assert.deepEqual(s.operations, []);
});

test('an invalid principal cannot create or probe quota keys', async () => {
  const s = storage();
  const q = quota(s.backend);
  for (const invalid of [undefined, null, principal.toUpperCase(), principal.slice(1), '../../global']) {
    await assert.rejects(q.admitEbay({ principal: invalid }), code('beta_account_required'));
  }
  assert.deepEqual(s.operations, []);
});

test('regular eBay minute and day allowances require space for a full reservation', async () => {
  const s = storage();
  let time = 600_000;
  const q = quota(s.backend, { now: () => time, ebayPolicy: { minute: 2 * N - 1, day: 2 * N + 1 } });
  await q.admitEbay({ principal });
  await assert.rejects(q.admitEbay({ principal }), error => error.code === 'beta_usage_limit' && error.retryAfter === 60);
  time += 60_000;
  await q.admitEbay({ principal });
  time += 60_000;
  await assert.rejects(q.admitEbay({ principal: secondPrincipal }), error => error.code === 'beta_usage_limit' && error.retryAfter === 85_680);
  assert.equal(s.rows.get(secondAccountKey).value.dayCount, N, 'partial account charge remains when the global cap rejects');
  time = 86_400_000;
  await q.admitEbay({ principal });
  assert.deepEqual(s.rows.get(ebayKey).value, { minute: 1440, day: 1, minuteCount: N, dayCount: N });
});

test('one eBay account is capped by the existing per-account allowance converted to calls', async () => {
  const s = storage();
  let time = 600_000;
  const q = quota(s.backend, { now: () => time, ebayPolicy: { minute: 1000, day: 5000 } });
  s.rows.set(ebayAccountKey, { generation: '1', value: { minute: 10, day: 0, minuteCount: 29 * N, dayCount: 298 * N } });
  await q.admitEbay({ principal });
  await assert.rejects(q.admitEbay({ principal }), code('beta_usage_limit'));
  time += 60_000;
  await q.admitEbay({ principal });
  await assert.rejects(q.admitEbay({ principal }), code('beta_usage_limit'));
  assert.equal(s.rows.get(ebayAccountKey).value.dayCount, 300 * N);
  assert.equal(s.rows.get(ebayKey).value.dayCount, 2 * N);
  await q.admitEbay({ principal: secondPrincipal });
  assert.equal(s.rows.get(secondAccountKey).value.dayCount, N);
});

test('independent replicas with the same principal cannot overrun the account CAS allowance', async () => {
  const s = storage();
  const options = { ebayPolicy: { minute: N, day: 2 * N } };
  const replicas = [quota(s.backend, options), quota(s.backend, options)];
  const outcomes = await Promise.allSettled(replicas.map(replica => replica.admitEbay({ principal })));
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'beta_usage_limit');
  assert.equal(s.rows.get(ebayKey).value.minuteCount, N);
  assert.equal(s.rows.get(ebayAccountKey).value.minuteCount, N);
  assert.deepEqual(s.operations.filter(([operation]) => operation === 'conflict'), [['conflict', ebayAccountKey, '0']]);
});

test('replicas with different accounts share the eBay global CAS limit and leave ordinary counters untouched', async () => {
  const s = storage();
  const options = { ebayPolicy: { minute: N, day: 2 * N } };
  const replicas = [quota(s.backend, options), quota(s.backend, options)];
  const outcomes = await Promise.allSettled([replicas[0].admitEbay({ principal }), replicas[1].admitEbay({ principal: secondPrincipal })]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'beta_usage_limit');
  assert.deepEqual(s.operations.filter(([operation]) => operation === 'conflict'), [['conflict', ebayKey, '0']]);
  for (const key of [ebayAccountKey, secondAccountKey, ebayKey]) assert.equal(s.rows.get(key).value.minuteCount, N);
  assert.deepEqual(new Set(s.rows.keys()), new Set([ebayAccountKey, secondAccountKey, ebayKey]));
  await replicas[0].admit(principal);
  assert.equal(s.rows.get('beta-v1/rate/global.json').value.minuteCount, 1);
});

test('a known metadata/media generation race retries and charges the current minute after the read', async () => {
  const s = storage();
  let reads = 0;
  let time = 599_900;
  const backend = {
    ...s.backend,
    async read(...args) {
      const row = await s.backend.read(...args);
      if (++reads === 1) throw Object.assign(Error('state_version_conflict'), { code: 'state_version_conflict' });
      time += 200;
      return row;
    },
  };
  await quota(backend, { now: () => time }).admitEbay({ principal });
  assert.deepEqual(s.operations, [['read', ebayAccountKey], ['read', ebayAccountKey], ['write', ebayAccountKey, '0'],
    ['read', ebayKey], ['write', ebayKey, '0']]);
  assert.deepEqual(s.rows.get(ebayKey).value, { minute: 10, day: 0, minuteCount: N, dayCount: N });
});

test('aborting an active read prevents a new quota write', async () => {
  const s = storage();
  const stop = new AbortController();
  const backend = {
    ...s.backend,
    async read(...args) {
      const row = await s.backend.read(...args);
      stop.abort();
      return row;
    },
  };
  const q = quota(backend);
  await assert.rejects(q.admitEbay({ principal, signal: stop.signal }), code('catalog_cancelled'));
  assert.deepEqual(s.operations, [['read', ebayAccountKey]]);
});

test('an unknown write outcome is charged once and never retried or refunded', async () => {
  const s = storage();
  const events = [];
  const backend = {
    ...s.backend,
    async write(...args) {
      await s.backend.write(...args);
      throw Object.assign(Error('private storage error'), { code: 'unknown write' });
    },
  };
  const q = quota(backend, { onFailure: event => events.push(event) });
  await assert.rejects(q.admitEbay({ principal }));
  assert.deepEqual(s.operations, [['read', ebayAccountKey], ['write', ebayAccountKey, '0']]);
  assert.equal(s.rows.get(ebayAccountKey).value.minuteCount, N);
  assert.deepEqual(events, [{ stage: 'reservation', policy: 'ebay-account', code: 'state_unavailable', duration_ms: 0 }]);
});

test('a completed write after the deadline stays charged and the request is denied', async () => {
  const s = storage();
  let time = 600_000;
  const backend = {
    ...s.backend,
    async write(...args) {
      const generation = await s.backend.write(...args);
      time += 8000;
      return generation;
    },
  };
  const q = quota(backend, { now: () => time });
  await assert.rejects(q.admitEbay({ principal }), error => error.code === 'beta_limit_unavailable' && error.reason === 'deadline');
  assert.equal(s.rows.get(ebayAccountKey).value.dayCount, N);
  assert.equal(s.rows.has(ebayKey), false);
});

test('three-listing pages reserve five calls across shoppers and never overspend the shared minute', async () => {
  const {regularEbaySearchPolicy} = require('../src/lib/pokemon/ebaySearchConfig.cjs');
  const {permanentSearchEnv} = require('./helpers/ebay-permanent-search.cjs');
  const env = {...permanentSearchEnv(), POT_EBAY_SEARCH_API_LIMIT_PER_MINUTE:'60',
    POT_EBAY_SEARCH_API_LIMIT_PER_DAY:'1200', POT_EBAY_SEARCH_LISTINGS_PER_SEARCH:'3'};
  const policy = regularEbaySearchPolicy(env);
  assert.deepEqual(policy, {minute:60, day:1200, pageSize:3});
  for (const invalid of ['0','11','03','',' 3','1.5'])
    assert.equal(regularEbaySearchPolicy({...env,POT_EBAY_SEARCH_LISTINGS_PER_SEARCH:invalid}), null);
  const s = storage();
  const q = quota(s.backend, {ebayPolicy:policy});
  const buyers = Array.from({length:12}, (_, i) => i.toString(16).repeat(64));
  await Promise.all(buyers.slice(0,5).map(principal => q.admitEbay({principal})));
  for (const principal of buyers.slice(5)) await q.admitEbay({principal});
  assert.equal(s.rows.get(ebayKey).value.minuteCount, 60);
  await assert.rejects(q.admitEbay({principal}), code('beta_usage_limit'));
});
