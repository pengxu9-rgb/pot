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

  test('market preview admits catalog-anchored reads for the invited shopper within the window', async () => {
    const entry = open({regular:'true', graded:'true', market:'true'});
    const card_id = 'en:BASE5:021/082:normal';
    const read = {card_id, query:'Dark Charizard', platforms:['snkrdunk','mercari'], comparison_action:'550e8400-e29b-41d4-a716-446655440000'};
    const post = (path, data, extra={}) => entry.request(api+path,'POST',{origin,body:JSON.stringify(data),...extra});
    for (const [path, data] of [
      ['commerce/research',read], ['commerce/research',{card_id,query:'Dark Charizard',platforms:['shopify']}],
      ['commerce/reference',{card_id,edition:'first',history_grade:'PSA 10'}],
      ['ebay-invite-offers',{query:'Dark Charizard 21/82 Team Rocket English'}],
    ]) {
      assert.equal(await post(path,data),200);
      assert.equal(entry.forwarded.at(-1).hostname,appHost);
      assert.equal(await post(path,data,{assertion:''}),401);
    }
    for (const path of ['chat-create','commerce/handoff','commerce/select','commerce/sandbox-order','commerce/sandbox-order-status','shopify-choice'])
      assert.equal(await post(path,read),404);
    for (const change of [{product_urls:['https://example.com']},{card_id:'unrelated'},{platforms:['ebay']},{conversation:{}}])
      assert.equal(await post('commerce/research',{...read,...change}),400);
    assert.equal(await post('ebay-invite-offers',{query:'other'}),400);
    assert.equal(await open({regular:'true',graded:'true'}).request(api+'commerce/research','POST',{origin,body:JSON.stringify(read)}),404);
  });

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

  test('the time-limited graded shopper forwards only signed-in scoped inventory and catalog reads', async () => {
    const entry = open({regular:'true', graded:'true'});
    const header = 'x-pot-ebay-search-surface';
    const filters = {language:'ja', grader:'PSA', grade:'10', currency:'USD', maxPriceExclusiveMinor:30000};
    const post = (name, body, headers={}) => entry.request(api+name, 'POST', {origin, body, ...headers});
    const body = JSON.stringify({query:'Japanese PSA 10', filters, offset:10});
    const media = api+'media?' + new URLSearchParams({
      card_id:'ja:TEST:1/1:normal', event_id:'source-image-fact:'+ '1'.repeat(64), image_sha256:'2'.repeat(64), rendition:'tile',
    });
    assert.equal(await entry.request(shopper,'GET',{origin, assertion:''}),401);
    assert.equal(await post('ebay-invite-offers',body,{assertion:''}),401);
    assert.equal(await entry.request(shopper,'GET',{origin:stable}),404);
    assert.equal(await post('ebay-invite-offers',body,{origin:stable}),404);
    assert.equal(await post('ebay-invite-offers',body,{'x-collector-intent':''}),404);
    assert.equal(await post('ebay-invite-offers',body,{'content-encoding':'gzip'}),404);
    for (const invalid of ['{"query":"Pikachu"}','{"query":"Japan","filters":{}}','{"query":"Japan","filters":[]}', 'null'])
      assert.equal(await post('ebay-invite-offers',invalid),400);
    assert.equal(await post('ebay-invite-offers',' '.repeat(1025)),413);
    for (const name of ['chat-send','chat-create','bookmark-add','commerce/sandbox-order','commerce/sandbox-order-status','catalog/market'])
      assert.equal(await post(name,'{}'),404);
    for (const path of ['/creator/pokemon-collector/ebay', media+'&extra=1',media+'&rendition=tile',api+'media?card_id=1'])
      assert.equal(await entry.request(path,'GET',{origin}),404);
    assert.equal(entry.forwarded.length,0);
    for (const path of ['/',shopper]) assert.equal(await entry.request(path,'GET',{origin,[header]:'regular'}),200);
    assert.equal(await post('ebay-invite-offers',body,{[header]:'regular',cookie:'forged'}),200);
    for (const [name,payload] of [['bootstrap',{}],['chat-list',{}],['bookmark-list',{}],
      ['catalog/search',{q:'Pikachu',offset:0}],['catalog/card',{artwork_card_ids:['ja:TEST:1/1:normal']}]])
      assert.equal(await post(name,JSON.stringify(payload),{[header]:'candidate-graded'}),200);
    assert.equal(await entry.request(media,'GET',{origin}),200);
    assert.equal(await entry.request(asset,'GET',{origin}),200);
    assert.deepEqual(entry.forwarded.map(row=>row.headers[header]),[
      'candidate-graded','candidate-graded','candidate-graded',undefined,undefined,undefined,undefined,undefined,undefined,undefined,
    ]);
    for(const row of entry.forwarded){
      assert.equal(row.hostname,appHost);
      assert.equal(row.headers['X-Pot-Beta-Iap'],signed);
      assert.equal(row.headers.cookie,undefined);
    }
  });

  test('the graded flag requires both the regular search and the active shopper candidate configuration', () => {
    for (const settings of [
      {graded:'TRUE',regular:'true'}, {graded:'true'}, {graded:'true',regular:'true',candidate:'false'},
      {graded:'true',regular:'true',orders:'true'}, {graded:'true',regular:'true',preview:'true'},
      {graded:'true',regular:'true',expires:new Date(Date.now()-1).toISOString()},
    ]) assert.throws(()=>open(settings), /invalid_shopper_candidate_configuration/);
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
