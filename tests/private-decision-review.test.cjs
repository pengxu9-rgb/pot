"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { privateDecisionReview } = require("../src/lib/pokemon/decision/privateReview.cjs");
const { valid, resultSchemas } = require("../src/lib/pokemon/decision/contract.cjs");
const { normalizeCatalog, mergeResearch } = require("../src/lib/pokemon/shopifyCatalog.cjs");
const { validateCommerceResponse } = require("../src/lib/pokemon/commerceContract.cjs");
const { card, product } = require("./shopifyCatalogSamples.cjs");
const { listing, clock } = require("./comparisonQualitySamples.cjs");
const { readiness } = require("./sourceReadinessSamples.cjs");

// Authored, protocol-shaped inputs. These are not captured seller listings.
function primary(rows = [], status = "researched") {
  return { schema: "pokemon.agent-commerce.v1", mode: "on_demand_research", card_id: card.card_id,
    checked_at: new Date(clock).toISOString(), offers: rows, forwarders: [],
    source_readiness: readiness({ source: "snkrdunk" }),
    platforms: [{ source: "snkrdunk", status, method: "crawl", message: "Offline test." }] };
}
function exact(id, price) {
  return listing(id, {
    source: "snkrdunk", offer_id: "snkrdunk:" + id,
    url: "https://snkrdunk.com/apparels/101/used/" + id,
    price_minor: price, title: "PRIVATE_TITLE",
  });
}
function review(research, extra = {}) {
  return privateDecisionReview({ card, research, requestedSources: ["snkrdunk"], clock, grade: "10",
    budgetMinor: 10000, currency: "JPY", destination: "HK", ...extra });
}
const shopify = () => normalizeCatalog({ products: [product()] }, card, { now: clock });

test("qualified private asks reuse the fixture comparison policy while Shopify stays in review", () => {
  const first = primary([exact("1", 9000), exact("2", 9500)]);
  const merchant = shopify();
  validateCommerceResponse("research", first);
  validateCommerceResponse("research", merchant);
  const result = review(mergeResearch(first, merchant, card.card_id), { requestedSources: ["snkrdunk", "shopify"] });
  assert.equal(result.state, "compare");
  assert.equal(result.target.id, card.card_id);
  assert.equal(result.constraints.budgetMinor, 10000);
  assert.deepEqual(result.comparison.exact.map(offer => [offer.source, offer.price.minor, offer.budget, offer.selectable]), [
    ["snkrdunk", 9000, "within_budget", false], ["snkrdunk", 9500, "within_budget", false],
  ]);
  assert.equal(result.comparison.needsReview, 1);
  assert.equal(result.recommendations[0].offerId, "snkrdunk:1");
  assert.equal(result.shipping.components.total.minor, null);
  assert.equal(result.execution.status, "disabled");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TITLE|https:\/\/|synthetic:seller|seller-1/);
  assert.equal(valid(resultSchemas.proposal, result), false, "External API and MCP schema reject private evidence");
});

test("released and unauthorized rows cannot remain in the private review", () => {
  const merchant = shopify();
  const request = { requestedSources: ["snkrdunk", "shopify"] };
  assert.equal(review(mergeResearch(primary(), merchant, card.card_id), request).comparison.needsReview, 1);
  assert.equal(review(primary(), request).comparison.needsReview, 0);
  assert.equal(review(primary(), request).state, "partial", "A released lane is incomplete, even when another read completed");
  const expired = review(merchant, { ...request, clock: clock + 60000 });
  assert.equal(expired.comparison.needsReview, 0);
  assert.equal(expired.state, "partial");
  const revoked = primary([exact("1", 9000)]);
  revoked.source_readiness = readiness({ source: "snkrdunk", enabled: false, blocker: "source_revoked" });
  assert.equal(review(revoked).comparison.exact.length, 0);
  assert.equal(review(revoked).state, "partial");
  const missingReadiness = primary([exact("1", 9000)]);
  delete missingReadiness.source_readiness;
  assert.equal(review(missingReadiness).comparison.exact.length, 0);
  assert.equal(review(missingReadiness).state, "partial");
  const fake = { ...primary([exact("1", 9000)]), mode: "synthetic_fixture" };
  assert.equal(review(fake).comparison.exact.length, 0);
});

test("strict printing and observation checks preserve incomplete, empty and excluded states", () => {
  assert.equal(review(primary(), { card: { ...card, card_id: "ja:SV4A:349/190:normal" } }), null);
  assert.equal(review({ ...primary(), card_id: "en:SV4A:349/190:holo" }).state, "awaiting_check");
  assert.equal(review(primary([], "no_results")).state, "no_supply");
  assert.equal(review(primary([], "unavailable")).state, "partial");
  const candidate = exact("1", 9000);
  delete candidate.identity_evidence;
  candidate.identity_status = "unverified_candidate";
  const unqualified = review(primary([candidate]));
  assert.equal(unqualified.state, "review_required");
  assert.equal(unqualified.comparison.needsReview, 1);
  assert.equal(review(primary([exact("1", 9000)]), { clock: clock + 60000 }).comparison.exact.length, 0);
  assert.equal(review(primary([exact("1", 9000)]), { grade: "9" }).comparison.excluded, 1);
  const wrongSource = { ...primary([listing("unauthorized")]), source_readiness: readiness(),
    platforms: [{ source: "mercari", status: "researched", method: "crawl", message: "Offline test." }] };
  assert.equal(review(wrongSource, { requestedSources: ["snkrdunk", "mercari"] }).comparison.exact.length, 0);
  const overspent = review(primary([exact("1", 11000), exact("2", 12000)]));
  assert.equal(overspent.comparison.exact[0].budget, "over_budget");
  assert.deepEqual(overspent.recommendations, []);
});

test("an exact catalog handle cannot combine conflicting structured editions", () => {
  const standard = exact("1", 9000);
  const unlimited = exact("2", 9500);
  unlimited.identity_evidence.target.edition = "unlimited";
  unlimited.identity_evidence.claims.edition = "unlimited";
  const result = review(primary([standard, unlimited]));
  assert.equal(result.comparison.exact.length, 2);
  assert.notEqual(result.comparison.exact[0].group, result.comparison.exact[1].group);
  assert.deepEqual(result.recommendations, []);
});

test("equal grades do not make different reported slab conditions comparable", () => {
  const scratched = { ...exact("1", 9000), seller_condition: "PSA10 · scratched case" };
  const undamaged = { ...exact("2", 9500), seller_condition: "PSA10 · no slab damage reported" };
  const research = primary([scratched, undamaged]);
  validateCommerceResponse("research", research);
  const result = review(research);
  assert.equal(result.comparison.exact.length, 2);
  assert.notEqual(result.comparison.exact[0].group, result.comparison.exact[1].group);
  assert.deepEqual(result.recommendations, []);
});
