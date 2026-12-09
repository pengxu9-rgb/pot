'use strict';
// The entry (entry/cloud/beta-entry/runtime.cjs) lets a signed-in browser keep and compress Next's build files, and
// nothing else. The kept route guard (access.cjs) lives only in the entry's parent image, so this test stands in a guard
// that admits every route: the entry's own check alone must keep look-alike paths on "private, no-store".
// entry/tests/ebay-search-routing.test.cjs repeats the main cases against the real kept guard.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash, createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Readable, Writable } = require('node:stream');
const { once } = require('node:events');
const { compileFunction } = require('node:vm');

const repo = path.join(__dirname, '..');
const entryRuntime = compileFunction(readFileSync(path.join(repo, 'entry/cloud/beta-entry/runtime.cjs'), 'utf8'),
  ['require', 'process', 'fetch'], { filename: 'entry-runtime.cjs' });
const KEY = Buffer.alloc(32, 7);
const ACCOUNT = createHash('sha256').update('pot-email-account-v1:shopper@example.com').digest('hex');
const exp = Math.floor(Date.now() / 1000) + 3600;
const SESSION = 'v1.' + ACCOUNT + '.' + exp + '.' + createHmac('sha256', KEY).update('pot-session-v1|' + ACCOUNT + '|' + exp).digest('base64url');
const config = Object.freeze({ publicOrigin: 'https://pot.pivota.cc', alternatePublicOrigins: ['https://pot-beta-388293626878.us-west1.run.app'],
  upstream: 'https://pot-beta-app-388293626878.us-west1.run.app',
  upstreamAudience: 'https://pot-beta-app-gpx4jyrubq-uw.a.run.app', upstreamOrigin: 'http://127.0.0.1:9015' });
const LONG = 'private, max-age=31536000, immutable';
// What Next 15 standalone answers for a build file (read from a local `next build` on 2026-12-08).
const NEXT_ASSET = { 'cache-control': 'public, max-age=31536000, immutable', 'content-type': 'application/javascript; charset=UTF-8',
  vary: 'Accept-Encoding', etag: 'W/"4b168-1a256501b04"', 'last-modified': 'Tue, 08 Dec 2026 15:40:20 GMT', 'accept-ranges': 'bytes' };
const NEXT_MISSING = { 'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate', 'content-type': 'text/html; charset=utf-8' };
const CHROME = 'gzip, deflate, br, zstd';
const CHUNK = '/_next/static/chunks/app/creator/pokemon-collector/shopper/page-243847db2b7074d7.js';
const BODY = Buffer.from('/* fixture chunk */' + 'self.__next_f.push([1,"pokemon card fixture"]);'.repeat(400));

function harness(upstreamReply) {
  let handle;
  const forwarded = [];
  const modules = {
    'node:http': { createServer(listener) { handle = listener; return { listen() {}, close() {} }; } },
    'node:https': { request(options, respond) {
      const transport = { destroy() {}, on() {}, end(body) {
        forwarded.push({ ...options, body: String(body) });
        const { statusCode, headers, body: replyBody } = upstreamReply(options);
        queueMicrotask(() => respond(Object.assign(Readable.from([replyBody]), { statusCode, headers })));
      } };
      return transport;
    } },
    'node:crypto': require('node:crypto'), 'node:zlib': zlib, 'node:stream': require('node:stream'),
    './access.cjs': { createBetaRouteGuard: () => () => true, config },
    '../asset-path.cjs': require(path.join(repo, 'cloud/pokemon/runtime/asset-path.cjs')),
    '../shopper-candidate.cjs': require(path.join(repo, 'cloud/pokemon/runtime/shopper-candidate.cjs')),
    '../page-path.cjs': require(path.join(repo, 'entry/cloud/page-path.cjs')),
  };
  const env = { K_SERVICE: 'pot-beta', GOOGLE_CLOUD_PROJECT: 'pivota-prod', POT_SESSION_KEY: KEY.toString('base64url'),
    RESEND_API_KEY: 're_fixture_only_key', POT_SIGN_IN_FROM: 'Pot <no-reply@pivota.cc>' };
  const claims = Buffer.from(JSON.stringify({ aud: config.upstreamAudience, exp: Date.now() / 1000 + 600 })).toString('base64url');
  entryRuntime(name => Object.hasOwn(modules, name) ? modules[name] : assert.fail('unexpected module ' + name), { env, on() {}, stdout: { write() {} } },
    async url => { assert.equal(url.host, 'metadata.google.internal'); return { ok: true, text: async () => 'synthetic.' + claims + '.signature' }; });
  async function request(url, { method = 'GET', session = SESSION, acceptEncoding = CHROME, headers = {} } = {}) {
    const req = Object.assign(Readable.from([Buffer.alloc(0)]), { url, method, headers: { host: 'pot.pivota.cc',
      ...(session && { cookie: '__Host-pot_session=' + session }), ...(acceptEncoding !== null && { 'accept-encoding': acceptEncoding }),
      ...(method === 'POST' && { origin: config.publicOrigin, 'x-collector-intent': 'decision', 'content-type': 'application/json' }), ...headers } });
    const chunks = [];
    const res = new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
    let reply;
    res.writeHead = (status, headers = {}) => { reply = { status, headers }; res.headersSent = true; };
    const finished = once(res, 'finish');
    await handle(req, res);
    await finished;
    return { ...reply, bytes: Buffer.concat(chunks) };
  }
  return { request, forwarded };
}
const assetApp = () => harness(() => ({ statusCode: 200, headers: { ...NEXT_ASSET, 'content-length': String(BODY.length) }, body: BODY }));
const decode = (reply) => reply.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(reply.bytes)
  : reply.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(reply.bytes) : reply.bytes;
