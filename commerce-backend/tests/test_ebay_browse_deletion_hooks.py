"""Actual Browse normalization and service lifecycle; no external transport."""
from contextlib import ExitStack
import copy
from datetime import datetime, timedelta, timezone
import io
import json
import socket
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from pokemon_index import commerce_service
from pokemon_index.ebay_deletion_guard import SharedDeletionGuard, identity_hash, identity_key_id, GATE, FENCE, ROOT
from pokemon_index.ebay_official import BrowseClient, OfficialEbayError, configure_official_ebay

KEY = "synthetic-browse-deletion-test-key-0001"
NOW = datetime(2026, 10, 26, tzinfo=timezone.utc)


def item(native="123456789012", username="synthetic-A"):
    return {"itemId": "v1|" + native + "|0", "itemWebUrl": "https://www.ebay.com/itm/" + native,
        "title": "Synthetic Pokemon card", "buyingOptions": ["FIXED_PRICE"],
        "price": {"value": "12.34", "currency": "USD"}, "seller": {"username": username}}


class Authority:
    def __init__(self):
        self.ids = []
        self.clock = 10.0

    def read(self, name, deadline):
        if name == GATE:
            value = {"schema": "pot.ebay-restore-gate.v2", "mode": "open", "identityKeyId": identity_key_id(KEY)}
        elif name == FENCE:
            value = {"schema": "pot.ebay-notification-fence.v1", "identityKeyId": identity_key_id(KEY),
                     "state": "stable", "pending": None, "owner": None, "leaseUntil": 0}
        else:
            value = {"identitySchema": "pot.ebay-account-identities.v2", "identityKeyId": identity_key_id(KEY), "identities": self.ids}
        return {"generation": "1", "value": value}

    def list_page(self, prefix, cursor, deadline):
        return {"names": [ROOT + "synthetic.json"] if self.ids else [], "cursor": None}


