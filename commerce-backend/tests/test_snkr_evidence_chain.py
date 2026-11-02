"""Synthetic Flight-envelope fixtures; no marketplace, BNS or PSA calls."""
import copy
from datetime import datetime, timezone
import json
import unittest
from unittest.mock import patch

from pokemon_index.marketplace_crawl import Crawler
from pokemon_index.commerce_loop import CommerceLoop, CommerceError
from pokemon_index.seller_evidence import snkr_seller_summary, validate_snkr_seller_summary
from tests.test_marketplace_crawl import FixtureFetch

STAMP = datetime(2026, 11, 2, 1, tzinfo=timezone.utc)
URL = "https://snkrdunk.com/apparels/1234/used/5678"
CARD = "ja:SV9Z:1/100:holo"
TARGET = {"card_id": CARD, "language": "ja", "set_code": "SV9Z", "collector_number": "1/100",
    "finish": "holo", "edition": None, "evidence_ref": "offline:server-catalog-row"}
SUMMARY = {"isIdentified": True, "isBusinessAccount": False,
    "completedTransactionsSummary": "取引完了 12 / 発送までの平均日数 当日〜1日後"}


def document(summary=SUMMARY, *, listing=5678, duplicate=None, related=None, changes=None):
    item = {"id": listing, "apparel": {"id": 1234, "name": "Synthetic card [SV9Z 001/100]",
        "localizedName": "Synthetic card [SV9Z 001/100]", "productNumber": "pkmn-tcg-SV9Z-001",
        "apparelInfo": {"isTradingCard": True}}, "price": 10000, "commaPrice": "¥10,000",
        "displayWearCount": "PSA10", "wearCount": "tradingCardSingleConditionPSA10",
        "status": 0, "isDisplaySold": False, "size": {"localizedName": "1枚"}}
    item.update(changes or {})
    envelope = {"apparelId": 1234, "listingId": listing,
        "usedApparelData": {"apparelUsedItem": item, **({"sellerSummary": summary} if summary is not None else {})}}
    nodes = [envelope]
    if duplicate is not None:
        other = copy.deepcopy(envelope); other["usedApparelData"]["sellerSummary"] = duplicate; nodes.append(other)
    if related is not None:
        nodes.append({"apparelId": 1234, "listingId": 9999,
            "usedApparelData": {"apparelUsedItem": {"id": 9999, "apparel": {"id": 1234}}, "sellerSummary": related}})
    flight = "a:" + json.dumps(nodes) + "\n"
    product = {"@type": "Product", "name": "Synthetic card [SV9Z 001/100]", "offers": {
        "@type": "Offer", "price": 10000, "priceCurrency": "JPY", "availability": "https://schema.org/InStock"}}
    return "<script type='application/ld+json'>" + json.dumps(product) + "</script><script>self.__next_f.push(" + json.dumps([1, flight]) + ");</script>"


def make_report(*, summary=SUMMARY, target=TARGET, body=None):
    crawler = Crawler(FixtureFetch({URL: body or document(summary)}), now=lambda: STAMP)
    loop = CommerceLoop(crawler, now=lambda: STAMP.isoformat(), catalog_lookup=lambda _card: copy.deepcopy(target))
    return loop, loop.research("offline-owner", {"card_id": CARD, "query": "Synthetic PSA10", "platforms": ["snkrdunk"], "product_urls": [URL]})