function assertNoStore(reply) {
  // Proxied replies carry "private, no-store"; the entry's own 404/401 answers carry "no-store".
  assert.match(reply.headers['Cache-Control'], /^(?:private, )?no-store$/);
  assert.equal(reply.headers['content-encoding'], undefined);
}

test('a hashed Next build file is kept for a year and sent with brotli when the browser accepts it', async () => {
  const entry = assetApp();
  const reply = await entry.request(CHUNK);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers['Cache-Control'], LONG);
  assert.equal(reply.headers['content-encoding'], 'br');
  assert.equal(reply.headers.vary, 'Accept-Encoding');
  assert.equal(reply.headers['content-length'], undefined);
  assert.equal(reply.headers['content-type'], NEXT_ASSET['content-type']);
  assert.equal(reply.headers['X-Content-Type-Options'], 'nosniff');
  assert.ok(decode(reply).equals(BODY));
  assert.ok(reply.bytes.length < BODY.length / 4);
  // The app is still asked for identity bytes and gets only the signed account, as before.
  assert.equal(entry.forwarded[0].headers['Accept-Encoding'], 'identity');
  assert.equal(entry.forwarded[0].headers['X-Pot-Entry-Principal'], ACCOUNT);
  assert.equal(entry.forwarded[0].headers.cookie, undefined);
});

test('the encoding follows Accept-Encoding: gzip when only gzip is accepted, identity when none is', async () => {
  const entry = assetApp();
  for (const [accept, expected] of [['gzip', 'gzip'], ['br;q=0, gzip', 'gzip'], ['GZIP;q=0.5', 'gzip'], ['*', 'br'],
    ['identity', undefined], ['br;q=0, gzip;q=0', undefined], ['*;q=0', undefined], ['deflate, zstd', undefined],
    ['br;q=banana', undefined], ['', undefined], [null, undefined]]) {
    const reply = await entry.request(CHUNK, { acceptEncoding: accept });
    assert.equal(reply.headers['Cache-Control'], LONG, String(accept));
    assert.equal(reply.headers['content-encoding'], expected, String(accept));
    assert.equal(reply.headers.vary, 'Accept-Encoding');
    assert.ok(decode(reply).equals(BODY), String(accept));
    if (!expected) assert.equal(reply.headers['content-length'], String(BODY.length));
  }
});

test('every build file name Next produced for Pot qualifies: chunks, css, build-id manifests and [param] folders', async () => {
  const entry = harness(() => ({ statusCode: 200, headers: { ...NEXT_ASSET, 'content-type': 'text/css; charset=UTF-8' }, body: BODY }));
  for (const url of ['/_next/static/css/5e16dad8c66cece3.css', '/_next/static/po5ODUyMkAUW4heR-DT7t/_buildManifest.js',
    '/_next/static/po5ODUyMkAUW4heR-DT7t/_ssgManifest.js', '/_next/static/chunks/framework-a6e0b7e30f98059a.js',
    '/_next/static/chunks/4bd1b696-c023c6e3521b1417.js', '/_next/static/chunks/pages/_app-7d307437aca18ad4.js',
    '/_next/static/chunks/app/creator/pokemon-collector/card/[cardId]/page-90327d786737e161.js',
    '/_next/static/media/569ce4b8f30dc480-s.p.woff2']) {
    const reply = await entry.request(url);
    assert.equal(reply.headers['Cache-Control'], LONG, url);
  }
});

