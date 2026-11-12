import copy
from dataclasses import replace
import json
import math
import subprocess
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit, parse_qs, unquote
from pokemon_index.ebay_deletion_guard import (GATE, FENCE, ROOT, SharedDeletionGuard, QueueReader,
    DeletionGuardError, configure, identity_hash, identity_key_id, capture_sha256)
from tests.ebay_guard_fixtures import Authority, Clock, KEY, capture


class SharedGuardTests(unittest.TestCase):
    def setUp(self):
        self.backend, self.clock = Authority(), Clock()
        self.guard = SharedDeletionGuard(self.backend, KEY, clock=self.clock)
        self.row = capture()
        self.binding = self.guard.bind_browse(self.row['seller_native_id'], self.row)

    def test_open_authority_without_tombstones_allows_server_bound_capture(self):
        view = self.guard.snapshot()
        self.assertEqual(self.guard.check(view, self.binding), 'allowed')
        self.assertEqual(self.binding.capture_sha256, capture_sha256(self.row))
        self.assertNotIn('synthetic-seller', repr(self.binding))
        self.assertNotIn(KEY, repr(view))
        self.assertFalse(hasattr(view, '__dict__'))

    def test_typed_matching_seller_deleted_but_cross_domain_stays_unknown_not_deleted(self):
        for kind in ['username', 'userId', 'eiasToken']:
            with self.subTest(kind=kind):
                self.backend.add('synthetic-seller', kind=kind)
                self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted' if kind == 'username' else 'unknown')

    def test_nonmatching_v2_identity_cannot_prove_different_ebay_account(self):
        self.backend.add('other-seller')
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'unknown')
        self.assertEqual(len([n for n in self.backend.rows if n.startswith(ROOT)]), 1)

    def test_identity_algorithms_match_actual_node_exports_without_reinterpreting_fields(self):
        code = "const e=require('./src/lib/pokemon/ebayDeletion.cjs');const k=process.argv[1],v=process.argv[2];console.log(JSON.stringify([e.identityKeyId(k),...['userId','username','eiasToken'].map(t=>e.identityHash(v,k,t))]));"
        result = subprocess.run(['node', '-e', code, KEY, 'Synthetic-Seller'], cwd='..', capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(result.stdout), [identity_key_id(KEY), *[identity_hash('Synthetic-Seller', KEY, kind) for kind in ['userId', 'username', 'eiasToken']]])
        self.assertNotEqual(identity_hash('Synthetic-Seller', KEY), identity_hash('synthetic-seller', KEY))
        self.assertNotEqual(identity_hash(' Synthetic-Seller ', KEY), identity_hash('Synthetic-Seller', KEY))

    def test_binding_does_not_infer_generic_id_or_source_or_accept_changed_raw_username(self):
        for change in [{'source': 'mercari'}, {'native_id': 'v1|123456789012|1'}, {'url': 'https://example.invalid/item'},
                       {'seller_native_id': 'other'}, {'seller_native_id': None}, {'observed_at': None}]:
            with self.subTest(change=change), self.assertRaises(DeletionGuardError):
                self.guard.bind_browse('synthetic-seller', {**self.row, **change})

    def test_private_proofs_cannot_be_forged_by_copying_owner_or_mutating_fields(self):
        view = self.guard.snapshot()
        for altered in [replace(self.binding, _identity='f' * 64), replace(self.binding, source='mercari'), replace(self.binding, capture_sha256='b' * 64)]:
            self.assertEqual(self.guard.check(view, altered), 'unknown')
        self.backend.add('synthetic-seller')
        deleted = self.guard.snapshot()
        self.assertEqual(self.guard.check(replace(deleted, _identities=frozenset()), self.binding), 'unknown')
        foreign = SharedDeletionGuard(self.backend, KEY, clock=self.clock)
        self.assertEqual(foreign.check(view, self.binding), 'unknown')
        self.assertEqual(self.guard.check(view, {'seller': {'id': 'synthetic-seller'}}), 'unknown')

    def test_expired_or_rollback_or_nonfinite_snapshot_clock_fails_closed(self):
        view = self.guard.snapshot()
        for value in [105, 99, math.nan, math.inf]:
            self.clock.value = value
            self.assertEqual(self.guard.check(view, self.binding), 'unknown')

    def test_gate_missing_wrong_key_schema_mode_and_extra_fields_fail_closed(self):
        original = copy.deepcopy(self.backend.rows[GATE])
        for value in [None, {}, {**original['value'], 'identityKeyId': 'f' * 64}, {**original['value'], 'schema': 'v1'},
                      {**original['value'], 'mode': 'closed'}, {**original['value'], 'mode': 'replay'}, {**original['value'], 'extra': True}]:
            with self.subTest(value=value):
                if value is None: self.backend.rows.pop(GATE, None)
                else: self.backend.put(GATE, value)
                with self.assertRaises(DeletionGuardError): self.guard.snapshot()

    def test_notification_fence_missing_malformed_or_writing_never_uses_old_snapshot(self):
        initial = copy.deepcopy(self.backend.rows[FENCE]['value'])
        for value in [None, {**initial, 'state': 'writing'}, {**initial, 'identityKeyId': 'b' * 64},
                      {**initial, 'leaseUntil': False}, {**initial, 'pending': {}}, {**initial, 'owner': 'owner'}, {**initial, 'unexpected': 1}]:
            with self.subTest(value=value):
                if value is None: self.backend.rows.pop(FENCE, None)
                else: self.backend.put(FENCE, value)
                with self.assertRaises(DeletionGuardError): self.guard.snapshot()

    def test_no_authority_snapshot_is_cached_between_operations(self):
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'allowed')
        self.backend.add('synthetic-seller')
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')

    def test_two_replicas_observe_new_shared_tombstone_without_shared_process_memory(self):
        other = SharedDeletionGuard(self.backend, KEY, clock=self.clock)
        other_binding = other.bind_browse('synthetic-seller', self.row)
        self.assertEqual(other.check(other.snapshot(), other_binding), 'allowed')
        self.backend.add('synthetic-seller')
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        self.assertEqual(other.check(other.snapshot(), other_binding), 'deleted')

    def test_actual_signed_node_receiver_durable_ack_is_visible_to_python_guard(self):
        code = r"""
const {Readable}=require('node:stream'),{generateKeyPairSync,sign}=require('node:crypto');
const {createReceiver,identityKeyId,PATH}=require('./src/lib/pokemon/ebayDeletion.cjs');
const {GATE}=require('./src/lib/pokemon/ebayDeletionStore.cjs');
const {FENCE,stableFenceValue}=require('./src/lib/pokemon/ebayNotificationFence.cjs');
const {memory}=require('./tests/helpers/ebay-memory.cjs');
(async()=>{const key=process.argv[1],queue=memory(),{privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 await queue.write(GATE,{schema:'pot.ebay-restore-gate.v2',identityKeyId:identityKeyId(key),mode:'open'},'0');
 await queue.write(FENCE,stableFenceValue(key),'0');
 const raw=Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},notification:{notificationId:'synthetic-node-python-bridge',eventDate:'2026-11-02T00:00:00Z',publishDate:'2026-11-02T00:00:01Z',publishAttemptCount:1,data:{userId:'synthetic-immutable-account',username:'synthetic-seller'}}}));
 const sig=Buffer.from(JSON.stringify({kid:'synthetic-ec',alg:'ecdsa',signature:sign('sha1',raw,privateKey).toString('base64')})).toString('base64');
 const receive=createReceiver({config:{hashKey:key},backend:queue,getKey:async()=>publicKey,now:()=>1900000000000});
 const req=Readable.from([raw]);Object.assign(req,{url:PATH,method:'POST',headers:{'content-type':'application/json','x-ebay-signature':sig},rawHeaders:['X-EBAY-SIGNATURE',sig]});
 let status;await receive(req,{writeHead:v=>{status=v;},end:()=>{}});
 if(status!==204)throw Error('synthetic_bridge_not_acknowledged');
 process.stdout.write(JSON.stringify({status,rows:[...queue.map]}));
})().catch(()=>{process.stderr.write('synthetic_bridge_failed');process.exitCode=1;});
"""
        result = subprocess.run(['node', '--require', './tests/helpers/offline-network-guard.cjs', '-e', code, KEY], cwd='..', capture_output=True, text=True, check=True)
        document = json.loads(result.stdout)
        self.assertEqual(document['status'], 204)
        self.assertNotIn('synthetic-seller', result.stdout)
        self.backend.rows = dict(document['rows'])
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        self.assertEqual(self.backend.rows[FENCE]['value']['state'], 'stable')
        self.assertTrue(any(n.startswith('ebay-deletion/v1/tasks/') for n in self.backend.rows))

    def test_page_two_is_scanned_and_boundaries_do_not_drop_tombstones(self):
        for index in range(1, 202): self.backend.add('other-' + str(index), index=index, commit=False)
        self.backend.add('synthetic-seller', index=202)
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        self.assertEqual(len([c for c in self.backend.calls if c[0] == 'list']), 2)

    def test_notification_inserted_behind_pagination_cursor_invalidates_entire_view(self):
        for index in range(2, 203): self.backend.add('other-' + str(index), index=index, commit=False)
        def arrival(_prefix, cursor, _page):
            if cursor is None: self.backend.add('synthetic-seller', index=1)
        self.backend.on_page = arrival
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_changed$'):
            self.guard.snapshot()

    def test_gate_close_then_reopen_is_detected_even_if_final_mode_open(self):
        def transition(_prefix, _cursor, _page):
            self.backend.put(GATE, {**self.backend.rows[GATE]['value'], 'mode': 'closed'})
            self.backend.put(GATE, {**self.backend.rows[GATE]['value'], 'mode': 'open'})
        self.backend.on_page = transition
        with self.assertRaises(DeletionGuardError): self.guard.snapshot()

    def test_fence_busy_during_scan_blocks_and_does_not_repair_or_write_from_reader(self):
        def transition(_prefix, _cursor, _page):
            self.backend.put(FENCE, {**self.backend.rows[FENCE]['value'], 'state': 'writing'})
        self.backend.on_page = transition
        with self.assertRaises(DeletionGuardError): self.guard.snapshot()
        self.assertEqual(self.backend.rows[FENCE]['value']['state'], 'writing')

    def test_listed_tombstone_missing_bad_record_or_other_key_never_becomes_empty_success(self):
        for mode in ['missing', 'schema', 'key', 'ids', 'duplicate', 'extra']:
            with self.subTest(mode=mode):
                authority = Authority();authority.add('synthetic-seller');name = next(n for n in authority.rows if n.startswith(ROOT))
                if mode == 'missing': authority.on_read = lambda n: authority.rows.pop(n, None) if n == name else None
                else:
                    value = authority.rows[name]['value']
                    if mode == 'schema': value['identitySchema'] = 'old'
                    if mode == 'key': value['identityKeyId'] = 'f' * 64
                    if mode == 'ids': value['identities'] = ['not-hash']
                    if mode == 'duplicate': value['identities'] *= 2
                    if mode == 'extra': value['raw'] = 'not permitted'
                with self.assertRaises(DeletionGuardError): SharedDeletionGuard(authority, KEY).snapshot()

    def test_bad_pages_repeated_cursor_and_scan_limits_do_not_truncate_to_success(self):
        for page in [{'names': [ROOT + '../bad.json'], 'cursor': None}, {'names': [ROOT + 'a.json'] * 2, 'cursor': None},
                     {'names': [], 'cursor': 'repeat'}, {'names': [], 'cursor': ''}, {'names': [], 'cursor': False}]:
            with self.subTest(page=page):
                self.backend.list_page = lambda *_args: page
                with self.assertRaises(DeletionGuardError): self.guard.snapshot()
        authority = Authority()
        for index in range(201): authority.add('other-' + str(index), index, commit=False)
        with self.assertRaises(DeletionGuardError): SharedDeletionGuard(authority, KEY, max_records=200).snapshot()

    def test_deadline_and_io_failure_use_only_fixed_codes_without_secret_or_body(self):
        self.backend.on_page = lambda *_args: setattr(self.clock, 'value', 106)
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_timeout$'): self.guard.snapshot()
        self.clock.value = 100
        self.backend.read = lambda *_args: (_ for _ in ()).throw(RuntimeError(KEY + ' private response'))
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_unavailable$'): self.guard.snapshot()
        for deadline in [99, False, math.inf, math.nan]:
            with self.subTest(deadline=deadline), self.assertRaises(DeletionGuardError): self.guard.snapshot(deadline)

    def test_configuration_is_default_off_and_reads_no_credentials_or_storage(self):
        calls = []
        def factory(bucket, *, authority_bucket):
            calls.append((bucket, authority_bucket))
            self.backend.bucket, self.backend.authority_bucket = bucket, authority_bucket
            self.backend.read_authority_head = lambda _deadline: None
            self.backend.read_authority_receipt = lambda _notification_id, _deadline: None
            return self.backend
        self.assertIsNone(configure({'EBAY_DELETION_HASH_KEY': object()}, reader_factory=factory))
        self.assertEqual(calls, [])
        for env in [{}, {'EBAY_DELETION_STATE_GUARD_ENABLED': 'false'}, {'EBAY_DELETION_STATE_GUARD_ENABLED': 'true', 'EBAY_DELETION_HASH_KEY': 'short'}]:
            with self.assertRaises(DeletionGuardError): configure(env, enabled=True, reader_factory=factory)
        self.assertEqual(calls, [])
        guard = configure({'EBAY_DELETION_STATE_GUARD_ENABLED': 'true', 'EBAY_DELETION_HASH_KEY': KEY,
            'EBAY_DELETION_QUEUE_BUCKET': 'synthetic-queue', 'EBAY_DELETION_AUTHORITY_BUCKET': 'synthetic-authority'},
            enabled=True, reader_factory=factory)
        self.assertIsInstance(guard, SharedDeletionGuard)
        self.assertEqual(self.backend.calls, [])


