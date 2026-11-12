"use strict";

const { PROJECT, SERVICE, STATE_BUCKET } = require("../../src/lib/pokemon/betaScope.cjs");
const { QUEUE_BUCKET } = require("../../src/lib/pokemon/ebaySearchConfig.cjs");
const { manifestForPaths } = require("../../src/lib/pokemon/legacyOwnerHold.cjs");
const { DATABASE } = require("../../src/lib/pokemon/ebayDeletionRuntime.cjs");
const hold = manifestForPaths([
  `beta-v1/owners/${"a".repeat(64)}/bookmarks/00000000-0000-4000-8000-000000000001.json`,
], 1);

function permanentSearchEnv() {
  return {
    POT_EBAY_SEARCH_ENABLED: "true",
    POT_EBAY_SEARCH_API_LIMIT_PER_MINUTE: "10",
    POT_EBAY_SEARCH_API_LIMIT_PER_DAY: "30",
    POT_EBAY_SEARCH_CLIENT_ID: "synthetic-regular-client-id",
    POT_EBAY_SEARCH_CLIENT_SECRET: "synthetic-regular-client-secret",
    POT_EBAY_INVITE_OFFERS_ENABLED: undefined,
    POT_EBAY_INVITE_OFFERS_READ_UNTIL: undefined,
    POT_EBAY_INVITE_OFFERS_REQUEST_BUDGET: undefined,
    POKEMON_CREATOR_BETA_MODE: "true",
    POKEMON_CREATOR_STATE_MAINTENANCE: "false",
    POKEMON_CREATOR_STATE_BUCKET: STATE_BUCKET,
    POKEMON_CREATOR_STATE_NAMESPACE: "beta-v1",
    POKEMON_COMMERCE_EBAY_BROWSE_ENABLED: "false",
    EBAY_PRODUCTION_APPROVED: "true",
    EBAY_DISPLAY_APPROVED: "true",
    EBAY_SOURCE_ACCESS_APPROVAL: "synthetic-regular-review",
    EBAY_DELETION_STATE_GUARD_ENABLED: "true",
    EBAY_DELETION_QUEUE_BUCKET: QUEUE_BUCKET,
    EBAY_DELETION_AUTHORITY_DRIVER: "firestore",
    EBAY_DELETION_FIRESTORE_DATABASE: DATABASE,
    EBAY_DELETION_HASH_KEY: "synthetic-hash-key-for-permanent-search-only",
    EBAY_DELETION_LEGACY_HOLD_MANIFEST: hold.json,
    EBAY_DELETION_LEGACY_HOLD_SHA256: hold.sha256,
    K_SERVICE: SERVICE,
    GOOGLE_CLOUD_PROJECT: PROJECT,
  };
}

module.exports = { permanentSearchEnv };
