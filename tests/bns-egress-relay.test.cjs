'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {createRelay, upstreamBase, searchBase, ALLOWED_HOSTS, ROUTES} = require('../cloud/pokemon/bns-egress/relay.cjs');

const HOST = 'api.bns.example';
const TEST_HOSTS = {base: new Set([HOST]), search: new Set([HOST, 'search.bns.example'])};
function fakeFetch(respond) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({url, init});
    const r = await respond(url, init);
    const body = r.body === undefined ? '{}' : r.body;
    const bytes = new TextEncoder().encode(body);
    return {status: r.status || 200, headers: new Headers(r.headers || {'content-type': 'application/json'}),
      body: new ReadableStream({start(c) { if (bytes.length) c.enqueue(bytes); c.close(); }})};
  };
  return {impl, calls};
}
async function withRelay(opts, run) {
  const logs = [];
  const server = createRelay({upstream: 'https://' + HOST, allowedHosts: TEST_HOSTS, log: l => logs.push(JSON.parse(l)), ...opts});
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { return await run(server.address().port, logs); } finally { await new Promise(r => server.close(r)); }
}
function send(port, {method = 'POST', path = '/v1/quotes', headers = {}, body = '{"items":[]}'} = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, method, path,
      headers: {'x-pot-bns-host': HOST, 'content-type': 'application/json', ...headers}}, res => {
      const parts = []; res.on('data', c => parts.push(c));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString()}));
    });
    req.on('error', reject); req.end(body);
  });
}

test('only https Buy&Ship hosts are accepted as the upstream', () => {
  assert.deepEqual(upstreamBase('https://api.bns.example/', undefined, TEST_HOSTS.base), {origin: 'https://api.bns.example', host: 'api.bns.example'});
  for (const bad of ['http://api.bns.example', 'https://api.bns.example/v1', 'https://u:p@api.bns.example',
    'https://api.bns.example?x=1', 'https://10.0.0.1', 'https://localhost', 'https://metadata.google.internal',
    'https://api.bns.example:8443', '', undefined])
    assert.throws(() => upstreamBase(bad, undefined, TEST_HOSTS.base), /bns_upstream_required/, String(bad));
});

test('the real relay sends only to the exact Buy&Ship hosts it lists; nothing a setting names is trusted', () => {
  assert.deepEqual([...ALLOWED_HOSTS.base], ['u2p-api-uat.buyandship.ai']);
  assert.deepEqual([...ALLOWED_HOSTS.search], ['unification-service-railway-production.up.railway.app']);
  // Each host is allowed only in its own role: the client secret can never be sent to the search host.
  assert.throws(() => upstreamBase('https://unification-service-railway-production.up.railway.app'), /bns_upstream_required/);
  assert.throws(() => createRelay({upstream: 'https://unification-service-railway-production.up.railway.app'}), /bns_upstream_required/);
  assert.throws(() => createRelay({upstream: 'https://u2p-api-uat.buyandship.ai', search: 'https://u2p-api-uat.buyandship.ai'}), /bns_search_url_invalid/);
  assert.throws(() => createRelay({upstream: 'https://u2p-api-uat.buyandship.ai'}), /bns_search_url_invalid/, 'unset search must be a listed search host');
  assert.ok(createRelay({upstream: 'https://u2p-api-uat.buyandship.ai', search: 'https://unification-service-railway-production.up.railway.app'}));
  assert.equal(upstreamBase('https://u2p-api-uat.buyandship.ai').host, 'u2p-api-uat.buyandship.ai');
  for (const bad of ['https://api.bns.example', 'https://u2p-api-uat.buyandship.ai.', 'https://localhost.',
    'https://metadata.google.internal.', 'https://metadata', 'https://kubernetes.default.svc', 'https://foo.local.',
    'https://evil.up.railway.app', 'https://xn--u2p-api-uat-buyandship-ai.example', 'https://buyandship.ai'])
    assert.throws(() => upstreamBase(bad), /bns_upstream_required/, bad);
  assert.throws(() => searchBase('https://evil.up.railway.app', upstreamBase('https://u2p-api-uat.buyandship.ai')), /bns_search_url_invalid/);
  assert.throws(() => createRelay({upstream: 'https://api.bns.example'}), /bns_upstream_required/);
});

