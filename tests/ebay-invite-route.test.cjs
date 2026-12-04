"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { Readable, Writable } = require("node:stream");
const { compileFunction } = require("node:vm");
const scope = require("../src/lib/pokemon/betaScope.cjs");
const { INVITE_OFFERS_API, INVITE_OFFERS_PAGE, inviteOffersPageMode } = require("../src/lib/pokemon/ebayInviteAccess.cjs");
const { createInviteOffersHandler } = require("../src/lib/pokemon/ebayInviteRoute.cjs");
const { apiPattern } = require("../cloud/pokemon/runtime/api-path.cjs");
const { pagePathAllowed } = require("../cloud/pokemon/runtime/page-path.cjs");
const { SURFACE_HEADER, regularEbaySearchPolicy } = require("../src/lib/pokemon/ebaySearchConfig.cjs");
const { permanentSearchEnv } = require("./helpers/ebay-permanent-search.cjs");

const origin = "http://127.0.0.1:8737";
const NOW = Date.parse("2026-11-11T12:00:00.000Z");
const time = new Date(NOW).toISOString();
const principal = "b".repeat(64);
const session = scope.principalSession(principal);
const preview = { POKEMON_CREATOR_DEMO_ENABLED: "true", POKEMON_CREATOR_DEMO_ORIGIN: origin };
const local = { ...preview, POKEMON_CREATOR_LOCAL_TEST: "true", POT_EBAY_INVITE_OFFERS_MODE: "synthetic" };
const live = {
  ...preview, K_SERVICE: scope.SERVICE, GOOGLE_CLOUD_PROJECT: scope.PROJECT,
  POKEMON_CREATOR_BETA_MODE: "true", POKEMON_CREATOR_GOOGLE_ONLY: "true",
  POKEMON_CREATOR_STATE_DRIVER: "gcs", POKEMON_CREATOR_STATE_BUCKET: scope.STATE_BUCKET,
  POKEMON_CREATOR_STATE_NAMESPACE: "beta-v1", POKEMON_CREATOR_STATE_MAINTENANCE: "false",
  POKEMON_CREATOR_IMAGE_DRIVER: "gcs", POKEMON_CREATOR_IMAGE_BUCKET: scope.IMAGE_BUCKET,
  POKEMON_CREATOR_IMAGE_NAMESPACE: "ui-20261013-full-ea57651c",
  POKEMON_CREATOR_CATALOG_URL: scope.CATALOG_URL, POKEMON_CREATOR_CATALOG_AUDIENCE: scope.CATALOG_AUDIENCE,
  POKEMON_COMMERCE_MANAGED_SIDECAR: "true", POKEMON_COMMERCE_CRAWL_ENABLED: "true",
  POKEMON_COMMERCE_BETA_CRAWL: "marketplaces_readonly_v1", POKEMON_SHOPIFY_CATALOG_ENABLED: "true",
  POKEMON_SHOPIFY_BUYING_ENABLED: "true", POKEMON_COMMERCE_EBAY_BROWSE_ENABLED: "false",
  POT_EBAY_INVITE_OFFERS_ENABLED: "true", POT_EBAY_INVITE_OFFERS_READ_UNTIL: new Date(NOW + 60000).toISOString(),
  ...Object.fromEntries([
    "POKEMON_CREATOR_TEST_MODE", "POKEMON_CREATOR_SYNTHETIC_DEMO", "POKEMON_CREATOR_MANUAL_RESEARCH",
    "POKEMON_PHYSICAL_FIXTURE_ENABLED", "POKEMON_COMMERCE_FIXTURE", "POKEMON_COMMERCE_BNS_ENABLED",
    "POKEMON_COMMERCE_PSA_ENABLED", "POKEMON_COMMERCE_BNS_URL_PREVIEW",
  ].map(key => [key, "false"])),
};
const admission = { "x-pot-beta-principal": principal, cookie: scope.COOKIE + "=" + session, [SURFACE_HEADER]: "preview" };
function req(body = { query: "Pikachu 025/165" }, overrides = {}, path = INVITE_OFFERS_API) {
  return new Request(origin + path, {
    method: "POST",
    headers: {
      host: new URL(origin).host, origin, "content-type": "application/json",
      "x-collector-intent": "decision", ...overrides,
    },
    body: JSON.stringify(body),
  });
}

