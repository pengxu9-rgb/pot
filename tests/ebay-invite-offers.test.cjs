'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createEbayInviteOffers, createEbayInviteDeletionGuard } = require('../src/lib/pokemon/ebayInviteOffers.cjs');
const { identityHash, identityKeyId, IDENTITY_SCHEMA } = require('../src/lib/pokemon/ebayDeletion.cjs');
const { GATE } = require('../src/lib/pokemon/ebayDeletionStore.cjs');
const { CONTROL, IDENTITIES } = require('../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const { firestoreMemory } = require('./helpers/ebay-firestore-memory.cjs');
const { KEY } = require('./helpers/ebay-memory.cjs');
const { permanentSearchEnv } = require('./helpers/ebay-permanent-search.cjs');

const NOW = 1900000000000;
const disabled = { code: 'ebay_invite_offers_disabled' };
const unavailable = { code: 'ebay_invite_offers_unavailable' };
const at = milliseconds => new Date(NOW + milliseconds).toISOString();
const query = 'Pikachu 58/102 Pokémon';
const syntheticToken = 'v^1.1#i^1#t^synthetic-only=';
const idFor = n => String(120000000000 + n);
const sellerFor = n => `synthetic-immutable-${n}`;
const environment = overrides => ({
  POT_EBAY_INVITE_OFFERS_ENABLED: 'true',
  POT_EBAY_INVITE_OFFERS_READ_UNTIL: at(60_000),
  POT_EBAY_INVITE_OFFERS_REQUEST_BUDGET: '20',
  EBAY_PRODUCTION_APPROVED: 'true',
  EBAY_DISPLAY_APPROVED: 'true',
  EBAY_SOURCE_ACCESS_APPROVAL: 'synthetic-review',
  EBAY_CLIENT_ID: 'synthetic-app-id',
  EBAY_CLIENT_SECRET: 'synthetic-app-secret',
  ...overrides,
});
const summary = n => ({
  itemId: `v1|${idFor(n)}|0`, itemWebUrl: `https://www.ebay.com/itm/Original-Title/${idFor(n)}?campid=synthetic`,
  legacyItemId: idFor(n), title: 'untrusted summary title', seller: { username: sellerFor(n) },
});
const detail = (n, overrides) => ({
  ...summary(n), title: `Synthetic card ${n}`, condition: 'Graded', price: { value: `${n}.2`, currency: 'USD' },
  buyingOptions: ['FIXED_PRICE'], itemEndDate: at(1000), seller: { userId: sellerFor(n), username: 'synthetic-shared-alias' },
  categoryId: '183454', listingMarketplaceId: 'EBAY_US', localizedAspects: [{ name: 'Game', value: 'Pokémon TCG' }],
  image: { imageUrl: 'https://synthetic.invalid/not-requested' }, ...overrides,
});
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

function receipt(n) {
  const identityHashes = { userId: identityHash(sellerFor(n), KEY, 'userId'),
    username: identityHash('synthetic-shared-alias', KEY, 'username') };
  return { id: createHash('sha256').update(`synthetic-invite-receipt-${n}`).digest('hex'),
    identitySchema: IDENTITY_SCHEMA, identityKeyId: identityKeyId(KEY), identities: Object.values(identityHashes).sort(),
    identityHashes, eventDate: at(0) };
}

function fixture({ entries = [summary(2), summary(1), summary(3)], detailReply = n => json(detail(n)),
  overrides, oauthReply = () => json({ access_token: syntheticToken }), searchReply,
  restoreEpoch = 1, gateMode = 'open', gateMissing = false, gateGeneration = '12', lookupHook, now = () => NOW,
  reserveProviderCalls, log } = {}) {
  const db = firestoreMemory({ now, hook: lookupHook });
  db.put(CONTROL, { ...db.map.get(CONTROL).value, mode: 'open', restoreEpoch: 1 });
  let gate = gateMissing ? null : { generation: gateGeneration, value: { schema: 'pot.ebay-restore-gate.v2',
    identityKeyId: identityKeyId(KEY), mode: gateMode } };
  const queueReads = [];
  const queue = { read: async name => { assert.equal(name, GATE); queueReads.push(name); return gate; } };
  const guard = createEbayInviteDeletionGuard({ queue, ledger: db.ledger, hashKey: KEY, restoreEpoch });
  const calls = [];
  const fetchImpl = async (address, options) => {
    const url = new URL(address);
    assert.equal(url.origin, 'https://api.ebay.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    calls.push({ url, options });
    if (url.pathname === '/identity/v1/oauth2/token') return oauthReply(options.signal);
    if (url.pathname === '/buy/browse/v1/item_summary/search') return searchReply?.(options.signal) ?? json({ itemSummaries: entries });
    const match = /^\/buy\/browse\/v1\/item\/v1\|(12000000000[1-9])\|0$/.exec(decodeURIComponent(url.pathname));
    assert.ok(match);
    assert.deepEqual([...url.searchParams], [['fieldgroups', 'ADDITIONAL_SELLER_DETAILS']]);
    return detailReply(Number(match[1].slice(-1)), options.signal);
  };
  const provider = createEbayInviteOffers({ env: environment(overrides), fetchImpl, now, deletionGuard: guard, reserveProviderCalls, ...(log ? { log } : {}) });
  return { provider, calls, db, queueReads, setGate: next => { gate = next; } };
}

test('stays disabled without explicit display approval, review reference, credentials, budget and short future window', async () => {
  for (const overrides of [{ POT_EBAY_INVITE_OFFERS_ENABLED: undefined }, { EBAY_PRODUCTION_APPROVED: 'false' },
    { EBAY_DISPLAY_APPROVED: undefined }, { EBAY_SOURCE_ACCESS_APPROVAL: 'invalid review' }, { EBAY_CLIENT_ID: '' },
    { EBAY_CLIENT_SECRET: undefined }, { POT_EBAY_INVITE_OFFERS_REQUEST_BUDGET: '11' },
    { POT_EBAY_INVITE_OFFERS_REQUEST_BUDGET: '49' }, { POT_EBAY_INVITE_OFFERS_REQUEST_BUDGET: '012' }, { POT_EBAY_INVITE_OFFERS_READ_UNTIL: at(0) },
    { POT_EBAY_INVITE_OFFERS_READ_UNTIL: at(91 * 60_000) }, { POT_EBAY_INVITE_OFFERS_READ_UNTIL: '2030-03-17' }]) {
    const h = fixture({ overrides });
    await assert.rejects(h.provider.search(query), disabled);
    assert.equal(h.calls.length, 0);
    assert.equal(h.db.calls.length, 0);
  }
});

test('queries only fixed US Browse endpoints, retains original order and publishes a minimal DTO', async () => {
  const h = fixture();
  const { offers } = await h.provider.search(query);
  assert.deepEqual(offers, [2, 1, 3].map(n => ({ title: `Synthetic card ${n}`, priceMinor: n * 100 + 20,
    currency: 'USD', itemUrl: `https://www.ebay.com/itm/${idFor(n)}`, observedAt: at(0), condition: 'Graded' })));
  assert.equal(h.calls.length, 5);
  const [token, search, ...details] = h.calls;
  assert.equal(token.options.method, 'POST');
  assert.equal(token.options.headers.Authorization, `Basic ${Buffer.from('synthetic-app-id:synthetic-app-secret').toString('base64')}`);
  assert.deepEqual([...token.options.body], [['grant_type', 'client_credentials'], ['scope', 'https://api.ebay.com/oauth/api_scope']]);
  assert.deepEqual([...search.url.searchParams], [['q', query], ['limit', '10'], ['category_ids', '183454'],
    ['filter', 'buyingOptions:{FIXED_PRICE},deliveryCountry:US'],
    ['aspect_filter', 'categoryId:183454,Game:{Pokémon TCG}']]);
  for (const entry of [search, ...details]) {
    assert.equal(entry.options.method, 'GET');
    assert.deepEqual(entry.options.headers, { Authorization: `Bearer ${syntheticToken}`,
      'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US', Accept: 'application/json' });
    assert.equal(entry.options.body, undefined);
  }
  assert.ok(h.db.calls.every(({ action }) => action !== 'commit'));
});

test('regular mode reserves durable capacity before provider calls and keeps seller deletion filtering', async () => {
  let reservations = 0;
  const principal = 'a'.repeat(64);
  const h = fixture({
    overrides: { ...permanentSearchEnv(), EBAY_CLIENT_ID: undefined, EBAY_CLIENT_SECRET: undefined },
    reserveProviderCalls: async options => {
      assert.equal(options.principal, principal);
      assert.equal(h.calls.length, reservations * 5);
      reservations++;
    },
  });
  await h.db.ledger.accept(receipt(1));
  for (let search = 0; search < 2; search++) {
    assert.deepEqual((await h.provider.search(query, { principal })).offers.map(offer => offer.title),
      ['Synthetic card 2', 'Synthetic card 3']);
  }
  assert.equal(reservations, 2);
  assert.equal(h.calls.length, 10);
  assert.equal(h.calls[0].options.headers.Authorization,
    `Basic ${Buffer.from('synthetic-regular-client-id:synthetic-regular-client-secret').toString('base64')}`);
});

test('regular mode keeps eBay idle on deletion or quota failure and refuses incomplete configuration', async () => {
  const overrides = permanentSearchEnv();
  const denied = { code: 'beta_usage_limit', retryAfter: 30 };
  const blocked = fixture({ overrides, gateMissing: true, reserveProviderCalls: () => assert.fail('quota reached before gate') });
  const limited = fixture({ overrides, reserveProviderCalls: async () => { throw Object.assign(Error('limited'), denied); } });
  const withoutQuota = fixture({ overrides });
  const withoutCredentials = fixture({ overrides: { ...overrides, POT_EBAY_SEARCH_CLIENT_SECRET: undefined },
    reserveProviderCalls: () => assert.fail('quota reached without credentials') });
  await assert.rejects(blocked.provider.search(query), unavailable);
  await assert.rejects(limited.provider.search(query), denied);
  await assert.rejects(withoutQuota.provider.search(query), disabled);
  await assert.rejects(withoutCredentials.provider.search(query), disabled);
  for (const state of [blocked, limited, withoutQuota, withoutCredentials]) assert.equal(state.calls.length, 0);
});

test('holds back missing or ambiguous immutable seller IDs, even if search username resembles an ID', async () => {
  const h = fixture({ detailReply: n => json(n === 3 ? detail(n) : detail(n, { seller: { username: sellerFor(n), id: sellerFor(n) } })) });
  const { offers } = await h.provider.search(query);
  assert.deepEqual(offers.map(offer => offer.title), ['Synthetic card 3']);
});

test('matches stable seller ID against the real ledger index and leaves another seller with the same alias', async () => {
  const h = fixture();
  await h.db.ledger.accept(receipt(1));
  const baseline = h.db.calls.length;
  const writes = h.db.calls.filter(({ action }) => action === 'commit').length;
  const { offers } = await h.provider.search(query);
  assert.deepEqual(offers.map(offer => offer.title), ['Synthetic card 2', 'Synthetic card 3']);
  const indexRead = h.db.calls.slice(baseline).find(({ action, body }) => action === 'batchGet' && body.documents.some(name => name.includes(IDENTITIES)));
  assert.equal(indexRead.body.documents.length, 3);
  assert.ok(indexRead.body.documents.every(name => /\.userId\.[a-f0-9]{64}$/.test(name)));
  assert.equal(h.db.calls.filter(({ action }) => action === 'commit').length, writes);
});

test('fails closed when the restore gate is missing, closed, unversioned or pinned to another epoch', async () => {
  for (const changes of [{ gateMissing: true }, { gateMode: 'closed' }, { gateGeneration: '0' }, { restoreEpoch: 2 }]) {
    const h = fixture(changes);
    await assert.rejects(h.provider.search(query), unavailable);
    assert.equal(h.calls.length, 0);
  }
  const provider = createEbayInviteOffers({ env: environment(), now: () => NOW, fetchImpl: () => assert.fail('vendor invoked') });
  await assert.rejects(provider.search(query), unavailable);
});

test('withholds all results if a receipt commits during the index lookup or the restore gate changes', async () => {
  let h;
  let armed = true;
  h = fixture({ lookupHook: async ({ phase, action, body }) => {
    if (armed && phase === 'before' && action === 'batchGet' && body.documents.some(name => name.includes(IDENTITIES))) {
      armed = false;
      await h.db.ledger.accept(receipt(1));
    }
  } });
  await assert.rejects(h.provider.search(query), unavailable);
  assert.equal(h.db.map.get(CONTROL).value.epoch, 1);
  assert.equal(h.calls.length, 5);

  const changed = fixture({ detailReply: n => {
    changed.setGate({ generation: '13', value: { schema: 'pot.ebay-restore-gate.v2', identityKeyId: identityKeyId(KEY), mode: 'open' } });
    return json(detail(n));
  } });
  await assert.rejects(changed.provider.search(query), unavailable);
});

// Live 2026-12-09 08:35:42 (walkthrough 6) and 2026-12-10 08:05:47 (step 4 check): an eBay deletion notice accepted
// while the search read eBay raised the ledger's epoch, and the exact proof match withheld the hub's eBay rows.
test('a deletion notice accepted while eBay listings load is applied, not a reason to withhold the search', async () => {
  for (const [n, titles, suppressed] of [[1, ['Synthetic card 2', 'Synthetic card 3'], 1], [9, ['Synthetic card 2', 'Synthetic card 1', 'Synthetic card 3'], 0]]) {
    const lines = [];
    let armed = true, h;
    h = fixture({ detailReply: async m => {
      if (armed) { armed = false; await h.db.ledger.accept(receipt(n)); }
      return json(detail(m));
    }, log: line => lines.push(line) });
    const { offers } = await h.provider.search(query);
    assert.deepEqual(offers.map(offer => offer.title), titles, `a notice for seller ${n}`);
    assert.equal(h.db.map.get(CONTROL).value.epoch, 1, 'the notice was accepted mid-search');
    assert.deepEqual({ outcome: lines[0].outcome, suppressed: lines[0].suppressed, reason: lines[0].reason },
      { outcome: 'ok', suppressed, reason: undefined });
  }
});

test('a restore, a rewritten control, a smaller epoch or a closed ledger between the search start and its lookup still withholds it', async () => {
  const cases = [
    ['restore', db => db.put(CONTROL, { ...db.map.get(CONTROL).value, restoreEpoch: 2 }), 'deletion_restore_changed'],
    ['restore with a larger epoch', db => db.put(CONTROL, { ...db.map.get(CONTROL).value, restoreEpoch: 2, epoch: 1 }), 'deletion_restore_changed'],
    ['same epoch, another control write', db => db.put(CONTROL, { ...db.map.get(CONTROL).value }), 'deletion_restore_changed'],
    ['smaller epoch', db => db.put(CONTROL, { ...db.map.get(CONTROL).value, epoch: 1 }), 'deletion_restore_changed', 2],
    ['closed', db => db.put(CONTROL, { ...db.map.get(CONTROL).value, mode: 'closed' }), 'firestore_restore_blocked'],
  ];
  for (const [name, change, reason, earlier = 0] of cases) {
    const lines = [];
    let armed = true, h;
    h = fixture({ detailReply: async m => {
      if (armed) { armed = false; change(h.db); }
      return json(detail(m));
    }, log: line => lines.push(line) });
    for (let k = 0; k < earlier; k++) await h.db.ledger.accept(receipt(7 + k));
    await assert.rejects(h.provider.search(query), unavailable, name);
    assert.deepEqual({ outcome: lines[0].outcome, stage: lines[0].stage, reason: lines[0].reason }, { outcome: 'unavailable', stage: 'suppression', reason }, name);
  }
});

test('a notice accepted inside the lookup, or a changed restore gate, still withholds the search and names why', async () => {
  const lines = [];
  let armed = true, h;
  h = fixture({ lookupHook: async ({ phase, action, body }) => {
    if (armed && phase === 'before' && action === 'batchGet' && body.documents.some(name => name.includes(IDENTITIES))) {
      armed = false;
      await h.db.ledger.accept(receipt(1));
    }
  }, log: line => lines.push(line) });
  await assert.rejects(h.provider.search(query), unavailable);
  assert.equal(lines[0].reason, 'deletion_control_changed');
  const gateLines = [];
  const changed = fixture({ detailReply: n => {
    changed.setGate({ generation: '13', value: { schema: 'pot.ebay-restore-gate.v2', identityKeyId: identityKeyId(KEY), mode: 'open' } });
    return json(detail(n));
  }, log: line => gateLines.push(line) });
  await assert.rejects(changed.provider.search(query), unavailable);
  assert.equal(gateLines[0].reason, 'deletion_gate_changed');
});

test('a ledger outage at the final control check still withholds the search, under its own reason', async () => {
  const db = firestoreMemory({ now: () => NOW });
  db.put(CONTROL, { ...db.map.get(CONTROL).value, mode: 'open', restoreEpoch: 1 });
  const queue = { read: async () => ({ generation: '12', value: { schema: 'pot.ebay-restore-gate.v2', identityKeyId: identityKeyId(KEY), mode: 'open' } }) };
  const outage = Object.assign(new Error('state_unavailable'), { code: 'state_unavailable', reason: 'firestore_deadline', transient: true });
  const guard = createEbayInviteDeletionGuard({ queue, ledger: { ...db.ledger, assertControl: async () => { throw outage; } }, hashKey: KEY, restoreEpoch: 1 });
  const before = await guard.begin(NOW + 5000);
  await assert.rejects(guard.suppressed(before, [sellerFor(1)], NOW + 5000), error => error === outage);
});

test('withholds foreign, unbound, redirect-like and variant destination URLs without requesting them', async () => {
  for (const url of [`https://www.ebay.com.attacker.invalid/itm/${idFor(2)}`,
    `https://www.ebay.com@attacker.invalid/itm/${idFor(2)}`, `https://www.ebay.com:443/itm/${idFor(2)}`,
    `https://www.ebay.com/itm/${idFor(2)}#fragment`, `https://www.ebay.com/itm/%2E%2E/${idFor(2)}`,
    `https://www.ebay.com/itm/../${idFor(2)}`, `https://www.ebay.com/itm/${idFor(1)}`]) {
    const h = fixture({ entries: [{ ...summary(2), itemWebUrl: url }, summary(1)] });
    assert.deepEqual((await h.provider.search(query)).offers.map(offer => offer.title), ['Synthetic card 1']);
    assert.equal(h.calls.length, 3);
  }
  const h = fixture({ entries: [{ ...summary(2), itemId: `v1|${idFor(2)}|123` }, summary(1), summary(1)] });
  assert.equal((await h.provider.search(query)).offers.length, 1);
  assert.equal(h.calls.length, 3);
});

test('withholds stale, changed, unsupported and unavailable details without falling back to summaries', async () => {
  for (const reply of [() => json({}, 404), () => json(detail(2)), n => json(detail(n, { itemEndDate: at(-1) })),
    n => json(detail(n, { price: { value: '10.005', currency: 'USD' } })),
    n => json(detail(n, { price: { value: '10.00', currency: 'EUR' } })),
    n => json(detail(n, { buyingOptions: ['AUCTION'] }))]) {
    const h = fixture({ entries: [summary(1)], detailReply: reply });
    assert.deepEqual(await h.provider.search(query), { offers: [] });
    assert.equal(h.calls.length, 3);
  }
});

test('verifies Pokémon TCG, the US single-card leaf category and absence of lots in the exact detail', async () => {
  for (const overrides of [{ categoryId: '261328' }, { categoryId: undefined }, { listingMarketplaceId: 'EBAY_GB' },
    { listingMarketplaceId: undefined }, { lotSize: 3 }, { localizedAspects: undefined }, { localizedAspects: [] },
    { localizedAspects: [{ name: 'Game', value: 'Magic: The Gathering' }] },
    { localizedAspects: [{ name: 'Game', value: 'Pokémon TCG' }, { name: 'Game', value: 'Yu-Gi-Oh! TCG' }] }]) {
    const h = fixture({ entries: [summary(1), summary(2)], detailReply: n => json(detail(n, n === 1 ? overrides : { lotSize: 1 })) });
    assert.deepEqual((await h.provider.search(query)).offers.map(offer => offer.title), ['Synthetic card 2']);
  }
});

test('never exposes a cart-only, request-only or unrecognized price restriction', async () => {
  const h = fixture({ entries: [summary(1), { ...summary(2), priceDisplayCondition: 'ONLY_SHOW_ON_REQUEST' }, summary(3)],
    detailReply: n => json(detail(n, { priceDisplayCondition: n === 1 ? 'ONLY_SHOW_WHEN_ADDED_IN_CART' : 'ALWAYS_SHOW' })) });
  assert.deepEqual((await h.provider.search(query)).offers.map(offer => offer.title), ['Synthetic card 3']);
  assert.equal(h.calls.length, 4);
  const unknown = fixture({ entries: [summary(1)], detailReply: n => json(detail(n, { priceDisplayCondition: 'UNKNOWN' })) });
  assert.deepEqual(await unknown.provider.search(query), { offers: [] });
  const duplicate = fixture({ entries: [summary(1), { ...summary(1), priceDisplayCondition: 'ONLY_SHOW_ON_REQUEST' }] });
  assert.deepEqual(await duplicate.provider.search(query), { offers: [] });
  assert.equal(duplicate.calls.length, 2);
});

test('an aborted request skips all work, and abort during deletion preflight prevents vendor dispatch', async () => {
  const early = new AbortController();
  const h = fixture();
  early.abort(new Error('synthetic disconnect'));
  await assert.rejects(h.provider.search(query, { signal: early.signal }), unavailable);
  assert.equal(h.db.calls.length, 0);
  assert.equal(h.queueReads.length, 0);
  assert.equal(h.calls.length, 0);

  const preflight = new AbortController();
  const inGuard = fixture({ lookupHook: async ({ action, phase }) => {
    if (action === 'batchGet' && phase === 'before') preflight.abort(new Error('synthetic disconnect'));
  } });
  await assert.rejects(inGuard.provider.search(query, { signal: preflight.signal }), unavailable);
  assert.equal(inGuard.queueReads.length, 0);
  assert.equal(inGuard.calls.length, 0);
});

test('disconnect interrupts an active vendor fetch and prevents the remaining details and index read', async () => {
  const client = new AbortController();
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  // Seven listings: the first five details are sent together, the last two only after those five have answered.
  const requested = [];
  const h = fixture({ entries: [1, 2, 3, 4, 5, 6, 7].map(summary), detailReply: (n, signal) => {
    requested.push(n);
    entered(signal);
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  const request = h.provider.search(query, { signal: client.signal });
  const transportSignal = await started;
  assert.equal(transportSignal.aborted, false);
  client.abort(new Error('synthetic disconnect'));
  await assert.rejects(request, unavailable);
  assert.equal(transportSignal.aborted, true);
  assert.deepEqual(requested, [1, 2, 3, 4, 5]);
  assert.equal(h.calls.length, 7);
  assert.equal(h.queueReads.length, 1);
  assert.ok(!h.db.calls.some(({ action, body }) => action === 'batchGet' && body.documents.some(name => name.includes(IDENTITIES))));
});

test('a completed mock transport that races disconnect cannot trigger the next vendor fetch', async () => {
  const client = new AbortController();
  const h = fixture({ searchReply: () => {
    client.abort(new Error('synthetic disconnect'));
    return json({ itemSummaries: [summary(1)] });
  } });
  await assert.rejects(h.provider.search(query, { signal: client.signal }), unavailable);
  assert.equal(h.calls.length, 2);
  assert.equal(h.queueReads.length, 1);
});

test('exhausted budget, active request and expired admission window cannot dispatch more calls', async () => {
  let clock = NOW;
  let release;
  let entered;
  const start = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const h = fixture({ overrides: { POT_EBAY_INVITE_OFFERS_REQUEST_BUDGET: '12' }, now: () => clock,
    oauthReply: async () => { entered(); await wait; return json({ access_token: syntheticToken }); } });
  const first = h.provider.search(query);
  await start;
  await assert.rejects(h.provider.search(query), unavailable);
  release();
  assert.equal((await first).offers.length, 3);
  await assert.rejects(h.provider.search(query), unavailable);
  clock += 60_000;
  await assert.rejects(h.provider.search(query), disabled);
  assert.equal(h.calls.length, 5);
});

test('sanitizes upstream errors and enforces bounded query and payload shapes', async () => {
  const invalid = fixture();
  for (const input of [null, {}, 'A', ' A ', 'E\nBay', 'a'.repeat(121)]) {
    await assert.rejects(invalid.provider.search(input), { code: 'ebay_invite_offers_invalid_query' });
  }
  assert.equal(invalid.calls.length, 0);
  for (const h of [fixture({ oauthReply: () => json({ body: 'sensitive-body' }, 403) }),
    fixture({ oauthReply: () => json({ access_token: 'synthetic\nvalue' }) }),
    fixture({ oauthReply: () => json({ access_token: 'synthetic value' }) }),
    fixture({ oauthReply: () => json({ access_token: 'x'.repeat(17_000) }) }),
    fixture({ searchReply: () => json({ itemSummaries: Array.from({ length: 11 }, (_, i) => i) }) }),
    fixture({ detailReply: () => json({ body: 'sensitive-body' }, 429) })]) {
    await assert.rejects(h.provider.search(query), error => error.code === unavailable.code && error.message === unavailable.code);
  }
});

// Production, 2026-11-12: "Charizard ex 199/165 151" returned HTTP 200 with no offers and nothing in the logs.
// eBay's spec defines a lot as two or more items, so an ordinary single listing is not "lotSize 1".
async function captured(run) {
  const lines = [], write = process.stdout.write;
  process.stdout.write = (chunk, ...rest) => {
    const text = String(chunk);
    if (text.startsWith('{"kind":"ebay_invite_search"')) { lines.push(JSON.parse(text)); return true; }
    return write.call(process.stdout, chunk, ...rest);
  };
  let result, error;
  try { result = await run(); } catch (caught) { error = caught; } finally { process.stdout.write = write; }
  return { result, error, lines };
}

test('an ordinary single listing is shown whether lotSize is absent, 0 or 1; only a real lot is withheld', async () => {
  for (const lotSize of [undefined, 0, 1]) {
    const h = fixture({ entries: [summary(1)], detailReply: n => json(detail(n, { lotSize })) });
    assert.deepEqual((await h.provider.search(query)).offers.map(offer => offer.title), ['Synthetic card 1'], `lotSize ${lotSize}`);
  }
  for (const lotSize of [2, 3, 24, -1, 1.5, '1', null]) {
    const h = fixture({ entries: [summary(1), summary(2)], detailReply: n => json(detail(n, n === 1 ? { lotSize } : {})) });
    assert.deepEqual((await h.provider.search(query)).offers.map(offer => offer.title), ['Synthetic card 2'], `lotSize ${JSON.stringify(lotSize)}`);
  }
  // A title with stray whitespace is trimmed, not hidden.
  const padded = fixture({ entries: [summary(1)], detailReply: n => json(detail(n, { title: ' Synthetic padded title  ' })) });
  assert.deepEqual((await padded.provider.search(query)).offers.map(offer => offer.title), ['Synthetic padded title']);
});

test('every search writes one diagnostic line that explains an empty or failed result without listing data', async () => {
  // Three summaries: one shown, one a lot, one in another category; plus a multi-variation summary that is never fetched.
  const variation = { ...summary(4), itemId: `v1|${idFor(4)}|550000000001` };
  const h = fixture({ entries: [summary(1), summary(2), variation],
    detailReply: n => json(detail(n, n === 2 ? { lotSize: 4 } : {})), searchReply: undefined });
  const ok = await captured(() => h.provider.search(query));
  assert.equal(ok.error, undefined); assert.equal(ok.lines.length, 1);
  const line = ok.lines[0];
  assert.deepEqual({ outcome: line.outcome, stage: line.stage, summaries: line.summaries, details: line.details, candidates: line.candidates, offers: line.offers },
    { outcome: 'ok', stage: 'done', summaries: 3, details: 2, candidates: 1, offers: 1 });
  assert.deepEqual(line.dropped, { lot: 1 }); assert.deepEqual(line.skipped, { variation_item: 1 });
  assert.deepEqual(line.http, { token: 200, search: 200, details: 200 }); assert.equal(typeof line.duration_ms, 'number');
  // Each drop reason is named.
  for (const [overrides, reason] of [[{ categoryId: '261328' }, 'category'], [{ listingMarketplaceId: 'EBAY_GB' }, 'marketplace'], [{ localizedAspects: undefined }, 'aspects_missing'],
    [{ localizedAspects: [{ name: 'Game', value: 'Magic: The Gathering' }] }, 'game_aspect'], [{ price: { value: '5.00', currency: 'GBP' } }, 'currency'],
    [{ buyingOptions: ['AUCTION'] }, 'buying_option'], [{ seller: { username: 'synthetic-shared-alias' } }, 'seller_id'], [{ itemEndDate: at(-1000) }, 'ended'],
    [{ price: { value: '0', currency: 'USD' } }, 'price_zero'], [{ price: { value: '1.234', currency: 'USD' } }, 'price_format'], [{ price: '5.00' }, 'price_format'], [{ price: undefined }, 'price_format'], [{ title: '' }, 'title']]) {
    const f = fixture({ entries: [summary(1)], detailReply: n => json(detail(n, overrides)) }), run = await captured(() => f.provider.search(query));
    assert.deepEqual(run.result.offers, [], reason); assert.deepEqual(run.lines[0].dropped, { [reason]: 1 }, reason); assert.equal(run.lines[0].outcome, 'ok');
  }
  // A provider failure names its stage and status, and the caller still sees only the generic error.
  for (const [options, stage, status] of [[{ oauthReply: () => json({}, 401) }, 'token', 401], [{ searchReply: () => json({}, 429) }, 'search', 429], [{ detailReply: () => json({}, 500) }, 'details', 500]]) {
    const f = fixture({ entries: [summary(1)], ...options }), run = await captured(() => f.provider.search(query));
    assert.equal(run.error?.code, 'ebay_invite_offers_unavailable', stage); assert.equal(run.lines.length, 1);
    assert.equal(run.lines[0].outcome, 'unavailable'); assert.equal(run.lines[0].stage, stage); assert.equal(run.lines[0].http[stage], status);
  }
  // Nothing from the request or the listings is in any line: no query, token, credential, seller, title, item id or URL.
  const all = [ok, ...(await Promise.all([1].map(async () => captured(() => fixture({ entries: [summary(1)] }).provider.search(query))))) ].flatMap(run => run.lines).map(l => JSON.stringify(l)).join('\n');
  for (const secret of [query, 'Pikachu', syntheticToken, 'synthetic-app-secret', 'synthetic-app-id', sellerFor(1), 'synthetic-shared-alias', 'Synthetic card', idFor(1), 'ebay.com', 'https:', '/itm/'])
    assert.equal(all.includes(secret), false, secret);
  assert.deepEqual([...new Set(ok.lines.flatMap(l => Object.keys(l)))].sort(),
    ['candidates', 'details', 'dropped', 'duration_ms', 'http', 'kind', 'offers', 'outcome', 'skipped', 'stage', 'summaries', 'suppressed', 'surface', 'total']);
});

test('the diagnostic line covers reservation, usage limits, missing details, duplicates and suppression, and never changes a result', async () => {
  const regular = { ...permanentSearchEnv(), EBAY_CLIENT_ID: undefined, EBAY_CLIENT_SECRET: undefined }, principal = 'a'.repeat(64);
  // A usage-limit refusal is named as such, at the reserve stage, with no provider call.
  const limited = fixture({ overrides: regular, reserveProviderCalls: async () => { throw Object.assign(new Error('beta_usage_limit'), { code: 'beta_usage_limit' }); } });
  const limit = await captured(() => limited.provider.search(query, { principal }));
  assert.equal(limit.error?.code, 'beta_usage_limit'); assert.equal(limited.calls.length, 0);
  assert.deepEqual({ outcome: limit.lines[0].outcome, stage: limit.lines[0].stage, http: limit.lines[0].http, surface: limit.lines[0].surface }, { outcome: 'usage_limit', stage: 'reserve', http: {}, surface: 'regular' });
  // Any other reservation failure is an unavailable search at the reserve stage.
  const broken = fixture({ overrides: regular, reserveProviderCalls: async () => { throw new Error('quota store down'); } }), failed = await captured(() => broken.provider.search(query, { principal }));
  assert.equal(failed.error?.code, 'ebay_invite_offers_unavailable'); assert.deepEqual({ outcome: failed.lines[0].outcome, stage: failed.lines[0].stage }, { outcome: 'unavailable', stage: 'reserve' });
  // A listing that is gone by the time its detail is read (404), a duplicate summary, and a seller removed by a deletion receipt.
  const h = fixture({ entries: [summary(1), summary(1), summary(2)], detailReply: n => n === 2 ? json({}, 404) : json(detail(n)) });
  const gone = await captured(() => h.provider.search(query));
  assert.deepEqual(gone.result.offers.map(offer => offer.title), ['Synthetic card 1']);
  assert.deepEqual({ skipped: gone.lines[0].skipped, dropped: gone.lines[0].dropped, details: gone.lines[0].details }, { skipped: { duplicate: 1 }, dropped: { detail_not_found: 1 }, details: 2 });
  const d = fixture({ entries: [summary(1), summary(2)] }); await d.db.ledger.accept(receipt(1));
  const removed = await captured(() => d.provider.search(query));
  assert.deepEqual(removed.result.offers.map(offer => offer.title), ['Synthetic card 2']);
  assert.deepEqual({ candidates: removed.lines[0].candidates, suppressed: removed.lines[0].suppressed, offers: removed.lines[0].offers }, { candidates: 2, suppressed: 1, offers: 1 });
  // Failure lines carry no request or listing data either, even when the upstream error text contains it.
  const leaky = fixture({ entries: [summary(1)], detailReply: () => { throw new Error(`boom ${query} ${syntheticToken} ${sellerFor(1)}`); } }), leak = await captured(() => leaky.provider.search(query));
  assert.equal(leak.error?.code, 'ebay_invite_offers_unavailable');
  const text = [limit, failed, gone, removed, leak].flatMap(run => run.lines).map(line => JSON.stringify(line)).join('\n');
  for (const secret of [query, 'Pikachu', syntheticToken, 'synthetic-regular-client-secret', sellerFor(1), 'Synthetic card', idFor(1), 'boom', 'quota store down', 'ebay.com'])
    assert.equal(text.includes(secret), false, secret);
  // A writer that throws, whether the default stdout writer or an injected one, changes neither a result nor an error.
  const write = process.stdout.write; let threw = 0;
  process.stdout.write = (chunk, ...rest) => { if (String(chunk).startsWith('{"kind":"ebay_invite_search"')) { threw++; throw new Error('EPIPE'); } return write.call(process.stdout, chunk, ...rest); };
  try { assert.equal((await fixture({ entries: [summary(1)] }).provider.search(query)).offers.length, 1); } finally { process.stdout.write = write; }
  assert.equal(threw, 1);
  const injected = fixture({ entries: [summary(1)], log: () => { throw new Error('log broke'); } });
  assert.equal((await injected.provider.search(query)).offers.length, 1);
  const injectedFailure = fixture({ entries: [summary(1)], searchReply: () => json({}, 500), log: () => { throw new Error('log broke'); } });
  await assert.rejects(injectedFailure.provider.search(query), unavailable);
});

test('one search shows up to ten listings in eBay order with twelve provider calls, however the detail replies are timed', async () => {
  // Ids 1-9 exist in the fixture; a tenth summary repeats one and is skipped as a duplicate, so nine details are read.
  const order = [9, 1, 8, 2, 7, 3, 6, 4, 5];
  let inFlight = 0, peak = 0;
  const h = fixture({ entries: [...order, 9].map(summary), detailReply: async n => {
    peak = Math.max(peak, ++inFlight);
    // Later listings answer first, so arrival order is the reverse of search order inside each batch.
    await new Promise(resolve => setTimeout(resolve, 10 - n));
    inFlight--;
    return json(detail(n));
  } });
  const run = await captured(() => h.provider.search(query));
  assert.deepEqual(run.result.offers.map(offer => offer.title), order.map(n => `Synthetic card ${n}`));
  assert.equal(h.calls.length, 11);
  assert.equal(peak, 5, 'no more than five detail calls at once');
  assert.deepEqual({ summaries: run.lines[0].summaries, details: run.lines[0].details, skipped: run.lines[0].skipped, offers: run.lines[0].offers },
    { summaries: 10, details: 9, skipped: { duplicate: 1 }, offers: 9 });
});

test('a failed detail call fails the whole search, is named in the diagnostic line, and stops the later batch', async () => {
  const requested = [];
  // The failing reply arrives first; the 200s that follow it must not overwrite the recorded status.
  const h = fixture({ entries: [1, 2, 3, 4, 5, 6, 7].map(summary), detailReply: async n => {
    requested.push(n);
    if (n === 2) return json({}, 429);
    await new Promise(resolve => setTimeout(resolve, 5));
    return json(detail(n));
  } });
  const run = await captured(() => h.provider.search(query));
  assert.equal(run.error?.code, 'ebay_invite_offers_unavailable');
  assert.deepEqual(requested, [1, 2, 3, 4, 5]);
  assert.deepEqual({ stage: run.lines[0].stage, status: run.lines[0].http.details, outcome: run.lines[0].outcome }, { stage: 'details', status: 429, outcome: 'unavailable' });
});

const baseFilters = { language: 'ja', grader: 'PSA', grade: '10', currency: 'USD', maxPriceExclusiveMinor: 30000 };
const sellerDescriptor = (name, content) => ({ name, values: [{ content }] });
const japaneseGame = [{ name: 'Game', value: 'Pokémon TCG' }, { name: 'Language', value: 'Japanese' }];
const inStock = [{ estimatedAvailabilityStatus: 'IN_STOCK', estimatedAvailableQuantity: 2 }];
const descriptors = grade => [sellerDescriptor('Professional Grader', 'Professional Sports Authenticator (PSA)'),
  sellerDescriptor('Grade', grade), { name: 'Certification Number', additionalInfo: 'private' }];
function graded(n, extras = {}) {
  return detail(n, { title: 'Japanese Pikachu PSA 10', localizedAspects: japaneseGame, conditionId: '2750',
    conditionDescriptors: descriptors('10'), estimatedAvailabilities: inStock, ...extras });
}

test('cross-printing search applies source filters and checks fresh native asks at strict and inclusive USD boundaries', async () => {
  const seenPrices = ['299.99', '300.00', '300.01', '100.00'];
  const principal = 'c'.repeat(64);
  for (const [bound, providerMax, expected] of [[30000, '299.99', [29999]], [30001, '300.00', [29999, 30000]]]) {
    const filters = { ...baseFilters, maxPriceExclusiveMinor: bound };
    let reserved = 0;
    const h = fixture({ entries: [1,2,3,4].map(summary), overrides: permanentSearchEnv(),
      reserveProviderCalls: async options => { assert.equal(options.principal, principal); reserved++; },
      detailReply: n => json(graded(n, { price: { value: seenPrices[n - 1], currency: 'USD' } })) });
    await h.db.ledger.accept(receipt(4));
    const result = await h.provider.search('Japanese PSA 10', { filters, principal });
    assert.deepEqual(result.coverage, { source: 'ebay_us', checkedListings: 3, maxListings: 10, exhaustive: false,
      offset:0, nextOffset:null, pageStatus:'unknown' });
    assert.deepEqual(result.offers.map(x => x.priceMinor), expected);
    assert.ok(result.offers.every(x => x.grade === '10' && x.grader === 'PSA' && x.language === 'ja' && x.currency === 'USD'));
    assert.ok(result.offers.every(x => !Object.keys(x).includes('seller')));
    const params = h.calls[1].url.searchParams;
    assert.equal(params.get('q'), 'Japanese PSA 10');
    assert.equal(params.get('filter'), 'buyingOptions:{FIXED_PRICE},deliveryCountry:US,conditionIds:{2750},price:[..' + providerMax + '],priceCurrency:USD');
    assert.equal(params.get('aspect_filter'), 'categoryId:183454,Game:{Pokémon TCG},Language:{Japanese}');
    assert.equal(params.get('limit'), '10');
    assert.equal(reserved, 1);
    assert.equal(h.calls.length, 6);
  }
});

test('cross-printing searches use actual structured facets for each supported exact PSA grade and either language', async () => {
  const { gradeChoices } = require('../src/lib/pokemon/shopperOfferFilters.cjs');
  for (const id of gradeChoices.filter(choice => choice.startsWith('PSA:'))) {
    const grade = id.slice(4);
    const filters = { ...baseFilters, grade, language: 'en' };
    const en = [...japaneseGame.slice(0, 1), {name:'Language', value:'English'}];
    const h = fixture({ entries: [summary(1), summary(2)], detailReply: n => json(graded(n, {
      title: 'Pikachu PSA ' + grade, localizedAspects: n === 1 ? en : japaneseGame, conditionDescriptors: descriptors(grade) })) });
    const result = await h.provider.search('English PSA ' + grade, { filters });
    assert.deepEqual(result.offers.map(x => [x.language, x.grade, x.priceMinor]), [['en', grade, 120]]);
    assert.match(h.calls[1].url.searchParams.get('aspect_filter'), /Language:\{English\}$/);
  }
});

test('cross-printing matches reject incomplete, contradictory, converted, unavailable or ended evidence', async () => {
  const rejects = [
    { localizedAspects: japaneseGame.slice(0, 1) }, { conditionDescriptors: undefined }, { conditionId: '4000' },
    { conditionDescriptors: descriptors('9') }, { conditionDescriptors: [sellerDescriptor('Grade', '10'),
      sellerDescriptor('Professional Grader', 'Certified Guaranty Company (CGC)')] },
    { localizedAspects: [...japaneseGame, { name: 'Grade', value: '9' }] },
    { title: 'English Pikachu PSA 10' }, { title: 'Japanese Pikachu PSA 9' },
    { title: 'Japanese Pikachu PSA 10 candidate' }, { title: 'Japanese Pikachu custom slab PSA 10' },
    { title: 'BGS10 Japanese Pikachu' }, { title: 'Japanese Pikachu PSA 10?' },
    { price: { currency: 'USD', value: '20', convertedFromValue: '19', convertedFromCurrency: 'EUR' } },
    { price: { currency: 'JPY', value: '20' } }, { estimatedAvailabilities: undefined },
    { estimatedAvailabilities: [{ estimatedAvailabilityStatus: 'OUT_OF_STOCK' }] },
    { estimatedAvailabilities: [{ estimatedAvailabilityStatus: 'IN_STOCK', estimatedAvailableQuantity: 0 }] },
    { itemEndDate: at(-1) }, { priceDisplayCondition: 'ONLY_SHOW_ON_REQUEST' },
  ];
  for (const override of rejects) {
    const h = fixture({ entries: [summary(1)], detailReply: n => json(graded(n, override)), log() {} });
    const result = await h.provider.search('Japanese PSA 10', { filters: baseFilters });
    assert.deepEqual(result.offers, [], JSON.stringify(override));
    assert.equal(result.coverage.exhaustive, false);
  }
});

test('invalid structured constraints never reserve quota or call eBay', async () => {
  for (const invalid of [{language:'ko'}, {language:['ja']}, {grader:'CGC'}, {grade: '09'}, {grade:'9.5'}, {grade:10},
    {currency:'CAD'}, {maxPriceExclusiveMinor:1.5}, {maxPriceExclusiveMinor:0}, {maxPriceExclusiveMinor:1e12}, {surprise:true}]) {
    const h = fixture({overrides:permanentSearchEnv(), reserveProviderCalls: () => assert.fail('unvalidated quota use')});
    await assert.rejects(h.provider.search(query, {filters: {...baseFilters, ...invalid}}), {code:'ebay_invite_offers_invalid_query'});
    assert.equal(h.calls.length, 0);
  }
});

test('inventory pagination uses validated numeric offsets, never provider URLs, and reserves quota on every page', async () => {
  const sellerSummaries = [1,2,3,4,5,6,7,8,9,9].map(summary);
  let calls = 0;
  let reservations = 0;
  const h = fixture({overrides:permanentSearchEnv(), reserveProviderCalls: async () => { reservations++; },
    searchReply: () => json({itemSummaries: calls++ === 0 ? sellerSummaries : [summary(1)], total:11, offset: (calls-1)*10,
      limit:10, next:'https://unexpected.invalid/arbitrary'}), detailReply: n => json(graded(n)), log() {}});
  const first = await h.provider.search('Japanese PSA 10', {filters:baseFilters});
  assert.equal(first.coverage.nextOffset, 10);
  assert.equal(first.coverage.pageStatus, 'more');
  const second = await h.provider.search('Japanese PSA 10', {filters:baseFilters, offset:first.coverage.nextOffset});
  assert.deepEqual(second.coverage, {source:'ebay_us', checkedListings:1, maxListings:10, exhaustive:false, offset:10, nextOffset:null, pageStatus:'end'});
  assert.deepEqual(h.calls.filter(c=>c.url.pathname.endsWith('search')).map(c=>c.url.searchParams.get('offset')), ['0','10']);
  assert.equal(reservations, 2);
  for (const offset of [-10,1,9,11,10.5,10000,null,'10']) {
    await assert.rejects(h.provider.search('Japanese PSA 10',{filters:baseFilters, offset}), {code:'ebay_invite_offers_invalid_query'});
  }
  await assert.rejects(h.provider.search('Japanese PSA 10',{offset:10}), {code:'ebay_invite_offers_invalid_query'});
  assert.equal(reservations, 2);
  const {inventoryPage} = require('../src/lib/pokemon/ebayInventoryFilters.cjs');
  for (const total of [10000,10100]) assert.deepEqual(inventoryPage(9990,10,total), {offset:9990,nextOffset:null,pageStatus:'limit'});
  for (const [count,total] of [[10,9],[10,null],[1,11],[0,10],[10,-1],[10,'11']])
    assert.deepEqual(inventoryPage(0,count,total), {offset:0,nextOffset:null,pageStatus:'unknown'});
  for (const returnedOffset of [0, undefined]) {
    const wrongPage = fixture({searchReply: () => json({itemSummaries:[], total:0, offset:returnedOffset, limit:10}), log() {}});
    await assert.rejects(wrongPage.provider.search('Japanese PSA 10', {filters:baseFilters, offset:10}), unavailable);
  }
});

test('Pokémon ex and genuine reprint names remain eligible; former grades do not establish the current slab', async () => {
  const cases = [
    ['Japanese Charizard ex PSA 10 SV3', '10 - Gem Mint', true],
    ['Japanese Charizard EX PSA GEM-MT 10', 'Gem Mint 10', true],
    ['Japanese Custom Catcher PSA 10', '10', true],
    ['Japanese Charizard classic collection reprint PSA 10', 'GEM-MT 10', true],
    ['Japanese Charizard ex-PSA 10', '10', false],
    ['Japanese Charizard formerly PSA 10', '10', false],
    ['Previously graded by PSA 10 Japanese Charizard', '10', false],
    ['Japanese Charizard ex PSA 10', '9 - Gem Mint', false],
    ['Japanese Charizard ex PSA 10', '10 - Mint', false],
    ['Japanese Charizard ex PSA 10', '10 - Gem Mint OC', false],
    ['Japanese Charizard ex PSA MINT 9', '10 - Gem Mint', false],
  ];
  for (const [title, grade, expected] of cases) {
    const h = fixture({ entries:[summary(1)], detailReply:n=>json(graded(n, {title, conditionDescriptors:descriptors(grade)})), log() {} });
    assert.equal((await h.provider.search('Japanese PSA 10', {filters:baseFilters})).offers.length, Number(expected), title + ', ' + grade);
  }
});

test('seller fields cannot turn a download, empty holder or fan-made proxy into a physical graded card', async () => {
  const titles = [
    ['Japanese Pikachu PSA 10 DIGITAL DOWNLOAD ONLY', false],
    ['Japanese Pikachu PSA 10 slab case only - no card included', false],
    ['Japanese Pikachu PSA 10 - slab holder only', false],
    ['Japanese Pikachu PSA 10 display box, card not included', false],
    ['Japanese Pikachu PSA 10 fan-made proxy', false],
    ['Japanese Pikachu PSA 10 fan made proxy', false],
    ['Japanese Porygon Digital Pokémon PSA 10', true],
    ['Japanese Fan Rotom PSA 10 in a protective slab case', true],
    ['Japanese Charizard ex PSA 10 - display case included', true],
    ['Japanese Pikachu PSA 10 - no card number printed', true],
  ];
  for (const [title, eligible] of titles) {
    const h = fixture({entries:[summary(1)], detailReply:n=>json(graded(n, {title})), log() {}});
    const result = await h.provider.search('Japanese PSA 10', {filters:baseFilters});
    assert.equal(result.offers.length, Number(eligible), title);
  }
});

test('ordinary ungraded searches only attach photos from the unsuppressed item detail',async()=>{
  const photo = n => `https://i.ebayimg.com/images/g/sample${n}/s-l1600.jpg`;
  const h = fixture({
    entries:[summary(1),summary(2)],overrides:{...permanentSearchEnv(),EBAY_PHOTO_DISPLAY_APPROVAL:'test-photo-use'},
    reserveProviderCalls:async()=>{},detailReply:n=>json(detail(n,{image:{imageUrl:photo(n)}})), log(){},
  });
  await h.db.ledger.accept(receipt(2));
  const {offers} = await h.provider.search(query,{principal:'a'.repeat(64)});
  assert.deepEqual(offers.map(offer=>offer.photoUrls),[[photo(1)]]);
  assert.equal(h.calls.length,4);
});

test('only allowed listing photos from the exact eligible detail can reach a graded result',async()=>{
  const first='https://i.ebayimg.com/images/g/example/s-l1600.jpg';
  const second='https://i.ebayimg.com/images/g/other/s-l1600.webp';
  for (const [approval, expected] of [[undefined, undefined], ['synthetic-photo-test', [first,second]]]) {
    const h=fixture({overrides:{EBAY_PHOTO_DISPLAY_APPROVAL:approval},entries:[summary(1)],
      detailReply:async n=>json(graded(n,{image:{imageUrl:first},additionalImages:[
        {imageUrl:first},{imageUrl:second},{imageUrl:'https://example.invalid/image.jpg'}
      ]}))});
    const result=await h.provider.search('Japanese PSA 10',{filters:baseFilters});
    assert.equal(result.offers.length,1);
    assert.deepEqual(result.offers[0].photoUrls, expected);
    assert.equal(h.calls.length,3);
  }
});

test('configured three-listing pages advance by three and recheck each seller', async () => {
  let page = 0, reservations = 0;
  const h = fixture({overrides:{...permanentSearchEnv(),POT_EBAY_SEARCH_LISTINGS_PER_SEARCH:'3'},
    reserveProviderCalls:async () => { reservations++; },
    searchReply:() => json({itemSummaries:(page ? [4] : [1,2,3]).map(summary), offset:3*page++, limit:3, total:4}),
    detailReply:n => json(graded(n)), log() {}});
  const first = await h.provider.search('Japanese PSA 10', {filters:baseFilters});
  const last = await h.provider.search('Japanese PSA 10', {filters:baseFilters,offset:first.coverage.nextOffset});
  assert.equal(first.coverage.maxListings, 3);
  assert.equal(first.coverage.nextOffset, 3);
  assert.equal(last.coverage.pageStatus, 'end');
  assert.equal(reservations, 2);
  assert.deepEqual(h.calls.filter(c=>c.url.pathname.endsWith('search')).map(c=>c.url.searchParams.get('limit')), ['3','3']);
  assert.equal(h.calls.filter(c=>c.url.pathname.includes('/item/')).length, 4);
});

test('a real upstream limit preserves a bounded retry signal independently from Pot reservations', async () => {
  for (const [value,seconds] of [['75',75],[new Date(NOW+90000).toUTCString(),90],['yesterday',60],['2029',2029],['2028-01-02',60]]) {
    const h=fixture({overrides:permanentSearchEnv(), reserveProviderCalls:async()=>{},
      searchReply:()=>new Response(null,{status:429,headers:{'Retry-After':value}}),log(){}});
    await assert.rejects(h.provider.search('Pikachu'),
      error=>error.code==='ebay_upstream_usage_limit' && error.retryAfter===seconds);
    assert.equal(h.calls.length,2);
  }
});
