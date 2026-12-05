"""Selected URL previews use injected wire responses, never a provider or DB."""
import copy
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Event
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from pokemon_index import bns_url_preview as preview
from pokemon_index.bns_errors import BNSRefusal, refusal
from pokemon_index.commerce_loop import CommerceError, CommerceLoop

CARD = "ja:SV2A:173/165:holo"
BASE = "https://bns.partner.example.com"
SECRET = "offline-private-bns-secret"
TOKEN = "offline-private-access-token"
GRADE_OPTION_CONFLICTS = ({"PSA": "9 Mint"}, {"grade": "9 Mint"}, {"grade": "PSA:9"},
    {"grade": "PSA-9"}, {"grade": "PSA (9)"}, {"PSA": "Mint9"}, {"PSA grade": "9(Mint)"},
    {"鑑定評価": "9.5 NM-MT"}, {"PSA": "9.0 Mint"}, {"grade": "ＰＳＡ:９"},
    {"grade": "PSA_9"}, {"grade": "PSA/9"}, {"condition": "PSA grade 9"},
    {"PSA grade9": "holder"}, {"condition": "PSA grading9"}, {"PSA grading": "9 Mint"},
    {"grade PSA": "9 Mint"}, {"PSA cert": "PSA 9"}, {"grade": "9 Mint cert12345678"},
    {"PSA": "cert 12345678 Mint9"}, {"grade": "PSA 9 cert 12345678"},
    {"grade": "PSA 10 cert12345678 grade9"}, {"PSA grade": "10 cert12345678 PSA9"},
    {"PSA": "cert12345678 174 / 165"}, {"grade": "174/165 cert12345678 PSA10"})
CERT_OPTION_METADATA = ({"grade": "PSA 10 cert 12345678"}, {"PSA": "cert 12345678"},
    {"PSA grade": "10 Mint cert12345678"}, {"grade": "PSA 10, certificate 12345678"},
    {"PSA": "certificate no. 12345678"}, {"grade": "10 Mint, cert number:12345678"},
    {"PSA grade": "10 Mint certificate ID:12345678"}, {"PSA": "cert12345678"},
    {"grade": "cert9 PSA10"}, {"PSA": "cert-12345678"}, {"PSA": "cert １２３４５６７８"})


class Producer:
    def __init__(self, row):
        self.row, self.calls = row, []

    def search(self, source, query, limit=3):
        self.calls.append(("search", source))
        return {"status": "ok", "listings": [copy.deepcopy(self.row)]}

    def detail(self, url):
        self.calls.append(("detail", url))
        return copy.deepcopy(self.row)


