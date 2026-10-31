"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  sampleCards,
  tileFor,
  pricesFor,
  formatMoney,
  unitFor,
} from "@/lib/pokemon/visual/adapter";
import { Shell, ArtSlot, Modal, cardPath } from "./Shared";
import { usePreview } from "./PreviewContext";
import s from "./Visual.module.css";
export default function ComparePage() {
  const { pins, setPins } = usePreview(),
    params = useSearchParams();
  const [differences, setDifferences] = useState(true),
    [face, setFace] = useState("front"),
    [add, setAdd] = useState(false);
  const rows = [
    "Rarity",
    "Card number",
    "Language",
    "Finish",
    "Condition",
    "Last sold",
    "Delivered to Hong Kong",
  ];
  const value = (id: string, row: string) => {
    const card = pins.find((c) => c.card_id === id)!;
    const tile = tileFor(card),
      unit = unitFor(id),
      price = pricesFor(card);
    switch (row) {
      case "Rarity":
        return tile.rarity;
      case "Card number":
        return card.collector_number;
      case "Language":
        return card.language === "ja" ? "Japanese" : card.language;
      case "Finish":
        return id.split(":")[3] || "Not recorded";
      case "Condition":
        return unit
          ? unit.grade_company === "RAW"
            ? "Raw · " + unit.condition_bucket.toUpperCase()
            : unit.grade_company + " " + unit.grade_value
          : "Catalog only";
      case "Last sold":
        return price.lastSold
          ? formatMoney(price.lastSold.amount) + " · Japan · 4 Oct"
          : "No sales data yet";
      default:
        return price.lowestDelivered
          ? formatMoney(price.lowestDelivered.total) +
              " · lowest of " +
              price.lowestDelivered.listings
          : "No listings right now";
    }
  };
  const hidden = rows.filter(
    (r) =>
      pins.length >= 2 &&
      pins.every((c) => value(c.card_id, r) === value(pins[0].card_id, r)),
  );
  return (
    <Shell view="compare">
      <div className={s.page}>
        <div className={s.heading}>
          <div>
            <h1>Compare</h1>
            <p className={s.meta}>
              Exact cards and conditions. Their prices are tracked separately.
            </p>
          </div>
          <div className={s.actions}>
            <div className={s.seg}>
              {["front", "back"].map((v) => (
                <button
                  key={v}
                  aria-pressed={face === v}
                  onClick={() => setFace(v)}
                >
                  {v[0].toUpperCase() + v.slice(1)}
                </button>
              ))}
            </div>
            <label className={s.consent}>
              <input
                type="checkbox"
                checked={differences}
                onChange={(e) => setDifferences(e.target.checked)}
              />
              Only differences
            </label>
            <button disabled={pins.length >= 3} onClick={() => setAdd(true)}>
              + Add card
            </button>
          </div>
        </div>
        {!pins.length ? (
          <div className={s.box}>
            <p>
              Pin two or three exact cards from Pot’s results or add a sample
              scenario to compare.
            </p>
            <button onClick={() => setAdd(true)}>Add card</button>
          </div>
        ) : (
          <div
            className={s.compare}
            style={{ "--columns": pins.length } as React.CSSProperties}
            data-backing="proposed"
          >
            <div />
            {pins.map((c) => (
              <div key={c.card_id}>
                <ArtSlot name={tileFor(c).name} face={face} />
                <h3>
                  {tileFor(c).name} · {tileFor(c).rarity}
                </h3>
                <p className={s.meta}>
                  {c.set_code} {c.collector_number}
                </p>
              </div>
            ))}
            {rows
              .filter((r) => !differences || !hidden.includes(r))
              .map((row) => (
                <Row
                  key={row}
                  label={row}
                  values={pins.map((c) => value(c.card_id, row))}
                  price={row.includes("sold") || row.includes("Delivered")}
                />
              ))}
            <div />
            {pins.map((c) => (
              <div className={s.actions} key={c.card_id}>
                <Link
                  className={s.button + " " + s.primary}
                  href={cardPath(c.card_id, params.get("conversation"))}
                >
                  View card
                </Link>
                <button
                  onClick={() =>
                    setPins(pins.filter((p) => p.card_id !== c.card_id))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        {differences && hidden.length > 0 && (
          <p className={s.meta} style={{ marginTop: 32 }}>
            Hidden because they match: {hidden.join(" · ")}.
          </p>
        )}
        <p className={s.meta} style={{ marginTop: 24 }}>
          A lower delivered quote concerns those listings and costs. Different
          languages, raw units and graded units never share a sales series.
        </p>
        {add && (
          <Modal title="Add a card to compare" onClose={() => setAdd(false)}>
            <div className={s.form}>
              {sampleCards.map((c) => (
                <button
                  key={c.card_id}
                  disabled={
                    pins.some((p) => p.card_id === c.card_id) ||
                    pins.length >= 3
                  }
                  onClick={() => {
                    setPins([...pins, c]);
                    setAdd(false);
                  }}
                >
                  {tileFor(c).name} · {c.rarity} · {c.collector_number}
                </button>
              ))}
            </div>
          </Modal>
        )}
      </div>
    </Shell>
  );
}
function Row({
  label,
  values,
  price,
}: {
  label: string;
  values: string[];
  price: boolean;
}) {
  const differs = new Set(values).size > 1;
  return (
    <>
      <div className={differs ? s.warning : s.meta}>
        {differs ? "● " : ""}
        {label}
      </div>
      {values.map((value, i) => (
        <div className={price ? s.num : ""} key={i}>
          {value}
        </div>
      ))}
    </>
  );
}
