"use strict";

const { createHash } = require("node:crypto");
const { staticAssetAllowed } = require("./asset-path.cjs");

const ENTRY_HOST = "shopper-candidate---pot-beta-388293626878.us-west1.run.app";
const APP_HOST = "shopper-candidate---pot-beta-app-388293626878.us-west1.run.app";
const UAT_ENTRY_HOST = "bns-uat---pot-beta-388293626878.us-west1.run.app";
const UAT_APP_HOST = "bns-uat---pot-beta-app-388293626878.us-west1.run.app";
const PREFIX = "/api/creator-agent/pokemon-collector/";
const GRADED_SEARCH = PREFIX + "ebay-invite-offers";
const GRADED_READ_LIMITS = new Map([
  [GRADED_SEARCH, 1024], [PREFIX + "catalog/search", 4096], [PREFIX + "catalog/card", 32768],
]);
const UAT_ACTIONS = new Set([
  "chat-create", "chat-send", "chat-get", "chat-action", "catalog/search", "catalog/card",
  "commerce/research", "commerce/select", "commerce/handoff", "commerce/sandbox-order", "commerce/sandbox-order-status",
].map(name => PREFIX + name));
const MAX_WINDOW_MS = 2 * 60 * 60 * 1000;
const STARTUP_PATHS = new Set(["bootstrap", "bookmark-list", "chat-list"].map(
  name => "/api/creator-agent/pokemon-collector/" + name,
));

function gradedCandidateEnabled(env) {
  const value = env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED;
  if (value === undefined || value === "false") return false;
  const off = flag => flag === undefined || flag === "false";
  if (value !== "true" || env.POT_SHOPPER_CANDIDATE_ENABLED !== "true" ||
      env.POT_EBAY_SEARCH_ENABLED !== "true" || !off(env.POT_BNS_SANDBOX_ORDERS_ENABLED) ||
      !off(env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED) || !off(env.POT_EBAY_INVITE_OFFERS_ENABLED) ||
      env.POT_EBAY_INVITE_OFFERS_MODE !== undefined)
    throw new Error("invalid_shopper_candidate_configuration");
  return true;
}

function candidateWindow(env, expectedService, now = Date.now()) {
  gradedCandidateEnabled(env);
  const flag = env.POT_SHOPPER_CANDIDATE_ENABLED;
  const until = env.POT_SHOPPER_CANDIDATE_UNTIL;
  const uat = env.POT_BNS_SANDBOX_ORDERS_ENABLED === "true";
  if (!uat && (flag === undefined || flag === "false") && until === undefined) return null;
  const enabled = uat ? flag === undefined || flag === "false" : flag === "true";
  const revisionPrefix = uat ? "-bnsuat-" : "-shopprev-";
  const expiresAt = Date.parse(until);
  if (!enabled || env.GOOGLE_CLOUD_PROJECT !== "pivota-prod" ||
      !["pot-beta", "pot-beta-app"].includes(expectedService) || env.K_SERVICE !== expectedService ||
      env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED === "true" ||
      !new RegExp("^" + expectedService + revisionPrefix + "[0-9a-f]{12}$").test(env.K_REVISION || "") ||
      !Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== until ||
      expiresAt <= now || expiresAt - now > MAX_WINDOW_MS) {
    throw new Error("invalid_shopper_candidate_configuration");
  }
  return expiresAt;
}

function gradedMediaRequest(path) {
  if (path.length > 2048 || !path.startsWith(PREFIX + "media?") || path.includes("#")) return false;
  const query = new URLSearchParams(path.slice(path.indexOf("?")+1));
  const allowed = ["card_id","event_id","image_sha256","identity_sha256","rendition"];
  const keys = [...query.keys()];
  const digest = /^[a-f0-9]{64}$/;
  const cardId = query.get("card_id") || "";
  return new Set(keys).size === keys.length && keys.every(k=>allowed.includes(k)) &&
    cardId.length <= 240 && /^(?:ja|en):[^\s:|]+:[^\s:|]+:[^\s:|]+$/.test(cardId) &&
    /^(?:catalog-source-image|source-image-fact|number-reading):[a-f0-9]{64}$/.test(query.get("event_id") || "") &&
    digest.test(query.get("image_sha256") || "") &&
    (!query.has("identity_sha256") || digest.test(query.get("identity_sha256"))) &&
    (!query.has("rendition") || ["tile","detail"].includes(query.get("rendition")));
}

