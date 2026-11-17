'use strict';
// Buy&Ship egress relay. Pot's BNS calls leave Google from one reserved address (the pot-egress NAT) so that
// Buy&Ship can allowlist it; everything else Pot fetches keeps its normal egress. The relay forwards ONLY the
// three calls Pot makes (OAuth token, product resolve, one quote) to ONE configured Buy&Ship host. Orders and
// every other path are refused here too, so the quote-only rule also holds at the network edge.
//
// Cloud Run IAM authenticates the caller with X-Serverless-Authorization, which leaves Authorization free for
// Buy&Ship's own Basic/Bearer credentials. Only Authorization, Content-Type and Accept are forwarded; nothing
// about the request or response bodies or headers is logged.
const http = require('node:http');

const PATHS = new Set(['/v1/oauth/token', '/v1/products/resolve', '/v1/quotes']);
const MAX_REQUEST = 16384;   // Pot's own request limit (bns_transport.OneShotBNSSender)
const MAX_RESPONSE = 262144; // well above Pot's 64 KiB read limit; larger answers are refused, not truncated
const FORWARD = ['authorization', 'content-type', 'accept'];
const UPSTREAM_TIMEOUT_MS = 15000;

function upstreamBase(value) {
  let u;
  try { u = new URL(String(value || '')); } catch { throw Error('bns_upstream_required'); }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash ||
      !['', '/'].includes(u.pathname) || (u.port && u.port !== '443') || /^\[|^\d+(\.\d+){3}$/.test(u.hostname) ||
      u.hostname === 'localhost' || /\.(?:local|internal|invalid)$/.test(u.hostname))
    throw Error('bns_upstream_required');
  return {origin: 'https://' + u.hostname, host: u.hostname};
}

function reply(res, status, code, retryable, extra = {}) {
  const body = JSON.stringify({error: {code, reason_codes: [], retryable}});
  res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra});
  res.end(body);
}

function createRelay({upstream, fetchImpl = fetch, log = line => process.stdout.write(line + '\n'),
  now = () => Date.now(), timeoutMs = UPSTREAM_TIMEOUT_MS} = {}) {
  const base = upstreamBase(upstream);
  return http.createServer((req, res) => {
    const started = now();
    let path = null;
    const done = (status) => log(JSON.stringify({message: 'bns_relay', path, status, ms: now() - started}));
    const refuse = (status, code, retryable = false, extra) => { reply(res, status, code, retryable, extra); done(status); };
    try { path = new URL(req.url, 'http://relay').pathname; } catch { path = null; }
    if (req.method !== 'POST' || !PATHS.has(path) || req.url !== path) { req.resume(); return refuse(404, 'not_found'); }
    // Pot names the host it means. A relay pointed at another environment (sandbox vs production) refuses
    // instead of silently sending credentials to the wrong one.
    if (req.headers['x-pot-bns-host'] !== base.host) { req.resume(); return refuse(421, 'relay_upstream_mismatch'); }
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
      const headers = {};
      for (const name of FORWARD) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      res.on('close', () => controller.abort());
      try {
        const upstreamRes = await fetchImpl(base.origin + path, {method: 'POST', headers, body: Buffer.concat(chunks),
          redirect: 'manual', signal: controller.signal});
        // Never follow, and never pass on, a redirect: credentials must not reach any other location.
        if (upstreamRes.status >= 300 && upstreamRes.status < 400) return refuse(502, 'relay_redirect_refused');
        const reader = upstreamRes.body ? upstreamRes.body.getReader() : null;
        const parts = []; let total = 0;
        while (reader) {
          const {done: end, value} = await reader.read();
          if (end) break;
          total += value.length;
          if (total > MAX_RESPONSE) { controller.abort(); return refuse(502, 'relay_response_too_large'); }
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
      } catch {
        if (!res.headersSent) refuse(504, 'relay_upstream_unreachable', true);
      } finally { clearTimeout(timer); }
    });
  });
}

if (require.main === module) {
  const server = createRelay({upstream: process.env.BNS_UPSTREAM_BASE_URL});
  server.headersTimeout = 20000; server.requestTimeout = 30000;
  server.listen(Number(process.env.PORT || 8080), () => process.stdout.write(JSON.stringify({message: 'bns_relay_ready'}) + '\n'));
}

module.exports = {createRelay, upstreamBase, PATHS};