class SnkrEvidenceChainTests(unittest.TestCase):
    def setUp(self):
        for name in ("socket.create_connection", "socket.socket.connect", "socket.getaddrinfo"):
            guard = patch(name, side_effect=AssertionError("synthetic envelope only")); guard.start(); self.addCleanup(guard.stop)

    def test_exact_sibling_summary_survives_the_real_crawler_and_loop_without_inventing_a_seller(self):
        loop, report = make_report(); offer = report["offers"][0]
        self.assertIsNone(offer["seller"])
        self.assertEqual(offer["seller_summary"]["completed_transactions"], 12)
        self.assertTrue(offer["seller_summary"]["account_id_check_reported"])
        self.assertEqual(offer["seller_summary"]["listing_url"], URL)
        self.assertEqual(offer["seller_summary"]["evidence_ref"], offer["evidence_ref"])
        self.assertEqual(offer["catalog_coordinate_match"]["status"], "coordinates_match")
        self.assertEqual(offer["catalog_coordinate_match"]["matched_fields"], ["set_code", "collector_number"])
        self.assertEqual(offer["catalog_coordinate_match"]["missing_fields"], ["language", "finish", "edition"])
        self.assertEqual(offer["identity_status"], "unverified_candidate")
        self.assertFalse(offer["catalog_coordinate_match"]["printing_verified"])
        self.assertEqual(offer["certificate"]["status"], "number_missing")
        projected = loop._url_quote_offer(CARD, offer)
        self.assertNotIn("seller_summary", projected); self.assertNotIn("catalog_coordinate_match", projected)

    def test_summaries_from_other_listings_or_conflicting_exact_envelopes_are_not_borrowed(self):
        for body in (document(None, related=SUMMARY), document(SUMMARY, listing=9999),
                     document(SUMMARY, duplicate={**SUMMARY, "isIdentified": False})):
            crawler = Crawler(FixtureFetch({URL: body}), now=lambda: STAMP)
            self.assertNotIn("seller_summary", crawler.detail(URL))

    def test_zero_false_missing_and_unrecognized_metrics_remain_distinct(self):
        for summary, expected in [
            ({**SUMMARY, "isIdentified": False, "completedTransactionsSummary": "取引完了 0 / 発送までの平均日数 不明"}, 0),
            ({"isIdentified": "true", "completedTransactionsSummary": None}, None),
            ({**SUMMARY, "completedTransactionsSummary": "取引完了 -3 / 発送までの平均日数 1日"}, None),
            ({**SUMMARY, "completedTransactionsSummary": "取引完了 9007199254740992 / 発送までの平均日数 1日"}, None),
            ({**SUMMARY, "completedTransactionsSummary": "取引完了 4 / 発送までの平均日数 1日 "}, None)]:
            value = snkr_seller_summary(summary, URL, STAMP.isoformat(), "offline:hash")
            self.assertEqual(value["completed_transactions"], expected)
            if summary["isIdentified"] == "true": self.assertIsNone(value["account_id_check_reported"])
            self.assertNotIn("review_count", value); self.assertNotIn("seller_id", value)

    def test_summary_validation_rejects_wrong_listing_platform_future_metrics_and_extra_identity(self):
        value = snkr_seller_summary(SUMMARY, URL, STAMP.isoformat(), "offline:hash")
        for changes in ({"listing_url": URL+"0"}, {"source": "mercari"}, {"completed_transactions": True},
                        {"observed_at": "2026-11-03T00:00:00Z"}, {"seller_id": "invented"}, {"summary_parse_status": "missing"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate_snkr_seller_summary(value | changes, "snkrdunk", URL, STAMP.isoformat())

    def test_coordinate_conflict_is_blocked_by_selection_and_url_quote_without_promoting_printing(self):
        loop, report = make_report(target={**TARGET, "collector_number": "2/100"})
        offer = report["offers"][0]; self.assertEqual(offer["catalog_coordinate_match"]["status"], "conflict")
        with self.assertRaises(CommerceError) as error:
            loop.select("offline-owner", {"card_id": CARD, "offer_id": offer["offer_id"], "expected_observed_at": offer["observed_at"], "expected_price_minor": offer["price_minor"], "currency": offer["currency"]})
        self.assertEqual(error.exception.code, "identity_conflict")
        with self.assertRaises(ValueError): loop._url_quote_offer(CARD, offer)

    def test_unavailable_catalog_never_uses_the_query_or_title_as_a_target(self):
        _, report = make_report(target=None)
        offer = report["offers"][0]; self.assertNotIn("catalog_coordinate_match", offer)
        self.assertIsNone(offer["card_id"]); self.assertEqual(offer["identity_status"], "unverified_candidate")


if __name__ == "__main__": unittest.main()
