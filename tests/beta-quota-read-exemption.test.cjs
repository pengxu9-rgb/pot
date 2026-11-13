"use strict";
// L5 (2026-11-12): a page load fired bootstrap, chat-list and bookmark-list together, and each one queued a second apart on the
// account's usage counter. Read-only owner-state calls are now not counted; every other POST still is. This drives the real
// gateway (runtime.cjs) with its network, child process, IAP verifier and quota stubbed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { Readable, Writable } = require("node:stream");
const { compileFunction } = require("node:vm");
const scope = require("../src/lib/pokemon/betaScope.cjs");
const { apiPattern, quotaExempt, QUOTA_EXEMPT } = require("../cloud/pokemon/runtime/api-path.cjs");

const origin = "http://127.0.0.1:8737";
const principal = "b".repeat(64);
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
  const seen = { quota: [], proxied: [], verified: 0 };
  let capture;
  const lookup = name => {
    if (name === "node:http") return {
      get(url, options, callback) {
        queueMicrotask(() => callback({ statusCode: 200, resume() {} }));
        return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
      },
      request(options) {
        seen.proxied.push(options.method + " " + options.path);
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
        async admit(account) { assert.equal(account, principal); seen.quota.push(seen.current); },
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
  const send = async (url, { method = "POST", signed = true } = {}) => {
    seen.current = url;
    const req = Readable.from(method === "POST" ? [Buffer.from("{}")] : []);
    Object.assign(req, { method, url, headers: {
      host: scope.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
      ...(signed ? { "x-pot-beta-iap": "synthetic-edge-assertion" } : {}),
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

test("the exempt list names only read-only operations the gateway routes, by exact path", () => {
  assert.deepEqual([...QUOTA_EXEMPT].map(url => url.slice(API.length)).sort(),
    ["alert-list", "bookmark-list", "bootstrap", "chat-get", "chat-list", "collection-list"]);
  for (const url of QUOTA_EXEMPT) assert.match(url, apiPattern);
  assert.equal(quotaExempt("POST", API + "chat-list"), true);
  for (const [method, url] of [["GET", API + "chat-list"], ["POST", API + "chat-list?x=1"], ["POST", API + "chat-list/"],
    ["POST", API + "chat-send"], ["POST", API + "catalog/card"], ["POST", "/api/creator-agent/pokemon-collector-x/chat-list"]])
    assert.equal(quotaExempt(method, url), false, method + " " + url);
});

test("read-only calls reach the app without a quota reservation; every other POST still reserves one", async () => {
  const { send, seen } = await gateway();
  for (const operation of ["bootstrap", "chat-list", "chat-get", "bookmark-list", "alert-list", "collection-list"]) {
    const res = await send(API + operation);
    assert.equal(res.status, 200, operation);
  }
  assert.deepEqual(seen.quota, []);
  assert.equal(seen.proxied.length, 6);
  const counted = ["chat-create", "chat-send", "chat-action", "chat-delete", "bookmark-add", "bookmark-remove",
    "alert-add", "collection-add", "chat-review-card", "catalog/card", "catalog/search", "commerce/research"];
  for (const operation of counted) await send(API + operation);
  assert.deepEqual(seen.quota, counted.map(operation => API + operation));
});

test("an exempt path still needs a verified IAP assertion and an exact route", async () => {
  const { send, seen } = await gateway();
  const unsigned = await send(API + "chat-list", { signed: false });
  assert.equal(unsigned.status, 401);
  assert.equal(JSON.parse(unsigned.body).error, "beta_sign_in_required");
  assert.equal((await send(API + "chat-list?x=1")).status, 404);
  assert.deepEqual([seen.quota, seen.proxied, seen.verified], [[], [], 1]);
});