test('the v1 calls go to the one host with only the credential and content headers', async () => {
  const f = fakeFetch(() => ({status: 200, body: '{"ok":true}', headers: {'content-type': 'application/json', 'set-cookie': 'a=b', 'x-internal': '1'}}));
  await withRelay({fetchImpl: f.impl}, async (port, logs) => {
    for (const path of ['/v1/oauth/token', '/v1/products/resolve', '/v1/quotes']) {
      const r = await send(port, {path, headers: {authorization: 'Bearer T', accept: 'application/json',
        'x-serverless-authorization': 'Bearer ID', cookie: 'c=d', 'x-forwarded-for': '1.2.3.4'}, body: '{"a":1}'});
      assert.equal(r.status, 200); assert.equal(r.body, '{"ok":true}');
      assert.equal(r.headers['set-cookie'], undefined); assert.equal(r.headers['x-internal'], undefined);
    }
    assert.deepEqual(f.calls.map(c => c.url), ['https://api.bns.example/v1/oauth/token',
      'https://api.bns.example/v1/products/resolve', 'https://api.bns.example/v1/quotes']);
    for (const c of f.calls) {
      assert.deepEqual(c.init.headers, {authorization: 'Bearer T', 'content-type': 'application/json', accept: 'application/json'});
      assert.equal(c.init.method, 'POST'); assert.equal(c.init.redirect, 'manual');
      assert.equal(Buffer.from(c.init.body).toString(), '{"a":1}');
    }
    // Logs carry path, status and duration only: never credentials or bodies.
    assert.deepEqual(Object.keys(logs[0]).sort(), ['message', 'ms', 'path', 'status']);
    assert.ok(!JSON.stringify(logs).includes('Bearer'));
  });
});

test('orders, reads, other methods, query strings and unknown paths are refused without contacting Buy&Ship', async () => {
  const f = fakeFetch(() => ({status: 200}));
  await withRelay({fetchImpl: f.impl}, async port => {
    for (const req of [{path: '/v1/orders'}, {path: '/v1/orders/x', method: 'GET', body: ''}, {path: '/v1/quotes/abc', method: 'GET', body: ''},
      {path: '/v1/quotes?x=1'}, {path: '/v1/quotes/'}, {path: '//v1/quotes'}, {path: '/v1/%71uotes'}, {path: '/'},
      {path: '/v1/quotes', method: 'PUT'}, {path: '/v1/oauth/token', method: 'GET', body: ''},
      {path: '/v2/search', method: 'GET', body: ''}, {path: '/v2/search?q=x'}, {path: '/v2/listing/'}, {path: '/v2/orders'},
      {path: '/v2/quotes'}, {path: '/oauth/token'}, {path: '/token'}]) {
      const r = await send(port, req);
      assert.equal(r.status, 404, JSON.stringify(req)); assert.equal(JSON.parse(r.body).error.code, 'not_found');
    }
  });
  assert.equal(f.calls.length, 0);
});

test('a request meant for another Buy&Ship host is refused rather than sent with its credentials', async () => {
  const f = fakeFetch(() => ({status: 200}));
  await withRelay({fetchImpl: f.impl}, async port => {
    assert.equal((await send(port, {headers: {'x-pot-bns-host': 'sandbox.bns.example'}})).status, 421);
    assert.equal((await send(port, {headers: {'x-pot-bns-host': ''}})).status, 421);
  });
  assert.equal(f.calls.length, 0);
});

