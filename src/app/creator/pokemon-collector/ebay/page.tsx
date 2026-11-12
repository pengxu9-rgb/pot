import { headers } from "next/headers";
import { notFound } from "next/navigation";
import EbayInvitePanel from "@/components/creator/pokemon/shopper/EbayInvitePanel";

const { inviteOffersPageMode } = require("@/lib/pokemon/ebayInviteAccess.cjs");

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Pot · eBay US", robots: { index: false, follow: false } };

export default async function EbayInvitePage() {
  const mode = inviteOffersPageMode(await headers());
  if (mode !== "live" && mode !== "synthetic") notFound();
  return <EbayInvitePanel mode={mode} />;
}
