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
            self.assertEqual(max_bytes, 65536)
            self.assertTrue(4.9 < timeout <= 5, timeout)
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
                    "https://other-service-abc123-uw.a.run.app", "https://pot-bns-egressx.a.run.app",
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


    def test_the_id_token_fetch_comes_out_of_the_call_budget(self):
        clock = iter([100.0, 101.5])
        with patch.object(bns_transport.time, "monotonic", lambda: next(clock)):
            self.transport(request("/v1/quotes"), timeout=5, max_bytes=1)
        self.assertAlmostEqual(self.sent[-1][1], 3.5)
        clock = iter([100.0, 106.0])
        with patch.object(bns_transport.time, "monotonic", lambda: next(clock)), self.assertRaises(ProbeError) as caught:
            self.transport(request("/v1/quotes"), timeout=5, max_bytes=1)
        self.assertEqual(caught.exception.code, "bns_request_deadline")
        self.assertEqual(len(self.sent), 1)


class RelayErrorTests(unittest.TestCase):
    """The relay's own refusals are reported as relay problems, never as Buy&Ship's answers."""

    def send(self, status, headers, *, relay):
        class Response:
            def __init__(self):
                self.status = status

            def getheader(self, name, default=None):
                return {k.lower(): v for k, v in headers.items()}.get(name.lower(), default)

            def read(self, n):
                return b'{"error":{"code":"relay_upstream_unreachable","reason_codes":[],"retryable":true}}'[:n]

        class Connection:
            def __init__(self, *a, **kw):
                pass

            def request(self, *a, **kw):
                pass

            def getresponse(self):
                return Response()

            def close(self):
                pass
        with patch.object(bns_transport, "_PinnedHTTPS", Connection):
            return bns_transport._bns_https(request("/v1/quotes", url=RELAY), timeout=5, max_bytes=1024, relay=relay)

    def test_marked_relay_errors_become_relay_refusals(self):
        from pokemon_index.bns_errors import refusal
        for status, code in ((504, "bns_relay_unavailable"), (502, "bns_relay_unavailable"),
                             (421, "bns_relay_refused"), (413, "bns_relay_refused"), (404, "bns_relay_refused")):
            with self.assertRaises(ProbeError) as caught:
                self.send(status, {"Content-Type": "application/json", "X-Pot-Relay-Error": "x"}, relay=True)
            self.assertEqual(caught.exception.code, code)
            self.assertEqual(refusal(code)["code"], code)  # a registered refusal, not the generic fallback
        self.assertTrue(refusal("bns_relay_unavailable")["retryable"])
        self.assertFalse(refusal("bns_relay_refused")["retryable"])
        self.assertEqual(refusal("bns_relay_identity_unavailable")["code"], "bns_relay_identity_unavailable")
        self.assertEqual(refusal("approved_bns_relay_required")["code"], "approved_bns_relay_required")

    def test_unmarked_answers_and_direct_calls_are_read_as_before(self):
        self.assertEqual(self.send(504, {"Content-Type": "application/json"}, relay=True)["status"], 504)
        self.assertEqual(self.send(504, {"Content-Type": "application/json", "X-Pot-Relay-Error": "x"}, relay=False)["status"], 504)

    def test_the_default_relay_send_marks_itself_as_the_relay(self):
        seen = []
        with patch.object(bns_transport, "_bns_https", lambda req, **kw: (seen.append(kw), {"status": 200, "body": b"{}"})[1]):
            relay_transport(RELAY, BNS, id_token=lambda a, t: "ID")(request("/v1/quotes"), timeout=5, max_bytes=1)
        self.assertTrue(seen[0]["relay"])


class RefusalContractParityTests(unittest.TestCase):
    """Pot's JS validator accepts exactly the refusals the Python side can produce."""

    def test_python_and_js_refusal_tables_match(self):
        import json
        import pathlib
        import shutil
        import subprocess
        from pokemon_index import bns_errors
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not installed")
        module = pathlib.Path(__file__).resolve().parents[2] / "src/lib/pokemon/bnsPreview.cjs"
        out = subprocess.run([node, "-e", "const m=require(process.argv[1]);"
                              "process.stdout.write(JSON.stringify({messages:m.MESSAGES,retryable:m._RETRYABLE}))",
                              str(module)], capture_output=True, text=True, timeout=30, check=True).stdout
        js = json.loads(out)
        self.assertEqual(js["messages"], bns_errors.MESSAGES)
        self.assertEqual(sorted(js["retryable"]), sorted(bns_errors._RETRYABLE))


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
