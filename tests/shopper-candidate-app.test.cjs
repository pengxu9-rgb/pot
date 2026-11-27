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

const origin = "http://127.0.0.1:8737";
const revision = "pot-beta-app-shopprev-0123456789ab";
const account = "b".repeat(64);
const verifiedInput = Symbol("isolated verifier fixture");
const namespace = "/api/creator-agent/pokemon-collector/";

async function start() {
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
      assert.equal(next.POKEMON_COMMERCE_URL, undefined);
      assert.equal(next.POKEMON_COMMERCE_TOKEN, undefined);
      return new EventEmitter();
    } };
    if (name === "./beta-entry/access.cjs") return { createBetaVerifier: () => async value => {
      if (value !== verifiedInput) throw Error("invalid fixture identity");
      return account;
    } };
    if (name.endsWith("/googleState.cjs")) return { stateConfiguration: () => stateConfiguration(env) };
    if (name === "./commerce-sidecar.cjs" || name.endsWith("/ebayInviteOffers.cjs")) {
      throw Error("candidate tried to load a provider");
    }
    return name.startsWith("../creator/") ? require(path.join(root, name.slice("../creator/".length))) : load(name);
  }
  runtime(lookup, path.dirname(filename), { env, execPath: process.execPath, on() {} });
  const handle = await ready;
  return { sent, async call(method, url, { chunks = [], headers = {} } = {}) {
    const req = Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), { method, url, headers: {
      host: policy.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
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
