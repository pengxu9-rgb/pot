'use strict';
// Buy&Ship egress relay. Pot's BNS calls leave Google from one reserved address (the pot-egress NAT) so that
// Buy&Ship can allowlist it; everything else Pot fetches keeps its normal egress. The relay forwards ONLY the
// calls Pot makes to ONE configured Buy&Ship environment:
//   - the OAuth token call, always to {base URL}/v1/oauth/token (BNS documents it there; no token URL setting,
//     so the client secret can never be sent to another host or path);
//   - v1 product resolve and quote;
//   - v2 Search and Listing detail (Search API partner guide v0.5), to the configured search host
//     (BNS_SEARCH_BASE_URL; the base URL when unset). Buy&Ship serves them from a different host than v1.
// The opt-in UAT order flow also permits order creation and quote readback by UUID and order readback by UUID or the seven-character uppercase alphanumeric UAT order reference.
//
// Cloud Run IAM authenticates the caller with X-Serverless-Authorization, which leaves Authorization free for
// Buy&Ship's own Basic/Bearer credentials. Only Authorization, Content-Type and Accept are forwarded; nothing
// about the request or response bodies or headers is logged.
const http = require('node:http');
const net = require('node:net');

const MAX_REQUEST = 16384;   // Pot's own request limit (bns_transport.OneShotBNSSender); v2 bodies are smaller
// Per route: where it goes, how long Buy&Ship may take, and the largest answer passed on (larger answers are
// refused, not truncated). Search waits up to its deadlineMs (at most 30 s) and returns a whole result list;
// Listing detail takes at most 20 s and returns every photo and the description.
const ROUTES = new Map([
  ['/v1/oauth/token', {to: 'token', timeoutMs: 15000, maxResponse: 262144}],
  ['/v1/products/resolve', {to: 'base', timeoutMs: 15000, maxResponse: 262144}],
  ['/v1/quotes', {to: 'base', timeoutMs: 15000, maxResponse: 262144}],
  ['/v2/search', {to: 'search', timeoutMs: 31000, maxResponse: 2097152}],
  ['/v2/listing', {to: 'search', timeoutMs: 21000, maxResponse: 1048576}],
]);
const PATHS = new Set(ROUTES.keys());
const ORDER_ROUTE = {to: 'base', timeoutMs: 15000, maxResponse: 262144};
const READBACK = /^\/v1\/(quotes|orders)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ORDER_REFERENCE_READ = /^\/v1\/(orders)\/[A-Z0-9]{7}$/;
const FORWARD = ['authorization', 'content-type', 'accept'];
// The only hosts the relay will ever send to, one list per role, so the v1 host (which receives the client secret)
// can never be set to the search host or the other way round. Adding Buy&Ship's production hosts is a reviewed code
// change, not a setting, so a wrong environment variable cannot point credentials at any other host.
const ALLOWED_HOSTS = {
  base: new Set(['u2p-api-uat.buyandship.ai']),
  search: new Set(['unification-service-railway-production.up.railway.app']),
};

function safeHttpsUrl(value, code) {
  let u;
  try { u = new URL(String(value || '')); } catch { throw Error(code); }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash ||
      (u.port && u.port !== '443') || /^\[|^\d+(\.\d+){3}$/.test(u.hostname) ||
      u.hostname === 'localhost' || /\.(?:local|internal|invalid)$/.test(u.hostname))
    throw Error(code);
  return u;
}

function upstreamBase(value, code = 'bns_upstream_required', allowed = ALLOWED_HOSTS.base) {
  const u = safeHttpsUrl(value, code);
  if (!['', '/'].includes(u.pathname) || !allowed.has(u.hostname)) throw Error(code);
  return {origin: 'https://' + u.hostname, host: u.hostname};
}

// The host serving v2 Search and Listing detail. Buy&Ship runs it apart from the v1 host; it is a bare https
// origin like the base URL. Unset means the guide's layout: the same host as the base URL.
function searchBase(value, base, allowed = ALLOWED_HOSTS.search) {
  // Unset means the guide's layout (search on the base host), so the base host must also be a listed search host.
  if (value === undefined || value === null || value === '') {
    if (!allowed.has(base.host)) throw Error('bns_search_url_invalid');
    return base;
  }
  return upstreamBase(value, 'bns_search_url_invalid', allowed);
}