test("loopback synthetic flow provides ordered examples and empty results without calling a provider", async () => {
  const handle = createInviteOffersHandler({ env: local, now: () => NOW, search: () => assert.fail("live search") });
  const found = await handle(req());
  assert.equal(found.status, 200);
  assert.match(found.headers.get("cache-control"), /private, no-store/);
  const body = await found.json();
  assert.equal(body.mode, "synthetic");
  assert.deepEqual(body.offers.map(offer => offer.priceMinor), [595, 450]);
  assert.equal(body.observedAt, time);
  assert.deepEqual((await (await handle(req({ query: "absent sample" }))).json()).offers, []);
  assert.equal((await handle(req({}, { origin: "https://untrusted.example" }))).status, 403);
  assert.equal((await handle(req({ query: "Pikachu", conversation: {} }))).status, 400);
  assert.equal((await handle(req({ query: "x".repeat(2048) }))).status, 400);
  assert.equal((await handle(req(undefined, {}, INVITE_OFFERS_API + "?ignored=1"))).status, 403);
});

test("the production path requires the invite principal and matching session and rejects synthetic overrides", async () => {
  const handle = createInviteOffersHandler({ env: live, now: () => NOW, search: () => assert.fail("unauthenticated search") });
  assert.equal((await handle(req())).status, 403);
  assert.equal((await handle(req(undefined, { ...admission, cookie: scope.COOKIE + "=other" }))).status, 403);
  assert.equal((await handle(req(undefined, { ...admission, cookie: admission.cookie + "; " + admission.cookie }))).status, 403);
  assert.equal(inviteOffersPageMode(req(undefined, admission).headers, live, NOW), "live");
  assert.equal(inviteOffersPageMode(req(undefined, admission).headers, { ...live, POT_EBAY_INVITE_OFFERS_MODE: "synthetic" }, NOW), null);
  assert.equal(inviteOffersPageMode(req(undefined, admission).headers, { ...live, POKEMON_CREATOR_STATE_MAINTENANCE: "true" }, NOW), null);
  assert.equal(inviteOffersPageMode(req(undefined, admission).headers, live, NOW + 60000), null);
});

test("authenticated eBay output contains only display fields and works alongside the existing beta sources", async () => {
  assert.deepEqual(scope.betaScope(live, NOW).researchSources, ["snkrdunk", "mercari"]);
  assert.equal(scope.betaScope(live, NOW).shopifyBuying, true);
  const handle = createInviteOffersHandler({
    env: live, now: () => NOW,
    search: async query => {
      assert.equal(query, "Pikachu 025/165");
      return { offers: [
        { title: "First", priceMinor: 1200, itemUrl: "https://www.ebay.com/itm/111111111111", observedAt: time, seller: "private fixture" },
        { title: "Second", priceMinor: 950, itemUrl: "https://www.ebay.com/itm/222222222222", observedAt: time, condition: "Used" },
      ] };
    },
  });
  const response = await handle(req(undefined, admission));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await response.json(), { mode: "live", observedAt: time, offers: [
    { title: "First", priceMinor: 1200, url: "https://www.ebay.com/itm/111111111111" },
    { title: "Second", priceMinor: 950, url: "https://www.ebay.com/itm/222222222222", condition: "Used" },
  ] });
});

test("a provider result arriving after the invite window is withheld", async () => {
  let clock = NOW;
  const handle = createInviteOffersHandler({
    env: live, now: () => clock,
    search: async () => {
      clock += 60000;
      return { offers: [] };
    },
  });
  assert.equal((await handle(req(undefined, admission))).status, 503);
});

test("regular search requires the authenticated regular surface and returns a private quota response", async () => {
  const env = { ...live, ...permanentSearchEnv() };
  const signed = { ...admission, [SURFACE_HEADER]: "regular" };
  const handle = createInviteOffersHandler({
    env, now: () => NOW,
    search: async () => { throw Object.assign(Error("synthetic"), { code: "beta_usage_limit", retryAfter: 17 }); },
  });
  assert.equal(inviteOffersPageMode(req(undefined, signed).headers, env, NOW), "live");
  assert.equal(inviteOffersPageMode(req(undefined, admission).headers, env, NOW), null);
  assert.equal(inviteOffersPageMode(req(undefined, signed).headers, live, NOW), null);
  assert.equal((await handle(req(undefined, { ...signed, origin: "https://wrong.example" }))).status, 403);
  const response = await handle(req(undefined, signed));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "17");
  assert.match(response.headers.get("cache-control"), /private, no-store/);
});