test('fonts and images already compressed keep their bytes; an upstream encoding is passed on, never doubled', async () => {
  const font = harness(() => ({ statusCode: 200, headers: { ...NEXT_ASSET, 'content-type': 'font/woff2' }, body: BODY }));
  const reply = await font.request('/_next/static/media/569ce4b8f30dc480-s.p.woff2');
  assert.equal(reply.headers['Cache-Control'], LONG);
  assert.equal(reply.headers['content-encoding'], undefined);
  assert.ok(reply.bytes.equals(BODY));
  const packed = zlib.gzipSync(BODY);
  const gz = harness(() => ({ statusCode: 200, headers: { ...NEXT_ASSET, 'content-encoding': 'gzip' }, body: packed }));
  const passed = await gz.request(CHUNK);
  assert.equal(passed.headers['Cache-Control'], LONG);
  assert.equal(passed.headers['content-encoding'], 'gzip');
  assert.ok(passed.bytes.equals(packed));
});

test('look-alike, query, encoded and traversal paths stay private, no-store and uncompressed even if the app says immutable', async () => {
  const entry = assetApp();
  for (const url of [CHUNK + '?v=1', CHUNK + '?', CHUNK + '#x', '/_next/static/../x.js', '/_next/static/chunks/../../api/x.js',
    '/_next/static/./chunks/a-0123.js', '/_next/static/chunks/%2e%2e/a-0123.js', '/_next/static/chunks/%70age-0123.js',
    '/_next/static//chunks/a-0123.js', '/_next/static/chunks/a-0123.js/', '/_next/static/a-0123.js', '/_next/static/chunks/.a.js',
    '/_next/static/chunks/a-0123.js.map', '/_next/static/chunks/a-0123.html', '/_next/static/chunks\\a-0123.js',
    '/api/_next/static/chunks/a-0123.js', '/x/_next/static/chunks/a-0123.js', '/_next/STATIC/chunks/a-0123.js',
    '/_next/staticx/chunks/a-0123.js', '/_next/data/build/page.json', '//_next/static/chunks/a-0123.js',
    '/creator/pokemon-collector/shopper', '/', '/creator/pokemon-collector/shopper?decision=x']) {
    const reply = await entry.request(url);
    assertNoStore(reply);
  }
  for (const method of ['HEAD', 'POST']) assertNoStore(await entry.request(CHUNK, { method }));
});

test('HTML pages, API replies, a missing chunk and a build file the app did not mark immutable keep no-store', async () => {
  const html = harness(() => ({ statusCode: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, immutable' }, body: BODY }));
  assertNoStore(await html.request('/creator/pokemon-collector/shopper'));
  const api = harness(() => ({ statusCode: 200, headers: { 'content-type': 'application/json', 'cache-control': 'immutable' }, body: BODY }));
  assertNoStore(await api.request('/api/creator-agent/pokemon-collector/bootstrap', { method: 'POST' }));
  const missing = harness(() => ({ statusCode: 404, headers: NEXT_MISSING, body: BODY }));
  assertNoStore(await missing.request(CHUNK));
  for (const cacheControl of [undefined, 'private, no-store', 'public, max-age=31536000', 'immutable-ish', 'no-store, notimmutable']) {
    const plain = harness(() => ({ statusCode: 200, headers: { ...NEXT_ASSET, 'cache-control': cacheControl }, body: BODY }));
    assertNoStore(await plain.request(CHUNK));
  }
  const partial = harness(() => ({ statusCode: 206, headers: NEXT_ASSET, body: BODY }));
  assertNoStore(await partial.request(CHUNK));
});

test('the sign-in check still runs before any build file is fetched or cached', async () => {
  const entry = assetApp();
  for (const session of ['', 'v1.' + ACCOUNT + '.' + exp + '.' + 'A'.repeat(43)]) {
    const reply = await entry.request(CHUNK, { session });
    assert.equal(reply.status, 401);
    assert.equal(reply.headers['Cache-Control'], 'no-store');
  }
  assert.deepEqual(entry.forwarded, []);
});
