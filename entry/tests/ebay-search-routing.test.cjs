'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const { EventEmitter, once } = require('node:events');
const { Readable, Writable } = require('node:stream');
const path = require('node:path');
const { compileFunction } = require('node:vm');

const candidateRoot = process.env.POT_EBAY_ENTRY_TEST_CLOUD || path.join(__dirname, '../cloud');
const retainedRoot = process.env.POT_EBAY_ENTRY_TEST_RETAINED_ROOT || '/app/cloud';
const stable = 'https://pot.pivota.cc';
const regional = 'https://pot-beta-388293626878.us-west1.run.app';
const previewEntry = 'https://ebay-invite-preview---pot-beta-388293626878.us-west1.run.app';
const previewApp = 'https://ebay-invite-preview---pot-beta-app-388293626878.us-west1.run.app';
const config = Object.freeze({ publicOrigin: stable, alternatePublicOrigins: [regional],
  upstream: 'https://pot-beta-app-388293626878.us-west1.run.app',
  upstreamAudience: 'https://pot-beta-app-gpx4jyrubq-uw.a.run.app', upstreamOrigin: 'http://127.0.0.1:9015' });
const page = '/creator/pokemon-collector/ebay';
const shopper = '/creator/pokemon-collector/shopper';
const api = '/api/creator-agent/pokemon-collector/ebay-invite-offers';
const existingApi = '/api/creator-agent/pokemon-collector/shopify-choice';
const staticFile = '/_next/static/chunks/app/creator/pokemon-collector/ebay/page-abcdef.js';
const header = 'x-pot-ebay-search-surface';
const SESSION = 'A'.repeat(43);
const principalOf = session => createHash('sha256').update('pot-browser-account-v1:' + session).digest('hex');

function loadRetained(name, digest) {
  const raw = readFileSync(path.resolve(retainedRoot, name));
  assert.equal(createHash('sha256').update(raw).digest('hex'), digest);
  return compileFunction(raw.toString('utf8'), ['require', 'module'], { filename: name });
}

const entryRuntime = compileFunction(readFileSync(path.resolve(candidateRoot, 'beta-entry/runtime.cjs'), 'utf8'),
  ['require', 'process', 'fetch'], { filename: 'candidate-entry-runtime.cjs' });
const loadPhoneAccess = loadRetained('phone-entry/access.cjs', 'a6796a822ade60d68126cb76f3b077729dda06462b28eb1bdb433b461df80627');
const loadBetaAccess = loadRetained('beta-entry/access.cjs', '16072f06170728f6fe55652711b0b812ca5a988dd35cd53f15b844b352a76b54');
const loadStatic = loadRetained('asset-path.cjs', '17b54f69bdb45b2aa57f0eb43bca03d88618ee8a14a89a4a306fef34bb6b805a');
const noNetwork = () => assert.fail('Unexpected module or network access');

