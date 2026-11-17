"""The Pot BNS egress relay path: same three calls, sent to the relay with an ID token, never anywhere else."""
import unittest
from unittest.mock import patch
from urllib.request import Request

from pokemon_index import bns_transport
from pokemon_index.bns_transport import (BNS_PATHS, OneShotBNSSender, ProbeError, bns_transport as pick,
                                         relay_transport, _relay_url)

BNS = "https://api.bns.example"
RELAY = "https://pot-bns-egress-abc123-uw.a.run.app"


def request(path, *, url=BNS, auth="Bearer T", body=b"{}"):
    return Request(url + path, data=body, headers={"Authorization": auth, "Content-Type": "application/json",
                                                   "Accept": "application/json"}, method="POST")


class RelayTransportTests(unittest.TestCase):
    def setUp(self):
        self.sent, self.audiences = [], []

        def send(req, *, timeout, max_bytes):
            self.sent.append((req, timeout, max_bytes))
            return {"status": 200, "body": b"{}"}

        def id_token(audience, timeout):
            self.audiences.append((audience, timeout))
            return "ID.TOKEN"
        self.transport = relay_transport(RELAY, BNS, send=send, id_token=id_token)

    def test_each_call_goes_to_the_relay_with_bns_credentials_kept_and_an_id_token_added(self):
        for path in BNS_PATHS:
            self.transport(request(path, auth="Basic abc" if path.endswith("token") else "Bearer T"), timeout=5, max_bytes=65536)
        self.assertEqual([r.full_url for r, _, _ in self.sent], [RELAY + p for p in BNS_PATHS])
        first, last = self.sent[0][0], self.sent[-1][0]
        self.assertEqual(first.get_header("Authorization"), "Basic abc")
        self.assertEqual(last.get_header("Authorization"), "Bearer T")
        for r, timeout, max_bytes in self.sent:
            self.assertEqual(r.get_method(), "POST")
            self.assertEqual(r.get_header("X-serverless-authorization"), "Bearer ID.TOKEN")
            self.assertEqual(r.get_header("X-pot-bns-host"), "api.bns.example")
            self.assertEqual(r.data, b"{}")
            self.assertEqual((timeout, max_bytes), (5, 65536))
        self.assertEqual(self.audiences, [(RELAY, 2)] * 3)

    def test_caller_supplied_relay_headers_are_replaced(self):
        r = request("/v1/quotes")
        r.add_header("X-serverless-authorization", "Bearer forged")
        r.add_header("X-pot-bns-host", "evil.example")
        self.transport(r, timeout=5, max_bytes=1)
        sent = self.sent[0][0]
        self.assertEqual(sent.get_header("X-serverless-authorization"), "Bearer ID.TOKEN")
        self.assertEqual(sent.get_header("X-pot-bns-host"), "api.bns.example")

    def test_orders_other_hosts_and_query_strings_never_reach_the_relay(self):
        for bad in (request("/v1/orders"), request("/v1/quotes", url="https://other.example"),
                    request("/v1/quotes?x=1"), request("/v1/quotes/abc"), request("/v1/quotes", url="http://api.bns.example")):
            with self.assertRaises(ProbeError) as caught:
                self.transport(bad, timeout=5, max_bytes=1)
            self.assertEqual(caught.exception.code, "bns_request_budget_or_route")
        self.assertEqual(self.sent, [])
        self.assertEqual(self.audiences, [])

    def test_the_relay_must_be_a_cloud_run_https_service(self):
        self.assertEqual(_relay_url(RELAY + "/"), RELAY)
        for bad in ("http://pot-bns-egress-abc123-uw.a.run.app", RELAY + "/v1", "https://relay.example.com",
                    "https://10.0.0.1", "https://u:p@pot-bns-egress-abc123-uw.a.run.app", "", None, 3):
            with self.assertRaises(ProbeError) as caught:
                _relay_url(bad)
            self.assertEqual(caught.exception.code, "approved_bns_relay_required")

    def test_one_shot_sender_sends_its_three_steps_through_the_relay_and_refuses_a_fourth(self):
        urls = []
        replies = iter([b'{"access_token":"tok","expires_in":3600}', b"{}", b"{}"])
        transport = relay_transport(RELAY, BNS, id_token=lambda audience, timeout: "ID",
                                    send=lambda req, **kw: (urls.append(req.full_url), {"status": 200, "body": next(replies)})[1])
        sender = OneShotBNSSender(BNS, authorized=True, transport=transport)
        quote = b'{"items":[{"reference_id":"r","variant_key":"v","quantity":1}],"destination":{"country":"HK"}}'
        for path, body in (("/v1/oauth/token", b"grant_type=client_credentials"), ("/v1/products/resolve", b"{}"), ("/v1/quotes", quote)):
            sender(request(path, body=body))
        self.assertEqual(urls, [RELAY + p for p in BNS_PATHS])
        self.assertEqual(sender.requests, list(BNS_PATHS))
        with self.assertRaises(ProbeError):
            sender(request("/v1/quotes", body=quote))
        self.assertEqual(len(urls), 3)


