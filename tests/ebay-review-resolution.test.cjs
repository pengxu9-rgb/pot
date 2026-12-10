'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createController, REPLAY } = require('../cloud/ebay-deletion/firestore-service.cjs');
const { runAdmin, requestSha256, PROJECT, DATABASE, QUEUE, GATE, REQUEST_SCHEMA } = require('../cloud/ebay-deletion/admin.cjs');
const { identityKeyId, notification } = require('../src/lib/pokemon/ebayDeletion.cjs');
const { CONTROL, JOBS, RECEIPTS, IDENTITIES, REVIEW_DECISIONS, FIRESTORE_REPLAY_SCHEMA } = require('../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const { firestoreMemory } = require('./helpers/ebay-firestore-memory.cjs');
const { brandedMemory } = require('./helpers/ebay-branded-memory.cjs');
const { KEY, gate, stateKey } = require('./helpers/ebay-memory.cjs');

const base = action => ({ schema: REQUEST_SCHEMA, action, projectId: PROJECT, database: DATABASE, queueBucket: QUEUE });
const env = { GOOGLE_CLOUD_PROJECT: PROJECT, EBAY_DELETION_AUTHORITY_DRIVER: 'firestore', EBAY_DELETION_FIRESTORE_DATABASE: DATABASE,
  EBAY_DELETION_QUEUE_BUCKET: QUEUE, EBAY_DELETION_HASH_KEY: KEY, POKEMON_CREATOR_STATE_MAINTENANCE: 'true' };
const notice = suffix => notification(Buffer.from(JSON.stringify({ metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION', schemaVersion: '1.0' },
  notification: { notificationId: 'synthetic-review-' + suffix, eventDate: '2026-11-04T00:00:00Z',
    publishDate: '2026-11-04T00:00:01Z', publishAttemptCount: 1, data: { userId: 'synthetic-target' } } })), KEY,
{ includeIdentityHashes: true });
const mixed = { offers: [
  { source: 'ebay_us', seller: { userId: 'synthetic-target' }, title: 'Synthetic match' },
  { source: 'mercari', seller: { userId: 'synthetic-target' }, title: 'Synthetic non-eBay' },
] };

async function harness(options) {
  const fs = firestoreMemory({ now: Date.now, ...options }), q = brandedMemory(QUEUE, { endpoint: 'https://storage.googleapis.com' });
  const state = brandedMemory('synthetic-state'), events = [], n = notice('job');
  await gate(q, 'open');
  const c = createController({ ledger: fs.ledger, queue: q.backend, state: state.backend, hashKey: KEY,
    emit: event => events.push(event) });
  const run = (request, options) => runAdmin({ request, env, ledger: fs.ledger, queue: q.backend, ...options });
  const approve = request => run(request, { approvedRequestSha256: requestSha256(request) });
  const inspect = () => run({ ...base('inspect_review'), jobId: n.id });
  const prepare = async () => {
    const observed = await inspect();
    assert.equal(observed.ok, true, observed.code);
    return { ...base('resolve_current_scope'), identityKeyId: identityKeyId(KEY), maintenanceConfirmed: true,
      externalQuiescenceConfirmed: true, jobId: n.id, expectedProof: observed.review.proof,
      expectedGateGeneration: observed.state.gate.generation, expectedJobUpdateTime: observed.review.jobUpdateTime,
      expectedReceiptUpdateTime: observed.review.receiptUpdateTime, evidenceSha256: 'b'.repeat(64), targetAbsentFromCurrentManagedScopeConfirmed: true };
  };
  const move = async mode => {
    await fs.ledger.setMode({ mode, expectedProof: await fs.ledger.healthProof(), maintenanceConfirmed: true });
    await gate(q, mode);
  };
  const decisions = () => [...fs.map].filter(([path]) => path.startsWith(REVIEW_DECISIONS));
  await fs.ledger.accept(n);
  await state.write(stateKey(), mixed, '0');
  await c.worker();
  return { ...fs, q, state, events, c, n, run, approve, inspect, prepare, move, decisions };
}

test('entering and reporting review stays visible without emitting a worker failure', async () => {
  const h = await harness();
  assert.equal(h.map.get(JOBS + h.n.id).value.status, 'awaiting_review');
  assert.deepEqual(h.events, [
    { event: 'ebay_deletion_review_required', severity: 'WARNING', status: 'awaiting_review' },
    { event: 'ebay_deletion_worker_completed', severity: 'INFO' },
  ]);
  h.events.length = 0;
  await h.c.worker();
  assert.deepEqual(h.events, [
    { event: 'ebay_deletion_backlog', severity: 'WARNING', status: 'awaiting_review' },
    { event: 'ebay_deletion_worker_completed', severity: 'INFO' },
  ]);
});

test('an overdue runnable task and a failed scan still emit errors', async () => {
  const h = await harness({ now: () => Date.now() - 3601000 });
  await h.ledger.accept(notice('overdue'));
  h.state.listPage = async () => { throw Error('synthetic storage failure'); };
  h.events.length = 0;
  await assert.rejects(h.c.worker(), { reason: 'firestore_worker_failed' });
  assert.deepEqual(h.events, [
    { event: 'ebay_deletion_backlog', severity: 'WARNING', status: 'awaiting_review' },
    { event: 'ebay_deletion_backlog', severity: 'ERROR' },
    { event: 'ebay_deletion_retry', severity: 'ERROR' },
  ]);
});

test('private review requires frozen evidence and records a create-only scoped decision without changing suppression', async () => {
  const h = await harness(), request = await h.prepare();
  const path = JOBS + h.n.id, before = structuredClone(h.map.get(path).value);
  assert.equal(before.result.unresolved, 0);
  const suppression = () => [...h.map].filter(([name]) => [RECEIPTS, IDENTITIES].some(prefix => name.startsWith(prefix)));
  const prior = structuredClone(suppression());
  assert.equal((await h.run(request)).code, 'admin_approval_required');
  assert.equal((await h.run({ ...request, targetAbsentFromCurrentManagedScopeConfirmed: false })).code, 'admin_request_invalid');
  assert.equal((await h.run({ ...request, evidenceSha256: 'none' })).code, 'admin_request_invalid');
  assert.equal(h.decisions().length, 0);
  assert.equal((await h.inspect()).review.status, 'awaiting_review');
  const result = await h.approve(request);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.deletionComplete, false);
  assert.equal(result.review.currentScopeOnly, true);
  assert.equal(result.review.complete, false);
  assert.equal((await h.ledger.reviewBacklog()).jobs.length, 0);
  assert.equal((await h.ledger.pending()).jobs.length, 0);
  const [[decisionPath, { value }]] = h.decisions();
  const originalDecision = structuredClone(h.decisions());
  assert.equal(decisionPath, REVIEW_DECISIONS + result.review.decisionId);
  assert.equal(value.requestSha256, requestSha256(request));
  assert.equal(value.evidenceSha256, request.evidenceSha256);
  assert.equal(value.externalCopies, 'unverified');
  assert.equal(value.physicalErasureVerified, false);
  assert.deepEqual(value.proof, request.expectedProof);
  assert.deepEqual(h.map.get(path).value, { ...before, status: 'processed_current_scope', reviewAt: Number.MAX_SAFE_INTEGER });
  assert.deepEqual(suppression(), prior);
  assert.equal((await h.ledger.accept(h.n)).duplicate, true);
  const repeat = await h.approve(request);
  assert.equal(repeat.ok, true);
  assert.equal(repeat.changed, false);
  assert.equal(repeat.review.reconciled, true);
  assert.equal((await h.approve({ ...request, evidenceSha256: 'c'.repeat(64) })).code, 'admin_precondition_changed');
  assert.deepEqual(h.decisions(), originalDecision);
});

