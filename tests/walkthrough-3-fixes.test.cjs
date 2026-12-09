"use strict";
// Walkthrough 3 (2026-12-09) fixes that need a SNKRDUNK listing as the backend emits it.
const test = require("node:test"), assert = require("node:assert/strict");
const {cardHubOffers} = require("../src/lib/pokemon/cardHubOffers.cjs");
const {cardId, clock, listing} = require("./comparisonQualitySamples.cjs");

// A SNKRDUNK copy with no structured listing identity, on a product page that names the catalog's set and number.
function snkrOnProductPage(status = "coordinates_match") {
  const url = "https://snkrdunk.com/apparels/123/used/456", o = listing("456", {source: "snkrdunk", native_id: "456", url});
  const [language, set_code, collector_number, finish] = cardId.split(":");
  const fields = ["language", "set_code", "collector_number", "finish", "edition"];
  o.identity_status = "unverified_candidate";
  o.identity_evidence = {status: "candidate", target_card_id: cardId, target: {language, set_code, collector_number, finish, edition: "standard", evidence_ref: "fixture:server-catalog"},
    claims: Object.fromEntries(fields.map(f => [f, null])), matched_fields: [], missing_fields: fields, conflicting_fields: [],
    listing_url: null, evidence_ref: null, observed_at: o.observed_at, basis: "unavailable", authenticity_verified: false};
  o.platform_product_reference = {schema: "pokemon.platform-product-reference.v1", source: "snkrdunk", source_product_id: "123", listing_url: url,
    observed_at: o.observed_at, evidence_ref: "synthetic:pp", basis: "path_bound_product_fields", status: "reported", set_code, collector_number,
    catalog_match_verified: false, physical_copy_verified: false};
  o.catalog_coordinate_match = {schema: "pokemon.catalog-coordinate-match.v1", target_card_id: cardId, source_product_id: "123",
    status, matched_fields: status === "coordinates_match" ? ["set_code", "collector_number"] : [], conflicting_fields: [],
    missing_fields: status === "coordinates_match" ? ["language", "finish", "edition"] : fields,
    source_evidence_ref: "synthetic:pp", catalog_evidence_ref: "fixture:server-catalog", printing_verified: false, physical_copy_verified: false};
  return o;
}

test("a SNKRDUNK copy whose product page names the set and number says so, and still asks for the rest", () => {
  const list = cardHubOffers([snkrOnProductPage()], {cardId, clock, requestedPsaGrade: "10"});
  assert.equal(list.exact.length, 0, "a product page is not proof of the copy: still needs a check");
  assert.equal(list.check[0].match.text, "Set and number match SNKRDUNK’s product page · check the language, finish and edition");
  // Without a coordinate match the row asks for every field, as before.
  const bare = snkrOnProductPage(); delete bare.platform_product_reference; delete bare.catalog_coordinate_match;
  const none = cardHubOffers([bare], {cardId, clock, requestedPsaGrade: "10"});
  assert.equal(none.check[0].match.text, "Check the language, set, number, finish and edition");
});

module.exports = {snkrOnProductPage};
