"""UAT order contract exercised entirely with in-process server responses."""
from contextlib import redirect_stderr
import copy
import io
from datetime import datetime, timedelta, timezone
import json
import unittest
from unittest.mock import Mock, patch
from urllib.request import Request

from pokemon_index.bns_sandbox_order import SandboxOrderClient, SandboxOrderError, UAT_RELAY, compact_review, sandbox_order_client
from pokemon_index.bns_transport import ORDER_RELAY_REVISION, ProbeError, UAT_ORIGIN, relay_transport


QUOTE_ID = "00000000-0000-4000-a000-000000000001"
ORDER_ID = "00000000-0000-4000-a000-000000000002"
ADDRESS = {"recipient_name": "Demo Collector", "address_line1": "1 Example Road", "city": "Example",
           "country": "US", "state": "CA", "postal_code": "90000", "email": "demo@example.invalid",
           "phone_number": "+14155550123"}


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

    def test_order_rejection_logs_only_documented_codes_and_field_names(self):
        sensitive = [ADDRESS["email"], ADDRESS["phone_number"], QUOTE_ID, "Bearer private"]
        field_errors = [{"field": name, "message": str(sensitive)}
                        for name in ["delivery_address.email", "phone_number", "phone_number", *sensitive]]
        for status, code, expected_code, names in (
                (400, "invalid_request", "invalid_request", ["delivery_address.email", "phone_number"]),
                (422, str(sensitive), "unknown", [])):
            with self.subTest(status=status):
                client = self.scripted((200, TOKEN), (status, {"error": {"code": code,
                    "details": {"field_errors": field_errors, "recipient": ADDRESS}, "message": str(sensitive)}}))
                output = io.StringIO()
                with redirect_stderr(output), self.assertRaisesRegex(SandboxOrderError, "^order_rejected$"):
                    client.create(QUOTE, ADDRESS)
                self.assertEqual(json.loads(output.getvalue()), {"event": "bns_order_rejected", "status": status,
                                                                "code": expected_code, "fields": names})
                self.assertEqual(len(self.calls), 2)

    def test_malformed_rejection_body_preserves_known_outcome(self):
        client = self.scripted((200, TOKEN))
        transport = client._transport
        client._transport = lambda req, **kw: (transport(req, **kw) if req.full_url.endswith("/token") else
                                                {"status": 400, "body": b"bad json"})
        output = io.StringIO()
        with redirect_stderr(output), self.assertRaisesRegex(SandboxOrderError, "^order_rejected$"):
            client.create(QUOTE, ADDRESS)
        self.assertEqual(json.loads(output.getvalue()), {"event": "bns_order_rejected", "status": 400,
                                                        "code": "unknown", "fields": []})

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

    def test_order_references_accept_the_provider_format_without_widening_quote_ids(self):
        reference = "AB2C3DX"
        reply = {**ORDER, "order_id": reference}
        client = self.scripted((200, TOKEN), (201, reply), (200, reply))
        self.assertEqual(client.create(QUOTE, ADDRESS)["order_id"], reference)
        self.assertEqual(client.read(QUOTE, ADDRESS, reference)["order_id"], reference)
        self.assertEqual(self.calls[-1].full_url, UAT_ORIGIN + "/v1/orders/" + reference)
        for status, code in ((409, "quote_already_used"), (502, "payment_refused"), (503, "payment_unavailable")):
            error = {"error": {"code": code, "details": {"order_id": reference}}}
            client = self.scripted((200, TOKEN), (status, error), (503, {}))
            self.assertEqual(client.create(QUOTE, ADDRESS)["order_id"], reference)
        with self.assertRaisesRegex(SandboxOrderError, "order_quote_invalid"):
            self.scripted().create({**QUOTE, "quote_id": reference}, ADDRESS)
        for bad in ("abcdefg", "ABCDEF", "ABCDEFGH", "ABcd123", "AB/CDEF", "ABCDEFG/", "ABCDEFG?"):
            with self.subTest(bad=bad), self.assertRaisesRegex(SandboxOrderError, "order_quote_invalid"):
                self.scripted().read(QUOTE, ADDRESS, bad)

    def test_payment_is_projected_only_for_current_test_checkout_on_verified_created_order(self):
        expiry = (datetime.now(timezone.utc) + timedelta(minutes=14)).isoformat()
        action = {"type": "redirect_to_url", "expires_at": expiry, "url": "https://test.adyen.link/PLfixture"}
        order = {**ORDER, "payment": {"next_action": {**action, "extra": "private"}, "secret": "private"}}
        client = self.scripted((200, TOKEN), (201, order), (200, order))
        self.assertEqual(client.create(QUOTE, ADDRESS)["payment"], {"next_action": action})
        self.assertEqual(client.read(QUOTE, ADDRESS, ORDER_ID)["payment"], {"next_action": action})
        for invalid in (
                {"type": "new_type"}, {"url": "https://test.adyen.link.evil.invalid/p"},
                {"url": "https://test.adyen.link@other.invalid/p"}, {"url": "https://x@test.adyen.link/p"},
                {"url": "http://test.adyen.link/p"}, {"url": "https://test.adyen.link:443/p"},
                {"url": "https://test.adyen.link/"}, {"url": "https://test.adyen.link/p#frag"},
                {"url": "https://test.adyen.link/p\\bad"}, {"url": "https://test.adyen.link/p\n"},
                {"url": "https://test.adyen.link/" + "p" * 2048}, {"expires_at": "unavailable"},
                {"expires_at": "2000-01-01T00:00:00Z"}, {"expires_at": "2099-01-01T00:00:00"},
                {"expires_at": "2099-01-01T00:00:00+00:99"}, {"url": []}):
            with self.subTest(invalid=invalid):
                reply = {**ORDER, "payment": {"next_action": {**action, **invalid}}}
                self.assertNotIn("payment", self.scripted((200, TOKEN), (201, reply)).create(QUOTE, ADDRESS))
        for malformed in (None, "unknown", {}, {"next_action": []}):
            reply = {**ORDER, "payment": malformed}
            self.assertNotIn("payment", self.scripted((200, TOKEN), (201, reply)).create(QUOTE, ADDRESS))
        for status in ("IN_PROGRESS", "COMPLETED", "CLOSED"):
            client = self.scripted((200, TOKEN), (200, {**order, "status": status}))
            self.assertNotIn("payment", client.read(QUOTE, ADDRESS, ORDER_ID))

    def test_committed_payment_failures_reconcile_only_the_reported_order(self):
        action = {"type": "redirect_to_url", "url": "https://test.adyen.link/PLtest",
                  "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()}
        payment = {"next_action": action}
        for status, issue in ((503, "payment_unavailable"), (502, "payment_refused")):
            refusal = {"error": {"code": issue, "details": {"order_id": ORDER_ID}, "message": "private"}}
            for read in ((503, {}), TimeoutError()):
                client = self.scripted((200, TOKEN), (status, refusal), read)
                acknowledgement = client.create(QUOTE, ADDRESS)
                self.assertEqual(acknowledgement, {"order_id": ORDER_ID, "quote_id": QUOTE_ID, "payment_issue": issue})
                self.assertEqual([c.get_method() for c in self.calls], ["POST", "POST", "GET"])
                self.assertEqual(self.calls[-1].full_url, UAT_ORIGIN + "/v1/orders/" + ORDER_ID)
            for mismatched in ({"quote_id": ORDER_ID}, {"order_id": QUOTE_ID}, {"delivery_address": {}},
                               {"totals": {**ORDER["totals"], "grand_total": hkd(111)}}):
                client = self.scripted((200, TOKEN), (status, refusal), (200, {**ORDER, **mismatched}))
                with self.assertRaisesRegex(SandboxOrderError, "order_conflict"):
                    client.create(QUOTE, ADDRESS)
            client = self.scripted((200, TOKEN), (status, refusal), (200, ORDER))
            receipt = client.create(QUOTE, ADDRESS)
            self.assertEqual((receipt["status"], receipt["payment_issue"]), ("CREATED", issue))
            client = self.scripted((200, TOKEN), (status, refusal), (200, {**ORDER, "payment": payment}))
            receipt = client.create(QUOTE, ADDRESS)
            if issue == "payment_refused":
                self.assertNotIn("payment", receipt)
                self.assertEqual(receipt["payment_issue"], issue)
            else:
                self.assertEqual(receipt["payment"], payment)
                self.assertNotIn("payment_issue", receipt)
            for done in ("CLOSED", "IN_PROGRESS", "COMPLETED"):
                client = self.scripted((200, TOKEN), (status, refusal), (200, {**ORDER, "status": done, "payment": payment}))
                receipt = client.create(QUOTE, ADDRESS)
                self.assertNotIn("payment", receipt)
                self.assertNotIn("payment_issue", receipt)
        for status, error in ((503, {"code": "other"}), (503, {"code": "payment_refused"}),
                              (502, {"code": "payment_refused", "details": {"order_id": "bad"}})):
            client = self.scripted((200, TOKEN), (status, {"error": error}))
            with self.assertRaisesRegex(SandboxOrderError, "order_outcome_unknown"):
                client.create(QUOTE, ADDRESS)
            self.assertEqual(len(self.calls), 2)
        top_level = {"order_id": ORDER_ID, "error": {"code": "payment_refused"}}
        client = self.scripted((200, TOKEN), (502, top_level), (200, ORDER))
        self.assertEqual(client.create(QUOTE, ADDRESS)["payment_issue"], "payment_refused")
        top_level["error"]["details"] = {"order_id": QUOTE_ID}
        with self.assertRaisesRegex(SandboxOrderError, "order_outcome_unknown"):
            self.scripted((200, TOKEN), (502, top_level)).create(QUOTE, ADDRESS)

    def test_marked_relay_failure_never_creates_a_committed_reference_even_with_an_order_shaped_body(self):
        credentials = Mock(status=200)
        credentials.getheader.side_effect = lambda name, default=None: "application/json" if name == "Content-Type" else default
        credentials.read.return_value = json.dumps(TOKEN).encode()
        for status, code in ((502, "payment_refused"), (503, "payment_unavailable")):
            marked = Mock(status=status)
            marked.getheader.side_effect = lambda name, default=None: "test-relay-error" if name == "X-Pot-Relay-Error" else "application/json"
            marked.read.return_value = json.dumps({"error": {"code": code, "details": {"order_id": ORDER_ID}}}).encode()
            with patch("pokemon_index.bns_transport._PinnedHTTPS") as connection:
                connection.return_value.getresponse.side_effect = [credentials, marked]
                transport = relay_transport(UAT_RELAY, UAT_ORIGIN, sandbox_orders=True, id_token=lambda *_: "fixture")
                with self.assertRaisesRegex(SandboxOrderError, "order_outcome_unknown"):
                    SandboxOrderClient("demo", "fake", transport).create(QUOTE, ADDRESS)
                marked.read.assert_not_called()
                self.assertEqual(connection.call_count, 2)

    def test_identical_replay_can_already_be_paid_or_closed(self):
        for status in ("IN_PROGRESS", "COMPLETED", "CLOSED"):
            client = self.scripted((200, TOKEN), (200, {**ORDER, "status": status, "payment": {"next_action": {
                "type":"redirect_to_url", "url":"https://test.adyen.link/PLtest", "expires_at":"2099-01-01T00:00:00Z"}}}))
            receipt = client.create(QUOTE, ADDRESS)
            self.assertEqual(receipt, {"order_id": ORDER_ID, "quote_id": QUOTE_ID, "status": status, "grand_total": hkd(109)})

    def test_recipient_fields_follow_the_us_and_hong_kong_partner_contracts(self):
        hk = {**ADDRESS, "phone_number": "+85261234567", "postal_code": "000", "country": "HK", "district": "Central"}
        del hk["state"]
        for address in (hk, {**ADDRESS, "address_line2": "Apt 1"}):
            quote = {**QUOTE, "destination": {k: address[k] for k in ("state", "country") if k in address}}
            order = {**ORDER, "delivery_address": address}
            client = self.scripted((200, TOKEN), (201, order))
            self.assertEqual(client.create(quote, address)["order_id"], ORDER_ID)
            self.assertEqual(json.loads(self.calls[1].data)["delivery_address"], address)
        for fields in ({"phone_number": "+85261234567"}, {"phone_number": "14155550123"},
                       {"phone_number": " "}, {"email": "a b@example.org"}, {"email": "a@b..c"},
                       {"email": "a"*250+"@example.com"}, {"postal_code": "123"},
                       {"district": "d"*110, "address_line2": "x"*15}, {"city": " "}, {"unknown": "x"}):
            client = self.scripted()
            with self.assertRaisesRegex(SandboxOrderError, "order_quote_invalid"):
                client.create(QUOTE, {**ADDRESS, **fields})
            self.assertEqual(self.calls, [])
        for fields in ({"phone_number": "+14155550123"}, {"postal_code": "000000"}, {"state": "CA"}):
            with self.assertRaisesRegex(SandboxOrderError, "order_quote_invalid"):
                self.scripted().create({**QUOTE,"destination":{"country":"HK"}}, {**hk, **fields})
        legacy = {k:v for k,v in ADDRESS.items() if k != "phone_number"}
        with self.assertRaisesRegex(SandboxOrderError, "order_quote_invalid"):
            self.scripted().create(QUOTE, legacy)
        action = {"type": "redirect_to_url", "url": "https://test.adyen.link/PLtest",
                  "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()}
        client = self.scripted((200, TOKEN), (200, {**ORDER, "delivery_address": legacy, "payment": {"next_action": action}}))
        old_receipt = client.read(QUOTE, legacy, ORDER_ID)
        self.assertEqual(old_receipt["order_id"], ORDER_ID)
        self.assertNotIn("payment", old_receipt)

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
        for outage in ((503, {}), TimeoutError()):
            client = self.scripted((200, TOKEN), (409, conflict), outage)
            self.assertEqual(client.create(QUOTE, ADDRESS), {
                "order_id": ORDER_ID, "quote_id": QUOTE_ID, "payment_issue": "order_lookup_pending"})
            self.assertEqual([r.get_method() for r in self.calls], ["POST", "POST", "GET"])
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
        for path in ("/v1/orders/" + ORDER_ID, "/v1/quotes/" + QUOTE_ID, "/v1/orders/ABCDEFG", "/v1/orders/AB2C3DX"):
            relay(Request(UAT_ORIGIN + path, method="GET"), timeout=5, max_bytes=128)
            self.assertEqual(calls[-1].full_url, ORDER_RELAY_REVISION + path)
            self.assertEqual(audiences[-1], UAT_RELAY)
            self.assertEqual(calls[-1].get_method(), "GET")
        for path in ("/v1/orders/" + ORDER_ID + "?", "/v1/orders/x", "/v1/quotes/ABCDEFG", "/v1/orders", "/v1/orders/%20"):
            with self.assertRaises(ProbeError):
                relay(Request(UAT_ORIGIN + path, method="GET"), timeout=5, max_bytes=128)