test("ordinary references use the authenticated beta environment without a candidate expiry", () => {
  const {referenceDeadline} = require("../src/lib/pokemon/shopperReferenceArtwork.cjs");
  const regular = {...live, ...permanentSearchEnv(), K_REVISION: "pot-beta-app-shopreg-0123456789ab"};
  assert.equal(referenceDeadline(regular, NOW), Infinity);
  for (const patch of [{K_REVISION:"pot-beta-app-other"}, {K_SERVICE:"other"}, {GOOGLE_CLOUD_PROJECT:"other"},
    {POKEMON_CREATOR_GOOGLE_ONLY:"false"}, {POKEMON_CREATOR_STATE_MAINTENANCE:"true"},
    {POT_SHOPPER_CANDIDATE_ENABLED:"true"}, {POT_SHOPPER_CANDIDATE_UNTIL:time}, {POT_BNS_SANDBOX_ORDERS_ENABLED:"true"}])
    assert.equal(referenceDeadline({...regular,...patch}, NOW), 0);
});

test("ordinary eBay search returns authorized item photos only on the authenticated surface", async () => {
  const photo = "https://i.ebayimg.com/images/g/sample/s-l1600.jpg";
  const requestHeaders = {...admission,[SURFACE_HEADER]:"regular"};
  const offer = {title:"Pikachu",priceMinor:1200,itemUrl:"https://www.ebay.com/itm/120000000001",observedAt:time};
  for (const [approval,urls,expected] of [[undefined,[photo],undefined],["test-display",[photo],[photo]],
      ["test-display",["https://example.invalid/photo.jpg"],undefined]]) {
    const env = {...live,...permanentSearchEnv(),EBAY_PHOTO_DISPLAY_APPROVAL:approval};
    const handle = createInviteOffersHandler({env,now:()=>NOW,search:async()=>({offers:[{...offer,photoUrls:urls}]})});
    const response = await handle(req(undefined,requestHeaders));
    assert.equal(response.status,200);
    assert.match(response.headers.get("cache-control"),/private, no-store/);
    const body = await response.json();
    assert.deepEqual(body.offers[0].photoUrls,expected);
    assert.equal(body.offers[0].url,offer.itemUrl);
    assert.equal((await handle(req())).status,403);
  }
});

test("the runtime admits only the exact dedicated routes", () => {
  assert.equal(apiPattern.test(INVITE_OFFERS_API), true);
  assert.equal(apiPattern.test(INVITE_OFFERS_API + "/extra"), false);
  assert.equal(pagePathAllowed(INVITE_OFFERS_PAGE), true);
  assert.equal(pagePathAllowed(INVITE_OFFERS_PAGE + "/extra"), false);
});

