"use strict";
// Run inside the sealed private image with --network=none and an externally
// pinned artifact. Only the HTTP page transport is simulated. Catalog targets,
// CLI parsing, authenticated HTTP service, evidence and browser DTOs are real.
const assert = require("node:assert/strict"), http = require("node:http"), cp = require("node:child_process");
const { once } = require("node:events");
const { configuration, start } = require("/app/cloud/commerce-sidecar.cjs");
const { validateCommerceResponse } = require("/app/creator/src/lib/pokemon/commerceContract.cjs");
const { offerEvidence } = require("/app/creator/src/lib/pokemon/offerEvidence.cjs");
const pin = process.argv[2];
assert.match(pin || "", /^[a-f0-9]{64}$/);
const now = Date.now();
const env = { ...process.env, K_SERVICE: "pokemon-creator-ui-test", GOOGLE_CLOUD_PROJECT: "pivota-staging",
  POKEMON_CREATOR_TEST_MODE: "true", POKEMON_CREATOR_GOOGLE_ONLY: "true", POKEMON_CREATOR_BETA_MODE: "false",
  POKEMON_CREATOR_STATE_DRIVER: "gcs", POKEMON_CREATOR_STATE_BUCKET: "pivota-staging-pokemon-ui-test-184498324954",
  POKEMON_CREATOR_STATE_NAMESPACE: "ui-catalog-runtime-image-test",
  POKEMON_CREATOR_STATE_STARTED_AT: new Date(now - 1000).toISOString(),
  POKEMON_CREATOR_STATE_EXPIRES_AT: new Date(now + 3600000).toISOString(),
  POKEMON_COMMERCE_MANAGED_SIDECAR: "true", POKEMON_COMMERCE_FIXTURE: "false", POKEMON_COMMERCE_CRAWL_ENABLED: "false",
  POKEMON_COMMERCE_BNS_ENABLED: "false", POKEMON_COMMERCE_BNS_URL_PREVIEW: "false",
  POKEMON_COMMERCE_PSA_ENABLED: "false", POKEMON_COMMERCE_EBAY_BROWSE_ENABLED: "false",
  POKEMON_COMMERCE_CATALOG_ARTIFACT: "/app/commerce-catalog", POKEMON_COMMERCE_CATALOG_MANIFEST_SHA256: pin };