test('Buy&Ship status, error body and a numeric Retry-After pass through unchanged', async () => {
  const body = '{"error":{"code":"too_many_requests","retryable":true}}';
  const f = fakeFetch(() => ({status: 429, body, headers: {'content-type': 'application/json', 'retry-after': '7'}}));
  await withRelay({fetchImpl: f.impl}, async port => {
    const r = await send(port);
    assert.equal(r.status, 429); assert.equal(r.body, body); assert.equal(r.headers['retry-after'], '7');
  });
  const g = fakeFetch(() => ({status: 503, body: '', headers: {'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT'}}));
  await withRelay({fetchImpl: g.impl}, async port => {
    const r = await send(port);
    assert.equal(r.status, 503); assert.equal(r.headers['retry-after'], undefined);
  });
});

test('redirects, oversized answers and an unreachable Buy&Ship become relay errors, never partial passthrough', async () => {
  const redirect = fakeFetch(() => ({status: 302, headers: {location: 'https://elsewhere.example/'}, body: 'x'}));
  await withRelay({fetchImpl: redirect.impl}, async port => {
    const r = await send(port);
    assert.equal(r.status, 502); assert.equal(JSON.parse(r.body).error.code, 'relay_redirect_refused');
    assert.equal(r.headers.location, undefined);
  });
  const big = fakeFetch(() => ({status: 200, body: 'x'.repeat(262145)}));
  await withRelay({fetchImpl: big.impl}, async port => {
    const r = await send(port);
    assert.equal(r.status, 502); assert.equal(JSON.parse(r.body).error.code, 'relay_response_too_large');
  });
  await withRelay({fetchImpl: async () => { throw Error('ECONNRESET'); }}, async port => {
    const r = await send(port);
    assert.equal(r.status, 504);
    assert.deepEqual(JSON.parse(r.body).error, {code: 'relay_upstream_unreachable', reason_codes: [], retryable: true});
  });
  const slow = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Error('aborted'))));
  await withRelay({fetchImpl: slow, timeouts: {'/v1/quotes': 50}}, async port => {
    assert.equal((await send(port)).status, 504);
  });
});

test('a request body over 16 KiB is refused before anything is sent', async () => {
  const f = fakeFetch(() => ({status: 200}));
  await withRelay({fetchImpl: f.impl}, async port => {
    const r = await send(port, {body: 'x'.repeat(16385)}).catch(e => ({status: 'reset', error: e.code}));
    assert.ok(r.status === 413 || r.status === 'reset', JSON.stringify(r));
    assert.equal((await send(port, {body: 'x'.repeat(16384)})).status, 200);
  });
  assert.equal(f.calls.length, 1);
});

test('the token call always goes to {base}/v1/oauth/token: no setting can move the client secret or reach orders', async () => {
  const f = fakeFetch(() => ({status: 200, body: '{"ok":true}'}));
  // A token setting is not an option any more; passing one changes nothing.
  await withRelay({fetchImpl: f.impl, token: 'https://u2p-api-uat.buyandship.ai/v1/orders'}, async port => {
    assert.equal((await send(port, {path: '/v1/oauth/token', headers: {authorization: 'Basic X'}})).status, 200);
    // The token call must name the base host; naming any other host is refused before the secret leaves.
    assert.equal((await send(port, {path: '/v1/oauth/token', headers: {'x-pot-bns-host': 'auth.bns.example'}})).status, 421);
  });
  assert.deepEqual(f.calls.map(c => c.url), ['https://api.bns.example/v1/oauth/token']);
  const relaySource = require('node:fs').readFileSync(require.resolve('../cloud/pokemon/bns-egress/relay.cjs'), 'utf8');
  assert.match(relaySource, /if \(process\.env\.BNS_TOKEN_URL\) throw Error\('bns_token_url_unsupported'\)/);
});

