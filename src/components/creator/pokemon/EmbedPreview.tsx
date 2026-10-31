"use client";
import { useState } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  sampleCards,
  tileFor,
  pricesFor,
  formatMoney,
  CHART_UNIT,
} from "@/lib/pokemon/visual/adapter";
import { ArtSlot, SamplePill, cardPath } from "./Shared";
import { PriceHistoryChart } from "./Market";
import { POKEMON_CHAT_PATH } from "../pokemonClient";
import s from "./Visual.module.css";
export default function EmbedPreview({ kind }: { kind: string }) {
  const [dark, setDark] = useState(false),
    [width, setWidth] = useState(400);
  if (!["collection", "price", "compare", "delivered"].includes(kind))
    notFound();
  const cards = [sampleCards[2], sampleCards[1]],
    price = pricesFor(cards[0]);
  return (
    <main className={s.root + (dark ? " " + s.dark : "")}>
      <div className={s.page} style={{ paddingBottom: 0 }}>
        <h1>Local {kind} embed preview</h1>
        <p className={s.meta}>
          Public-safe sample snapshot · 10 Oct 2026. No chat, orders, personal
          prices, address, budget or consent is included.
        </p>
        <div className={s.actions}>
          <label className={s.consent}>
            <input
              type="checkbox"
              checked={dark}
              onChange={(e) => setDark(e.target.checked)}
            />
            Dark host
          </label>
          <label>
            Width{" "}
            <select
              value={width}
              onChange={(e) => setWidth(Number(e.target.value))}
            >
              {[320, 360, 400, 480].map((w) => (
                <option key={w} value={w}>
                  {w}px
                </option>
              ))}
            </select>
          </label>
          <Link href={POKEMON_CHAT_PATH}>Back to Discover</Link>
        </div>
      </div>
      <article className={s.embed} style={{ width }} data-backing="proposed">
        <header className={s.bar}>
          <Link
            href={POKEMON_CHAT_PATH}
            className="pv-lockup"
            aria-label="Pivota home"
          >
            <span
              className="pv-logo pv-logo--purple pv-logo--sm"
              aria-hidden="true"
            />
            <span className="pv-wordmark pv-wordmark--sm">Pivota</span>
          </Link>
          <div style={{ marginLeft: "auto" }}>
            <SamplePill />
          </div>
        </header>
        {kind === "collection" && (
          <>
            <h2 className={s.editorial} style={{ marginTop: 24 }}>
              Mew in Shiny Treasure
            </h2>
            <p className={s.meta}>
              Curator not assigned · illustrative preview, no sponsorship
              relationship supplied.
            </p>
          </>
        )}
        {kind === "price" ? (
          <>
            <div className={s.reviewItem}>
              <ArtSlot name="Mew ex SAR" small />
              <strong>Mew ex · SAR · raw A</strong>
            </div>
            <span className={s.meta}>Last sold · Japan</span>
            <div className={s.num + " " + s.price}>
              {formatMoney(price.lastSold!.amount)}
            </div>
            <p className={s.meta}>12 sample sales in 90 days · ¥4,300–¥4,800</p>
            <PriceHistoryChart unitId={CHART_UNIT} />
          </>
        ) : kind === "delivered" ? (
          <div className={s.reviewItem}>
            <ArtSlot name="Mew ex SAR" small />
            <div>
              <strong>Mew ex · SAR · raw A</strong>
              <p className={s.num}>
                {formatMoney(price.lowestDelivered!.total)}{" "}
                <span className={s.meta}>to Hong Kong</span>
              </p>
              <p className={s.meta}>
                Fixture estimate · new catalog review and quote required.
              </p>
            </div>
          </div>
        ) : (
          <div className={s.tiles} style={{ marginTop: 24 }}>
            {cards.map((c) => (
              <div key={c.card_id}>
                <ArtSlot name={tileFor(c).name} />
                <h3>
                  {tileFor(c).name} · {c.rarity}
                </h3>
                <p className={s.meta}>
                  {c.collector_number} · {unitLabel(c.card_id)}
                </p>
                <p className={s.meta}>
                  {pricesFor(c).lastSold
                    ? formatMoney(pricesFor(c).lastSold!.amount) + " last sold"
                    : "No sales data yet"}
                </p>
              </div>
            ))}
          </div>
        )}
        <footer className={s.actions}>
          <span className={s.meta}>As of 10 Oct · sample snapshot</span>
          <Link
            href={cardPath(cards[0].card_id)}
            className={s.button + " " + s.primary}
          >
            {kind === "delivered" ? "Check price" : "Open in Pivota"}
          </Link>
        </footer>
      </article>
    </main>
  );
}
function unitLabel(id: string) {
  return id.includes("327/190") ? "Raw B" : "Raw A";
}
