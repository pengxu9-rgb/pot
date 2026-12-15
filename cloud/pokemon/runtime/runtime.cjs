"use strict";
const http = require("node:http"),
  path = require("node:path");
const { spawn } = require("node:child_process");
const { Readable } = require("node:stream");
const {
  stateConfiguration,
} = require("../creator/src/lib/pokemon/googleState.cjs");
const { staticAssetAllowed } = require("./asset-path.cjs");
const { failProxyResponse } = require("./proxy-response.cjs");
const { apiPattern, quotaExempt, SHOPIFY_CHOICE, SHOPIFY_CHOICE_BODY_LIMIT } = require("./api-path.cjs");
const { pagePathAllowed } = require("./page-path.cjs");
const {
  APP_HOST: startupCandidateHost, UAT_APP_HOST, candidateBodyLimit, marketCandidateEnabled, gradedCandidateEnabled, candidateWindow, candidateRequest, candidateBody, candidatePrincipal,
} = require("./shopper-candidate.cjs");
const { INVITE_OFFERS_API, INVITE_OFFERS_PAGE, inviteOffersPageMode } = require("../creator/src/lib/pokemon/ebayInviteAccess.cjs");
const { createInviteOffersHandler } = require("../creator/src/lib/pokemon/ebayInviteRoute.cjs");
const { gatewayEbaySearchSurface, regularEbaySearchPolicy, PREVIEW_APP_HOST, SURFACE_HEADER } =
  require("../creator/src/lib/pokemon/ebaySearchConfig.cjs");
const {
  configuration: liveConfiguration,
} = require("../creator/src/lib/pokemon/liveCatalog.cjs");
const root = path.resolve(__dirname, ".."),
  env = process.env,
  local = env.POKEMON_CREATOR_LOCAL_TEST === "true" && !env.K_SERVICE;
const configuration = stateConfiguration();
const { betaScope, bindPrincipalHeaders, APP_HOST } = require("../creator/src/lib/pokemon/betaScope.cjs");
const beta = betaScope(env);
const candidateUntil = candidateWindow(env, "pot-beta-app");
const orderUat = env.POT_BNS_SANDBOX_ORDERS_ENABLED === "true";
const candidateHost = orderUat ? UAT_APP_HOST : startupCandidateHost;
if (candidateUntil !== null && !beta) throw new Error("shopper_candidate_requires_private_beta");
const verifyBeta = beta ? require("./beta-entry/access.cjs").createBetaVerifier() : null;
// Pot has no sign-in: the entry derives the shopper account from its browser session cookie and sends it here. Only
// the entry's service account may invoke this service (Cloud Run IAM), so that header is trusted. A signed IAP
// assertion from the earlier entry is still accepted, so the entry can be rolled back on its own.
async function shopperPrincipal(headers) {
  const derived = headers["x-pot-entry-principal"];
  if (derived === undefined) return verifyBeta(headers["x-pot-beta-iap"]);
  if (typeof derived !== "string" || !/^[a-f0-9]{64}$/.test(derived)) throw new Error("beta_sign_in_required");
  return derived;
}
const ebayPolicy = beta ? regularEbaySearchPolicy(env) : null;
const marketCandidate = marketCandidateEnabled(env);
const gradedCandidate = gradedCandidateEnabled(env);
if (gradedCandidate && (candidateUntil === null || !ebayPolicy)) throw new Error("graded_candidate_requires_approved_search");
const betaQuota = beta ? require("../creator/src/lib/pokemon/betaQuota.cjs").createBetaQuota({
  config: configuration, ebayPolicy: ebayPolicy || undefined,
  onFailure: details => process.stderr.write(JSON.stringify({event:"pokemon_beta_quota_failure",...details})+"\n"),
}) : null;
const inviteEnv = { ...env, POKEMON_CREATOR_DEMO_ENABLED: "true", POT_EBAY_SEARCH_ENABLED: String(!!ebayPolicy) };
let inviteOffersProvider;
const inviteOffers = createInviteOffersHandler({
  env: inviteEnv,
  search: beta ? (query, options) => {
    const { createEbayInviteOffers } = require("../creator/src/lib/pokemon/ebayInviteOffers.cjs");
    inviteOffersProvider ??= createEbayInviteOffers({
      env, reserveProviderCalls: ebayPolicy ? options => betaQuota.admitEbay(options) : undefined,
    });
    return inviteOffersProvider.search(query, options);
  } : undefined,
});
if (!configuration || (!local && (!env.K_SERVICE || configuration.mock)))
  throw new Error("durable_google_state_required");
