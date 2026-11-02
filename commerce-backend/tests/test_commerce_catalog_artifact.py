"""Synthetic private catalog bytes; no external data, network or providers."""
from contextlib import closing
import copy
import hashlib
import http.client
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch, MagicMock

from pokemon_index import commerce_catalog_artifact as artifact
from pokemon_index import commerce_service
from pokemon_index.commerce_loop import CommerceLoop, CommerceError
from pokemon_index.marketplace_crawl import Crawler
from tests.test_marketplace_crawl import FixtureFetch
from tests.test_snkr_evidence_chain import CARD, URL, STAMP, document

TOKEN = "synthetic-private-catalog-test-token"


def fixture(root, *, mutate=lambda _: None):
    """A fictional row under the production profile, never a deployable catalog."""
    directory = Path(root).resolve() / "artifact"
    directory.mkdir()
    database = directory / "catalog.sqlite3"
    with closing(sqlite3.connect(database)) as db:
        db.execute("PRAGMA application_id=1347376195")
        db.execute("PRAGMA user_version=1")
        db.execute(artifact.SQL)
        db.execute("INSERT INTO card VALUES(?,?,?,?,?,?,?,?)", (CARD, "ja", "SV9Z", "1/100", "holo",
                   "source-provenance:sha256:" + "a" * 64, 1, 0))
        db.commit()
    raw = database.read_bytes()
    manifest = {"schema": artifact.SCHEMA, "profile": artifact.PROFILE,
        "created_at": "2026-11-02T00:00:00Z", "schema_sha256": hashlib.sha256(artifact.SQL.encode()).hexdigest(),
        "policy_sha256": artifact.policy_sha256(),
        "database": {"file": "catalog.sqlite3", "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()},
        "source": {"kind": "reviewed_catalog", "label": "synthetic-unit-test-only",
            **{key: "a" * 64 for key in ("database_sha256", "review_sha256", "logical_sha256", "runtime_revision")}},
        "permissions": copy.deepcopy(artifact.PERMISSIONS), "counts": dict.fromkeys(artifact.COUNT_KEYS, 0)}
    manifest["counts"].update(source_rows=1, exported_rows=1, partial_identity_rows=1)
    mutate(manifest)
    contents = artifact.canonical(manifest) + b"\n"
    (directory / "manifest.json").write_bytes(contents)
    for file in directory.iterdir():
        file.chmod(0o444)
    return directory, hashlib.sha256(contents).hexdigest()


class CommerceCatalogArtifactTests(unittest.TestCase):
    def test_private_only_rows_load_without_granting_public_image_or_purchase_rights(self):
        with tempfile.TemporaryDirectory() as root:
            directory, pin = fixture(root)
            lookup = artifact.ReviewedPrivateCatalogLookup(directory, pin)
            target = lookup(CARD)
            self.assertEqual(target["set_code"], "SV9Z")
            self.assertEqual(target["finish"], "holo")
            self.assertIsNone(target["edition"])
            target["set_code"] = "FORGED"
            self.assertEqual(lookup(CARD)["set_code"], "SV9Z")
            self.assertIsNone(lookup("ja:SV9Z:2/100:holo"))
            receipt = lookup.health()
            self.assertEqual(receipt["manifest_sha256"], pin)
            self.assertTrue(receipt["verified_memory"])
            self.assertEqual(receipt["counts"]["exported_public_display_rows"], 0)
            self.assertEqual(receipt["permissions"], artifact.PERMISSIONS)

    def test_pin_policy_profile_rights_and_counts_cannot_be_bypassed(self):
        mutations = [lambda m: m.update(policy_sha256="0" * 64),
            lambda m: m["source"].update(kind="synthetic_fixture"),
            lambda m: m["permissions"].update(images=True),
            lambda m: m["permissions"].update(public_display=True),
            lambda m: m["permissions"].update(purchase=True),
            lambda m: m["permissions"].update(auto_join=True),
            lambda m: m["counts"].update(complete_identity_rows=1),
            lambda m: m["database"].update(sha256="0" * 64)]
        for mutation in mutations:
            with self.subTest(mutation=mutation), tempfile.TemporaryDirectory() as root:
                directory, pin = fixture(root, mutate=mutation)
                with self.assertRaises(artifact.ArtifactInvalid):
                    artifact.ReviewedPrivateCatalogLookup(directory, pin)
        with tempfile.TemporaryDirectory() as root:
            directory, _ = fixture(root)
            with self.assertRaisesRegex(artifact.ArtifactInvalid, "manifest pin"):
                artifact.ReviewedPrivateCatalogLookup(directory, "0" * 64)

    def test_runtime_mutation_and_links_fail_closed_in_lookup_and_health(self):
        for action in ("writable", "extra", "symlink", "manifest"):
            with self.subTest(action=action), tempfile.TemporaryDirectory() as root:
                directory, pin = fixture(root)
                lookup = artifact.ReviewedPrivateCatalogLookup(directory, pin)
                file = directory / "catalog.sqlite3"
                if action == "writable": file.chmod(0o644)
                elif action == "extra": (directory / "catalog.sqlite3-wal").write_bytes(b"unsafe")
                elif action == "symlink":
                    file.unlink(); file.symlink_to(directory / "manifest.json")
                else:
                    file = directory / "manifest.json"
                    file.chmod(0o644); file.write_bytes(b"{}"); file.chmod(0o444)
                with self.assertRaises(artifact.ArtifactInvalid): lookup(CARD)
                with self.assertRaises(artifact.ArtifactInvalid): lookup.health()
                with self.assertRaises(CommerceError) as failure:
                    CommerceLoop(Crawler(), catalog_lookup=lookup)._target(CARD)
                self.assertEqual(failure.exception.code, "catalog_unavailable")

    def test_real_reader_feeds_crawler_evidence_and_never_reconstructs_a_missing_target(self):
        with tempfile.TemporaryDirectory() as root:
            directory, pin = fixture(root)
            lookup = artifact.ReviewedPrivateCatalogLookup(directory, pin)
            crawler = Crawler(FixtureFetch({URL: document()}), now=lambda: STAMP)
            loop = CommerceLoop(crawler, now=lambda: STAMP.isoformat(), catalog_lookup=lookup)
            for card, expected in ((CARD, "coordinates_match"), ("ja:SV9Z:2/100:holo", None)):
                with patch("socket.create_connection", side_effect=AssertionError("no external requests")):
                    report = loop.research("offline-owner", {"card_id": card, "query": "Synthetic PSA10",
                        "platforms": ["snkrdunk"], "product_urls": [URL]})
                offer = report["offers"][0]
                self.assertEqual(offer.get("catalog_coordinate_match", {}).get("status"), expected)
                self.assertEqual(offer["identity_status"], "unverified_candidate")
                self.assertFalse(offer["grade"]["certificate_verified"])
                self.assertIsNone(offer["seller"])

    def test_missing_configured_directory_is_an_error_instead_of_a_missing_card_fallback(self):
        with tempfile.TemporaryDirectory() as root:
            directory, pin = fixture(root)
            lookup = artifact.ReviewedPrivateCatalogLookup(directory, pin)
            loop = CommerceLoop(Crawler(FixtureFetch({URL: document()}), now=lambda: STAMP),
                now=lambda: STAMP.isoformat(), catalog_lookup=lookup)
            directory.rename(directory.with_name("artifact-moved"))
            for operation in (lambda: loop._target(CARD), lambda: loop.research("offline-owner", {
                    "card_id": CARD, "query": "Synthetic PSA10", "platforms": ["snkrdunk"], "product_urls": [URL]})):
                with self.assertRaises(CommerceError) as failure: operation()
                self.assertEqual(failure.exception.code, "catalog_unavailable")
                self.assertEqual(failure.exception.status, 503)

    def test_cli_loads_pinned_reader_and_rejects_partial_fixture_or_legacy_mix_before_startup(self):
        with tempfile.TemporaryDirectory() as root:
            directory, pin = fixture(root)
            args = ["service", "--catalog-artifact", str(directory), "--catalog-manifest-sha256", pin]
            server = MagicMock()
            server.__enter__.return_value.server_port = 8766
            server.__enter__.return_value.serve_forever.side_effect = KeyboardInterrupt
            with patch.object(sys, "argv", args), patch.dict("os.environ", {"POKEMON_COMMERCE_TOKEN": TOKEN}, clear=True), patch.object(commerce_service, "create_server", return_value=server) as create:
                commerce_service.main()
            self.assertEqual(create.call_args.args[0].catalog_lookup.health()["manifest_sha256"], pin)
            self.assertEqual(create.call_args.args[0].forwarders, {})
            invalid = [args[:-2], ["service", "--catalog-manifest-sha256", pin], args + ["--fixture"],
                       args + ["--host", "localhost"], args + ["--catalog-db", "legacy.sqlite3"],
                       args[:-1] + ["0" * 64]]
            for argv in invalid:
                with self.subTest(argv=argv), patch.object(sys, "argv", argv), patch.dict("os.environ", {"POKEMON_COMMERCE_TOKEN": TOKEN}, clear=True), patch.object(commerce_service, "create_server") as create, patch("sys.stderr"):
                    with self.assertRaises(SystemExit): commerce_service.main()
                    create.assert_not_called()

    def test_authenticated_health_attests_real_reader_and_mutation_is_not_generic_success(self):
        with tempfile.TemporaryDirectory() as root:
            directory, pin = fixture(root)
            loop = CommerceLoop(Crawler(), catalog_lookup=artifact.ReviewedPrivateCatalogLookup(directory, pin))
            server = commerce_service.create_server(loop, token=TOKEN, port=0, research_only=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
            try:
                def health(token=TOKEN):
                    connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                    connection.request("GET", "/commerce/health", headers={"Authorization": "Bearer " + token, "X-Commerce-Owner": "test-owner"})
                    response = connection.getresponse(); result = response.status, json.loads(response.read()); connection.close(); return result
                self.assertEqual(health("wrong")[0], 401)
                status, body = health()
                self.assertEqual(status, 200)
                self.assertEqual(body["catalog"], loop.catalog_lookup.health())
                self.assertIn("source_readiness", body)
                (directory / "catalog.sqlite3").chmod(0o644)
                status, body = health()
                self.assertEqual(status, 503)
                self.assertEqual(body["error"], "catalog_unavailable")
                self.assertNotIn("catalog", body)
            finally:
                server.shutdown(); server.server_close(); thread.join(2)


if __name__ == "__main__": unittest.main()