test('stale job, receipt, notification proof, or gate never writes the review decision', async t => {
  for (const raced of ['job', 'receipt', 'control', 'gate']) {
    await t.test(raced, async () => {
      const h = await harness(), request = await h.prepare();
      if (raced === 'job') h.put(JOBS + h.n.id, h.map.get(JOBS + h.n.id).value);
      if (raced === 'receipt') h.put(RECEIPTS + h.n.id, h.map.get(RECEIPTS + h.n.id).value);
      if (raced === 'control') await h.ledger.accept(notice('second'));
      if (raced === 'gate') await gate(h.q, 'closed');
      const result = await h.approve(request);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'admin_precondition_changed');
      assert.equal(h.decisions().length, 0);
      assert.equal(h.map.get(JOBS + h.n.id).value.status, 'awaiting_review');
    });
  }
});

test('an exact job changed before commit fails the transaction without a decision', async () => {
  let changed = false;
  const h = await harness({ hook: async ({ phase, action, body, map, put }) => {
    if (changed || phase !== 'before' || action !== 'commit' || !body.writes.some(w => w.update.name.includes('/' + REVIEW_DECISIONS))) return;
    changed = true;
    const path = [...map.keys()].find(name => name.startsWith(JOBS));
    put(path, map.get(path).value);
  } });
  const result = await h.approve(await h.prepare());
  assert.equal(changed, true);
  assert.equal(result.code, 'admin_precondition_changed');
  assert.equal(h.decisions().length, 0);
  assert.equal(h.map.get(JOBS + h.n.id).value.status, 'awaiting_review');
});

