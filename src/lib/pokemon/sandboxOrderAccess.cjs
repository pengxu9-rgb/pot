"use strict";
const { COOKIE, principalSession } = require("./betaScope.cjs");

function sandboxOrderAccess(scope, headers) {
  if (!scope?.bnsSandboxOrders || !scope.bnsSandboxPreview) return false;
  if (scope.invitedSandboxOrders && headers.get("x-pot-invited-order-surface") !== "regular") return false;
  const principal = headers.get("x-pot-beta-principal");
  if (typeof principal !== "string" || !/^[a-f0-9]{64}$/.test(principal)) return false;
  const sessions = (headers.get("cookie") || "").split(";").map(value => value.trim())
    .filter(value => value.startsWith(COOKIE + "="));
  return sessions.length === 1 && sessions[0] === COOKIE + "=" + principalSession(principal);
}

function sandboxOrderPartition(scope, headers, revision=process.env.K_REVISION) {
  if (!sandboxOrderAccess(scope, headers) || typeof revision!=="string" || !revision) return null;
  return require("node:crypto").createHash("sha256").update(["pot/sandbox-order/tab/v1",scope.invitedSandboxOrders ? "invited-uat" : revision,headers.get("x-pot-beta-principal")].join("\0")).digest("hex");
}

module.exports = { sandboxOrderAccess, sandboxOrderPartition };
