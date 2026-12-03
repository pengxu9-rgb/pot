"use strict";

const { previewOrigin, requestAllowed } = require("./demoGuard.cjs");
const { betaScope, principalSession, COOKIE } = require("./betaScope.cjs");
const { SURFACE_HEADER } = require("./ebaySearchConfig.cjs");

const INVITE_OFFERS_API = "/api/creator-agent/pokemon-collector/ebay-invite-offers";
const INVITE_OFFERS_PAGE = "/creator/pokemon-collector/ebay";

function inviteOffersPageMode(headers, env = process.env, now = Date.now()) {
  const origin = previewOrigin(env);
  if (!origin || headers.get("host") !== new URL(origin).host) return null;
  if (env.POT_EBAY_INVITE_OFFERS_MODE === "synthetic") {
    return env.POKEMON_CREATOR_LOCAL_TEST === "true" && !env.K_SERVICE &&
      env.POKEMON_CREATOR_BETA_MODE !== "true" && env.POT_EBAY_INVITE_OFFERS_ENABLED !== "true"
      ? "synthetic" : null;
  }
  const surface = headers.get(SURFACE_HEADER);
  const expires = Date.parse(env.POT_SHOPPER_CANDIDATE_UNTIL);
  const candidate = surface === "candidate-graded" && env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED === "true" &&
    env.POT_SHOPPER_CANDIDATE_ENABLED === "true" && env.POT_BNS_SANDBOX_ORDERS_ENABLED !== "true" &&
    /^pot-beta-app-shopprev-[a-f0-9]{12}$/.test(env.K_REVISION || "") &&
    expires > now && expires - now <= 2 * 60 * 60_000;
  const regular = (candidate || surface === "regular" && env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED !== "true") && env.POT_EBAY_SEARCH_ENABLED === "true" &&
    env.POT_EBAY_INVITE_OFFERS_ENABLED !== "true" && env.EBAY_DELETION_STATE_GUARD_ENABLED === "true";
  const preview = surface === "preview" && env.POT_EBAY_SEARCH_ENABLED !== "true" &&
    env.POT_EBAY_INVITE_OFFERS_ENABLED === "true" && Date.parse(env.POT_EBAY_INVITE_OFFERS_READ_UNTIL) > now;
  if ((!regular && !preview) || env.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED !== "false" ||
      env.POKEMON_CREATOR_STATE_MAINTENANCE !== "false") return null;
  try {
    if (!betaScope(env, now)) return null;
    const accountSession = principalSession(headers.get("x-pot-beta-principal"));
    const sessions = (headers.get("cookie") || "").split(";").map(value => value.trim())
      .filter(value => value.startsWith(COOKIE + "="));
    return sessions.length === 1 && sessions[0] === COOKIE + "=" + accountSession ? "live" : null;
  } catch {
    return null;
  }
}

function inviteOffersRequestMode(request, env, now) {
  if (request.method !== "POST" || !requestAllowed(request.headers, env)) return null;
  const url = new URL(request.url);
  if (url.pathname !== INVITE_OFFERS_API || url.search) return null;
  return inviteOffersPageMode(request.headers, env, now);
}

module.exports = { INVITE_OFFERS_API, INVITE_OFFERS_PAGE, inviteOffersPageMode, inviteOffersRequestMode };