test('lost acknowledgment reconciles exactly once even when a later notification advances the ordinary epoch', async () => {
  let lost = false, h;
  h = await harness({ hook: async ({ phase, action, body }) => {
    if (lost || phase !== 'afterCommit' || action !== 'commit' || !body.writes.some(w => w.update.name.includes('/' + REVIEW_DECISIONS))) return;
    lost = true;
    await h.ledger.accept(notice('after-review'));
    throw Error('synthetic lost acknowledgement');
  } });
  const request = await h.prepare(), result = await h.approve(request);
  assert.equal(lost, true);
  assert.equal(result.ok, true);
  assert.equal(result.review.reconciled, true);
  assert.equal(result.state.firestore.epoch, request.expectedProof.epoch + 1);
  assert.equal(h.decisions().length, 1);
  assert.equal(h.map.get(JOBS + h.n.id).value.status, 'processed_current_scope');
});

test('a GCS gate race reopens only the owned disposition, preserves its audit and requires a fresh restore epoch', async t => {
  for (const lostAck of [false, true]) {
    await t.test(lostAck ? 'lost acknowledgement' : 'acknowledged commit', async () => {
      let h, raced = false;
      h = await harness({ hook: async ({ phase, action, body }) => {
        if (!raced && phase === 'afterCommit' && action === 'commit' && body.writes.some(w => w.update.name.includes('/' + REVIEW_DECISIONS))) {
          raced = true;
          await gate(h.q, 'closed');
          if (lostAck) throw Error('synthetic lost acknowledgement');
        }
      } });
      const first = await h.prepare(), result = await h.approve(first);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'admin_postcondition_changed');
      assert.equal(result.partial, true);
      assert.equal(result.reviewCompensation, 'reopened');
      assert.equal(result.blockingObserved, true);
      assert.equal(result.review, undefined);
      assert.equal((await h.q.read(GATE)).value.mode, 'closed');
      assert.equal((await h.ledger.reviewBacklog()).jobs.length, 1);
      const audit = h.decisions().map(([path, row]) => [path, structuredClone(row.value)]);
      assert.equal(audit.length, 2);
      const [[decisionPath, decision], [, invalidation]] = audit;
      assert.equal(invalidation.decisionId, decisionPath.slice(REVIEW_DECISIONS.length));
      assert.equal(invalidation.requestSha256, decision.requestSha256);
      assert.equal(invalidation.reason, 'cross_store_postcondition_unverified');
      await gate(h.q, 'open'); // Even a matching open mode cannot reuse the invalidated epoch.
      assert.equal((await h.approve(await h.prepare())).code, 'admin_precondition_changed');
      assert.equal((await h.ledger.reviewBacklog()).jobs.length, 1);
      await h.move('closed');
      await h.move('open');
      assert.equal((await h.approve(await h.prepare())).ok, true);
      assert.equal(h.decisions().length, 3);
      for (const [path, value] of audit) assert.deepEqual(h.map.get(path).value, value);
    });
  }
});

test('a GCS gate race reports unconfirmed compensation without replacing a newer job version', async () => {
  let h, superseded;
  h = await harness({ hook: async ({ phase, action, body }) => {
    if (!superseded && phase === 'afterCommit' && action === 'commit' && body.writes.some(w => w.update.name.includes('/' + REVIEW_DECISIONS))) {
      const path = JOBS + h.n.id;
      superseded = h.put(path, h.map.get(path).value);
      await gate(h.q, 'closed');
    }
  } });
  const result = await h.approve(await h.prepare());
  assert.equal(result.ok, false);
  assert.equal(result.partial, true);
  assert.equal(result.reviewCompensation, 'unconfirmed');
  assert.equal(h.decisions().length, 1);
  assert.deepEqual(h.map.get(JOBS + h.n.id), superseded);
});

