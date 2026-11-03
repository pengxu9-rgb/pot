"""Real SQLite/importer integration using synthetic data; all sockets denied."""
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from pokemon_index import core, ebay_deletion as deletion, marketplace_ingest as ingest
from pokemon_index.marketplace_sources import normalize_capture

KEY = b"synthetic-offline-key-not-a-secret-0001"
OTHER_KEY = b"synthetic-offline-key-not-a-secret-0002"
RESOURCE = "synthetic:sqlite-inventory"
NOW = "2026-10-20T12:05:00Z"


class FaultConnection(sqlite3.Connection):
    fail_delete = False

    def execute(self, sql, parameters=()):
        if self.fail_delete and sql.startswith("DELETE FROM observation"):
            raise sqlite3.OperationalError("synthetic sensitive error payload")
        return super().execute(sql, parameters)


def capture(*sellers, observed="2026-10-20T12:00:00Z"):
    return {"schema": "pokemon.marketplace-capture.v1", "source": "ebay_us",
        "observed_at": observed, "request": {"kind": "search", "query": "Synthetic FIX 001/100"},
        "payload_schema": "ebay.browse.search.v1", "payload": {"total": len(sellers),
        "itemSummaries": [{"itemId": "v1|" + str(native) + "|0", "title": "Synthetic FIX 001/100",
            "itemWebUrl": "https://www.ebay.com/itm/" + str(native), "listingMarketplaceId": "EBAY_US",
            "buyingOptions": ["FIXED_PRICE"], "price": {"value": "12.34", "currency": "USD"},
            "seller": {"username": seller}, "condition": "Ungraded"} for native, seller in sellers]}}


def task(username="synthetic-A", *, stable_id="synthetic-user-id-A", label="notification-A"):
    return {"id": hashlib.sha256(label.encode()).hexdigest(), "identitySchema": deletion.IDENTITY_SCHEMA,
        "identityKeyId": deletion.identity_key_id(KEY), "identities": [
            deletion.identity_hash(stable_id, KEY, "userId"),
            deletion.identity_hash(username, KEY, "username")]}