test("the relay's own refusals carry X-Pot-Relay-Error; Buy&Ship's answers never do", async () => {
  const upstream = fakeFetch(() => ({status: 429, body: '{"error":{"code":"too_many_requests","retryable":true}}',
    headers: {'content-type': 'application/json', 'x-pot-relay-error': 'forged'}}));
  await withRelay({fetchImpl: upstream.impl}, async port => {
    const r = await send(port);
    assert.equal(r.status, 429); assert.equal(r.headers['x-pot-relay-error'], undefined);
    for (const [req, code] of [[{path: '/v1/orders'}, 'not_found'], [{headers: {'x-pot-bns-host': 'x.example'}}, 'relay_upstream_mismatch']]) {
      const refused = await send(port, req);
      assert.equal(refused.headers['x-pot-relay-error'], code);
    }
  });
  const redirect = fakeFetch(() => ({status: 302, headers: {location: 'https://elsewhere.example/'}}));
  await withRelay({fetchImpl: redirect.impl}, async port => {
    const r = await send(port);
    assert.equal(r.headers['x-pot-relay-error'], 'relay_redirect_refused');
    assert.equal(redirect.calls[0].init.signal.aborted, true, 'the redirect answer is released, not left open');
  });
});

test('an answer of exactly the cap passes; one byte more is refused', async () => {
  const exact = fakeFetch(() => ({status: 200, body: 'x'.repeat(262144)}));
  await withRelay({fetchImpl: exact.impl}, async port => assert.equal((await send(port)).status, 200));
});

test('Search may wait up to its 30 s deadline and return a whole list; other calls keep the tighter limits', async () => {
  // A search answer of 1.5 MB passes; the same size from the quote call is refused.
  const big = fakeFetch(() => ({status: 200, body: 'x'.repeat(1500000)}));
  await withRelay({fetchImpl: big.impl}, async port => {
    const ok = await send(port, {path: '/v2/search'});
    assert.equal(ok.status, 200); assert.equal(ok.body.length, 1500000);
    assert.equal((await send(port, {path: '/v2/listing'})).status, 502);
    assert.equal((await send(port, {path: '/v1/quotes'})).status, 502);
  });
  const huge = fakeFetch(() => ({status: 200, body: 'x'.repeat(2097153)}));
  await withRelay({fetchImpl: huge.impl}, async port => {
    const r = await send(port, {path: '/v2/search'});
    assert.equal(r.status, 502); assert.equal(JSON.parse(r.body).error.code, 'relay_response_too_large');
  });
  // Each route keeps its own clock: a short quote limit does not cut a search short.
  let release;
  const gate = new Promise(r => { release = r; });
  const timed = fakeFetch(async (url, init) => {
    if (url.endsWith('/v1/quotes')) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Error('aborted'))));
    await gate; return {status: 200, body: '{"results":[]}'};
  });
  await withRelay({fetchImpl: timed.impl, timeouts: {'/v1/quotes': 30}}, async port => {
    const search = send(port, {path: '/v2/search'});
    try {
      const started = Date.now();
      assert.equal((await send(port, {path: '/v1/quotes'})).status, 504);
      assert.ok(Date.now() - started < 2000, 'the per-route limit, not a shared default, ended the quote call');
    } finally { release(); }
    assert.equal((await search).status, 200);
  });
  const {ROUTES} = require('../cloud/pokemon/bns-egress/relay.cjs');
  assert.equal(ROUTES.get('/v2/search').timeoutMs, 31000);
  assert.equal(ROUTES.get('/v2/listing').timeoutMs, 21000);
  assert.ok(!ROUTES.has('/v1/orders') && !ROUTES.has('/v2/orders'));
});