function harness({ regular, preview, candidate, graded, market, orders, invited, expires, onIdentity, settings = config, service = 'pot-beta',
  revision = 'pot-beta-shopprev-0123456789ab' } = {}) {
  const forwarded = [];
  const responses = [];
  const audienceRequests = [];
  const staticPaths = { exports: {} };
  loadStatic(noNetwork, staticPaths);
  const phone = { exports: {} };
  loadPhoneAccess(name => {
    if (name === '../api-path.cjs' || name === '../page-path.cjs') return require(path.resolve(candidateRoot, name.slice(3)));
    if (name === '../asset-path.cjs') return staticPaths.exports;
    if (name === 'google-auth-library') return { OAuth2Client: class { constructor() { noNetwork(); } } };
    return noNetwork();
  }, phone);
  const beta = { exports: {} };
  loadBetaAccess(name => {
    if (name === './config.json') return settings;
    if (name === '../phone-entry/access.cjs') return phone.exports;
    if (name === 'node:crypto') return { createHash };
    return noNetwork();
  }, beta);
  let handle;
  const modules = {
    'node:http': { createServer(listener) { handle = listener; return { listen() {}, close() {} }; } },
    'node:https': { request(options, respond) {
      const transport = new EventEmitter();
      transport.destroy = () => {};
      transport.end = body => {
        forwarded.push({ ...options, body: body.toString() });
        const reply = Object.assign(Readable.from(['synthetic']), { statusCode: 200, headers: { 'content-type': 'text/html' } });
        queueMicrotask(() => respond(reply));
      };
      return transport;
    } },
    '../asset-path.cjs': staticPaths.exports,
    '../shopper-candidate.cjs': require(existsSync(path.join(candidateRoot, 'shopper-candidate.cjs'))
      ? path.join(candidateRoot, 'shopper-candidate.cjs') : '../../cloud/pokemon/runtime/shopper-candidate.cjs'),
    './access.cjs': { ...beta.exports, createBetaVerifier: () => assert.fail('Pot has no sign-in') },
    'node:crypto': require('node:crypto'),
  };
  const proc = { env: { K_SERVICE: service, K_REVISION: revision, GOOGLE_CLOUD_PROJECT: 'pivota-prod',
    POT_EBAY_SEARCH_ENABLED: regular, POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: preview,
    ...(graded !== undefined && { POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED: graded }),
    ...(market !== undefined && { POT_SHOPPER_CANDIDATE_MARKET_READS: market }),
    ...(invited !== undefined && { POT_BNS_INVITED_SANDBOX_ORDERS: invited }),
    ...(orders !== undefined && { POT_BNS_SANDBOX_ORDERS_ENABLED: orders }),
    ...(candidate !== undefined && { POT_SHOPPER_CANDIDATE_ENABLED: candidate }),
    ...(expires !== undefined && { POT_SHOPPER_CANDIDATE_UNTIL: expires }) }, on() {} };
  entryRuntime(name => Object.hasOwn(modules, name) ? modules[name] : noNetwork(), proc, async request => {
    assert.equal(request.host, 'metadata.google.internal');
    const aud = request.searchParams.get('audience');
    audienceRequests.push(aud);
    if (onIdentity) onIdentity();
    const claims = Buffer.from(JSON.stringify({ aud, exp: Date.now() / 1000 + 600 })).toString('base64url');
    return { ok: true, text: async () => 'synthetic.' + claims + '.signature' };
  });

  async function request(url, method = 'GET', { origin = stable, session = SESSION,
    body = method === 'POST' ? '{"query":"Pikachu 025/165"}' : '', ...overrides } = {}) {
    const req = Object.assign(Readable.from([Buffer.from(body)]), { url, method, headers: {
      host: new URL(origin).host, origin, ...(session && { cookie: '__Host-pot_session=' + session }), 'x-collector-intent': 'decision',
      'content-type': 'application/json', ...overrides,
    } });
    const response = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    response.writeHead = (status, headers = {}) => { response.statusCode = status; responses.push({ status, headers }); };
    const finished = once(response, 'finish');
    await handle(req, response);
    await finished;
    return response.statusCode;
  }
  return { request, forwarded, responses, audienceRequests };
}

test('absent, false and malformed regular flags keep eBay off and preserve ordinary routes', async () => {
  for (const regular of [undefined, 'false', 'TRUE']) {
    const entry = harness({ regular });
    for (const origin of [stable, regional]) {
      assert.equal(await entry.request(page, 'GET', { origin, [header]: 'regular' }), 404);
      assert.equal(await entry.request(api, 'POST', { origin, [header]: 'regular' }), 404);
      assert.equal(await entry.request(shopper, 'GET', { origin, [header]: 'regular' }), 200);
      assert.equal(await entry.request(existingApi, 'POST', { origin, [header]: 'preview' }), 200);
    }
    for (const row of entry.forwarded) {
      assert.equal(row.hostname, new URL(config.upstream).hostname);
      assert.equal(row.headers[header], undefined);
    }
    assert.deepEqual(entry.audienceRequests, [config.upstreamAudience]);
  }
});

test('regular eBay requests forward only a server-derived surface and account to the unchanged private app', async () => {
  const entry = harness({ regular: 'true' });
  assert.equal(await entry.request(page, 'GET', { [header]: 'preview' }), 200);
  assert.equal(await entry.request(api, 'POST', { [header]: ['preview', 'forged'], cookie: 'client-supplied',
    'x-pot-beta-principal': 'client-supplied', authorization: 'client-supplied' }), 200);
  assert.deepEqual(entry.audienceRequests, [config.upstreamAudience]);
  for (const row of entry.forwarded) {
    assert.equal(row.hostname, new URL(config.upstream).hostname);
    assert.equal(row.headers.Host, new URL(config.upstream).host);
    assert.equal(row.headers['X-Pot-Beta-Iap'], undefined);
    assert.match(row.headers['X-Pot-Entry-Principal'], /^[a-f0-9]{64}$/);
    assert.notEqual(row.headers['X-Pot-Entry-Principal'], 'client-supplied');
    assert.equal(row.headers[header], 'regular');
    assert.equal(row.headers.cookie, undefined);
    assert.equal(row.headers['x-pot-beta-principal'], undefined);
    assert.match(row.headers.Authorization, /^Bearer synthetic\./);
  }
  assert.equal(entry.forwarded[1].headers.Origin, config.upstreamOrigin);
  assert.equal(entry.forwarded[1].headers['X-Collector-Intent'], 'decision');
  assert.equal(entry.forwarded[1].body, '{"query":"Pikachu 025/165"}');
});

