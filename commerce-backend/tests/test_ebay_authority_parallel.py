"""Bounded authority scans: synthetic latency and intercepted transports only."""
import copy
import json
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, unquote, urlsplit

from pokemon_index.ebay_deletion_guard import (AUTHORITY_HEAD, AUTHORITY_RECEIPTS, ROOT,
    DeletionGuardError, QueueReader, SharedDeletionGuard, _transport)
from tests.ebay_guard_fixtures import KEY, capture
from tests.test_ebay_authority_guard import WitnessedQueue


def populated(count):
    fixture = WitnessedQueue()
    for index in range(count):
        fixture.queue.add('synthetic-seller' if index == count - 1 else 'other-' + str(index), index, commit=False)
    fixture.commit_head()
    return fixture


class LatencyGCS:
    """Generation-pinned object responses; never opens a socket."""
    def __init__(self, fixture, delay):
        self.fixture, self.delay = fixture, delay
        self.lock, self.active, self.peak, self.calls = threading.Lock(), 0, 0, 0
        self.idle = threading.Event()
        self.idle.set()

    def __call__(self, url, *, headers, timeout):
        parts, fixture = urlsplit(url), self.fixture
        if parts.hostname == 'metadata.google.internal':
            return 200, {'access_token': 'synthetic-parallel-token', 'expires_in': 3600}
        if parts.hostname != 'storage.googleapis.com':
            raise AssertionError('synthetic fixed-host boundary')
        with self.lock:
            self.active += 1
            self.idle.clear()
            self.peak = max(self.peak, self.active)
            self.calls += 1
        try:
            time.sleep(self.delay)
            query = parse_qs(parts.query)
            if parts.path.endswith('/o'):
                page = fixture.queue.list_page(ROOT, query.get('pageToken', [None])[0], 0)
                return 200, {'items': [{'name': name} for name in page['names']],
                    **({'nextPageToken': page['cursor']} if page['cursor'] is not None else {})}
            bucket, name = parts.path.split('/')[4], unquote(parts.path.split('/o/', 1)[1])
            if bucket == fixture.authority_bucket:
                row = fixture.head if name == AUTHORITY_HEAD else fixture.receipts.get(name[len(AUTHORITY_RECEIPTS):-5])
            elif bucket == fixture.bucket:
                row = fixture.queue.rows.get(name)
            else:
                raise AssertionError('synthetic bucket boundary')
            if row is None:
                return 404, None
            if query.get('alt') == ['media']:
                if query.get('generation') != [row['generation']]:
                    return 412, None
                return 200, copy.deepcopy(row['value'])
            return 200, {'generation': row['generation'], 'size': str(len(json.dumps(row['value']).encode()))}
        finally:
            with self.lock:
                self.active -= 1
                if self.active == 0:
                    self.idle.set()