class BrowseDeletionHooksTests(unittest.TestCase):
    def setUp(self):
        self.network = ExitStack()
        for obj, name in ((socket.socket, "connect"), (socket.socket, "connect_ex"),
                          (socket.socket, "sendto"), (socket, "create_connection"), (socket, "getaddrinfo")):
            self.network.enter_context(patch.object(obj, name, side_effect=AssertionError("offline test")))
        self.authority = Authority()
        self.guard = SharedDeletionGuard(self.authority, KEY, clock=lambda: self.authority.clock)
        self.binding_time = 100.0
        self.calls = []

    def tearDown(self):
        self.network.close()

    def client(self, guard=None, **changes):
        def transport(method, path, **_kwargs):
            self.calls.append((method, path))
            return {"access_token": "synthetic-token", "expires_in": 600} if method == "POST" else {"itemSummaries": [item()]}
        config = dict(allow_network=True, production_approved=True, display_approved=True,
            read_until=NOW + timedelta(minutes=10), request_budget=8, transport=transport,
            now=lambda: NOW, deletion_guard=guard or self.guard, binding_clock=lambda: self.binding_time)
        config.update(changes)
        return BrowseClient("synthetic-id", "synthetic-secret", **config)

    def test_actual_search_mints_private_exact_binding_without_dto_fields(self):
        client = self.client()
        row = client.search("Synthetic Pokemon")["listings"][0]
        binding = client.deletion_binding(row)
        self.assertIsNotNone(binding)
        self.assertEqual(self.guard.check(self.guard.snapshot(), binding), "allowed")
        self.assertIs(client.deletion_binding(copy.deepcopy(row)), binding)
        self.assertIsNone(client.deletion_binding(row | {"title": "synthetic altered title"}))
        self.assertFalse(any("binding" in key.lower() or "proof" in key.lower() or "deletion" in key.lower() for key in row))
        self.assertNotIn(KEY, json.dumps(row))
        self.assertEqual(len(self.calls), 2)

    def test_identity_comes_only_from_unmodified_raw_username(self):
        client = self.client()
        raw = item()
        raw["seller"]["userId"] = "different-stable-id"
        row = client._normalize(raw, NOW.isoformat())
        binding = client.deletion_binding(row)
        self.authority.ids = [identity_hash("synthetic-A", KEY, "userId")]
        self.assertEqual(self.guard.check(self.guard.snapshot(), binding), "unknown")
        self.authority.ids = [identity_hash("synthetic-A", KEY, "username")]
        self.assertEqual(self.guard.check(self.guard.snapshot(), binding), "deleted")
        for raw_seller in ({"id": "synthetic-A"}, {"username": " synthetic-A "}, {"name": "synthetic-A"}):
            raw = item("123456789013")
            raw["seller"] = raw_seller
            row = client._normalize(raw, NOW.isoformat())
            self.assertIsNone(client.deletion_binding(row))

    def test_unknown_receipts_are_withheld_and_preserved_deleted_receipts_are_removed(self):
        client = self.client()
        a = client._normalize(item(), NOW.isoformat())
        b = client._normalize(item("123456789013", "synthetic-B"), NOW.isoformat())
        binding_b = client.deletion_binding(b)
        self.authority.ids = [identity_hash("synthetic-A", KEY)]
        result = client.sweep_deleted(self.guard.snapshot())
        self.assertEqual(result, {"removed": 1, "unknown": 1})
        self.assertIsNone(client.deletion_binding(a))
        self.assertIs(client.deletion_binding(b), binding_b)

    def test_expired_or_rollback_clock_bindings_cannot_be_reused(self):
        client = self.client()
        row = client._normalize(item(), NOW.isoformat())
        self.binding_time += 601
        self.assertIsNone(client.deletion_binding(row))
        client._normalize(item(), NOW.isoformat())
        self.binding_time -= 1
        self.assertIsNone(client.deletion_binding(row))

    def test_registry_is_bounded_without_evicting_unrelated_live_receipts(self):
        client = self.client()
        first = client._normalize(item(), NOW.isoformat())
        binding = client.deletion_binding(first)
        for index in range(2000):
            last = client._normalize(item(str(223456780000 + index), "synthetic-B"), NOW.isoformat())
        self.assertEqual(len(client._deletion_bindings), 2000)
        self.assertIs(client.deletion_binding(first), binding)
        self.assertIsNone(client.deletion_binding(last))

    def test_private_cleanup_never_waits_for_the_api_transport_lock(self):
        client = self.client()
        row = client._normalize(item(), NOW.isoformat())
        entered, release = threading.Event(), threading.Event()
        results = []
        def hold_api():
            with client._lock:
                entered.set()
                release.wait(2)
        holder = threading.Thread(target=hold_api)
        holder.start()
        self.assertTrue(entered.wait(1))
        cleanup = threading.Thread(target=lambda: results.append(client.sweep_deleted(self.guard.snapshot())))
        try:
            cleanup.start()
            cleanup.join(0.5)
            self.assertFalse(cleanup.is_alive())
            self.assertEqual(results, [{"removed": 0, "unknown": 0}])
            self.assertIsNotNone(client.deletion_binding(row))
        finally:
            release.set()
            holder.join(1)
            cleanup.join(1)

    def test_busy_private_registry_withholds_and_cleanup_retries_without_eviction(self):
        client = self.client()
        row = client._normalize(item(), NOW.isoformat())
        binding = client.deletion_binding(row)
        entered, release = threading.Event(), threading.Event()
        def hold_bindings():
            with client._binding_lock:
                entered.set()
                release.wait(2)
        holder = threading.Thread(target=hold_bindings)
        holder.start()
        try:
            self.assertTrue(entered.wait(1))
            self.assertIsNone(client.deletion_binding(row))
            with self.assertRaisesRegex(OfficialEbayError, "binding_cleanup_busy"):
                client.sweep_deleted(self.guard.snapshot())
        finally:
            release.set()
            holder.join(1)
        self.assertIs(client.deletion_binding(row), binding)

    def test_real_transport_and_enabled_factory_require_shared_guard(self):
        with self.assertRaisesRegex(OfficialEbayError, "deletion_guard_required"):
            BrowseClient("synthetic-id", "synthetic-secret", allow_network=True, production_approved=True,
                display_approved=True, read_until=NOW + timedelta(minutes=5), request_budget=2, now=lambda: NOW)
        env = {"EBAY_CLIENT_ID": "synthetic-id", "EBAY_CLIENT_SECRET": "synthetic-secret",
               "EBAY_PRODUCTION_APPROVED": "true", "EBAY_DISPLAY_APPROVED": "true"}
        with self.assertRaises(ValueError):
            configure_official_ebay(SimpleNamespace(), env, allow_network=True, transport=lambda *_a, **_k: {},
                now=lambda: NOW, read_until=NOW + timedelta(minutes=5), request_budget=2)
        self.assertEqual(self.calls, [])

    def test_disabled_factory_does_not_read_configuration_or_call_guard(self):
        class NoRead(dict):
            def get(self, *_args):
                raise AssertionError("disabled factory read configuration")
        fallback = object()
        with patch("pokemon_index.ebay_deletion_guard.configure", side_effect=AssertionError("unexpected configure")):
            self.assertIs(configure_official_ebay(fallback, NoRead()), fallback)

    def test_sweeper_uses_fresh_deadline_and_sanitizes_repeated_failures(self):
        errors, deadlines = [], []
        def snapshot(deadline=None):
            deadlines.append(deadline)
            raise ValueError("synthetic-private-body-must-not-log")
        sweeper = commerce_service._DeletionSweeper(SimpleNamespace(sweep_ebay_deleted=lambda _v: None),
            SimpleNamespace(snapshot=snapshot), clock=lambda: 100, emit=errors.append)
        self.assertFalse(sweeper.once())
        self.assertFalse(sweeper.once())
        self.assertEqual(deadlines, [105, 105])
        self.assertEqual(errors, [{"event": "ebay_deletion_memory_sweep_failed", "severity": "ERROR"}] * 2)
        self.assertNotIn("synthetic-private", json.dumps(errors))

    def test_local_ttl_cleanup_precedes_shared_outage(self):
        calls, errors = [], []
        loop = SimpleNamespace(purge_expired=lambda: calls.append("local"),
            crawler=SimpleNamespace(api=SimpleNamespace(purge_expired=lambda: calls.append("bindings"))),
            sweep_ebay_deleted=lambda _v: calls.append("sweep"))
        def unavailable(**_kwargs):
            calls.append("authority")
            raise ValueError("synthetic-private-outage")
        sweeper = commerce_service._DeletionSweeper(loop, SimpleNamespace(snapshot=unavailable), emit=errors.append)
        self.assertFalse(sweeper.once())
        self.assertEqual(calls, ["local", "bindings", "authority"])
        self.assertEqual(errors, [{"event": "ebay_deletion_memory_sweep_failed", "severity": "ERROR"}])

    def test_sweeper_stops_and_never_deletes_using_an_unknown_snapshot_itself(self):
        calls, errors = [], []
        tick = threading.Event()
        view = object()
        def sweep(actual):
            self.assertIs(actual, view)
            calls.append("sweep")
            tick.set()
        sweeper = commerce_service._DeletionSweeper(SimpleNamespace(sweep_ebay_deleted=sweep),
            SimpleNamespace(snapshot=lambda **_k: view), emit=errors.append)
        sweeper.start()
        self.assertTrue(tick.wait(1))
        self.assertTrue(sweeper.close())
        self.assertFalse(sweeper.thread.is_alive())
        self.assertEqual(calls, ["sweep"])
        self.assertEqual(errors, [])

    def test_sweeper_unknown_result_alerts_without_serializing_result_body(self):
        errors = []
        loop = SimpleNamespace(sweep_ebay_deleted=lambda _v: {"unknown": 1, "retained_unknown": 1,
            "untrusted_body": "synthetic-private-body-never-log"})
        sweeper = commerce_service._DeletionSweeper(loop, SimpleNamespace(snapshot=lambda **_k: object()), emit=errors.append)
        self.assertTrue(sweeper.once())
        self.assertEqual(errors, [{"event": "ebay_deletion_memory_review_required", "severity": "ERROR", "status": "awaiting_review"}])
        self.assertNotIn("synthetic-private", json.dumps(errors))

    def test_sweeper_completed_heartbeat_contains_only_fixed_current_process_counts(self):
        events = []
        counts = {"listings_removed": 1, "retained_removed": 2, "unknown": 0, "retained_unknown": 0}
        loop = SimpleNamespace(sweep_ebay_deleted=lambda _v: counts | {"untrusted_body": "synthetic-private-never-log"})
        sweeper = commerce_service._DeletionSweeper(loop, SimpleNamespace(snapshot=lambda **_k: object()), emit=events.append)
        self.assertTrue(sweeper.once())
        self.assertEqual(events, [{"event": "ebay_deletion_memory_sweep_completed", "severity": "INFO", **counts}])
        self.assertNotIn("synthetic-private", json.dumps(events))

    def test_sweeper_start_failure_is_fixed_critical_and_stop_is_bounded(self):
        errors, joins = [], []
        sweeper = commerce_service._DeletionSweeper(SimpleNamespace(sweep_ebay_deleted=lambda _v: None),
            SimpleNamespace(snapshot=lambda **_k: object()), emit=errors.append, join_seconds=0.1)
        thread = SimpleNamespace(ident=None, start=lambda: (_ for _ in ()).throw(RuntimeError("synthetic-private-start-error")))
        with patch.object(commerce_service.threading, "Thread", return_value=thread):
            with self.assertRaisesRegex(ValueError, "^ebay_deletion_sweeper_start_failed$"):
                sweeper.start()
        self.assertTrue(sweeper.close())
        self.assertEqual(errors, [{"event": "ebay_deletion_memory_sweep_start_failed", "severity": "CRITICAL"}])
        sweeper.thread = SimpleNamespace(ident=1, join=lambda timeout: joins.append(timeout), is_alive=lambda: True)
        self.assertFalse(sweeper.close())
        self.assertEqual(joins, [0.1])
        self.assertEqual(errors[-1], {"event": "ebay_deletion_memory_sweep_stop_timeout", "severity": "CRITICAL"})


if __name__ == "__main__":
    unittest.main()