test('Search and Listing detail can live on their own host; token, resolve and quote stay on the base host', async () => {
  const SEARCH = 'search.bns.example';
  const base = upstreamBase('https://' + HOST, undefined, TEST_HOSTS.base);
  assert.deepEqual(searchBase(undefined, base, TEST_HOSTS.search), base);
  assert.deepEqual(searchBase('', base, TEST_HOSTS.search), base);
  assert.deepEqual(searchBase('https://' + SEARCH + '/', base, TEST_HOSTS.search), {origin: 'https://' + SEARCH, host: SEARCH});
  for (const bad of ['http://search.bns.example', 'https://search.bns.example/v2', 'https://u:p@search.bns.example',
    'https://search.bns.example?x=1', 'https://10.0.0.1', 'https://localhost', 'https://metadata.google.internal',
    'https://search.bns.example:8443', 'not a url'])
    assert.throws(() => searchBase(bad, base, TEST_HOSTS.search), /bns_search_url_invalid/, String(bad));
  assert.throws(() => createRelay({upstream: 'https://' + HOST, allowedHosts: TEST_HOSTS, search: 'http://' + SEARCH}), /bns_search_url_invalid/);

  const f = fakeFetch(() => ({status: 200, body: '{"ok":true}'}));
  await withRelay({fetchImpl: f.impl, search: 'https://' + SEARCH}, async port => {
    for (const path of ['/v1/oauth/token', '/v1/products/resolve', '/v1/quotes'])
      assert.equal((await send(port, {path})).status, 200, path);
    for (const path of ['/v2/search', '/v2/listing'])
      assert.equal((await send(port, {path, headers: {'x-pot-bns-host': SEARCH, authorization: 'Bearer T'}})).status, 200, path);
    // Each call must name the host it actually goes to, so a misrouted call is refused before credentials leave.
    for (const path of ['/v2/search', '/v2/listing'])
      assert.equal((await send(port, {path})).status, 421, path + ' naming the base host');
    for (const path of ['/v1/oauth/token', '/v1/quotes'])
      assert.equal((await send(port, {path, headers: {'x-pot-bns-host': SEARCH}})).status, 421, path + ' naming the search host');
  });
  assert.deepEqual(f.calls.map(c => c.url), ['https://api.bns.example/v1/oauth/token', 'https://api.bns.example/v1/products/resolve',
    'https://api.bns.example/v1/quotes', 'https://search.bns.example/v2/search', 'https://search.bns.example/v2/listing']);
  for (const c of f.calls) assert.equal(c.init.redirect, 'manual');
});

