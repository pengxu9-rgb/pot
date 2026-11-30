'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

module.exports = function registerCandidateTests({ harness, config, stable, regional, shopper, signed }) {
  const origin = 'https://shopper-candidate---pot-beta-388293626878.us-west1.run.app';
  const appHost = 'shopper-candidate---pot-beta-app-388293626878.us-west1.run.app';
  const api = '/api/creator-agent/pokemon-collector/';
  const asset = '/_next/static/chunks/webpack-0123456789abcdef.js';
  const expires = () => new Date(Date.now() + 60000).toISOString();
  const open = (settings = {}) => harness({ candidate: 'true', expires: expires(), ...settings });

  test('the ordinary signed-in shopper retains its price reference route', async () => {
    const entry = harness();
    const url = api + 'commerce/reference';
    assert.equal(await entry.request(url, 'POST', { assertion: '' }), 401);
    assert.equal(await entry.request(url, 'POST'), 200);
    assert.equal(entry.forwarded.at(-1).path, url);
    assert.equal(entry.forwarded.at(-1).hostname, new URL(config.upstream).hostname);
    assert.equal(await open().request(url, 'POST', { origin }), 404);
  });

  test('only the isolated BNS UAT entry forwards invited order requests to the tagged UAT app', async () => {
    const target = 'https://bns-uat---pot-beta-388293626878.us-west1.run.app';
    const request = {origin: target, body: '{"confirmed":true,"review":"sample"}'};
    const uat = harness({orders: 'true', revision:'pot-beta-bnsuat-0123456789ab', expires:expires()});
    const url = api+'commerce/sandbox-order';
    assert.equal(await uat.request(shopper, 'GET', {origin:target}), 200);
    assert.equal(await uat.request(url, 'POST', {...request,assertion:''}), 401);
    assert.equal(await uat.request(url, 'POST', {...request,origin:stable}), 404);
    assert.equal(await uat.request(url, 'POST', request), 200);
    assert.equal(uat.forwarded.at(-1).hostname,'bns-uat---pot-beta-app-388293626878.us-west1.run.app');
    assert.equal(uat.forwarded.at(-1).body,request.body);
    assert.equal(await uat.request(api+'chat-delete','POST',request),404);
    assert.equal(await open().request(url,'POST',{...request,origin}),404);
    assert.equal(await harness().request(url,'POST',{...request,origin:stable}),404);
  });

  test('shopper preview uses the invited verifier and fixed tagged destination for every permitted route', async () => {
    const entry = open({ regular: 'true' });
    for (const url of ['/', shopper, asset]) {
      assert.equal(await entry.request(url, 'GET', { origin, assertion: '' }), 401);
      assert.equal(await entry.request(url, 'GET', { origin }), 200);
    }
    for (const name of ['bootstrap', 'chat-list', 'bookmark-list']) {
      assert.equal(await entry.request(api + name, 'POST', { origin, assertion: '', body: '{}' }), 401);
      assert.equal(await entry.request(api + name, 'POST', { origin, body: '{ }',
        cookie: 'test-only', authorization: 'test-only', 'x-pot-beta-principal': 'test-only' }), 200);
    }
    assert.equal(entry.forwarded.length, 6);
    assert.equal(entry.forwarded[0].path, shopper);
    for (const row of entry.forwarded) {
      assert.equal(row.hostname, appHost);
      assert.equal(row.headers.Host, appHost);
      assert.equal(row.headers['X-Pot-Beta-Iap'], signed);
      assert.match(row.headers.Authorization, /^Bearer synthetic\./);
      for (const name of ['cookie', 'x-pot-beta-principal', 'x-pot-ebay-search-surface'])
        assert.equal(row.headers[name], undefined);
      if (row.method === 'POST') {
        assert.equal(row.headers.Origin, config.upstreamOrigin);
        assert.equal(row.headers['X-Collector-Intent'], 'decision');
        assert.equal(row.body, '{ }');
      } else assert.equal(row.body, '');
    }
    assert.deepEqual(entry.audienceRequests, [config.upstreamAudience]);
  });

  test('preview rejects other hosts, wrong origins, other shopper actions, and unexpected payloads', async () => {
    const entry = open();
    const get = (url, opts = {}) => entry.request(url, 'GET', { origin, ...opts });
    const post = (url, opts = {}) => entry.request(url, 'POST', { origin, body: '{}', ...opts });
    for (const url of [shopper + '?decision=1', '/health', '/creator/pokemon-collector/saved',
      '/creator/pokemon-collector/ebay', asset + '?v=1', '/_next/static/unused.map']) {
      assert.equal(await get(url), 404);
    }
    for (const other of [stable, regional, 'https://other.example.invalid'])
      assert.equal(await get(shopper, { origin: other }), 404);
    for (const name of ['chat-get', 'chat-send', 'bookmark-add', 'commerce/research', 'ebay-invite-offers'])
      assert.equal(await post(api + name), 404);
    assert.equal(await post(api + 'bootstrap?extra=1'), 404);
    for (const params of [{ origin: stable, host: new URL(origin).host }, { 'x-collector-intent': '' },
      { 'content-type': 'text/plain' }, { 'content-encoding': 'gzip' }]) {
      assert.equal(await post(api + 'bootstrap', params), 404);
    }
    for (const body of ['', 'null', '[]', '{"id":"one"}', '{"url":"sample"}'])
      assert.equal(await post(api + 'bootstrap', { body }), 400);
    assert.equal(await post(api + 'bootstrap', { body: ' '.repeat(33) }), 413);
    assert.equal(await get(shopper, { body: '{}' }), 413);
    assert.equal(await entry.request(shopper, 'HEAD', { origin }), 404);
    assert.deepEqual(entry.forwarded, []);
    assert.deepEqual(entry.audienceRequests, []);
  });

  test('preview rejects configuration drift and the ordinary entry denies the candidate host', async () => {
    assert.throws(() => open({ preview: 'true' }), /invalid_shopper_candidate_configuration/);
    assert.throws(() => open({ revision: 'pot-beta-other' }), /invalid_shopper_candidate_configuration/);
    assert.throws(() => open({ settings: { ...config, upstream: config.upstreamAudience } }),
      /invalid_shopper_candidate_configuration/);
    assert.throws(() => open({ settings: { ...config, alternatePublicOrigins: [] } }),
      /invalid_shopper_candidate_configuration/);
    const regularEntry = harness();
    assert.equal(await regularEntry.request(shopper, 'GET', { origin }), 404);
    assert.deepEqual(regularEntry.forwarded, []);
  });

  test('a request cannot start forwarding after its preview expires during authentication', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const entry = open({ onIdentity() { now += 61000; } });
    assert.equal(await entry.request(shopper, 'GET', { origin }), 404);
    assert.equal(await entry.request(shopper, 'GET', { origin }), 404);
    assert.deepEqual(entry.audienceRequests, [config.upstreamAudience]);
    assert.deepEqual(entry.forwarded, []);
  });
};
