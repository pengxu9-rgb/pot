"""Buyer-bound handoff from a reviewed sandbox quote to its single test order."""
import base64
import binascii
import hashlib
import hmac
import json
import re

from .commerce_loop import CommerceError, _time
from .bns_sandbox_order import SandboxOrderError, compact_review, _destination_matches


# Synthetic US recipients still need a postal code in the quoted state.
_TEST_POSTAL_CODES = {
    "AL": "36104", "AK": "99501", "AZ": "85003", "AR": "72201", "CA": "90001",
    "CO": "80202", "CT": "06103", "DE": "19901", "DC": "20001", "FL": "32301",
    "GA": "30303", "HI": "96813", "ID": "83702", "IL": "62701", "IN": "46204",
    "IA": "50309", "KS": "66603", "KY": "40601", "LA": "70802", "ME": "04330",
    "MD": "21401", "MA": "02108", "MI": "48933", "MN": "55102", "MS": "39201",
    "MO": "65101", "MT": "59601", "NE": "68508", "NV": "89701", "NH": "03301",
    "NJ": "08608", "NM": "87501", "NY": "10001", "NC": "27601", "ND": "58501",
    "OH": "43215", "OK": "73102", "OR": "97301", "PA": "17101", "RI": "02903",
    "SC": "29201", "SD": "57501", "TN": "37219", "TX": "78701", "UT": "84111",
    "VT": "05602", "VA": "23219", "WA": "98501", "WV": "25301", "WI": "53703",
    "WY": "82001", "PR": "00901", "GU": "96910", "VI": "00801", "AS": "96799", "MP": "96950",
}


def _encode(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _invalid():
    return CommerceError("order_review_invalid", "Open the reviewed sandbox quote in the same shopper session.", 403)


def synthetic_address(destination, *, email="pot-sandbox@example.invalid", phone_us="+14155550123", phone_hk=None):
    if destination.get("country") == "HK":
        city, postal, phone = "Hong Kong", "000", phone_hk
    elif destination.get("country") == "US":
        city = "Los Angeles" if destination.get("state") == "CA" else "Test City"
        postal, phone = _TEST_POSTAL_CODES.get(destination.get("state")), phone_us
    else:
        return None
    address = {**destination, "city": city, "postal_code": postal, "recipient_name": "Pot Sandbox Tester",
               "address_line1": "100 Sample Street", "email": email, "phone_number": phone}
    return address if _destination_matches({"destination": destination}, address) else None


def _legacy_address(destination):
    hong_kong = destination["country"] == "HK"
    return {**destination, "city": "Hong Kong" if hong_kong else "Test City",
            "postal_code": "000000" if hong_kong else "00000", "recipient_name": "Pot Sandbox Tester",
            "address_line1": "100 Sample Street", "email": "pot-sandbox@example.invalid"}


_INVITED_HK_ENV = "POT_BNS_INVITED_HK_FIXTURES"
_LEGACY_INVITED_HK = ("example.invalid", "+85255550000")


def _hk_fixture(value):
    if not isinstance(value, dict) or set(value) != {"mail_domain", "phone"}:
        return None
    domain, phone = value["mail_domain"], value["phone"]
    if not isinstance(domain, str) or not isinstance(phone, str):
        return None
    labels = domain.split(".")
    if (len(domain) > 225 or len(labels) < 2 or not re.fullmatch(r"[a-z]{2,63}", labels[-1])
            or labels[-1] in {"example", "invalid", "test", "localhost", "local", "internal", "onion"}
            or ".".join(labels[-2:]) in {"example.com", "example.org", "example.net"}
            or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)
            or not re.fullmatch(r"\+852[2-9][0-9]{7}", phone) or phone.startswith("+8525555")):
        return None
    return domain, phone


def _hk_fixtures(raw):
    if not raw:
        return None, ()
    try:
        spec = json.loads(raw)
    except (TypeError, ValueError):
        return None, ()
    if not isinstance(spec, dict) or set(spec) - {"active", "retired"}:
        return None, ()
    retired = spec.get("retired", [])
    if not isinstance(retired, list):
        return None, ()
    return _hk_fixture(spec.get("active")), tuple(f for row in retired if (f := _hk_fixture(row)))


