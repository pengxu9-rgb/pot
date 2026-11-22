import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { previewOrigin } from "@/lib/pokemon/demoRuntime";
import MobileAgent from "@/components/creator/pokemon/shopper/MobileAgent";
export const dynamic = "force-dynamic";
export const metadata = { title: "Pot · Your card agent" };
export default async function Page() {
  const origin = previewOrigin();
  const incoming = await headers();
  if (!origin || incoming.get("host") !== new URL(origin).host) notFound();
  const decision = require("@/lib/pokemon/decision/config.cjs").config();
  if (decision) {
    const { default: DecisionDesk } = await import("@/components/creator/pokemon/shopper/DecisionDesk");
    return <DecisionDesk brand={decision.brand} />;
  }
  const beta=require("@/lib/pokemon/betaScope.cjs").betaScope();
  const shopifyEnabled=require("@/lib/pokemon/shopifyCatalogServer.cjs").enabled();
  const shopifyBuyingEnabled=require("@/lib/pokemon/shopifyBuyingServer.cjs").enabled();
  const soldReferenceEnabled=require("@/lib/pokemon/pokeinvestServer.cjs").enabled();
  const ebayInvite = require("@/lib/pokemon/ebayInviteAccess.cjs").inviteOffersPageMode(incoming);
  return <MobileAgent browsingBeta={!!beta} readOnlyOffers={!!(beta?.readOnlyCrawl || beta?.ebayReadAvailable)} readOnlySources={beta?.researchSources} shopifyEnabled={shopifyEnabled} shopifyBuyingEnabled={shopifyBuyingEnabled} soldReferenceEnabled={soldReferenceEnabled} manualMercariHandoff={beta?.manualMercariHandoff===true} bnsSandboxPreview={beta?.bnsSandboxPreview===true} ebayInviteOffersAvailable={!!ebayInvite} />;
}
