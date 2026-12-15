"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter, once } = require("node:events");
const { Readable, Writable } = require("node:stream");
const policy = require("../cloud/pokemon/runtime/shopper-candidate.cjs");
const beta = require("../src/lib/pokemon/betaScope.cjs");
const { stateConfiguration } = require("../src/lib/pokemon/googleState.cjs");
const { keepAliveExchange } = require("./helpers/keepalive-socket.cjs");

const origin = "http://127.0.0.1:8737";
const revision = "pot-beta-app-shopprev-0123456789ab";
const account = "b".repeat(64);
const verifiedInput = Symbol("isolated verifier fixture");
const namespace = "/api/creator-agent/pokemon-collector/";

async function start(orderUat = false, invited = false) {
  const env = {
    POKEMON_CREATOR_DEMO_ORIGIN: origin, K_SERVICE: beta.SERVICE, GOOGLE_CLOUD_PROJECT: beta.PROJECT,
    K_REVISION: revision, POT_SHOPPER_CANDIDATE_ENABLED: "true",
    POT_SHOPPER_CANDIDATE_UNTIL: new Date(Date.now() + 60000).toISOString(),
    POKEMON_CREATOR_BETA_MODE: "true", POKEMON_CREATOR_GOOGLE_ONLY: "true",
    POKEMON_CREATOR_STATE_DRIVER: "gcs", POKEMON_CREATOR_STATE_BUCKET: beta.STATE_BUCKET,
    POKEMON_CREATOR_STATE_NAMESPACE: "beta-v1", POKEMON_CREATOR_STATE_MAINTENANCE: "false",
    POKEMON_CREATOR_IMAGE_DRIVER: "gcs", POKEMON_CREATOR_IMAGE_BUCKET: beta.IMAGE_BUCKET,
    POKEMON_CREATOR_IMAGE_NAMESPACE: "ui-20261013-full-ea57651c",
    POKEMON_CREATOR_CATALOG_URL: beta.CATALOG_URL, POKEMON_CREATOR_CATALOG_AUDIENCE: beta.CATALOG_AUDIENCE,
    POKEMON_COMMERCE_MANAGED_SIDECAR: "true", POKEMON_COMMERCE_CRAWL_ENABLED: "true",
    POKEMON_COMMERCE_BETA_CRAWL: "bns_sandbox_preview_v1", POKEMON_SHOPIFY_CATALOG_ENABLED: "true",
    POKEMON_SHOPIFY_BUYING_ENABLED: "true", POKEMON_COMMERCE_EBAY_BROWSE_ENABLED: "false",
  };
  if (orderUat) {
    delete env.POT_SHOPPER_CANDIDATE_ENABLED;
    env.POT_BNS_SANDBOX_ORDERS_ENABLED = "true";
    env.POKEMON_POKEINVEST_ENABLED = "true";
    env.POKEINVEST_API_KEY = "synthetic-sold-reference-key";
    env.K_REVISION = "pot-beta-app-bnsuat-0123456789ab";
  }
  if (invited) {
    delete env.POT_SHOPPER_CANDIDATE_UNTIL;
    env.POT_BNS_INVITED_SANDBOX_ORDERS = "true";
    env.K_REVISION = "pot-beta-app-shopreg-0123456789ab";
  }
  for (const key of [
    "POKEMON_CREATOR_TEST_MODE", "POKEMON_CREATOR_SYNTHETIC_DEMO", "POKEMON_CREATOR_MANUAL_RESEARCH",
    "POKEMON_PHYSICAL_FIXTURE_ENABLED", "POKEMON_COMMERCE_FIXTURE", "POKEMON_COMMERCE_BNS_ENABLED",
    "POKEMON_COMMERCE_PSA_ENABLED", "POKEMON_COMMERCE_BNS_URL_PREVIEW",
  ]) env[key] = "false";
  const root = path.resolve(__dirname, "..");
  const filename = path.join(root, "cloud/pokemon/runtime/runtime.cjs");
  const runtime = compileFunction(readFileSync(filename, "utf8"), ["require", "__dirname", "process"], { filename });
  const load = createRequire(filename);
  const sent = [];
  let listening;
  const ready = new Promise(resolve => { listening = resolve; });
  const http = {
    get(_url, _opts, reply) {
      queueMicrotask(() => reply({ statusCode: 200, resume() {} }));
      return Object.assign(new EventEmitter(), { setTimeout() {} });
    },
    createServer(handler) { return { listen() { listening(handler); } }; },
    request(options) {
      const chunks = [];
      const upstream = new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); } });
      upstream.once("finish", () => {
        sent.push({ ...options, body: Buffer.concat(chunks).toString() });
        const reply = Object.assign(Readable.from(["body"]), {
          statusCode: 200, headers: { "content-type": "text/plain", "set-cookie": "test-only" },
        });
        upstream.emit("response", reply);
      });
      return upstream;
    },
  };
  function lookup(name) {
    if (name === "node:http") return http;
    if (name === "node:child_process") return { spawn(_cmd, _args, { env: next }) {
      assert.equal(stateConfiguration(next).scope, "beta");
      if (invited) {
        assert.equal(next.POKEMON_SHOPIFY_CATALOG_ENABLED, "true");
        assert.equal(next.POKEMON_POKEINVEST_ENABLED, "true");
      } else if (orderUat) {
        assert.equal(next.POKEMON_SHOPIFY_CATALOG_ENABLED, "false");
        assert.equal(next.POKEMON_SHOPIFY_BUYING_ENABLED, "false");
        assert.equal(next.POKEMON_POKEINVEST_ENABLED, "false");
        assert.equal(next.POKEINVEST_API_KEY, undefined);
      }
      assert.equal(next.POKEMON_COMMERCE_URL, orderUat ? "http://127.0.0.1:8766" : undefined);
      assert.equal(next.POKEMON_COMMERCE_TOKEN, orderUat ? "b".repeat(64) : undefined);
      return new EventEmitter();
    } };
    if (name === "./beta-entry/access.cjs") return { createBetaVerifier: () => async value => {
      if (value !== verifiedInput) throw Error("invalid fixture identity");
      return account;
    } };
    if (name.endsWith("/googleState.cjs")) return { stateConfiguration: () => stateConfiguration(env) };
    if (orderUat && name === "./commerce-sidecar.cjs") return { start: (_root,sidecarEnv) => {
      assert.equal(sidecarEnv.POKEINVEST_API_KEY, undefined);
      return { child: new EventEmitter(), ready: async () => true, env: {
        POKEMON_COMMERCE_URL: "http://127.0.0.1:8766", POKEMON_COMMERCE_TOKEN: "b".repeat(64),
      } };
    } };
    if (orderUat && name.endsWith("/betaQuota.cjs")) return { createBetaQuota: () => ({ admit: async principal => {
      assert.equal(principal, invited ? account : policy.candidatePrincipal(account, env.K_REVISION));
    } }) };
    if (name === "./commerce-sidecar.cjs" || name.endsWith("/ebayInviteOffers.cjs")) {
      throw Error("candidate tried to load a provider");
    }
    return name.startsWith("../creator/") ? require(path.join(root, name.slice("../creator/".length))) : load(name);
  }
  runtime(lookup, path.dirname(filename), { env, execPath: process.execPath, on() {} });
  const handle = await ready;
  return { sent, handle, async call(method, url, { chunks = [], headers = {} } = {}) {
    const req = Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), { method, url, headers: {
      host: invited ? beta.APP_HOST : orderUat ? policy.UAT_APP_HOST : policy.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
      "x-pot-beta-iap": verifiedInput, ...headers,
    } });
    const res = Object.assign(new Writable({ write(_chunk, _, done) { done(); } }), {
      writeHead(status, values) { this.status = status; this.values = values; },
    });
    const finished = once(res, "finish");
    await handle(req, res);
    await finished;
    return res;
  } };
}