test('a failed call to Buy&Ship is logged with its stage and error codes only, never message text', async () => {
  const {failureCause} = require('../cloud/pokemon/bns-egress/relay.cjs');
  const coded = (code, message = 'secret-ish text Authorization: Basic abc') => Object.assign(Error(message), {code});
  // Shapes Node's fetch produces: TypeError('fetch failed') with the socket error as cause, or an AggregateError per address.
  assert.equal(failureCause(new TypeError('fetch failed', {cause: coded('ENOTFOUND')})), 'ENOTFOUND');
  assert.equal(failureCause(new TypeError('fetch failed', {cause: new AggregateError([coded('ENETUNREACH'), coded('ECONNREFUSED')], 'x')})),
    'ENETUNREACH+ECONNREFUSED');
  assert.equal(failureCause(new TypeError('fetch failed', {cause: coded('UND_ERR_CONNECT_TIMEOUT')})), 'UND_ERR_CONNECT_TIMEOUT');
  for (const bad of [Error('ECONNRESET'), coded('econnreset'), coded('E'), coded('ECONN RESET'), coded('A'.repeat(49)), coded(42), null, 'ENOTFOUND'])
    assert.equal(failureCause(bad), 'UNKNOWN', String(bad && bad.code));
  const loop = {code: 'ECONNRESET'}; loop.cause = loop;
  assert.equal(failureCause(loop), 'ECONNRESET');
  assert.equal(failureCause({errors: Array.from({length: 9}, (_, i) => coded('E' + 'X'.repeat(i + 1)))}).split('+').length, 3);

  const throwing = err => async () => { throw err; };
  await withRelay({fetchImpl: throwing(new TypeError('fetch failed', {cause: coded('ECONNRESET')}))}, async (port, logs) => {
    const r = await send(port, {headers: {authorization: 'Basic c2VjcmV0'}});
    assert.equal(r.status, 504); assert.equal(r.headers['x-pot-relay-error'], 'relay_upstream_unreachable');
    assert.deepEqual(Object.keys(logs.at(-1)).sort(), ['cause', 'message', 'ms', 'path', 'stage', 'status']);
    assert.deepEqual([logs.at(-1).cause, logs.at(-1).stage, logs.at(-1).status], ['ECONNRESET', 'connect', 504]);
    assert.doesNotMatch(JSON.stringify(logs), /secret|Basic|c2VjcmV0|fetch failed/);
    assert.doesNotMatch(r.body, /ECONNRESET|secret/, 'the cause is logged, never sent back');
  });
  // The answer's body breaking off mid-stream is a different stage from failing to connect.
  const broken = async () => ({status: 200, headers: new Headers({'content-type': 'application/json'}),
    body: new ReadableStream({start(c) { c.enqueue(new TextEncoder().encode('{"a"')); c.error(coded('UND_ERR_SOCKET')); }})});
  await withRelay({fetchImpl: broken}, async (port, logs) => {
    assert.equal((await send(port)).status, 504);
    assert.deepEqual([logs.at(-1).cause, logs.at(-1).stage], ['UND_ERR_SOCKET', 'response_body']);
  });
  const slow = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(coded('ABORT_ERR'))));
  await withRelay({fetchImpl: slow, timeouts: {'/v1/quotes': 30}}, async (port, logs) => {
    assert.equal((await send(port)).status, 504);
    assert.deepEqual([logs.at(-1).cause, logs.at(-1).stage], ['TIMEOUT', 'connect']);
  });
  // Pot giving up first is logged as such, not as a Buy&Ship failure.
  await withRelay({fetchImpl: slow}, async (port, logs) => {
    await new Promise(resolve => {
      const req = http.request({host: '127.0.0.1', port, method: 'POST', path: '/v1/quotes', headers: {'x-pot-bns-host': HOST}});
      req.on('error', () => {}); req.end('{}');
      setTimeout(() => { req.destroy(); resolve(); }, 30);
    });
    for (let i = 0; i < 50 && !logs.length; i++) await new Promise(r => setTimeout(r, 10));
    assert.deepEqual([logs.at(-1).cause, logs.at(-1).stage], ['CALLER_CLOSED', 'connect']);
  });
  // Successful calls keep the original four-field line.
  await withRelay({fetchImpl: fakeFetch(() => ({status: 200})).impl}, async (port, logs) => {
    await send(port);
    assert.deepEqual(Object.keys(logs.at(-1)).sort(), ['message', 'ms', 'path', 'status']);
  });
});

test("the cause code matches what Node's own fetch throws for a refused connection (a closed local port)", async () => {
  const {failureCause} = require('../cloud/pokemon/bns-egress/relay.cjs');
  const closed = http.createServer(); await new Promise(r => closed.listen(0, '127.0.0.1', r));
  const port = closed.address().port; await new Promise(r => closed.close(r));
  const refused = await fetch('https://127.0.0.1:' + port + '/', {method: 'POST'}).catch(e => e);
  assert.equal(failureCause(refused), 'ECONNREFUSED');
});

test('the startup probe reports readiness from local state and never contacts Buy&Ship', async () => {
  let ready = false;
  const upstream = fakeFetch(() => ({status: 200}));
  await withRelay({fetchImpl: upstream.impl, isReady: () => ready}, async (port, logs) => {
    const probe = () => new Promise((resolve, reject) => {
      http.get({host: '127.0.0.1', port, path: '/startupz'}, res => {
        const parts = []; res.on('data', c => parts.push(c)); res.on('end', () => resolve({status: res.statusCode, body: Buffer.concat(parts).toString()}));
      }).on('error', reject);
    });
    assert.deepEqual(await probe(), {status: 503, body: '{"ready":false}'});
    ready = 'yes';  // only exactly true counts
    assert.equal((await probe()).status, 503);
    ready = true;
    assert.deepEqual(await probe(), {status: 200, body: '{"ready":true}'});
    assert.equal(logs.length, 0, 'probes are not logged');
    // Only GET of the exact path is the probe; anything else is still refused like any unknown route.
    assert.equal((await send(port, {path: '/startupz'})).status, 404);
    assert.equal((await send(port, {method: 'GET', path: '/startupz?x=1'})).status, 404);
    assert.equal(upstream.calls.length, 0);
    assert.deepEqual(logs.map(l => l.status), [404, 404], 'only the two refused requests are logged');
  });
});

