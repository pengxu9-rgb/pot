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
const { keepAliveExchange, floodAfterRefusal } = require("./helpers/keepalive-socket.cjs");
const { apiPattern, quotaExempt, QUOTA_EXEMPT, SHOPIFY_CHOICE } = require("../cloud/pokemon/runtime/api-path.cjs");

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
  const seen = { quota: [], proxied: [], forwarded: [], verified: 0 };
  let capture;
  const lookup = name => {
    if (name === "node:http") return {
      get(url, options, callback) {
        queueMicrotask(() => callback({ statusCode: 200, resume() {} }));
        return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
      },
      request(options) {
        seen.proxied.push(options.method + " " + options.path);
        const chunks = [];
        const upstream = new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
        upstream.once("finish", () => {
          seen.forwarded.push({ headers: options.headers, body: Buffer.concat(chunks).toString("utf8") });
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
  const send = async (url, { method = "POST", signed = true, body = "{}", extra = {} } = {}) => {
    seen.current = url;
    const req = Readable.from(method === "POST" ? [Buffer.from(body)] : []);
    Object.assign(req, { method, url, headers: {
      host: scope.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
      ...(signed ? { "x-pot-beta-iap": "synthetic-edge-assertion" } : {}),
      // A spoofed principal is replaced by the verified one before any quota decision.
      "x-pot-beta-principal": "c".repeat(64), cookie: scope.COOKIE + "=spoofed", ...extra,
    } });
    const res = Object.assign(new Writable({ write(chunk, _encoding, done) { this.body = (this.body || "") + chunk; done(); } }),
      { writeHead(status, headers) { this.status = status; this.headers = headers; } });
    const finished = once(res, "finish");
    await accept(req, res);
    await finished;
    return res;
  };
  return { send, seen, accept };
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

// Review 2026-12-11, readsrc1: Pot reads the saved Shopify choice itself (opening the panel, after a failed action, every
// 3 s while a price check holds the chat), and each read spent the shopper's 30-a-minute allowance. A read of the saved
// choice only reads the owner's saved reference, so it isn't counted; every action that reads Shopify still is.
test("a saved-choice read is not counted; every other shopify-choice action is, by the body the app receives", () => {
  const body = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
  const read = { action: "current", conversation_id: "00000000-0000-4000-8000-000000000001" };
  assert.equal(quotaExempt("POST", SHOPIFY_CHOICE, body(read)), true);
  for (const action of ["select", "recheck", "confirm", "direct", "bns", "clear", "CURRENT", " current", ""])
    assert.equal(quotaExempt("POST", SHOPIFY_CHOICE, body({ ...read, action })), false, action);
  for (const odd of ["", "{", "null", "[]", '["current"]', '"current"', '{"action":["current"]}', '{"action":{"current":1}}'])
    assert.equal(quotaExempt("POST", SHOPIFY_CHOICE, body(odd)), false, odd);
  assert.equal(quotaExempt("POST", SHOPIFY_CHOICE, body('{"action":"select","action":"current"}')), true, "JSON.parse keeps the last key, as the app does");
  assert.equal(quotaExempt("POST", SHOPIFY_CHOICE, body('{"action":"current","action":"select"}')), false);
  assert.equal(quotaExempt("POST", SHOPIFY_CHOICE), false, "no body read: counted");
  assert.equal(quotaExempt("POST", SHOPIFY_CHOICE, JSON.stringify(read)), false, "only bytes the gateway read");
  assert.equal(quotaExempt("POST", SHOPIFY_CHOICE, body({ ...read, pad: "x".repeat(16384) })), false, "over the route's limit");
  assert.equal(quotaExempt("GET", SHOPIFY_CHOICE, body(read)), false);
  for (const url of [SHOPIFY_CHOICE + "?x=1", SHOPIFY_CHOICE + "/", API + "chat-send", API + "commerce/research"])
    assert.equal(quotaExempt("POST", url, body(read)), false, url);
});

test("the gateway forwards a shopify-choice body as it read it, counting only actions that read Shopify", async () => {
  const { send, seen } = await gateway();
  const read = JSON.stringify({ action: "current", conversation_id: "00000000-0000-4000-8000-000000000001" });
  // Sent chunked: the gateway has the whole body, so it goes on with its length, not as chunks.
  const res = await send(SHOPIFY_CHOICE, { body: read, extra: { "transfer-encoding": "chunked" } });
  assert.equal(res.status, 200);
  assert.deepEqual(seen.quota, [], "a saved-choice read reserves nothing");
  assert.equal(seen.forwarded.at(-1).body, read, "the app receives the bytes the gateway judged");
  assert.equal(seen.forwarded.at(-1).headers["content-length"], String(Buffer.byteLength(read)));
  assert.equal(seen.forwarded.at(-1).headers["transfer-encoding"], undefined);
  const direct = JSON.stringify({ action: "direct", conversation_id: "00000000-0000-4000-8000-000000000001", choice_id: "c", version: 3 });
  assert.equal((await send(SHOPIFY_CHOICE, { body: direct })).status, 200);
  assert.deepEqual(seen.quota, [SHOPIFY_CHOICE], "an action is counted");
  assert.equal(seen.forwarded.at(-1).body, direct);
  assert.equal((await send(SHOPIFY_CHOICE, { body: "{not json" })).status, 200, "the app refuses a bad body, as before");
  assert.deepEqual(seen.quota, [SHOPIFY_CHOICE, SHOPIFY_CHOICE], "and it is counted");
  const proxied = seen.proxied.length;
  const big = await send(SHOPIFY_CHOICE, { body: JSON.stringify({ action: "current", pad: "x".repeat(16384) }) });
  assert.equal(big.status, 413);
  assert.equal(JSON.parse(big.body).error, "request_too_large");
  assert.equal(seen.proxied.length, proxied, "too large: never reaches the app");
  assert.deepEqual(seen.quota, [SHOPIFY_CHOICE, SHOPIFY_CHOICE], "and reserves nothing");
  // Other routes still stream through untouched, counted as before.
  assert.equal((await send(API + "chat-send", { body: read })).status, 200);
  assert.deepEqual(seen.quota, [SHOPIFY_CHOICE, SHOPIFY_CHOICE, API + "chat-send"]);
  assert.equal(seen.forwarded.at(-1).body, read);
});

test("a refused oversized shopify-choice body is drained, so the next request on that connection is answered", async () => {
  const { accept, seen } = await gateway();
  const headers = {
    host: scope.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
    "x-pot-beta-iap": "synthetic-edge-assertion",
  };
  const read = JSON.stringify({ action: "current", conversation_id: "00000000-0000-4000-8000-000000000001" });
  // 256 KB is what the entry service lets through; the stall only showed above ~100 KB, past the socket buffers.
  for (const size of [20000, 262144]) {
    const statuses = await keepAliveExchange(accept, {
      headers, first: { url: SHOPIFY_CHOICE, size }, second: { method: "POST", url: SHOPIFY_CHOICE, body: read },
    });
    assert.deepEqual(statuses, [413, 200], `${size} bytes: refused, then the same connection serves the next request`);
  }
  assert.deepEqual(seen.quota, [], "neither the refused body nor the read reserves quota");
});

test("a client that keeps sending after its body is refused is cut off past 1 MiB, not read without end", async () => {
  const { accept } = await gateway();
  const flood = await floodAfterRefusal(accept, { url: SHOPIFY_CHOICE, headers: {
    host: scope.APP_HOST, origin, "content-type": "application/json", "x-collector-intent": "decision",
    "x-pot-beta-iap": "synthetic-edge-assertion",
  } });
  assert.equal(flood.status, 413);
  assert.equal(flood.closed, true, "the server closed the connection");
  assert.ok(flood.sent < 8 * 1048576, `closed after ${flood.sent} bytes`);
});
