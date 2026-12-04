"use strict";

const { APP_HOST, PROJECT, SERVICE } = require("./betaScope.cjs");
const { hasRuntimeDeletionConfiguration } = require("./ebayDeletionRuntime.cjs");
const { parseLegacyOwnerHold } = require("./legacyOwnerHold.cjs");

const SURFACE_HEADER = "x-pot-ebay-search-surface";
const PREVIEW_APP_HOST = "ebay-invite-preview---" + APP_HOST;
const QUEUE_BUCKET = "pivota-prod-pot-ebay-deletion-388293626878";
// One search shows at most this many listings. Every listing shown needs its own detail call (the search summary
// does not carry the seller identity the deletion check needs), so a search costs one token call, one search call
// and one detail call per listing. Both numbers move together.
const LISTINGS_PER_SEARCH = 10;
const PROVIDER_CALLS_PER_SEARCH = 2 + LISTINGS_PER_SEARCH;
const enabled = env => env.POT_EBAY_SEARCH_ENABLED === "true";
const off = value => value === undefined || value === "false";
const bounded = (value, max) => typeof value === "string" && value.length > 0 &&
  value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);

function approvedOAuth(env, clientId = env.EBAY_CLIENT_ID, clientSecret = env.EBAY_CLIENT_SECRET) {
  return env.EBAY_PRODUCTION_APPROVED === "true" && env.EBAY_DISPLAY_APPROVED === "true" &&
    /^[A-Za-z0-9._:-]{3,128}$/.test(env.EBAY_SOURCE_ACCESS_APPROVAL || "") &&
    bounded(clientId, 512) && !clientId.includes(":") && bounded(clientSecret, 2048);
}

function searchPageSize(env) {
  const setting = env.POT_EBAY_SEARCH_LISTINGS_PER_SEARCH;
  if (setting === undefined) return LISTINGS_PER_SEARCH;
  return typeof setting === "string" && setting === setting.trim() && /^(?:[1-9]|10)$/.test(setting) ? Number(setting) : null;
}

function callsPerPage(pageSize) { return 2 + pageSize; }

function quotaLimit(value, minimum) {
  if (!/^[1-9][0-9]{0,5}$/.test(value || "")) return null;
  const count = Number(value);
  return count >= minimum ? count : null;
}

function regularEbaySearchPolicy(env = process.env) {
  if (!enabled(env) || !off(env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED) ||
      !off(env.POT_EBAY_INVITE_OFFERS_ENABLED) || env.POT_EBAY_INVITE_OFFERS_MODE !== undefined ||
      env.K_SERVICE !== SERVICE || env.GOOGLE_CLOUD_PROJECT !== PROJECT ||
      env.POKEMON_CREATOR_BETA_MODE !== "true" || env.POKEMON_CREATOR_STATE_MAINTENANCE !== "false" ||
      env.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED !== "false" ||
      env.EBAY_DELETION_STATE_GUARD_ENABLED !== "true" || env.EBAY_DELETION_QUEUE_BUCKET !== QUEUE_BUCKET ||
      !hasRuntimeDeletionConfiguration(env) ||
      !env.POT_EBAY_SEARCH_CLIENT_ID || !env.POT_EBAY_SEARCH_CLIENT_SECRET ||
      !approvedOAuth(env, env.POT_EBAY_SEARCH_CLIENT_ID, env.POT_EBAY_SEARCH_CLIENT_SECRET)) return null;

  const pageSize = searchPageSize(env);
  if (pageSize === null) return null;
  const minimum = callsPerPage(pageSize);
  const minute = quotaLimit(env.POT_EBAY_SEARCH_API_LIMIT_PER_MINUTE, minimum);
  const day = quotaLimit(env.POT_EBAY_SEARCH_API_LIMIT_PER_DAY, minimum);
  if (minute === null || day === null || minute > day) return null;
  try {
    parseLegacyOwnerHold(env.EBAY_DELETION_LEGACY_HOLD_MANIFEST, env.EBAY_DELETION_LEGACY_HOLD_SHA256, {
      project: env.GOOGLE_CLOUD_PROJECT,
      bucket: env.POKEMON_CREATOR_STATE_BUCKET,
      namespace: env.POKEMON_CREATOR_STATE_NAMESPACE,
    });
  } catch {
    return null;
  }
  return pageSize === LISTINGS_PER_SEARCH ? {minute, day} : {minute, day, pageSize};
}

// Run only after validating the gateway's IAP assertion and before rewriting Host.
function gatewayEbaySearchSurface(headers, env, regularPolicy) {
  if (regularPolicy && headers.host === APP_HOST && headers[SURFACE_HEADER] === "regular") return "regular";
  if (!enabled(env) && env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED === "true" &&
      env.POT_EBAY_INVITE_OFFERS_ENABLED === "true" && headers.host === PREVIEW_APP_HOST) return "preview";
  return null;
}

module.exports = {
  approvedOAuth, gatewayEbaySearchSurface, regularEbaySearchPolicy, searchPageSize, callsPerPage,
  LISTINGS_PER_SEARCH, PREVIEW_APP_HOST, PROVIDER_CALLS_PER_SEARCH, QUEUE_BUCKET, SURFACE_HEADER,
};
