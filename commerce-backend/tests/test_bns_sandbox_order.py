"""UAT order contract exercised entirely with in-process server responses."""
import copy
import json
import unittest
from urllib.request import Request

from pokemon_index.bns_sandbox_order import SandboxOrderClient, SandboxOrderError, UAT_RELAY, compact_review, sandbox_order_client
from pokemon_index.bns_transport import ORDER_RELAY_REVISION, ProbeError, UAT_ORIGIN, relay_transport


QUOTE_ID = "00000000-0000-4000-a000-000000000001"
ORDER_ID = "00000000-0000-4000-a000-000000000002"
ADDRESS = {"recipient_name": "Demo Collector", "address_line1": "1 Example Road", "city": "Example",
           "country": "US", "state": "CA", "postal_code": "90000", "email": "demo@example.invalid"}


def hkd(amount):
    return {"currency": "HKD", "subunit_amount": amount}


QUOTE = {"quote_id": QUOTE_ID, "destination": {"country": "US", "state": "CA"},
         "currency": "HKD", "grand_total": hkd(109), "unit_price": hkd(100),
         "components": {"items": hkd(100), "supplier_fee": hkd(6), "local_shipping": hkd(1),
                        "international_shipping": hkd(1), "duties": hkd(1), "bns_service_fee": hkd(0)},
         "variant_key": "regular", "reference_id": "some-product-id", "variant_options": {},
         "canonical_url": "https://jp.mercari.com/item/m100000001", "expires_at": "2024-01-01T02:03:00Z"}
ORDER = {"quote_id": QUOTE_ID, "order_id": ORDER_ID, "status": "CREATED", "currency": "HKD",
         "delivery_address": ADDRESS,
         "items": [{"reference_id": QUOTE["reference_id"], "variant_key": "regular", "variant_options": {},
                    "url": QUOTE["canonical_url"], "quantity": 1, "unit_price": hkd(100),
                    "supplier_fee": hkd(6), "item_total": hkd(100)}],
         "totals": {**QUOTE["components"], "grand_total": hkd(109)}}
TOKEN = {"access_token": "uat", "token_type": "Bearer", "expires_in": 3600,
         "scope": "orders:write orders:read quotes:read"}


