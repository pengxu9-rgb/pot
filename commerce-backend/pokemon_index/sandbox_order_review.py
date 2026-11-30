"""Buyer-bound handoff from a reviewed sandbox quote to its single test order."""
import base64
import binascii
import hashlib
import hmac
import json
import re

from .commerce_loop import CommerceError, _time
from .bns_sandbox_order import SandboxOrderError, compact_review

def _encode(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _invalid():
    return CommerceError("order_review_invalid", "Open the reviewed sandbox quote in the same shopper session.", 403)


def synthetic_address(destination):
    country = destination["country"]
    if country == "HK" and set(destination) == {"country"}:
        city, postal = "Hong Kong", "000000"
    elif country == "US" and set(destination) == {"country", "state"} and re.fullmatch(r"[A-Z]{2}", destination["state"]):
        city, postal = "Test City", "00000"
    else:
        raise _invalid()
    return {**destination, "city": city, "postal_code": postal, "recipient_name": "Pot Sandbox Tester",
            "address_line1": "100 Sample Street", "email": "pot-sandbox@example.invalid"}


class SandboxOrderReviews:
    def __init__(self, client, signing_key):
        if not isinstance(signing_key, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", signing_key):
            raise ValueError("configure a dedicated 256-bit sandbox review key")
        self.client = client
        self.key = bytes.fromhex(signing_key)

    def _signature(self, owner, body):
        # A grant remains usable across app instances, but only for its original signed-in buyer.
        message = b"pot.bns.uat.review.v1\0" + owner.encode("ascii") + b"\0" + body.encode("ascii")
        return _encode(hmac.digest(self.key, message, hashlib.sha256))

    def issue(self, owner, result, selection_expires):
        quote = result.get("quote")
        if not quote or result.get("status") != "quote_ready_for_review" or result.get("forwarder", {}).get("id") != "buyship":
            return
        source = quote["listing"]["source"]
        reviewed = quote["buyship"]
        if source not in {"snkrdunk", "mercari"} or "supplier_fee" not in reviewed["components"]:
            return
        projection = compact_review(reviewed)
        confirm_until = min(selection_expires, _time(reviewed["expires_at"]), _time(result["offer"]["fresh_until"]))
        body = _encode(json.dumps([source, confirm_until.isoformat(), projection], separators=(",", ":"), allow_nan=False).encode())
        token = body + "." + self._signature(owner, body)
        if len(token) <= 16384:
            result["sandbox_order_review"] = token

    def run(self, loop, owner, payload, *, lookup):
        if not isinstance(payload, dict):
            raise _invalid()
        if lookup:
            if set(payload) != {"review", "order_id", "receipt_proof"} or not isinstance(payload["order_id"], str):
                raise _invalid()
        elif (set(payload) not in ({"review", "confirmed"}, {"review", "confirmed", "retry"})
              or payload.get("confirmed") is not True or "retry" in payload and payload["retry"] is not True):
            raise _invalid()
        token = payload["review"]
        if not isinstance(token, str) or len(token) > 16384 or not re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}", token):
            raise _invalid()
        body, sig = token.split(".")
        if not hmac.compare_digest(self._signature(owner, body), sig):
            raise _invalid()
        try:
            source, confirm_until, quote = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        except (ValueError, TypeError, binascii.Error):
            raise _invalid() from None
        loop._source_allowed(source, handoff=True)
        address = synthetic_address(quote["destination"])
        try:
            if lookup:
                proof = payload["receipt_proof"]
                if not isinstance(proof, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", proof):
                    raise _invalid()
                if not hmac.compare_digest(proof, self.receipt_proof(sig, payload["order_id"])):
                    raise _invalid()
                receipt = self.client.read(quote, address, payload["order_id"])
            else:
                if _time(confirm_until) <= _time(loop.now()):
                    if not payload.get("retry"):
                        raise CommerceError("quote_expired", "The sandbox review expired before confirmation.", 409)
                    # A stale review may recover an existing order, never start another.
                    self.client.confirm_ordered_quote(quote)
                receipt = self.client.create(quote, address)
            return {**receipt, "receipt_proof": self.receipt_proof(sig, receipt["order_id"])}
        except SandboxOrderError as exc:
            code = exc.code
            status = {"order_rate_limited": 429, "order_rejected": 422, "quote_expired": 409,
                      "order_conflict": 409, "order_scope_unavailable": 503, "order_disabled": 503}.get(code, 502)
            raise CommerceError(code, "Buy&Ship sandbox order request could not be completed.", status) from None

    def receipt_proof(self, review_signature, order_id):
        binding = json.dumps([review_signature, order_id], separators=(",", ":")).encode()
        return _encode(hmac.digest(self.key, b"pot.bns.uat.receipt.v1\0" + binding, hashlib.sha256))
