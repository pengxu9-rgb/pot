"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { Bookmark } from "@/lib/pokemon/types";
import {
  sampleCards,
  tileFor,
  formatMoney,
  unitFor,
  SAMPLE,
} from "@/lib/pokemon/visual/adapter";
import type { WatchRulePreview } from "@/lib/pokemon/visual/view-models";
import { pokemonApi as api } from "../pokemonClient";
import { Shell, ArtSlot, Modal, ResultTile, cardPath } from "./Shared";
import { usePreview } from "./PreviewContext";
import s from "./Visual.module.css";
export default function WatchlistPage() {
  const preview = usePreview(),
    params = useSearchParams(),
    router = useRouter();
  const [tab, setTab] = useState("watching"),
    [bookmarks, setBookmarks] = useState<Bookmark[]>([]),
    [error, setError] = useState(""),
    [edit, setEdit] = useState<string | null>(null),
    [market, setMarket] = useState("JP"),
    [metric, setMetric] =
      useState<WatchRulePreview["metric"]>("new_verified_sale"),
    [threshold, setThreshold] = useState("4500");
  useEffect(() => {
    (async () => {
      try {
        await api("bootstrap", {});
        setBookmarks(await api<Bookmark[]>("bookmark-list", {}));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Saved cards unavailable.");
      }
    })();
  }, []);
  return (
    <Shell view="watchlist">
      <div className={s.page} style={{ maxWidth: 1024 }}>
        <div className={s.heading}>
          <h1>Watchlist</h1>
          <div className={s.seg}>
            <button
              aria-pressed={tab === "watching"}
              onClick={() => setTab("watching")}
            >
              Watching · {preview.watches.length}
            </button>
            <button
              aria-pressed={tab === "saved"}
              onClick={() => setTab("saved")}
            >
              Saved · {bookmarks.length}
            </button>
          </div>
          <button
            onClick={() => {
              setEdit(sampleCards[2].card_id);
              setMarket("JP");
            }}
          >
            + Preview a target
          </button>
        </div>
        <div className={s.banner}>
          <strong>Price alerts are coming soon.</strong> These targets are local
          previews. No monitoring or notifications run; previews clear on
          reload.
        </div>
        <p className={s.warning} role="status">
          {error}
        </p>
        {tab === "watching" ? (
          <section style={{ marginTop: 24 }}>
            {!preview.watches.length && (
              <p>No watch previews yet. Set a target from a card page.</p>
            )}
            {preview.watches.map((w, i) => {
              const card = sampleCards.find(
                (c) => c.card_id === w.unit_id.split("|")[0],
              );
              const t = card ? tileFor(card) : null;
              return (
                <article
                  className={s.watchRow}
                  key={w.unit_id + w.markets.join() + i}
                  data-backing="proposed"
                >
                  <ArtSlot name={t?.name || w.unit_id} small />
                  <div>
                    <Link
                      href={cardPath(
                        w.unit_id.split("|")[0],
                        params.get("conversation"),
                      )}
                    >
                      <strong>
                        {t?.name || w.unit_id} · {t?.rarity}
                      </strong>
                    </Link>
                    <p className={s.meta}>
                      {w.unit_id} ·{" "}
                      {w.markets
                        .map((m) =>
                          m === "JP"
                            ? "Japan"
                            : m === "HK"
                              ? "Hong Kong"
                              : "US",
                        )
                        .join(", ")}
                    </p>
                  </div>
                  <div>
                    {w.unit_id === "ja:SV4A:347/190:holo|RAW|raw|a" &&
                    w.markets.includes("JP") ? (
                      <>
                        <strong className={s.num}>¥4,350</strong>
                        <p className={s.meta}>Last sold · 4 Oct · CS-01</p>
                      </>
                    ) : w.unit_id === "ja:SV4A:347/190:holo|RAW|raw|a" &&
                      w.markets.includes("HK") ? (
                      <p className={s.warning}>
                        Not updated since 6 Oct · too few sales
                      </p>
                    ) : (
                      <p className={s.meta}>No sales data yet</p>
                    )}
                    <p className={s.meta}>
                      Target:{" "}
                      {w.threshold
                        ? formatMoney(w.threshold) + " or below (ask)"
                        : "any new sale with payment proof"}{" "}
                      · preview
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      preview.setWatches(
                        preview.watches.filter((_, idx) => i !== idx),
                      )
                    }
                  >
                    Remove preview
                  </button>
                </article>
              );
            })}
          </section>
        ) : (
          <section className={s.section}>
            <p className={s.meta}>
              Saved cards are catalog bookmarks, not owned cards or watch
              subscriptions. They expire after 24 hours.
            </p>
            <div className={s.tiles}>
              {bookmarks.map((b) => (
                <ResultTile
                  key={b.id}
                  card={b.card}
                  saved
                  onOpen={() =>
                    router.push(
                      cardPath(b.card.card_id, b.conversationId, b.messageId),
                    )
                  }
                  onSave={async () => {
                    try {
                      await api("bookmark-remove", { id: b.id });
                      setBookmarks(await api<Bookmark[]>("bookmark-list", {}));
                    } catch (e) {
                      setError(
                        e instanceof Error ? e.message : "Remove failed.",
                      );
                    }
                  }}
                />
              ))}
            </div>
            {!bookmarks.length && <p>No saved cards yet.</p>}
          </section>
        )}
        {edit && (
          <Modal title="Preview a watch target" onClose={() => setEdit(null)}>
            <form
              className={s.form}
              onSubmit={(e) => {
                e.preventDefault();
                const unit = unitFor(edit);
                if (!unit) return;
                const money =
                  metric === "ask_at_or_below"
                    ? {
                        currency: (market === "HK" ? "HKD" : "JPY") as
                          "HKD" | "JPY",
                        minor: Math.round(
                          Number(threshold) * (market === "HK" ? 100 : 1),
                        ),
                      }
                    : undefined;
                preview.setWatches([
                  ...preview.watches,
                  {
                    ...SAMPLE,
                    unit_id: unit.unit_id,
                    markets: [market],
                    metric,
                    threshold: money,
                    rule_version: 1,
                    status: "preview",
                  },
                ]);
                setEdit(null);
              }}
            >
              <label>
                Exact card
                <select value={edit} onChange={(e) => setEdit(e.target.value)}>
                  {sampleCards.map((c) => (
                    <option value={c.card_id} key={c.card_id}>
                      {tileFor(c).name} · {c.rarity} · {c.collector_number}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Market
                <select
                  value={market}
                  onChange={(e) => {
                    setMarket(e.target.value);
                    setThreshold(e.target.value === "HK" ? "275" : "4500");
                  }}
                >
                  <option value="JP">Japan · JPY</option>
                  <option value="HK">Hong Kong · HKD · stale</option>
                  <option value="US" disabled>
                    US · not tracked yet
                  </option>
                </select>
              </label>
              <label>
                Target
                <select
                  value={metric}
                  onChange={(e) =>
                    setMetric(e.target.value as WatchRulePreview["metric"])
                  }
                >
                  <option value="new_verified_sale">
                    Any new sale with payment proof
                  </option>
                  <option value="ask_at_or_below">
                    Asking price at or below
                  </option>
                </select>
              </label>
              {metric === "ask_at_or_below" && (
                <label>
                  Threshold in {market === "HK" ? "HKD" : "JPY"}
                  <input
                    type="number"
                    required
                    min="1"
                    step={market === "HK" ? "0.01" : "1"}
                    value={threshold}
                    onChange={(e) => setThreshold(e.target.value)}
                  />
                </label>
              )}
              <p className={s.meta}>
                This exact unit uses the fixture’s declared condition and grade.
                Targets don’t authorize a purchase or subscribe to an alert.
              </p>
              <button className={s.primary}>Save local preview</button>
            </form>
          </Modal>
        )}
      </div>
    </Shell>
  );
}