class TransportSelectionTests(unittest.TestCase):
    def test_injected_transport_wins_then_relay_then_direct(self):
        injected = object()
        self.assertIs(pick({"BNS_EGRESS_RELAY_URL": RELAY, "BNS_PARTNER_BASE_URL": BNS}, injected), injected)
        self.assertTrue(callable(pick({"BNS_EGRESS_RELAY_URL": RELAY, "BNS_PARTNER_BASE_URL": BNS})))
        self.assertIsNone(pick({"BNS_PARTNER_BASE_URL": BNS}))

    def test_a_configured_but_invalid_relay_fails_closed_instead_of_going_direct(self):
        for bad in ("", "https://relay.example.com", "http://x.a.run.app"):
            with self.assertRaises(ProbeError):
                pick({"BNS_EGRESS_RELAY_URL": bad, "BNS_PARTNER_BASE_URL": BNS})


class MetadataTokenTests(unittest.TestCase):
    def setUp(self):
        bns_transport._ID_TOKENS.clear()
        self.addCleanup(bns_transport._ID_TOKENS.clear)

    def fake(self, status=200, body=b"eyJ.token.sig", error=None):
        calls = []

        class Response:
            def __init__(self):
                self.status = status

            def read(self, n):
                return body[:n]

        class Connection:
            def __init__(self, host, port, timeout):
                calls.append(("connect", host, port, timeout))

            def request(self, method, path, headers):
                if error:
                    raise error
                calls.append((method, path, headers))

            def getresponse(self):
                return Response()

            def close(self):
                pass
        return Connection, calls

    def test_token_comes_from_the_metadata_server_for_the_relay_audience_and_is_cached(self):
        Connection, calls = self.fake()
        with patch("http.client.HTTPConnection", Connection):
            self.assertEqual(bns_transport._metadata_id_token(RELAY, 2), "eyJ.token.sig")
            self.assertEqual(bns_transport._metadata_id_token(RELAY, 2), "eyJ.token.sig")
        self.assertEqual(calls[0], ("connect", "metadata.google.internal", 80, 2))
        method, path, headers = calls[1]
        self.assertEqual(method, "GET")
        self.assertEqual(path, "/computeMetadata/v1/instance/service-accounts/default/identity?audience="
                         "https%3A%2F%2Fpot-bns-egress-abc123-uw.a.run.app&format=standard")
        self.assertEqual(headers, {"Metadata-Flavor": "Google"})
        self.assertEqual(len(calls), 2)  # second call served from the cache

    def test_missing_or_malformed_tokens_refuse_instead_of_calling_without_identity(self):
        for kwargs in ({"status": 404}, {"body": b""}, {"body": b"has space"}, {"body": b"x" * 8193},
                       {"body": "tök".encode()}, {"error": OSError("timeout")}):
            bns_transport._ID_TOKENS.clear()
            Connection, _ = self.fake(**kwargs)
            with patch("http.client.HTTPConnection", Connection), self.assertRaises(ProbeError) as caught:
                bns_transport._metadata_id_token(RELAY, 2)
            self.assertEqual(caught.exception.code, "bns_relay_identity_unavailable", kwargs)


if __name__ == "__main__":
    unittest.main()