function candidateRequest(req, expectedHost, expiresAt, now = Date.now(), graded = false) {
  const uat = expectedHost === UAT_ENTRY_HOST || expectedHost === UAT_APP_HOST;
  if ((!uat && expectedHost !== ENTRY_HOST && expectedHost !== APP_HOST) ||
      !Number.isFinite(expiresAt) || now >= expiresAt || req.headers.host !== expectedHost ||
      req.headers["content-encoding"] !== undefined) return false;
  if (graded && uat) return false;
  const length = req.headers["content-length"];
  if (req.method === "GET") {
    if ((length !== undefined && length !== "0") || req.headers["transfer-encoding"] !== undefined) return false;
    if (graded && gradedMediaRequest(req.url)) return true;
    if (uat && (
      /^\/creator\/pokemon-collector\/shopper\?conversation=[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(req.url) ||
      (req.url.length <= 2048 && req.url.startsWith(PREFIX + "media?"))
    )) return true;
    return req.url === "/" || req.url === "/creator/pokemon-collector/shopper" ||
      (staticAssetAllowed(req.url) && !req.url.includes("%") &&
       /\.(?:js|css|woff2?|ttf)$/.test(req.url));
  }
  if (graded && req.method === "POST" && GRADED_READ_LIMITS.has(req.url))
    return length === undefined || (/^\d{1,5}$/.test(length) && Number(length) <= GRADED_READ_LIMITS.get(req.url));
  if (uat && req.method === "POST" && UAT_ACTIONS.has(req.url)) {
    return length === undefined || (/^\d{1,5}$/.test(length) && Number(length) <= 32768);
  }
  if (req.method !== "POST" || !STARTUP_PATHS.has(req.url)) return false;
  return length === undefined || (/^\d{1,2}$/.test(length) && Number(length) <= 32);
}

function candidateBodyLimit(method, path, uat, graded = false) {
  if (method !== "POST") return 0;
  if (graded && !uat && GRADED_READ_LIMITS.has(path)) return GRADED_READ_LIMITS.get(path);
  return uat && UAT_ACTIONS.has(path) ? 32768 : 32;
}

function candidateBody(bytes, path, uat, graded = false) {
  if (graded && !uat && GRADED_READ_LIMITS.has(path)) {
    if (!Buffer.isBuffer(bytes) || bytes.length > GRADED_READ_LIMITS.get(path)) return false;
    try {
      const data = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
      if (!data || typeof data !== "object" || Array.isArray(data)) return false;
      // The adapter validates every facet and amount before running the inventory search.
      // This surface only routes scoped requests; the existing general search stays separate.
      if (path === GRADED_SEARCH) return typeof data.query === "string" &&
        data.filters !== null && typeof data.filters === "object" && !Array.isArray(data.filters) &&
        Object.keys(data.filters).length > 0 && Object.keys(data).every(k=>["query","filters","offset"].includes(k));
      return true;
    } catch { return false; }
  }
  if (uat && UAT_ACTIONS.has(path)) {
    if (!Buffer.isBuffer(bytes) || bytes.length > 32768) return false;
    try {
      const json = JSON.parse(bytes.toString("utf8"));
      return json !== null && typeof json === "object" && !Array.isArray(json);
    } catch { return false; }
  }
  return Buffer.isBuffer(bytes) && bytes.length <= 32 &&
    /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/.test(bytes.toString("utf8"));
}

function candidatePrincipal(principal, revision) {
  if (typeof principal !== "string" || !/^[a-f0-9]{64}$/.test(principal) ||
      typeof revision !== "string" || !/^pot-beta-app-(?:shopprev|bnsuat)-[a-f0-9]{12}$/.test(revision)) {
    throw new Error("invalid_shopper_candidate_session");
  }
  return createHash("sha256").update(["pot/shopper-candidate/session/v1", revision, principal].join("\0")).digest("hex");
}

module.exports = { ENTRY_HOST, APP_HOST, UAT_ENTRY_HOST, UAT_APP_HOST, gradedCandidateEnabled, candidateBodyLimit, candidateWindow, candidateRequest, candidateBody, candidatePrincipal };
