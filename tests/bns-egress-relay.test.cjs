'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {createRelay, upstreamBase, tokenUrl, searchBase} = require('../cloud/pokemon/bns-egress/relay.cjs');

const HOST = 'api.bns.example';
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
  const server = createRelay({upstream: 'https://' + HOST, log: l => logs.push(JSON.parse(l)), ...opts});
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
  assert.deepEqual(upstreamBase('https://api.bns.example/'), {origin: 'https://api.bns.example', host: 'api.bns.example'});
  for (const bad of ['http://api.bns.example', 'https://api.bns.example/v1', 'https://u:p@api.bns.example',
    'https://api.bns.example?x=1', 'https://10.0.0.1', 'https://localhost', 'https://metadata.google.internal',
    'https://api.bns.example:8443', '', undefined])
    assert.throws(() => upstreamBase(bad), /bns_upstream_required/, String(bad));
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

test('the token URL Buy&Ship sends may be on its own host; it is one fixed https URL', () => {
  const base = upstreamBase('https://api.bns.example');
  assert.equal(tokenUrl(undefined, base), 'https://api.bns.example/v1/oauth/token');
  assert.equal(tokenUrl('', base), 'https://api.bns.example/v1/oauth/token');
  assert.equal(tokenUrl('https://auth.bns.example/oauth2/token', base), 'https://auth.bns.example/oauth2/token');
  for (const bad of ['http://auth.bns.example/oauth2/token', 'https://auth.bns.example', 'https://auth.bns.example/',
    'https://auth.bns.example/t?x=1', 'https://auth.bns.example/t#f', 'https://u:p@auth.bns.example/t', 'https://10.0.0.1/t',
    'https://localhost/t', 'https://metadata.google.internal/t', 'https://auth.bns.example:8443/t', 'https://auth.bns.example//t',
    'not a url'])
    assert.throws(() => tokenUrl(bad, base), /bns_token_url_invalid/, String(bad));
  assert.throws(() => createRelay({upstream: 'https://api.bns.example', token: 'http://auth.bns.example/t'}), /bns_token_url_invalid/);
});

test('the token call goes to the configured token URL; Search and Listing detail go to the base host', async () => {
  const f = fakeFetch(() => ({status: 200, body: '{"ok":true}'}));
  await withRelay({fetchImpl: f.impl, token: 'https://auth.bns.example/oauth2/token'}, async port => {
    for (const path of ['/v1/oauth/token', '/v2/search', '/v2/listing', '/v1/quotes'])
      assert.equal((await send(port, {path, headers: {authorization: 'Basic X'}})).status, 200, path);
  });
  assert.deepEqual(f.calls.map(c => c.url), ['https://auth.bns.example/oauth2/token', 'https://api.bns.example/v2/search',
    'https://api.bns.example/v2/listing', 'https://api.bns.example/v1/quotes']);
  for (const c of f.calls) assert.equal(c.init.redirect, 'manual');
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
  const base = upstreamBase('https://' + HOST);
  assert.deepEqual(searchBase(undefined, base), base);
  assert.deepEqual(searchBase('', base), base);
  assert.deepEqual(searchBase('https://' + SEARCH + '/', base), {origin: 'https://' + SEARCH, host: SEARCH});
  for (const bad of ['http://search.bns.example', 'https://search.bns.example/v2', 'https://u:p@search.bns.example',
    'https://search.bns.example?x=1', 'https://10.0.0.1', 'https://localhost', 'https://metadata.google.internal',
    'https://search.bns.example:8443', 'not a url'])
    assert.throws(() => searchBase(bad, base), /bns_search_url_invalid/, String(bad));
  assert.throws(() => createRelay({upstream: 'https://' + HOST, search: 'http://' + SEARCH}), /bns_search_url_invalid/);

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
