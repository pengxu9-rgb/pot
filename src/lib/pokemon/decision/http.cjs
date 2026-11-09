"use strict";

const { createHash, timingSafeEqual, randomUUID } = require("node:crypto");
const { requestAllowed } = require("../demoGuard.cjs");
const { config, tenants } = require("./config.cjs");
const { tools, resultSchemas, valid, uuid, error } = require("./contract.cjs");
const { openStore } = require("./store.cjs");
const { createDecisionService, canOperate } = require("./service.cjs");

const cookieName = "pot_decision_fixture_session";
const sessionMs = 24 * 60 * 60_000;
const protocol = "2025-11-25";
const supportedProtocols = [protocol, "2025-06-18", "2025-03-26"];
const sha = value => createHash("sha256").update(value).digest("hex");
let runtime;

function getRuntime(settings) {
  if (!runtime) {
    const store = openStore(settings.directory);
    runtime = { store, limits: new Map() };
  }
  return runtime;
}

function agentPrincipal(headers, env = process.env) {
  const match = /^Bearer ([A-Za-z0-9._~-]{16,256})$/i.exec(headers.get("authorization") || "");
  if (!match) throw error("authentication_required", 401);
  let entries;
  try { entries = JSON.parse(env.POT_DECISION_FIXTURE_CLIENTS || "[]"); }
  catch { throw error("authentication_required", 401); }
  if (!Array.isArray(entries) || entries.length > 32) throw error("authentication_required", 401);
  const actual = Buffer.from(sha(match[1]), "hex");
  const found = entries.find(entry => /^[a-f0-9]{64}$/.test(entry?.sha256 || "") &&
    timingSafeEqual(actual, Buffer.from(entry.sha256, "hex")));
  if (!found || !Object.hasOwn(tenants, found.tenant) || !/^[a-zA-Z0-9_-]{1,80}$/.test(found.subject || "") ||
      !Array.isArray(found.scopes) || found.scopes.some(scope => !["discover", "select", "save"].includes(scope)))
    throw error("authentication_required", 401);
  return { tenant: found.tenant, owner: sha("agent:" + found.subject), scopes: found.scopes };
}

function browserPrincipal(request, settings, store, start) {
  if (!requestAllowed(request.headers)) throw error("origin_denied", 403);
  const now = Date.now();
  const value = request.headers.get("cookie")?.match(new RegExp("(?:^|;\\s*)" + cookieName + "=([^;]+)"))?.[1];
  const prior = valid(uuid, value) && store.hasSession(settings.tenant, value, now);
  if (!prior && !start) throw error("session_expired", 401);
  const id = prior ? value : randomUUID();
  if (!prior) store.startSession(settings.tenant, id, now, now + sessionMs);
  return { principal: { tenant: settings.tenant, owner: sha("browser:" + id), scopes: settings.brand.capabilities },
    cookie: prior ? null : cookieName + "=" + id + "; Path=/api/pot/v1/decision; HttpOnly; SameSite=Strict; Max-Age=86400" };
}

function limit({ limits }, principal) {
  const key = JSON.stringify([principal.tenant, principal.owner]), now = Date.now();
  for (const [id, row] of limits) if (row.reset <= now) limits.delete(id);
  const row = limits.get(key) || { count: 0, reset: now + 60_000 };
  if (row.count >= 90 || !limits.has(key) && limits.size >= 1024) throw error("rate_limited", 429);
  row.count++;
  limits.set(key, row);
}

async function body(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "") || !request.body)
    throw error("json_required", 415);
  const reader = request.body.getReader(), parts = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 8192) { await reader.cancel(); throw error("request_too_large", 413); }
      parts.push(next.value);
    }
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw error("invalid_json");
    return value;
  } catch (failure) {
    throw failure.decisionCode ? failure : error("invalid_json");
  } finally { reader.releaseLock(); }
}

const baseHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (value, status = 200, headers) => Response.json(value, { status, headers: { ...baseHeaders, ...headers } });
const outputSchema = op => resultSchemas[op === "list" ? "list" : op.startsWith("project_") ? "project" : "proposal"];

function checkedOutput(operation, result) {
  if (!valid(outputSchema(operation), result)) throw error("decision_contract_unavailable", 503);
  return result;
}

