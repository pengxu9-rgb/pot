"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ENTRY_HOST, APP_HOST, candidateWindow, candidateRequest, candidateBody, candidatePrincipal,
} = require("../cloud/pokemon/runtime/shopper-candidate.cjs");

const now = Date.UTC(2026, 0, 1);
const until = now + 60_000;
const appRevision = "pot-beta-app-shopprev-0123456789ab";
const config = {
  POT_SHOPPER_CANDIDATE_ENABLED: "true", POT_SHOPPER_CANDIDATE_UNTIL: new Date(until).toISOString(),
  GOOGLE_CLOUD_PROJECT: "pivota-prod", K_SERVICE: "pot-beta-app", K_REVISION: appRevision,
};
const startup = "/api/creator-agent/pokemon-collector/bootstrap";

test("candidate mode requires an explicit temporary window on the designated private services", () => {
  assert.equal(candidateWindow({}, "pot-beta-app", now), null);
  assert.equal(candidateWindow({ POT_SHOPPER_CANDIDATE_ENABLED: "false" }, "pot-beta", now), null);
  assert.equal(candidateWindow(config, "pot-beta-app", now), until);
  for (const changes of [
    { POT_SHOPPER_CANDIDATE_ENABLED: "false" }, { POT_SHOPPER_CANDIDATE_UNTIL: undefined },
    { POT_SHOPPER_CANDIDATE_UNTIL: new Date(now + 2 * 3600_000 + 1).toISOString() },
    { K_SERVICE: "pot-beta" }, { K_REVISION: "pot-beta-app-regular" },
    { GOOGLE_CLOUD_PROJECT: "unrelated" }, { POT_EBAY_INVITE_PREVIEW_HOST_ENABLED: "true" },
  ]) assert.throws(() => candidateWindow({ ...config, ...changes }, "pot-beta-app", now));
  assert.throws(() => candidateWindow(config, "pot-beta-app", until));
});

test("only the signed-in shopper shell, frontend assets, and its three startup reads are admitted", () => {
  for (const host of [ENTRY_HOST, APP_HOST]) {
    const admit = (method, url, headers = {}, at = now) =>
      candidateRequest({ method, url, headers: { host, ...headers } }, host, until, at);
    for (const url of ["/", "/creator/pokemon-collector/shopper", "/_next/static/chunks/app/page-0.js",
      "/_next/static/css/123.css", "/_next/static/media/demo.woff2"]) assert.ok(admit("GET", url), url);
    for (const url of [startup, startup.replace("bootstrap", "bookmark-list"), startup.replace("bootstrap", "chat-list")])
      assert.ok(admit("POST", url, { "content-length": "2" }), url);
    for (const url of ["/health", "/creator/pokemon-collector/shopper?chat=sample",
      "/_next/static/chunks/demo.js.map", "/_next/static/chunks/demo.json"]) assert.ok(!admit("GET", url), url);
    for (const op of ["chat-get", "chat-send", "catalog/search", "commerce/research", "shopify-choice"])
      assert.ok(!admit("POST", startup.replace("bootstrap", op)), op);
    assert.ok(!admit("GET", "/", { host: "pot.pivota.cc" }));
    assert.ok(!admit("GET", "/", { "content-length": "1" }));
    assert.ok(!admit("POST", startup, { "content-length": "33" }));
    assert.ok(!admit("POST", startup, { "content-encoding": "gzip" }));
    assert.ok(!admit("GET", "/", {}, until));
  }
});

test("startup accepts only an empty JSON object, within the preview body limit", () => {
  for (const body of ["{}", " \n{  }\t"]) assert.ok(candidateBody(Buffer.from(body)));
  for (const body of ["", "[]", "null", '{"id":"sample"}', "{}{}", " ".repeat(31) + "{}"])
    assert.ok(!candidateBody(Buffer.from(body)));
});

test("preview sessions are separate for each verified member, revision, and production session", () => {
  const first = "1".repeat(64), second = "2".repeat(64);
  const session = candidatePrincipal(first, appRevision);
  assert.match(session, /^[0-9a-f]{64}$/);
  assert.equal(session, candidatePrincipal(first, appRevision));
  assert.notEqual(session, first);
  assert.notEqual(session, candidatePrincipal(second, appRevision));
  assert.notEqual(session, candidatePrincipal(first, "pot-beta-app-shopprev-abcdef012345"));
  assert.throws(() => candidatePrincipal(undefined, appRevision));
});

test("sandbox order hosts and revisions require their own expiring profile", () => {
  const policy = require("../cloud/pokemon/runtime/shopper-candidate.cjs");
  const uat = { ...config, K_REVISION: "pot-beta-app-bnsuat-0123456789ab", POT_BNS_SANDBOX_ORDERS_ENABLED: "true" };
  delete uat.POT_SHOPPER_CANDIDATE_ENABLED;
  assert.equal(candidateWindow(uat, "pot-beta-app", now), until);
  for (const invalid of [
    { K_REVISION: appRevision }, { POT_SHOPPER_CANDIDATE_ENABLED: "true" },
    { POT_SHOPPER_CANDIDATE_UNTIL: undefined }, { POT_SHOPPER_CANDIDATE_UNTIL: new Date(now).toISOString() },
    { POT_SHOPPER_CANDIDATE_UNTIL: new Date(now+7200001).toISOString() },
    { POT_EBAY_INVITE_PREVIEW_HOST_ENABLED:"true" },
  ]) assert.throws(() => candidateWindow({...uat,...invalid}, "pot-beta-app", now));
  for (const host of [policy.UAT_APP_HOST,policy.UAT_ENTRY_HOST]) {
    const allow = (method,path,headers={}) => candidateRequest({method,url:path,headers:{host,...headers}},host,until,now);
    const url = startup.replace("bootstrap","commerce/sandbox-order");
    assert.ok(allow("POST",url));
    assert.ok(allow("POST",url + "-status"));
    assert.ok(!allow("POST",url+"?query=1"));
    assert.ok(!allow("POST",url,{host:APP_HOST}));
    assert.ok(!allow("POST",url,{"content-length":"32769"}));
    assert.ok(!allow("GET",url));
    assert.ok(!allow("POST",startup.replace("bootstrap","commerce/psa")));
    assert.ok(!allow("POST",startup.replace("bootstrap","chat-delete")));
    assert.ok(candidateBody(Buffer.from('{"confirmed":true}'),url,true));
    assert.ok(!candidateBody(Buffer.from('[]'),url,true));
    assert.ok(!candidateBody(Buffer.alloc(32769),url,true));
    assert.ok(!candidateBody(Buffer.from('{"unexpected":true}'),startup,true));
  }
});
