"""Shared Buy&Ship transport. Quote workers allow one resolve and one quote.

Sandbox order requests require the separately enabled UAT relay client.
Callers enforce a process wall limit for DNS and slow response streams.
"""
from __future__ import annotations

import ipaddress
import math
import re
import ssl
import time
from urllib.parse import quote, urlsplit
from urllib.request import Request

from .bns_errors import BNSRefusal, refusal, sanitize_provider_error
from .marketplace_crawl import _PinnedHTTPS
from .psa_cert import _response

UAT_ORIGIN = "https://u2p-api-uat.buyandship.ai"
UAT_RELAY = "https://pot-bns-egress-388293626878.us-west1.run.app"
ORDER_RELAY_REVISION = "https://sandbox-orders---pot-bns-egress-388293626878.us-west1.run.app"
UUID_PATH = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
ORDER_ID_PATH = rf"(?:{UUID_PATH}|[A-Z0-9]{{7}})"
BNS_PATHS = ("/v1/oauth/token", "/v1/products/resolve", "/v1/quotes")
# How long one Buy&Ship call may take, and all three together. In the sandbox on 2026-11-20 a first-time product
# resolve took 5.3 s and a quote 5.6 s, so 5 s per call was too short. The preview workers (WORKER_SECONDS) also allow
# 18 s, but inside a chat handoff (commerce_loop.HANDOFF_SECONDS, 22 s) the marketplace refresh runs first, so after a
# slow refresh the caller's deadline leaves less than 18 s. The egress relay's own limit for these calls (relay.cjs
# ROUTES) must stay longer than BNS_REQUEST_SECONDS.
BNS_REQUEST_SECONDS = 10
BNS_TOTAL_SECONDS = 18


def _destination(value):
    import re
    if not isinstance(value, dict) or set(value) - {"country", "state"}:
        return False
    return (value.get("country") == "HK" and set(value) == {"country"}
            or value.get("country") == "US" and set(value) == {"country", "state"}
            and isinstance(value["state"], str) and bool(re.fullmatch(r"[A-Z]{2}", value["state"])))


class ProbeError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def _base_url(value):
    if not isinstance(value, str) or len(value) > 2048:
        raise ProbeError("approved_bns_endpoint_required")
    p = urlsplit(value)
    if (p.scheme != "https" or not p.hostname or p.username or p.password or p.query or p.fragment or p.path not in {"", "/"}
            or p.port not in (None, 443) or p.hostname in {"localhost", "metadata.google.internal"}
            or any(p.hostname.endswith(suffix) for suffix in (".local", ".internal", ".invalid"))):
        raise ProbeError("approved_bns_endpoint_required")
    try:
        address = ipaddress.ip_address(p.hostname)
    except ValueError:
        address = None
    if address is not None and not address.is_global:
        raise ProbeError("approved_bns_endpoint_required")
    return value.rstrip("/")


def _bns_https(request, *, timeout, max_bytes, relay=False):
    """Pinned public DNS, verified TLS, caller-selected method; redirects are never followed.

    Through the relay, an answer marked X-Pot-Relay-Error is the relay's own refusal, never Buy&Ship's.
    """
    p = urlsplit(request.full_url)
    connection = _PinnedHTTPS(p.hostname, port=p.port or 443, timeout=timeout, context=ssl.create_default_context())
    try:
        connection.request(request.get_method(), p.path, body=request.data, headers=dict(request.header_items()))
        response = connection.getresponse()
        if relay and response.getheader("X-Pot-Relay-Error") is not None:
            raise ProbeError("bns_relay_unavailable" if response.status in {502, 504} else "bns_relay_refused")
        if response.status not in {200, 201, 400, 401, 403, 404, 409, 422, 424, 429, 500, 502, 503, 504}:
            # Never consume redirect bodies or follow their locations.
            return {"status": response.status, "body": b""}
        if response.getheader("Content-Type", "").split(";")[0].strip().lower() not in {"application/json", "text/json"}:
            if response.status not in {200, 201}:
                return {"status": response.status, "body": b""}
            raise ProbeError("bns_response_invalid")
        return {"status": response.status, "body": response.read(max_bytes + 1)}
    finally:
        connection.close()