function mcpMessage(message, principal, decide, request, recordEvent) {
  const hasId = Object.hasOwn(message, "id");
  const id = message.id;
  const rpcError = (code, text) => json({ jsonrpc: "2.0", id: hasId && (typeof id === "string" || Number.isSafeInteger(id)) ? id : null,
    error: { code, message: text } });
  const rpcResult = result => json({ jsonrpc: "2.0", id, result });
  const version = request.headers.get("mcp-protocol-version");
  if (version && !supportedProtocols.includes(version)) return json({ error: "unsupported_mcp_protocol" }, 400);
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
      hasId && typeof id !== "string" && !Number.isSafeInteger(id)) return rpcError(-32600, "Invalid Request");
  if (!hasId) {
    if (message.method === "notifications/initialized") return new Response(null, { status: 202, headers: baseHeaders });
    return rpcError(-32600, "Invalid notification");
  }
  if (message.method === "initialize") {
    const requested = message.params?.protocolVersion;
    if (typeof requested !== "string") return rpcError(-32602, "Invalid initialization parameters");
    return rpcResult({ protocolVersion: supportedProtocols.includes(requested) ? requested : protocol,
      capabilities: { tools: {} }, serverInfo: { name: "pot-decision-fixture", version: "1.0.0" } });
  }
  if (message.method === "ping") return rpcResult({});
  if (message.method === "tools/list") return rpcResult({ tools: Object.entries(tools)
    .filter(([, [scope]]) => canOperate(tenants[principal.tenant], principal, scope))
    .map(([op, [, description, inputSchema]]) => ({ name: "pot_" + op, description, inputSchema, outputSchema: outputSchema(op) })) });
  if (message.method !== "tools/call") return rpcError(-32601, "Method not found");
  const name = message.params?.name;
  const operation = typeof name === "string" && name.startsWith("pot_") ? name.slice(4) : "";
  if (!Object.hasOwn(tools, operation)) return rpcError(-32602, "Unknown tool");
  try {
    const result = decide(principal, "mcp", operation, message.params.arguments ?? {});
    checkedOutput(operation, result);
    recordEvent(operation, result);
    return rpcResult({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
  } catch (failure) {
    return rpcResult({ isError: true, content: [{ type: "text", text: failure.decisionCode || "decision_unavailable" }] });
  }
}

async function handleDecision(request, transport, telemetry = () => {}) {
  const settings = config();
  if (!settings || request.headers.get("host") !== new URL(settings.origin).host) return json({ error: "not_found" }, 404);
  const mcp = transport === "mcp";
  const isAgent = mcp || request.headers.has("authorization");
  const origin = request.headers.get("origin");
  if (isAgent && origin && origin !== settings.origin) return json({ error: "origin_denied" }, 403);
  try {
    const principal = isAgent ? agentPrincipal(request.headers) : null;
    if (!isAgent && !requestAllowed(request.headers)) throw error("origin_denied", 403);
    const current = getRuntime(settings);
    const decide = createDecisionService({ store: current.store, tenants });
    if (principal) limit(current, principal);
    const message = await body(request);
    const recordEvent = (operation, result) => {
      if (["choose_printing", "refresh", "select"].includes(operation) || result.selectionNeedsReview)
        void telemetry({ kind: "decision_fixture", operation, status: result.state,
          outcome: result.selectionNeedsReview ? "stale_selection" : result.selection ? "selected" : "review" });
    };
    if (mcp) return mcpMessage(message, principal, decide, request, recordEvent);
    if (Object.keys(message).some(key => !["operation", "input"].includes(key)) ||
        typeof message.operation !== "string") throw error("invalid_arguments");
    if (principal) {
      const result = decide(principal, "api", message.operation, message.input ?? {});
      recordEvent(message.operation, result);
      return json({ result: checkedOutput(message.operation, result) });
    }
    const start = message.operation === "browser_session";
    const browser = browserPrincipal(request, settings, current.store, start);
    limit(current, browser.principal);
    if (start) return json({ result: decide(browser.principal, "ui", "list", {}) }, 200,
      browser.cookie ? { "set-cookie": browser.cookie } : {});
    const result = decide(browser.principal, "ui", message.operation, message.input ?? {});
    recordEvent(message.operation, result);
    return json({ result: checkedOutput(message.operation, result) });
  } catch (failure) {
    const status = failure.status || 503;
    return json({ error: failure.decisionCode || "decision_unavailable" }, status,
      status === 401 && isAgent ? { "www-authenticate": "Bearer" } : status === 429 ? { "retry-after": "60" } : {});
  }
}

module.exports = { handleDecision };
