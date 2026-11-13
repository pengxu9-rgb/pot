'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const test = require('node:test');
const vm = require('node:vm');
const { firestoreMemory } = require('./helpers/ebay-firestore-memory.cjs');
const { brandedMemory } = require('./helpers/ebay-branded-memory.cjs');
const { KEY, gate, owner, stateKey } = require('./helpers/ebay-memory.cjs');
const { PROJECT, STATE_BUCKET } = require('../src/lib/pokemon/betaScope.cjs');
const { CONTROL, JOBS } = require('../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const { notification } = require('../src/lib/pokemon/ebayDeletion.cjs');
const { manifestForPaths } = require('../src/lib/pokemon/legacyOwnerHold.cjs');
const { verifyNonEbaySeal } = require('../src/lib/pokemon/ebayStateProvenance.cjs');
const { createController } = require('../cloud/ebay-deletion/firestore-service.cjs');

const now = () => 1900000000000;
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const name = (n, kind = 'chats') => stateKey(kind, owner, uuid(n));
const chat = n => ({ id: uuid(n), version: 0, title: 'New chat', createdAt: now(), updatedAt: now(),
  expiresAt: now() + 86400000, messages: [], workspaceId: null, pending: null, requiresReconfirmation: true });
const queueBucket = 'pivota-prod-pot-ebay-deletion-388293626878';
const manifestEnv = 'EBAY_DELETION_LEGACY_HOLD_MANIFEST';
const digestEnv = 'EBAY_DELETION_LEGACY_HOLD_SHA256';

function notice(suffix) {
  return notification(Buffer.from(JSON.stringify({ metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION', schemaVersion: '1.0' },
    notification: { notificationId: 'synthetic-integrated-hold-' + suffix, eventDate: '2026-11-04T00:00:00Z',
      publishDate: '2026-11-04T00:00:01Z', publishAttemptCount: 1, data: { userId: 'synthetic-target' } } })),
  KEY, { includeIdentityHashes: true });
}

async function setup() {
  const fixture = firestoreMemory({ now });
  const state = brandedMemory(STATE_BUCKET, { endpoint: 'https://storage.googleapis.com' });
  const queue = brandedMemory(queueBucket);
  await gate(queue, 'open');
  const filename = require.resolve('../src/lib/pokemon/googleState.cjs');
  const load = createRequire(filename);
  const loadState = vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', 'process'], { filename });
  const env = { GOOGLE_CLOUD_PROJECT: PROJECT, EBAY_DELETION_STATE_GUARD_ENABLED: 'true',
    EBAY_DELETION_QUEUE_BUCKET: queueBucket, EBAY_DELETION_HASH_KEY: KEY, POKEMON_CREATOR_STATE_MAINTENANCE: 'false' };
  function app(manifest, overrides = {}) {
    const module = { exports: {} };
    const vars = { ...env, ...(manifest ? { [manifestEnv]: manifest.json, [digestEnv]: manifest.sha256 } : {}), ...overrides };
    loadState(specifier => {
      if (specifier === './ebayDeletionRuntime.cjs') return { createRuntimeDeletionLedger: () => fixture.ledger };
      if (specifier === './googleObjectBackend.cjs') return { createGoogleObjectBackend({ bucket }) {
        assert.equal(bucket, queueBucket);
        return queue.backend;
      } };
      return load(specifier);
    }, module, { env: vars });
    return module.exports.createDurableState({ backend: state.backend, now,
      config: { scope: 'beta', bucket: STATE_BUCKET, namespace: 'beta-v1', expiresAt: now() + 86400000 } });
  }
  async function mode(value) {
    await fixture.ledger.setMode({ expectedProof: await fixture.ledger.healthProof(), mode: value, maintenanceConfirmed: true });
    await gate(queue, value);
  }
  const controller = createController({ ledger: fixture.ledger, queue: queue.backend, state: state.backend,
    hashKey: KEY, now, emit: () => {} });
  return { ...fixture, state, app, mode, controller };
}

test('production app state constructor rejects incomplete, truncated or guardless hold configuration', async () => {
  const h = await setup();
  const approved = manifestForPaths([name(1), name(2)], 0);
  const subset = manifestForPaths([name(1)], 0);
  assert.throws(() => h.app(approved, { [digestEnv]: undefined }), { code: 'invalid_legacy_hold' });
  assert.throws(() => h.app(approved, { [manifestEnv]: subset.json }), { code: 'invalid_legacy_hold' });
  assert.throws(() => h.app(approved, { EBAY_DELETION_STATE_GUARD_ENABLED: 'false' }), { code: 'invalid_state_configuration' });
  assert.throws(() => h.app(approved, { GOOGLE_CLOUD_PROJECT: 'wrong-synthetic-project' }), { code: 'invalid_legacy_hold' });
  assert.throws(() => manifestForPaths([name(1, 'shopify_choices')], 0), { code: 'invalid_legacy_hold' });
  assert.throws(() => manifestForPaths([name(1)], -1), { code: 'invalid_legacy_hold' });
  assert.doesNotThrow(() => h.app());
});

test('the actual app store hides held history from reads, lists and recovery while new same-owner records work', async () => {
  const h = await setup();
  const paths = [name(1), name(3, 'workspaces'), name(4, 'bookmarks')];
  for (const path of paths) await h.state.write(path, { version: 1, title: 'Synthetic legacy object' }, '0');
  const before = paths.map(path => structuredClone(h.state.map.get(path)));
  const app = h.app(manifestForPaths(paths, 0)), store = app.conversationStore;
  const lease = `beta-v1/owners/${owner}/lease.json`;
  await h.state.write(lease, { id: uuid(20), expiresAt: now() - 1, phase: 'working', cancelled: false }, '0');
  h.state.operations.length = 0;
  await app.run(owner, null, async () => {
    assert.equal(await store.get(owner, 'chats', uuid(1)), null);
    assert.equal((await store.listChatNavigation(owner)).length, 0);
    assert.equal((await app.workspaceStore.list(owner)).length, 0);
    assert.equal((await store.list(owner, 'bookmarks')).length, 0);
    await store.putCatalogChat(owner, uuid(2), chat(2));
    assert.deepEqual(Array.from(await store.listChatNavigation(owner), row => row.id), [uuid(2)]);
    await store.putCatalogChat(owner, uuid(2), { ...chat(2), version: 1, title: 'Synthetic edit' });
    assert.equal((await store.get(owner, 'chats', uuid(2))).title, 'Synthetic edit');
  });
  await assert.rejects(app.run(owner, null, () => store.putCatalogChat(owner, uuid(1), chat(1))), { reason: 'legacy_owner_hold' });
  await app.run(owner, null, () => store.delete(owner, 'chats', uuid(1)));
  assert.deepEqual(paths.map(path => h.state.map.get(path)), before);
  assert.ok(!h.state.operations.some(([, path]) => paths.includes(path)));
  assert.ok(verifyNonEbaySeal(name(2), h.state.map.get(name(2)).value, KEY));
});

test('normal notification epochs keep the active hold valid', async () => {
  const h = await setup(), old = h.app(manifestForPaths([name(1)], 0));
  await h.state.write(name(8), chat(8), '0');
  await h.ledger.accept(notice('ordinary-epoch'));
  const proof = await h.ledger.healthProof();
  assert.equal(proof.epoch, 1);
  assert.equal(proof.restoreEpoch, 0);
  assert.equal((await old.run(owner, null, () => old.conversationStore.get(owner, 'chats', uuid(8)))).id, uuid(8));
});

test('a stale hold cannot surface or edit unseen restored rows, including through expired-lease recovery', async () => {
  const h = await setup(), old = h.app(manifestForPaths([name(1)], 0)), store = old.conversationStore;
  await old.run(owner, null, () => store.putCatalogChat(owner, uuid(2), chat(2)));
  await h.mode('replay');
  await h.state.write(name(9), chat(9), '0');
  const before = structuredClone(h.state.map.get(name(9)));
  await assert.rejects(old.run(owner, null, () => store.get(owner, 'chats', uuid(9))), { code: 'state_unavailable' });
  await h.mode('open');
  const lease = `beta-v1/owners/${owner}/lease.json`;
  await h.state.write(lease, { id: uuid(20), expiresAt: now() - 1, phase: 'working', cancelled: false }, '0');
  await old.run(owner, null, async () => {
    assert.equal(await store.get(owner, 'chats', uuid(9)), null);
    assert.deepEqual(Array.from(await store.listChatNavigation(owner), row => row.id), [uuid(2)]);
    await store.delete(owner, 'chats', uuid(9));
    await store.putCatalogChat(owner, uuid(2), { ...chat(2), version: 1, title: 'Still available' });
  });
  await assert.rejects(old.run(owner, null, () => store.putCatalogChat(owner, uuid(9), chat(9))), { code: 'state_version_conflict' });
  await assert.rejects(old.run(owner, null, () => store.put(owner, 'chats', uuid(10), chat(10))),
    { code: 'state_unavailable', reason: 'legacy_owner_hold_epoch_changed' });
  assert.equal(await h.state.read(name(10)), null);
  assert.deepEqual(h.state.map.get(name(9)), before);
  const proof = await h.ledger.healthProof(), fresh = h.app(manifestForPaths([name(1), name(9)], proof.restoreEpoch));
  assert.equal(await fresh.run(owner, null, () => fresh.conversationStore.get(owner, 'chats', uuid(9))), null);
  const noHold = h.app();
  assert.equal((await noHold.run(owner, null, () => noHold.conversationStore.get(owner, 'chats', uuid(9)))).id, uuid(9));
});

test('configured hold preserves proven non-eBay access during an authority outage', async () => {
  const h = await setup(), app = h.app(manifestForPaths([name(1)], 0)), store = app.conversationStore;
  await app.run(owner, null, () => store.putCatalogChat(owner, uuid(2), chat(2)));
  await h.state.write(name(1), chat(1), '0');
  await h.state.write(name(3), chat(3), '0');
  h.map.delete(CONTROL);
  await app.run(owner, null, async () => {
    assert.equal((await store.get(owner, 'chats', uuid(2))).id, uuid(2));
    assert.equal(await store.get(owner, 'chats', uuid(1)), null);
    await store.putCatalogChat(owner, uuid(2), { ...chat(2), version: 1, title: 'Synthetic outage edit' });
  });
  await assert.rejects(app.run(owner, null, () => store.get(owner, 'chats', uuid(3))), { code: 'state_unavailable' });
});

test('the production worker and replay code still cover held and unlisted restored paths', async () => {
  const h = await setup();
  const old = h.app(manifestForPaths([name(1)], 0));
  const mixed = { offers: [
    { source: 'ebay_us', seller: { userId: 'synthetic-target' }, title: 'Synthetic match' },
    { source: 'mercari', seller: { userId: 'synthetic-target' }, title: 'Synthetic unrelated platform' },
  ] };
  await h.state.write(name(1), mixed, '0');
  const received = notice('worker-and-replay');
  await h.ledger.accept(received);
  assert.equal((await h.controller.worker()).processed, 1);
  assert.equal(h.map.get(JOBS + received.id).value.status, 'awaiting_review');
  const held = await h.state.read(name(1));
  assert.deepEqual(held.value.offers, mixed.offers.slice(1));
  assert.equal(await old.run(owner, null, () => old.conversationStore.get(owner, 'chats', uuid(1))), null);
  await h.mode('replay');
  await h.state.write(name(1), mixed, held.generation);
  await h.state.write(name(9), mixed, '0');
  const result = await h.controller.replay({ maintenanceConfirmed: true });
  assert.equal(result.sweepCompleted, true);
  assert.equal(result.complete, false);
  for (const path of [name(1), name(9)]) assert.deepEqual((await h.state.read(path)).value.offers, mixed.offers.slice(1));
  assert.equal((await h.ledger.healthProof()).mode, 'replay');
});

test('chat navigation reads chats in parallel through the production hold, guard and Firestore ledger', async () => {
  // L5 (2026-11-13): chats are read up to 8 at a time. Every one still passes the hold and the indexed guard.
  const { offer } = require('./helpers/ebay-memory.cjs');
  const h = await setup();
  for (let n = 1; n <= 12; n++)
    await h.state.write(name(n), { ...chat(n), title: 'Synthetic ' + n, offers: [offer('ebay_us', 'synthetic-seller-' + n)] }, '0');
  const app = h.app(manifestForPaths([name(3)], 0)), store = app.conversationStore;
  const read = h.state.read, seen = { now: 0, peak: 0 };
  h.state.read = async (key, ...args) => {
    seen.now++; seen.peak = Math.max(seen.peak, seen.now);
    try { await new Promise(resolve => setImmediate(resolve)); return await read(key, ...args); } finally { seen.now--; }
  };
  h.state.operations.length = 0;
  const rows = await app.runRead(owner, null, () => store.listChatNavigation(owner));
  assert.deepEqual(rows.map(row => row.title), [1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => 'Synthetic ' + n));
  assert.ok(rows.every(row => !row.unavailable));
  assert.ok(seen.peak > 1 && seen.peak <= 8, 'reads overlapped, at most 8 (peak ' + seen.peak + ')');
  assert.deepEqual(h.state.operations.filter(([op]) => op === 'write' || op === 'remove'), [], 'lease-free: nothing written');
  // Closed for restore: every chat that needs the ledger shows as unavailable, none with its title.
  await h.mode('closed');
  const closed = await app.run(owner, null, () => store.listChatNavigation(owner));
  assert.equal(closed.length, 11);
  assert.ok(closed.every(row => row.unavailable === true && row.title === 'Temporarily unavailable'));
});