RELAY_ENV = "BNS_EGRESS_RELAY_URL"
_ID_TOKENS = {}


def _relay_url(value):
    """The Pot BNS egress relay: a Cloud Run service whose outbound traffic leaves from Pot's reserved address."""
    try:
        base = _base_url(value)
    except ProbeError:
        raise ProbeError("approved_bns_relay_required") from None
    host = urlsplit(base).hostname
    if not (host.startswith("pot-bns-egress-") and host.endswith(".run.app")):
        raise ProbeError("approved_bns_relay_required")
    return base


def _metadata_id_token(audience, timeout):
    """A Google-signed ID token for the relay, from this instance's metadata server; cached for 30 minutes."""
    import http.client
    cached, now = _ID_TOKENS.get(audience), time.monotonic()
    if cached and cached[1] > now:
        return cached[0]
    connection = http.client.HTTPConnection("metadata.google.internal", 80, timeout=timeout)
    try:
        connection.request("GET", "/computeMetadata/v1/instance/service-accounts/default/identity?audience="
                           + quote(audience, safe="") + "&format=standard", headers={"Metadata-Flavor": "Google"})
        response = connection.getresponse()
        body = response.read(8193) if response.status == 200 else b""
    except OSError:
        raise ProbeError("bns_relay_identity_unavailable") from None
    finally:
        connection.close()
    try:
        token = body.decode("ascii").strip()
    except UnicodeDecodeError:
        token = ""
    if not 1 <= len(token) <= 8192 or any(not 33 <= ord(c) <= 126 for c in token):
        raise ProbeError("bns_relay_identity_unavailable")
    _ID_TOKENS[audience] = (token, now + 1800)
    return token


def relay_transport(relay_url, upstream_base, *, send=None, id_token=None, sandbox_orders=False):
    """Forward allowlisted calls through the designated egress relay.

    Buy&Ship's own Authorization header is kept; Cloud Run IAM reads X-Serverless-Authorization. The relay
    refuses a request whose X-Pot-Bns-Host differs from the host it is configured for.
    """
    relay, upstream = _relay_url(relay_url), urlsplit(_base_url(upstream_base))
    if sandbox_orders and (relay != UAT_RELAY or upstream.geturl() != UAT_ORIGIN):
        raise ProbeError("approved_bns_relay_required")
    # Traffic tags share their service's IAM audience. Ordinary quote previews
    # address the service; only the sandbox order client addresses its tagged revision.
    endpoint = ORDER_RELAY_REVISION if sandbox_orders else relay

    def transport(request, *, timeout, max_bytes):
        p = urlsplit(request.full_url)
        method = request.get_method()
        allowed = method == "POST" and p.path in BNS_PATHS
        if sandbox_orders:
            allowed = allowed or (method == "POST" and p.path == "/v1/orders") or (
                method == "GET" and request.data is None and (
                    re.fullmatch(r"/v1/orders/" + ORDER_ID_PATH, p.path) or re.fullmatch(r"/v1/quotes/" + UUID_PATH, p.path)))
        if (request.full_url != upstream.geturl() + p.path or not allowed):
            raise ProbeError("bns_request_budget_or_route")
        headers = {k: v for k, v in request.header_items()
                   if k.lower() not in {"host", "x-serverless-authorization", "x-pot-bns-host"}}
        started = time.monotonic()
        headers["X-Serverless-Authorization"] = "Bearer " + (id_token or _metadata_id_token)(relay, min(2, timeout))
        headers["X-Pot-Bns-Host"] = upstream.hostname
        # The ID-token fetch spends part of this call's budget; the send gets only what is left.
        remaining = timeout - (time.monotonic() - started)
        if remaining <= 0:
            raise ProbeError("bns_request_deadline")
        relayed = Request(endpoint + p.path, data=request.data, headers=headers, method=method)
        if send is None:
            return _bns_https(relayed, timeout=remaining, max_bytes=max_bytes, relay=True)
        return send(relayed, timeout=remaining, max_bytes=max_bytes)
    return transport


