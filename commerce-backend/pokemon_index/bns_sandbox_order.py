"""Create and reconcile a sandbox order bound to a server-retained quote."""
from __future__ import annotations

import base64
from datetime import datetime, timezone
from functools import lru_cache
from http.client import HTTPException
import hashlib
import hmac
import json
import re
import sys
import threading
import time
from urllib.request import Request

from .bns_transport import ORDER_ID_PATH, UAT_ORIGIN, UAT_RELAY, UUID_PATH, _destination, relay_transport
from .marketplace_crawl import CrawlBlocked, canonical_product_url
from .psa_cert import _response


class SandboxOrderError(ValueError):
    """Stable error suitable for the shopper response; never includes provider content."""
    def __init__(self, code):
        super().__init__(code)
        self.code = code


_ADDRESS_FIELDS = {"recipient_name", "address_line1", "address_line2", "district", "city",
                   "state", "postal_code", "country", "phone_number", "email"}
_ORDER_ERROR_FIELDS = {"quote_id", "delivery_address"} | _ADDRESS_FIELDS | {
    "delivery_address." + name for name in _ADDRESS_FIELDS}


def _log_order_rejection(status, body):
    # Only fixed names may appear in logs. Partner messages and unknown keys can contain PII.
    code, fields = "unknown", set()
    try:
        _, payload = _response({"status": 200, "body": body}, 65536)
        error = payload.get("error")
        if isinstance(error, dict) and error.get("code") == "invalid_request":
            code = "invalid_request"
            details = error.get("details")
            items = details.get("field_errors") if isinstance(details, dict) else None
            if isinstance(items, list):
                for item in items:
                    name = item.get("field") if isinstance(item, dict) else None
                    if isinstance(name, str) and name in _ORDER_ERROR_FIELDS:
                        fields.add(name)
    except (TypeError, ValueError):
        pass
    print(json.dumps({"event": "bns_order_rejected", "status": status, "code": code,
                      "fields": sorted(fields)}), file=sys.stderr, flush=True)


def _quote_id(value):
    return isinstance(value, str) and bool(re.fullmatch(UUID_PATH, value))


def _order_id(value):
    return isinstance(value, str) and bool(re.fullmatch(ORDER_ID_PATH, value))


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
    if (not isinstance(quote, dict) or not _quote_id(quote.get("quote_id")) or not _destination(quote.get("destination"))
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


def _destination_matches(quote, address, *, allow_legacy=False):
    required = {"recipient_name", "address_line1", "city", "postal_code", "country", "email"}
    allowed = required | {"state", "address_line2", "district", "phone_number"}
    if (not isinstance(address, dict) or not required <= address.keys() <= allowed or
            not all(isinstance(v, str) and 0 < len(v) <= 320 and v.strip() and v.isprintable() for v in address.values()) or
            not all(address.get(k) == v for k, v in quote["destination"].items())):
        return False
    if allow_legacy and "phone_number" not in address:
        # A signed status request may describe an order made under the older contract.
        return "district" not in address
    email = address["email"]
    local, _, domain = email.partition("@")
    if (len(email) > 254 or len(local) > 64 or not re.fullmatch(r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*", local) or
            "." not in domain or not all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part)
                                         for part in domain.split(".")) or
            sum(len(address.get(k, "")) for k in ("address_line1", "address_line2", "district")) > 120):
        return False
    phone = address.get("phone_number", "")
    if address["country"] == "HK":
        return ("state" not in address and address["postal_code"] == "000" and
                bool(re.fullmatch(r"\+852[2-9][0-9]{7}", phone)))
    return (bool(re.fullmatch(r"\+1[2-9][0-9]{2}[2-9][0-9]{6}", phone)) and
            bool(re.fullmatch(r"[0-9]{5}(?:-[0-9]{4})?", address["postal_code"])))


