"use strict";
// Pot has no sign-in (2026-12-08): the entry derives the shopper account from a browser session cookie and sends it as
// x-pot-entry-principal. Only the entry's service account can invoke the app, so the app takes that header as the account;
// a signed IAP assertion is still accepted when the header is absent, so the entry can be rolled back alone. This drives the
// real gateway (runtime.cjs) with its network, child process, IAP verifier and quota stubbed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { Readable, Writable } = require("node:stream");
const { compileFunction } = require("node:vm");
const scope = require("../src/lib/pokemon/betaScope.cjs");
const origin = "http://127.0.0.1:8737";
const principal = "b".repeat(64);
const browser = "d".repeat(64);
const API = "/api/creator-agent/pokemon-collector/";
const env = {
  POKEMON_CREATOR_DEMO_ENABLED: "true", POKEMON_CREATOR_DEMO_ORIGIN: origin,
  K_SERVICE: scope.SERVICE, GOOGLE_CLOUD_PROJECT: scope.PROJECT,
  POKEMON_CREATOR_BETA_MODE: "true", POKEMON_CREATOR_GOOGLE_ONLY: "true",
  POKEMON_CREATOR_STATE_DRIVER: "gcs", POKEMON_CREATOR_STATE_BUCKET: scope.STATE_BUCKET,
  POKEMON_CREATOR_STATE_NAMESPACE: "beta-v1", POKEMON_CREATOR_STATE_MAINTENANCE: "false",
  POKEMON_CREATOR_IMAGE_DRIVER: "gcs", POKEMON_CREATOR_IMAGE_BUCKET: scope.IMAGE_BUCKET,
  POKEMON_CREATOR_IMAGE_NAMESPACE: "ui-20261013-full-ea57651c",
  POKEMON_CREATOR_CATALOG_URL: scope.CATALOG_URL, POKEMON_CREATOR_CATALOG_AUDIENCE: scope.CATALOG_AUDIENCE,
  POKEMON_COMMERCE_MANAGED_SIDECAR: "true", POKEMON_COMMERCE_CRAWL_ENABLED: "true",
  POKEMON_COMMERCE_BETA_CRAWL: "marketplaces_readonly_v1", POKEMON_SHOPIFY_CATALOG_ENABLED: "true",
  POKEMON_SHOPIFY_BUYING_ENABLED: "true", POKEMON_COMMERCE_EBAY_BROWSE_ENABLED: "false",
  ...Object.fromEntries([
    "POKEMON_CREATOR_TEST_MODE", "POKEMON_CREATOR_SYNTHETIC_DEMO", "POKEMON_CREATOR_MANUAL_RESEARCH",
    "POKEMON_PHYSICAL_FIXTURE_ENABLED", "POKEMON_COMMERCE_FIXTURE", "POKEMON_COMMERCE_BNS_ENABLED",
    "POKEMON_COMMERCE_PSA_ENABLED", "POKEMON_COMMERCE_BNS_URL_PREVIEW",
  ].map(key => [key, "false"])),
};

