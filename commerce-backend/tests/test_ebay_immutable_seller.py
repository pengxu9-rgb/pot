"""Synthetic Browse details and real signed deletion bindings; no provider I/O."""
import copy
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from pokemon_index.ebay_deletion_guard import SharedDeletionGuard, identity_hash, identity_key_id, IDENTITY_SCHEMA
from pokemon_index.ebay_firestore_guard import IndexedDeletionGuard, firestore_binding, CONTROL_SCHEMA
from pokemon_index.ebay_official import OfficialEbayError
from pokemon_index.commerce_loop import CommerceLoop
from pokemon_index.seller_evidence import seller_for_listing, seller_identity, validate_seller
from tests.ebay_guard_fixtures import Authority, KEY
from tests.test_ebay_official import NOW, URL, client, item


class DetailRequiredGuard(SharedDeletionGuard):
    # Exercise the client capability with the actual HMAC binding issuer.
    requires_immutable_user_id = True


class BrowseFixture:
    def __init__(self, *, summary=None, detail=None):
        self.summary = [item()] if summary is None else summary
        self.detail = item() | {"seller": {"username": "fixture_seller", "userId": "synthetic-immutable-user"}} if detail is None else detail
        self.calls = []

    def __call__(self, method, path, **kwargs):
        self.calls.append((method, path))
        if method == "POST":
            return {"access_token": "synthetic-token", "expires_in": 7200}
        if "/item_summary/search?" in path:
            return {"itemSummaries": copy.deepcopy(self.summary), "total": len(self.summary)}
        if isinstance(self.detail, Exception):
            raise self.detail
        return copy.deepcopy(self.detail)


class IndexedLookupFixture:
    """Exact validated-ledger lookup shape; contains only synthetic typed hashes."""
    def __init__(self, deleted):
        self.deleted = {identity_hash(value, KEY, 'userId') for value in deleted}
        self.queries = []

    def lookup(self, queries, deadline):
        self.queries.append(copy.deepcopy(queries))
        matches = [{**q, 'userIdHash': q['hash'], 'receiptId': 'a' * 64}
                   for q in queries if q['hash'] in self.deleted]
        control = {'schema': CONTROL_SCHEMA, 'identitySchema': IDENTITY_SCHEMA,
            'identityKeyId': identity_key_id(KEY), 'storeBinding': firestore_binding(),
            'epoch': 1, 'restoreEpoch': 0, 'mode': 'open'}
        update = '2026-11-04T00:00:00Z'
        return {'control': {'value': control, 'updateTime': update},
            'proof': {'identityKeyId': control['identityKeyId'], 'storeBinding': control['storeBinding'],
                'controlUpdateTime': update, 'epoch': 1, 'restoreEpoch': 0, 'mode': 'open'},
            'matches': matches, 'deleted': [{"kind": m['kind'], "hash": m['hash']} for m in matches],
            'hasHistory': True}