const config = configuration(env);
assert.equal(config.catalogReceipt.manifest_sha256, pin);
assert.equal(config.catalogReceipt.permissions.private_identity_comparison, true);
for (const field of ["public_display", "images", "purchase", "auto_join"]) assert.equal(config.catalogReceipt.permissions[field], false);
assert.throws(() => configuration({ ...env, POKEMON_COMMERCE_CATALOG_MANIFEST_SHA256: "0".repeat(64) }), /invalid_reviewed_catalog_artifact/);
function request(service, path, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body), base = new URL(service.env.POKEMON_COMMERCE_URL);
    const req = http.request({ hostname: base.hostname, port: base.port, path, method: data ? "POST" : "GET",
      headers: { Authorization: "Bearer " + service.env.POKEMON_COMMERCE_TOKEN, "X-Commerce-Owner": "image-offline-owner",
        ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}) }, timeout: 5000 }, res => {
      let raw = ""; res.on("data", part => { raw += part; if (raw.length > 250000) req.destroy(Error("oversized image response")); });
      res.on("error", reject); res.on("end", () => { try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); } catch (e) { reject(e); } });
    });
    req.on("error", reject); req.on("timeout", () => req.destroy(Error("image HTTP timeout"))); req.end(data);
  });
}
async function ready(service) {
  for (let i = 0; i < 100; i++) {
    if (await service.ready()) return;
    assert.equal(service.child.exitCode, null, "actual Python CLI exited before verified readiness");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error("exact catalog receipt did not become ready");
}
async function stop(service) {
  const closed = once(service.child, "close"); service.child.kill("SIGTERM"); await closed;
}
function document(listing, number) {
  const name = `Synthetic image test [SV4A ${number}/190]`;
  const item = { id: listing, apparel: { id: 1234, name, localizedName: name,
    productNumber: `pkmn-tcg-SV4A-${number}`, apparelInfo: { isTradingCard: true } },
    price: 10000, commaPrice: "¥10,000", displayWearCount: "PSA10", wearCount: "tradingCardSingleConditionPSA10",
    status: 0, isDisplaySold: false, size: { localizedName: "1枚" } };
  const envelope = { apparelId: 1234, listingId: listing, usedApparelData: { apparelUsedItem: item,
    sellerSummary: { isIdentified: true, isBusinessAccount: false, completedTransactionsSummary: "取引完了 12 / 発送までの平均日数 当日〜1日後" } } };
  const product = { "@type": "Product", name, offers: { "@type": "Offer", price: 10000, priceCurrency: "JPY", availability: "https://schema.org/InStock" } };
  return "<script type='application/ld+json'>" + JSON.stringify(product) + "</script><script>self.__next_f.push(" + JSON.stringify([1, "a:" + JSON.stringify([envelope]) + "\n"]) + ");</script>";
}
const goodUrl = "https://snkrdunk.com/apparels/1234/used/5678", conflictUrl = "https://snkrdunk.com/apparels/1234/used/6789";
const bootstrap = `import sys,json,socket
sys.path.insert(0,'/app/commerce-backend')
from pokemon_index.marketplace_crawl import PublicHTMLFetch
pages=json.loads(${JSON.stringify(JSON.stringify({ [goodUrl]: document(5678, 349), [conflictUrl]: document(6789, 350) }))})
def transport(self,url):
    if url=='https://snkrdunk.com/robots.txt':
        return {'status':200,'body':'User-agent: *\\nAllow: /\\n','headers':{'Content-Type':'text/plain'},'url':url}
    if url not in pages: raise AssertionError('unapproved synthetic transport URL')
    return {'status':200,'body':pages[url],'headers':{'Content-Type':'text/html'},'url':url}
def denied(*args,**kwargs): raise AssertionError('external network forbidden in image qualification')
PublicHTMLFetch.__call__=transport
socket.create_connection=denied
socket.socket.connect=denied
socket.getaddrinfo=denied
from pokemon_index.commerce_service import main
main()
`;
(async () => {
  let service = start("/app", env);
  try {
    await ready(service);
    const health = await request(service, "/commerce/health");
    assert.equal(health.status, 200); assert.deepEqual(health.body.catalog, config.catalogReceipt);
  } finally { await stop(service); }
  // Execute the same argparse entry with the same sealed catalog. Only page
  // bytes are replaced; there is no injected catalog lookup or query target.
  service = start("/app", env, { spawnChild: (command, args, options) => cp.spawn(command,
    ["-B", "-c", bootstrap, ...args.slice(2), "--allow-live-crawl", "--approved-source-routing",
      "--source", "snkrdunk", "--source-route", "snkrdunk=crawl_only", "--source-request-budget", "12",
      "--source-window-seconds", "70", "--source-access-approval", "snkrdunk=synthetic-image-test",
      "--source-photo-display", "snkrdunk=synthetic-image-photo-test",
      "--source-listing-url", goodUrl, "--source-listing-url", conflictUrl, "--research-only"], options) });
  try {
    await ready(service);
    const card = "ja:SV4A:349/190:holo";
    for (const [cardId, url, expected] of [[card, goodUrl, "coordinates_match"],
      ["ja:SV4A:999/190:holo", goodUrl, null], [card, conflictUrl, "conflict"]]) {
      const response = await request(service, "/commerce/research", { card_id: cardId, query: "Synthetic PSA10 image qualification",
        platforms: ["snkrdunk"], product_urls: [url] });
      assert.equal(response.status, 200, JSON.stringify(response.body)); validateCommerceResponse("research", response.body);
      assert.equal(response.body.offers.length, 1);
      const offer = response.body.offers[0];
      assert.equal(offer.catalog_coordinate_match?.status ?? null, expected);
      assert.equal(offer.seller, null); assert.equal(offer.seller_summary.completed_transactions, 12);
      assert.equal(offer.grade.certificate_verified, false);
      assert.notEqual(offer.identity_status, "exact_match");
      assert.equal(offerEvidence(offer, Date.parse(response.body.checked_at)).priceComparable, false);
      if (expected) {
        assert.equal(offer.catalog_coordinate_match.printing_verified, false);
        assert.equal(offer.identity_evidence.target_card_id, card);
        assert.equal(offer.card_id, card);
        assert.equal(offer.identity_evidence.target.set_code, "SV4A");
        assert.equal(offer.identity_evidence.target.collector_number, "349/190");
      } else { assert.equal(offer.card_id, null); assert.equal(offer.identity_evidence.target, null); }
    }
    for (const operation of ["select", "handoff", "psa", "order", "payment"]) {
      assert.equal((await request(service, "/commerce/" + operation, {})).status, 403);
    }
    console.log(JSON.stringify({ passed: true, actual_node_configuration: true, actual_python_cli: true,
      actual_sealed_catalog: true, exact_health_receipt: true, injected_catalog_targets: 0,
      research_cases: ["existing_partial_match", "missing_card", "coordinate_conflict"],
      page_transport: "clearly simulated", external_network: "none", orders: 0, payments: 0 }));
  } finally { await stop(service); }
})().catch(error => { console.error(error); process.exitCode = 1; });
