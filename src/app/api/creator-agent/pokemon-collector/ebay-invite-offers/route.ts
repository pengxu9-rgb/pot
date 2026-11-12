import type { NextRequest } from "next/server";

const { createInviteOffersHandler } = require("@/lib/pokemon/ebayInviteRoute.cjs") as {
  createInviteOffersHandler: () => (request: Request) => Promise<Response>;
};

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Local fixtures use the Next server directly. The authenticated Cloud Run
// runtime handles live requests before proxying to this process.
const handle = createInviteOffersHandler();

export function POST(request: NextRequest) {
  return handle(request);
}
