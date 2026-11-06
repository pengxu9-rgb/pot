"""Direct allowlisted evidence has no reusable commerce authority."""
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
from email.message import Message
import io
import json
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from pokemon_index import commerce_service
from pokemon_index.approved_sources import ApprovedSources
from pokemon_index.commerce_loop import CommerceError, CommerceLoop, FixtureCrawler
from pokemon_index.dispatch_budget import DispatchBudget
from pokemon_index.marketplace_crawl import Crawler, PublicHTMLFetch
from tests.live_offer_rehearsal import policy

URL = "https://snkrdunk.com/apparels/123/used/456"


class ExternalCandidateTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        for call in ("socket.socket.connect", "socket.socket.connect_ex", "socket.getaddrinfo"):
            self.stack.enter_context(patch(call, side_effect=AssertionError("provider network forbidden")))
        self.instant = datetime.now(timezone.utc).replace(microsecond=0)
        budget = DispatchBudget(max_requests=4, seconds=30)
        self.crawler = Crawler(fetch=PublicHTMLFetch(enabled=True), authorized_sources=("snkrdunk",), dispatch_budget=budget)
        self.sources = ApprovedSources(
            policies={"snkrdunk": policy(mode="crawl_only", api_approved=False, crawl_approved=True)},
            crawler=self.crawler, budget=budget, enabled=True, public_listing_urls=(URL,))
        self.loop = CommerceLoop(self.sources, now=self.instant.isoformat,
                                 catalog_lookup=lambda _: self.fail("catalog ID must not be invented"))
        self.row = {"source": "snkrdunk", "native_id": "456", "url": URL, "title": "Seller-reported card",
                    "price_minor": 12000, "currency": "JPY", "availability": "in_stock", "status": "on_sale",
                    "grade_company": "PSA", "grade_value": "10", "scope": "listing",
                    "observed_at": self.instant.isoformat()}

    def test_allowlisted_fresh_listing_projects_only_information(self):
        with patch.object(self.crawler, "detail", return_value=self.row) as read:
            result = self.loop.external_candidate("owner", {"product_url": URL})
        read.assert_called_once_with(URL)
        self.assertEqual(result, {"schema": "pokemon.external-listing-candidate.v1",
            "source": "snkrdunk", "product_url": URL, "title": self.row["title"], "price_minor": 12000,
            "currency": "JPY", "observed_at": self.instant.isoformat(),
            "fresh_until": (self.instant + timedelta(seconds=300)).isoformat(), "availability": "available",
            "catalog_identity": "unverified", "grade_verification": "unverified"})
        for state in (self.sources.listings, self.sources.native_urls, self.sources.observations,
                      self.sources.snapshots, self.loop._offers, self.loop._selections):
            self.assertEqual(state, {})

    def test_invalid_scope_and_non_allowlisted_urls_never_dispatch(self):
        with patch.object(self.crawler, "detail") as read:
            for url in (URL + "?a=1", URL.replace("456", "457"), URL.replace("snkrdunk.com", "example.invalid"),
                        "https://snkrdunk.com/apparels/123", URL + "\n"):
                with self.subTest(url=url), self.assertRaises(CommerceError):
                    self.loop.external_candidate("owner", {"product_url": url})
            with self.assertRaises(CommerceError):
                self.loop.external_candidate("owner", {"product_url": URL, "card_id": "forged"})
            with self.assertRaises(CommerceError):
                CommerceLoop(FixtureCrawler()).external_candidate("owner", {"product_url": URL})
        read.assert_not_called()

    def test_stale_unavailable_and_conflicting_source_evidence_returns_no_candidate(self):
        for change in ({"scope": "product_summary"}, {"variant_status": "unresolved"}, {"status": "sold_out"},
                       {"price_minor": None}, {"observed_at": (self.instant - timedelta(minutes=6)).isoformat()},
                       {"url": URL.replace("456", "457")}, {"native_id": "457"}):
            with self.subTest(change=change), patch.object(self.crawler, "detail", return_value=self.row | change):
                with self.assertRaises(CommerceError) as result:
                    self.loop.external_candidate("owner", {"product_url": URL})
                self.assertEqual(result.exception.code, "external_candidate_unavailable")

    def test_http_ingress_requires_auth_research_scope_and_action_budget(self):
        # Exercise the actual handler and real DispatchBudget without opening a socket.
        class CapturingServer:
            def __init__(self, _address, handler):
                self.handler = handler

        token, owner = "fixture-private-candidate-test-token", "a" * 64
        action = "c331cc67-fbde-4f62-98b3-6bac09880c49"
        now = time.time()
        body = json.dumps({"product_url": URL}).encode()
        def call(path, *, research_only=True, **updates):
            with patch.object(commerce_service, "ThreadingHTTPServer", CapturingServer):
                handler = commerce_service.create_server(self.loop, token=token, research_only=research_only).handler
            instance = object.__new__(handler)
            instance.path = path
            instance.headers = Message()
            headers = {"Authorization": "Bearer " + token, "X-Commerce-Owner": owner,
                       "Content-Length": str(len(body)), "Content-Type": "application/json",
                       "X-Commerce-Action": action, "X-Commerce-Action-Started": str(int(now * 1000))}
            for k, value in (headers | updates).items():
                if value is not None:
                    instance.headers[k] = value
            instance.rfile = io.BytesIO(body)
            captured = []
            instance._send = lambda status, data: captured.append((status, data))
            instance.do_POST()
            return captured[0]

        path = "/commerce/external-candidate"
        with patch.object(self.crawler, "detail", return_value=self.row) as read:
            self.assertEqual(call(path, Authorization="Bearer other")[0], 401)
            self.assertEqual(call(path, Origin="https://unexpected.example")[0], 403)
            self.assertEqual(call(path, research_only=False)[0], 404)
            self.assertEqual(call(path)[0], 403)
            self.assertEqual(call("/commerce/select")[0], 403)
            self.assertEqual(call("/commerce/handoff")[0], 403)
            read.assert_not_called()
            acquisitions = []
            def acquire(user, identifier, started, fingerprint):
                acquisitions.append((user, identifier, started, fingerprint))
                return {"remaining": 30, "expires": now + 30}
            self.sources.budget.lifecycle = SimpleNamespace(clock=lambda: now, acquire=acquire, requests=4, seconds=30)
            self.assertEqual(call(path, **{"X-Commerce-Action": None})[0], 400)
            read.assert_not_called()
            status, result = call(path)
            self.assertEqual(status, 200)
            self.assertEqual(result["product_url"], URL)
            self.assertNotIn("forwarders", result)
            self.assertEqual(len(acquisitions), 1)
            self.assertEqual(acquisitions[0][:3], (owner, action, str(int(now * 1000))))
            read.assert_called_once_with(URL)
