'use strict';

// Build-only preload for the production --worker command. No calls can reach
// the real metadata server, Firestore, GCS, or eBay. The Node preload guarding
// sockets is installed first, and the container network is disabled as well.
const assert = require('node:assert/strict');
const { firestoreMemory } = require('./ebay-firestore-memory.cjs');
const { KEY } = require('./ebay-memory.cjs');
const { GATE } = require('../../src/lib/pokemon/ebayDeletionStore.cjs');
const { identityKeyId } = require('../../src/lib/pokemon/ebayDeletion.cjs');
const { WORKER } = require('../../src/lib/pokemon/ebayFirestoreDeletion.cjs');

const mode = process.env.POT_EBAY_FIXTURE_GATE_MODE;
assert.ok(['open', 'closed'].includes(mode));
assert.deepEqual(process.argv.slice(2), ['--worker']);
assert.equal(process.env.EBAY_DELETION_HASH_KEY, KEY);
const store = firestoreMemory({ now: Date.now });
const gate = { schema: 'pot.ebay-restore-gate.v2', identityKeyId: identityKeyId(KEY), mode };
const storage = 'https://storage.googleapis.com/storage/v1/b/pivota-prod-pot-ebay-deletion-388293626878/o/' + encodeURIComponent(GATE);
const firestore = 'https://firestore.googleapis.com/v1/' + store.resource + '/documents:';
const token = 'synthetic-worker-fixture-access-token';
let metadataReads = 0;
let gateReads = 0;
let unexpected = 0;

const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
global.fetch = async (address, options) => {
  assert.equal(options.redirect, 'error');
  if (address === 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token') {
    assert.equal(options.headers['Metadata-Flavor'], 'Google');
    metadataReads++;
    return json({ access_token: token, expires_in: 3600 });
  }
  assert.equal(options.headers.Authorization, 'Bearer ' + token);
  if (address.startsWith(firestore)) return store.fetchImpl(address, options);
  if (address.startsWith(storage + '?')) {
    const query = new URL(address).searchParams;
    if (query.get('alt') === 'media' && query.get('generation') === '1') {
      gateReads++;
      return json(gate);
    }
    if (query.get('fields') === 'generation,size') return json({ generation: '1', size: String(Buffer.byteLength(JSON.stringify(gate))) });
  }
  unexpected++;
  throw Error('unexpected_synthetic_worker_request');
};

process.once('exit', code => {
  const successful = mode === 'open';
  const heartbeat = store.map.get(WORKER)?.value?.status;
  if (code !== (successful ? 0 : 1) || (successful ? heartbeat !== 'scan_completed' : heartbeat === 'scan_completed') ||
      metadataReads < 2 || gateReads < 1 || unexpected !== 0) {
    process.stderr.write('synthetic_worker_cli_unverified\n');
    process.exitCode = 70;
    return;
  }
  process.stdout.write(JSON.stringify({ schema: 'pot.ebay-worker-cli-fixture.v1', gate: mode, scanCompleted: successful }) + '\n');
});