class QueueReaderTests(unittest.TestCase):
    def setUp(self):
        self.authority, self.clock, self.calls = Authority(), Clock(), []
        def io(url, *, headers, timeout):
            self.calls.append((url, headers, timeout))
            parsed = urlsplit(url)
            if parsed.hostname == 'metadata.google.internal': return 200, {'access_token': 'synthetic-token', 'expires_in': 3600}
            self.assertEqual(parsed.hostname, 'storage.googleapis.com')
            self.assertEqual(headers, {'Authorization': 'Bearer synthetic-token'})
            query = parse_qs(parsed.query)
            if parsed.path.endswith('/o'):
                page = self.authority.list_page(ROOT, query.get('pageToken', [None])[0], 200)
                return 200, {'items': [{'name': name} for name in page['names']], **({'nextPageToken': page['cursor']} if page['cursor'] else {})}
            name = unquote(parsed.path.split('/o/', 1)[1]);row = self.authority.rows.get(name)
            if not row: return 404, None
            if query.get('alt') == ['media']:
                self.assertEqual(query['generation'], [row['generation']])
                return 200, copy.deepcopy(row['value'])
            return 200, {'generation': row['generation'], 'size': str(len(json.dumps(row['value']).encode()))}
        self.reader = QueueReader('synthetic-queue', io=io, clock=self.clock)

    def test_real_reader_pins_generation_fixed_hosts_token_cache_and_only_reads_allowed_namespace(self):
        self.assertEqual(self.reader.read(GATE, 105), self.authority.rows[GATE])
        self.assertEqual(self.reader.read(FENCE, 105), self.authority.rows[FENCE])
        self.assertEqual(self.reader.list_page(ROOT, None, 105), {'names': [], 'cursor': None})
        self.assertEqual(sum('metadata.google.internal' in c[0] for c in self.calls), 1)
        self.assertTrue(all(0 < c[2] <= 1.5 for c in self.calls))
        for name in ['beta-v1/owners/other.json', ROOT + '../a.json', 'secret']:
            with self.assertRaises(DeletionGuardError): self.reader.read(name, 105)
        with self.assertRaises(DeletionGuardError): self.reader.list_page('beta-v1/', None, 105)

    def test_gcs_metadata_and_generation_boundaries_reject_malformed_or_disappearing_rows(self):
        for value in [None, {'generation': '0', 'size': '10'}, {'generation': '1', 'size': '2097153'}, {'generation': '1', 'size': True}]:
            with self.subTest(value=value):
                self.reader._token, self.reader._token_until = 'synthetic-token', 200
                self.reader.io = lambda *_args, **_kwargs: (200, value)
                with self.assertRaises(DeletionGuardError): self.reader.read(GATE, 105)

    def test_stuck_dns_is_caller_bounded_and_stragglers_cannot_create_unlimited_threads(self):
        from pokemon_index.ebay_deletion_guard import _transport
        release, entered, finished, cancellations = threading.Event(), [], [], []
        def blocked(_url, *, cancelled, **_kwargs):
            marker = threading.Event();entered.append(marker);marker.set()
            try:
                release.wait(2)
                cancellations.append(cancelled.is_set())
                return 200, {'not_dispatched': True}
            finally: finished.append(True)
        with patch('pokemon_index.ebay_deletion_guard._blocking_transport', blocked):
            try:
                for _ in range(4):
                    start = time.monotonic()
                    with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_timeout$'):
                        _transport('https://storage.googleapis.com/synthetic', headers={}, timeout=0.02)
                    self.assertLess(time.monotonic() - start, 0.3)
                self.assertEqual(len(entered), 4)
                with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_busy$'):
                    _transport('https://storage.googleapis.com/synthetic', headers={}, timeout=0.02)
                self.assertEqual(len(entered), 4)
            finally:
                release.set()
                end = time.monotonic() + 1
                while len(finished) < 4 and time.monotonic() < end: threading.Event().wait(0.001)
        self.assertEqual(cancellations, [True] * 4)
        self.assertEqual(len(finished), 4)

    def test_timed_out_real_dns_cannot_send_credentials_after_resolver_unblocks(self):
        from pokemon_index.ebay_deletion_guard import _transport
        release, entered, sent, returned = threading.Event(), threading.Event(), [], threading.Event()
        class Connection:
            def __init__(self, *_args, **_kwargs): self.sock = self
            def connect(self): entered.set();release.wait(2);returned.set()
            def request(self, *_args, **_kwargs): sent.append(True)
            def settimeout(self, *_args): pass
            def close(self): pass
        with patch('pokemon_index.ebay_deletion_guard.http.client.HTTPSConnection', Connection):
            try:
                with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_timeout$'):
                    _transport('https://storage.googleapis.com/synthetic', headers={'Authorization': 'Bearer synthetic'}, timeout=0.02)
                self.assertTrue(entered.is_set())
            finally: release.set();self.assertTrue(returned.wait(1))
        self.assertEqual(sent, [])

    def _native_http_cancellation_case(self, pause_at=None, response_bytes=None):
        """Keep native request/send; replace only the actual socket/connect."""
        import http.client
        import io
        from pokemon_index import ebay_deletion_guard as guard
        entered, release, caller_returned, worker_finished = (threading.Event() for _ in range(4))
        state = {'connections': 0, 'sent': [], 'results': [], 'errors': []}

        class Body(io.BytesIO):
            def read1(self, length=-1):
                if pause_at == 'response_read':
                    entered.set()
                    release.wait(2)
                return super().read1(length)

        class Socket:
            def settimeout(self, _timeout):
                if pause_at == 'before_request':
                    entered.set()
                    release.wait(2)

            def sendall(self, data):
                state['sent'].append({'after_return': caller_returned.is_set(),
                    'authorization': b'Bearer synthetic-deadline-test' in data})

            def makefile(self, *_args):
                return Body(response_bytes or b'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}')

            def close(self):
                pass

        class Connection(http.client.HTTPConnection):
            def connect(self):
                state['connections'] += 1
                self.sock = Socket()

            def send(self, data):
                if pause_at == 'inside_send':
                    # The worker already passed its last send cancellation
                    # check. Its native sender must not auto-open a socket
                    # after the caller times out and closes the old one.
                    entered.set()
                    release.wait(2)
                return super().send(data)

        blocking = guard._blocking_transport

        def observed(*args, **kwargs):
            try:
                return blocking(*args, **kwargs)
            finally:
                worker_finished.set()

        def invoke():
            try:
                state['results'].append(guard._transport('https://storage.googleapis.com/synthetic',
                    headers={'Authorization': 'Bearer synthetic-deadline-test'}, timeout=0.05))
            except DeletionGuardError as exc:
                state['errors'].append(str(exc))
            finally:
                caller_returned.set()

        with patch.object(guard.http.client, 'HTTPSConnection', Connection), \
                patch.object(guard, '_blocking_transport', observed):
            caller = threading.Thread(target=invoke)
            caller.start()
            try:
                if pause_at is not None:
                    self.assertTrue(entered.wait(1))
                    self.assertTrue(caller_returned.wait(1))
                    self.assertEqual(state['errors'], ['ebay_deletion_guard_timeout'])
                release.set()
                self.assertTrue(worker_finished.wait(1))
            finally:
                release.set()
                caller.join(1)
                self.assertFalse(caller.is_alive())
        return state

    def test_timeout_before_request_does_not_reconnect_or_send_authorization(self):
        result = self._native_http_cancellation_case('before_request')
        self.assertEqual(result['connections'], 1)
        self.assertEqual(result['sent'], [])
        self.assertEqual(result['results'], [])

    def test_timeout_inside_native_send_cannot_reopen_the_closed_connection(self):
        result = self._native_http_cancellation_case('inside_send')
        self.assertEqual(result['connections'], 1)
        self.assertEqual(result['sent'], [])
        self.assertEqual(result['results'], [])

    def test_native_request_and_send_still_work_before_the_deadline(self):
        result = self._native_http_cancellation_case()
        self.assertEqual(result['connections'], 1)
        self.assertEqual(result['sent'], [{'after_return': False, 'authorization': True}])
        self.assertEqual(result['results'], [(200, {})])
        self.assertEqual(result['errors'], [])

    def test_connection_close_and_http_10_bodies_use_the_response_socket(self):
        for wire in [b'HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}',
                     b'HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\n{}',
                     b'HTTP/1.0 200 OK\r\n\r\n{}']:
            with self.subTest(wire=wire):
                result = self._native_http_cancellation_case(response_bytes=wire)
                self.assertEqual(result['connections'], 1)
                self.assertEqual(result['results'], [(200, {})])
                self.assertEqual(result['errors'], [])

    def test_slow_close_delimited_response_remains_caller_bounded(self):
        result = self._native_http_cancellation_case('response_read',
            response_bytes=b'HTTP/1.0 200 OK\r\n\r\n{}')
        self.assertEqual(result['connections'], 1)
        self.assertEqual(result['results'], [])
        self.assertEqual(result['errors'], ['ebay_deletion_guard_timeout'])
        self.assertEqual(result['sent'], [{'after_return': False, 'authorization': True}])


if __name__ == '__main__': unittest.main()