// Why a call to Buy&Ship failed, as error codes only (ENOTFOUND, ECONNRESET, UND_ERR_CONNECT_TIMEOUT, a TLS code such
// as CERT_HAS_EXPIRED, ...). Node's fetch wraps the socket error in TypeError('fetch failed').cause, and a dual-stack
// connect attempt nests one error per address in AggregateError.errors. Only strings shaped like a code are kept, so
// no error message, header, URL or body can reach the log.
const CODE = /^[A-Z][A-Z0-9_]{1,47}$/;
function failureCause(err) {
  const codes = [];
  const visit = (e, depth) => {
    if (!e || typeof e !== 'object' || depth > 4 || codes.length >= 3) return;
    if (typeof e.code === 'string' && CODE.test(e.code) && !codes.includes(e.code)) codes.push(e.code);
    if (Array.isArray(e.errors)) for (const inner of e.errors.slice(0, 4)) visit(inner, depth + 1);
    visit(e.cause, depth + 1);
  };
  visit(err, 0);
  return codes.length ? codes.join('+') : 'UNKNOWN';
}

// Cloud Run's Direct VPC egress through Cloud NAT can take tens of seconds after an instance starts before outbound
// connections work (2026-11-20: the first token call, 1.4 s after a cold start, failed). A plain TCP connection to
// Buy&Ship's port 443 proves the route, NAT and Buy&Ship's address filter are ready; it is closed at once, before TLS,
// so nothing is sent. The startup probe keeps the instance out of service until one has succeeded.
function tcpReachable(host, {connect = net.connect, timeoutMs = 2000} = {}) {
  return new Promise(resolve => {
    let settled = false, socket;
    try { socket = connect({host, port: 443}); } catch (err) { return resolve({ok: false, cause: failureCause(err)}); }
    const finish = (ok, cause) => { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); resolve({ok, cause}); };
    const timer = setTimeout(() => finish(false, 'TIMEOUT'), timeoutMs);
    socket.once('connect', () => finish(true, null));
    socket.on('error', err => finish(false, failureCause(err)));  // stays attached: a late error must not crash the relay
  });
}

async function waitForEgress(host, {check = tcpReachable, sleep = ms => new Promise(r => setTimeout(r, ms)), attempts = 120,
  pauseMs = 1000, now = () => Date.now()} = {}) {
  const started = now();
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = await check(host);
    if (result.ok) return {ready: true, attempts: attempt, ms: now() - started, last_cause: last};
    last = result.cause;
    if (attempt < attempts) await sleep(pauseMs);
  }
  return {ready: false, attempts, ms: now() - started, last_cause: last};
}

function reply(res, status, code, retryable, extra = {}) {
  const body = JSON.stringify({error: {code, reason_codes: [], retryable}});
  // X-Pot-Relay-Error marks the relay's own refusals, so Pot never reads them as Buy&Ship's answers.
  res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Pot-Relay-Error': code, ...extra});
  res.end(body);
}