class SandboxOrderReviews:
    def __init__(self, client, signing_key, *, recipient_env=None):
        if not isinstance(signing_key, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", signing_key):
            raise ValueError("configure a dedicated 256-bit sandbox review key")
        self.client = client
        self.key = bytes.fromhex(signing_key)
        env = recipient_env if recipient_env is not None else {}
        self.invited = env.get("POT_BNS_INVITED_SANDBOX_ORDERS") == "true"
        self.recipient_owner = env.get("POT_BNS_TEST_RECIPIENT_OWNER")
        self.recipient = {"email": env.get("POT_BNS_TEST_RECIPIENT_EMAIL", "pot-sandbox@example.invalid"),
                          "phone_us": env.get("POT_BNS_TEST_PHONE_US", "+14155550123"),
                          "phone_hk": env.get("POT_BNS_TEST_PHONE_HK")}
        configured_contact = any(key in env for key in
            ("POT_BNS_TEST_RECIPIENT_EMAIL", "POT_BNS_TEST_PHONE_US", "POT_BNS_TEST_PHONE_HK"))
        self.owner_required = configured_contact or self.recipient_owner is not None

        if self.invited and self.owner_required:
            raise ValueError("invited sandbox ordering requires generated recipients only")

        if _INVITED_HK_ENV in env and not self.invited:
            raise ValueError("HK invitation fixtures require invited sandbox ordering")
        self.hk_active, self.hk_retired = _hk_fixtures(env.get(_INVITED_HK_ENV))

    def _address(self, owner, destination, *, hk_fixture=None):
        if not self.invited:
            return synthetic_address(destination, **self.recipient)
        label = hmac.digest(self.key, b"pot.bns.uat.fixture.v1\0" + owner.encode("ascii"), hashlib.sha256).hex()[:24]
        domain, phone = "example.invalid", None
        if destination.get("country") == "HK":
            profile = hk_fixture or self.hk_active
            if not profile:
                return None
            domain, phone = profile
        address = synthetic_address(destination, email=f"pot-{label}@{domain}",
                                    phone_us="+14155550123", phone_hk=phone)
        if address is not None:
            address["address_line1"] = f"100 Pot Test Street Unit {label}"
            address["recipient_name"] = f"Pot Tester {label[:8]}"
        return address

    def _authorized(self, owner):
        if self.invited:
            return isinstance(owner, str) and re.fullmatch(r"[0-9a-f]{64}", owner) is not None
        return not self.owner_required or (isinstance(self.recipient_owner, str)
            and bool(re.fullmatch(r"[0-9a-f]{64}", self.recipient_owner))
            and hmac.compare_digest(self.recipient_owner, owner))

    def _signature(self, owner, body):
        # A grant remains usable across app instances, but only for its original signed-in buyer.
        message = b"pot.bns.uat.review.v1\0" + owner.encode("ascii") + b"\0" + body.encode("ascii")
        return _encode(hmac.digest(self.key, message, hashlib.sha256))

    def _address_binding(self, owner, address):
        body = json.dumps(address, sort_keys=True, separators=(",", ":")).encode()
        return _encode(hmac.digest(self.key, b"pot.bns.uat.address.v1\0" + owner.encode("ascii") + b"\0" + body, hashlib.sha256))

    def issue(self, owner, result, selection_expires):
        result.pop("sandbox_order_review", None)
        result.pop("sandbox_order_recipient", None)
        quote = result.get("quote")
        if (not self._authorized(owner) or not quote or result.get("status") != "quote_ready_for_review"
                or result.get("forwarder", {}).get("id") != "buyship"):
            return
        source = quote["listing"]["source"]
        reviewed = quote["buyship"]
        if source not in {"snkrdunk", "mercari"} or "supplier_fee" not in reviewed["components"]:
            return
        projection = compact_review(reviewed)
        address = self._address(owner, projection["destination"])
        if address is None:
            return
        confirm_until = min(selection_expires, _time(reviewed["expires_at"]), _time(result["offer"]["fresh_until"]))
        body = _encode(json.dumps([source, confirm_until.isoformat(), projection, self._address_binding(owner, address)],
                                  separators=(",", ":"), allow_nan=False).encode())
        token = body + "." + self._signature(owner, body)
        if len(token) <= 16384:
            result["sandbox_order_review"] = token
            result["sandbox_order_recipient"] = address

    def run(self, loop, owner, payload, *, lookup):
        if not self._authorized(owner) or not isinstance(payload, dict):
            raise _invalid()
        recover_only = not lookup and payload.get("retry") is True and payload.get("recover_only") is True
        if recover_only:
            payload = {k: v for k, v in payload.items() if k != "recover_only"}
        payment_retry = not lookup and "payment_retry_proof" in payload
        if lookup or payment_retry:
            expected = {"review", "order_id", "receipt_proof"} if lookup else {"review", "order_id", "confirmed", "payment_retry_proof"}
            if (set(payload) != expected or not isinstance(payload["order_id"], str)
                    or payment_retry and payload["confirmed"] is not True):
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
            grant = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
            source, confirm_until, quote = grant[:3]
        except (ValueError, TypeError, binascii.Error):
            raise _invalid() from None
        loop._source_allowed(source, handoff=True)
        retired_fixture = False
        if len(grant) == 3 and lookup:
            # Pre-checkout receipts may still be read using their original signed order ID and address.
            address = _legacy_address(quote["destination"])
        else:
            address = self._address(owner, quote["destination"])
            if len(grant) != 4 or not isinstance(grant[3], str):
                raise _invalid()
            if address is None or not hmac.compare_digest(self._address_binding(owner, address), grant[3]):
                if not self.invited or quote["destination"]["country"] != "HK":
                    raise _invalid()
                # Existing receipts must continue to match exactly the contact data originally submitted.
                for profile in (*self.hk_retired, _LEGACY_INVITED_HK):
                    prior = self._address(owner, quote["destination"], hk_fixture=profile)
                    if prior and hmac.compare_digest(self._address_binding(owner, prior), grant[3]):
                        address, retired_fixture = prior, True
                        break
                if not retired_fixture or not (lookup or payment_retry or payload.get("retry")):
                    raise _invalid()

        refused = False
        if lookup or payment_retry:
            proof = payload["receipt_proof" if lookup else "payment_retry_proof"]
            if not isinstance(proof, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", proof):
                raise _invalid()
            if lookup:
                refused = hmac.compare_digest(self.receipt_proof(sig, payload["order_id"], purpose="refused"), proof)
            purpose = "retry" if payment_retry else "status"
            if not refused and not hmac.compare_digest(self.receipt_proof(sig, payload["order_id"], purpose=purpose), proof):
                raise _invalid()
        try:
            if lookup:
                receipt = self.client.read(quote, address, payload["order_id"])
                if refused and receipt.get("status") == "CREATED":
                    receipt.pop("payment", None)
                    receipt["payment_issue"] = "payment_refused"
            else:
                if retired_fixture or (not payment_retry and (recover_only or _time(confirm_until) <= _time(loop.now()))):
                    if not (payload.get("retry") or payment_retry):
                        raise CommerceError("quote_expired", "The sandbox review expired before confirmation.", 409)
                    # A stale review may recover an existing order, never start another.
                    self.client.confirm_ordered_quote(quote)
                receipt = self.client.create(quote, address)
                if payment_retry and receipt["order_id"] != payload["order_id"]:
                    raise SandboxOrderError("order_conflict")
            status_purpose = "refused" if receipt.get("payment_issue") == "payment_refused" else "status"
            result = {**receipt, "receipt_proof": self.receipt_proof(sig, receipt["order_id"], purpose=status_purpose)}
            if receipt.get("payment_issue") == "payment_unavailable":
                result["payment_retry_proof"] = self.receipt_proof(sig, receipt["order_id"], purpose="retry")
            return result
        except SandboxOrderError as exc:
            code = exc.code
            status = {"order_rate_limited": 429, "order_rejected": 422, "quote_expired": 409,
                      "order_conflict": 409, "order_scope_unavailable": 503, "order_disabled": 503}.get(code, 502)
            raise CommerceError(code, "Buy&Ship sandbox order request could not be completed.", status) from None

    def receipt_proof(self, review_signature, order_id, *, purpose="status"):
        binding = json.dumps([review_signature, order_id], separators=(",", ":")).encode()
        domain = {"status": b"pot.bns.uat.receipt.v1\0", "refused": b"pot.bns.uat.payment-refused.v1\0",
                  "retry": b"pot.bns.uat.payment-retry.v1\0"}[purpose]
        return _encode(hmac.digest(self.key, domain + binding, hashlib.sha256))
