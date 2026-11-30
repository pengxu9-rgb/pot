import copy
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, call
from pokemon_index.commerce_loop import CommerceError, _time
from pokemon_index.bns_sandbox_order import SandboxOrderError, compact_review
from pokemon_index.sandbox_order_review import SandboxOrderReviews, synthetic_address

KEY = "a1" * 32
BUYER = "a" * 64
DESTINATION = {"country": "HK"}
MONEY = {"currency": "HKD", "subunit_amount": 100}
QUOTE = dict(quote_id="00000000-0000-4000-8000-000000000001", expires_at="2026-11-30T10:15:00Z",
             reference_id="item-1", variant_key="blue", variant_options={}, canonical_url="https://jp.mercari.com/item/m100000001",
             unit_price=MONEY, currency="HKD", destination=DESTINATION, components={name: (MONEY if name == "items" else {"currency": "HKD", "subunit_amount": 0})
                 for name in ("items","supplier_fee","local_shipping","international_shipping","bns_service_fee","duties")},
             grand_total=MONEY)


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock()
        self.client.create.return_value = self.client.read.return_value = {"order_id": "order-1"}
        self.reviews = SandboxOrderReviews(self.client, KEY)
        self.loop = SimpleNamespace(_source_allowed=Mock(), now=lambda: "2026-11-30T10:00:00Z")
        self.result = {"quote": {"listing": {"source": "mercari"}, "buyship": copy.deepcopy(QUOTE)},
                       "forwarder": {"id": "buyship"}, "status": "quote_ready_for_review",
                       "offer": {"fresh_until": "2026-11-30T10:05:00Z"}}
        self.reviews.issue(BUYER, self.result, _time(QUOTE["expires_at"]))
        self.request = {"review": self.result["sandbox_order_review"], "confirmed": True}

    def test_same_review_and_address_after_service_restart(self):
        address = synthetic_address(DESTINATION)
        self.reviews.run(self.loop, BUYER, self.request, lookup=False)
        fresh_process = SandboxOrderReviews(self.client, KEY)
        receipt = fresh_process.run(self.loop, BUYER, {**self.request, "retry": True}, lookup=False)
        self.assertEqual(self.client.create.call_args_list, [call(compact_review(QUOTE), address)] * 2)
        fresh_process.run(self.loop, BUYER, {"review": self.request["review"], **receipt}, lookup=True)
        with self.assertRaises(CommerceError):
            fresh_process.run(self.loop, BUYER, {"review": self.request["review"], **receipt, "order_id":"other"}, lookup=True)
        self.client.read.assert_called_once_with(compact_review(QUOTE), address, "order-1")

    def test_owner_tampering_and_address_resubstitution(self):
        token = self.request["review"]
        for owner, request in (("b"*64, self.request), (BUYER, {"review": "_" + token, "confirmed": True}),
                               (BUYER, {**self.request, "delivery_address": {"email": "other@example.invalid"}}),
                               (BUYER, {**self.request, "confirmed": 1})):
            with self.subTest(request=list(request)), self.assertRaises(CommerceError):
                self.reviews.run(self.loop, owner, request, lookup=False)
        self.client.create.assert_not_called()

    def test_expired_first_confirm_and_retry_require_authority(self):
        self.loop.now = lambda: "2026-11-30T10:20:00Z"
        with self.assertRaises(CommerceError):
            self.reviews.run(self.loop, BUYER, self.request, lookup=False)
        self.client.create.assert_not_called()
        self.client.confirm_ordered_quote.side_effect = SandboxOrderError("quote_expired")
        with self.assertRaises(CommerceError):
            self.reviews.run(self.loop, BUYER, {**self.request, "retry": True}, lookup=False)
        self.client.create.assert_not_called()

    def test_legacy_quote_is_only_a_preview(self):
        self.result.pop("sandbox_order_review")
        del self.result["quote"]["buyship"]["components"]["supplier_fee"]
        self.reviews.issue(BUYER, self.result, _time(QUOTE["expires_at"]))
        self.assertNotIn("sandbox_order_review", self.result)