test("candidate gateway authenticates, isolates state and forwards canonical startup reads", async () => {
  const { sent, call } = await start();
  assert.equal((await call("GET", "/")).status, 200);
  assert.equal(sent[0].path, "/creator/pokemon-collector/shopper");
  const principal = policy.candidatePrincipal(account, revision);
  assert.notEqual(beta.principalSession(principal), beta.principalSession(account));
  for (const name of ["bootstrap", "chat-list", "bookmark-list"]) {
    const response = await call("POST", namespace + name, {
      chunks: [" {", "} "], headers: { cookie: "untrusted", "x-pot-beta-principal": account, "x-nextjs-data": "1" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.values["set-cookie"], undefined);
    const forward = sent.at(-1);
    assert.equal(forward.body, "{}");
    assert.equal(forward.headers["x-pot-beta-principal"], principal);
    assert.equal(forward.headers.cookie, beta.COOKIE + "=" + beta.principalSession(principal));
    assert.equal(forward.headers["x-pot-beta-iap"], undefined);
    assert.equal(forward.headers["x-nextjs-data"], undefined);
  }
});

test("candidate gateway refuses invalid requests before any loopback operation", async () => {
  const { sent, call } = await start();
  assert.equal((await call("GET", "/", { headers: { "x-pot-beta-iap": undefined } })).status, 401);
  assert.equal((await call("GET", "/", { headers: { host: beta.APP_HOST } })).status, 404);
  assert.equal((await call("GET", "/", { headers: { "content-length": "1" } })).status, 404);
  assert.equal((await call("GET", "/health")).status, 404);
  assert.equal((await call("POST", namespace + "catalog/search")).status, 404);
  assert.equal((await call("POST", namespace + "chat-list", { chunks: ['{"id":"unused"}'] })).status, 400);
  assert.equal((await call("POST", namespace + "chat-list", { chunks: ["{", " ".repeat(31), "}"] })).status, 413);
  assert.equal((await call("POST", namespace + "chat-list", { chunks: ["{}"], headers: { origin: "https://example.invalid" } })).status, 403);
  assert.deepEqual(sent, []);
});

test("candidate gateway drains a refused oversized body, so the next request on that connection is answered", async () => {
  const { sent, handle } = await start();
  // The fixture verifier takes only a Symbol, which cannot travel on a socket: map this header to it here.
  const signed = (req, res) => {
    if (req.headers["x-pot-beta-iap"] === "socket-fixture") req.headers["x-pot-beta-iap"] = verifiedInput;
    return handle(req, res);
  };
  const headers = {
    host: policy.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
    "x-pot-beta-iap": "socket-fixture",
  };
  for (const size of [20000, 262144]) {
    const statuses = await keepAliveExchange(signed, {
      // Chunked: a declared length over the limit is refused (404) before any body is read.
      headers, first: { url: namespace + "chat-list", size, chunked: true }, second: { method: "GET", url: "/" },
    });
    assert.deepEqual(statuses, [413, 200], `${size} bytes: refused, then the same connection serves the next request`);
  }
  assert.deepEqual(sent.map(request => request.path), ["/creator/pokemon-collector/shopper", "/creator/pokemon-collector/shopper"]);
});

test("signed-in order UAT isolates the sandbox shopper and forwards its reviewed payload", async () => {
  const { call, sent } = await start(true);
  const path = namespace + "commerce/sandbox-order";
  const body = JSON.stringify({review:"r".repeat(80), confirmed:true});
  assert.equal((await call("POST", path, {chunks:[body],headers:{"x-pot-beta-iap":undefined}})).status,401);
  assert.equal((await call("POST", path, {chunks:[body],headers:{host:policy.APP_HOST}})).status,404);
  assert.equal((await call("POST", namespace + "chat-delete", {chunks:["{}"]})).status,404);
  assert.equal((await call("POST", path, {chunks:[body], headers:{cookie:"browser", "x-pot-beta-principal":account}})).status,200);
  assert.equal(sent.at(-1).body,body);
  assert.equal(sent.at(-1).headers["x-pot-beta-principal"],policy.candidatePrincipal(account,"pot-beta-app-bnsuat-0123456789ab"));
});

test("regular order proxy binds the invited surface to the verified principal and regular upstream",async()=>{
  const {call,sent}=await start(true,true);
  const marker={"x-pot-invited-order-surface":"regular"};
  for(const op of ["sandbox-order","sandbox-order-status"]){
    const url=namespace+"commerce/"+op;
    for(const headers of [{},{...marker,host:"pot-beta-app-gpx4jyrubq-uw.a.run.app"}])
      assert.equal((await call("POST",url,{headers,chunks:["{}"]})).status,503);
    assert.equal((await call("POST",url,{headers:{...marker,"x-pot-beta-iap":"unverified"},chunks:["{}"]})).status,401);
    assert.equal((await call("POST",url,{headers:marker,chunks:["{}"]})).status,200);
    assert.equal(sent.at(-1).headers["x-pot-beta-principal"],account);
    assert.equal(sent.at(-1).headers["x-pot-invited-order-surface"],"regular");
  }
});
