"""Create and reconcile a sandbox order bound to a server-retained quote."""
from __future__ import annotations

import base64
from datetime import datetime
from functools import lru_cache
from http.client import HTTPException
import hashlib
import hmac
import json
import re
import threading
import time
from urllib.request import Request

from .bns_transport import UAT_ORIGIN, UAT_RELAY, UUID_PATH, _destination, relay_transport
from .marketplace_crawl import CrawlBlocked, canonical_product_url
from .psa_cert import _response


class SandboxOrderError(ValueError):
    """Stable error suitable for the shopper response; never includes provider content."""
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _id(value):
    return isinstance(value, str) and bool(re.fullmatch(UUID_PATH, value))


_COMPONENTS = {"items", "supplier_fee", "local_shipping", "international_shipping",
               "duties", "bns_service_fee"}


def _money(value, currency):
    return (isinstance(value, dict) and set(value) == {"currency", "subunit_amount"} and
            value["currency"] == currency and type(value["subunit_amount"]) is int and
            0 <= value["subunit_amount"] <= 2**53 - 1)


_ITEM_FIELDS = ("reference_id", "variant_key", "url", "variant_options", "unit_price", "item_total", "supplier_fee", "quantity")
_BASIC_FIELDS = ("quote_id", "currency", "grand_total", "destination", "expires_at")
_COMPACT_FIELDS = {*_BASIC_FIELDS, "evidence_digest"}


def _quote_basics(quote):
    if (not isinstance(quote, dict) or not _id(quote.get("quote_id")) or not _destination(quote.get("destination"))
            or not isinstance(quote.get("currency"), str) or not re.fullmatch(r"[A-Z]{3}", quote["currency"])
            or not _money(quote.get("grand_total"), quote["currency"])):
        raise SandboxOrderError("order_quote_invalid")
    try:
        expiry = datetime.fromisoformat(quote["expires_at"].replace("Z", "+00:00"))
        if expiry.utcoffset() is None:
            raise ValueError("timezone required")
    except (ValueError, KeyError, AttributeError, TypeError):
        raise SandboxOrderError("order_quote_invalid") from None


def _evidence_digest(item, totals, currency):
    """Canonical single-copy identity and price binding. Ignore provider display fields."""
    if (not isinstance(totals, dict) or set(totals) != _COMPONENTS | {"grand_total"} or
            not all(_money(v, currency) for v in totals.values()) or
            sum(totals[k]["subunit_amount"] for k in _COMPONENTS) != totals["grand_total"]["subunit_amount"] or
            not isinstance(item, dict) or type(item.get("quantity")) is not int or item["quantity"] != 1 or
            not all(isinstance(item.get(k), str) and item[k] for k in ("reference_id", "variant_key", "url")) or
            not isinstance(item.get("variant_options"), dict) or
            not all(isinstance(k, str) and isinstance(v, str) for k, v in item["variant_options"].items()) or
            not all(_money(item.get(k), currency) for k in ("item_total", "unit_price", "supplier_fee")) or
            item["item_total"] != item["unit_price"] or item["item_total"] != totals["items"] or
            item["supplier_fee"] != totals["supplier_fee"]):
        raise SandboxOrderError("order_quote_invalid")
    canonical_item = {k: item[k] for k in _ITEM_FIELDS}
    try:
        canonical_item["url"] = canonical_product_url(item["url"])[2]
    except CrawlBlocked:
        raise SandboxOrderError("order_quote_invalid") from None
    canonical = {"item": canonical_item, "totals": totals}
    encoded = json.dumps(canonical, separators=(",", ":"), sort_keys=True, ensure_ascii=True).encode("ascii")
    return hashlib.sha256(encoded).hexdigest()


def compact_review(quote):
    """Retain only the order summary and a digest of the exact listing, variant and fee lines."""
    _quote_basics(quote)
    if set(quote) == _COMPACT_FIELDS:
        if not isinstance(quote["evidence_digest"], str) or not re.fullmatch(r"[a-f0-9]{64}", quote["evidence_digest"]):
            raise SandboxOrderError("order_quote_invalid")
        return {k: quote[k] for k in _COMPACT_FIELDS}
    components = quote.get("components")
    if not isinstance(components, dict) or set(components) != _COMPONENTS:
        raise SandboxOrderError("order_quote_invalid")
    totals = {**components, "grand_total": quote["grand_total"]}
    item = {"reference_id": quote.get("reference_id"), "variant_key": quote.get("variant_key"),
            "variant_options": quote.get("variant_options"), "url": quote.get("canonical_url"), "quantity": 1,
            "unit_price": quote.get("unit_price"), "item_total": components["items"],
            "supplier_fee": components["supplier_fee"]}
    return {**{k: quote[k] for k in _BASIC_FIELDS}, "evidence_digest": _evidence_digest(item, totals, quote["currency"])}


