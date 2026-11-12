"""Indexed suppression uses only candidate IDs in a read-only transaction."""
import copy
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import gc
import json
import subprocess
import threading
import time
import unittest
from unittest.mock import patch

from pokemon_index.approved_sources import ApprovedSources, EbayDeletionUnavailable
from pokemon_index.dispatch_budget import DispatchBudget
from pokemon_index.ebay_deletion_guard import (DeletionGuardError, FIRESTORE_DATABASE, FIRESTORE_DOCUMENTS,
    GATE, ROOT, SharedDeletionGuard, _blocking_transport, configure, identity_hash)
from pokemon_index.ebay_firestore_guard import (CONTROL_PATH, INDEX_ROOT, RECEIPT_ROOT,
    FirestoreReader, IndexedDeletionGuard, decode_fields, firestore_binding)
from pokemon_index.ebay_official import BrowseClient
from tests.ebay_guard_fixtures import KEY, Clock, Authority, capture
from tests.ebay_firestore_fixtures import FirestoreFixture, STAMP


class IndexedGuardTests(unittest.TestCase):
    def setUp(self):
        self.fixture = FirestoreFixture(history=150000)
        self.guard = IndexedDeletionGuard(self.fixture.reader(), KEY)
        self.binding = self.guard.bind_browse('synthetic-seller', capture(), user_id='synthetic-immutable')

    def test_absent_immutable_candidate_allows_despite_large_unrelated_history_without_scanning_it(self):
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'allowed')
        reads = [path for paths in self.fixture.documents.values() for path in paths]
        self.assertEqual(len(reads), 2)
        self.assertEqual(reads[0], CONTROL_PATH)
        self.assertIn('.userId.', reads[1])
        self.assertEqual([action for action, _ in self.fixture.calls], ['beginTransaction', 'batchGet', 'rollback'])
        self.assertFalse(self.fixture.transactions)
        serialized = json.dumps(self.fixture.calls)
        self.assertNotIn('synthetic-immutable', serialized)
        self.assertNotIn('synthetic-seller', serialized)

    def test_matching_userid_suppresses_after_rename_and_reused_username_does_not_delete_another_user(self):
        self.fixture.add(username='previous-username')
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        other = self.guard.bind_browse('previous-username', capture('previous-username'), user_id='different-immutable')
        view = self.guard.snapshot()
        self.assertEqual(self.guard.check(view, other), 'allowed')
        self.assertEqual(self.guard.check(view, self.binding), 'deleted')

    def test_explicit_legacy_guard_also_never_deletes_a_known_other_user_due_only_to_reused_alias(self):
        legacy = Authority()
        legacy.add('reused-name', kind='username')
        guard = SharedDeletionGuard(legacy, KEY)
        binding = guard.bind_browse('reused-name', capture('reused-name'), user_id='different-immutable')
        self.assertEqual(guard.check(guard.snapshot(), binding), 'unknown')

    def test_username_only_is_unknown_and_per_view_lookup_is_not_reused_by_new_captures(self):
        weak = self.guard.bind_browse('weak-seller', capture('weak-seller'))
        view = self.guard.snapshot()
        new = self.guard.bind_browse('new-seller', capture('new-seller'), user_id='new-immutable')
        self.assertEqual(self.guard.check(view, weak), 'unknown')
        self.assertEqual(self.guard.check(view, new), 'unknown')
        self.assertEqual(self.guard.check(self.guard.snapshot(), new), 'allowed')

    def test_no_authority_io_in_check_and_no_raw_userid_or_plain_capture_in_repr(self):
        view = self.guard.snapshot()
        self.fixture.io = lambda *_args, **_kwargs: self.fail('pure check must not perform I/O')
        for _ in range(100): self.assertEqual(self.guard.check(view, self.binding), 'allowed')
        self.assertNotIn('synthetic-immutable', repr(self.binding) + repr(view))
        self.assertNotIn('synthetic-seller', repr(self.binding) + repr(view))

    def test_changed_or_forged_binding_and_expired_view_remain_unknown(self):
        clock = Clock()
        guard = IndexedDeletionGuard(FirestoreReader(KEY, io=self.fixture.io, clock=clock), KEY, clock=clock)
        binding = guard.bind_browse('synthetic-seller', capture(), user_id='synthetic-immutable')
        view = guard.snapshot()
        self.assertEqual(guard.check(view, replace(binding, _user_id='a' * 64)), 'unknown')
        self.assertEqual(guard.check(replace(view), binding), 'unknown')
        clock.value += 6
        self.assertEqual(guard.check(view, binding), 'unknown')
        with self.assertRaises(DeletionGuardError):
            guard.bind_browse('synthetic-seller', {**capture(), 'seller': {'userId': 'wrong'}}, user_id='synthetic-immutable')

    def test_weak_live_registry_is_bounded_without_evicting_live_capture_and_queries_deduplicate_ids(self):
        guard = IndexedDeletionGuard(self.fixture.reader(), KEY, max_bindings=2)
        first = guard.bind_browse('a', capture('a'), user_id='same-immutable')
        second = guard.bind_browse('b', capture('b'), user_id='same-immutable')
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_binding_capacity$'):
            guard.bind_browse('c', capture('c'), user_id='third')
        view = guard.snapshot()
        self.assertEqual(len(view._queried), 1)
        self.assertEqual(guard.check(view, first), 'allowed')
        del second, view
        gc.collect()
        third = guard.bind_browse('c', capture('c'), user_id='third')
        self.assertIsNotNone(third)

    def test_batch_paging_scales_with_candidates_not_lifetime_notifications(self):
        bindings = [self.guard.bind_browse('seller-' + str(n), capture('seller-' + str(n)), user_id='immutable-' + str(n)) for n in range(120)]
        view = self.guard.snapshot()
        self.assertTrue(all(self.guard.check(view, b) == 'allowed' for b in bindings))
        batches = [body for action, body in self.fixture.calls if action == 'batchGet']
        self.assertEqual([len(body['documents']) for body in batches], [50, 50, 22])
        self.assertEqual(len({body['transaction'] for body in batches}), 1)

    def test_readonly_transaction_is_consistent_and_next_snapshot_observes_new_deletion(self):
        self.fixture.on_begin = lambda: self.fixture.add()
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'allowed')
        self.fixture.on_begin = None
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        self.assertEqual(len(self.fixture.closed), 2)

    def test_auxiliary_restore_gate_closed_missing_changed_or_unreadable_blocks_without_history_list(self):
        gate = Authority()
        guard = IndexedDeletionGuard(self.fixture.reader(), KEY, gate_reader=gate)
        bound = guard.bind_browse('synthetic-seller', capture(), user_id='synthetic-immutable')
        self.assertEqual(guard.check(guard.snapshot(), bound), 'allowed')
        self.assertFalse(any(row[0] == 'list' for row in gate.calls))
        for mode in ['closed', 'replay', 'missing']:
            original = copy.deepcopy(gate.rows)
            if mode == 'missing': del gate.rows[GATE]
            else: gate.rows[GATE]['value']['mode'] = mode
            with self.subTest(mode=mode), self.assertRaises(DeletionGuardError): guard.snapshot()
            gate.rows = original
        calls = 0
        def race(name):
            nonlocal calls
            if name == GATE:
                calls += 1
                if calls == 2: gate.put(GATE, gate.rows[GATE]['value'])
        gate.on_read = race
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_changed$'): guard.snapshot()

    def test_production_browse_fences_a_stale_restore_epoch_before_dispatch_and_before_publication(self):
        gate = Authority()
        control = self.fixture.docs[CONTROL_PATH]['value']
        control['restoreEpoch'] = 7
        guard = IndexedDeletionGuard(self.fixture.reader(), KEY, gate_reader=gate, expected_restore_epoch=7)
        now = datetime(2026, 11, 7, tzinfo=timezone.utc)
        budget = DispatchBudget(max_requests=4, seconds=120)
        calls = []
        change_during_request = False

        def transport(method, path, **kwargs):
            kwargs['before_dispatch']()
            calls.append(method)
            if change_during_request:
                control['restoreEpoch'] = 8
            return {'access_token': 'synthetic-token', 'expires_in': 600} if method == 'POST' else {'total': 0}

        with patch('pokemon_index.approved_sources._https_json', transport):
            client = BrowseClient('synthetic-id', 'synthetic-secret', allow_network=True, production_approved=True,
                display_approved=True, read_until=now + timedelta(minutes=2), request_budget=4,
                now=lambda: now, dispatch_budget=budget, deletion_guard=guard, transport=transport)
            source = ApprovedSources(policies={'ebay_us': {'mode': 'api_only', 'api_approved': True,
                'crawl_approved': False, 'access_approval': 'synthetic-review', 'photo_display_approved': False,
                'partner_handoff_allowed': False}}, budget=budget, ebay_client=client, enabled=True, deletion_guard=guard)
            control['restoreEpoch'] = 8
            with self.assertRaises(EbayDeletionUnavailable):
                source.search('ebay_us', 'Synthetic card')
            self.assertEqual(calls, [])
            control['restoreEpoch'] = 7
            self.assertEqual(source.search('ebay_us', 'Synthetic card')['listings'], [])
            self.assertEqual(calls, ['POST', 'GET'])
            change_during_request = True
            with self.assertRaises(EbayDeletionUnavailable):
                source.search('ebay_us', 'Synthetic card')
            self.assertEqual(calls, ['POST', 'GET', 'GET'])
            self.assertFalse(source.listings)

    def test_index_requires_exact_independent_receipt_membership_and_original_metadata(self):
        receipt_id, hashes = self.fixture.add()
        originals = copy.deepcopy(self.fixture.docs)
        index_path = INDEX_ROOT + self.fixture.common['identityKeyId'] + '.userId.' + hashes['userId']
        for change in ['missing-receipt', 'wrong-user', 'wrong-key', 'wrong-time', 'wrong-index', 'zero-sequence', 'future-sequence']:
            self.fixture.docs = copy.deepcopy(originals)
            if change == 'missing-receipt': del self.fixture.docs[RECEIPT_ROOT + receipt_id]
            elif change == 'wrong-index': self.fixture.docs[index_path]['value']['userIdHash'] = 'a' * 64
            elif change == 'wrong-key': self.fixture.docs[RECEIPT_ROOT + receipt_id]['value']['identityKeyId'] = 'a' * 64
            elif change == 'wrong-time': self.fixture.docs[RECEIPT_ROOT + receipt_id]['value']['receivedAt'] = True
            elif change == 'zero-sequence': self.fixture.docs[RECEIPT_ROOT + receipt_id]['value']['sequence'] = 0
            elif change == 'future-sequence': self.fixture.docs[RECEIPT_ROOT + receipt_id]['value']['sequence'] = self.fixture.docs[CONTROL_PATH]['value']['epoch'] + 1
            else: self.fixture.docs[RECEIPT_ROOT + receipt_id]['value']['identityHashes']['userId'] = 'a' * 64
            with self.subTest(change=change), self.assertRaises(DeletionGuardError): self.guard.snapshot()
            self.assertFalse(self.fixture.transactions)

    def test_control_schema_key_store_epoch_restore_epoch_and_mode_fail_closed(self):
        original = copy.deepcopy(self.fixture.docs[CONTROL_PATH])
        for name, value in [('schema', 'wrong'), ('identityKeyId', 'a' * 64), ('storeBinding', 'a' * 64),
                            ('epoch', True), ('restoreEpoch', -1), ('mode', 'closed'), ('mode', 'replay')]:
            self.fixture.docs[CONTROL_PATH] = copy.deepcopy(original)
            self.fixture.docs[CONTROL_PATH]['value'][name] = value
            with self.subTest(name=name), self.assertRaises(DeletionGuardError): self.guard.snapshot()
            self.assertFalse(self.fixture.transactions)

    def test_missing_duplicate_unrequested_or_cross_transaction_batch_rows_are_never_absence_proof(self):
        changes = [lambda rows, _body: rows[:-1], lambda rows, _body: [rows[0], rows[0]],
                   lambda rows, _body: [{**row, 'transaction': 'wrong'} for row in rows],
                   lambda rows, _body: [{**row, 'missing': FIRESTORE_DATABASE + '/documents/wrong/path'} if 'missing' in row else row for row in rows]]
        for change in changes:
            self.fixture.on_batch = change
            with self.subTest(change=change), self.assertRaises(DeletionGuardError): self.guard.snapshot()
            self.assertFalse(self.fixture.transactions)

    def test_timeout_closes_known_read_transaction_and_failed_cleanup_never_returns_allowed(self):
        self.fixture.delay['batchGet'] = 0.1
        guard = IndexedDeletionGuard(self.fixture.reader(), KEY, io_seconds=0.25)
        bound = guard.bind_browse('synthetic-seller', capture(), user_id='synthetic-immutable')
        with self.assertRaises(DeletionGuardError): guard.snapshot()
        self.assertFalse(self.fixture.transactions)
        self.assertEqual(len(guard._views), 0)
        self.fixture.delay.clear();self.fixture.fail_rollback = True
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_firestore_rollback_failed$'): guard.snapshot()
        self.assertEqual(guard.check(None, bound), 'unknown')

    def test_configuration_is_metadata_only_and_actual_gcs_fallback_is_disabled(self):
        env = {'EBAY_DELETION_STATE_GUARD_ENABLED': 'true', 'EBAY_DELETION_HASH_KEY': KEY,
               'EBAY_DELETION_QUEUE_BUCKET': 'synthetic-queue', 'EBAY_DELETION_AUTHORITY_DRIVER': 'firestore',
               'EBAY_DELETION_FIRESTORE_DATABASE': FIRESTORE_DATABASE}
        guard = configure(env, enabled=True)
        self.assertIsInstance(guard, IndexedDeletionGuard)
        self.assertIsNone(guard.reader._token)
        self.assertIsNone(guard.backend._token)
        for update in [{'EBAY_DELETION_AUTHORITY_DRIVER': 'gcs'}, {'EBAY_DELETION_FIRESTORE_DATABASE': 'projects/wrong/databases/other'}, {'EBAY_DELETION_QUEUE_BUCKET': None}]:
            with self.subTest(update=update), self.assertRaises(DeletionGuardError): configure({**env, **update}, enabled=True)
        self.assertIsNone(configure({'EBAY_DELETION_HASH_KEY': object()}))

    def test_actual_node_firestore_receipt_and_codec_are_accepted_by_python_transactional_reader(self):
        code = """const {firestoreMemory}=require('./tests/helpers/ebay-firestore-memory.cjs');
          const {notification}=require('./src/lib/pokemon/ebayDeletion.cjs'),{KEY}=require('./tests/helpers/ebay-memory.cjs');
          (async()=>{const h=firestoreMemory();const n=notification(Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:'synthetic-python-indexed-bridge',eventDate:'2026-11-04T00:00:00Z',publishDate:'2026-11-04T00:00:01Z',publishAttemptCount:1,data:{userId:'synthetic-immutable',username:'old-name'}}})),KEY,{includeIdentityHashes:true});await h.ledger.accept(n);console.log(JSON.stringify({key:KEY,docs:[...h.map]}));})().catch(()=>{process.stderr.write('synthetic_indexed_bridge_failed');process.exitCode=1;});"""
        result = subprocess.run(['node', '--require', './tests/helpers/offline-network-guard.cjs', '-e', code], cwd='..', capture_output=True, text=True, check=True)
        fixture = json.loads(result.stdout)
        transport = FirestoreFixture(fixture['key'])
        transport.docs = dict(fixture['docs'])
        guard = IndexedDeletionGuard(transport.reader(), fixture['key'])
        binding = guard.bind_browse('new-name', capture('new-name'), user_id='synthetic-immutable')
        self.assertEqual(guard.check(guard.snapshot(), binding), 'deleted')
        payload = {'control': transport.docs[CONTROL_PATH]['value'], 'numbers': [0, 9007199254740991, None, True]}
        codec = "console.log(JSON.stringify(require('./src/lib/pokemon/ebayFirestoreDeletion.cjs').encodeFields(JSON.parse(process.argv[1]))));"
        encoded = subprocess.check_output(['node', '--require', './tests/helpers/offline-network-guard.cjs', '-e', codec, json.dumps(payload)], cwd='..', text=True)
        self.assertEqual(decode_fields(json.loads(encoded)), payload)

    def test_concurrent_snapshots_never_share_or_close_another_read_transaction(self):
        self.fixture.add()
        results, failures = [], []
        def snapshot():
            try: results.append(self.guard.check(self.guard.snapshot(), self.binding))
            except Exception as error: failures.append(type(error).__name__)
        threads = [threading.Thread(target=snapshot, daemon=True) for _ in range(4)]
        for thread in threads: thread.start()
        for thread in threads: thread.join(1)
        self.assertFalse(any(thread.is_alive() for thread in threads))
        self.assertFalse(failures)
        self.assertEqual(results, ['deleted'] * 4)
        self.assertEqual(len(set(self.fixture.closed)), 4)
        self.assertFalse(self.fixture.transactions)

    def test_fixed_native_firestore_transport_allows_only_bounded_read_rpc_posts(self):
        sent = []
        class Response:
            status = 200
            def __init__(self): self.closed = False
            def isclosed(self): return self.closed
            def read1(self, _size): self.closed = True;return b'{"transaction":"c3ludGhldGlj"}'
            def close(self): self.closed = True
        class Connection:
            def __init__(self, *_args, **_kwargs): self.sock = self
            def connect(self): pass
            def settimeout(self, _value): pass
            def request(self, *args, **kwargs): sent.append((args, kwargs))
            def getresponse(self): return Response()
            def close(self): pass
        url = 'https://firestore.googleapis.com' + FIRESTORE_DOCUMENTS + ':beginTransaction'
        payload = b'{"options":{"readOnly":{}}}'
        with patch('pokemon_index.ebay_deletion_guard.http.client.HTTPSConnection', Connection):
            self.assertEqual(_blocking_transport(url, headers={'Authorization': 'Bearer synthetic'}, timeout=1,
                cancelled=threading.Event(), connection_slot=[], method='POST', body=payload), (200, {'transaction': 'c3ludGhldGlj'}))
        self.assertEqual(sent[0][0], ('POST', FIRESTORE_DOCUMENTS + ':beginTransaction'))
        self.assertEqual(sent[0][1]['body'], payload)
        for forbidden, method, body in [(url.replace(':beginTransaction', ':commit'), 'POST', payload),
                (url.replace('pivota-prod', 'wrong-project'), 'POST', payload), (url + '?proxy=1', 'POST', payload),
                (url, 'GET', None), (url, 'POST', b'x' * 65537), ('https://storage.googleapis.com/synthetic', 'POST', payload)]:
            with self.subTest(url=forbidden), self.assertRaises(DeletionGuardError):
                _blocking_transport(forbidden, headers={}, timeout=1, cancelled=threading.Event(), connection_slot=[], method=method, body=body)

    def test_invalid_queries_and_field_codec_fail_before_any_transaction_or_absence_proof(self):
        for query in [[{'kind': 'userId', 'hash': '../raw'}], [{'kind': 'raw', 'hash': 'a' * 64}],
                      [{'kind': 'userId', 'hash': 'a' * 64}] * 2, [{'kind': 'userId', 'hash': 'a' * 64, 'raw': 'seller'}]]:
            with self.subTest(query=query), self.assertRaises(DeletionGuardError):
                self.fixture.reader().lookup(query, time.monotonic() + 5)
        self.assertFalse(self.fixture.calls)
        for field in [{'integerValue': '9007199254740992'}, {'integerValue': '01'}, {'doubleValue': 1},
                      {'stringValue': 'x' * 16385}, {'stringValue': 'x', 'integerValue': '1'}]:
            with self.subTest(field_type=list(field)), self.assertRaises(DeletionGuardError):
                decode_fields({'test': field})

    def test_protojson_omitted_empty_collection_fields_are_accepted_without_accepting_unknown_or_wrong_fields(self):
        self.assertEqual(decode_fields({'names': {'arrayValue': {}}, 'fields': {'mapValue': {}}}), {'names': [], 'fields': {}})
        self.assertEqual(decode_fields({'names': {'arrayValue': {'values': []}}, 'fields': {'mapValue': {'fields': {}}}}), {'names': [], 'fields': {}})
        for field in [{'arrayValue': {'unknown': []}}, {'arrayValue': {'values': None}}, {'arrayValue': []},
                      {'mapValue': {'unknown': {}}}, {'mapValue': {'fields': None}}, {'mapValue': []}]:
            with self.subTest(field=field), self.assertRaises(DeletionGuardError): decode_fields({'value': field})


if __name__ == '__main__': unittest.main()