class URLPreviewTests(unittest.TestCase):
    def setUp(self):
        for target in ("socket.create_connection", "socket.socket.connect", "socket.getaddrinfo"):
            guard = patch(target, side_effect=AssertionError("offline only: external I/O forbidden"))
            guard.start(); self.addCleanup(guard.stop)
        self.instant = datetime.now(timezone.utc).replace(microsecond=0)
        self.row = {"source": "mercari", "native_id": "m1001", "url": "https://jp.mercari.com/item/m1001",
            "title": "Pikachu 173/165 PSA 10", "price_minor": 12000, "currency": "JPY",
            "availability": "unknown", "status": "unknown", "grade_company": "PSA", "grade_value": "10",
            "scope": "listing", "observed_at": self.instant.isoformat(), "evidence_ref": "offline:public-pdp"}
        self.offer = CommerceLoop(object())._offer(self.row, "mercari", self.instant)
        self.fixture = json.loads((Path(__file__).parents[1] / "examples/buyship_partner_preview.json").read_text())
        r, q = self.fixture["resolve"], self.fixture["quote"]
        r["url"], r["product"]["name"] = self.row["url"], self.row["title"]
        r["merchant"]["domain"] = "jp.mercari.com"
        r["variants"][0]["price"] = {"currency": "JPY", "subunit_amount": 12000}
        q["expires_at"] = (self.instant + timedelta(minutes=15)).isoformat()
        q["items"][0]["name"] = self.row["title"]
        self.wire, self.workers = [], []
        self.fail_stage, self.fail_body, self.fail_status = None, None, 422

    def env(self):
        return {"BNS_PARTNER_BASE_URL": BASE, "BNS_PARTNER_CLIENT_ID": "offline-client-id",
                "BNS_PARTNER_CLIENT_SECRET": SECRET}

    def payload(self, **changes):
        return {"schema": preview.REQUEST_SCHEMA, "card_id": CARD, "offer": copy.deepcopy(self.offer),
            "destination": {"country": "HK"}, "variant": None, "deadline": time.monotonic() + 18} | changes

    def transport(self, request, **bounds):
        path = request.full_url.removeprefix(BASE)
        self.wire.append({"path": path, "body": request.data.decode(), "bounds": bounds})
        stage = "oauth" if path.endswith("/token") else "resolve" if path.endswith("/resolve") else "quote"
        if stage == self.fail_stage:
            return {"status": self.fail_status, "body": self.fail_body}
        value = {"access_token": TOKEN, "expires_in": 3600} if stage == "oauth" else self.fixture[stage]
        return {"status": 200, "body": copy.deepcopy(value)}

    def quote(self, **changes):
        return preview._preview(self.payload(**changes), env=self.env(), transport=self.transport)

    def runner(self, args, **kwargs):
        self.workers.append((args, kwargs))
        try:
            quote = preview._preview(json.loads(kwargs["input"]), env=kwargs["env"], transport=self.transport)
            value = {"schema": preview.RESULT_SCHEMA, "quote": quote}
        except BNSRefusal as exc:
            value = {"schema": preview.RESULT_SCHEMA, "refusal": exc.result}
        return SimpleNamespace(returncode=0, stdout=json.dumps(value), stderr=SECRET)

    def forwarder(self, **kwargs):
        return preview.URLBuyShipForwarder(BASE, "offline-client-id", SECRET, live_authorized=True,
                                           runner=kwargs.pop("runner", self.runner), **kwargs)

    def loop(self, provider=None):
        self.producer = Producer(self.row)
        return CommerceLoop(self.producer, forwarders={"buyship": provider or self.forwarder()})

    def select(self, loop, owner="owner-a"):
        o = loop.research(owner, {"card_id": CARD, "query": "Pikachu 173/165", "platforms": ["mercari"]})["offers"][0]
        return loop.select(owner, {"card_id": CARD, "offer_id": o["offer_id"], "expected_observed_at": o["observed_at"],
                                   "expected_price_minor": o["price_minor"], "currency": o["currency"]})

    def handoff(self, loop, selected, owner="owner-a", **changes):
        return loop.handoff(owner, {"selection_id": selected["selection_id"], "forwarder": "buyship",
                                   "destination": {"country": "HK"}} | changes)

    def multiple_variants(self):
        first = copy.deepcopy(self.fixture["resolve"]["variants"][0])
        second = copy.deepcopy(first); second["variant_key"] = "another-variant"; second["options"] = {"size": "L"}
        self.fixture["resolve"]["variants"] = [first, second]
        return first, second

    def test_fresh_unknown_stock_url_quotes_without_database_or_identity_promotion(self):
        loop = self.loop(); result = self.handoff(loop, self.select(loop))
        self.assertEqual(result["status"], "quote_ready_for_review")
        self.assertEqual(len(self.wire), 3)
        self.assertEqual([v["path"] for v in self.wire], list(preview.BNS_PATHS))
        self.assertEqual(json.loads(self.wire[1]["body"]), {"url": self.row["url"]})
        sent_quote = json.loads(self.wire[2]["body"])
        self.assertEqual(len(sent_quote["items"]), 1); self.assertEqual(sent_quote["items"][0]["quantity"], 1)
        self.assertNotIn("delivery_address", sent_quote)
        quote = result["quote"]
        self.assertNotIn("unit_id", quote)
        self.assertEqual(quote["listing"]["identity_status"], "unverified_candidate")
        self.assertFalse(quote["listing"]["grade"]["certificate_verified"])
        self.assertEqual(quote["buyship"]["resolved_availability"], "in_stock")
        self.assertEqual(result["offer"]["availability"], "unknown")
        self.assertFalse(result["purchasable"]); self.assertFalse(result["order_created"])
        self.assertIsNone(result["purchase_action"])
        self.assertNotIn(SECRET, json.dumps(result)); self.assertNotIn(TOKEN, json.dumps(result))
        self.assertFalse(any("database" in kwargs["input"] for _, kwargs in self.workers))

    def test_enriched_grade_review_and_forged_verification_stop_before_provider(self):
        cases = ({"review_required": True, "review_reasons": ["conflicting_grade_claims"]},
                 {"certificate_verified": True}, {"kind": "unknown", "company": None, "value": None},
                 {"special_label": "black_label"}, {"review_reasons": ["not_a_supported_reason"]})
        for fields in cases:
            with self.subTest(fields=fields):
                offer = copy.deepcopy(self.offer)
                offer["grade"].update(fields)
                with self.assertRaises(BNSRefusal):
                    self.quote(offer=offer)
                self.assertEqual(self.wire, [])

    def test_legacy_grade_preview_remains_compatible_without_authentication(self):
        offer = copy.deepcopy(self.offer)
        offer["grade"] = {key: offer["grade"][key] for key in ("company", "value", "certificate_verified")}
        quote = self.quote(offer=offer)
        self.assertFalse(quote["listing"]["grade"]["certificate_verified"])

    def test_quote_retains_and_binds_complete_selected_grade_and_certificate_evidence(self):
        offer = copy.deepcopy(self.offer)
        offer.update(seller_condition="PSA10", source_status_text="Listed", listing_quantity=1,
                     certificate_number_claim="seller-claim-123", certificate={"number_claim":"seller-claim-123",
                     "status":"not_checked", "physical_authenticity":"not_verified"})
        quote = self.quote(offer=offer)
        for field in preview.LISTING_FIELDS:
            self.assertEqual(quote["listing"][field], offer[field])
        quote["listing"]["certificate"]["physical_authenticity"] = "verified"
        with self.assertRaises(BNSRefusal) as error:
            preview.validate_quote(quote, CARD, offer, {"country":"HK"})
        self.assertEqual(error.exception.code, "quote_binding_invalid")

    def test_forged_physical_certificate_verification_stops_before_provider(self):
        offer = copy.deepcopy(self.offer)
        offer["certificate"]["physical_authenticity"] = "verified"
        with self.assertRaises(BNSRefusal):
            self.quote(offer=offer)
        self.assertEqual(self.wire, [])

    @unittest.skipUnless(os.environ.get("POT_FRONTEND_CONTRACT_ROOT"), "explicit frontend checkout required for cross-DTO regression")
    def test_real_frontend_semantic_binding_accepts_backend_quote_and_rejects_dropped_listing_status(self):
        offer = copy.deepcopy(self.offer)
        # This boundary consumes a retained public offer, which research assigns
        # an ID before frontend validation; _offer alone has not retained it yet.
        offer["offer_id"] = "offline-cross-dto-offer"
        offer.update(availability="available", listing_status="on_sale", seller_condition="PSA10",
                     source_status_text="Listed", listing_quantity=1)
        quote = self.quote(offer=offer)
        script = """
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {handoffMatches}=require(path.join(process.argv[1],'creator/src/lib/pokemon/bnsChatState.cjs'));
const p=JSON.parse(fs.readFileSync(0,'utf8'));
const result={schema:'pokemon.agent-commerce.v1',mode:'on_demand_research',status:'quote_ready_for_review',
quote:p.quote,offer:p.offer,checked_at:p.quote.buyship.quoted_at,product_url:p.offer.url,forwarder:{id:'buyship',label:'Buy & Ship'},
purchasable:false,purchase_action:null,order_created:false,message:'Offline fixture quote only.'};
const now=Date.parse(p.quote.buyship.quoted_at),expires=new Date(now+600000).toISOString();
assert.equal(handoffMatches(result,p.offer,p.card,'buyship',{country:'HK'},undefined,expires,now),true);
delete result.quote.listing.listing_status;
assert.equal(handoffMatches(result,p.offer,p.card,'buyship',{country:'HK'},undefined,expires,now),false);
"""
        completed = subprocess.run(["node","-e",script,os.environ["POT_FRONTEND_CONTRACT_ROOT"]],
            input=json.dumps({"offer":offer,"quote":quote,"card":CARD}), text=True,
            capture_output=True, timeout=10, check=False)
        self.assertEqual(completed.returncode,0,completed.stderr)

    def test_resolve_price_change_is_explicit_and_source_ask_is_preserved(self):
        self.fixture["resolve"]["variants"][0]["price"]["subunit_amount"] = 13000
        quote = self.quote()
        self.assertEqual(quote["listing"]["ask"]["subunit_amount"], 12000)
        self.assertEqual(quote["buyship"]["resolve_price"]["subunit_amount"], 13000)
        self.assertTrue(quote["buyship"]["resolve_price_differs_from_observation"])

    def test_unknown_source_price_can_be_resolved_without_making_up_a_source_ask(self):
        self.offer["price_minor"] = self.offer["currency"] = None
        quote = self.quote()
        self.assertIsNone(quote["listing"]["ask"])
        self.assertFalse(quote["buyship"]["resolve_price_differs_from_observation"])

    def test_multiple_variants_need_explicit_owner_bound_selection_and_fresh_resolve(self):
        first, _ = self.multiple_variants()
        loop = self.loop(); selected = self.select(loop)
        first_result = self.handoff(loop, selected)
        self.assertEqual(first_result["status"], "variant_selection_required")
        self.assertIsNone(first_result["quote"]); self.assertEqual(len(self.wire), 2)
        self.wire.clear()
        result = self.handoff(loop, selected, variant_key=first["variant_key"])
        self.assertEqual(result["status"], "quote_ready_for_review")
        self.assertEqual([v["path"] for v in self.wire], list(preview.BNS_PATHS))
        self.assertEqual(result["quote"]["buyship"]["variant_options"], first["options"])

    def test_browser_cannot_supply_unoffered_variant_or_change_destination(self):
        first, _ = self.multiple_variants(); loop = self.loop(); selected = self.select(loop)
        for changes in ({"variant_key": first["variant_key"]}, {"product_url": self.row["url"]},
                        {"reference_id": "arbitrary"}, {"price": 1}):
            with self.subTest(changes=changes), self.assertRaises(CommerceError): self.handoff(loop, selected, **changes)
        self.assertEqual(self.wire, [])
        self.handoff(loop, selected)
        self.wire.clear(); calls = len(self.producer.calls)
        for changes in ({"variant_key": "not-offered"}, {"variant_key": first["variant_key"], "destination": {"country": "US", "state": "CA"}}):
            with self.subTest(changes=changes), self.assertRaises(CommerceError): self.handoff(loop, selected, **changes)
        self.assertEqual(self.wire, []); self.assertEqual(len(self.producer.calls), calls)
        with self.assertRaises(CommerceError): self.handoff(loop, selected, owner="other-owner", variant_key=first["variant_key"])
        self.assertEqual(self.wire, [])

    def test_changed_variant_price_options_or_stock_requires_new_choice_before_quote(self):
        for field in ("price", "options", "availability"):
            with self.subTest(field=field):
                self.wire.clear(); self.fixture["resolve"]["variants"] = [self.fixture["resolve"]["variants"][0]]
                first, _ = self.multiple_variants(); loop = self.loop(); selected = self.select(loop)
                self.handoff(loop, selected); self.wire.clear()
                v = self.fixture["resolve"]["variants"][0]
                if field == "price": v[field] = {"currency": "JPY", "subunit_amount": v[field]["subunit_amount"] + 1}
                elif field == "options": v[field] = {"size": "changed"}
                else: v[field] = "out_of_stock"
                result = self.handoff(loop, selected, variant_key=first["variant_key"])
                self.assertEqual(result["quote_status"], "variant_changed")
                self.assertIsNone(result["quote"]); self.assertEqual(len(self.wire), 2)

    def test_refusal_codes_and_safe_reasons_reach_chat_without_raw_provider_text(self):
        cases = [("resolve", 422, "product_not_eligible", ["MERCHANT_NOT_SUPPORTED"], False, {}),
            ("quote", 422, "currency_unsupported", ["CURRENCY_UNSUPPORTED"], False, {"supported_currencies": ["HKD", "USD"]}),
            ("quote", 424, "merchant_unreachable", [], True, {}),
            ("quote", 400, "invalid_request", [], False, {"field_errors": [{"field": "destination.state", "message": SECRET}]}),
            ("quote", 422, "quote_limit_exceeded", ["VALUE_EXCEEDS_CEILING"], False, {}),
            ("quote", 422, "destination_unsupported", ["DESTINATION_UNSUPPORTED"], False, {}),
            ("quote", 422, "product_not_quotable", [], False, {})]
        for stage, status, code, reasons, retryable, details in cases:
            with self.subTest(code=code):
                self.wire.clear(); self.fail_stage, self.fail_status = stage, status
                self.fail_body = {"error": {"code": code, "message": SECRET, "reason_codes": reasons,
                                           "retryable": retryable, "details": details}}
                loop = self.loop(); result = self.handoff(loop, self.select(loop))
                self.assertEqual(result["provider_result"]["code"], code)
                self.assertEqual(result["provider_result"]["reason_codes"], reasons)
                self.assertEqual(result["provider_result"]["retryable"], retryable)
                self.assertNotIn(SECRET, json.dumps(result)); self.assertIsNone(result["quote"])
                self.assertEqual(len(self.wire), 2 if stage == "resolve" else 3)

    def test_wrong_resolved_url_card_number_or_grade_stops_before_quote(self):
        for field, value in (("url", "https://jp.mercari.com/item/m9999"), ("name", "Pikachu 174/165 PSA 10"),
                             ("name", "Pikachu 173/165 PSA 9")):
            with self.subTest(field=field, value=value):
                original = copy.deepcopy(self.fixture["resolve"]); self.wire.clear()
                if field == "url": self.fixture["resolve"][field] = value
                else: self.fixture["resolve"]["product"][field] = value
                with self.assertRaises(BNSRefusal) as raised: self.quote()
                self.assertEqual(raised.exception.code, "product_mismatch"); self.assertEqual(len(self.wire), 2)
                self.fixture["resolve"] = original

    def test_unicode_collector_conflicts_in_resolve_and_quote_names_are_rejected(self):
        wrong_numbers = ("１７４／１６５", "174／165", "１７４/１６５", "17４/1６5",
                         "174 / 165", "174 /165", "174/ 165", "１７４　／ １６５")
        for stage in ("resolve", "quote"):
            for number in wrong_numbers:
                with self.subTest(stage=stage, number=number):
                    original = copy.deepcopy(self.fixture); self.wire.clear()
                    item = (self.fixture["resolve"]["product"] if stage == "resolve"
                            else self.fixture["quote"]["items"][0])
                    item["name"] = f"Pikachu {number} PSA 10"
                    with self.assertRaises(BNSRefusal) as raised: self.quote()
                    self.assertEqual(raised.exception.code, "product_mismatch")
                    self.assertEqual(len(self.wire), 2 if stage == "resolve" else 3)
                    self.fixture = original

    def test_explicit_grade_punctuation_and_decimal_scores_in_provider_names(self):
        for grade in ("PSA:9", "PSA-9", "PSA=9", "PSA (9)", "ＰＳＡ：９", "PSA_9", "PSA/9",
                      "PSA:9.0", "PSA:10.0", "ＰＳＡ：１０", "PSA (10)", "PSA grade 9",
                      "PSA grading9", "PSA grade 10.0", "ＰＳＡ grade９"):
            for stage in ("resolve", "quote"):
                with self.subTest(grade=grade, stage=stage):
                    original = copy.deepcopy(self.fixture); self.wire.clear()
                    item = (self.fixture["resolve"]["product"] if stage == "resolve"
                            else self.fixture["quote"]["items"][0])
                    item["name"] = f"Pikachu 173/165 {grade}"
                    if "9" in grade or "９" in grade:
                        with self.assertRaises(BNSRefusal) as raised: self.quote()
                        self.assertEqual(raised.exception.code, "product_mismatch")
                        self.assertEqual(len(self.wire), 2 if stage == "resolve" else 3)
                    else:
                        self.assertEqual(self.quote()["status"], "quote_ready_for_review")
                        self.assertEqual(len(self.wire), 3)
                    self.fixture = original

    def test_unicode_retained_source_and_catalog_numbers_are_normalized_independently(self):
        cases = [("Pikachu １７３／１６５ PSA 10", "catalog-context"),
                 ("Pikachu 173／165 PSA 10", "catalog-context"),
                 ("Pikachu PSA 10", "ja:SV2A:１７３／１６５:holo"),
                 ("Pikachu PSA 10", "ja:SV2A:173／165:holo"),
                 ("Pikachu １７３／１６５ PSA 10", CARD),
                 ("Pikachu １７３　／ １６５ PSA 10", "catalog-context"),
                 ("Pikachu PSA 10", "ja:SV2A:173 / 165:holo")]
        for title, card_id in cases:
            for number in ("173/165", "１７３／１６５", "173 / 165", "174/165", "１７４／１６５", "174 / 165"):
                for stage in ("resolve", "quote"):
                    with self.subTest(title=title, card_id=card_id, number=number, stage=stage):
                        original = copy.deepcopy(self.fixture); self.wire.clear()
                        item = (self.fixture["resolve"]["product"] if stage == "resolve"
                                else self.fixture["quote"]["items"][0])
                        item["name"] = f"Pikachu {number} PSA 10"
                        offer = self.offer | {"title": title}
                        if "174" in number or "１７４" in number:
                            with self.assertRaises(BNSRefusal) as raised: self.quote(offer=offer, card_id=card_id)
                            self.assertEqual(raised.exception.code, "product_mismatch")
                            self.assertEqual(len(self.wire), 2 if stage == "resolve" else 3)
                        else:
                            quote = self.quote(offer=offer, card_id=card_id)
                            self.assertEqual(quote["status"], "quote_ready_for_review")
                            self.assertEqual(len(self.wire), 3)
                            self.assertEqual(quote["listing"]["title"], title)
                        self.fixture = original

    def test_sole_variant_identity_conflicts_in_option_keys_values_and_split_grades_stop_before_quote(self):
        conflicts = ({"grade": "PSA 9"}, {"card": "Pikachu 174/165"}, {"PSA 9": "holder"},
                     {"174/165": "card"}, {"PSA": "9"}, {"PSA grade": "9"}, {"grade": "9"},
                     {"ＰＳＡ": "９"}, {"grade": "ＰＳＡ ９"}, {"collector": "１７４/１６５"},
                     {"１７４/１６５": "card"}, {"9": "PSA"}, {"card": "１７４ / １６５"}) + GRADE_OPTION_CONFLICTS
        for options in conflicts:
            with self.subTest(options=options):
                self.wire.clear()
                self.fixture["resolve"]["variants"][0]["options"] = options
                self.fixture["quote"]["items"][0]["variant_options"] = options
                with self.assertRaises(BNSRefusal) as raised: self.quote()
                self.assertEqual(raised.exception.code, "product_mismatch")
                self.assertEqual(len(self.wire), 2)

    def test_explicit_variant_identity_is_checked_only_after_owner_selects_a_choice(self):
        for options in ({"grade": "PSA 9"}, {"PSA": "９"}, {"card": "１７４/１６５"}) + GRADE_OPTION_CONFLICTS:
            for choose_conflict in (True, False):
                with self.subTest(options=options, choose_conflict=choose_conflict):
                    self.fixture["resolve"]["variants"] = [self.fixture["resolve"]["variants"][0]]
                    conflicting, compatible = self.multiple_variants()
                    conflicting["options"] = options
                    chosen = conflicting if choose_conflict else compatible
                    self.fixture["quote"]["items"][0].update(variant_key=chosen["variant_key"],
                                                              variant_options=chosen["options"])
                    loop = self.loop(); selected = self.select(loop); self.wire.clear()
                    choices = self.handoff(loop, selected)
                    self.assertEqual(choices["status"], "variant_selection_required")
                    self.assertEqual(len(self.wire), 2)
                    self.assertEqual(len(choices["provider_result"]["details"]["variants"]), 2)
                    self.wire.clear()
                    result = self.handoff(loop, selected, variant_key=chosen["variant_key"])
                    if choose_conflict:
                        self.assertEqual(result["quote_status"], "product_mismatch")
                        self.assertIsNone(result["quote"]); self.assertEqual(len(self.wire), 2)
                    else:
                        self.assertEqual(result["status"], "quote_ready_for_review")
                        self.assertEqual(result["quote"]["buyship"]["variant_options"], compatible["options"])
                        self.assertEqual(len(self.wire), 3)

    def test_compatible_or_absent_variant_identity_preserves_unverified_preview(self):
        cases = ({}, {"size": "9", "color": "red"}, {"grade": "PSA 10"}, {"PSA": "10"},
                 {"PSA grade": "１０"}, {"grade": "10"}, {"PSA 10": "PSA 10"},
                 {"grade": "PSA 10", "holder": "PSA 10"}, {"card": "Pikachu １７３/１６５"},
                 {"１７３/１６５": "card"}, {"１０": "ＰＳＡ"}, {"card": "173 / 165"},
                 {"PSA": "10 Mint"}, {"grade": "Mint10"}, {"PSA": "10.0 Mint"},
                 {"grade": "ＰＳＡ:１０"}, {"PSA (10)": "PSA (10)"}, {"size": "9 Mint"},
                 {"grade": "PSA-10"}, {"grade": "PSA_10"}, {"grade": "PSA/10"},
                 {"grade": "10.0"}, {"size": "9 Mint", "color": "style9", "style": "9"},
                 {"PSA cert": "12345678"}, {"PSA holder": "version9"}, {"PSA size": "9"},
                 {"PSA grading fee": "9"}, {"price for PSA": "9"}, {"PSA storage box": "9"},
                 {"PSA certificate": "9"}, {"PSA cert no": "12345678"},
                 {"condition": "PSA grade 10"}, {"PSA grade10": "holder"},
                 {"grade PSA": "10 Mint"}, {"PSA grading": "10.0 Mint"})
        for options in cases:
            with self.subTest(options=options):
                self.wire.clear()
                self.fixture["resolve"]["variants"][0]["options"] = options
                self.fixture["quote"]["items"][0]["variant_options"] = options
                quote = self.quote()
                self.assertEqual(quote["buyship"]["variant_options"], options)
                self.assertEqual(len(self.wire), 3)
                self.assertFalse(quote["purchasable"]); self.assertFalse(quote["order_created"])
                self.assertIsNone(quote["purchase_action"])
                self.assertEqual(quote["listing"]["identity_status"], "unverified_candidate")
                self.assertFalse(quote["evidence"]["certificate_verified"])
                self.assertFalse(quote["evidence"]["authenticity_verified"])

    def test_quote_option_tampering_cannot_override_compatible_resolve_variant(self):
        for options in ({"grade": "PSA 9"}, {"card": "１７４／１６５"}, {"PSA": "9"}):
            with self.subTest(options=options):
                self.wire.clear()
                self.fixture["quote"]["items"][0]["variant_options"] = options
                with self.assertRaises(BNSRefusal) as raised: self.quote()
                self.assertEqual(raised.exception.code, "quote_binding_invalid")
                self.assertEqual(len(self.wire), 3)

    def test_certificate_annotations_are_neutral_in_sole_explicit_and_parent_ipc_previews(self):
        original_variant = copy.deepcopy(self.fixture["resolve"]["variants"][0])
        for options in CERT_OPTION_METADATA:
            with self.subTest(options=options):
                variant = copy.deepcopy(original_variant); variant["options"] = options
                self.fixture["resolve"]["variants"] = [variant]
                self.fixture["quote"]["items"][0]["variant_options"] = options
                self.wire.clear()
                quote = self.quote()
                self.assertEqual(len(self.wire), 3)
                previews = [quote]
                for retained_variant in (None, variant):
                    runner = lambda *args, **kwargs: SimpleNamespace(returncode=0,
                        stdout=json.dumps({"schema": preview.RESULT_SCHEMA, "quote": quote}), stderr=SECRET)
                    previews.append(self.forwarder(runner=runner).preview_before(CARD, self.offer, {"country": "HK"},
                        deadline=time.monotonic() + 18, variant=retained_variant))
                first, _ = self.multiple_variants()
                loop = self.loop(); selected = self.select(loop); self.wire.clear()
                self.assertEqual(self.handoff(loop, selected)["status"], "variant_selection_required")
                self.assertEqual(len(self.wire), 2); self.wire.clear()
                result = self.handoff(loop, selected, variant_key=first["variant_key"])
                self.assertEqual(result["status"], "quote_ready_for_review")
                self.assertEqual(len(self.wire), 3); previews.append(result["quote"])
                for accepted in previews:
                    self.assertEqual(accepted["buyship"]["variant_options"], options)
                    self.assertFalse(accepted["purchasable"]); self.assertFalse(accepted["order_created"])
                    self.assertIsNone(accepted["purchase_action"])
                    self.assertEqual(accepted["evidence"]["identity_status"], "unverified_candidate")
                    self.assertFalse(accepted["evidence"]["certificate_verified"])
                    self.assertFalse(accepted["evidence"]["authenticity_verified"])

    def test_parent_rejects_rehashed_conflicting_variant_ipc_with_or_without_retained_variant(self):
        original = self.quote(); self.wire.clear()
        for options in ({"grade": "PSA 9"}, {"PSA": "９"}, {"card": "１７４/１６５"}) + GRADE_OPTION_CONFLICTS:
            for explicit in (False, True):
                with self.subTest(options=options, explicit=explicit):
                    quote = copy.deepcopy(original); quote["buyship"]["variant_options"] = options
                    quote["evidence"]["binding_sha256"] = preview._binding(quote)
                    variant = copy.deepcopy(self.fixture["resolve"]["variants"][0])
                    variant["options"] = options
                    calls = []
                    def forged_runner(*args, **kwargs):
                        calls.append(kwargs)
                        return SimpleNamespace(returncode=0, stdout=json.dumps({"schema": preview.RESULT_SCHEMA, "quote": quote}), stderr=SECRET)
                    with self.assertRaises(BNSRefusal) as raised:
                        self.forwarder(runner=forged_runner).preview_before(CARD, self.offer, {"country": "HK"},
                            deadline=time.monotonic() + 18, variant=variant if explicit else None)
                    self.assertEqual(raised.exception.code, "product_mismatch")
                    self.assertEqual(len(calls), 1)
                    self.assertEqual(self.wire, [])

    def test_sold_out_resolve_variant_never_quotes(self):
        self.fixture["resolve"]["variants"][0]["availability"] = "out_of_stock"
        with self.assertRaises(BNSRefusal) as raised: self.quote()
        self.assertEqual(raised.exception.code, "variant_unavailable"); self.assertEqual(len(self.wire), 2)

    def test_quote_binding_money_expiry_and_false_flags_are_validated(self):
        original = copy.deepcopy(self.fixture["quote"])
        mutations = [lambda q: q.update(destination={"country": "US", "state": "CA"}),
            lambda q: q.update(status="CLOSED"), lambda q: q.update(expires_at="2000-01-01T00:00:00Z"),
            lambda q: q["items"][0].update(reference_id="wrong"), lambda q: q["items"][0].update(variant_key="wrong"),
            lambda q: q["items"][0].update(quantity=2), lambda q: q["items"][0].update(variant_options={"size": "wrong"}),
            lambda q: q["totals"]["grand_total"].update(subunit_amount=1),
            lambda q: q["totals"]["items"].update(currency="USD")]
        for mutate in mutations:
            with self.subTest(mutation=mutate):
                self.fixture["quote"] = copy.deepcopy(original); mutate(self.fixture["quote"]); self.wire.clear()
                with self.assertRaises((BNSRefusal, ValueError)): self.quote()
                self.assertLessEqual(len(self.wire), 3)

    def test_supplier_fee_requires_matching_unit_and_total_and_reconciles(self):
        q = self.fixture["quote"]
        item = q["items"][0]
        totals = q["totals"]
        fee = {"currency": "HKD", "subunit_amount": 175}
        item["supplier_fee"] = fee.copy()
        totals["supplier_fee"] = fee.copy()
        totals["grand_total"]["subunit_amount"] += 175
        self.assertEqual(self.quote()["buyship"]["components"]["supplier_fee"], fee)
        item["supplier_fee"]["subunit_amount"] -= 1
        with self.assertRaises(BNSRefusal):
            self.quote()
        del item["supplier_fee"]
        with self.assertRaises(BNSRefusal):
            self.quote()
        item["supplier_fee"] = fee
        del totals["supplier_fee"]
        totals["grand_total"]["subunit_amount"] -= 175
        with self.assertRaises(BNSRefusal):
            self.quote()
        del item["supplier_fee"]
        self.assertNotIn("supplier_fee", self.quote()["buyship"]["components"])

    def test_parent_rejects_tampered_ipc_and_selection_mismatch_even_with_rehashed_quote(self):
        original = self.quote()
        mutations = [lambda q: q.update(card_id="different"), lambda q: q.update(purchasable=True),
            lambda q: q.update(order_created=True), lambda q: q.update(purchase_action={"order": True}),
            lambda q: q["listing"].update(url="https://jp.mercari.com/item/m9999"),
            lambda q: q["evidence"].update(certificate_verified=True),
            lambda q: q["buyship"].update(destination={"country": "US", "state": "CA"})]
        for mutate in mutations:
            with self.subTest(mutation=mutate):
                q = copy.deepcopy(original); mutate(q); q["evidence"]["binding_sha256"] = preview._binding(q)
                runner = lambda *a, **k: SimpleNamespace(returncode=0, stdout=json.dumps({"schema": preview.RESULT_SCHEMA, "quote": q}), stderr=SECRET)
                with self.assertRaises(BNSRefusal): self.forwarder(runner=runner).preview_before(CARD, self.offer, {"country": "HK"}, deadline=time.monotonic() + 18)
        bad = refusal("provider_unavailable"); bad["message"] = SECRET
        runner = lambda *a, **k: SimpleNamespace(returncode=0, stdout=json.dumps({"schema": preview.RESULT_SCHEMA, "refusal": bad}), stderr=SECRET)
        with self.assertRaises(BNSRefusal) as raised: self.forwarder(runner=runner).preview_before(CARD, self.offer, {"country": "HK"}, deadline=time.monotonic() + 18)
        self.assertNotIn(SECRET, str(raised.exception))

    def test_provider_credentials_or_token_in_variant_hints_are_suppressed(self):
        self.multiple_variants()
        for secret in (SECRET, TOKEN, "offline-client-id"):
            with self.subTest(secret=secret):
                self.fixture["resolve"]["variants"][0]["options"] = {"size": secret}
                with self.assertRaises(BNSRefusal) as raised: self.quote()
                self.assertNotIn(secret, json.dumps(raised.exception.result))

    def test_escaped_credentials_and_tokens_cannot_escape_in_provider_ids_or_nested_keys(self):
        secret = 'private"escaped\\secret'
        for field in ("quote_id", "reference_id"):
            with self.subTest(field=field):
                original = copy.deepcopy(self.fixture)
                if field == "quote_id": self.fixture["quote"][field] = secret
                else:
                    self.fixture["resolve"][field] = secret
                    self.fixture["quote"]["items"][0][field] = secret
                with self.assertRaises(BNSRefusal) as raised:
                    preview._preview(self.payload(), env=self.env() | {"BNS_PARTNER_CLIENT_SECRET": secret}, transport=self.transport)
                self.assertEqual(raised.exception.code, "invalid_provider_response")
                self.assertNotIn(secret, str(raised.exception.result))
                self.fixture = original
        for value in ({secret: "value"}, {"details": [secret]}, ["prefix" + secret]):
            with self.subTest(value=value), self.assertRaises(BNSRefusal): preview._no_secrets(value, [secret])
        self.fixture["quote"]["quote_id"] = TOKEN
        with self.assertRaises(BNSRefusal): self.quote()

    def test_foreign_owner_expired_or_changed_source_never_starts_provider(self):
        loop = self.loop(); selected = self.select(loop)
        with self.assertRaises(CommerceError): self.handoff(loop, selected, owner="another-owner")
        self.assertEqual(self.wire, [])
        self.row["price_minor"] += 1
        with self.assertRaises(CommerceError): self.handoff(loop, selected)
        self.assertEqual(self.wire, [])

    def test_unsafe_scope_destination_synthetic_stale_and_disabled_are_zero_request_failures(self):
        changes = [{"offer": self.offer | {"synthetic": True}}, {"offer": self.offer | {"scope": "product_summary"}},
            {"offer": self.offer | {"availability": "sold_out"}}, {"destination": {"country": "SG"}},
            {"destination": {"country": "US"}}, {"destination": {"country": "HK", "address": SECRET}},
            {"offer": self.offer | {"observed_at": "2000-01-01T00:00:00Z"}},
            {"deadline": time.monotonic() - 1}]
        for change in changes:
            with self.subTest(change=change), self.assertRaises((BNSRefusal, ValueError)): self.quote(**change)
        denied = preview.URLBuyShipForwarder(BASE, "offline-client-id", SECRET, runner=self.runner)
        with self.assertRaises(BNSRefusal): denied.preview_before(CARD, self.offer, {"country": "HK"}, deadline=time.monotonic() + 18)
        self.assertEqual(self.wire, []); self.assertEqual(self.workers, [])

    def test_worker_args_keep_credentials_server_side_and_deadlines_bounded(self):
        self.forwarder().preview_before(CARD, self.offer, {"country": "HK"}, deadline=time.monotonic() + 6)
        args, kwargs = self.workers[0]
        self.assertNotIn(SECRET, repr(args)); self.assertNotIn(SECRET, kwargs["input"])
        self.assertEqual(kwargs["env"]["BNS_PARTNER_CLIENT_SECRET"], SECRET)
        self.assertGreater(kwargs["timeout"], 0); self.assertLessEqual(kwargs["timeout"], 6)

    def test_deadline_cannot_start_a_late_worker_and_real_timeout_kills_and_reaps(self):
        calls = []
        def timeout(args, **kwargs):
            calls.append(kwargs)
            raise subprocess.TimeoutExpired(args, kwargs["timeout"], output=SECRET, stderr=SECRET)
        provider = self.forwarder(runner=timeout)
        for _ in range(2):
            with self.assertRaises(BNSRefusal) as raised: provider.preview_before(CARD, self.offer, {"country": "HK"}, deadline=time.monotonic() + 1)
            self.assertEqual(raised.exception.code, "provider_timeout")
        with self.assertRaises(BNSRefusal): provider.preview_before(CARD, self.offer, {"country": "HK"}, deadline=time.monotonic() - 1)
        self.assertEqual(len(calls), 2)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "pid"
            def local_runner(args, **kwargs):
                code = "import os,pathlib,sys,time;pathlib.Path(sys.argv[1]).write_text(str(os.getpid()));time.sleep(60)"
                return subprocess.run([sys.executable, "-c", code, str(path)], timeout=kwargs["timeout"], capture_output=True, text=True)
            with self.assertRaises(BNSRefusal): self.forwarder(runner=local_runner).preview_before(CARD, self.offer, {"country": "HK"}, deadline=time.monotonic() + .35)
            pid = int(path.read_text())
            with self.assertRaises(ProcessLookupError): os.kill(pid, 0)
            with self.assertRaises(ChildProcessError): os.waitpid(pid, os.WNOHANG)

    def test_service_url_mode_is_explicit_off_by_default_and_excludes_indexed_database(self):
        from pokemon_index import commerce_service
        server = Mock(); server.__enter__ = Mock(return_value=server); server.__exit__ = Mock(return_value=False); server.server_port = 8766
        env = self.env() | {"POKEMON_COMMERCE_TOKEN": "offline-session-token-long-enough"}
        with patch.dict(os.environ, env, clear=True), patch.object(commerce_service, "create_server", return_value=server) as create, patch("sys.argv", ["sidecar"]), redirect_stdout(io.StringIO()):
            commerce_service.main()
        self.assertEqual(create.call_args.args[0].forwarders, {})
        with patch.dict(os.environ, env, clear=True), patch.object(commerce_service, "create_server", return_value=server) as create, patch("sys.argv", ["sidecar", "--allow-live-buyship", "--buyship-url-preview"]), redirect_stdout(io.StringIO()):
            commerce_service.main()
        self.assertIsInstance(create.call_args.args[0].forwarders["buyship"], preview.URLBuyShipForwarder)
        for args in (["--buyship-url-preview"], ["--allow-live-buyship", "--buyship-url-preview", "--quote-db", "anything"], ["--fixture", "--buyship-url-preview"]):
            with self.subTest(args=args), patch.dict(os.environ, env, clear=True), patch("sys.argv", ["sidecar", *args]), redirect_stdout(io.StringIO()), patch("sys.stderr", io.StringIO()), self.assertRaises(SystemExit): commerce_service.main()
        self.assertEqual(self.wire, []); self.assertEqual(self.workers, [])


    # Private-beta Buy&Ship sandbox preview (product owner, 2026-11-21): HK or US with a state, SNKRDUNK or Mercari only, and a
    # Mercari seller-title slab claim that Pot has not verified gets the manual link instead of a quote.
    def sandbox_loop(self):
        self.producer = Producer(self.row)
        return CommerceLoop(self.producer, forwarders={"buyship": self.forwarder()}, bns_sandbox_preview=True)

    def preview_request(self, loop):
        offer = loop.research("owner-a", {"card_id": CARD, "query": "Pikachu", "platforms": ["mercari"]})["offers"][0]
        fee = {"currency": "HKD", "subunit_amount": 0}
        self.fixture["quote"]["items"][0]["supplier_fee"] = fee
        self.fixture["quote"]["totals"]["supplier_fee"] = fee
        return {"card_id": CARD, "offer_id": offer["offer_id"], "expected_observed_at": offer["observed_at"],
                "expected_price_minor": offer["price_minor"], "currency": offer["currency"]}

    def test_display_preview_is_read_only_and_handoff_reuses_only_after_rechecking(self):
        loop = self.sandbox_loop()
        loop.sandbox_orders = Mock()
        req = self.preview_request(loop)
        display = req | {"destination": {"country":"HK"}}
        result = loop.quote_preview("owner-a", display)
        self.assertEqual(set(result), {"card_id","offer_id","observed_at","currency","price_minor","destination","grand_total","expires_at"})
        self.assertEqual(result["grand_total"],self.fixture["quote"]["totals"]["grand_total"])
        self.assertEqual(loop.quote_preview("owner-a", display), result)
        self.assertEqual(loop._selections, {})
        loop.sandbox_orders.issue.assert_not_called()
        self.assertEqual(len(self.workers), 1)
        with self.assertRaises(CommerceError):
            loop.quote_preview("other-owner",display)
        with self.assertRaises(CommerceError):
            loop.quote_preview("owner-a",display | {"expected_price_minor":1})
        self.assertEqual(len(self.workers), 1)
        selected = loop.select("owner-a", req)
        before = len(self.producer.calls)
        normal = self.handoff(loop, selected)
        self.assertGreater(len(self.producer.calls), before)
        self.assertEqual(normal["quote"]["buyship"]["grand_total"], result["grand_total"])
        self.assertEqual(len(self.workers), 1)
        loop.sandbox_orders.issue.assert_called_once()
        self.assertEqual(loop._delivery_previews, {})

    def test_click_coalesces_inflight_delivery_preview(self):
        loop = self.sandbox_loop()
        req = self.preview_request(loop)
        started, clicked, release = Event(), Event(), Event()
        provider = loop.forwarders["buyship"]
        check_quote = provider.preview_before
        consume = loop._consume_delivery_preview

        def delayed_quote(*args, **kwargs):
            started.set()
            self.assertTrue(release.wait(4))
            return check_quote(*args, **kwargs)

        def click(*args, **kwargs):
            clicked.set()
            return consume(*args, **kwargs)

        with patch.object(provider, "preview_before", side_effect=delayed_quote), \
                patch.object(loop, "_consume_delivery_preview", side_effect=click), ThreadPoolExecutor(2) as pool:
            display = pool.submit(loop.quote_preview, "owner-a", req | {"destination": {"country": "HK"}})
            try:
                self.assertTrue(started.wait(4))
                selected = loop.select("owner-a", req)
                checkout = pool.submit(self.handoff, loop, selected)
                self.assertTrue(clicked.wait(4))
            finally:
                release.set()
            self.assertEqual(checkout.result()["quote"]["buyship"]["grand_total"], display.result()["grand_total"])
            self.assertEqual(len(self.workers), 1)

    def test_display_preview_never_redeems_against_changed_offer_or_destination(self):
        for case in ["changed", "destination", "expired"]:
            with self.subTest(case=case):
                self.row["price_minor"] = 12000
                self.fixture["quote"]["destination"]={"country":"HK"}
                self.workers.clear()
                loop = self.sandbox_loop()
                req = self.preview_request(loop)
                loop.quote_preview("owner-a", req | {"destination":{"country":"HK"}})
                selected = loop.select("owner-a", req)
                if case == "changed":
                    self.row["price_minor"] += 1
                    with self.assertRaises(CommerceError) as raised:
                        self.handoff(loop, selected)
                    self.assertEqual(raised.exception.code, "offer_changed")
                    self.assertEqual(len(self.workers),1)
                    continue
                if case == "expired":
                    loop._delivery_previews[req["offer_id"]]["expires"] = self.instant - timedelta(seconds=1)
                dest = {"country":"HK"} if case=="expired" else {"country":"US","state":"CA"}
                self.fixture["quote"]["destination"]=dest
                result = self.handoff(loop, selected, destination=dest)
                self.assertEqual(result["quote"]["buyship"]["destination"],dest)
                self.assertEqual(len(self.workers),2)

    def test_preview_refusal_has_no_grant_or_automatic_retry(self):
        loop = self.sandbox_loop()
        loop.sandbox_orders = Mock()
        req = self.preview_request(loop) | {"destination":{"country":"HK"}}
        self.multiple_variants()
        for expected in ["quote_unavailable", "quote_preview_busy"]:
            with self.assertRaises(CommerceError) as raised:
                loop.quote_preview("owner-a", req)
            self.assertEqual(raised.exception.code,expected)
        self.assertEqual(len(self.workers),1)
        self.assertEqual(loop._selections,{})
        loop.sandbox_orders.issue.assert_not_called()

    def test_sandbox_mode_needs_the_url_preview_forwarder_alone(self):
        producer = Producer(self.row)
        bounded = SimpleNamespace(url_preview=False)
        for kwargs in ({"forwarders": {}}, {"forwarders": {"buyship": bounded}},
                       {"forwarders": {"buyship": self.forwarder(), "other": self.forwarder()}},
                       {"forwarders": {"buyship": self.forwarder()}, "mercari_manual_handoff": True},
                       {"forwarders": {"buyship": self.forwarder()}, "bns_sandbox_preview": 1}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                CommerceLoop(producer, **{"bns_sandbox_preview": True, **kwargs})
        self.assertFalse(CommerceLoop(producer, forwarders={"buyship": self.forwarder()}).bns_sandbox_preview)

    def test_sandbox_research_offers_buy_and_ship_quotes_only(self):
        loop = self.sandbox_loop()
        result = loop.research("owner-a", {"card_id": CARD, "query": "Pikachu 173/165", "platforms": ["mercari"]})
        self.assertEqual(result["forwarders"], [{"id": "buyship", "label": "Buy & Ship", "quote_available": True, "manual_handoff_available": True}])
        self.assertEqual(self.wire, [])

    def test_sandbox_quotes_hong_kong_and_a_us_state(self):
        loop = self.sandbox_loop()
        self.assertEqual(self.handoff(loop, self.select(loop))["status"], "quote_ready_for_review")
        self.fixture["quote"]["destination"] = {"country": "US", "state": "CA"}
        self.wire.clear()
        result = self.handoff(loop, self.select(loop), destination={"country": "US", "state": "CA"})
        self.assertEqual(result["status"], "quote_ready_for_review", result.get("message"))
        self.assertEqual(json.loads(self.wire[2]["body"])["destination"], {"country": "US", "state": "CA"})

    def test_sandbox_refuses_other_destinations_and_forwarders_before_any_call(self):
        loop = self.sandbox_loop(); selected = self.select(loop)
        for changes in ({"destination": {"country": "US"}}, {"destination": {"country": "US", "state": "ca"}},
                        {"destination": {"country": "JP"}}, {"destination": {"country": "HK", "state": "KL"}},
                        {"destination": {"country": "US", "state": "California"}}, {"forwarder": "other"}):
            with self.subTest(changes=changes), self.assertRaises(CommerceError) as caught:
                self.handoff(loop, selected, **changes)
            self.assertEqual(caught.exception.code, "read_only_scope")
        self.assertEqual(self.wire, []); self.assertEqual(self.workers, [])

    def test_sandbox_unverified_mercari_slab_claim_gets_the_manual_link_and_no_provider_call(self):
        self.row["marketplace_quality"] = {"grade_evidence": "seller_title_claim", "grade_review_required": True}
        loop = self.sandbox_loop(); selected = self.select(loop)
        self.assertTrue(selected["offer"]["grade"]["review_required"])
        result = self.handoff(loop, selected)
        self.assertEqual((result["status"], result["quote"], result["quote_status"]),
                         ("manual_handoff_required", None, "grade_review_required"))
        self.assertEqual(result["product_url"], self.row["url"])
        self.assertIn("grade", result["message"])
        self.assertEqual(self.wire, []); self.assertEqual(self.workers, [])
        with self.assertRaises(CommerceError) as caught:
            self.handoff(loop, self.select(loop), variant_key="any")
        self.assertEqual(caught.exception.code, "variant_selection_required")

    def test_sandbox_selects_only_snkrdunk_or_mercari_listings(self):
        loop = self.sandbox_loop()
        o = loop.research("owner-a", {"card_id": CARD, "query": "Pikachu 173/165", "platforms": ["mercari"]})["offers"][0]
        loop._offers[o["offer_id"]]["offer"]["source"] = "ebay_us"
        with self.assertRaises(CommerceError) as caught:
            loop.select("owner-a", {"card_id": CARD, "offer_id": o["offer_id"], "expected_observed_at": o["observed_at"],
                                    "expected_price_minor": o["price_minor"], "currency": o["currency"]})
        self.assertEqual(caught.exception.code, "read_only_scope")
        self.assertFalse(CommerceLoop._sandbox_offer({"source": "ebay_us", "scope": "listing"}))
        self.assertFalse(CommerceLoop._sandbox_offer({"source": "snkrdunk", "scope": "product"}))

    def test_sandbox_other_unverified_grades_are_refused_at_select(self):
        self.row.update(grade_company=None, grade_value=None)
        loop = self.sandbox_loop()
        with self.assertRaises(CommerceError) as caught:
            self.select(loop)
        self.assertEqual(caught.exception.code, "grade_review_required")

    def test_without_the_sandbox_mode_a_slab_claim_is_still_refused(self):
        self.row["marketplace_quality"] = {"grade_evidence": "seller_title_claim", "grade_review_required": True}
        loop = self.loop()
        with self.assertRaises(CommerceError) as caught:
            self.select(loop)
        self.assertEqual(caught.exception.code, "grade_review_required")

    def test_sandbox_service_flag_is_pinned_to_the_sandbox_and_the_relay(self):
        from pokemon_index import commerce_service
        ok = SimpleNamespace(research_only=True, research_action_budget=True, approved_source_routing=True, allow_live_crawl=True,
                             allow_live_buyship=True, buyship_url_preview=True, quote_db=None, mercari_manual_handoff=False,
                             allow_live_ebay_browse=False, allow_live_psa=False, fixture=False, browser_renderer=False,
                             source=["snkrdunk", "mercari"])
        env = {"BNS_PARTNER_BASE_URL": commerce_service.BNS_SANDBOX_BASE_URL,
               "BNS_EGRESS_RELAY_URL": "https://pot-bns-egress-388293626878.us-west1.run.app"}
        self.assertIsNone(commerce_service._sandbox_preview_problem(ok, env))
        for change in ({"research_only": False}, {"research_action_budget": False}, {"approved_source_routing": False},
                       {"allow_live_crawl": False}, {"allow_live_buyship": False}, {"buyship_url_preview": False},
                       {"quote_db": "x"}, {"mercari_manual_handoff": True}, {"allow_live_ebay_browse": True},
                       {"allow_live_psa": True}, {"fixture": True}, {"browser_renderer": True},
                       {"source": ["snkrdunk"]}, {"source": ["mercari", "snkrdunk"]}, {"source": ["snkrdunk", "mercari", "ebay_us"]}):
            with self.subTest(change=change):
                self.assertIsNotNone(commerce_service._sandbox_preview_problem(SimpleNamespace(**{**vars(ok), **change}), env))
        for change in ({"BNS_PARTNER_BASE_URL": "https://api.buyandship.ai"}, {"BNS_PARTNER_BASE_URL": BASE},
                       {"BNS_EGRESS_RELAY_URL": "https://evil.example"}, {"BNS_EGRESS_RELAY_URL": None},
                       {"BNS_EGRESS_RELAY_URL": "https://pot-bns-egress-999999999999.us-west1.run.app"}):
            with self.subTest(change=change):
                bad = {k: v for k, v in {**env, **change}.items() if v is not None}
                self.assertIsNotNone(commerce_service._sandbox_preview_problem(ok, bad))

    def test_research_only_still_refuses_buy_and_ship_without_the_sandbox_flag(self):
        from pokemon_index import commerce_service
        env = self.env() | {"POKEMON_COMMERCE_TOKEN": "offline-session-token-long-enough"}
        for args in (["--research-only", "--allow-live-buyship", "--buyship-url-preview"],
                     ["--research-only", "--allow-live-buyship", "--buyship-url-preview", "--beta-bns-sandbox-preview"],
                     ["--beta-bns-sandbox-preview"]):
            with self.subTest(args=args), patch.dict(os.environ, env, clear=True), patch("sys.argv", ["sidecar", *args]), \
                    patch.object(commerce_service, "create_server", side_effect=AssertionError("the service must not start")), \
                    redirect_stdout(io.StringIO()), patch("sys.stderr", io.StringIO()), self.assertRaises(SystemExit):
                commerce_service.main()
        self.assertEqual(self.wire, [])

    def test_sandbox_service_starts_with_the_sidecar_arguments(self):
        """The exact arguments commerce-sidecar.cjs passes start the service with the URL forwarder and the mode on."""
        from pokemon_index import commerce_service, research_budget
        server = Mock(); server.__enter__ = Mock(return_value=server); server.__exit__ = Mock(return_value=False); server.server_port = 8766
        env = {"BNS_PARTNER_BASE_URL": commerce_service.BNS_SANDBOX_BASE_URL, "BNS_PARTNER_CLIENT_ID": "offline-client-id",
               "BNS_PARTNER_CLIENT_SECRET": SECRET, "BNS_EGRESS_RELAY_URL": commerce_service.BNS_SANDBOX_RELAY_URL,
               "POKEMON_COMMERCE_TOKEN": "offline-session-token-long-enough", "K_SERVICE": "pot-beta-app",
               "GOOGLE_CLOUD_PROJECT": "pivota-prod", "POKEMON_CREATOR_STATE_BUCKET": "pivota-prod-pot-beta-state-388293626878"}
        argv = ["sidecar", "--allow-live-crawl", "--source", "snkrdunk", "--research-only", "--approved-source-routing",
                "--source-route", "snkrdunk=crawl_only", "--source-access-approval", "snkrdunk=user-private-crawl-20261030",
                "--source-photo-display", "snkrdunk=user-private-photos-20261030",
                "--source-listing-url", "https://snkrdunk.com/apparels/162095/used/51736994",
                "--source-request-budget", "12", "--source-window-seconds", "70", "--research-action-budget", "--allow-certificate-ocr",
                "--source", "mercari", "--source-route", "mercari=crawl_only", "--source-access-approval", "mercari=user-private-mercari-20261112",
                "--source-partner-handoff", "snkrdunk=user-private-bns-sandbox-20261121", "--source-partner-handoff", "mercari=user-private-bns-sandbox-20261121",
                "--allow-live-buyship", "--buyship-url-preview", "--beta-bns-sandbox-preview"]
        with patch.dict(os.environ, env, clear=True), patch.object(commerce_service, "create_server", return_value=server) as create, \
                patch.object(research_budget, "ResearchStore", return_value=Mock()), patch("sys.argv", argv), redirect_stdout(io.StringIO()):
            commerce_service.main()
        loop = create.call_args.args[0]
        self.assertTrue(loop.bns_sandbox_preview); self.assertFalse(loop.mercari_manual_handoff)
        self.assertEqual(set(loop.forwarders), {"buyship"}); self.assertIsInstance(loop.forwarders["buyship"], preview.URLBuyShipForwarder)
        self.assertTrue(create.call_args.kwargs["research_only"])
        self.assertEqual({source: policy["partner_handoff_allowed"] for source, policy in loop.crawler.policies.items()},
                         {"snkrdunk": True, "mercari": True})
        for change in ({"BNS_EGRESS_RELAY_URL": "https://pot-bns-egress-999999999999.us-west1.run.app"},
                       {"BNS_PARTNER_BASE_URL": "https://api.buyandship.ai"}):
            with self.subTest(change=change), patch.dict(os.environ, {**env, **change}, clear=True), patch("sys.argv", argv), \
                    patch.object(commerce_service, "create_server", side_effect=AssertionError("the service must not start")), \
                    patch.object(research_budget, "ResearchStore", return_value=Mock()), redirect_stdout(io.StringIO()), \
                    patch("sys.stderr", io.StringIO()), self.assertRaises(SystemExit):
                commerce_service.main()
        self.assertEqual(self.wire, [])

    def test_sandbox_routing_needs_handoff_approvals_for_both_sources(self):
        from pokemon_index import commerce_service
        def args(**changes):
            value = dict(mercari_manual_handoff=False, beta_bns_sandbox_preview=True, approved_source_routing=True, research_only=True,
                         research_action_budget=True, allow_live_crawl=True, allow_live_ebay_browse=False, fixture=False,
                         browser_renderer=False, source=["snkrdunk", "mercari"], source_route=["snkrdunk=crawl_only", "mercari=crawl_only"],
                         source_request_budget=12, source_window_seconds=70, source_listing_url=[],
                         source_access_approval=["snkrdunk=a-1", "mercari=a-2"], source_photo_display=[],
                         source_partner_handoff=["snkrdunk=h-1", "mercari=h-1"])
            return SimpleNamespace(**{**value, **changes})
        for change, reason in (({"source_partner_handoff": ["snkrdunk=h-1"]}, "separate handoff approvals"),
                               ({"source_partner_handoff": []}, "separate handoff approvals"),
                               ({"source_photo_display": ["mercari=p-1"]}, "separate handoff approvals"),
                               ({"source_route": ["snkrdunk=crawl_only", "mercari=api_preferred"]}, "separate handoff approvals"),
                               ({"mercari_manual_handoff": True}, "separate modes"),
                               ({"research_only": False}, "bounded research-only"),
                               ({"research_action_budget": False}, "bounded research-only")):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, reason):
                commerce_service._approved_sources(args(**change), {})



