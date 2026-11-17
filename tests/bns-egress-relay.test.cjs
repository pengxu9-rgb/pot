'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {createRelay, upstreamBase} = require('../cloud/pokemon/bns-egress/relay.cjs');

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

test('the three quote-only calls go to the one host with only the credential and content headers', async () => {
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
      {path: '/v1/quotes', method: 'PUT'}, {path: '/v1/oauth/token', method: 'GET', body: ''}]) {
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
  await withRelay({fetchImpl: slow, timeoutMs: 50}, async port => {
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