async function gateway() {
  const root = path.resolve(__dirname, "..");
  const file = path.join(root, "cloud/pokemon/runtime/runtime.cjs");
  const load = createRequire(file);
  const runtime = compileFunction(readFileSync(file, "utf8"), ["require", "__dirname", "process"], { filename: file });
  const seen = { quota: [], proxied: [], headers: [], verified: 0 };
  let capture;
  const lookup = name => {
    if (name === "node:http") return {
      get(url, options, callback) {
        queueMicrotask(() => callback({ statusCode: 200, resume() {} }));
        return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
      },
      request(options) {
        seen.proxied.push(options.method + " " + options.path);
        seen.headers.push({ ...options.headers });
        const upstream = new Writable({ write(_chunk, _encoding, done) { done(); } });
        upstream.once("finish", () => {
          const reply = Readable.from([Buffer.from("{}")]);
          reply.statusCode = 200; reply.headers = { "content-type": "application/json" };
          upstream.emit("response", reply);
        });
        return upstream;
      },
      createServer(handle) { return { listen(port, host, ready) { ready(); capture(handle); } }; },
    };
    if (name === "node:child_process") return { spawn() { return new EventEmitter(); } };
    if (name === "./beta-entry/access.cjs") return {
      createBetaVerifier: () => async assertion => {
        if (assertion !== "synthetic-edge-assertion") throw Error("unsigned");
        seen.verified++; return principal;
      },
    };
    if (name === "./commerce-sidecar.cjs") return { start() { return null; } };
    if (name.endsWith("/googleState.cjs")) return { stateConfiguration: () => ({ mock: false }) };
    if (name.endsWith("/liveCatalog.cjs") || name.endsWith("/catalogImageStore.cjs")) return { configuration() {} };
    if (name.endsWith("/betaQuota.cjs")) return {
      createBetaQuota: () => ({
        async admit(account) { seen.quota.push(account); },
        async admitEbay() { assert.fail("eBay quota"); },
      }),
    };
    return name.startsWith("../creator/") ? require(path.join(root, name.slice("../creator/".length))) : load(name);
  };
  const ready = new Promise(resolve => { capture = resolve; });
  runtime(lookup, path.dirname(file), {
    env, execPath: process.execPath, on() {}, stdout: { write() {} }, exit() { assert.fail("runtime exited"); },
  });
  const accept = await ready;
  const send = async (url, { method = "POST", signed = false, entry, extra = {} } = {}) => {
    seen.current = url;
    const req = Readable.from(method === "POST" ? [Buffer.from("{}")] : []);
    Object.assign(req, { method, url, headers: {
      host: scope.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
      ...(signed ? { "x-pot-beta-iap": "synthetic-edge-assertion" } : {}),
      ...(entry !== undefined ? { "x-pot-entry-principal": entry } : {}), ...extra,
      // A spoofed principal is replaced by the verified one before any quota decision.
      "x-pot-beta-principal": "c".repeat(64), cookie: scope.COOKIE + "=spoofed",
    } });
    const res = Object.assign(new Writable({ write(chunk, _encoding, done) { this.body = (this.body || "") + chunk; done(); } }),
      { writeHead(status, headers) { this.status = status; this.headers = headers; } });
    const finished = once(res, "finish");
    await accept(req, res);
    await finished;
    return res;
  };
  return { send, seen };
}


test("the entry's browser account is the shopper account; no client identity header reaches the app", async () => {
  const { send, seen } = await gateway();
  const res = await send(API + "chat-create", { entry: browser });
  assert.equal(res.status, 200);
  assert.deepEqual(seen.quota, [browser]);
  assert.equal(seen.verified, 0);
  const sent = seen.headers.at(-1);
  assert.equal(sent["x-pot-beta-principal"], browser);
  assert.equal(sent.cookie, scope.COOKIE + "=" + scope.principalSession(browser));
  assert.equal(sent["x-pot-entry-principal"], undefined);
  assert.equal(sent["x-pot-beta-iap"], undefined);
});

test("read-only calls with the entry's account reach the app without a quota reservation", async () => {
  const { send, seen } = await gateway();
  assert.equal((await send(API + "chat-list", { entry: browser })).status, 200);
  assert.deepEqual(seen.quota, []);
  assert.equal(seen.headers.at(-1)["x-pot-beta-principal"], browser);
});

test("a malformed entry account is refused, even beside a valid IAP assertion", async () => {
  const { send, seen } = await gateway();
  for (const entry of ["", "d".repeat(63), "D".repeat(64), "d".repeat(64) + " ", "not-an-account"]) {
    const res = await send(API + "chat-create", { entry, signed: true });
    assert.equal(res.status, 401, JSON.stringify(entry));
    assert.equal(JSON.parse(res.body).error, "beta_sign_in_required");
  }
  assert.deepEqual([seen.quota, seen.proxied, seen.verified], [[], [], 0]);
});

test("without the entry's account a signed IAP assertion still works, and neither means 401", async () => {
  const { send, seen } = await gateway();
  assert.equal((await send(API + "chat-create", { signed: true })).status, 200);
  assert.deepEqual(seen.quota, [principal]);
  assert.equal(seen.headers.at(-1)["x-pot-beta-principal"], principal);
  const unsigned = await send(API + "chat-create");
  assert.equal(unsigned.status, 401);
  assert.deepEqual(seen.quota, [principal]);
});
