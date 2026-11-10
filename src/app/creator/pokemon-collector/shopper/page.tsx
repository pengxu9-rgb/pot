import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { previewOrigin } from "@/lib/pokemon/demoRuntime";
import MobileAgent from "@/components/creator/pokemon/shopper/MobileAgent";
export const dynamic = "force-dynamic";
export const metadata = { title: "Pot · Your card agent" };
export default async function Page() {
  const origin = previewOrigin();
  if (!origin || (await headers()).get("host") !== new URL(origin).host) notFound();
  const decision = require("@/lib/pokemon/decision/config.cjs").config();
  if (decision) {
    const { default: DecisionDesk } = await import("@/components/creator/pokemon/shopper/DecisionDesk");
    return <DecisionDesk brand={decision.brand} />;
  }
  const beta=require("@/lib/pokemon/betaScope.cjs").betaScope();
  const shopifyEnabled=require("@/lib/pokemon/shopifyCatalogServer.cjs").enabled();
  const shopifyBuyingEnabled=require("@/lib/pokemon/shopifyBuyingServer.cjs").enabled();
  return <MobileAgent browsingBeta={!!beta} readOnlyOffers={!!beta?.readOnlyCrawl} readOnlySources={beta?.researchSources} externalCandidateEnabled={!!beta?.externalCandidate} shopifyEnabled={shopifyEnabled} shopifyBuyingEnabled={shopifyBuyingEnabled} />;
}