class EbaySQLDeletionTests(unittest.TestCase):
    def setUp(self):
        self.guards = ExitStack()
        for obj, name in ((socket.socket, "connect"), (socket.socket, "connect_ex"),
                          (socket.socket, "sendto"), (socket, "create_connection"), (socket, "getaddrinfo")):
            self.guards.enter_context(patch.object(obj, name, side_effect=AssertionError("offline test")))
        self.db = sqlite3.connect(":memory:", factory=FaultConnection)
        self.db.row_factory = sqlite3.Row
        core.init_db(self.db)
        for source in ("ebay_us", "mercari", "fixture"):
            core.register_source(self.db, dict(source=source, rights_reference="synthetic-test-only",
                ingest_allowed=True, display_allowed=True, retention_days=7, listing_ttl_hours=1,
                media_ai_allowed=True, partner_quote_store_allowed=True))
        core.import_cards(self.db, [dict(language="ja", set_code="FIX", collector_number="001/100",
            variant="normal", name="Synthetic", provenance="synthetic", rights_reference="synthetic",
            match_eligible=True, display_allowed=True)])
        self.card = self.db.execute("SELECT card_id FROM card").fetchone()[0]
        self.db.execute("INSERT INTO priceable_unit VALUES ('synthetic-unit',?,'RAW','raw','raw')", (self.card,))
        self.db.commit()
        ingest.initialize(self.db)
        deletion.initialize(self.db, key=KEY, resource=RESOURCE)

    def tearDown(self):
        self.db.close()
        self.guards.close()

    def imported(self, value, *, key=KEY, resource=RESOURCE):
        with patch.object(core, "utcnow", return_value=NOW):
            return ingest.import_capture(self.db, value, deletion_key=key, deletion_resource=resource)

    def erase(self, value=None, **kwargs):
        return deletion.erase(self.db, value or task(), key=kwargs.get("key", KEY), resource=kwargs.get("resource", RESOURCE))

    def rows(self, table):
        return [tuple(row) for row in self.db.execute('SELECT * FROM "' + table + '" ORDER BY rowid')]

    def snapshot(self):
        names = [row[0] for row in self.db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        return {name: self.rows(name) for name in names}

    def attach_children(self, native="v1|1001|0"):
        at = self.db.execute("SELECT observed_at FROM observation WHERE native_id=?", (native,)).fetchone()[0]
        self.db.execute("INSERT INTO offer_media_snapshot VALUES (?,?,?,?,'front-hash',NULL,NULL,'synthetic-rights',?)",
                        ("ebay_us", native, at, "https://images.example.invalid/synthetic.jpg", NOW))
        self.db.execute("INSERT INTO offer_visual_review VALUES (?,?,?,?,?,'google','synthetic',?,'front-hash',NULL,'uncertain',NULL,'uncertain',NULL,'uncertain','synthetic-ref','synthetic rationale')",
                        ("synthetic-review", "ebay_us", native, at, self.card, NOW))
        self.db.execute("INSERT INTO visual_resolution_approval VALUES (?,?,?,?,?,'[]',?)",
                        ("ebay_us", native, at, self.card, "synthetic-unit", NOW))
        self.db.execute("INSERT INTO landed_quote VALUES (?,?, 'US','USD','{}',1234,?,?, 'synthetic-quote','{}')",
                        ("ebay_us", native, NOW, "2026-10-20T13:00:00Z"))
        self.db.execute("INSERT INTO verified_sale VALUES (?,?,?,1234,'USD','synthetic-sale')", ("ebay_us", native, NOW))
        self.db.commit()

    def test_full_proven_graph_deleted_but_shared_catalog_and_other_seller_unchanged(self):
        self.imported(capture((1001, "synthetic-A")))
        self.imported(capture((1002, "synthetic-B")))
        self.attach_children()
        before_other = tuple(self.db.execute("SELECT * FROM listing WHERE native_id='v1|1002|0'").fetchone())
        before_card, before_unit = self.rows("card"), self.rows("priceable_unit")
        result = self.erase()
        self.assertFalse(result["complete"])
        self.assertTrue(result["reviewRequired"])
        for table in deletion.DELETE_ORDER:
            self.assertFalse(self.db.execute("SELECT 1 FROM " + table + " WHERE native_id='v1|1001|0'").fetchone(), table)
        self.assertEqual(result["counts"]["offer_visual_review"], 1)
        self.assertEqual(result["counts"]["marketplace_observation_quality"], 1)
        self.assertEqual(tuple(self.db.execute("SELECT * FROM listing WHERE native_id='v1|1002|0'").fetchone()), before_other)
        self.assertEqual(self.rows("card"), before_card)
        self.assertEqual(self.rows("priceable_unit"), before_unit)
        self.assertIn("sql_capture_scope_requires_review", result["blockers"])

    def test_only_target_inventory_can_finish_logical_scope_never_global_completion(self):
        value = capture((1001, "synthetic-A"))
        row = normalize_capture(value)["observations"][0]
        self.db.execute("BEGIN IMMEDIATE")
        with deletion.browse_import(self.db, row, value["payload"]["itemSummaries"][0], key=KEY, resource=RESOURCE):
            core.import_observations(self.db, [row], commit=False)
        self.db.commit()
        result = self.erase()
        self.assertTrue(result["logicalScopeComplete"])
        self.assertEqual(result["status"], "logical_scope_erased")
        self.assertFalse(result["complete"])
        self.assertTrue(result["reviewRequired"])
        self.assertIn("wal_old_pages_and_backups", result["unverified"])

    def test_homogeneous_members_do_not_authorize_batch_request_context_deletion(self):
        value = capture((1001, "synthetic-A"))
        value["request"] = {"kind": "search", "query": "synthetic-B private comparison context",
                            "native_ids": ["v1|1001|0", "v1|1002|0"]}
        self.imported(value)
        before = self.rows("marketplace_capture"), self.rows("ebay_deletion_capture_manifest"), self.rows("ebay_deletion_capture_member")
        result = self.erase()
        self.assertEqual(result["counts"]["listing"], 1)
        self.assertEqual(result["counts"]["marketplace_capture"], 0)
        self.assertFalse(result["logicalScopeComplete"])
        self.assertIn("sql_capture_scope_requires_review", result["blockers"])
        self.assertEqual((self.rows("marketplace_capture"), self.rows("ebay_deletion_capture_manifest"), self.rows("ebay_deletion_capture_member")), before)

    def test_exact_detail_capture_is_also_preserved_without_context_inference(self):
        value = capture((1001, "synthetic-A"))
        value["request"] = {"kind": "detail", "native_ids": ["v1|1001|0"]}
        value["payload_schema"] = "ebay.browse.item.v1"
        value["payload"] = value["payload"]["itemSummaries"][0]
        self.imported(value)
        before = self.rows("marketplace_capture")
        result = self.erase()
        self.assertEqual(self.rows("marketplace_capture"), before)
        self.assertEqual(result["counts"]["marketplace_capture"], 0)
        self.assertFalse(result["logicalScopeComplete"])
        self.assertIn("sql_capture_scope_requires_review", result["blockers"])

    def test_node_hmac_compatibility_and_cross_identity_domain_no_false_delete(self):
        helper = Path(__file__).resolve().parents[2] / "src/lib/pokemon/ebayDeletion.cjs"
        script = "const e=require(process.argv[1]);let k='synthetic-offline-key-not-a-secret-0001';process.stdout.write(JSON.stringify([e.identityKeyId(k),e.identityHash('synthetic-A',k,'username')]));"
        expected = json.loads(subprocess.check_output(["node", "--require", str(helper.parents[3] / "tests/helpers/offline-network-guard.cjs"), "-e", script, str(helper)], text=True))
        self.assertEqual(expected, [deletion.identity_key_id(KEY), deletion.identity_hash("synthetic-A", KEY, "username")])
        self.imported(capture((1001, "synthetic-A")))
        before = self.rows("listing")
        result = self.erase(task("different-username", stable_id="synthetic-A"))
        self.assertEqual(self.rows("listing"), before)
        self.assertIn("sql_username_domain_coverage_unverified", result["blockers"])

    def test_other_platform_same_native_and_username_survives(self):
        row = normalize_capture(capture((1001, "synthetic-A")))["observations"][0]
        row["source"], row["url"] = "mercari", "https://example.invalid/synthetic"
        core.import_observations(self.db, [row])
        before = self.rows("listing")
        self.erase()
        self.assertEqual(self.rows("listing"), before)

    def test_missing_key_or_wrong_resource_rolls_back_whole_import(self):
        for key, resource in ((None, RESOURCE), (OTHER_KEY, RESOURCE), (KEY, "synthetic:wrong-db")):
            with self.subTest(resource=resource):
                before = self.snapshot()
                with self.assertRaises(deletion.DeletionError):
                    self.imported(capture((1001, "synthetic-A")), key=key, resource=resource)
                self.assertEqual(self.snapshot(), before)
                self.assertFalse(self.db.in_transaction)

    def test_generic_ebay_import_requires_admission_non_ebay_compatible(self):
        row = normalize_capture(capture((1001, "synthetic-A")))["observations"][0]
        with self.assertRaisesRegex(deletion.DeletionError, "lineage_required"):
            core.import_observations(self.db, [row])
        self.assertFalse(self.rows("listing"))
        row["source"] = "fixture"
        core.import_observations(self.db, [row])
        self.assertEqual(len(self.rows("listing")), 1)

    def test_unsigned_legacy_never_promoted_by_replaying_capture(self):
        legacy = capture((1001, "synthetic-A"))
        row = normalize_capture(legacy)["observations"][0]
        # Simulate a pre-protection database, not a current application write.
        config_sql = self.db.execute("SELECT sql FROM sqlite_master WHERE name='ebay_deletion_config'").fetchone()[0]
        config = self.rows("ebay_deletion_config")[0]
        self.db.execute("DROP TABLE ebay_deletion_config")
        core.import_observations(self.db, [row])
        self.db.execute(config_sql)
        self.db.execute("INSERT INTO ebay_deletion_config VALUES (?,?,?,?,?,?)", config)
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "legacy_lineage"):
            self.imported(legacy)
        self.assertEqual(self.snapshot(), before)
        result = self.erase()
        self.assertIn("sql_legacy_or_missing_lineage", result["blockers"])
        self.assertEqual(result["counts"]["listing"], 0)

    def test_mixed_seller_history_preserves_whole_listing(self):
        self.imported(capture((1001, "synthetic-A")))
        self.imported(capture((1001, "synthetic-B"), observed="2026-10-20T12:01:00Z"))
        before = self.rows("listing"), self.rows("observation")
        result = self.erase()
        self.assertIn("sql_mixed_seller_history", result["blockers"])
        self.assertEqual((self.rows("listing"), self.rows("observation")), before)

    def test_missing_old_observation_does_not_erase_other_seller_lineage(self):
        self.imported(capture((1001, "synthetic-B"), observed="2026-10-20T11:59:00Z"))
        self.imported(capture((1001, "synthetic-A")))
        first = self.erase()
        self.assertIn("sql_mixed_seller_history", first["blockers"])
        self.db.execute("DELETE FROM observation WHERE observed_at='2026-10-20T11:59:00+00:00'")
        self.db.commit()
        before = self.rows("listing"), self.rows("ebay_deletion_lineage"), self.rows("ingest_receipt"), self.rows("marketplace_capture")
        result = self.erase()
        self.assertIn("sql_history_incomplete", result["blockers"])
        self.assertEqual(result["counts"]["listing"], 0)
        self.assertEqual((self.rows("listing"), self.rows("ebay_deletion_lineage"), self.rows("ingest_receipt"), self.rows("marketplace_capture")), before)

    def test_signed_capture_history_protects_middle_seller_even_if_observation_and_lineage_missing(self):
        for stamp, seller in (("2026-10-20T12:00:00Z", "synthetic-A"),
                              ("2026-10-20T12:01:00Z", "synthetic-B"),
                              ("2026-10-20T12:02:00Z", "synthetic-A")):
            self.imported(capture((1001, seller), observed=stamp))
        missing = "2026-10-20T12:01:00+00:00"
        for table in ("observation", "ebay_deletion_lineage", "ingest_receipt"):
            self.db.execute("DELETE FROM " + table + " WHERE observed_at=?", (missing,))
        self.db.commit()
        before = self.rows("listing"), self.rows("marketplace_capture"), self.rows("ebay_deletion_lineage")
        result = self.erase()
        self.assertIn("sql_history_incomplete", result["blockers"])
        self.assertIn("sql_mixed_seller_history", result["blockers"])
        self.assertEqual(result["counts"]["listing"], 0)
        self.assertEqual((self.rows("listing"), self.rows("marketplace_capture"), self.rows("ebay_deletion_lineage")), before)

    def test_shared_capture_and_feed_job_preserved_and_block_completion(self):
        self.imported(capture((1001, "synthetic-A"), (1002, "synthetic-B")))
        self.db.execute("INSERT INTO feed_job VALUES ('synthetic-job','ebay_us','{}','synthetic-sha',?,'pending',0,?,NULL,NULL)", (NOW, NOW))
        self.db.commit()
        before_capture, before_job = self.rows("marketplace_capture"), self.rows("feed_job")
        result = self.erase()
        self.assertEqual(result["counts"]["listing"], 1)
        self.assertEqual(self.rows("marketplace_capture"), before_capture)
        self.assertEqual(self.rows("feed_job"), before_job)
        self.assertIn("sql_shared_capture_requires_review", result["blockers"])
        self.assertIn("sql_feed_job_scope_unknown", result["blockers"])
        self.assertFalse(result["logicalScopeComplete"])

    def test_unknown_fk_rolls_back_without_task_tombstone_or_journal(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("CREATE TABLE synthetic_new_child(source TEXT,native_id TEXT,FOREIGN KEY(source,native_id) REFERENCES listing(source,native_id))")
        self.db.execute("INSERT INTO synthetic_new_child VALUES ('ebay_us','v1|1001|0')")
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "unknown_dependency"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_failure_after_child_deletes_rolls_back_and_sanitizes_exception(self):
        self.imported(capture((1001, "synthetic-A")))
        self.attach_children()
        before = self.snapshot()
        self.db.fail_delete = True
        with self.assertRaises(deletion.DeletionError) as error:
            self.erase()
        self.assertEqual(str(error.exception), "sql_deletion_transaction_failed")
        self.assertEqual(self.snapshot(), before)
        self.db.fail_delete = False
        self.assertEqual(self.erase()["counts"]["listing"], 1)

    def test_duplicate_and_restored_capture_cannot_reintroduce_deleted_account(self):
        value = capture((1001, "synthetic-A"))
        self.imported(value)
        self.assertEqual(self.erase()["counts"]["listing"], 1)
        self.assertEqual(self.erase()["counts"]["listing"], 0)
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "tombstoned"):
            self.imported(value)
        self.assertEqual(self.snapshot(), before)

    def test_wrong_task_key_schema_conflict_and_corrupt_tombstones_rejected(self):
        self.imported(capture((1001, "synthetic-A")))
        before = self.snapshot()
        for field, value in (("identitySchema", "legacy"), ("identityKeyId", deletion.identity_key_id(OTHER_KEY))):
            notification = task()
            notification[field] = value
            with self.assertRaises(deletion.DeletionError):
                self.erase(notification)
            self.assertEqual(self.snapshot(), before)
        self.erase()
        other = task("different", label="notification-A")
        with self.assertRaisesRegex(deletion.DeletionError, "journal_conflict"):
            self.erase(other)
        self.db.execute("UPDATE ebay_deletion_tombstone SET proof='corrupt'")
        self.db.commit()
        with self.assertRaisesRegex(deletion.DeletionError, "tombstone_corrupt"):
            self.erase(task(label="second-notification"))

    def test_changed_observation_or_current_listing_is_never_silently_deleted(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("UPDATE observation SET seller_native_id='synthetic-B'")
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "lineage_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_current_listing_concurrent_change_is_preserved(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("UPDATE listing SET title='synthetic concurrent business update'")
        self.db.commit()
        before = self.rows("listing")
        result = self.erase()
        self.assertEqual(self.rows("listing"), before)
        self.assertIn("sql_current_listing_binding_unknown", result["blockers"])

    def test_unverified_raw_or_orphan_is_not_batch_deleted(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("INSERT INTO raw_item_blob VALUES ('ebay_us','v1|1001|0',?,'synthetic','synthetic','{" + '"seller":"synthetic-A","other_seller":"synthetic-B"' + "}')", (NOW,))
        self.db.execute("INSERT INTO raw_item_blob VALUES ('ebay_us','v1|9999|0',?,'synthetic','synthetic','{}')", (NOW,))
        self.db.commit()
        before = self.rows("raw_item_blob"), self.rows("listing")
        result = self.erase()
        self.assertEqual((self.rows("raw_item_blob"), self.rows("listing")), before)
        self.assertIn("sql_raw_payload_scope_unknown", result["blockers"])
        self.assertIn("sql_orphan_scope_unknown", result["blockers"])

    def test_ambiguous_source_and_unmapped_table_require_review(self):
        self.db.execute("CREATE TABLE ebay_deletion_unknown_cache(source TEXT,body TEXT)")
        self.db.execute("INSERT INTO ebay_deletion_unknown_cache VALUES ('ebay_us','synthetic sensitive body')")
        self.db.commit()
        result = self.erase()
        self.assertIn("sql_unmapped_source_table", result["blockers"])
        self.assertNotIn("synthetic sensitive body", json.dumps(result))
        row = normalize_capture(capture((1001, "synthetic-A")))["observations"][0]
        row["source"] = "ＥＢＡＹ"
        with self.assertRaisesRegex(deletion.DeletionError, "source_unknown"):
            core.import_observations(self.db, [row])

    def test_member_corruption_rolls_back_before_graph_mutation(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("UPDATE ebay_deletion_capture_member SET identity_hash=?", (deletion.identity_hash("synthetic-B", KEY, "username"),))
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_capture_body_change_cannot_delete_previously_certified_shared_record(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("UPDATE marketplace_capture SET request_json=?", ('{"kind":"search","query":"synthetic other seller B"}',))
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_missing_other_seller_member_cannot_shrink_shared_capture(self):
        self.imported(capture((1001, "synthetic-A"), (1002, "synthetic-B")))
        self.db.execute("DELETE FROM ebay_deletion_capture_member WHERE identity_hash=?", (deletion.identity_hash("synthetic-B", KEY, "username"),))
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(len(self.rows("marketplace_capture")), 1)
        self.assertEqual(len(self.rows("listing")), 2)
        self.assertFalse(self.rows("ebay_deletion_journal"))

    def test_missing_all_members_or_manifest_cannot_hide_original_batch(self):
        self.imported(capture((1001, "synthetic-A"), (1002, "synthetic-B")))
        original_members = self.rows("ebay_deletion_capture_member")
        self.db.execute("DELETE FROM ebay_deletion_capture_member")
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)
        for row in original_members:
            self.db.execute("INSERT INTO ebay_deletion_capture_member VALUES (?,?,?,?,?,?,?,?)", row)
        self.db.execute("DELETE FROM ebay_deletion_capture_manifest")
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_extra_member_or_manifest_count_tampering_rolls_back(self):
        self.imported(capture((1001, "synthetic-A")))
        member = list(self.rows("ebay_deletion_capture_member")[0])
        member[2] = "v1|9999|0"
        self.db.execute("INSERT INTO ebay_deletion_capture_member VALUES (?,?,?,?,?,?,?,?)", member)
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)
        self.db.execute("DELETE FROM ebay_deletion_capture_member WHERE native_id='v1|9999|0'")
        self.db.execute("UPDATE ebay_deletion_capture_manifest SET member_count=0")
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_cross_batch_member_and_signed_manifest_cannot_be_transplanted(self):
        self.imported(capture((1001, "synthetic-A")))
        self.imported(capture((1002, "synthetic-B")))
        members = self.rows("ebay_deletion_capture_member")
        a = next(row for row in members if row[2] == "v1|1001|0")
        b = next(row for row in members if row[2] == "v1|1002|0")
        transplant = list(b)
        transplant[0] = a[0]
        self.db.execute("DELETE FROM ebay_deletion_capture_member WHERE capture_sha=?", (a[0],))
        self.db.execute("INSERT INTO ebay_deletion_capture_member VALUES (?,?,?,?,?,?,?,?)", transplant)
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)
        self.db.execute("DELETE FROM ebay_deletion_capture_member WHERE capture_sha=?", (a[0],))
        self.db.execute("INSERT INTO ebay_deletion_capture_member VALUES (?,?,?,?,?,?,?,?)", a)
        header_b = self.db.execute("SELECT * FROM ebay_deletion_capture_manifest WHERE capture_sha=?", (b[0],)).fetchone()
        self.db.execute("UPDATE ebay_deletion_capture_manifest SET capture_meta_sha=?,member_count=?,member_sha=?,proof=? WHERE capture_sha=?", (*tuple(header_b)[1:], a[0]))
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "capture_manifest_corrupt"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_unknown_delete_trigger_cannot_erase_other_platform_or_seller(self):
        self.imported(capture((1001, "synthetic-A"), (1002, "synthetic-B")))
        row = normalize_capture(capture((1001, "synthetic-A")))["observations"][0]
        row["source"] = "mercari"
        core.import_observations(self.db, [row])
        self.db.execute("CREATE TRIGGER synthetic_wrong_scope AFTER DELETE ON listing BEGIN DELETE FROM listing WHERE source='mercari'; DELETE FROM observation WHERE native_id='v1|1002|0'; END")
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "unknown_dependency"):
            self.erase()
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(self.rows("ebay_deletion_tombstone"))

    def test_capture_delete_trigger_cannot_mutate_unrelated_data(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("CREATE TRIGGER synthetic_capture_side_effect AFTER DELETE ON marketplace_capture BEGIN DELETE FROM card; END")
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "unknown_dependency"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_managed_schema_change_fails_before_any_delete(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("ALTER TABLE landed_quote ADD COLUMN synthetic_unmapped_body TEXT")
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "binding"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_scan_bound_rolls_back_even_new_tombstones(self):
        values = [("ebay_us", "synthetic-" + str(i), "synthetic", "https://example.invalid/synthetic", None,
            None, "unresolved", NOW, NOW, "on_sale", 1234, "USD") for i in range(1001)]
        self.db.executemany("INSERT INTO listing VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", values)
        self.db.commit()
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "scan_bound"):
            self.erase()
        self.assertEqual(self.snapshot(), before)

    def test_existing_caller_transaction_and_fk_disabled_are_refused(self):
        self.db.execute("BEGIN")
        with self.assertRaisesRegex(deletion.DeletionError, "active_transaction"):
            self.erase()
        self.assertTrue(self.db.in_transaction)
        self.db.rollback()
        self.db.execute("PRAGMA foreign_keys=OFF")
        with self.assertRaisesRegex(deletion.DeletionError, "foreign_keys"):
            self.erase()

    def test_restored_orphan_observation_is_rejected_after_foreign_keys_reenabled(self):
        row = deletion._observation(normalize_capture(capture((1001, "synthetic-A")))["observations"][0])
        self.db.execute("PRAGMA foreign_keys=OFF")
        columns = ",".join(deletion.FIELDS)
        marks = ",".join("?" for field in deletion.FIELDS)
        self.db.execute("INSERT INTO observation (" + columns + ") VALUES (" + marks + ")", [row[field] for field in deletion.FIELDS])
        self.db.commit()
        self.db.execute("PRAGMA foreign_keys=ON")
        self.assertIsNotNone(self.db.execute("PRAGMA foreign_key_check").fetchone())
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "existing_foreign_key_violation"):
            self.erase()
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(self.db.in_transaction)
        self.assertFalse(self.rows("ebay_deletion_journal"))
        self.assertFalse(self.rows("ebay_deletion_tombstone"))

    def test_restored_orphan_child_of_other_platform_blocks_without_deleting_target(self):
        self.imported(capture((1001, "synthetic-A")))
        self.db.execute("PRAGMA foreign_keys=OFF")
        self.db.execute("INSERT INTO offer_media_snapshot VALUES ('mercari','synthetic-orphan',?,'https://example.invalid/synthetic.jpg','synthetic-hash',NULL,NULL,'synthetic-rights',?)", (NOW, NOW))
        self.db.commit()
        self.db.execute("PRAGMA foreign_keys=ON")
        self.assertIsNotNone(self.db.execute("PRAGMA foreign_key_check").fetchone())
        before = self.snapshot()
        with self.assertRaisesRegex(deletion.DeletionError, "existing_foreign_key_violation"):
            self.erase()
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(len(self.rows("listing")), 1)
        self.assertEqual(len(self.rows("offer_media_snapshot")), 1)

    def test_sql_lock_contention_cannot_ack_or_override_parallel_writer(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "synthetic.sqlite"
            disk = sqlite3.connect(path)
            self.db.backup(disk)
            other = sqlite3.connect(path, timeout=0.01)
            other.execute("PRAGMA foreign_keys=ON")
            try:
                disk.execute("BEGIN IMMEDIATE")
                with self.assertRaisesRegex(deletion.DeletionError, "busy_or_unavailable"):
                    deletion.erase(other, task(), key=KEY, resource=RESOURCE)
                self.assertEqual(other.execute("SELECT COUNT(*) FROM ebay_deletion_journal").fetchone()[0], 0)
            finally:
                disk.rollback()
                other.close()
                disk.close()


if __name__ == "__main__":
    unittest.main()
