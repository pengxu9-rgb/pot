"use strict";

const { createHash } = require("node:crypto");
const { staticAssetAllowed } = require("./asset-path.cjs");

const ENTRY_HOST = "shopper-candidate---pot-beta-388293626878.us-west1.run.app";
const APP_HOST = "shopper-candidate---pot-beta-app-388293626878.us-west1.run.app";
const MAX_WINDOW_MS = 2 * 60 * 60 * 1000;
const STARTUP_PATHS = new Set(["bootstrap", "bookmark-list", "chat-list"].map(
  name => "/api/creator-agent/pokemon-collector/" + name,
));

function candidateWindow(env, expectedService, now = Date.now()) {
  const flag = env.POT_SHOPPER_CANDIDATE_ENABLED;
  const until = env.POT_SHOPPER_CANDIDATE_UNTIL;
  if ((flag === undefined || flag === "false") && until === undefined) return null;
  const expiresAt = Date.parse(until);
  if (flag !== "true" || env.GOOGLE_CLOUD_PROJECT !== "pivota-prod" ||
      !["pot-beta", "pot-beta-app"].includes(expectedService) || env.K_SERVICE !== expectedService ||
      env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED === "true" ||
      !new RegExp("^" + expectedService + "-shopprev-[0-9a-f]{12}$").test(env.K_REVISION || "") ||
      !Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== until ||
      expiresAt <= now || expiresAt - now > MAX_WINDOW_MS) {
    throw new Error("invalid_shopper_candidate_configuration");
  }
  return expiresAt;
}

function candidateRequest(req, expectedHost, expiresAt, now = Date.now()) {
  if ((expectedHost !== ENTRY_HOST && expectedHost !== APP_HOST) ||
      !Number.isFinite(expiresAt) || now >= expiresAt || req.headers.host !== expectedHost ||
      req.headers["content-encoding"] !== undefined) return false;
  const length = req.headers["content-length"];
  if (req.method === "GET") {
    if ((length !== undefined && length !== "0") || req.headers["transfer-encoding"] !== undefined) return false;
    return req.url === "/" || req.url === "/creator/pokemon-collector/shopper" ||
      (staticAssetAllowed(req.url) && !req.url.includes("%") &&
       /\.(?:js|css|woff2?|ttf)$/.test(req.url));
  }
  if (req.method !== "POST" || !STARTUP_PATHS.has(req.url)) return false;
  return length === undefined || (/^\d{1,2}$/.test(length) && Number(length) <= 32);
}

function candidateBody(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length <= 32 &&
    /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/.test(bytes.toString("utf8"));
}

function candidatePrincipal(principal, revision) {
  if (typeof principal !== "string" || !/^[a-f0-9]{64}$/.test(principal) ||
      typeof revision !== "string" || !/^pot-beta-app-shopprev-[a-f0-9]{12}$/.test(revision)) {
    throw new Error("invalid_shopper_candidate_session");
  }
  return createHash("sha256").update(["pot/shopper-candidate/session/v1", revision, principal].join("\0")).digest("hex");
}

module.exports = { ENTRY_HOST, APP_HOST, candidateWindow, candidateRequest, candidateBody, candidatePrincipal };