class SandboxServerRouteTests(unittest.TestCase):
    """Loopback only: the research-only server routes select and handoff only in the sandbox mode."""
    def test_research_only_server_routes_select_and_handoff_and_keeps_forwarders_in_sandbox_mode(self):
        import http.client, threading
        from pokemon_index import commerce_service
        calls = []
        def answer(name):
            def call(owner, payload):
                calls.append(name)
                return {"schema": "x", "forwarders": [{"id": "buyship"}]}
            return call
        for sandbox, expected in ((True, 200), (False, 403)):
            calls.clear()
            loop = SimpleNamespace(crawler=SimpleNamespace(), mercari_manual_handoff=False, bns_sandbox_preview=sandbox, research=answer("research"),
                                   read_certificate=answer("read"), select=answer("select"), handoff=answer("handoff"), psa=answer("psa"))
            server = commerce_service.create_server(loop, token="offline-loopback-token-long", port=0, research_only=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
            try:
                for path in ("/commerce/select", "/commerce/handoff", "/commerce/psa"):
                    c = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=5)
                    c.request("POST", path, body=b"{}", headers={"Authorization": "Bearer offline-loopback-token-long",
                              "X-Commerce-Owner": "owner-a", "Content-Type": "application/json"})
                    r = c.getresponse(); body = json.loads(r.read()); c.close()
                    want = 403 if path == "/commerce/psa" else expected
                    self.assertEqual(r.status, want, (sandbox, path, body))
                    if want == 200:
                        self.assertEqual(body["forwarders"], [{"id": "buyship"}])
            finally:
                server.shutdown(); server.server_close(); thread.join(5)
            self.assertEqual(calls, ["select", "handoff"] if sandbox else [])

if __name__ == "__main__":
    unittest.main()