liveConfiguration(env);
require("../creator/src/lib/pokemon/catalogImageStore.cjs").configuration(env);
const port = Number(env.PORT || 8737),
  nextPort = Number(env.POKEMON_NEXT_PORT || 8081);
const origin = new URL(env.POKEMON_CREATOR_DEMO_ORIGIN || "");
if (
  origin.protocol !== "http:" ||
  origin.hostname !== "127.0.0.1" ||
  !origin.port ||
  origin.pathname !== "/" ||
  origin.search ||
  origin.hash ||
  origin.username ||
  origin.password
)
  throw new Error("invalid_proxy_origin");
const {
  cloudTestScope,
} = require("../creator/src/lib/pokemon/cloudTestScope.cjs");
if (!local && !cloudTestScope(env) && !beta)
  throw new Error("private_test_scope_required");
const ebayInvitePreviewHost = beta && env.POT_EBAY_SEARCH_ENABLED !== "true" &&
  env.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED === "true" ? PREVIEW_APP_HOST : null;
const allowedHost = (host) =>
  host === origin.host ||
  (beta && [APP_HOST,"pot-beta-app-gpx4jyrubq-uw.a.run.app"].includes(host)) ||
  (ebayInvitePreviewHost !== null && host === ebayInvitePreviewHost) ||
  (!local && !beta &&
    typeof host === "string" &&
    !/\s/.test(host) &&
    host.split(".")[0].length <= 63 &&
    /^(?:[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?---)?pokemon-creator-ui-test-[a-z0-9-]+\.(?:a\.run\.app|us-west1\.run\.app)$/.test(
      host || "",
    ));
if (
  [port, nextPort].some(
    (value) => !Number.isInteger(value) || value < 1024 || value > 65535,
  ) ||
  port === nextPort
)
  throw new Error("invalid_ports");
let stopping = false,
  server;
const creator = path.join(root, "creator"),
  nextEnv = {
    ...env,
    PORT: String(nextPort),
    HOSTNAME: "127.0.0.1",
    POKEMON_CREATOR_DEMO_ENABLED: "true",
    POKEMON_PHYSICAL_FIXTURE_ENABLED: "false",
    NEXT_TELEMETRY_DISABLED: "1",
  };
delete nextEnv.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED;
if (orderUat && candidateUntil !== null) {
  // This tagged walkthrough researches marketplace listings and Buy&Ship UAT only.
  nextEnv.POKEMON_SHOPIFY_CATALOG_ENABLED = "false";
  nextEnv.POKEMON_SHOPIFY_BUYING_ENABLED = "false";
  nextEnv.POKEMON_POKEINVEST_ENABLED = "false";
  delete nextEnv.POKEINVEST_API_KEY;
}
const legacyHoldKeys = ["EBAY_DELETION_LEGACY_HOLD_MANIFEST", "EBAY_DELETION_LEGACY_HOLD_SHA256"];
const browseKeys = beta?.readOnlyEbay ? ["POKEMON_COMMERCE_EBAY_BROWSE_ENABLED", "POKEMON_COMMERCE_EBAY_READ_UNTIL"] : [];
const sidecarEnv = { ...env };
delete sidecarEnv.POT_EBAY_INVITE_PREVIEW_HOST_ENABLED;
if (env.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED !== "true") {
  for (const key of ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_PRODUCTION_APPROVED",
    "EBAY_DISPLAY_APPROVED", "EBAY_SOURCE_ACCESS_APPROVAL"]) delete sidecarEnv[key];
}
for (const key of Object.keys(sidecarEnv))
  if (key.startsWith("POT_EBAY_INVITE_OFFERS_") || key.startsWith("POT_EBAY_SEARCH_")) delete sidecarEnv[key];
// Only Next reads PokeInvest; the Python sidecar never receives its key.
delete sidecarEnv.POKEINVEST_API_KEY;
const commerce = candidateUntil === null || orderUat || marketCandidate ? require("./commerce-sidecar.cjs").start(root, sidecarEnv) : null;
if (commerce) Object.assign(nextEnv, commerce.env);
else if (candidateUntil === null && beta?.readOnlyEbay) {
  nextEnv.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED = "false";
  nextEnv.POKEMON_COMMERCE_MANAGED_SIDECAR = "false";
}
// The parent handles invite Browse. Next uses the sidecar's loopback token
// for its existing provider paths and never receives provider credentials.
for (const key of ["POT_BNS_INVITED_HK_FIXTURES", "POT_BNS_TEST_RECIPIENT_OWNER", "POT_BNS_TEST_RECIPIENT_EMAIL", "POT_BNS_TEST_PHONE_US", "POT_BNS_TEST_PHONE_HK", "POT_BNS_REVIEW_SIGNING_KEY", "PSA_API_TOKEN", "BNS_PARTNER_BASE_URL", "BNS_PARTNER_CLIENT_ID", "BNS_PARTNER_CLIENT_SECRET", "BNS_EGRESS_RELAY_URL", "POKEMON_COMMERCE_QUOTE_DB"])
  delete nextEnv[key];