test('egress readiness: a TCP connection to port 443 that is closed at once, retried until it succeeds', async () => {
  const {tcpReachable, waitForEgress} = require('../cloud/pokemon/bns-egress/relay.cjs');
  const {EventEmitter} = require('node:events');
  const fakeSocket = (behave) => (opts) => {
    const s = new EventEmitter(); s.opts = opts; s.destroyed = false; s.writes = 0;
    s.destroy = () => { s.destroyed = true; }; s.write = () => { s.writes++; };
    setImmediate(() => behave(s)); fakeSocket.last = s; return s;
  };
  let r = await tcpReachable('api.bns.example', {connect: fakeSocket(s => s.emit('connect'))});
  assert.deepEqual(r, {ok: true, cause: null});
  assert.deepEqual(fakeSocket.last.opts, {host: 'api.bns.example', port: 443});
  assert.equal(fakeSocket.last.destroyed, true); assert.equal(fakeSocket.last.writes, 0, 'nothing is sent');
  r = await tcpReachable('h', {connect: fakeSocket(s => { s.emit('error', Object.assign(Error('m'), {code: 'ENETUNREACH'})); s.emit('error', Error('late')); })});
  assert.deepEqual(r, {ok: false, cause: 'ENETUNREACH'});
  r = await tcpReachable('h', {connect: fakeSocket(() => {}), timeoutMs: 20});
  assert.deepEqual(r, {ok: false, cause: 'TIMEOUT'}); assert.equal(fakeSocket.last.destroyed, true);
  // A real refused connection on a closed local port.
  const closed = http.createServer(); await new Promise(res => closed.listen(0, '127.0.0.1', res));
  const port = closed.address().port; await new Promise(res => closed.close(res));
  const real = await new Promise(resolve => tcpReachable('127.0.0.1', {connect: o => require('node:net').connect({...o, port})}).then(resolve));
  assert.deepEqual(real, {ok: false, cause: 'ECONNREFUSED'});

  const results = [{ok: false, cause: 'TIMEOUT'}, {ok: false, cause: 'ENETUNREACH'}, {ok: true, cause: null}];
  const pauses = []; let t = 0;
  const waited = await waitForEgress('h', {check: async () => results.shift(), sleep: async ms => { pauses.push(ms); t += ms; }, now: () => t});
  assert.deepEqual(waited, {ready: true, attempts: 3, ms: 2000, last_cause: 'ENETUNREACH'});
  assert.deepEqual(pauses, [1000, 1000]);
  const never = await waitForEgress('h', {check: async () => ({ok: false, cause: 'ECONNREFUSED'}), sleep: async () => {}, attempts: 4});
  assert.deepEqual([never.ready, never.attempts, never.last_cause], [false, 4, 'ECONNREFUSED']);
});

