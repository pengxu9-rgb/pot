"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const http = require("node:http");
const { createRequire } = require("node:module");
const path = require("node:path");
const { compileFunction } = require("node:vm");
const { APP_HOST, IMAGE_BUCKET, CATALOG_URL, CATALOG_AUDIENCE } = require("../src/lib/pokemon/betaScope.cjs");
const { permanentSearchEnv } = require("./helpers/ebay-permanent-search.cjs");

const root = path.resolve(__dirname, "..");
const guard = path.join(__dirname, "helpers/offline-network-guard.cjs");
const runtimeFile = path.join(root, "cloud/pokemon/runtime/runtime.cjs");
const serverFile = path.join(root, ".next/standalone/server.js");
const page = "/creator/pokemon-collector/ebay";
const shopper = "/creator/pokemon-collector/shopper";
const origin = "http://127.0.0.1:9015";
const principal = "b".repeat(64);
const signed = { Host: APP_HOST, "X-Pot-Beta-Iap": "synthetic-edge-assertion",
  "X-Pot-Ebay-Search-Surface": "regular" };
const heading = /id="ebay-search-heading">Search eBay US<\/h1>/;

async function freePort() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function get(port, url, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: url, headers }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
      res.on("error", reject);
    });
    req.setTimeout(5000, () => req.destroy(Error("smoke_timeout")));
    req.on("error", reject);
  });
}

async function smoke() {
  const port = await freePort();
  const nextPort = await freePort();
  const env = {
    ...permanentSearchEnv(), PATH: process.env.PATH, NODE_ENV: "production", NODE_OPTIONS: "--require=" + guard,
    PORT: String(port), POKEMON_NEXT_PORT: String(nextPort), POKEMON_NEXT_STANDALONE: "true",
    POKEMON_CREATOR_DEMO_ORIGIN: origin, POKEMON_CREATOR_GOOGLE_ONLY: "true", POKEMON_CREATOR_STATE_DRIVER: "gcs",
    POKEMON_CREATOR_IMAGE_DRIVER: "gcs", POKEMON_CREATOR_IMAGE_BUCKET: IMAGE_BUCKET,
    POKEMON_CREATOR_IMAGE_NAMESPACE: "ui-20261013-full-ea57651c", POKEMON_CREATOR_CATALOG_URL: CATALOG_URL,
    POKEMON_CREATOR_CATALOG_AUDIENCE: CATALOG_AUDIENCE, POKEMON_COMMERCE_MANAGED_SIDECAR: "false",
    POKEMON_COMMERCE_CRAWL_ENABLED: "false",
    ...Object.fromEntries([
      "POKEMON_CREATOR_TEST_MODE", "POKEMON_CREATOR_SYNTHETIC_DEMO", "POKEMON_CREATOR_MANUAL_RESEARCH",
      "POKEMON_PHYSICAL_FIXTURE_ENABLED", "POKEMON_COMMERCE_FIXTURE", "POKEMON_COMMERCE_BNS_ENABLED",
      "POKEMON_COMMERCE_PSA_ENABLED", "POKEMON_COMMERCE_BNS_URL_PREVIEW",
    ].map(key => [key, "false"])),
  };
  const load = createRequire(runtimeFile);
  const runtime = compileFunction(readFileSync(runtimeFile, "utf8"), ["require", "__dirname", "process"],
    { filename: runtimeFile });
  let child, server, diagnostic = "", stopped;
  const lookup = name => {
    if (name === "node:http") return { ...http, createServer(handler) {
      server = http.createServer(handler);
      const listen = server.listen.bind(server);
      server.listen = (p, _host, cb) => listen(p, "127.0.0.1", cb);
      return server;
    } };
    if (name === "node:child_process") return { spawn(command, _args, options) {
      assert.equal(options.env.POT_EBAY_SEARCH_ENABLED, "true");
      for (const key of ["POT_EBAY_SEARCH_CLIENT_ID", "POT_EBAY_SEARCH_CLIENT_SECRET", "POT_EBAY_SEARCH_API_LIMIT_PER_DAY"])
        assert.equal(options.env[key], undefined);
      child = spawn(command, [serverFile], { ...options, cwd: root, stdio: ["ignore", "ignore", "pipe"] });
      child.stderr.on("data", bytes => { diagnostic += bytes; });
      return child;
    } };
    if (name === "./beta-entry/access.cjs") return { createBetaVerifier: () => async assertion => {
      if (assertion !== "synthetic-edge-assertion") throw Error("synthetic_iap_denial");
      return principal;
    } };
    if (name === "./commerce-sidecar.cjs") return { start(_root, options) {
      assert.equal(options.POT_EBAY_SEARCH_CLIENT_ID, undefined);
      assert.equal(options.POT_EBAY_SEARCH_CLIENT_SECRET, undefined);
      return null;
    } };
    if (name.endsWith("/googleState.cjs")) {
      const { stateConfiguration } = require("../src/lib/pokemon/googleState.cjs");
      return { stateConfiguration: () => stateConfiguration(env) };
    }
    if (name.endsWith("/betaQuota.cjs")) return { createBetaQuota() {
      return { admit() { assert.fail("GET consumed quota"); }, admitEbay() { assert.fail("GET consumed eBay quota"); } };
    } };
    if (name.endsWith("/ebayInviteOffers.cjs")) assert.fail("GET called the provider");
    return name.startsWith("../creator/") ? require(path.join(root, name.slice("../creator/".length))) : load(name);
  };
  try {
    runtime(lookup, path.dirname(runtimeFile), { env, execPath: process.execPath, on() {},
      stdout: { write() {} }, exit(code) { stopped = code; } });
    let response;
    const deadline = Date.now() + 24_000;
    while (Date.now() < deadline) {
      assert.equal(stopped, undefined, diagnostic);
      try { response = await get(port, page, signed); break; }
      catch (error) { if (error.code !== "ECONNREFUSED") throw error; }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.ok(response, diagnostic);
    assert.equal(response.status, 200);
    assert.match(response.body, heading);
    assert.equal((await get(port, page, { Host: APP_HOST })).status, 401);
    assert.equal((await get(port, page, { ...signed, "X-Pot-Ebay-Search-Surface": "preview" })).status, 404);
    const regularShopper = await get(port, shopper, signed);
    assert.equal(regularShopper.status, 200);
    assert.match(regularShopper.body, /href="\/creator\/pokemon-collector\/ebay"/);
    const otherShopper = await get(port, shopper, { ...signed, "X-Pot-Ebay-Search-Surface": "preview" });
    assert.equal(otherShopper.status, 200);
    assert.doesNotMatch(otherShopper.body, /href="\/creator\/pokemon-collector\/ebay"/);
    console.log("Production-mode page and shopper link verified on loopback with a synthetic IAP assertion");
  } finally {
    server?.close();
    if (child?.exitCode === null) {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 1500);
      await once(child, "exit");
      clearTimeout(force);
    }
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
