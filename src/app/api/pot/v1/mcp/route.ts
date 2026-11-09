import { recordDemoEvent } from "@/lib/pokemon/demoRuntime";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const { handleDecision } = require("@/lib/pokemon/decision/http.cjs");
  return handleDecision(request, "mcp", recordDemoEvent);
}