test('a Firestore restore transition during the final GCS read cannot acknowledge the disposition', async () => {
  let committed = false, raced = false;
  const h = await harness({ hook: async ({ phase, action, body }) => {
    if (phase === 'afterCommit' && action === 'commit' && body.writes.some(w => w.update.name.includes('/' + REVIEW_DECISIONS))) {
      committed = true;
    }
  } });
  const read = h.q.read;
  h.q.read = async name => {
    if (name === GATE && committed && !raced) {
      raced = true;
      await h.ledger.setMode({ mode: 'replay', expectedProof: await h.ledger.healthProof(), maintenanceConfirmed: true });
    }
    return read(name);
  };
  const result = await h.approve(await h.prepare());
  assert.equal(raced, true);
  assert.equal(result.code, 'admin_postcondition_changed');
  assert.equal(result.reviewCompensation, 'reopened');
  assert.equal(result.state.firestore.mode, 'replay');
  assert.equal(result.state.gate.mode, 'open');
  assert.equal((await h.ledger.reviewBacklog()).jobs.length, 1);
});

test('restore erases the target again and reopens current-scope review without removing the prior decision', async () => {
  const h = await harness(), first = await h.prepare();
  assert.equal((await h.approve(first)).ok, true);
  const priorAudit = structuredClone(h.decisions());
  const priorReceipt = structuredClone(h.map.get(RECEIPTS + h.n.id));
  const beforeRestore = await h.state.read(stateKey());
  await h.move('closed');
  await h.state.write(stateKey(), mixed, beforeRestore.generation);
  await h.move('replay');
  const result = await h.c.replay({ maintenanceConfirmed: true });
  assert.equal(result.replayed, 1);
  assert.equal(result.sweepCompleted, true);
  assert.equal(result.complete, false);
  assert.deepEqual((await h.state.read(stateKey())).value.offers, mixed.offers.slice(1));
  assert.equal(h.map.get(JOBS + h.n.id).value.status, 'awaiting_review');
  assert.deepEqual(h.decisions(), priorAudit);
  assert.deepEqual(h.map.get(RECEIPTS + h.n.id), priorReceipt);
  await h.move('open');
  assert.equal((await h.approve(first)).code, 'admin_precondition_changed');
  await h.c.worker();
  assert.ok(h.events.some(event => event.event === 'ebay_deletion_backlog' && event.status === 'awaiting_review'));
  const next = { ...await h.prepare(), evidenceSha256: 'd'.repeat(64) };
  assert.equal((await h.approve(next)).ok, true);
  assert.equal(h.decisions().length, 2);
  assert.ok(h.map.has(priorAudit[0][0]));
  assert.equal(h.map.get(CONTROL).value.restoreEpoch, next.expectedProof.restoreEpoch);
  assert.equal((await h.ledger.accept(h.n)).duplicate, true);
});

test('a valid v1 checkpoint is rescanned from zero by v2 and corrupt v1 still fails closed', async () => {
  const h = await harness();
  assert.equal((await h.approve(await h.prepare())).ok, true);
  await h.move('closed');
  await h.state.write(stateKey(), mixed, (await h.state.read(stateKey())).generation);
  await h.move('replay');
  const proof = await h.ledger.healthProof(), progress = h.ledger.progressBackend(h.q.backend);
  const old = { schema: 'pot.ebay-firestore-replay.v1', identityKeyId: identityKeyId(KEY), storeBinding: h.ledger.binding,
    proof, gateGeneration: (await h.q.read(GATE)).generation, cursor: proof.epoch, targetEpoch: proof.epoch,
    sweepId: '00000000-0000-4000-8000-000000000001' };
  await progress.write(REPLAY, old, '0');
  const [path, row] = [...h.map].find(([, candidate]) => candidate.value.logicalName === REPLAY);
  h.put(path, { ...row.value, value: { ...old, cursor: old.cursor + 1 } });
  await assert.rejects(h.c.replay({ maintenanceConfirmed: true }), { reason: 'firestore_progress_value_invalid' });
  assert.equal(h.map.get(JOBS + h.n.id).value.status, 'processed_current_scope');
  assert.deepEqual((await h.state.read(stateKey())).value, mixed);
  h.put(path, row.value);
  const result = await h.c.replay({ maintenanceConfirmed: true });
  assert.equal(result.replayed, 1);
  assert.equal(result.sweepCompleted, true);
  assert.equal(result.complete, false);
  assert.deepEqual((await h.state.read(stateKey())).value.offers, mixed.offers.slice(1));
  assert.equal(h.map.get(JOBS + h.n.id).value.status, 'awaiting_review');
  assert.equal((await progress.read(REPLAY)).value.schema, FIRESTORE_REPLAY_SCHEMA);
});
