"use client";

import type { Research } from "@/lib/pokemon/commerceTypes";
import type { Card } from "@/lib/pokemon/types";
import s from "./PrivateDecisionReview.module.css";

type Money = { minor: number | null; currency: string | null };
type Review = {
  state: "awaiting_check" | "partial" | "no_supply" | "review_required" | "compare";
  target: { name: string; set: string; number: string; finish: string };
  constraints: { grade: string | null; budgetMinor: number | null; currency: string | null };
  comparison: {
    exact: { id: string; source: string; seller: { name: string | null } | null; price: Money;
      grade: { label: string; condition: string | null }; budget: string; observedAt: string; freshUntil: string }[];
    needsReview: number; excluded: number; partial: boolean;
  };
  recommendations: { offerId: string; reason: string; tradeOff: string }[];
  shipping: { components: { total: Money } };
};
type Input = {
  card: Card; research: Research | null; requestedSources: string[];
  clock: number; grade: string; budgetMinor: number | null; currency: string | null; destination: string;
};

const { privateDecisionReview } = require("@/lib/pokemon/decision/privateReview.cjs") as {
  privateDecisionReview: (input: Input) => Review | null;
};
const { money } = require("@/lib/pokemon/mobileAgent.cjs") as {
  money: (amount: number | null, currency: string | null) => string;
};

const messages: Record<Review["state"], string> = {
  awaiting_check: "Refresh listings to review current seller evidence for this printing.",
  partial: "Some listing checks are incomplete. Review the evidence that returned.",
  no_supply: "Completed checks returned no listings for this printing.",
  review_required: "None of the returned listings qualify for an exact-printing price comparison.",
  compare: "Review the asks and what each listing establishes before you decide.",
};
const budgetLabel: Record<string, string> = {
  within_budget: "Within your item budget", over_budget: "Above your item budget",
  unknown: "Budget fit unknown in the selected currency",
};

export default function PrivateDecisionReview({ busy, needsRefresh, saved, onSave, ...input }: Input & {
  busy: boolean; needsRefresh: boolean; saved: boolean; onSave?: () => void;
}) {
  const review = privateDecisionReview({ ...input, research: needsRefresh ? null : input.research });
  if (!review) return null;
  const { target, comparison, constraints } = review;
  const total = review.shipping.components.total;
  return <section className={s.review} aria-label="Collecting decision">
    <header>
      <h3>Review your decision</h3>
      <p>{target.name} · Japanese · {target.set} · {target.number} · {target.finish}</p>
    </header>
    <p role="status">{messages[review.state]}</p>
    {constraints.grade && <p>Seller grade filter · PSA {constraints.grade}</p>}
    {constraints.budgetMinor !== null && constraints.currency &&
      <p>Item budget · {money(constraints.budgetMinor, constraints.currency)}</p>}
    {comparison.needsReview > 0 && <p>{comparison.needsReview} {comparison.needsReview === 1 ? "listing needs" : "listings need"} checking before comparison.</p>}
    {comparison.excluded > 0 && <p>{comparison.excluded} {comparison.excluded === 1 ? "listing is" : "listings are"} outside this comparison.</p>}
    {comparison.exact.map(offer => {
      const recommendation = review.recommendations.find(row => row.offerId === offer.id);
      const seller = offer.seller?.name || "Seller unreported";
      return <details key={JSON.stringify([offer.id, offer.observedAt, offer.freshUntil, offer.price, offer.grade, seller])}>
        <summary>Review {seller} · {money(offer.price.minor, offer.price.currency)} item ask</summary>
        <dl>
          <div><dt>Listing source</dt><dd>{offer.source === "snkrdunk" ? "SNKRDUNK" : "Shopify stores"}</dd></div>
          <div><dt>Card condition</dt><dd>{offer.grade.label}{offer.grade.condition ? " · " + offer.grade.condition : ""}</dd></div>
          <div><dt>Item ask</dt><dd>{money(offer.price.minor, offer.price.currency)}</dd></div>
          <div><dt>Delivered total</dt><dd>{total.minor === null ? "Unknown" : money(total.minor, total.currency)}</dd></div>
        </dl>
        {budgetLabel[offer.budget] && <p>{budgetLabel[offer.budget]}</p>}
        {recommendation && <p>{recommendation.reason} {recommendation.tradeOff}</p>}
      </details>;
    })}
    <p className={s.note}>Delivered cost remains unknown. The shortlist saves the catalog card for a future listing check.</p>
    {(onSave || saved) && <button type="button" disabled={busy || saved} onClick={onSave}>{saved ? "Card saved to shortlist" : "Save card to shortlist"}</button>}
  </section>;
}