def _destination_matches(quote, address):
    required = {"recipient_name", "address_line1", "city", "postal_code", "country", "email"}
    return (isinstance(address, dict) and required <= set(address) <= required | {"state", "address_line2"} and
            all(isinstance(v, str) and 0 < len(v) <= 320 for v in address.values()) and
            all(address.get(k) == v for k, v in quote["destination"].items()))


def _matches_quote(reply, quote):
    if not isinstance(reply, dict) or reply.get("quote_id") != quote["quote_id"] or reply.get("currency") != quote["currency"]:
        return False
    totals, items = reply.get("totals"), reply.get("items")
    if not isinstance(items, list) or len(items) != 1 or not isinstance(totals, dict) or totals.get("grand_total") != quote["grand_total"]:
        return False
    try:
        digest = _evidence_digest(items[0], totals, quote["currency"])
    except SandboxOrderError:
        return False
    return hmac.compare_digest(quote["evidence_digest"], digest)


class SandboxOrderClient:
    def __init__(self, client_id, secret, transport):
        self._basic = "Basic " + base64.b64encode(f"{client_id}:{secret}".encode()).decode("ascii")
        self._transport = transport
        self._lock = threading.Lock()
        self._token = ""
        self._expires = 0
        self._scopes = set()

    def _send(self, request, failure):
        try:
            raw = self._transport(request, timeout=10, max_bytes=65536)
            status = raw["status"]
            if type(status) is not int:
                raise ValueError("invalid status")
            if status in (200, 201, 409):
                _, payload = _response({"status": 200, "body": raw.get("body")}, 65536)
                return status, payload
            return status, {}
        except (OSError, HTTPException, ValueError, KeyError, TypeError):
            raise SandboxOrderError(failure) from None

    def _authenticate(self, required):
        with self._lock:
            if time.monotonic() >= self._expires:
                request = Request(UAT_ORIGIN + "/v1/oauth/token", data=b"grant_type=client_credentials",
                                  headers={"Authorization": self._basic, "Accept": "application/json",
                                           "Content-Type": "application/x-www-form-urlencoded"}, method="POST")
                status, obj = self._send(request, "order_auth_unavailable")
                if status == 429:
                    raise SandboxOrderError("order_rate_limited")
                if status in (401, 403):
                    raise SandboxOrderError("order_scope_unavailable")
                if status != 200:
                    raise SandboxOrderError("order_auth_unavailable")
                token, ttl, scopes = obj.get("access_token"), obj.get("expires_in"), obj.get("scope")
                if (not isinstance(token, str) or not re.fullmatch(r"[!-~]{1,8192}", token)
                        or type(ttl) is not int or ttl < 1 or not isinstance(scopes, str)
                        or str(obj.get("token_type", "")).lower() != "bearer"):
                    raise SandboxOrderError("order_auth_unavailable")
                self._token, self._scopes = token, set(scopes.split())
                self._expires = time.monotonic() + max(0, min(ttl, 3600) - 30)
            if not required <= self._scopes:
                raise SandboxOrderError("order_scope_unavailable")
            return self._token

    def _call(self, method, path, required, failure, body=None):
        data = None if body is None else json.dumps(body, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        for attempt in range(2):
            token = self._authenticate(required)
            headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
            if data is not None:
                headers["Content-Type"] = "application/json"
            status, payload = self._send(Request(UAT_ORIGIN + path, data=data, method=method, headers=headers), failure)
            if status == 401 and attempt == 0:
                with self._lock:
                    if self._token == token:
                        self._expires = 0
                continue
            if status in (401, 403, 404):
                raise SandboxOrderError("order_scope_unavailable")
            if status == 429:
                raise SandboxOrderError("order_rate_limited")
            return status, payload

    def _receipt(self, data, quote, address, failure, expected_id=None):
        order_id = data.get("order_id")
        if (not _id(order_id) or (expected_id is not None and order_id != expected_id)
                or not _matches_quote(data, quote) or data.get("delivery_address") != address
                or data.get("status") not in ("CREATED", "IN_PROGRESS", "COMPLETED", "CLOSED")):
            raise SandboxOrderError(failure)
        return {"order_id": order_id, "quote_id": quote["quote_id"], "status": data["status"],
                "grand_total": dict(quote["grand_total"])}

    def create(self, reviewed_quote, address):
        reviewed_quote = compact_review(reviewed_quote)
        if not _destination_matches(reviewed_quote, address):
            raise SandboxOrderError("order_quote_invalid")
        status, data = self._call("POST", "/v1/orders", {"orders:write", "orders:read"}, "order_outcome_unknown",
                                  {"quote_id": reviewed_quote["quote_id"], "delivery_address": address})
        if status in (200, 201):
            return self._receipt(data, reviewed_quote, address, "order_outcome_unknown")
        if status == 409:
            error = data.get("error")
            if isinstance(error, dict) and error.get("code") == "quote_expired":
                raise SandboxOrderError("quote_expired")
            if isinstance(error, dict) and error.get("code") == "quote_already_used":
                details = error.get("details")
                existing = details.get("order_id") if isinstance(details, dict) else None
                if _id(existing):
                    try:
                        return self.read(reviewed_quote, address, existing)
                    except SandboxOrderError as exc:
                        if exc.code == "order_conflict":
                            raise
                        raise SandboxOrderError("order_outcome_unknown") from None
        if status in (400, 422):
            raise SandboxOrderError("order_rejected")
        raise SandboxOrderError("order_outcome_unknown")

    def read(self, reviewed_quote, address, order_id):
        reviewed_quote = compact_review(reviewed_quote)
        if not _id(order_id) or not _destination_matches(reviewed_quote, address):
            raise SandboxOrderError("order_quote_invalid")
        status, data = self._call("GET", "/v1/orders/" + order_id, {"orders:read"}, "order_read_unavailable")
        if status != 200:
            raise SandboxOrderError("order_read_unavailable")
        return self._receipt(data, reviewed_quote, address, "order_conflict", expected_id=order_id)

    def confirm_ordered_quote(self, reviewed_quote):
        """A stale review may replay only when Buy&Ship confirms that the matching quote is already ordered."""
        reviewed_quote = compact_review(reviewed_quote)
        status, data = self._call("GET", "/v1/quotes/" + reviewed_quote["quote_id"], {"quotes:read"},
                                  "order_read_unavailable")
        if status == 409 and isinstance(data.get("error"), dict) and data["error"].get("code") == "quote_expired":
            raise SandboxOrderError("quote_expired")
        if status != 200 or data.get("status") != "ORDERED" or not _matches_quote(data, reviewed_quote):
            raise SandboxOrderError("order_read_unavailable")
        try:
            expiry = datetime.fromisoformat(data["expires_at"].replace("Z", "+00:00"))
            expected = datetime.fromisoformat(reviewed_quote["expires_at"].replace("Z", "+00:00"))
            valid = expiry == expected
        except (KeyError, AttributeError, ValueError, TypeError):
            valid = False
        if not valid or data.get("destination") != reviewed_quote["destination"]:
            raise SandboxOrderError("order_read_unavailable")
        return True


@lru_cache(maxsize=1)
def _client(relay, client_id, secret):
    return SandboxOrderClient(client_id, secret, relay_transport(relay, UAT_ORIGIN, sandbox_orders=True))


def sandbox_order_client(env):
    if (env.get("POT_BNS_SANDBOX_ORDERS_ENABLED") != "true" or
            env.get("BNS_PARTNER_BASE_URL") != UAT_ORIGIN or env.get("BNS_EGRESS_RELAY_URL") != UAT_RELAY or
            not all(env.get(k) for k in ("BNS_PARTNER_CLIENT_ID", "BNS_PARTNER_CLIENT_SECRET"))):
        raise SandboxOrderError("order_disabled")
    return _client(UAT_RELAY, env["BNS_PARTNER_CLIENT_ID"], env["BNS_PARTNER_CLIENT_SECRET"])
