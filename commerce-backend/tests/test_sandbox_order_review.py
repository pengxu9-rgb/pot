import base64
import copy
import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, call
from pokemon_index.commerce_loop import CommerceError, _time
from pokemon_index.bns_sandbox_order import SandboxOrderError, compact_review
from pokemon_index.sandbox_order_review import SandboxOrderReviews, synthetic_address

KEY = "a1" * 32
BUYER = "a" * 64
DESTINATION = {"country": "US", "state": "CA"}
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

    def test_unbound_recovery_checks_provider_before_replaying_even_when_quote_is_fresh(self):
        self.client.confirm_ordered_quote.side_effect = SandboxOrderError("order_read_unavailable")
        with self.assertRaises(CommerceError):
            self.reviews.run(self.loop, BUYER, dict(self.request, retry=True, recover_only=True), lookup=False)
        self.client.confirm_ordered_quote.assert_called_once()
        self.client.create.assert_not_called()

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


    def test_invited_recipient_is_buyer_bound_and_stable_across_instances(self):
        enabled = {"POT_BNS_INVITED_SANDBOX_ORDERS": "true"}
        profile = {"phone": "+85223456789", "mail_domain": "test-inbox.synthetic-fixtures.dev"}
        enabled["POT_BNS_INVITED_HK_FIXTURES"] = json.dumps({"active": profile})
        for destination in [DESTINATION, {"country": "HK"}]:
            with self.subTest(destination=destination):
                issued = {}
                for owner in (BUYER, "b" * 64):
                    result = copy.deepcopy(self.result)
                    result["quote"]["buyship"]["destination"] = destination
                    reviews = SandboxOrderReviews(self.client, KEY, recipient_env=enabled)
                    reviews.issue(owner, result, _time(QUOTE["expires_at"]))
                    issued[owner] = result
                    fresh = SandboxOrderReviews(self.client, KEY, recipient_env=enabled)
                    review = result["sandbox_order_review"]
                    receipt = fresh.run(self.loop, owner, {"review": review, "confirmed": True}, lookup=False)
                    address = result["sandbox_order_recipient"]
                    expected_domain = profile["mail_domain"] if destination["country"] == "HK" else "example.invalid"
                    self.assertTrue(address["email"].endswith("@" + expected_domain))
                    self.assertEqual(self.client.create.call_args.args[1], address)
                    fresh.run(self.loop, owner, {"review": review, **receipt}, lookup=True)
                    self.assertEqual(self.client.read.call_args.args[1], address)
                a, b = (result["sandbox_order_recipient"] for result in issued.values())
                self.assertNotEqual(a["email"], b["email"])
                self.assertNotEqual(a["address_line1"], b["address_line1"])
                with self.assertRaises(CommerceError):
                    fresh.run(self.loop, BUYER, {"review": issued["b" * 64]["sandbox_order_review"],
                                                "confirmed": True}, lookup=False)

    def test_invited_recipients_reject_custom_contacts_and_missing_owner(self):
        enabled = {"POT_BNS_INVITED_SANDBOX_ORDERS": "true"}
        for key in ("POT_BNS_TEST_RECIPIENT_EMAIL", "POT_BNS_TEST_RECIPIENT_OWNER",
                    "POT_BNS_TEST_PHONE_US", "POT_BNS_TEST_PHONE_HK"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                SandboxOrderReviews(self.client, KEY, recipient_env={**enabled, key: "private"})
        reviews = SandboxOrderReviews(self.client, KEY, recipient_env=enabled)
        for owner in [None, "", "not-a-principal"]:
            result = {k: v for k, v in self.result.items() if not k.startswith("sandbox_order_")}
            reviews.issue(owner, result, _time(QUOTE["expires_at"]))
            self.assertNotIn("sandbox_order_recipient", result)

    def test_new_invited_hk_grants_require_configured_test_contact(self):
        for raw in (None, "not JSON", "{}", '{"active":null}',
                    json.dumps({"active":{"mail_domain":"user.example.invalid","phone":"+85223456789"}}),
                    json.dumps({"active":{"mail_domain":"test-inbox.synthetic-fixtures.dev","phone":"+85255550000"}})):
            env = {"POT_BNS_INVITED_SANDBOX_ORDERS": "true"}
            if raw is not None:
                env["POT_BNS_INVITED_HK_FIXTURES"] = raw
            reviews = SandboxOrderReviews(self.client, KEY, recipient_env=env)
            result = copy.deepcopy(self.result)  # Includes a grant from an earlier successful issue.
            result["quote"]["buyship"]["destination"] = {"country":"HK"}
            reviews.issue(BUYER, result, _time(QUOTE["expires_at"]))
            self.assertNotIn("sandbox_order_review", result)
            self.assertNotIn("sandbox_order_recipient", result)
            self.assertIn("quote", result)
        with self.assertRaises(ValueError):
            SandboxOrderReviews(self.client, KEY, recipient_env={"POT_BNS_INVITED_HK_FIXTURES":"{}"})

    def test_retired_and_preconfiguration_invited_hk_grants_are_recovery_only(self):
        profile = {"phone":"+85223456789","mail_domain":"test-inbox.synthetic-fixtures.dev"}
        env = {"POT_BNS_INVITED_SANDBOX_ORDERS": "true"}
        for original in (None, profile):
            with self.subTest(legacy=original is None):
                issuer = SandboxOrderReviews(self.client, KEY, recipient_env=env)
                result = copy.deepcopy(self.result)
                result["quote"]["buyship"]["destination"] = {"country":"HK"}
                # Reproduce the former issuer for a pre-migration bind, including the reserved fixture.
                issuer.hk_active = (original["mail_domain"], original["phone"]) if original else ("example.invalid","+85255550000")
                issuer.issue(BUYER, result, _time(QUOTE["expires_at"]))
                review = result["sandbox_order_review"]
                stale = {"review":review,"confirmed":True}
                recipient = result["sandbox_order_recipient"]
                changed = SandboxOrderReviews(self.client, KEY, recipient_env={
                    **env,"POT_BNS_INVITED_HK_FIXTURES":json.dumps({"active":None,"retired":[profile]})})
                self.client.reset_mock()
                with self.assertRaises(CommerceError):
                    changed.run(self.loop, BUYER, stale, lookup=False)
                self.client.confirm_ordered_quote.side_effect = SandboxOrderError("order_read_unavailable")
                with self.assertRaises(CommerceError):
                    changed.run(self.loop, BUYER, dict(stale,retry=True), lookup=False)
                self.client.create.assert_not_called()
                self.client.confirm_ordered_quote.side_effect = None
                receipt = changed.run(self.loop, BUYER, dict(stale,retry=True), lookup=False)
                self.assertEqual(self.client.create.call_args.args[1], recipient)
                changed.run(self.loop, BUYER, {"review":review, **receipt}, lookup=True)
                self.assertEqual(self.client.read.call_args.args[1], recipient)

    def test_displayed_recipient_is_the_only_address_submitted(self):
        contact = {"POT_BNS_TEST_RECIPIENT_OWNER": BUYER, "POT_BNS_TEST_RECIPIENT_EMAIL":"uat@example.invalid"}
        reviews = SandboxOrderReviews(self.client, KEY, recipient_env=contact)
        reviews.issue(BUYER, self.result, _time(QUOTE["expires_at"]))
        address = self.result["sandbox_order_recipient"]
        self.assertEqual((address["email"],address["phone_number"], address["postal_code"]),
                         ("uat@example.invalid","+14155550123","90001"))
        token = self.result["sandbox_order_review"]
        raw = base64.urlsafe_b64decode(token.split(".")[0]+"===")
        for field in ("email","postal_code","phone_number","address_line1"):
            self.assertNotIn(address[field].encode(),raw)
        request = {"review": token, "confirmed": True}
        reviews.run(self.loop,BUYER,request,lookup=False)
        self.assertEqual(self.client.create.call_args.args[1], address)
        changed = SandboxOrderReviews(self.client, KEY, recipient_env={**contact,"POT_BNS_TEST_RECIPIENT_EMAIL":"replacement@example.invalid"})
        with self.assertRaises(CommerceError):
            changed.run(self.loop, BUYER, {**request,"retry":True},lookup=False)
        self.assertEqual(self.client.create.call_count,1)

    def test_private_contact_requires_the_configured_buyer_and_valid_market_phone(self):
        self.result["quote"]["buyship"]["destination"] = {"country":"HK"}
        for owner,env in (
            ("b"*64,{"POT_BNS_TEST_RECIPIENT_OWNER":BUYER,"POT_BNS_TEST_PHONE_HK":"+85223456789"}),
            (BUYER,{"POT_BNS_TEST_PHONE_HK":"+85223456789"}),
            (BUYER,{"POT_BNS_TEST_RECIPIENT_OWNER":"bad","POT_BNS_TEST_PHONE_HK":"+85223456789"}),
            (BUYER,{"POT_BNS_TEST_RECIPIENT_OWNER":BUYER,"POT_BNS_TEST_PHONE_HK":"+14155550123"}),
            (BUYER,{})):
            with self.subTest(owner=owner,keys=env.keys()):
                result={k:v for k,v in self.result.items() if k not in {"sandbox_order_review","sandbox_order_recipient"}}
                SandboxOrderReviews(self.client,KEY,recipient_env=env).issue(owner,result,_time(QUOTE["expires_at"]))
                self.assertNotIn("sandbox_order_review",result)
                self.assertNotIn("sandbox_order_recipient",result)
                self.assertIn("quote",result)
        reviews=SandboxOrderReviews(self.client,KEY,recipient_env={"POT_BNS_TEST_RECIPIENT_OWNER":BUYER,
            "POT_BNS_TEST_PHONE_HK":"+85223456789"})
        reviews.issue(BUYER,self.result,_time(QUOTE["expires_at"]))
        address=self.result["sandbox_order_recipient"]
        self.assertEqual((address["postal_code"],address["country"],address["phone_number"]),("000","HK","+85223456789"))
        with self.assertRaises(CommerceError):
            reviews.run(self.loop,"b"*64,{"review": self.result["sandbox_order_review"], "confirmed":True},lookup=False)
        self.client.create.assert_not_called()

    def test_only_a_committed_retryable_error_authorizes_same_order_replay(self):
        self.client.create.return_value={"order_id":"order-1","quote_id":QUOTE["quote_id"],"payment_issue":"payment_unavailable"}
        receipt=self.reviews.run(self.loop,BUYER,self.request,lookup=False)
        retry={**self.request,"order_id":receipt["order_id"],"payment_retry_proof":receipt["payment_retry_proof"]}
        self.assertNotEqual(receipt["payment_retry_proof"],receipt["receipt_proof"])
        self.loop.now=lambda:"2026-11-30T10:20:00Z"
        for invalid in ({**retry,"order_id":"other"}, {**retry,"payment_retry_proof":receipt["receipt_proof"]},
                        {**retry,"confirmed":False}, {**retry,"retry":True}):
            with self.assertRaises(CommerceError):
                self.reviews.run(self.loop,BUYER,invalid,lookup=False)
        self.assertEqual(self.client.create.call_count,1)
        self.client.create.return_value={"order_id":"order-1","quote_id":QUOTE["quote_id"],"payment_issue":"payment_refused"}
        refused=self.reviews.run(self.loop,BUYER,retry,lookup=False)
        self.assertNotIn("payment_retry_proof",refused)
        self.assertEqual(self.client.create.call_args_list,[call(compact_review(QUOTE),self.result["sandbox_order_recipient"])]*2)
        self.client.confirm_ordered_quote.assert_not_called()
        self.client.create.return_value={"order_id":"other"}
        with self.assertRaisesRegex(CommerceError,"could not be completed"):
            self.reviews.run(self.loop,BUYER,retry,lookup=False)

    def test_pre_checkout_review_remains_read_only_for_its_existing_receipt(self):
        body=base64.urlsafe_b64encode(json.dumps(["mercari",QUOTE["expires_at"],compact_review(QUOTE)]).encode()).rstrip(b"=").decode()
        sig=self.reviews._signature(BUYER,body)
        review=body+"."+sig
        with self.assertRaises(CommerceError):
            self.reviews.run(self.loop,BUYER,{"review":review,"confirmed":True},lookup=False)
        self.client.create.assert_not_called()
        read={"review":review,"order_id":"order-1","receipt_proof":self.reviews.receipt_proof(sig,"order-1")}
        self.reviews.run(self.loop,BUYER,read,lookup=True)
        old=self.client.read.call_args.args[1]
        self.assertEqual(old["postal_code"],"00000")
        self.assertNotIn("phone_number",old)

    def test_refused_order_refresh_is_status_only_until_the_provider_status_advances(self):
        self.client.create.return_value={"order_id":"order-1","quote_id":QUOTE["quote_id"],"payment_issue":"payment_refused"}
        receipt=self.reviews.run(self.loop,BUYER,self.request,lookup=False)
        lookup={"review":self.request["review"],"order_id":receipt["order_id"],"receipt_proof":receipt["receipt_proof"]}
        self.client.read.return_value={"order_id":"order-1","status":"CREATED","payment":{"next_action":{}}}
        current=self.reviews.run(self.loop,BUYER,lookup,lookup=True)
        self.assertEqual(current["payment_issue"],"payment_refused")
        self.assertNotIn("payment_retry_proof",current)
        self.assertNotIn("payment",current)
        self.client.read.return_value={"order_id":"order-1","status":"CLOSED"}
        closed=self.reviews.run(self.loop,BUYER,lookup,lookup=True)
        self.assertEqual(closed["status"],"CLOSED")
        self.assertNotIn("payment_issue",closed)