def _checkout_payment(data):
    if data["status"] != "CREATED" or not isinstance(data.get("payment"), dict):
        return None
    action = data["payment"].get("next_action")
    if not isinstance(action, dict) or action.get("type") != "redirect_to_url":
        return None
    url, expiry = action.get("url"), action.get("expires_at")
    if (not isinstance(url, str) or len(url) > 2048 or not url.isascii() or
            not re.fullmatch(r"https://test\.adyen\.link/(?![/\\?#])[^\s\\#\x00-\x1f\x7f]+", url) or
            not isinstance(expiry, str) or not re.fullmatch(
                r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])", expiry)):
        return None
    try:
        ends = datetime.fromisoformat(expiry.replace("Z", "+00:00"))
        if ends <= datetime.now(timezone.utc):
            return None
    except (OverflowError, ValueError):
        return None
    return {"next_action": {"type": "redirect_to_url", "url": url, "expires_at": expiry}}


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
            if (status in (400, 422) and request.get_method() == "POST" and
                    request.full_url == UAT_ORIGIN + "/v1/orders"):
                _log_order_rejection(status, raw.get("body"))
            if status in (200, 201, 409, 502, 503):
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
        if (not _order_id(order_id) or (expected_id is not None and order_id != expected_id)
                or not _matches_quote(data, quote) or data.get("delivery_address") != address
                or data.get("status") not in ("CREATED", "IN_PROGRESS", "COMPLETED", "CLOSED")):
            raise SandboxOrderError(failure)
        receipt = {"order_id": order_id, "quote_id": quote["quote_id"], "status": data["status"],
                   "grand_total": dict(quote["grand_total"])}
        # Historical signed lookups have no payment contact associated with them.
        payment = _checkout_payment(data) if "phone_number" in address else None
        if payment:
            receipt["payment"] = payment
        return receipt

    def create(self, reviewed_quote, address):
        reviewed_quote = compact_review(reviewed_quote)
        if not _destination_matches(reviewed_quote, address):
            raise SandboxOrderError("order_quote_invalid")
        status, data = self._call("POST", "/v1/orders", {"orders:write", "orders:read"}, "order_outcome_unknown",
                                  {"quote_id": reviewed_quote["quote_id"], "delivery_address": address})
        if status in (200, 201):
            return self._receipt(data, reviewed_quote, address, "order_outcome_unknown")
        error = data.get("error")
        error = error if isinstance(error, dict) else {}
        details = error.get("details")
        existing = details.get("order_id") if isinstance(details, dict) else None
        code = error.get("code")
        if (status, code) in ((503, "payment_unavailable"), (502, "payment_refused")):
            top_level_id = data.get("order_id")
            if existing is None:
                existing = top_level_id
            if not _order_id(existing) or (top_level_id is not None and top_level_id != existing):
                raise SandboxOrderError("order_outcome_unknown")
            # Both payment errors commit this order. Preserve its ID even if the read
            # fails, without asserting status or amount until a matching read succeeds.
            try:
                receipt = self.read(reviewed_quote, address, existing)
            except SandboxOrderError as exc:
                if exc.code == "order_conflict":
                    raise
                return {"order_id": existing, "quote_id": reviewed_quote["quote_id"], "payment_issue": code}
            if receipt["status"] == "CREATED" and (code == "payment_refused" or "payment" not in receipt):
                receipt.pop("payment", None)
                receipt["payment_issue"] = code
            return receipt
        if status == 409:
            if code == "quote_expired":
                raise SandboxOrderError("quote_expired")
            if code == "quote_already_used" and _order_id(existing):
                try:
                    return self.read(reviewed_quote, address, existing)
                except SandboxOrderError as exc:
                    if exc.code == "order_conflict":
                        raise
                    return {"order_id": existing, "quote_id": reviewed_quote["quote_id"],
                            "payment_issue": "order_lookup_pending"}
        if status in (400, 422):
            raise SandboxOrderError("order_rejected")
        raise SandboxOrderError("order_outcome_unknown")

    def read(self, reviewed_quote, address, order_id):
        reviewed_quote = compact_review(reviewed_quote)
        if not _order_id(order_id) or not _destination_matches(reviewed_quote, address, allow_legacy=True):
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
