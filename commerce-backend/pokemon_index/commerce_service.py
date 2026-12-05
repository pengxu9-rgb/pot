"""Loopback-only commerce research sidecar; run separately from the frozen catalog.

The Node proxy owns browser sessions and sends a startup-configured bearer token
and trusted X-Commerce-Owner header. Neither field belongs in a browser payload.
"""
from __future__ import annotations

import argparse
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
import socket
import hashlib
import sqlite3
import threading
import time

from .commerce_loop import CommerceError, CommerceLoop, FixtureCrawler, SCHEMA


def _json(raw):
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError("duplicate JSON field")
            value[key] = item
        return value
    def finite(value):
        raise ValueError("nonfinite JSON value")
    # Bound nesting before json.loads, including malformed input.
    depth, quoted, escaped = 0, False, False
    for char in raw.decode("utf-8"):
        if quoted:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                quoted = False
        elif char == '"':
            quoted = True
        elif char in "[{":
            depth += 1
            if depth > 16:
                raise ValueError("JSON nesting exceeds limit")
        elif char in "]}":
            depth -= 1
    value = json.loads(raw, object_pairs_hook=unique, parse_constant=finite)
    if not isinstance(value, dict):
        raise ValueError("JSON object required")
    return value


def create_server(loop, *, token, host="127.0.0.1", port=8766, research_only=False):
    """Create a private loopback server. No listener is opened by importing it."""
    if type(research_only) is not bool:
        raise ValueError("research-only mode requires an explicit boolean")
    mercari_manual_handoff = getattr(loop, "mercari_manual_handoff", False)
    if mercari_manual_handoff and not research_only:
        raise ValueError("Mercari manual handoff requires research-only mode")
    bns_sandbox_preview = getattr(loop, "bns_sandbox_preview", False) is True
    if bns_sandbox_preview and not research_only:
        raise ValueError("the beta Buy & Ship sandbox preview requires research-only mode")
    research_routes = {"/commerce/research", "/commerce/read-certificate"}
    if mercari_manual_handoff or bns_sandbox_preview:
        research_routes.update({"/commerce/select", "/commerce/handoff"})
    orders = getattr(loop, "sandbox_orders", None)
    order_routes = {"/commerce/sandbox-order": False, "/commerce/sandbox-order-status": True} if orders else {}
    if orders and not (research_only and bns_sandbox_preview):
        raise ValueError("sandbox orders require the private sandbox preview")
    research_routes.update(order_routes)
    if bns_sandbox_preview and getattr(orders, "invited", False) is True:
        research_routes.add("/commerce/quote-preview")
    if host != "localhost":
        try:
            valid = ipaddress.ip_address(host).is_loopback
        except ValueError:
            valid = False
        if not valid:
            raise ValueError("commerce service binds to loopback only")
    if not isinstance(token, str) or not 24 <= len(token) <= 1024 or any(ord(c) < 33 or ord(c) > 126 for c in token):
        raise ValueError("a server-owned bearer token of at least 24 characters is required")

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def setup(self):
            super().setup()
            self.connection.settimeout(15)

        def log_message(self, *_args):
            pass

        def _send(self, status, body):
            raw = json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Connection", "close")
            self.end_headers()
            try:
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                pass
            self.close_connection = True

        def _owner(self):
            auth = self.headers.get_all("Authorization") or []
            owners = self.headers.get_all("X-Commerce-Owner") or []
            if (len(auth) != 1 or not auth[0].isascii() or not hmac.compare_digest(auth[0], "Bearer " + token)
                    or len(owners) != 1 or not owners[0].strip() or len(owners[0]) > 128
                    or any(ord(char) < 33 or ord(char) > 126 for char in owners[0])):
                raise CommerceError("commerce_access_denied", "Commerce access denied.", 401)
            # This endpoint is for a server proxy, never a credentialed browser.
            if self.headers.get("Origin") or self.headers.get("Sec-Fetch-Site"):
                raise CommerceError("commerce_proxy_required", "Use the authenticated application proxy.", 403)
            return owners[0]

        def do_POST(self):
            try:
                owner = self._owner()
                if research_only and self.path not in research_routes:
                    raise CommerceError("read_only_scope", "Only seller research is enabled.", 403)
                routes = {"/commerce/research": loop.research,
                          "/commerce/read-certificate": loop.read_certificate,
                          "/commerce/select": loop.select, "/commerce/handoff": loop.handoff,
                          "/commerce/psa": loop.psa}
                if "/commerce/quote-preview" in research_routes:
                    routes["/commerce/quote-preview"] = loop.quote_preview
                if self.path not in routes and self.path not in order_routes:
                    raise CommerceError("not_found", "Unknown commerce route.", 404)
                lengths = self.headers.get_all("Content-Length") or []
                if (len(lengths) != 1 or not lengths[0].isdecimal() or not 1 <= int(lengths[0]) <= 65536
                        or self.headers.get("Transfer-Encoding")
                        or self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json"):
                    raise CommerceError("invalid_request", "A bounded application/json body is required.")
                length = int(lengths[0])
                raw = self.rfile.read(length)
                if len(raw) != length:
                    raise CommerceError("invalid_request", "Incomplete request body.")
                try:
                    payload = _json(raw)
                except (ValueError, UnicodeError, RecursionError) as exc:
                    raise CommerceError("invalid_request", "A bounded unambiguous JSON object is required.") from exc
                if self.path in order_routes:
                    # These actions operate on an authenticated reviewed quote and never spend crawler budget.
                    result = orders.run(loop, owner, payload, lookup=order_routes[self.path])
                    return self._send(200, result)
                budget = getattr(loop.crawler, 'budget', None)
                # Delivery preview only contacts the bounded Buy&Ship worker. Save crawler
                # admission for operations that revalidate the marketplace offer.
                if self.path != '/commerce/quote-preview' and budget is not None and budget.lifecycle is not None:
                    from .dispatch_budget import DispatchDenied
                    from .source_readiness import MESSAGES
                    actions = self.headers.get_all('X-Commerce-Action') or []
                    starts = self.headers.get_all('X-Commerce-Action-Started') or []
                    if len(actions) != 1 or len(starts) != 1:
                        raise CommerceError('invalid_request', 'A saved user research action is required.')
                    fingerprint = hashlib.sha256((self.path+json.dumps(payload,sort_keys=True,separators=(',',':'))).encode()).hexdigest()
                    try:
                        with budget.action(owner, actions[0], starts[0], fingerprint):
                            result = routes[self.path](owner, payload)
                    except DispatchDenied as exc:
                        code = {'shared allowance exhausted':'source_shared_allowance_exhausted',
                                'shared budget unavailable':'source_shared_budget_unavailable'}.get(str(exc),'source_window_closed')
                        raise CommerceError(code, MESSAGES[code], 409) from None
                else:
                    result = routes[self.path](owner, payload)
                if research_only and not (mercari_manual_handoff or bns_sandbox_preview):
                    result = {**result, "forwarders": []}
                self._send(200, result)
            except CommerceError as exc:
                self._send(exc.status, {"schema": SCHEMA, "error": exc.code, "message": exc.message})
            except (TimeoutError, ConnectionError):
                self._send(408, {"schema": SCHEMA, "error": "request_timeout", "message": "The request timed out."})
            except Exception:
                self._send(500, {"schema": SCHEMA, "error": "commerce_unavailable", "message": "Commerce research is temporarily unavailable."})

        def do_GET(self):
            try:
                self._owner()
                if self.path != "/commerce/health":
                    raise CommerceError("not_found", "Unknown commerce route.", 404)
                from .source_readiness import source_readiness
                result = {"schema": SCHEMA, "ok": True, "mode": loop.mode,
                          "source_readiness": source_readiness(loop.crawler)}
                catalog_health = getattr(loop.catalog_lookup, "health", None)
                if catalog_health is not None:
                    result["catalog"] = catalog_health()
                self._send(200, result)
            except CommerceError as exc:
                self._send(exc.status, {"schema": SCHEMA, "error": exc.code, "message": exc.message})
            except Exception:
                self._send(503, {"schema": SCHEMA, "error": "catalog_unavailable",
                                 "message": "Commerce catalog health is unavailable."})

    class Server(ThreadingHTTPServer):
        daemon_threads = True
        request_queue_size = 16
        address_family = socket.AF_INET6 if ":" in host else socket.AF_INET

    return Server((host, port), Handler)


def _crawl_bounds(args):
    timeout = getattr(args, 'crawl_timeout_seconds', 8)
    maximum = getattr(args, 'crawl_max_seconds', 30)
    if (type(timeout) not in (int, float) or not 1 <= timeout <= 8
            or type(maximum) not in (int, float) or not 1 <= maximum <= 30):
        raise ValueError('invalid bounded crawler timing configuration')
    # These are socket-operation and between-request bounds. DNS and in-flight
    # operations are not preemptible; do not advertise an absolute query SLA.
    return {'timeout': timeout, 'max_seconds': maximum}


BNS_SANDBOX_BASE_URL = "https://u2p-api-uat.buyandship.ai"
BNS_SANDBOX_RELAY_URL = "https://pot-bns-egress-388293626878.us-west1.run.app"


def _sandbox_preview_problem(args, env):
    """Why the private-beta Buy & Ship sandbox preview cannot start, or None.

    The mode only ever previews quotes (OneShotBNSSender allows token, resolve and one quantity-one quote). It is
    pinned to Buy & Ship's sandbox and to Pot's egress relay, so no call can go to production or leave directly.
    """
    from .bns_transport import ProbeError, _relay_url
    if not (args.research_only and args.research_action_budget and args.approved_source_routing and args.allow_live_crawl):
        return "requires the bounded research-only beta sidecar"
    if not (args.allow_live_buyship and args.buyship_url_preview) or args.quote_db is not None:
        return "requires the URL preview and no quote database"
    if args.mercari_manual_handoff or args.allow_live_ebay_browse or args.allow_live_psa or args.fixture or args.browser_renderer:
        return "cannot mix with Mercari manual handoff, eBay, PSA, fixtures or the browser renderer"
    if args.source != ["snkrdunk", "mercari"]:
        return "covers exactly SNKRDUNK and Mercari"
    if env.get("BNS_PARTNER_BASE_URL") != BNS_SANDBOX_BASE_URL:
        return "is pinned to the Buy & Ship sandbox"
    try:
        relay = _relay_url(env.get("BNS_EGRESS_RELAY_URL"))
    except ProbeError:
        relay = None
    if relay != BNS_SANDBOX_RELAY_URL:
        return "requires Pot's Buy & Ship egress relay"
    return None


def _approved_sources(args, env, *, deletion_guard=None):
    """Explicitly compose bounded adapters; None preserves the legacy service path."""
    mercari_manual_handoff = getattr(args, "mercari_manual_handoff", False)
    sandbox_preview = getattr(args, "beta_bns_sandbox_preview", False)
    if (mercari_manual_handoff or sandbox_preview) and not (args.approved_source_routing and args.research_only
            and args.research_action_budget and args.allow_live_crawl and not args.allow_live_ebay_browse):
        raise ValueError("beta handoff modes require the bounded research-only sidecar")
    if mercari_manual_handoff and sandbox_preview:
        raise ValueError("Mercari manual handoff and the Buy & Ship sandbox preview are separate modes")
    if not args.approved_source_routing:
        if getattr(args, 'allow_live_crawl', False) or getattr(args, 'allow_live_ebay_browse', False):
            raise ValueError('live marketplace access requires approved routing')
        if (args.source_route or args.source_listing_url or args.source_request_budget is not None or args.source_window_seconds is not None
                or any(getattr(args, key, []) for key in ("source_access_approval", "source_photo_display", "source_partner_handoff"))):
            raise ValueError('routing bounds require explicit routing opt-in')
        return None
    if (args.fixture or args.browser_renderer or env.get('POKEMON_COMMERCE_FIXTURE') == 'true'
            or env.get('POKEMON_COMMERCE_BROWSER_RENDERER') == '1'):
        raise ValueError('approved routing cannot mix with fixture or browser renderer')
    if not args.source_route or not args.source or args.source_request_budget is None or args.source_window_seconds is None:
        raise ValueError('routing requires sources, routes and finite shared bounds')
    if args.allow_live_ebay_browse and 'ebay_us' not in args.source:
        raise ValueError('official eBay route requires an explicit eBay source')
    import re
    def approvals(name):
        result = {}
        for value in getattr(args, name, []):
            source, sep, reference = value.partition('=')
            if not sep or source not in args.source or source in result or not re.fullmatch(r'[A-Za-z0-9._:-]{3,128}', reference):
                raise ValueError('invalid separate source use approval')
            result[source] = reference
        return result
    access = approvals('source_access_approval')
    photos = approvals('source_photo_display')
    handoff = approvals('source_partner_handoff')
    if mercari_manual_handoff and (handoff or "mercari" in photos
            or set(args.source_route) != {"snkrdunk=crawl_only", "mercari=crawl_only"}):
        raise ValueError("Mercari manual handoff permits public listing reads and manual URLs only")
    if sandbox_preview and (set(handoff) != {"snkrdunk", "mercari"} or "mercari" in photos
            or set(args.source_route) != {"snkrdunk=crawl_only", "mercari=crawl_only"}):
        raise ValueError("the Buy & Ship sandbox preview needs separate handoff approvals for exactly SNKRDUNK and Mercari")
    if set(access) != set(args.source):
        raise ValueError('each source needs an explicit source access approval')
    policies = {}
    for spec in args.source_route:
        parts = spec.split('=')
        if len(parts) != 2 or parts[0] not in args.source or parts[0] in policies or parts[1] not in {'api_only', 'crawl_only', 'api_preferred'}:
            raise ValueError('invalid source route')
        source, mode = parts
        if source == 'ebay_us' and (mode != 'api_only' or not args.allow_live_ebay_browse):
            raise ValueError('eBay requires the guarded official API-only route')
        if mode in {'api_only', 'api_preferred'} and source == 'ebay_us' and not args.allow_live_ebay_browse:
            raise ValueError('eBay API route requires its existing opt-in')
        if mode == 'api_only' and source != 'ebay_us':
            raise ValueError('unsupported API source')
        if (mode == 'crawl_only' or (mode == 'api_preferred' and source != 'ebay_us')) and not args.allow_live_crawl:
            raise ValueError('crawl route requires its existing opt-in')
        policies[source] = {'mode': mode, 'api_approved': bool(args.allow_live_ebay_browse and source == 'ebay_us'),
                            'crawl_approved': bool(args.allow_live_crawl), 'access_approval': access[source],
                            'photo_display_approved': source in photos, 'partner_handoff_allowed': source in handoff}
    from .dispatch_budget import DispatchBudget
    from .marketplace_crawl import Crawler
    from .approved_sources import ApprovedSources
    lifecycle = None
    if getattr(args, 'research_action_budget', False):
        required_sources = ['snkrdunk', 'mercari'] if mercari_manual_handoff or sandbox_preview else ['snkrdunk']
        if (args.source != required_sources or not args.research_only or args.allow_live_ebay_browse
                or args.source_request_budget != 12 or args.source_window_seconds != 70
                or env.get('K_SERVICE') != 'pot-beta-app' or env.get('GOOGLE_CLOUD_PROJECT') != 'pivota-prod'
                or env.get('POKEMON_CREATOR_STATE_BUCKET') != 'pivota-prod-pot-beta-state-388293626878'):
            raise ValueError('action budgets require an approved private crawl scope')
        from .research_budget import ResearchBudget, ResearchStore
        lifecycle = ResearchBudget(ResearchStore())
    budget = DispatchBudget(max_requests=args.source_request_budget, seconds=args.source_window_seconds, lifecycle=lifecycle)
    crawler = None
    if args.allow_live_crawl:
        crawler = Crawler(allow_network=True, authorized_sources=args.source,
            snkr_seed_urls=args.snkr_seed_url, snkr_sitemap_urls=args.snkr_sitemap_url,
            ebay_browse_urls=args.ebay_browse_url, dispatch_budget=budget, **_crawl_bounds(args))
    api = None
    if args.allow_live_ebay_browse:
        from .ebay_official import configure_official_ebay
        if deletion_guard is None:
            from .ebay_deletion_guard import configure
            deletion_guard = configure(env, enabled=True)
        fallback = crawler or Crawler(authorized_sources=(), dispatch_budget=budget)
        api = configure_official_ebay(fallback, env, allow_network=True,
            read_until=args.ebay_read_until, request_budget=args.ebay_request_budget, dispatch_budget=budget,
            deletion_guard=deletion_guard).client
    if set(policies) != set(args.source):
        raise ValueError('each authorized source requires exactly one route')
    return ApprovedSources(policies=policies, crawler=crawler, ebay_client=api, budget=budget, enabled=True,
                           public_listing_urls=args.source_listing_url,
                           **({"deletion_guard": deletion_guard} if deletion_guard is not None else {}))


class _DeletionSweeper:
    """Per-replica cleanup only; never a cross-replica drain certificate.

    The thread needs allocated CPU. The interval is not an idle-replica erasure
    SLA; fresh request admission remains mandatory even with this sweeper.
    """
    def __init__(self, loop, guard, *, interval=30, snapshot_seconds=5, join_seconds=6,
                 clock=time.monotonic, emit=None):
        if (not 0 < interval <= 60 or not 0 < snapshot_seconds <= 5 or not 0 < join_seconds <= 6
                or not callable(getattr(loop, "sweep_ebay_deleted", None))):
            raise ValueError("ebay_deletion_sweeper_configuration")
        self.loop, self.guard = loop, guard
        self.interval, self.snapshot_seconds, self.join_seconds = interval, snapshot_seconds, join_seconds
        self.clock = clock
        self.emit = emit or (lambda value: print(json.dumps(value), file=__import__("sys").stderr, flush=True))
        self.stop = threading.Event()
        self.thread = None

    def once(self):
        try:
            # Retention must progress even while shared authority is down.
            local_purge = getattr(self.loop, "purge_expired", None)
            if callable(local_purge):
                local_purge()
            api = getattr(getattr(self.loop, "crawler", None), "api", None)
            binding_purge = getattr(api, "purge_expired", None)
            if callable(binding_purge):
                binding_purge()
            view = self.guard.snapshot(deadline=self.clock() + self.snapshot_seconds)
            result = self.loop.sweep_ebay_deleted(view)
            if isinstance(result, dict) and any(type(result.get(name)) is int and result[name] > 0
                    for name in ("unknown", "retained_unknown")):
                self.emit({"event": "ebay_deletion_memory_review_required", "severity": "ERROR", "status": "awaiting_review"})
            elif isinstance(result, dict):
                fields = ("listings_removed", "retained_removed", "unknown", "retained_unknown")
                if any(type(result.get(name)) is not int or not 0 <= result[name] <= 100000 for name in fields):
                    raise ValueError("ebay_deletion_sweep_counts_invalid")
                self.emit({"event": "ebay_deletion_memory_sweep_completed", "severity": "INFO",
                           **{name: result[name] for name in fields}})
            return True
        except Exception:
            self.emit({"event": "ebay_deletion_memory_sweep_failed", "severity": "ERROR"})
            return False

    def _run(self):
        while not self.stop.is_set():
            self.once()
            if self.stop.wait(self.interval):
                break

    def start(self):
        if self.thread is not None:
            raise ValueError("ebay_deletion_sweeper_already_started")
        self.thread = threading.Thread(target=self._run, name="ebay-deletion-sweep", daemon=True)
        try:
            self.thread.start()
        except Exception:
            self.emit({"event": "ebay_deletion_memory_sweep_start_failed", "severity": "CRITICAL"})
            raise ValueError("ebay_deletion_sweeper_start_failed") from None

    def close(self):
        self.stop.set()
        if self.thread is not None and self.thread.ident is not None:
            self.thread.join(self.join_seconds)
            if self.thread.is_alive():
                self.emit({"event": "ebay_deletion_memory_sweep_stop_timeout", "severity": "CRITICAL"})
                return False
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--fixture", action="store_true", help="synthetic .invalid examples; no marketplace or provider calls")
    catalogs = parser.add_mutually_exclusive_group()
    catalogs.add_argument("--catalog-db", help="existing operator-supplied read-only catalog for listing identity checks")
    catalogs.add_argument("--catalog-artifact", help="externally pinned private identity catalog; no public, image or purchase rights")
    parser.add_argument("--catalog-manifest-sha256", help="reviewed external artifact manifest SHA256")
    parser.add_argument("--allow-live-crawl", action="store_true", help="opt in to bounded public-page research")
    parser.add_argument("--research-only", action="store_true", help="allow public research and configured certificate-number reading only by default")
    parser.add_argument("--mercari-manual-handoff", action="store_true",
                        help="allow selected Mercari URLs to be copied to Buy & Ship Hong Kong after a public-page recheck")
    parser.add_argument("--beta-bns-sandbox-preview", action="store_true",
                        help="private beta only: Buy & Ship sandbox quote previews for selected SNKRDUNK and Mercari URLs, through the egress relay; never an order")
    parser.add_argument("--allow-live-ebay-browse", action="store_true", help="opt in to an approved bounded official eBay Browse session; separate from crawling")
    parser.add_argument("--ebay-read-until", help="absolute UTC end for an explicitly approved eBay Browse session")
    parser.add_argument("--ebay-request-budget", type=int, help="finite eBay HTTP request budget, including token requests")
    parser.add_argument("--approved-source-routing", action="store_true", help="explicitly opt in to bounded approved source routing")
    parser.add_argument("--source-route", action="append", default=[], help="explicit source=api_only, source=crawl_only or source=api_preferred")
    parser.add_argument("--source-listing-url", action="append", default=[], help="exact canonical URL allowlist for direct listing onboarding")
    parser.add_argument("--source-request-budget", type=int, help="shared finite HTTP request budget")
    parser.add_argument("--source-window-seconds", type=int, help="finite shared read window")
    parser.add_argument('--research-action-budget', action='store_true', help='private crawl user-action timer and durable shared rolling allowance')
    parser.add_argument("--source-access-approval", action="append", default=[], help="source=operator-record-reference; records source-use authorization, grants nothing")
    parser.add_argument("--source-photo-display", action="append", default=[], help="source=separate-photo-display-approval; absent strips seller photo URLs")
    parser.add_argument("--source-partner-handoff", action="append", default=[], help="source=separate-BNS-handoff-approval; absent prevents provider calls")
    parser.add_argument("--browser-renderer", action="store_true", help="allow the configured public-page browser renderer after normal HTML discovery")
    parser.add_argument("--source", action="append", choices=["mercari", "ebay_us", "snkrdunk"], help="explicitly authorized research sources")
    parser.add_argument("--snkr-seed-url", action="append", default=[])
    parser.add_argument("--snkr-sitemap-url", action="append", default=[])
    parser.add_argument("--crawl-timeout-seconds", type=float, default=8)
    parser.add_argument("--crawl-max-seconds", type=float, default=30)
    parser.add_argument("--ebay-browse-url", action="append", default=[],
                        help="exact operator-selected public eBay category URL; current robots policy is always checked")
    parser.add_argument("--quote-db", help="existing approved operator DB, never the packaged catalog")
    parser.add_argument("--allow-live-buyship", action="store_true", help="enable configured BNS resolve/quote only; no order")
    parser.add_argument("--buyship-url-preview", action="store_true", help="explicit selected-URL preview instead of the indexed quote gate")
    parser.add_argument("--allow-live-psa", action="store_true", help="enable configured read-only PSA certificate lookup")
    parser.add_argument("--allow-certificate-ocr", action="store_true", help="read at most two retained listing photos; never calls PSA")
    args = parser.parse_args()
    if args.research_action_budget and not args.approved_source_routing:
        parser.error('action budgets require approved source routing')
    if args.allow_certificate_ocr and (args.fixture or not args.approved_source_routing or not args.allow_live_crawl):
        parser.error('certificate OCR requires approved public research routing')
    if args.research_only and (args.fixture or args.allow_live_psa or args.quote_db
                              or ((args.allow_live_buyship or args.buyship_url_preview) and not args.beta_bns_sandbox_preview)):
        parser.error("research-only mode cannot mix with fixtures or provider operations")
    sandbox_orders = None
    if os.getenv("POT_BNS_SANDBOX_ORDERS_ENABLED") == "true":
        if not args.beta_bns_sandbox_preview:
            parser.error("sandbox orders require the private-beta sandbox quote mode")
    if args.beta_bns_sandbox_preview:
        problem = _sandbox_preview_problem(args, os.environ)
        if problem:
            parser.error("the beta Buy & Ship sandbox preview " + problem)
    fixture = args.fixture or os.environ.get("POKEMON_COMMERCE_FIXTURE") == "true"
    if (args.catalog_artifact is None) != (args.catalog_manifest_sha256 is None) or (args.catalog_artifact is not None and (not args.catalog_artifact or not args.catalog_manifest_sha256)):
        parser.error("catalog artifact and manifest digest must be supplied together")
    if args.catalog_artifact is not None and (fixture or args.host != "127.0.0.1"):
        parser.error("reviewed private catalog requires the authenticated loopback sidecar")
    if not args.allow_live_ebay_browse and (args.ebay_read_until is not None or args.ebay_request_budget is not None):
        parser.error("eBay session bounds require --allow-live-ebay-browse")
    if args.allow_live_ebay_browse and fixture:
        parser.error("official eBay Browse cannot mix with fixture mode")
    browser_renderer = args.browser_renderer or os.environ.get("POKEMON_COMMERCE_BROWSER_RENDERER") == "1"
    if fixture and (args.allow_live_crawl or args.allow_live_buyship or args.allow_live_psa or args.quote_db or browser_renderer or args.buyship_url_preview):
        parser.error("fixture mode cannot mix with live research or a quote database")
    if browser_renderer and not args.allow_live_crawl:
        parser.error("the public-page browser renderer requires --allow-live-crawl")
    if args.buyship_url_preview and (not args.allow_live_buyship or args.quote_db is not None):
        parser.error("URL preview requires explicit live Buy&Ship intent and cannot use a quote database")
    token = os.environ.get("POKEMON_COMMERCE_TOKEN") or os.environ.get("POKEMON_COMMERCE_SERVICE_TOKEN")
    if not token:
        parser.error("set the server-only POKEMON_COMMERCE_TOKEN environment variable")
    catalog_lookup = None
    if args.catalog_artifact is not None:
        from .commerce_catalog_artifact import ReviewedPrivateCatalogLookup
        try:
            catalog_lookup = ReviewedPrivateCatalogLookup(args.catalog_artifact, args.catalog_manifest_sha256)
        except (ValueError, OSError, sqlite3.Error):
            parser.error("invalid reviewed private catalog artifact")
    elif args.catalog_db is not None:
        if not args.catalog_db:
            parser.error("catalog database path cannot be empty")
        from .listing_evidence import CatalogIdentityLookup
        catalog_lookup = CatalogIdentityLookup(args.catalog_db)
    forwarders = {}
    deletion_guard = None
    try:
        if args.allow_live_ebay_browse:
            from .ebay_deletion_guard import configure
            deletion_guard = configure(os.environ, enabled=True)
        routed = _approved_sources(args, os.environ, deletion_guard=deletion_guard)
    except ValueError:
        parser.error("live marketplace access requires explicit approved routing, source permissions, adapters and finite bounds")
    if routed is not None:
        crawler = routed
    elif fixture:
        crawler = FixtureCrawler()
    else:
        from .marketplace_crawl import Crawler
        renderer = None
        if browser_renderer:
            from .marketplace_browser import BrowserHTMLFetch
            renderer = BrowserHTMLFetch(enabled=True)
            if os.environ.get("POKEMON_COMMERCE_BROWSER_PROBE") == "1":
                print(json.dumps({"event": "commerce_browser_runtime", **renderer.probe()}), flush=True)
        crawler = Crawler(allow_network=args.allow_live_crawl,
            renderer=renderer,
            authorized_sources=args.source or (),
            snkr_seed_urls=args.snkr_seed_url, snkr_sitemap_urls=args.snkr_sitemap_url,
            ebay_browse_urls=args.ebay_browse_url, **_crawl_bounds(args))
    if args.allow_live_ebay_browse and routed is None:
        from .ebay_official import configure_official_ebay
        try:
            crawler = configure_official_ebay(crawler, os.environ, allow_network=True,
                read_until=args.ebay_read_until, request_budget=args.ebay_request_budget,
                deletion_guard=deletion_guard)
        except ValueError:
            parser.error("official eBay Browse requires approved server-owned credentials, display rights and finite session bounds")
    if args.allow_live_buyship:
        if not args.quote_db and not args.buyship_url_preview:
            parser.error("live BNS preview requires --quote-db with approved existing indexed evidence")
        from .bounded_buyship import BoundedBuyShipForwarder
        values = [os.environ.get(key) for key in ("BNS_PARTNER_BASE_URL", "BNS_PARTNER_CLIENT_ID", "BNS_PARTNER_CLIENT_SECRET")]
        if not all(values):
            parser.error("configure server-owned BNS_PARTNER_BASE_URL, BNS_PARTNER_CLIENT_ID and BNS_PARTNER_CLIENT_SECRET")
        if args.buyship_url_preview:
            from .bns_url_preview import URLBuyShipForwarder
            forwarders["buyship"] = URLBuyShipForwarder(*values, live_authorized=True)
        else:
            forwarders["buyship"] = BoundedBuyShipForwarder(args.quote_db, *values, live_authorized=True)
    elif args.quote_db:
        parser.error("--quote-db is only used with --allow-live-buyship")
    from .psa_cert import PSACertClient
    from .psa_gcs import configure as configure_shared_psa
    coordinator = configure_shared_psa(os.environ, enabled=args.allow_live_psa)
    psa_client = PSACertClient(token=os.environ.get("PSA_API_TOKEN"), allow_live=args.allow_live_psa, coordinator=coordinator)
    from .certificate_evidence import CertificateReader
    reader = CertificateReader(enabled=args.allow_certificate_ocr, budget=routed.budget if routed else None)
    if os.getenv("POT_BNS_SANDBOX_ORDERS_ENABLED") == "true":
        from .bns_sandbox_order import sandbox_order_client
        from .sandbox_order_review import SandboxOrderReviews
        sandbox_orders = SandboxOrderReviews(sandbox_order_client(os.environ), os.getenv("POT_BNS_REVIEW_SIGNING_KEY"),
                                             recipient_env=os.environ)
    loop = CommerceLoop(crawler, forwarders=forwarders, psa_client=psa_client, catalog_lookup=catalog_lookup,
                        certificate_reader=reader, mercari_manual_handoff=args.mercari_manual_handoff,
                        bns_sandbox_preview=args.beta_bns_sandbox_preview, sandbox_orders=sandbox_orders,
                        **({"deletion_guard": deletion_guard} if deletion_guard is not None else {}))
    with create_server(loop, token=token, host=args.host, port=args.port, research_only=args.research_only) as server:
        sweeper = _DeletionSweeper(loop, deletion_guard) if deletion_guard is not None else None
        try:
            if sweeper is not None:
                sweeper.start()
            print(json.dumps({"event": "commerce_sidecar_ready", "mode": loop.mode, "port": server.server_port}), flush=True)
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if sweeper is not None:
                sweeper.close()


if __name__ == "__main__":
    main()