class ImmutableSellerTests(unittest.TestCase):
    def setUp(self):
        for name in ("socket.create_connection", "socket.socket.connect", "socket.getaddrinfo"):
            stub = patch(name, side_effect=AssertionError("synthetic offline test"))
            stub.start(); self.addCleanup(stub.stop)

    def strict_client(self, fixture, **options):
        authority = Authority()
        guard = DetailRequiredGuard(authority, KEY)
        return client(fixture, deletion_guard=guard, **options), guard, authority

    def test_search_requires_same_item_detail_and_preserves_typed_id_in_public_seller(self):
        summary = item() | {"seller": {"username": "old_username", "userId": "untrusted-search-id"}}
        fake = BrowseFixture(summary=[summary])
        c, guard, authority = self.strict_client(fake, request_budget=3)
        row = c.search("Pikachu")["listings"][0]
        self.assertEqual(len(fake.calls), 3)
        self.assertEqual(parse_qs(urlsplit(fake.calls[-1][1]).query),
            {"legacy_item_id": ["123456789012"], "fieldgroups": ["ADDITIONAL_SELLER_DETAILS"]})
        self.assertEqual(row["seller_native_id"], "fixture_seller")
        self.assertEqual(row["seller"]["id"], "fixture_seller")
        self.assertEqual(row["seller"]["userId"], "synthetic-immutable-user")
        self.assertIsNone(row["seller"]["display_name"])
        self.assertIsNone(row["seller"]["url"])
        self.assertEqual(seller_for_listing(row, "ebay_us", row["observed_at"]), row["seller"])
        public = CommerceLoop(object(), now=lambda: NOW.isoformat())._offer(row, "ebay_us", NOW)
        self.assertEqual(public["seller"], row["seller"])
        binding = c.deletion_binding(row)
        self.assertEqual(guard.check(guard.snapshot(), binding), "allowed")
        authority.add("synthetic-immutable-user", kind="userId")
        self.assertEqual(guard.check(guard.snapshot(), binding), "deleted")
        changed = copy.deepcopy(row); changed["seller"]["userId"] = "different-user"
        self.assertIsNone(c.deletion_binding(changed))

    def test_renamed_seller_still_matches_immutable_deletion_with_new_signed_capture(self):
        fake = BrowseFixture(); c, guard, authority = self.strict_client(fake)
        first = c.detail(URL)
        fake.detail["seller"]["username"] = "renamed_fixture_seller"
        renamed = c.detail(URL)
        self.assertNotEqual(first["seller"]["id"], renamed["seller"]["id"])
        self.assertEqual(first["seller"]["userId"], renamed["seller"]["userId"])
        authority.add("synthetic-immutable-user", kind="userId")
        view = guard.snapshot()
        self.assertEqual(guard.check(view, c.deletion_binding(first)), "deleted")
        self.assertEqual(guard.check(view, c.deletion_binding(renamed)), "deleted")

    def test_real_indexed_guard_deletes_renamed_user_but_preserves_different_user_reusing_username(self):
        reader = IndexedLookupFixture(['synthetic-immutable-user'])
        guard = IndexedDeletionGuard(reader, KEY)
        fake = BrowseFixture(); c = client(fake, deletion_guard=guard, request_budget=4)
        first = c.detail(URL)
        fake.detail['seller']['username'] = 'renamed_fixture_seller'
        renamed = c.detail(URL)
        fake.detail['seller'] = {'username': 'fixture_seller', 'userId': 'different-user-reusing-username'}
        reused = c.detail(URL)
        view = guard.snapshot()
        self.assertEqual(guard.check(view, c.deletion_binding(first)), 'deleted')
        self.assertEqual(guard.check(view, c.deletion_binding(renamed)), 'deleted')
        self.assertEqual(guard.check(view, c.deletion_binding(reused)), 'allowed')
        self.assertEqual(first['seller']['id'], reused['seller']['id'])
        self.assertNotEqual(first['seller']['userId'], reused['seller']['userId'])
        self.assertEqual({q['kind'] for q in reader.queries[-1]}, {'userId'})
        self.assertNotIn('fixture_seller', str(reader.queries))

    def test_search_only_id_is_never_promoted_and_legacy_pattern_is_preserved(self):
        fake = BrowseFixture(summary=[item() | {"seller": {"username": "fixture_seller", "userId": "search-only"}}])
        c = client(fake)
        row = c.search("Pikachu")["listings"][0]
        self.assertEqual(len(fake.calls), 2)
        self.assertNotIn("seller", row)
        self.assertEqual(row["seller_native_id"], "fixture_seller")

    def test_budget_exhaustion_never_expands_budget_or_returns_search_only_result(self):
        fake = BrowseFixture(); c, _, _ = self.strict_client(fake, request_budget=2)
        self.assertEqual(c.search("Pikachu")["listings"], [])
        self.assertEqual(len(fake.calls), 2)
        self.assertEqual(c._remaining, 0)
        self.assertEqual(len(c._deletion_bindings), 0)

    def test_multiple_detail_dispatches_share_the_original_total_budget(self):
        second = item() | {"itemId": "v1|123456789013|0", "itemWebUrl": URL[:-3] + "013"}
        fake = BrowseFixture(summary=[item(), second]); c, _, _ = self.strict_client(fake, request_budget=3)
        self.assertEqual(len(c.search("Pikachu", limit=2)["listings"]), 1)
        self.assertEqual(len(fake.calls), 3)
        self.assertEqual(c._remaining, 0)

    def test_unknown_inferred_malformed_or_conflicting_details_are_withheld_without_binding(self):
        variants = [RuntimeError("synthetic detail failure"),
            item() | {"itemId": "v1|123456789013|0", "itemWebUrl": URL[:-3] + "013"},
            item() | {"itemWebUrl": URL[:-3] + "013"}]
        for invalid in (None, "", " whitespace ", "x\n", "x" * 2049, 123):
            variants.append(item() | {"seller": {"username": "fixture_seller", "userId": invalid,
                "id": "not-an-immutable-id", "url": "https://www.ebay.com/usr/inferred"}})
        for detail in variants:
            with self.subTest(detail=type(detail).__name__):
                fake = BrowseFixture(detail=detail); c, _, _ = self.strict_client(fake)
                self.assertEqual(c.search("Pikachu")["listings"], [])
                self.assertEqual(len(fake.calls), 3)
                self.assertEqual(len(c._deletion_bindings), 0)

    def test_bad_direct_detail_never_registers_a_different_listing_receipt(self):
        fake = BrowseFixture(detail=item() | {"itemId": "v1|123456789013|0", "itemWebUrl": URL[:-3] + "013"})
        c, _, _ = self.strict_client(fake)
        with self.assertRaisesRegex(OfficialEbayError, "item_mismatch"):
            c.detail(URL)
        self.assertEqual(len(c._deletion_bindings), 0)

    def test_optional_user_id_is_ebay_only_bounded_and_part_of_selection_identity(self):
        c = client(BrowseFixture()); row = c.detail(URL)
        seller = row["seller"]
        self.assertEqual(validate_seller(seller, "ebay_us", row["observed_at"]), seller)
        self.assertNotEqual(seller_identity(seller), seller_identity(seller | {"userId": "reused-username-other-user"}))
        for source in ("mercari", "snkrdunk", "shopify"):
            with self.subTest(source=source), self.assertRaises(ValueError):
                validate_seller(seller, source, row["observed_at"])
        for invalid in (None, "", "x\n", "x" * 2049):
            with self.subTest(invalid=type(invalid).__name__), self.assertRaises(ValueError):
                validate_seller(seller | {"userId": invalid}, "ebay_us", row["observed_at"])

    def test_long_opaque_detail_id_uses_shared_identity_bound_without_format_inference(self):
        opaque = 'synthetic-opaque-' + 'x' * (2048 - len('synthetic-opaque-'))
        fake = BrowseFixture(detail=item() | {'seller': {'username': 'fixture_seller', 'userId': opaque}})
        c, guard, _ = self.strict_client(fake)
        row = c.detail(URL)
        self.assertEqual(row['seller']['userId'], opaque)
        self.assertEqual(row['seller']['id'], 'fixture_seller')
        self.assertEqual(guard.check(guard.snapshot(), c.deletion_binding(row)), 'allowed')


if __name__ == "__main__":
    unittest.main()
