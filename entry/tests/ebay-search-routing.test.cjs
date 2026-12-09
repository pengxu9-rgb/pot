'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, createHmac } = require('node:crypto');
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
const KEY = Buffer.alloc(32, 7);
const SIGN_IN_ENV = { POT_SESSION_KEY: KEY.toString('base64url'), RESEND_API_KEY: 're_fixture_only_key', POT_SIGN_IN_FROM: 'Pot <no-reply@pivota.cc>' };
const mac = text => createHmac('sha256', KEY).update(text).digest('base64url');
const accountOf = email => createHash('sha256').update('pot-email-account-v1:' + email).digest('hex');
const ACCOUNT = accountOf('shopper@example.com');
const signed = (account = ACCOUNT, exp = Math.floor(Date.now() / 1000) + 3600) =>
  'v1.' + account + '.' + exp + '.' + mac('pot-session-v1|' + account + '|' + exp);
const SESSION = signed();
const principalOf = () => ACCOUNT;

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
  revision = 'pot-beta-shopprev-0123456789ab', signIn = SIGN_IN_ENV, resendOk = true,
  upstreamReply = () => ({ statusCode: 200, headers: { 'content-type': 'text/html' }, body: 'synthetic' }) } = {}) {
  const forwarded = [];
  const responses = [];
  const emails = [];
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
        const { statusCode, headers, body: replyBody } = upstreamReply(options);
        const reply = Object.assign(Readable.from([Buffer.from(replyBody)]), { statusCode, headers });
        queueMicrotask(() => respond(reply));
      };
      return transport;
    } },
    '../asset-path.cjs': staticPaths.exports,
    '../shopper-candidate.cjs': require(existsSync(path.join(candidateRoot, 'shopper-candidate.cjs'))
      ? path.join(candidateRoot, 'shopper-candidate.cjs') : '../../cloud/pokemon/runtime/shopper-candidate.cjs'),
    './access.cjs': { ...beta.exports, createBetaVerifier: () => assert.fail('Pot has no sign-in') },
    'node:crypto': require('node:crypto'),
    'node:zlib': require('node:zlib'),
    'node:stream': require('node:stream'),
    '../page-path.cjs': require(path.join(candidateRoot, 'page-path.cjs')),
  };
  const proc = { env: { ...signIn, K_SERVICE: service, K_REVISION: revision, GOOGLE_CLOUD_PROJECT: 'pivota-prod',
    POT_EBAY_SEARCH_ENABLED: regular, POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: preview,
    ...(graded !== undefined && { POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED: graded }),
    ...(market !== undefined && { POT_SHOPPER_CANDIDATE_MARKET_READS: market }),
    ...(invited !== undefined && { POT_BNS_INVITED_SANDBOX_ORDERS: invited }),
    ...(orders !== undefined && { POT_BNS_SANDBOX_ORDERS_ENABLED: orders }),
    ...(candidate !== undefined && { POT_SHOPPER_CANDIDATE_ENABLED: candidate }),
    ...(expires !== undefined && { POT_SHOPPER_CANDIDATE_UNTIL: expires }) }, on() {} };
  entryRuntime(name => Object.hasOwn(modules, name) ? modules[name] : noNetwork(), proc, async (request, options = {}) => {
    if (request.host === 'api.resend.com') {
      emails.push({ url: request.href, headers: options.headers, body: JSON.parse(options.body) });
      return { ok: resendOk };
    }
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
    let text = '';
    const raw = [];
    response._write = (chunk, _encoding, callback) => { text += chunk; raw.push(Buffer.from(chunk)); callback(); };
    response.writeHead = (status, headers = {}) => { response.statusCode = status;
      responses.push({ status, headers, get body() { return text; }, get bytes() { return Buffer.concat(raw); } }); };
    const finished = once(response, 'finish');
    await handle(req, response);
    await finished;
    return response.statusCode;
  }
  return { request, forwarded, responses, emails, audienceRequests };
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
  assert.equal(await entry.request(api, 'POST', { [header]: ['preview', 'forged'], cookie: 'client=supplied; __Host-pot_session=' + SESSION,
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

const cookies = row => [].concat(row.headers['Set-Cookie'] || []);
const cookieOf = (row, name) => cookies(row).map(c => new RegExp('^' + name + '=([^;]*)').exec(c)?.[1]).find(v => v !== undefined);
const auth = (entry, path, body, extra = {}) => entry.request(path, 'POST', { body: JSON.stringify(body), ...extra });
async function signIn(entry, email, extra = {}) {
  assert.equal(await auth(entry, '/auth/email/start', { email }, { session: '', ...extra }), 200);
  const challenge = cookieOf(entry.responses.at(-1), '__Host-pot_challenge');
  const code = /\b(\d{6})\b/.exec(entry.emails.at(-1).body.text)[1];
  return { challenge, code };
}

test('without a signed-in session pages show the email sign-in page and nothing reaches the app', async () => {
  const entry = harness({ regular: 'true' });
  for (const url of ['/', shopper, shopper + '?decision=fixture', page]) {
    assert.equal(await entry.request(url, 'GET', { session: '' }), 200);
    const row = entry.responses.at(-1);
    assert.match(row.headers['Content-Type'], /^text\/html/);
    assert.match(row.headers['Content-Security-Policy'], /default-src 'none'.*frame-ancestors 'none'/);
    assert.match(row.body, /Sign in to Pot/);
  }
  assert.equal(await entry.request(existingApi, 'POST', { session: '' }), 401);
  assert.equal(await entry.request(staticFile, 'GET', { session: '' }), 401);
  for (const session of ['A'.repeat(43), signed(ACCOUNT, Math.floor(Date.now() / 1000) - 1),
    signed().replace(ACCOUNT, accountOf('other@example.com')), signed().slice(0, -2) + 'AA'])
    assert.equal(await entry.request(existingApi, 'POST', { session }), 401);
  assert.deepEqual(entry.forwarded, []);
  assert.equal(await entry.request('/health', 'GET', { session: '' }), 200);
});

test('a shopper signs in with the emailed code and the app gets only the email account', async () => {
  const entry = harness({ regular: 'true' });
  const { challenge, code } = await signIn(entry, '  Shopper@Example.COM ');
  const sent = entry.emails.at(-1);
  assert.equal(sent.url, 'https://api.resend.com/emails');
  assert.equal(sent.headers.Authorization, 'Bearer re_fixture_only_key');
  assert.deepEqual(sent.body.to, ['shopper@example.com']);
  assert.equal(sent.body.from, 'Pot <no-reply@pivota.cc>');
  assert.match(cookies(entry.responses.at(-1))[0], /; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/);
  assert.equal(await auth(entry, '/auth/email/verify', { code }, { session: '', cookie: '__Host-pot_challenge=' + challenge }), 200);
  const session = cookieOf(entry.responses.at(-1), '__Host-pot_session');
  assert.match(session, /^v1\.[a-f0-9]{64}\.\d{10}\.[A-Za-z0-9_-]{43}$/);
  assert.match(cookies(entry.responses.at(-1))[0], /; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax$/);
  assert.equal(cookieOf(entry.responses.at(-1), '__Host-pot_challenge'), '');
  assert.equal(await entry.request(existingApi, 'POST', { session, 'x-pot-entry-principal': 'a'.repeat(64) }), 200);
  const row = entry.forwarded.at(-1);
  assert.equal(row.headers['X-Pot-Entry-Principal'], accountOf('shopper@example.com'));
  for (const name of ['x-pot-entry-principal', 'cookie', 'x-pot-beta-iap']) assert.equal(row.headers[name], undefined);
});

test('a wrong, expired or replayed-for-another-account code never signs in, and guesses are capped', async () => {
  const entry = harness();
  const { challenge, code } = await signIn(entry, 'shopper@example.com');
  const wrong = code === '000000' ? '111111' : '000000';
  const verify = (c, ch = challenge, extra = {}) => auth(entry, '/auth/email/verify', { code: c }, { session: '', cookie: '__Host-pot_challenge=' + ch, ...extra });
  assert.equal(await verify(wrong), 401);
  assert.equal(await verify('12345'), 400);
  const [v, acct, exp, nonce, sig] = challenge.split('.');
  assert.equal(await verify(code, [v, accountOf('victim@example.com'), exp, nonce, sig].join('.')), 401);
  assert.equal(await verify(code, [v, acct, String(Math.floor(Date.now() / 1000) - 1), nonce, sig].join('.')), 401);
  for (let i = 0; i < 3; i++) await verify(wrong);
  assert.equal(await verify(code), 429);
  assert.equal(await auth(entry, '/auth/email/verify', { code }, { session: '' }), 401);
  assert.deepEqual(entry.forwarded, []);
});

test('sign-in endpoints need the same origin, the decision header and JSON; codes are limited per email and per address', async () => {
  const entry = harness();
  for (const extra of [{ origin: 'https://other.example.invalid', host: new URL(stable).host }, { 'x-collector-intent': '' }, { 'content-type': 'text/plain' }])
    assert.equal(await auth(entry, '/auth/email/start', { email: 'a@example.com' }, { session: '', ...extra }), 404);
  assert.equal(await entry.request('/auth/email/start?x=1', 'POST', { body: '{"email":"a@example.com"}' }), 404);
  assert.equal(await entry.request('/auth/email/start', 'GET'), 404);
  for (const email of ['', 'not-an-email', 'a@b', 'x'.repeat(250) + '@example.com', ['a@example.com']])
    assert.equal(await auth(entry, '/auth/email/start', { email }, { session: '' }), 400);
  assert.equal(entry.emails.length, 0);
  for (let i = 0; i < 3; i++) assert.equal(await auth(entry, '/auth/email/start', { email: 'same@example.com' }, { 'x-forwarded-for': '198.51.100.' + i + ', 35.191.0.1' }), 200);
  assert.equal(await auth(entry, '/auth/email/start', { email: 'same@example.com' }, { 'x-forwarded-for': '198.51.100.9, 35.191.0.1' }), 429);
  for (let i = 0; i < 5; i++) await auth(entry, '/auth/email/start', { email: 'n' + i + '@example.com' }, { 'x-forwarded-for': '203.0.113.5, 35.191.0.1' });
  assert.equal(await auth(entry, '/auth/email/start', { email: 'n9@example.com' }, { 'x-forwarded-for': 'spoofed, 203.0.113.5, 35.191.0.1' }), 429);
  assert.equal(entry.emails.length, 8);
});

test('an email provider failure says so and sets no challenge', async () => {
  const entry = harness({ resendOk: false });
  assert.equal(await auth(entry, '/auth/email/start', { email: 'a@example.com' }, { session: '' }), 502);
  assert.deepEqual(cookies(entry.responses.at(-1)), []);
});

test('each client address is held to its own POST limit; a spoofed X-Forwarded-For prefix does not escape it', async () => {
  const entry = harness();
  // Google's front end appends "<client>, <front-end hop>"; the shared hop must never be the key.
  for (let i = 0; i < 60; i++) assert.equal(await entry.request(existingApi, 'POST', { 'x-forwarded-for': 'spoof-' + i + ', 192.0.2.1, 35.191.0.1' }), 200);
  assert.equal(await entry.request(existingApi, 'POST', { 'x-forwarded-for': '192.0.2.1, 35.191.0.1' }), 429);
  assert.match(entry.responses.at(-1).headers['Retry-After'], /^\d+$/);
  assert.equal(await entry.request(existingApi, 'POST', { 'x-forwarded-for': '192.0.2.2, 35.191.0.1' }), 200);
  assert.equal(await entry.request(shopper, 'GET', { 'x-forwarded-for': '192.0.2.1, 35.191.0.1' }), 200);
});

test('sign-out clears the session; the sign-out page is served on its own path', async () => {
  const entry = harness();
  assert.equal(await entry.request('/auth/sign-out', 'GET', { session: '' }), 200);
  assert.match(entry.responses.at(-1).body, /Sign out of Pot/);
  assert.equal(await auth(entry, '/auth/sign-out', {}), 200);
  assert.equal(cookieOf(entry.responses.at(-1), '__Host-pot_session'), '');
  assert.match(cookies(entry.responses.at(-1))[0], /Max-Age=0/);
});

test('the entry refuses to start without a session key, an email key or a pivota.cc sender', () => {
  for (const change of [{ POT_SESSION_KEY: Buffer.alloc(16, 1).toString('base64url') }, { POT_SESSION_KEY: '' }, { RESEND_API_KEY: '' },
    { POT_SIGN_IN_FROM: 'Pot <no-reply@example.com>' }, { POT_SIGN_IN_FROM: '' }])
    assert.throws(() => harness({ signIn: { ...SIGN_IN_ENV, ...change } }), /invalid_sign_in_configuration/);
});

test('health reports the email sign-in mode', async () => {
  const entry = harness();
  assert.equal(await entry.request('/health', 'GET', { session: '' }), 200);
  assert.match(entry.responses.at(-1).body, /"mode":"email_sign_in_beta"/);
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

test('behind the kept route guard only exact Next build files get the year-long private cache and compression', async () => {
  const zlib = require('node:zlib');
  const chunk = '/_next/static/chunks/app/creator/pokemon-collector/shopper/page-243847db2b7074d7.js';
  const bytes = Buffer.from('self.__next_f.push([1,"fixture"]);'.repeat(300));
  const entry = harness({ upstreamReply: options => options.path.startsWith('/_next/static/')
    ? { statusCode: 200, headers: { 'cache-control': 'public, max-age=31536000, immutable', 'content-type': 'application/javascript; charset=UTF-8',
      vary: 'Accept-Encoding', 'content-length': String(bytes.length) }, body: bytes }
    : { statusCode: 200, headers: { 'content-type': 'text/html' }, body: 'synthetic' } });
  assert.equal(await entry.request(chunk, 'GET', { 'accept-encoding': 'gzip, deflate, br, zstd' }), 200);
  const kept = entry.responses.at(-1);
  assert.equal(kept.headers['Cache-Control'], 'private, max-age=31536000, immutable');
  assert.equal(kept.headers['content-encoding'], 'br');
  assert.equal(kept.headers.vary, 'Accept-Encoding');
  assert.ok(zlib.brotliDecompressSync(kept.bytes).equals(bytes));
  assert.equal(entry.forwarded.at(-1).headers['Accept-Encoding'], 'identity');
  // The kept guard admits %2e%2e (URL parsing folds it inside /_next/static/); the entry still keeps it uncached.
  for (const url of [chunk + '?v=1', '/_next/static/chunks/%70age-243847db2b7074d7.js', '/_next/static/chunks/%2e%2e/a-0123.js', shopper, '/']) {
    assert.equal(await entry.request(url, 'GET', { 'accept-encoding': 'br' }), 200, url);
    assert.equal(entry.responses.at(-1).headers['Cache-Control'], 'private, no-store', url);
    assert.equal(entry.responses.at(-1).headers['content-encoding'], undefined, url);
  }
  for (const url of ['/_next/static/../x.js', '/api/_next/static/chunks/a-0123.js', '/_next/static/%2e%2e/x.js']) {
    assert.equal(await entry.request(url, 'GET', { 'accept-encoding': 'br' }), 404, url);
  }
  const sent = entry.forwarded.length;
  assert.equal(await entry.request(chunk, 'GET', { session: '', 'accept-encoding': 'br' }), 401);
  assert.equal(entry.responses.at(-1).headers['Cache-Control'], 'no-store');
  assert.equal(entry.forwarded.length, sent);
});
