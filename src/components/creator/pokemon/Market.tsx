"use client";
import { useState } from "react";
import {
  historyFor,
  marketRows,
  salesFor,
  listingEventsFor,
  formatMoney,
} from "@/lib/pokemon/visual/adapter";
import type {
  HistoryResponse,
  SeriesPoint,
} from "@/lib/pokemon/visual/view-models";
import s from "./Visual.module.css";
const markets: Record<string, string> = {
  JP: "Japan",
  HK: "Hong Kong",
  US: "US",
};
export function PriceHistoryChart({ unitId }: { unitId: string }) {
  const [market, setMarket] = useState("JP"),
    [window, setWindow] = useState<HistoryResponse["window"]>("90d"),
    [sold, setSold] = useState(true),
    [listed, setListed] = useState(true),
    [table, setTable] = useState(false),
    [read, setRead] = useState<SeriesPoint | null>(null);
  const h = historyFor(unitId, market, window);
  const all = [...h.sold, ...h.listed];
  const end = Date.parse("2026-10-10"),
    start =
      end - (window === "30d" ? 30 : window === "90d" ? 90 : 365) * 86400000;
  const min = all.length
      ? Math.min(...all.map((p) => p.amount.minor)) * 0.94
      : 0,
    max = all.length ? Math.max(...all.map((p) => p.amount.minor)) * 1.03 : 1;
  const x = (t: string) => 60 + ((Date.parse(t) - start) / (end - start)) * 880,
    y = (n: number) => 235 - ((n - min) / (max - min)) * 185;
  const segments: SeriesPoint[][] = [[]];
  h.listed.forEach((p, i) => {
    const prior = h.listed[i - 1];
    if (
      prior &&
      h.gaps.some(
        (g) =>
          Date.parse(prior.t) < Date.parse(g.to) &&
          Date.parse(p.t) > Date.parse(g.from),
      )
    )
      segments.push([]);
    segments.at(-1)!.push(p);
  });
  return (
    <section
      className={s.box}
      data-backing="proposed"
      data-sample={h.sample}
      aria-label="Price history"
    >
      <div className={s.chartHead}>
        <h2>Price history</h2>
        <div className={s.checks}>
          <label>
            <input
              type="checkbox"
              style={{ accentColor: "var(--pv-sold)" }}
              checked={sold}
              onChange={(e) => setSold(e.target.checked)}
            />
            Sold ●
          </label>
          <label>
            <input
              type="checkbox"
              checked={listed}
              onChange={(e) => setListed(e.target.checked)}
            />
            Listed ○
          </label>
        </div>
        <div className={s.seg} aria-label="Market">
          {Object.entries(markets).map(([id, label]) => (
            <button
              key={id}
              aria-pressed={market === id}
              onClick={() => {
                setMarket(id);
                setRead(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className={s.seg} aria-label="Time window">
          {(["30d", "90d", "1y"] as const).map((w) => (
            <button
              key={w}
              aria-pressed={window === w}
              onClick={() => {
                setWindow(w);
                setRead(null);
              }}
            >
              {w.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      {h.status === "not_covered" ? (
        <p style={{ padding: "42px 0" }}>
          {unitId.includes("347/190") ? "Not tracked yet" : "No sales data yet"}{" "}
          · No covered history for this exact unit and market.
        </p>
      ) : (
        <>
          <p aria-live="polite">
            <strong className={s.num}>
              {read
                ? formatMoney(read.amount)
                : sold && h.sold.length
                  ? formatMoney(h.sold.at(-1)!.amount)
                  : "Item prices"}
            </strong>{" "}
            <span className={s.meta}>
              {read
                ? read.t
                : sold
                  ? "Sold with payment proof · exact unit"
                  : "Listed asks · exact unit"}
            </span>
          </p>
          {h.status === "stale" && (
            <p className={s.warning}>
              Not updated since 6 Oct · out of date. Too few sales for a typical
              price.
            </p>
          )}
          <svg
            className={s.chart + " " + s.desktopPlot}
            viewBox="0 0 1000 290"
            role="img"
            aria-label={`${markets[market]} ${window} price history for ${unitId}. Sold prices are separate filled dots; listed asks are an open-dot line. Coverage gaps break the line.`}
          >
            <g stroke="var(--pv-border)">
              {[70, 150, 235].map((v) => (
                <line key={v} x1="60" y1={v} x2="950" y2={v} />
              ))}
            </g>
            {[min, (min + max) / 2, max].map((n) => (
              <text key={n} x="3" y={y(n) + 4}>
                {formatMoney({ currency: h.currency, minor: Math.round(n) })}
              </text>
            ))}
            {h.gaps.map((g) => (
              <g key={g.from} data-gap="true">
                <rect
                  x={x(g.from)}
                  y="40"
                  width={Math.max(0, x(g.to) - x(g.from))}
                  height="202"
                  fill="var(--pv-paper)"
                />
                <line
                  x1={x(g.from)}
                  x2={x(g.from)}
                  y1="40"
                  y2="240"
                  stroke="var(--pv-border-strong)"
                  strokeDasharray="3 4"
                />
                <line
                  x1={x(g.to)}
                  x2={x(g.to)}
                  y1="40"
                  y2="240"
                  stroke="var(--pv-border-strong)"
                  strokeDasharray="3 4"
                />
                <text x={x(g.from) + 3} y="24">
                  No data 21 Aug–3 Sep
                </text>
              </g>
            ))}
            {listed && (
              <g
                data-series="listed"
                fill="var(--pv-surface)"
                stroke="var(--pv-primary)"
                strokeWidth="2"
              >
                {segments.map((points, i) => (
                  <polyline
                    key={i}
                    points={points
                      .map((p) => x(p.t) + "," + y(p.amount.minor))
                      .join(" ")}
                    fill="none"
                  />
                ))}
                {h.listed.map((p) => (
                  <circle
                    key={p.t}
                    cx={x(p.t)}
                    cy={y(p.amount.minor)}
                    r="4"
                    onMouseEnter={() => setRead(p)}
                  >
                    <title>{`${p.t} · Listed ${formatMoney(p.amount)}${p.n ? " · " + p.n + " listings" : ""}`}</title>
                  </circle>
                ))}
              </g>
            )}
            {sold && (
              <g data-series="sold" fill="var(--pv-sold)">
                {h.sold.map((p) => (
                  <circle
                    key={p.t}
                    cx={x(p.t)}
                    cy={y(p.amount.minor)}
                    r="5"
                    onMouseEnter={() => setRead(p)}
                  >
                    <title>{`${p.t} · Sold ${formatMoney(p.amount)} · payment confirmed`}</title>
                  </circle>
                ))}
              </g>
            )}
            <text x="60" y="274">
              {new Date(start).toISOString().slice(0, 10)}
            </text>
            <text x="865" y="274">
              10 Oct 2026
            </text>
          </svg>
          <svg
            className={s.chart + " " + s.mobilePlot}
            viewBox="0 0 360 140"
            role="img"
            aria-label={`${markets[market]} ${window} price history for ${unitId}. Separate sold dots and listed asks; no line across coverage gaps.`}
          >
            <g stroke="var(--pv-border)">
              <line x1="12" y1="110" x2="348" y2="110" />
            </g>
            {h.gaps.map((g) => (
              <g key={g.from}>
                <rect
                  x={12 + ((Date.parse(g.from) - start) / (end - start)) * 336}
                  width={
                    ((Date.parse(g.to) - Date.parse(g.from)) / (end - start)) *
                    336
                  }
                  y="25"
                  height="85"
                  fill="var(--pv-paper)"
                />
                <text
                  x={12 + ((Date.parse(g.from) - start) / (end - start)) * 336}
                  y="16"
                >
                  Gap
                </text>
              </g>
            ))}
            {listed && (
              <g
                data-series="listed"
                stroke="var(--pv-primary)"
                fill="var(--pv-surface)"
                strokeWidth="1.5"
              >
                {segments.map((points, i) => (
                  <polyline
                    key={i}
                    fill="none"
                    points={points
                      .map(
                        (p) =>
                          12 +
                          ((Date.parse(p.t) - start) / (end - start)) * 336 +
                          "," +
                          (110 - ((p.amount.minor - min) / (max - min)) * 80),
                      )
                      .join(" ")}
                  />
                ))}
                {h.listed.map((p) => (
                  <circle
                    key={p.t}
                    cx={12 + ((Date.parse(p.t) - start) / (end - start)) * 336}
                    cy={110 - ((p.amount.minor - min) / (max - min)) * 80}
                    r="2.5"
                  >
                    <title>{`${p.t} · Listed ${formatMoney(p.amount)}`}</title>
                  </circle>
                ))}
              </g>
            )}
            {sold && (
              <g data-series="sold" fill="var(--pv-sold)">
                {h.sold.map((p) => (
                  <circle
                    key={p.t}
                    cx={12 + ((Date.parse(p.t) - start) / (end - start)) * 336}
                    cy={110 - ((p.amount.minor - min) / (max - min)) * 80}
                    r="3"
                  >
                    <title>{`${p.t} · Sold ${formatMoney(p.amount)}`}</title>
                  </circle>
                ))}
              </g>
            )}
            <text x="12" y="132">
              {window === "30d"
                ? "10 Sep"
                : window === "90d"
                  ? "12 Jul"
                  : "1 year"}
            </text>
            <text x="280" y="132">
              10 Oct
            </text>
          </svg>
        </>
      )}
      <footer className={s.evidence}>
        <span>
          {markets[market]} · {window} · {h.coverage.sources} source
          {h.coverage.sources === 1 ? "" : "s"} · {h.coverage.sampling} ·{" "}
          {h.sold.length} sales · updated {h.coverage.updated_at} · CS-01
          synthetic
        </span>
        <button
          className={s.textButton}
          onClick={() => setTable(!table)}
          aria-expanded={table}
        >
          View as table
        </button>
      </footer>
      {table && (
        <div className={s.tableWrap}>
          <table className={s.table}>
            <caption>
              Chart table · {markets[market]} · {unitId}
            </caption>
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>Item price</th>
                <th>Evidence</th>
              </tr>
            </thead>
            <tbody>
              {[
                ...h.sold.map((p) => ({ ...p, type: "Sold" })),
                ...h.listed.map((p) => ({ ...p, type: "Listed" })),
              ]
                .sort((a, b) => a.t.localeCompare(b.t))
                .map((p) => (
                  <tr key={p.type + p.t}>
                    <td>{p.t}</td>
                    <td>{p.type}</td>
                    <td>{formatMoney(p.amount)}</td>
                    <td>
                      {p.type === "Sold"
                        ? "Sample payment proof"
                        : p.n
                          ? `${p.n} listings`
                          : "Sample ask observation"}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          {!all.length && <p>Not tracked yet</p>}
        </div>
      )}
    </section>
  );
}
export function MarketTable({ unitId }: { unitId: string }) {
  return (
    <section className={s.section} data-backing="proposed">
      <div className={s.sectionHead}>
        <h2>By market</h2>
        <span className={s.meta}>
          Only sales with payment proof count. A disappearing listing isn’t a
          sale.
        </span>
      </div>
      <div className={s.box + " " + s.tableWrap}>
        <table className={s.table}>
          <thead>
            <tr>
              <th>Market</th>
              <th>For sale now</th>
              <th>Sold · 30 days</th>
              <th>Typical sale · 90 days</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {marketRows(unitId).map((row) => (
              <tr key={row.market}>
                <td>
                  <strong>{markets[row.market]}</strong>
                </td>
                {row.status === "not_covered" ? (
                  <td colSpan={4} className={s.meta}>
                    Not tracked yet
                  </td>
                ) : (
                  <>
                    <td>{row.forSaleNow ?? "Not tracked yet"}</td>
                    <td>{row.sold30d ?? "Not tracked yet"}</td>
                    <td>
                      {row.typical90d === "too_few"
                        ? "Too few sales"
                        : row.typical90d
                          ? formatMoney(row.typical90d)
                          : "No sales data yet"}
                    </td>
                    <td className={row.status === "stale" ? s.warning : s.meta}>
                      {row.updated_at}
                      {row.status === "stale" ? " · out of date" : ""}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
export function RecentSales({ unitId }: { unitId: string }) {
  const [all, setAll] = useState(false),
    [events, setEvents] = useState(false);
  const sales = salesFor(unitId),
    changes = listingEventsFor(unitId);
  return (
    <section className={s.section} data-backing="proposed">
      <h2>Recent sales{sales.length ? " · " + sales.length : ""}</h2>
      {sales.length ? (
        <div className={s.box}>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Date</th>
                <th>Sold for</th>
                <th>Market</th>
                <th>Proof</th>
              </tr>
            </thead>
            <tbody>
              {(all ? sales : sales.slice(0, 4)).map((r) => (
                <tr key={r.settled_at}>
                  <td>{r.settled_at}</td>
                  <td className={s.num}>{formatMoney(r.amount)}</td>
                  <td>{markets[r.market]}</td>
                  <td className={s.meta}>
                    {r.proof === "confirmed_private"
                      ? "Confirmed · details private"
                      : "Payment confirmed"}{" "}
                    · sample
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={s.meta}>No sales data yet</p>
      )}
      {sales.length > 4 && (
        <button className={s.textButton} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : "Show all " + sales.length}
        </button>
      )}
      <button
        className={s.textButton}
        style={{ marginLeft: 16 }}
        onClick={() => setEvents(!events)}
        aria-expanded={events}
      >
        Listing changes ({changes.length})
      </button>
      {events && (
        <div className={s.box}>
          <p>
            Last listed prices before leaving observation · these are not sales.
          </p>
          {changes.map((c) => (
            <p key={c.observed_at} className={s.meta}>
              {c.observed_at} · {formatMoney(c.last_listed)} · left observation,
              reason unknown
            </p>
          ))}
          {!changes.length && <p>Not tracked yet</p>}
        </div>
      )}
    </section>
  );
}