test("the live proxy admits only the configured preview host and verifies IAP before querying", async () => {
  const root = path.resolve(__dirname, "..");
  const file = path.join(root, "cloud/pokemon/runtime/runtime.cjs");
  const load = createRequire(file);
  const runtime = compileFunction(readFileSync(file, "utf8"), ["require", "__dirname", "process"], { filename: file });
  const appEnv = { ...live, POT_EBAY_INVITE_OFFERS_READ_UNTIL: new Date(Date.now() + 60000).toISOString(),
    EBAY_CLIENT_ID: "synthetic-client-id", EBAY_CLIENT_SECRET: "synthetic-client-secret" };
  delete appEnv.POKEMON_CREATOR_DEMO_ENABLED;
  let capture;
  let quota = 0, ebayQuota = 0, searched = 0, verified = 0, nextChildEnv;
  const lookup = name => {
    if (name === "node:http") return {
      get(url, options, callback) {
        const res = { statusCode: 200, resume() {} };
        queueMicrotask(() => callback(res));
        return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
      },
      request(options) {
        assert.equal(options.method, "GET", "search POST must stay in the parent");
        assert.ok([INVITE_OFFERS_PAGE, "/creator/pokemon-collector/shopper"].includes(options.path));
        assert.equal(options.headers.host, new URL(origin).host);
        const upstream = new Writable({ write(_chunk, _encoding, done) { done(); } });
        upstream.once("finish", () => {
          const mode = inviteOffersPageMode(new Headers(options.headers), nextChildEnv);
          const text = mode === "live" ? "Search eBay US" : "This page could not be found.";
          const reply = Readable.from([Buffer.from(text)]);
          reply.statusCode = 200; // Next can stream its not-found UI with HTTP 200.
          reply.headers = { "content-type": "text/html" };
          upstream.emit("response", reply);
        });
        return upstream;
      },
      createServer(handle) {
        return { listen(port, host, ready) { ready(); capture(handle); } };
      },
    };
    if (name === "node:child_process") return {
      spawn(cmd, args, options) { nextChildEnv = options.env; return new EventEmitter(); },
    };
    if (name === "./beta-entry/access.cjs") return {
      createBetaVerifier: () => async assertion => {
        assert.equal(assertion, "synthetic-edge-assertion");
        verified++;
        return principal;
      },
    };
    if (name === "./commerce-sidecar.cjs") return { start(root, env) {
      assert.equal(env.EBAY_CLIENT_ID, undefined);
      assert.equal(env.EBAY_CLIENT_SECRET, undefined);
      assert.equal(env.POT_EBAY_INVITE_OFFERS_ENABLED, undefined);
      assert.equal(env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED, undefined);
      assert.equal(env.POT_EBAY_SEARCH_CLIENT_ID, undefined);
      assert.equal(env.POT_EBAY_SEARCH_CLIENT_SECRET, undefined);
      return null;
    } };
    if (name.endsWith("/googleState.cjs")) return { stateConfiguration: () => ({ mock: false }) };
    if (name.endsWith("/liveCatalog.cjs") || name.endsWith("/catalogImageStore.cjs")) return { configuration() {} };
    if (name.endsWith("/betaQuota.cjs")) return {
      createBetaQuota: ({ ebayPolicy }) => ({
        async admit(account) { assert.equal(account, principal); quota++; },
        async admitEbay({ principal: account }) {
          assert.equal(account, principal);
          assert.deepEqual(ebayPolicy, { minute: 24, day: 72 });
          ebayQuota++;
        },
      }),
    };
    if (name.endsWith("/ebayInviteOffers.cjs")) return {
      createEbayInviteOffers({ env, reserveProviderCalls }) {
        if (env.POT_EBAY_SEARCH_ENABLED === "true")
          assert.equal(env.POT_EBAY_SEARCH_CLIENT_SECRET, "synthetic-regular-client-secret");
        else assert.equal(env.EBAY_CLIENT_SECRET, "synthetic-client-secret");
        return { async search(query, { signal, principal: account, filters }) {
          assert.equal(query, filters ? "Japanese PSA 10" : "Pikachu 025/165");
          assert.equal(signal.aborted, false);
          searched++;
          await reserveProviderCalls?.({ signal, principal: account });
          if (filters) return {offers:[], coverage:{source:"ebay_us", checkedListings:0, maxListings:10,
            exhaustive:false, offset:0, nextOffset:null, pageStatus:"end"}};
          return { offers: [{ title: "Synthetic price", priceMinor: 595, itemUrl: "https://www.ebay.com/itm/100000000001",
            observedAt: time, seller: "private fixture" }] };
        } };
      },
    };
    return name.startsWith("../creator/") ? require(path.join(root, name.slice("../creator/".length))) : load(name);
  };
  async function start(env) {
    const serverReady = new Promise(resolve => { capture = resolve; });
    runtime(lookup, path.dirname(file), {
      env, execPath: process.execPath, on() {}, stdout: { write() {} }, exit() { assert.fail("runtime exited"); },
    });
    const accept = await serverReady;
    assert.equal(nextChildEnv.EBAY_CLIENT_ID, undefined);
    assert.equal(nextChildEnv.EBAY_CLIENT_SECRET, undefined);
    assert.equal(nextChildEnv.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED, undefined);
    assert.equal(nextChildEnv.POT_EBAY_SEARCH_CLIENT_ID, undefined);
    assert.equal(nextChildEnv.POT_EBAY_SEARCH_CLIENT_SECRET, undefined);
    assert.equal(nextChildEnv.POT_EBAY_SEARCH_API_LIMIT_PER_DAY, undefined);
    return async (host, signed = true, method = "POST", extras = {}) => {
      const req = Readable.from(method === "POST" ? [Buffer.from(JSON.stringify(extras.body ?? { query: "Pikachu 025/165" }))] : []);
      Object.assign(req, { method, url: extras.path ?? (method === "POST" ? INVITE_OFFERS_API : INVITE_OFFERS_PAGE), headers: {
        host, origin, "x-collector-intent": "decision", "content-type": "application/json",
        ...(signed ? { "x-pot-beta-iap": "synthetic-edge-assertion" } : {}),
        "x-pot-beta-principal": "c".repeat(64), cookie: scope.COOKIE + "=spoofed",
        ...extras.headers,
      } });
      const res = Object.assign(new Writable({
        write(chunk, _encoding, done) { this.body = (this.body || "") + chunk.toString(); done(); },
      }), {
        writeHead(status, headers) { this.status = status; this.headers = headers; },
      });
      const finished = once(res, "finish");
      await accept(req, res);
      await finished;
      return { req, res };
    };
  }
  const previewHost = `ebay-invite-preview---${scope.APP_HOST}`;
  const defaultApp = await start(appEnv);
  assert.equal((await defaultApp(previewHost)).res.status, 404);
  assert.equal((await defaultApp(scope.APP_HOST)).res.status, 404);
  assert.deepEqual([verified, quota, searched], [1, 0, 0]);

  const previewApp = await start({ ...appEnv, POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: "true" });
  for (const host of [`another-tag---${scope.APP_HOST}`, `${previewHost}.example`, `${previewHost}:443`,
    "ebay-invite-preview---pot-beta-388293626878.us-west1.run.app", "untrusted.example"]) {
    assert.equal((await previewApp(host)).res.status, 404, host);
  }
  assert.equal((await previewApp(previewHost, false)).res.status, 401);
  assert.deepEqual([verified, quota, searched], [1, 0, 0]);
  const { req, res } = await previewApp(previewHost);
  assert.equal(res.status, 200);
  assert.match(res.headers["cache-control"], /no-store/);
  assert.equal(JSON.parse(res.body).offers[0].seller, undefined);
  assert.equal(req.headers["x-pot-beta-principal"], principal);
  assert.deepEqual([verified, quota, searched], [2, 1, 1]);
  assert.equal((await previewApp(scope.APP_HOST, true, "GET", { headers: { [SURFACE_HEADER]: "preview" } })).res.status, 404);

  const localApp = await start({ ...local, POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: "true" });
  assert.equal((await localApp(previewHost)).res.status, 404);
  assert.deepEqual([verified, quota, searched], [3, 1, 1]);

  const activeApp = await start({ ...appEnv, POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: "true" });
  assert.equal((await activeApp(previewHost, true, "GET")).res.body, "Search eBay US");
  assert.equal((await activeApp(previewHost, false, "GET")).res.status, 401);
  for (const legacyFlag of [undefined, "FALSE"]) {
    const closedEnv = { ...appEnv, POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: "true" };
    if (legacyFlag === undefined) delete closedEnv.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED;
    else closedEnv.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED = legacyFlag;
    const closedApp = await start(closedEnv);
    assert.equal((await closedApp(previewHost, true, "GET")).res.status, 404);
  }
  const legacyAppEnv = { ...appEnv, POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: "true",
    POKEMON_COMMERCE_EBAY_BROWSE_ENABLED: "true", POKEMON_COMMERCE_CRAWL_ENABLED: "false",
    POKEMON_COMMERCE_EBAY_READ_UNTIL: new Date(NOW).toISOString(), EBAY_DELETION_STATE_GUARD_ENABLED: "true",
    POKEMON_SHOPIFY_CATALOG_ENABLED: "false", POKEMON_SHOPIFY_BUYING_ENABLED: "false" };
  for (const key of ["POKEMON_COMMERCE_BETA_CRAWL", "EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"]) delete legacyAppEnv[key];
  const legacyApp = await start(legacyAppEnv);
  assert.equal((await legacyApp(previewHost, true, "GET")).res.status, 404,
    "the old sidecar's fallback must not enable the invite page");
  assert.deepEqual([quota, searched, ebayQuota], [1, 1, 0], "page GET must not reserve quota or search");

  const regularEnv = { ...appEnv, ...permanentSearchEnv() };
  assert.deepEqual(regularEbaySearchPolicy(regularEnv), { minute: 24, day: 72 });
  const permanentApp = await start(regularEnv);
  const regular = { headers: { [SURFACE_HEADER]: "regular" } };
  assert.equal((await permanentApp(scope.APP_HOST, true, "GET")).res.status, 404);
  assert.equal((await permanentApp(scope.APP_HOST, false, "GET", regular)).res.status, 401);
  assert.equal((await permanentApp(previewHost, true, "GET", regular)).res.status, 404);
  assert.equal((await permanentApp(scope.APP_HOST, true, "GET", { ...regular, path: INVITE_OFFERS_PAGE + "?x=1" })).res.status, 404);
  assert.equal((await permanentApp(scope.APP_HOST, true, "GET", regular)).res.body, "Search eBay US");
  const liveResult = await permanentApp(scope.APP_HOST, true, "POST", regular);
  assert.equal(liveResult.res.status, 200);
  assert.equal(JSON.parse(liveResult.res.body).offers.length, 1);
  assert.deepEqual([quota, searched, ebayQuota], [1, 2, 1], "regular eBay must not consume ordinary Pot quota");
  const gradedHost = "shopper-candidate---" + scope.APP_HOST;
  const gradedEnv = {...regularEnv, K_REVISION:"pot-beta-app-shopprev-0123456789ab",
    POT_SHOPPER_CANDIDATE_ENABLED:"true", POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED:"true",
    POT_SHOPPER_CANDIDATE_UNTIL:new Date(Date.now()+60_000).toISOString()};
  const gradedApp = await start(gradedEnv);
  const marked = {headers:{[SURFACE_HEADER]:"candidate-graded"}};
  const shopperPage = { ...marked, path:"/creator/pokemon-collector/shopper" };
  assert.match((await gradedApp(gradedHost,true,"GET",shopperPage)).res.body,/Search eBay US/);
  assert.equal((await gradedApp(gradedHost,true,"GET",marked)).res.status,404);
  const searchBody = {query:"Japanese PSA 10",filters:{language:"ja",grader:"PSA",grade:"10",currency:"USD",maxPriceExclusiveMinor:30000}};
  const gradedRead = {...marked,body:searchBody};
  assert.equal((await gradedApp(gradedHost,false,"POST",gradedRead)).res.status,401);
  assert.equal((await gradedApp(gradedHost,true,"POST",{body:searchBody})).res.status,404);
  assert.equal((await gradedApp(gradedHost,true,"POST",marked)).res.status,400);
  const candidateResult = await gradedApp(gradedHost,true,"POST",gradedRead);
  assert.equal(candidateResult.res.status,200);
  assert.deepEqual(JSON.parse(candidateResult.res.body).filters,searchBody.filters);
  assert.deepEqual([quota,searched,ebayQuota], [1,3,2]);
  for (const invalid of [{ POT_EBAY_SEARCH_CLIENT_SECRET: undefined }, { EBAY_DELETION_FIRESTORE_DATABASE: "wrong" }]) {
    const incomplete = await start({ ...regularEnv, ...invalid });
    assert.equal((await incomplete(scope.APP_HOST, true, "GET", regular)).res.status, 404);
    assert.equal((await incomplete(scope.APP_HOST, true, "GET", { path: "/health" })).res.status, 200);
  }
});

