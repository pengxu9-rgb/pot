import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { previewOrigin } from "@/lib/pokemon/demoRuntime";
import PrivateShopper from "@/components/creator/pokemon/shopper/PrivateShopper";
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
  // A bad PokeInvest setting turns only the sold-price panel off; the reference route itself still refuses.
  let soldReferenceEnabled=false;
  try{soldReferenceEnabled=require("@/lib/pokemon/pokeinvestServer.cjs").enabled();}
  catch(e){console.warn(JSON.stringify({kind:"pokeinvest_configuration",outcome:(e as {code?:string})?.code||"invalid"}));}
  const ebayInvite = require("@/lib/pokemon/ebayInviteAccess.cjs").inviteOffersPageMode(incoming);
  const orderPartition=require("@/lib/pokemon/sandboxOrderAccess.cjs").sandboxOrderPartition(beta,incoming);
  const partnerOrigin=orderPartition ? require("@/lib/pokemon/partnerHandoff.cjs").registeredPartnerOrigin() : null;
  return <PrivateShopper cardHub rates={require("@/lib/pokemon/usdRatesServer.cjs").usdRates.current()} marketReadPreview={beta?.marketReadPreview===true} partnerOrigin={partnerOrigin} invitedCheckout={!!orderPartition && beta?.invitedSandboxOrders===true} bnsSandboxOrders={!!orderPartition} orderPartition={orderPartition} browsingBeta={!!beta} readOnlyOffers={!!(beta?.readOnlyCrawl || beta?.ebayReadAvailable)} readOnlySources={beta?.researchSources} shopifyEnabled={shopifyEnabled} shopifyBuyingEnabled={shopifyBuyingEnabled} soldReferenceEnabled={soldReferenceEnabled} manualMercariHandoff={beta?.manualMercariHandoff===true} bnsSandboxPreview={beta?.bnsSandboxPreview===true} ebayInviteOffersAvailable={!!ebayInvite} ebayStandalonePage={process.env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED!=="true"} />;
}