test('regular search requires canonical host, exact path and method, same Origin and JSON intent', async () => {
  const entry = harness({ regular: 'true' });
  for (const [url, method, options] of [
    [page, 'GET', { origin: regional }], [api, 'POST', { origin: regional }],
    [page, 'GET', { origin: previewEntry }], [page, 'GET', { host: 'pot.pivota.cc:443' }],
    [api, 'POST', { origin: regional, host: new URL(stable).host }], [api, 'POST', { 'content-type': 'text/plain' }],
    [api, 'POST', { 'x-collector-intent': 'unexpected' }], [api, 'GET'], [page, 'POST'], [page, 'HEAD'],
    [page + '/', 'GET'], [page + '?foo=bar', 'GET'], [api + '?foo=bar', 'POST'], [api + '/extra', 'POST'],
    [page.replace('/ebay', '/shopper/../ebay'), 'GET'], [api.replace('/ebay-invite-offers', '/extra/%2e%2e/ebay-invite-offers'), 'POST'],
  ]) assert.equal(await entry.request(url, method, { ...options, [header]: 'regular' }), 404);
  assert.deepEqual(entry.forwarded, []);
  assert.deepEqual(entry.audienceRequests, []);
});

test('the regular shopper link has the marker only on the custom domain and no marker escapes to other routes', async () => {
  const entry = harness({ regular: 'true' });
  for (const url of ['/', shopper, shopper + '?decision=fixture']) assert.equal(await entry.request(url), 200);
  for (const [url, method, origin] of [[shopper, 'GET', regional], [existingApi, 'POST', stable], [staticFile, 'GET', stable]])
    assert.equal(await entry.request(url, method, { origin, [header]: 'regular' }), 200);
  assert.equal(entry.forwarded[0].path, shopper);
  assert.deepEqual(entry.forwarded.map(row => row.headers[header]), ['regular', 'regular', 'regular', undefined, undefined, undefined]);
});

test('verified exact tagged preview keeps its own upstream and cannot create a regular surface', async () => {
  const entry = harness({ regular: 'true', preview: 'true' });
  assert.equal(await entry.request(page, 'GET', { origin: stable }), 404);
  assert.equal(await entry.request(page, 'GET', { origin: 'https://other---pot-beta-388293626878.us-west1.run.app' }), 404);
  assert.equal(await entry.request(shopper, 'GET', { origin: previewEntry }), 404);
  assert.equal(await entry.request(page, 'GET', { origin: previewEntry, [header]: 'regular' }), 200);
  assert.equal(await entry.request(api, 'POST', { origin: previewEntry, [header]: 'regular' }), 200);
  assert.equal(await entry.request(staticFile, 'GET', { origin: previewEntry, [header]: 'regular' }), 200);
  assert.ok(entry.forwarded.every(row => row.hostname === new URL(previewApp).hostname));
  assert.deepEqual(entry.forwarded.map(row => row.headers[header]), ['preview', 'preview', undefined]);
  assert.deepEqual(entry.audienceRequests, [config.upstreamAudience]);
});

test('unexpected upstream configuration withholds regular search without disabling ordinary Pot routes', async () => {
  const entry = harness({ regular: 'true', settings: { ...config, upstream: config.upstreamAudience } });
  assert.equal(await entry.request(page), 404);
  assert.equal(await entry.request(shopper), 200);
  assert.equal(entry.forwarded[0].headers[header], undefined);
  assert.throws(() => harness({ preview: 'true', settings: { ...config, upstream: config.upstreamAudience } }),
    /invalid_ebay_invite_preview_configuration/);
  assert.throws(() => harness({ regular: 'true', service: 'pot-beta-app' }), /invalid_beta_configuration/);
});