class SandboxOrderTests(unittest.TestCase):
    def scripted(self, *responses):
        self.calls = []
        sequence = iter(responses)

        def transport(req, **kwargs):
            self.calls.append(req)
            reply = next(sequence)
            if isinstance(reply, Exception):
                raise reply
            status, payload = reply
            return {"status": status, "body": json.dumps(payload).encode()}

        return SandboxOrderClient("demo", "example", transport)

    def test_created_replayed_and_readback_return_identical_minimal_receipts(self):
        client = self.scripted((200, TOKEN), (201, ORDER), (200, ORDER), (200, ORDER))
        a = client.create(QUOTE, ADDRESS)
        b = client.create(QUOTE, dict(reversed(list(ADDRESS.items()))))
        c = client.read(QUOTE, ADDRESS, ORDER_ID)
        self.assertEqual(a, {"quote_id": QUOTE_ID, "order_id": ORDER_ID, "grand_total": hkd(109), "status": "CREATED"})
        self.assertEqual((a, a), (b, c))
        self.assertEqual(self.calls[1].data, self.calls[2].data)
        self.assertEqual(self.calls[3].get_method(), "GET")
        self.assertIsNone(self.calls[3].data)

    def test_compact_grant_contains_no_listing_evidence_or_fee_breakdown(self):
        quote = {**QUOTE, "variant_options": {"finish": "glitter-demo"}}
        review = compact_review(quote)
        self.assertEqual(set(review), {"quote_id", "expires_at", "destination", "currency", "grand_total", "evidence_digest"})
        for private in (quote["canonical_url"], quote["reference_id"], quote["variant_key"], "glitter-demo", "supplier_fee"):
            self.assertNotIn(private, json.dumps(review))
        self.assertEqual(compact_review(review), review)
        order = {**ORDER, "items": [{**ORDER["items"][0], "variant_options": quote["variant_options"]}]}
        client = self.scripted((200, TOKEN), (201, order), (200, ORDER))
        self.assertEqual(client.create(review, ADDRESS)["order_id"], ORDER_ID)
        with self.assertRaisesRegex(SandboxOrderError, "order_conflict"):
            client.read(review, ADDRESS, ORDER_ID)

    def test_receipt_accepts_an_equivalent_listing_url_and_rejects_a_different_listing(self):
        quote = {**QUOTE, "canonical_url": "https://snkrdunk.com/apparels/123/used/456"}
        def order_with_url(url):
            return {**ORDER, "items": [{**ORDER["items"][0], "url": url}]}
        same = order_with_url(quote["canonical_url"] + "/")
        different = order_with_url("https://snkrdunk.com/apparels/123/used/457")
        client = self.scripted((200, TOKEN), (201, same), (200, same), (200, different))
        self.assertEqual(client.create(quote, ADDRESS)["order_id"], ORDER_ID)
        self.assertEqual(client.read(quote, ADDRESS, ORDER_ID)["order_id"], ORDER_ID)
        with self.assertRaisesRegex(SandboxOrderError, "order_conflict"):
            client.read(quote, ADDRESS, ORDER_ID)

    def test_earlier_listing_expiry_does_not_block_recovery_of_ordered_unexpired_quote(self):
        quote = {**QUOTE, "expires_at": "2099-01-01T00:00:00Z"}
        ordered = {**ORDER, "status": "ORDERED", "expires_at": quote["expires_at"], "destination": quote["destination"]}
        client = self.scripted((200, TOKEN), (200, ordered))
        self.assertTrue(client.confirm_ordered_quote(compact_review(quote)))

    def test_lost_reply_with_expired_quote_recovers_without_new_quote(self):
        ordered_quote = {**ORDER, "status": "ORDERED", "expires_at": QUOTE["expires_at"], "destination": QUOTE["destination"]}
        client = self.scripted((200, TOKEN), TimeoutError(), (200, ordered_quote), (200, ORDER))
        with self.assertRaisesRegex(SandboxOrderError, "order_outcome_unknown"):
            client.create(QUOTE, ADDRESS)
        self.assertTrue(client.confirm_ordered_quote(QUOTE))
        self.assertEqual(client.create(QUOTE, ADDRESS)["order_id"], ORDER_ID)
        self.assertEqual(self.calls[1].data, self.calls[3].data)
        self.assertEqual(self.calls[2].full_url, UAT_ORIGIN + "/v1/quotes/" + QUOTE_ID)

    def test_expired_unordered_and_unfamiliar_quote_status_do_not_trigger_post(self):
        for answer, failure in (((409, {"error": {"code": "quote_expired"}}), "quote_expired"),
                                ((200, {"status": "OPEN"}), "order_read_unavailable"),
                                ((200, {"status": "UNKNOWN"}), "order_read_unavailable")):
            client = self.scripted((200, TOKEN), answer)
            with self.assertRaisesRegex(SandboxOrderError, failure):
                client.confirm_ordered_quote(QUOTE)
            self.assertEqual(self.calls[-1].get_method(), "GET")

    def test_conflict_recovers_only_named_order_with_identical_destination(self):
        conflict = {"error": {"code": "quote_already_used", "details": {"order_id": ORDER_ID}}}
        client = self.scripted((200, TOKEN), (409, conflict), (200, ORDER))
        self.assertEqual(client.create(QUOTE, ADDRESS)["order_id"], ORDER_ID)
        for changed in ({"order_id": QUOTE_ID}, {"delivery_address": {**ADDRESS, "city": "Other"}}):
            client = self.scripted((200, TOKEN), (409, conflict), (200, {**ORDER, **changed}))
            with self.assertRaisesRegex(SandboxOrderError, "order_conflict"):
                client.create(QUOTE, ADDRESS)
            self.assertEqual(self.calls[-1].full_url, UAT_ORIGIN + "/v1/orders/" + ORDER_ID)

    def test_invalid_amount_currency_variant_reference_and_boolean_are_not_accepted(self):
        for key, value in (("quantity", True), ("quantity", 2), ("variant_key", "different"),
                           ("reference_id", "other"), ("unit_price", hkd(99)), ("url", "https://example.invalid/other"),
                           ("variant_options", {"finish": "other"}), ("supplier_fee", hkd(0))):
            order = copy.deepcopy(ORDER)
            order["items"][0][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(SandboxOrderError, "order_outcome_unknown"):
                self.scripted((200, TOKEN), (201, order)).create(QUOTE, ADDRESS)
        for key, value in (("supplier_fee", hkd(0)), ("local_shipping", hkd(True)),
                           ("grand_total", {"currency": "USD", "subunit_amount": 109})):
            order = copy.deepcopy(ORDER)
            order["totals"][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(SandboxOrderError, "order_outcome_unknown"):
                self.scripted((200, TOKEN), (201, order)).create(QUOTE, ADDRESS)

    def test_old_five_line_quote_and_wrong_destination_stop_before_provider(self):
        legacy = copy.deepcopy(QUOTE)
        del legacy["components"]["supplier_fee"]
        for quote, address in ((legacy, ADDRESS), (QUOTE, {**ADDRESS, "state": "WA"})):
            client = self.scripted()
            with self.assertRaisesRegex(SandboxOrderError, "order_quote_invalid"):
                client.create(quote, address)
            self.assertEqual(self.calls, [])

    def test_credentials_require_order_write_and_read_before_first_post(self):
        client = self.scripted((200, {**TOKEN, "scope": "products:resolve orders:write"}))
        with self.assertRaisesRegex(SandboxOrderError, "order_scope_unavailable"):
            client.create(QUOTE, ADDRESS)
        self.assertEqual(len(self.calls), 1)
        client = self.scripted((200, TOKEN), (401, {}), (200, TOKEN), (201, ORDER))
        self.assertEqual(client.create(QUOTE, ADDRESS)["order_id"], ORDER_ID)
        self.assertEqual(self.calls[1].data, self.calls[3].data)

    def test_requires_enabled_sandbox_origin_and_relay(self):
        config = {"POT_BNS_SANDBOX_ORDERS_ENABLED": "true", "BNS_PARTNER_BASE_URL": UAT_ORIGIN,
                  "BNS_EGRESS_RELAY_URL": UAT_RELAY,
                  "BNS_PARTNER_CLIENT_ID": "demo", "BNS_PARTNER_CLIENT_SECRET": "test"}
        self.assertIsInstance(sandbox_order_client(config), SandboxOrderClient)
        for key, value in (("POT_BNS_SANDBOX_ORDERS_ENABLED", "false"), ("BNS_PARTNER_BASE_URL", "https://example.com"),
                           ("BNS_EGRESS_RELAY_URL", ""), ("BNS_EGRESS_RELAY_URL", "https://pot-bns-egress-other.a.run.app")):
            with self.subTest(key=key), self.assertRaisesRegex(SandboxOrderError, "order_disabled"):
                sandbox_order_client({**config, key: value})

    def test_relay_only_routes_exact_methods_and_record_ids(self):
        calls = []
        def send(req, **kwargs):
            calls.append(req)
            return {"status": 200, "body": b"{}"}
        audiences = []
        def token(audience, timeout):
            audiences.append(audience)
            return "id"
        relay = relay_transport(UAT_RELAY, UAT_ORIGIN, sandbox_orders=True, send=send, id_token=token)
        for path in ("/v1/orders/" + ORDER_ID, "/v1/quotes/" + QUOTE_ID):
            relay(Request(UAT_ORIGIN + path, method="GET"), timeout=5, max_bytes=128)
            self.assertEqual(calls[-1].full_url, ORDER_RELAY_REVISION + path)
            self.assertEqual(audiences[-1], UAT_RELAY)
            self.assertEqual(calls[-1].get_method(), "GET")
        for path in ("/v1/orders/" + ORDER_ID + "?", "/v1/orders/x", "/v1/orders", "/v1/orders/%20"):
            with self.assertRaises(ProbeError):
                relay(Request(UAT_ORIGIN + path, method="GET"), timeout=5, max_bytes=128)