test('the relay process starts serving its probe at once and stays unready while Buy&Ship cannot be reached', async () => {
  const {spawn} = require('node:child_process');
  const path = require('node:path');
  const {tcpReachable} = require('../cloud/pokemon/bns-egress/relay.cjs');
  assert.deepEqual(await tcpReachable('h', {connect: () => { throw Object.assign(Error('x'), {code: 'ERR_SOCKET_BAD_PORT'}); }}),
    {ok: false, cause: 'ERR_SOCKET_BAD_PORT'}, 'a connect that throws is a failed check, not a crash');
  const free = http.createServer(); await new Promise(r => free.listen(0, '127.0.0.1', r));
  const port = free.address().port; await new Promise(r => free.close(r));
  // The offline guard makes every outside connection throw, so the real startup check fails without leaving this machine.
  const child = spawn(process.execPath, ['--require', path.resolve(__dirname, 'helpers/offline-network-guard.cjs'),
    path.resolve(__dirname, '../cloud/pokemon/bns-egress/relay.cjs')], {env: {PATH: process.env.PATH, PORT: String(port),
    BNS_UPSTREAM_BASE_URL: 'https://u2p-api-uat.buyandship.ai', BNS_SEARCH_BASE_URL: 'https://unification-service-railway-production.up.railway.app'},
    stdio: ['ignore', 'pipe', 'pipe']});
  try {
    let out = '';
    child.stdout.on('data', c => { out += c; });
    for (let i = 0; i < 100 && !out.includes('bns_relay_ready'); i++) await new Promise(r => setTimeout(r, 20));
    assert.match(out, /bns_relay_ready/);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(child.exitCode, null, 'still running after failed checks');
    assert.doesNotMatch(out, /bns_relay_egress/, 'not ready, so no readiness line yet');
    const probe = await new Promise((resolve, reject) => http.get({host: '127.0.0.1', port, path: '/startupz'},
      res => { res.resume(); resolve(res.statusCode); }).on('error', reject));
    assert.equal(probe, 503, 'Cloud Run keeps an instance whose egress is not ready out of service');
  } finally { child.kill(); }
});

test('the relay waits longer for each Buy&Ship call than Pot does', () => {
  // Pot's per-call limit lives in its Python client; the relay must not cut a call that Pot is still waiting for.
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../commerce-backend/pokemon_index/bns_transport.py'), 'utf8');
  const match = source.match(/^BNS_REQUEST_SECONDS = (\d+)$/m);
  assert.ok(match, 'BNS_REQUEST_SECONDS not found');
  const potMs = Number(match[1]) * 1000;
  assert.equal(potMs, 10000);
  for (const path of ['/v1/oauth/token', '/v1/products/resolve', '/v1/quotes'])
    assert.ok(ROUTES.get(path).timeoutMs > potMs, path);
});

test('sandbox orders opt-in accepts documented UUIDs and UAT order references without logging either identifier', async () => {
  const id = '00000000-0000-4000-a000-000000000001';
  const f = fakeFetch((_url, init) => ({status: init.method === 'POST' ? 201 : 200}));
  await withRelay({fetchImpl: f.impl, sandboxOrders: true}, async (port, logs) => {
    assert.equal((await send(port, {path: '/v1/orders', body: '{"quote_id":"fixture"}'})).status, 201);
    for (const name of ['orders', 'quotes']) {
      const path = '/v1/' + name + '/' + id;
      assert.equal((await send(port, {method: 'GET', path, body: ''})).status, 200);
      assert.equal(f.calls.at(-1).init.method, 'GET');
      assert.equal(f.calls.at(-1).init.body, undefined);
      assert.equal(f.calls.at(-1).url, 'https://' + HOST + path);
      for (const wrong of [path + '?', path + '/extra', '/v1/' + name + '/bad-id']) {
        assert.equal((await send(port, {method: 'GET', path: wrong, body: ''})).status, 404);
      }
      assert.equal((await send(port, {path})).status, 404);
    }
    const reference = 'AB2C3DX';
    const path = '/v1/orders/' + reference;
    assert.equal((await send(port, {method: 'GET', path, body: ''})).status, 200);
    assert.equal(f.calls.at(-1).url, 'https://' + HOST + path);
    for (const wrong of ['/v1/quotes/' + reference, '/v1/orders/ABCDefg', '/v1/orders/ABCDEFA0',
        '/v1/orders/ABCDEF', '/v1/orders/lookup', path + '?', path + '/extra']) {
      assert.equal((await send(port, {method: 'GET', path: wrong, body: ''})).status, 404);
    }
    assert.equal((await send(port, {path})).status, 404);
    assert.equal(f.calls.length, 4);
    assert.ok(!JSON.stringify(logs).includes(id));
    assert.ok(!JSON.stringify(logs).includes(reference));
  });
});