require('./shopper-candidate-cases.cjs')({ harness, config, stable, regional, shopper, principalOf, SESSION });

const COOKIE = /^__Host-pot_session=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax$/;

test('Pot has no sign-in: a new browser gets a random session cookie and its own account', async () => {
  const entry = harness({ regular: 'true' });
  assert.equal(await entry.request(shopper, 'GET', { session: '' }), 200);
  const minted = COOKIE.exec(entry.responses.at(-1).headers['Set-Cookie'])?.[1];
  assert.ok(minted, 'a session cookie is set');
  assert.equal(entry.forwarded.at(-1).headers['X-Pot-Entry-Principal'], principalOf(minted));
  assert.equal(await entry.request(existingApi, 'POST', { session: minted }), 200);
  assert.equal(entry.responses.at(-1).headers['Set-Cookie'], undefined);
  assert.equal(entry.forwarded.at(-1).headers['X-Pot-Entry-Principal'], principalOf(minted));
  assert.equal(await entry.request(shopper, 'GET', { session: '' }), 200);
  const other = COOKIE.exec(entry.responses.at(-1).headers['Set-Cookie'])?.[1];
  assert.ok(other && other !== minted, 'every new browser gets a different session');
  assert.notEqual(principalOf(other), principalOf(minted));
});

test('malformed, duplicate and client-named accounts are never used; the browser gets a fresh session', async () => {
  const entry = harness({ regular: 'true' });
  const forged = 'a'.repeat(64);
  for (const cookie of ['__Host-pot_session=short', '__Host-pot_session=' + 'A'.repeat(42) + '!',
    '__Host-pot_session=' + SESSION + '; __Host-pot_session=' + 'B'.repeat(43), 'pot_session=' + SESSION, 'other=1']) {
    assert.equal(await entry.request(existingApi, 'POST', { session: '', cookie, 'x-pot-entry-principal': forged,
      'x-pot-beta-principal': forged, 'x-pot-beta-iap': 'client-supplied', 'x-goog-iap-jwt-assertion': 'client-supplied' }), 200);
    const minted = COOKIE.exec(entry.responses.at(-1).headers['Set-Cookie'])?.[1];
    assert.ok(minted, cookie);
    const row = entry.forwarded.at(-1);
    assert.equal(row.headers['X-Pot-Entry-Principal'], principalOf(minted));
    assert.notEqual(row.headers['X-Pot-Entry-Principal'], principalOf(SESSION));
    for (const name of ['x-pot-entry-principal', 'x-pot-beta-principal', 'x-pot-beta-iap', 'X-Pot-Beta-Iap', 'x-goog-iap-jwt-assertion', 'cookie'])
      assert.equal(row.headers[name], undefined, name);
  }
});

test('a refused route never sets a session cookie or reaches the app', async () => {
  const entry = harness({ regular: 'true' });
  assert.equal(await entry.request(api + '/extra', 'POST', { session: '' }), 404);
  assert.equal(await entry.request(existingApi, 'POST', { session: '', origin: 'https://other.example.invalid', host: new URL(stable).host }), 404);
  assert.ok(entry.responses.every(row => row.headers['Set-Cookie'] === undefined));
  assert.deepEqual(entry.forwarded, []);
});

test('health reports the open browsing mode', async () => {
  const entry = harness();
  assert.equal(await entry.request('/health', 'GET', { session: '' }), 200);
  assert.deepEqual(entry.forwarded, []);
});

test('invited order endpoints require the regular authenticated host and a gateway-created marker',async()=>{
  const entry=harness({orders:'true',invited:'true'});
  for(const path of ['sandbox-order','sandbox-order-status','quote-preview']){
    const url='/api/creator-agent/pokemon-collector/commerce/'+path;
    assert.equal(await entry.request(url,'POST',{origin:regional,'x-pot-invited-order-surface':'regular'}),404);
    assert.equal(await entry.request(url,'POST'),200);
  }
  assert.ok(entry.forwarded.every(row=>row.headers['x-pot-invited-order-surface']==='regular'));
  assert.equal(await entry.request(shopper,'GET',{origin:regional,'x-pot-invited-order-surface':'regular'}),200);
  assert.equal(entry.forwarded.at(-1).headers['x-pot-invited-order-surface'],undefined);
  assert.throws(()=>harness({orders:'true',invited:'true',preview:'true'}));
  assert.throws(()=>harness({invited:'true'}));
});