def bns_transport(env, transport=None):
    """The configured transport: an injected one (tests), the relay when configured, otherwise direct."""
    if transport is not None:
        return transport
    if RELAY_ENV in env:
        return relay_transport(env[RELAY_ENV], env["BNS_PARTNER_BASE_URL"])
    return None


class OneShotBNSSender:
    """One OAuth, one resolve, one quantity-one quote; no auth retry or redirects.

    Callers additionally kill their workers on a wall deadline, covering DNS,
    slow headers/body and DB waits that per-socket timeouts cannot bound.
    """
    def __init__(self, base_url, *, authorized=False, transport=None, monotonic=time.monotonic,
                 deadline=None, before_request=None):
        self.base_url = _base_url(base_url)
        self.authorized = authorized is True
        self.transport, self.monotonic = transport or _bns_https, monotonic
        self.started = monotonic()
        if deadline is not None and (type(deadline) not in (int, float) or not math.isfinite(deadline)):
            raise ProbeError("bns_request_deadline")
        total = self.started + BNS_TOTAL_SECONDS
        self.deadline = min(total, deadline) if deadline is not None else total
        self.requests = []
        self.before_request = before_request

    def __call__(self, request):
        if not self.authorized:
            raise ProbeError("live_not_authorized")
        instant = self.monotonic()
        elapsed, remaining = instant - self.started, self.deadline - instant
        if elapsed < 0 or remaining <= 0:
            raise ProbeError("bns_request_deadline")
        index = len(self.requests)
        if (index >= len(BNS_PATHS) or request.full_url != self.base_url + BNS_PATHS[index]
                or request.get_method() != "POST" or not isinstance(request.data, bytes)
                or len(request.data) > 16384):
            raise ProbeError("bns_request_budget_or_route")
        if index == 2:
            _, payload = _response({"status": 200, "body": request.data}, 16384)
            if (not isinstance(payload.get("items"), list) or len(payload["items"]) != 1
                    or type(payload["items"][0].get("quantity")) is not int
                    or payload["items"][0]["quantity"] != 1 or not _destination(payload.get("destination"))):
                raise ProbeError("single_quote_only")
        if self.before_request is not None:
            self.before_request()
        # Local permission/DB checks can wait too. Re-evaluate the deadline
        # after the guard so it cannot permit a late provider dispatch.
        remaining = self.deadline - self.monotonic()
        if remaining <= 0:
            raise ProbeError("bns_request_deadline")
        self.requests.append(BNS_PATHS[index])
        try:
            reply = self.transport(request, timeout=min(BNS_REQUEST_SECONDS, remaining), max_bytes=65536)
        except TimeoutError:
            # A call that runs out of time is a time limit, which the shopper can retry, not an unreadable answer.
            raise ProbeError("bns_request_deadline") from None
        status = reply.get("status") if isinstance(reply, dict) else None
        if status != 200:
            if self.monotonic() >= self.deadline:
                raise ProbeError("bns_request_deadline")
            fallback = ("bns_access_rejected" if status in {401, 403} else
                        "bns_rate_limited" if status == 429 else "bns_http_rejected")
            body = reply.get("body") if isinstance(reply, dict) else None
            if body in (None, b"", ""):
                raise BNSRefusal(refusal(fallback))
            try:
                # Reuse the existing byte/depth/duplicate-key/finite-number
                # parser while preserving the original HTTP status separately.
                _, payload = _response({"status": 200, "body": body}, 65536)
            except Exception:
                raise BNSRefusal(refusal("bns_response_invalid")) from None
            raise BNSRefusal(sanitize_provider_error(status, payload, stage=("oauth", "resolve", "quote")[index]))
        try:
            _, payload = _response(reply, 65536)
            if index == 0:
                token = payload.get("access_token")
                if not isinstance(token, str) or not 1 <= len(token) <= 8192 or any(not 33 <= ord(c) <= 126 for c in token):
                    raise ValueError("invalid token")
        except Exception:
            raise ProbeError("bns_response_invalid") from None
        if self.monotonic() >= self.deadline:
            raise ProbeError("bns_request_deadline")
        return 200, payload