test("filtered eBay response is private, bounded to the checked source and unavailable in synthetic mode", async () => {
  const filters = {language:"en", grader:"PSA", grade:"8.5", currency:"USD", maxPriceExclusiveMinor:30001};
  const input = {query:"English PSA 8.5", filters, offset:10};
  const coverage = {source:"ebay_us", checkedListings:2, maxListings:10, exhaustive:false, offset:10, nextOffset:20, pageStatus:"more"};
  const offer = {title:"Pikachu", itemUrl:"https://www.ebay.com/itm/111111111111", priceMinor:30000,
    observedAt:time, language:"en", grader:"PSA", grade:"8.5", currency:"USD"};
  let result = {offers:[offer], coverage:{...coverage, private:"not returned"}};
  let calls = 0;
  const handle = createInviteOffersHandler({env:live, now:() => NOW, search:async (q, opts) => {
    calls++;
    assert.equal(q, input.query);
    assert.deepEqual(opts.filters, filters);
    assert.equal(opts.offset, 10);
    assert.equal(opts.principal, principal);
    return result;
  }});
  const response = await handle(req(input, admission));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await response.json(), {mode:"live", observedAt:time, filters, coverage, offers:[{
    title:offer.title, url:offer.itemUrl, priceMinor:30000, language:"en", grader:"PSA", grade:"8.5", currency:"USD"}]});
  assert.equal((await handle(req({...input, filters:{...filters, priceBasis:"delivered"}}, admission))).status, 400);
  assert.equal((await handle(req(input))).status, 403);
  for (const offset of [null,-10,1,11,10.5,10000,"10","https://api.ebay.com/next"]) {
    assert.equal((await handle(req({...input, offset}, admission))).status, 400);
  }
  assert.equal((await handle(req({query:input.query,offset:0}, admission))).status, 400);
  assert.equal(calls, 1);
  for (result of [{offers:[]}, {offers:[offer], coverage:{...coverage, exhaustive:true}},
    {offers:[{...offer, priceMinor:30001}], coverage}, {offers:[{...offer, grade:"10"}], coverage}])
    assert.equal((await handle(req(input, admission))).status, 503);
  const synthetic = createInviteOffersHandler({env:local, now:() => NOW, search:() => assert.fail("provider called")});
  assert.equal((await synthetic(req(input))).status, 503);
});