class ParallelAuthorityTests(unittest.TestCase):
    def test_thousand_records_at_two_ms_per_http_read_fit_budget_without_skipping_any_membership(self):
        fixture = populated(1000)
        io = LatencyGCS(fixture, 0.002)
        reader = QueueReader(fixture.bucket, authority_bucket=fixture.authority_bucket, io=io)
        guard = SharedDeletionGuard(reader, KEY, require_authority=True)
        started = time.monotonic()
        view = guard.snapshot()
        elapsed = time.monotonic() - started
        self.assertEqual(guard.check(view, guard.bind_browse('synthetic-seller', capture())), 'deleted')
        self.assertEqual(io.calls, 4017)  # Every stone + receipt has metadata and pinned media reads.
        self.assertGreater(io.calls * io.delay, 5)  # This modeled workload exceeds the serial budget.
        self.assertGreater(io.peak, 1)
        self.assertLessEqual(io.peak, 4)
        self.assertLess(elapsed, 5)

    def test_slow_workload_expires_total_deadline_and_never_issues_partial_view(self):
        fixture, io = populated(100), None
        io = LatencyGCS(fixture, 0.01)
        guard = SharedDeletionGuard(QueueReader(fixture.bucket, authority_bucket=fixture.authority_bucket, io=io),
            KEY, io_seconds=0.14, require_authority=True)
        started = time.monotonic()
        with self.assertRaises(DeletionGuardError):
            guard.snapshot()
        self.assertLess(time.monotonic() - started, 0.8)
        self.assertEqual(len(guard._views), 0)
        self.assertTrue(io.idle.wait(0.5))
        self.assertEqual(io.active, 0)
        self.assertLess(io.calls, 400)
        self.assertLessEqual(io.peak, 4)

    def test_stuck_readers_retain_only_four_scan_slots_and_stop_starting_work_after_timeout(self):
        fixture, release = populated(20), threading.Event()
        lock, entered, finished, ready, drained = threading.Lock(), [], [], threading.Event(), threading.Event()
        original = fixture.read_authority_receipt

        def blocked(notification_id, deadline):
            with lock:
                entered.append(notification_id)
                if len(entered) == 4:
                    ready.set()
            try:
                release.wait(2)
                return original(notification_id, deadline)
            finally:
                with lock:
                    finished.append(notification_id)
                    if len(finished) == 4:
                        drained.set()
        fixture.read_authority_receipt = blocked
        guard = SharedDeletionGuard(fixture, KEY, io_seconds=0.08, require_authority=True)
        try:
            with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_timeout$'):
                guard.snapshot()
            self.assertTrue(ready.is_set())
            for _ in range(3):
                with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_busy$'):
                    SharedDeletionGuard(fixture, KEY, io_seconds=0.08, require_authority=True).snapshot()
            self.assertEqual(len(entered), 4)
        finally:
            release.set()
            self.assertTrue(drained.wait(1))
        self.assertEqual(len(entered), 4)
        fixture.read_authority_receipt = original
        fresh = SharedDeletionGuard(fixture, KEY, require_authority=True)
        self.assertEqual(fresh.check(fresh.snapshot(), fresh.bind_browse('synthetic-seller', capture())), 'deleted')

    def test_first_bad_receipt_stops_new_jobs_and_does_not_cache_preceding_valid_receipts(self):
        fixture = populated(100)
        first = sorted(fixture.receipts)[0]
        fixture.receipts[first]['value']['receipt']['identityKeyId'] = 'f' * 64
        guard = SharedDeletionGuard(fixture, KEY, require_authority=True)
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_receipt_invalid$'):
            guard.snapshot()
        time.sleep(0.02)
        self.assertLessEqual(len(fixture.receipt_reads), 4)
        self.assertEqual(len(guard._views), 0)

    def test_parent_scan_cancellation_bounds_dns_wait_and_prevents_late_credential_dispatch(self):
        entered, release, returned, parent, done = (threading.Event() for _ in range(5))
        sent, failures = [], []

        class Connection:
            def __init__(self, *_args, **_kwargs): self.sock = self
            def connect(self): entered.set();release.wait(2);returned.set()
            def settimeout(self, _timeout): pass
            def request(self, *_args, **_kwargs): sent.append(True)
            def close(self): pass

        def caller():
            try:
                _transport('https://storage.googleapis.com/synthetic', headers={'Authorization': 'Bearer synthetic-token'},
                    timeout=1, cancelled=parent)
            except DeletionGuardError as error:
                failures.append(str(error))
            finally:
                done.set()

        with patch('pokemon_index.ebay_deletion_guard.http.client.HTTPSConnection', Connection):
            thread = threading.Thread(target=caller, daemon=True)
            thread.start()
            try:
                self.assertTrue(entered.wait(1))
                parent.set()
                self.assertTrue(done.wait(0.3))
                self.assertEqual(failures, ['ebay_deletion_guard_timeout'])
                self.assertFalse(sent)
            finally:
                release.set()
                self.assertTrue(returned.wait(1))
                thread.join(1)
        self.assertFalse(sent)


if __name__ == '__main__': unittest.main()
