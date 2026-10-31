// Read-only presentation adapter. Never writes to catalog, sale or order stores.
import fixtures from "../physicalFixtures.json";
import charts from "./sample-chart-cs01.json";
import type { Card, Journey } from "../types";
import type {
  ResultTile,
  FilterChip,
  UnitRef,
  Money,
  HistoryResponse,
  MarketRow,
  PriceBlock,
  SaleRow,
  CollectionItem,
  CollectionSummary,
} from "./view-models";
export const SAMPLE = {
  sample: true as const,
  dataset: "physical-fixture" as const,
};
export const CHART_SAMPLE = {
  sample: true as const,
  dataset: "CS-01" as const,
};
export const CHART_UNIT = "ja:SV4A:347/190:holo|RAW|raw|a";
export const sampleCards: Card[] = fixtures.map((f) => ({
  card_id: f.card_id,
  name: f.label.split(" · ")[0].replace(/ (SSR|SAR|S|Illustration rare)$/, ""),
  language: f.language,
  set_code: f.set_code,
  collector_number: f.collector_number,
  rarity: f.rarity,
}));
export function fixtureFor(id: string) {
  return fixtures.find((f) => f.card_id === id);
}
export function unitFor(
  id: string,
  override?: Partial<UnitRef>,
): UnitRef | null {
  const f = fixtureFor(id);
  if (!f) return null;
  const unit = { card_id: id, ...f.unit, ...override };
  return {
    ...unit,
    unit_id: [
      id,
      unit.grade_company,
      unit.grade_value,
      unit.condition_bucket,
    ].join("|"),
  };
}
export function formatMoney(m: Money, decimals = false) {
  const value = m.minor / (m.currency === "JPY" ? 1 : 100);
  return (
    (m.currency === "JPY" ? "¥" : m.currency === "HKD" ? "HK$" : "US$") +
    new Intl.NumberFormat("en", {
      minimumFractionDigits: decimals && m.currency !== "JPY" ? 2 : 0,
      maximumFractionDigits: m.currency === "JPY" ? 0 : 2,
    }).format(value)
  );
}
export function tileFor(card: Card): ResultTile {
  const f = fixtureFor(card.card_id);
  const offers = f?.listings.filter((l) => l.available) || [];
  const totals = offers.map(
    (l) =>
      l.items +
      l.local_shipping +
      l.international_shipping +
      l.duties +
      l.bns_service_fee,
  );
  const unit = unitFor(card.card_id);
  return {
    ...SAMPLE,
    card_id: card.card_id,
    unit: unit || undefined,
    name: f
      ? sampleCards.find((c) => c.card_id === card.card_id)!.name
      : card.name,
    rarity: card.rarity || "Not recorded",
    meta: [
      card.set_code + " " + card.collector_number,
      card.language === "ja" ? "Japanese" : card.language,
      unit
        ? unit.grade_company === "RAW"
          ? "raw " + unit.condition_bucket.toUpperCase()
          : unit.grade_company + " " + unit.grade_value
        : "Catalog only",
    ].join(" · "),
    delivered: totals.length
      ? {
          total: { currency: "HKD", minor: Math.min(...totals) },
          destination: "HK",
          listings: totals.length,
        }
      : null,
    soldLine:
      unit?.unit_id === CHART_UNIT ? "Sold around ¥4,500 · 12 sales" : null,
    availability: offers.length ? "listed" : "no_listings",
    media: [],
  };
}
export type VisualFilters = {
  rawOnly: boolean;
  sarOnly: boolean;
  cheapest: boolean;
  character?: "mew" | "pikachu" | "charizard";
  budget?: number;
};
export const defaultFilters: VisualFilters = {
  rawOnly: false,
  sarOnly: false,
  cheapest: false,
};
// These only narrow existing catalog candidates; they never supply new candidates or purchase authority.
export function refineFilters(
  before: VisualFilters,
  text: string,
): { filters: VisualFilters; recognized: boolean } {
  let f = { ...before };
  let recognized = false;
  const t = text.toLowerCase();
  const apply = (patch: Partial<VisualFilters>) => {
    f = { ...f, ...patch };
    recognized = true;
  };
  if (/start over|reset filters/.test(t)) apply(defaultFilters);
  if (/only mew/.test(t)) apply({ character: "mew" });
  if (/only pikachu/.test(t)) apply({ character: "pikachu" });
  if (/only charizard/.test(t)) apply({ character: "charizard" });
  if (/\braw\b/.test(t) && !/(graded|psa)/.test(t)) apply({ rawOnly: true });
  if (/graded|psa/.test(t)) apply({ rawOnly: false });
  if (/special art|\bsar\b/.test(t)) apply({ sarOnly: true });
  if (/cheapest|lowest delivered/.test(t)) apply({ cheapest: true });
  const max = t.match(/(?:under|budget)\s*(?:hk\$|hkd\s*)?(\d+(?:\.\d{1,2})?)/);
  if (max) apply({ budget: Math.round(Number(max[1]) * 100) });
  return { filters: f, recognized };
}
export function chipsFor(
  journey: Journey | null | undefined,
  filter: VisualFilters,
  previous: string[] = [],
): FilterChip[] {
  const p = journey?.preferences;
  const labels = [
    filter.character
      ? "Only " + filter.character[0].toUpperCase() + filter.character.slice(1)
      : null,
    filter.rawOnly ? "Raw only" : null,
    filter.sarOnly ? "Special art rare only" : null,
    filter.cheapest ? "Cheapest first" : null,
    filter.budget !== undefined
      ? "Under HK$" + filter.budget / 100
      : p?.budget_minor !== undefined
        ? `Budget ${p.currency} ${p.budget_minor / (p.currency === "JPY" ? 1 : 100)}`
        : null,
    p?.grade_company ? `${p.grade_company} ${p.grade_value || ""}` : null,
    journey?.scope_filters?.language === "ja"
      ? "Japanese"
      : journey?.scope_filters?.language,
    journey?.scope_filters?.set_code,
    p?.destination === "HK" ? "To Hong Kong" : p?.destination,
  ].filter(Boolean) as string[];
  return labels.map((label) => ({ label, added: !previous.includes(label) }));
}
export function filterTiles(cards: Card[], f: VisualFilters) {
  let tiles = cards
    .map(tileFor)
    .filter(
      (t) =>
        (!f.rawOnly || t.unit?.grade_company !== "PSA") &&
        (!f.sarOnly || /SAR|special art rare/i.test(t.rarity)) &&
        (!f.character ||
          new RegExp(
            f.character === "mew"
              ? "mew|ミュ[ウー]"
              : f.character === "pikachu"
                ? "pikachu|ピカチュウ"
                : "charizard|リザードン",
            "i",
          ).test(t.name)),
    );
  if (f.cheapest)
    tiles = tiles
      .slice()
      .sort(
        (a, b) =>
          (a.delivered?.total.minor ?? Infinity) -
          (b.delivered?.total.minor ?? Infinity),
      );
  return {
    tiles: tiles.filter(
      (t) =>
        !t.delivered ||
        f.budget === undefined ||
        t.delivered.total.minor <= f.budget,
    ),
    overBudget: tiles.filter(
      (t) =>
        !!t.delivered &&
        f.budget !== undefined &&
        t.delivered.total.minor > f.budget,
    ),
  };
}
export function historyFor(
  unit_id: string,
  market = "JP",
  window: HistoryResponse["window"] = "90d",
): HistoryResponse {
  const base = {
    ...CHART_SAMPLE,
    unit_id,
    market,
    window,
    currency: (market === "HK" ? "HKD" : "JPY") as Money["currency"],
    sold: [],
    listed: [],
    lastListedAtTransition: [],
    gaps: [],
    coverage: { sources: 0, sampling: "No coverage", updated_at: charts.as_of },
    status: "not_covered" as const,
  };
  if (unit_id !== CHART_UNIT || market === "US") return base;
  const m = charts.units[CHART_UNIT].markets[market as "JP" | "HK"];
  if (!m) return base;
  const start =
    Date.parse(charts.as_of) -
    (window === "30d" ? 30 : window === "90d" ? 90 : 365) * 86400000;
  const points = (
    rows: Array<{
      t: string;
      amount?: number;
      amount_minor?: number;
      n?: number;
    }>,
  ) =>
    rows
      .filter((r) => Date.parse(r.t) >= start)
      .map((r) => ({
        t: r.t,
        amount: {
          currency: m.currency as Money["currency"],
          minor: r.amount_minor ?? r.amount!,
        },
        n: r.n,
      }));
  return {
    ...base,
    currency: m.currency as Money["currency"],
    sold: points(m.sold),
    listed: points(
      "listed_weekly_median" in m ? m.listed_weekly_median : m.listed_points,
    ),
    lastListedAtTransition:
      "last_listed_at_transition" in m
        ? points(m.last_listed_at_transition)
        : [],
    gaps: m.gaps.filter((g) => Date.parse(g.to) >= start),
    coverage: m.coverage,
    status: m.status as "ok" | "stale",
  };
}
export function marketRows(unit_id: string): MarketRow[] {
  return ["JP", "HK", "US"].map((market) => {
    if (unit_id !== CHART_UNIT || market === "US")
      return { ...CHART_SAMPLE, market, status: "not_covered" };
    const m = charts.units[CHART_UNIT].markets[market as "JP" | "HK"];
    return {
      ...CHART_SAMPLE,
      market,
      status: m.status as "ok" | "stale",
      forSaleNow: m.activity.for_sale_now,
      sold30d: m.activity.sold_30d,
      typical90d:
        typeof m.activity.typical_90d === "string"
          ? "too_few"
          : {
              currency: m.currency as Money["currency"],
              minor: m.activity.typical_90d.median,
            },
      updated_at: m.coverage.updated_at,
    };
  });
}
export function salesFor(unit_id: string, market = "JP"): SaleRow[] {
  if (unit_id !== CHART_UNIT || !["JP", "HK"].includes(market)) return [];
  const m = charts.units[CHART_UNIT].markets[market as "JP" | "HK"];
  return m.sold
    .map((r) => ({
      ...CHART_SAMPLE,
      settled_at: r.t,
      amount: {
        currency: m.currency as Money["currency"],
        minor: "amount" in r ? r.amount : r.amount_minor,
      },
      market,
      proof: r.proof as SaleRow["proof"],
    }))
    .reverse();
}
export function listingEventsFor(unit_id: string) {
  return unit_id === CHART_UNIT
    ? charts.units[CHART_UNIT].markets.JP.last_listed_at_transition.map(
        (r) => ({
          ...CHART_SAMPLE,
          observed_at: r.t,
          kind: "left_observation" as const,
          last_listed: { currency: "JPY" as const, minor: r.amount },
        }),
      )
    : [];
}
export function pricesFor(
  card: Card,
  unit = unitFor(card.card_id),
): PriceBlock {
  const tile = tileFor(card);
  const isDefault = unit?.unit_id === unitFor(card.card_id)?.unit_id;
  return {
    ...SAMPLE,
    lastSold:
      unit?.unit_id === CHART_UNIT
        ? {
            amount: { currency: "JPY", minor: 4350 },
            date: "2026-10-04",
            market: "JP",
          }
        : null,
    typical90d:
      unit?.unit_id === CHART_UNIT
        ? {
            median: { currency: "JPY", minor: 4500 },
            n: 12,
            iqr: [
              { currency: "JPY", minor: 4375 },
              { currency: "JPY", minor: 4675 },
            ],
          }
        : null,
    lowestDelivered: isDefault ? tile.delivered : null,
  };
}
export type OrderRecord = {
  conversationId: string;
  order_reference: string;
  status: string;
  instruction: {
    card_id: string;
    unit_id: string;
    total: { currency: string; subunit_amount: number };
  };
  events: { sequence: number; status: string }[];
};
export const removedStatuses = ["cancelled", "fulfillment_failed", "refunded"];
export function collectionFor(orders: OrderRecord[], added: CollectionItem[]) {
  const bought: CollectionItem[] = orders
    .filter((o) => !removedStatuses.includes(o.status))
    .map((o) => {
      const u = o.instruction.unit_id.split("|");
      return {
        ...SAMPLE,
        unit: {
          card_id: u[0],
          grade_company: u[1],
          grade_value: u[2],
          condition_bucket: u[3],
          unit_id: o.instruction.unit_id,
        },
        source: "pivota_order",
        order_reference: o.order_reference,
        paid: {
          total: { currency: "HKD", minor: o.instruction.total.subunit_amount },
        },
        ownership_verified: false,
        groups: [],
        recentSales:
          o.instruction.unit_id === CHART_UNIT
            ? {
                range: [
                  { currency: "JPY", minor: 4300 },
                  { currency: "JPY", minor: 4800 },
                ],
                n: 12,
                market: "JP",
                last: {
                  amount: { currency: "JPY", minor: 4350 },
                  date: "2026-10-04",
                },
              }
            : null,
      };
    });
  const items: CollectionItem[] = [
    ...bought,
    ...added.map((a) => ({
      ...a,
      recentSales:
        a.unit.unit_id === CHART_UNIT
          ? {
              range: [
                { currency: "JPY" as const, minor: 4300 },
                { currency: "JPY" as const, minor: 4800 },
              ] as [Money, Money],
              n: 12,
              market: "JP",
            }
          : null,
    })),
  ];
  const covered = items.filter((i) => i.recentSales);
  const summary: CollectionSummary = {
    ...SAMPLE,
    cards: items.length,
    boughtHere: bought.length,
    userAdded: added.length,
    paidDelivered: {
      currency: "HKD",
      minor: bought.reduce((n, i) => n + (i.paid?.total.minor || 0), 0),
    },
    salesRange: covered.length
      ? { range: covered[0].recentSales!.range, coveredCards: covered.length }
      : null,
  };
  return {
    items,
    summary,
    removed: orders.filter((o) => removedStatuses.includes(o.status)),
  };
}