test("listing photos mount on expansion and retain the listing link after an image fails", t => {
  const mount = require("./helpers/shopifyBuyingUiHarness.cjs");
  const url = "https://www.ebay.com/itm/120000000010";
  const image = "https://i.ebayimg.com/images/g/sample/s-l1600.jpg";
  const panel = mount("EbayListingPhotos.tsx", { offer: { url, photoUrls: [image] } });
  t.after(() => panel.dispose());
  function toggle(open) {
    panel.find(node => node.type === "details")[0].props.onToggle({currentTarget:{open}});
    panel.update({});
  }
  assert.equal(panel.find(node => node.type === "img").length, 0);
  toggle(true);
  const img = panel.find(node => node.type === "img")[0];
  assert.equal(img.props.src, image);
  assert.equal(img.props.referrerPolicy, "no-referrer");
  img.props.onError();
  panel.update({});
  assert.equal(panel.find(node => node.type === "img").length, 0);
  assert.equal(panel.find(node => node.type === "a")[0].props.href, url);
  toggle(false);
  assert.equal(panel.find(node => node.type === "img" || node.type === "a").length, 0);
});

test("regular printing searches can read a second three-listing page; the caller cannot choose the page size", async () => {
  const env = {...live, ...permanentSearchEnv(), POT_EBAY_SEARCH_LISTINGS_PER_SEARCH:"3"};
  const signed = {...admission, [SURFACE_HEADER]:"regular"};
  const offsets = [];
  const handle = createInviteOffersHandler({env, now:()=>NOW, search:async (_, {offset}) => {
    offsets.push(offset);
    return {offers:[], coverage:{source:"ebay_us", maxListings:3, checkedListings:0, exhaustive:false,
      offset, pageStatus:offset ? "end" : "more", nextOffset:offset ? null : 3}};
  }});
  const body = {query:"Dark Charizard 21/82"};
  const first = await handle(req(body,signed));
  assert.equal(first.status, 200);
  const next = (await first.json()).coverage.nextOffset;
  const second = await handle(req({...body, offset:next},signed));
  assert.equal(second.status, 200);
  assert.equal((await second.json()).coverage.pageStatus, "end");
  assert.equal((await handle(req({...body, offset:2},signed))).status, 400);
  assert.equal((await handle(req({...body, pageSize:10},signed))).status, 400);
  assert.deepEqual(offsets, [0,3]);
});

test('upstream and Pot throttles have distinct response codes and honor Retry-After', async () => {
  const env = {...live,...permanentSearchEnv()};
  for (const code of ['beta_usage_limit','ebay_upstream_usage_limit']) {
    const handle = createInviteOffersHandler({env,now:()=>NOW,search:async()=>{
      throw Object.assign(Error('private'),{code,retryAfter:35});
    }});
    const response = await handle(req(undefined,{...admission,[SURFACE_HEADER]:'regular'}));
    assert.equal(response.status,429);
    assert.equal(response.headers.get('retry-after'),'35');
    assert.deepEqual(await response.json(),{error:code});
  }
});