function createRelay({upstream, search, allowedHosts = ALLOWED_HOSTS, fetchImpl = fetch, log = line => process.stdout.write(line + '\n'),
  now = () => Date.now(), timeouts = {}, sandboxOrders = false, isReady = () => true} = {}) {
  const base = upstreamBase(upstream, 'bns_upstream_required', allowedHosts.base);
  const tokenTarget = base.origin + '/v1/oauth/token';
  const searchHost = searchBase(search, base, allowedHosts.search);
  const origins = {base: base.origin, search: searchHost.origin};
  return http.createServer((req, res) => {
    const started = now();
    let path = null, routeLabel = null;
    const done = (status, why) => log(JSON.stringify({message: 'bns_relay', path: routeLabel, status, ms: now() - started, ...why}));
    const refuse = (status, code, retryable = false, extra) => { reply(res, status, code, retryable, extra); done(status); };
    // Cloud Run's startup probe: answers from local state only and never contacts Buy&Ship.
    if (req.method === 'GET' && req.url === '/startupz') {
      req.resume();
      const ready = isReady() === true;
      res.writeHead(ready ? 200 : 503, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      return void res.end(JSON.stringify({ready}));
    }
    try { path = new URL(req.url, 'http://relay').pathname; } catch { path = null; }
    let route = req.method === 'POST' && ROUTES.get(path);
    if (route) routeLabel = path;
    if (sandboxOrders === true && req.method === 'POST' && path === '/v1/orders') {
      route = ORDER_ROUTE;
      routeLabel = path;
    } else if (sandboxOrders === true && req.method === 'GET') {
      const read = READBACK.exec(path) || ORDER_REFERENCE_READ.exec(path);
      if (read) { route = ORDER_ROUTE; routeLabel = '/v1/' + read[1] + '/{id}'; }
    }
    if (!route || req.url !== path) { req.resume(); return refuse(404, 'not_found'); }
    // Pot names the host it means: the base host for token, resolve and quote, the search host for v2. A relay
    // pointed at another environment (sandbox vs production) refuses instead of sending credentials to it.
    const expected = route.to === 'search' ? searchHost.host : base.host;
    if (req.headers['x-pot-bns-host'] !== expected) { req.resume(); return refuse(421, 'relay_upstream_mismatch'); }
    const chunks = []; let size = 0, tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size <= MAX_REQUEST) return void chunks.push(chunk);
      tooLarge = true; chunks.length = 0;
      refuse(413, 'invalid_request', false, {Connection: 'close'});
    });
    req.on('error', () => { if (!res.headersSent) refuse(400, 'invalid_request'); });
    req.on('end', async () => {
      if (tooLarge) return;
      if (req.method === 'GET' && size) return refuse(400, 'invalid_request');
      const headers = {};
      for (const name of FORWARD) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
      const controller = new AbortController();
      let timedOut = false, callerGone = false, stage = 'connect';
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeouts[path] ?? route.timeoutMs);
      res.on('close', () => { if (!res.writableFinished) callerGone = true; controller.abort(); });
      try {
        const target = route.to === 'token' ? tokenTarget : origins[route.to] + path;
        const upstreamRes = await fetchImpl(target, {method: req.method, headers, body: req.method === 'GET' ? undefined : Buffer.concat(chunks),
          redirect: 'manual', signal: controller.signal});
        // Never follow, and never pass on, a redirect: credentials must not reach any other location.
        if (upstreamRes.status >= 300 && upstreamRes.status < 400) { controller.abort(); return refuse(502, 'relay_redirect_refused'); }
        stage = 'response_body';
        const reader = upstreamRes.body ? upstreamRes.body.getReader() : null;
        const parts = []; let total = 0;
        while (reader) {
          const {done: end, value} = await reader.read();
          if (end) break;
          total += value.length;
          if (total > route.maxResponse) { controller.abort(); return refuse(502, 'relay_response_too_large'); }
          parts.push(Buffer.from(value));
        }
        const out = {'Cache-Control': 'no-store'};
        const type = upstreamRes.headers.get('content-type');
        if (type) out['Content-Type'] = type;
        const retry = upstreamRes.headers.get('retry-after');
        if (retry && /^\d{1,6}$/.test(retry)) out['Retry-After'] = retry;
        res.writeHead(upstreamRes.status, out);
        res.end(Buffer.concat(parts));
        done(upstreamRes.status);
      } catch (err) {
        // Logged for every failed call (even when the caller has already gone), so an outage can be told apart
        // from a timeout, a lookup failure or a TLS error. Only the stage and error codes are recorded.
        const cause = timedOut ? 'TIMEOUT' : callerGone ? 'CALLER_CLOSED' : failureCause(err);
        const sent = res.headersSent;
        if (!sent) reply(res, 504, 'relay_upstream_unreachable', true);
        done(sent ? res.statusCode : 504, {cause, stage});
      } finally { clearTimeout(timer); }
    });
  });
}

if (require.main === module) {
  // The token URL is fixed; refuse to start rather than ignore a setting someone expects to take effect.
  if (process.env.BNS_TOKEN_URL) throw Error('bns_token_url_unsupported');
  let egressReady = false;
  const server = createRelay({upstream: process.env.BNS_UPSTREAM_BASE_URL, search: process.env.BNS_SEARCH_BASE_URL,
    sandboxOrders: process.env.POT_BNS_SANDBOX_ORDERS_ENABLED === 'true', isReady: () => egressReady});
  // Check the Buy&Ship host itself (the base URL host, which the token, resolve and quote calls use).
  waitForEgress(upstreamBase(process.env.BNS_UPSTREAM_BASE_URL).host).then(result => {
    egressReady = result.ready;
    process.stdout.write(JSON.stringify({message: 'bns_relay_egress', ...result}) + '\n');
  }, () => process.stdout.write(JSON.stringify({message: 'bns_relay_egress', ready: false, last_cause: 'CHECK_FAILED'}) + '\n'));
  server.headersTimeout = 20000; server.requestTimeout = 30000; // request receipt only; answers have per-route limits
  server.listen(Number(process.env.PORT || 8080), () => process.stdout.write(JSON.stringify({message: 'bns_relay_ready'}) + '\n'));
}

module.exports = {createRelay, upstreamBase, searchBase, failureCause, tcpReachable, waitForEgress, ALLOWED_HOSTS, PATHS, ROUTES};