for (const key of Object.keys(nextEnv))
  if (/^(?:EBAY_|POKEMON_COMMERCE_EBAY_)/.test(key)&&
    !['EBAY_DELETION_STATE_GUARD_ENABLED','EBAY_DELETION_HASH_KEY','EBAY_DELETION_QUEUE_BUCKET','EBAY_DELETION_AUTHORITY_BUCKET','EBAY_DELETION_AUTHORITY_DRIVER','EBAY_DELETION_FIRESTORE_DATABASE',...legacyHoldKeys,...browseKeys].includes(key)) delete nextEnv[key];
// The invite page requires an explicit legacy Browse opt-out, just like its
// parent API. A sidecar fallback must not turn an ineligible setup into one.
for (const key of Object.keys(nextEnv))
  if (key.startsWith("POT_EBAY_SEARCH_")) delete nextEnv[key];
nextEnv.POT_EBAY_SEARCH_ENABLED = String(!!ebayPolicy);
if (beta && (env.POT_EBAY_INVITE_OFFERS_ENABLED === "true" || ebayPolicy)) {
  if (env.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED === "false")
    nextEnv.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED = "false";
  else delete nextEnv.POT_EBAY_INVITE_OFFERS_ENABLED;
}
const child = spawn(
  process.execPath,
  env.POKEMON_NEXT_STANDALONE === "true"
    ? [path.join(creator, local ? ".next/standalone/server.js" : "server.js")]
    : [
        path.join(creator, "node_modules/next/dist/bin/next"),
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        String(nextPort),
      ],
  { cwd: creator, env: nextEnv, stdio: ["ignore", "inherit", "inherit"] },
);
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  server?.close();
  child.kill("SIGTERM");
  commerce?.child.kill("SIGTERM");
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    process.exit(code);
  }, 1500);
  timer.unref();
  child.once("exit", () => process.exit(code));
}
child.once("error", () => stop(1));
child.once("exit", () => {
  if (!stopping) process.exit(1);
});
commerce?.child.once("error", () => stop(1));
commerce?.child.once("exit", () => { if (!stopping) stop(1); });
async function ready() {
  if (commerce && !(await commerce.ready())) return false;
  return new Promise((resolve) => {
    const req = http.get(
      "http://127.0.0.1:" + nextPort + "/creator/pokemon-collector",
      { headers: { Host: origin.host } },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.setTimeout(1000, () => req.destroy());
    req.on("error", () => resolve(false));
  });
}
function route(req) {
  let url;
  try {
    url = new URL(req.url, "http://127.0.0.1");
  } catch {
    return false;
  }
  if (!allowedHost(req.headers.host)) return false;
  const pathname = url.pathname;
  if ((pathname === INVITE_OFFERS_PAGE || pathname === INVITE_OFFERS_API) && req.url !== pathname) return false;
  if (apiPattern.test(pathname))
    return (
      req.method === "POST" &&
      !url.search &&
      req.headers.origin === origin.origin &&
      req.headers["x-collector-intent"] === "decision" &&
      /^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")
    );
  if (
    req.method === "GET" &&
    pathname === "/api/creator-agent/pokemon-collector/media"
  )
    return true;
  return (
    req.method === "GET" &&
    (pagePathAllowed(pathname) ||
      staticAssetAllowed(pathname) ||
      /^\/pivota-brand\/[a-zA-Z0-9/_.-]+$/.test(pathname))
  );
}
// body: the request's bytes, already read by the gateway (a shopify-choice call, to tell a saved-choice read apart);
// they go upstream as they are.
function proxy(req, res, searchSurface, candidate, body) {
  const headers = candidate?.headers ?? { ...req.headers, host: origin.host };
  if (!candidate && body) {
    delete headers["transfer-encoding"];
    headers["content-length"] = String(body.length);
  }
  for (const key of Object.keys(headers))
    if (
      key === "authorization" ||
      key.startsWith("x-forwarded-") ||
      key === "forwarded" || key === SURFACE_HEADER
    )
      delete headers[key];
  if (searchSurface) headers[SURFACE_HEADER] = searchSurface;
  const upstream = http.request({
    hostname: "127.0.0.1",
    port: nextPort,
    path: candidate?.path ?? req.url,
    method: req.method,
    headers,
  });
  let settled = false,
    bytes = 0;
  const finish = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
  };
  const abort = () => {
    if (settled) return;
    finish();
    upstream.destroy();
    failProxyResponse(res);
  };
  const research = req.url === "/api/creator-agent/pokemon-collector/commerce/research";
  const maxTimeout = research ? 55000 : 42000;
  const timeout = candidate ? Math.max(1, Math.min(maxTimeout, candidateUntil - Date.now())) : maxTimeout;
  const timer = setTimeout(abort, timeout);
  if (!candidate && !body) req.on("data", (part) => {
    bytes += part.length;
    if (bytes > 262144) {
      upstream.destroy();
      if (!res.headersSent) res.writeHead(413);
      res.end();
      finish();
    }
  });
  req.on("aborted", abort);
  res.on("close", () => {
    if (!res.writableEnded) abort();
    else finish();
  });
  upstream.on("error", () => {
    if (!settled) abort();
  });
  upstream.on("response", (response) => {
    if (settled) {
      response.destroy();
      return;
    }
    if (candidate) {
      if (Date.now() >= candidateUntil) { response.destroy(); abort(); return; }
      const output = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
      for (const key of ["content-type", "content-encoding", "content-length"]) {
        if (response.headers[key] !== undefined) output[key] = response.headers[key];
      }
      res.writeHead(response.statusCode, output);
    } else res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
    response.on("end", finish);
    response.on("error", abort);
  });
  if (candidate) upstream.end(candidate.body);
  else if (body) upstream.end(body);
  else req.pipe(upstream);
}
// A shopify-choice body, read whole so the gateway can tell a saved-choice read apart (api-path.cjs). Over the app
// route's own limit: 413, as the route would answer. null: the gateway has answered, or the caller has gone.
// A refused body is read and dropped so its keep-alive connection can serve the next request; past 1 MiB the
// connection is closed instead (the entry service forwards at most 256 KB).
const REFUSED_BODY_DRAIN_LIMIT = 1048576;
function drainRefused(req) {
  if (req.complete) return;
  let dropped = 0;
  req.on("data", chunk => { if ((dropped += chunk.length) > REFUSED_BODY_DRAIN_LIMIT) req.socket?.destroy(); });
  req.resume();
}
async function readChoiceBody(req, res) {
  const chunks = [];
  let bytes = 0;
  const answer = (status, error) => {
    drainRefused(req);
    if (res.headersSent || res.destroyed) return null;
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error }));
    return null;
  };
  let tooLarge = false;
  try {
    // Leave the loop before answering: resume() inside it is a no-op while the iterator holds the stream, and the
    // unread rest of a large body would then stall this keep-alive connection.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > SHOPIFY_CHOICE_BODY_LIMIT) { tooLarge = true; break; }
      chunks.push(chunk);
    }
  } catch { return answer(400, "invalid_shopify_choice_request"); }
  if (tooLarge) return answer(413, "request_too_large");
  if (req.aborted || res.destroyed) return null;
  return Buffer.concat(chunks);
}
async function admitBetaQuota(req, res, principal) {
  const quotaStop = new AbortController();
  const disconnected = () => quotaStop.abort();
  req.once("aborted", disconnected);
  res.once("close", disconnected);
  try {
    await betaQuota.admit(principal, { signal: quotaStop.signal });
    return !req.aborted && !res.destroyed;
  } catch (error) {
    if (req.aborted || res.destroyed) return false;
    const limited = error.code === "beta_usage_limit";
    res.writeHead(limited ? 429 : 503, { "Content-Type": "application/json", "Cache-Control": "no-store",
      "Retry-After": String(Number.isInteger(error.retryAfter) ? Math.max(1, error.retryAfter) : 60) });
    res.end(JSON.stringify({ error: limited ? "beta_usage_limit" : "beta_limit_unavailable" }));
    return false;
  } finally {
    req.removeListener("aborted", disconnected);
    res.removeListener("close", disconnected);
  }
}
async function serveCandidate(req, res) {
  const deny = (status) => {
    drainRefused(req);
    if (!res.destroyed) { res.writeHead(status, { "Cache-Control": "private, no-store" }); res.end(); }
  };
  if (!candidateRequest(req, candidateHost, candidateUntil, Date.now(), gradedCandidate, marketCandidate)) return deny(404);
  // The loopback server trusts only these gateway-created headers. In particular,
  // inbound identity, cookies and Next routing headers never reach the application.
  const headers = { host: origin.host, "accept-encoding": "identity" };
  let verified;
  try {
    verified = await shopperPrincipal(req.headers);
    bindPrincipalHeaders(headers, candidatePrincipal(verified, env.K_REVISION));
  } catch { return deny(401); }
  const search = gradedCandidate && req.method === "POST" && req.url === INVITE_OFFERS_API;
  const shopper = gradedCandidate && req.method === "GET" && (req.url === "/" || req.url === "/creator/pokemon-collector/shopper");
  if ((search || shopper) && req.headers[SURFACE_HEADER] !== "candidate-graded") return deny(404);
  let body;
  if (req.method === "POST") {
    if (req.headers.origin !== origin.origin || req.headers["x-collector-intent"] !== "decision" ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return deny(403);
    const chunks = [];
    const limit = candidateBodyLimit(req.method, req.url, orderUat, gradedCandidate, marketCandidate);
    let bytes = 0;
    let tooLarge = false;
    try {
      // As in readChoiceBody: deny only after the iterator lets go, so resume() drains the rest of the body.
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > limit) { tooLarge = true; break; }
        chunks.push(chunk);
      }
    } catch { return deny(400); }
    if (tooLarge) return deny(413);
    const received = Buffer.concat(chunks);
    if (!candidateBody(received, req.url, orderUat, gradedCandidate, marketCandidate)) return deny(400);
    body = (orderUat || gradedCandidate) ? received : Buffer.from("{}");
    if ((orderUat || gradedCandidate && !search) && !quotaExempt(req.method, req.url, body) &&
        !await admitBetaQuota(req, res, gradedCandidate ? verified : headers["x-pot-beta-principal"])) return;
    Object.assign(headers, {
      origin: origin.origin, "x-collector-intent": "decision",
      "content-type": "application/json", "content-length": String(body.length),
    });
  }
  if (!candidateRequest(req, candidateHost, candidateUntil, Date.now(), gradedCandidate, marketCandidate)) return deny(404);
  const path = req.url === "/" ? "/creator/pokemon-collector/shopper" : req.url;
  if (search) {
    // The approved provider reserves against the signed-in account across all revisions.
    // Search results never touch the candidate's isolated conversation state.
    bindPrincipalHeaders(headers, verified);
    headers[SURFACE_HEADER] = "candidate-graded";
    return sendInviteOffers(req, res, "candidate-graded", { headers, body });
  }
  proxy(req, res, shopper ? "candidate-graded" : null, { headers, path, body });
}
function inviteHeaders(req, searchSurface) {
  const headers = new Headers(req.headers);
  headers.set("host", origin.host);
  headers.delete(SURFACE_HEADER);
  if (searchSurface) headers.set(SURFACE_HEADER, searchSurface);
  return headers;
}
async function sendInviteOffers(req, res, searchSurface, candidate) {
  const stopped = new AbortController();
  const disconnect = () => stopped.abort();
  const timer = candidate ? setTimeout(disconnect, Math.max(1, candidateUntil - Date.now())) : null;
  req.once("aborted", disconnect);
  res.once("close", disconnect);
  try {
    const request = new Request(origin.origin + INVITE_OFFERS_API, {
      method: "POST", headers: candidate?.headers ?? inviteHeaders(req, searchSurface), body: candidate?.body ?? Readable.toWeb(req), duplex: "half", signal: stopped.signal,
    });
    const response = await inviteOffers(request);
    const body = await response.text();
    if (res.destroyed) return;
    if (stopped.signal.aborted || (candidate && Date.now() >= candidateUntil)) {
      res.writeHead(503, {"Cache-Control":"private, no-store"}); res.end(); return;
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(body);
  } catch {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(503, {"Content-Type":"application/json","Cache-Control":"private, no-store"});
    res.end(JSON.stringify({error:"ebay_invite_offers_unavailable"}));
  } finally {
    if (timer) clearTimeout(timer);
    req.removeListener("aborted", disconnect);
    res.removeListener("close", disconnect);
  }
}
(async () => {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline && !stopping) {
    if (await ready()) {
      server = http.createServer(async (req, res) => {
        if (candidateUntil !== null) {
          await serveCandidate(req, res);
          return;
        }
        let searchSurface = null;
        if (!allowedHost(req.headers.host)) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (beta) {
          try {
            const principal=await shopperPrincipal(req.headers);
            bindPrincipalHeaders(req.headers,principal);
            searchSurface = gatewayEbaySearchSurface(req.headers, env, ebayPolicy);
          } catch {
            res.writeHead(401,{"Content-Type":"application/json","Cache-Control":"no-store"});
            res.end(JSON.stringify({error:"beta_sign_in_required"}));return;
          }
        }
        const invitedOrderSurface = beta?.invitedSandboxOrders && req.headers.host === APP_HOST &&
          req.headers["x-pot-invited-order-surface"] === "regular";
        if (!invitedOrderSurface) delete req.headers["x-pot-invited-order-surface"];
        if (req.url === "/health" && req.method === "GET") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          });
          res.end(JSON.stringify({ ok: true, catalog_mode: "remote_only" }));
          return;
        }
        if ((req.url === "/" || (beta && req.url === "/creator/pokemon-collector")) && req.method === "GET") {
          res.writeHead(302, {
            Location: env.POKEMON_MOBILE_UI === "true" ? "/creator/pokemon-collector/shopper" : "/creator/pokemon-collector",
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }
        if (!route(req)) {
          res.writeHead(404, { "Cache-Control": "no-store" });
          res.end();
          return;
        }
        if (req.url === INVITE_OFFERS_API || req.url === INVITE_OFFERS_PAGE) {
          if (!inviteOffersPageMode(inviteHeaders(req, searchSurface), inviteEnv)) {
            res.writeHead(404, { "Cache-Control": "no-store" });
            res.end();
            return;
          }
        }
        let choiceBody;
        if(beta&&req.method==="POST"&&!(req.url===INVITE_OFFERS_API&&searchSurface==="regular")){
          if(req.url==="/api/creator-agent/pokemon-collector/shopify-choice"&&!beta.shopifyBuying){
            res.writeHead(403,{"Content-Type":"application/json","Cache-Control":"no-store"});
            res.end(JSON.stringify({error:"shopify_buying_disabled"}));return;
          }
          if(req.url.startsWith("/api/creator-agent/pokemon-collector/commerce/")&&
            !(beta.readOnlyCrawl&&["/api/creator-agent/pokemon-collector/commerce/research","/api/creator-agent/pokemon-collector/commerce/read-certificate","/api/creator-agent/pokemon-collector/commerce/reference"].includes(req.url))&&
            !((beta.manualMercariHandoff||beta.bnsSandboxPreview)&&commerce&&["/api/creator-agent/pokemon-collector/commerce/select","/api/creator-agent/pokemon-collector/commerce/handoff"].includes(req.url))&&
            !(invitedOrderSurface&&beta.bnsSandboxPreview&&commerce&&["/api/creator-agent/pokemon-collector/commerce/quote-preview","/api/creator-agent/pokemon-collector/commerce/sandbox-order","/api/creator-agent/pokemon-collector/commerce/sandbox-order-status"].includes(req.url))&&
            !(beta.readOnlyEbay&&commerce&&Date.parse(env.POKEMON_COMMERCE_EBAY_READ_UNTIL)>Date.now()&&
              req.url==="/api/creator-agent/pokemon-collector/commerce/research")){
            res.writeHead(503,{"Content-Type":"application/json","Cache-Control":"no-store"});
            res.end(JSON.stringify({error:"browsing_beta_only"}));return;
          }
          if(req.url===SHOPIFY_CHOICE){
            choiceBody=await readChoiceBody(req,res);
            if(!choiceBody)return;
          }
          if(!quotaExempt(req.method,req.url,choiceBody)){
          if(!await admitBetaQuota(req,res,req.headers["x-pot-beta-principal"]))return;
          }
        }
        if (req.method === "POST" && req.url === INVITE_OFFERS_API) {
          await sendInviteOffers(req, res, searchSurface);
          return;
        }
        proxy(req, res, searchSurface, undefined, choiceBody);
      });
      server.headersTimeout = 10000;
      server.requestTimeout = 57000;
      server.listen(port, local ? "127.0.0.1" : "0.0.0.0", () =>
        process.stdout.write("pokemon_remote_ui_ready\n"),
      );
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  stop(1);
})();
process.on("SIGTERM", () => stop());
process.on("SIGINT", () => stop());
