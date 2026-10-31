"use client";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import type { Conversation, ConversationSummary } from "@/lib/pokemon/types";
import {
  collectionFor,
  sampleCards,
  tileFor,
  formatMoney,
  unitFor,
  SAMPLE,
  type OrderRecord,
} from "@/lib/pokemon/visual/adapter";
import { pokemonApi as api, POKEMON_CHAT_PATH } from "../pokemonClient";
import { Shell, ArtSlot, DotNote, Modal, cardPath } from "./Shared";
import { OrderTimeline, statusLabels, type PhysicalState } from "./Physical";
import { usePreview } from "./PreviewContext";
import s from "./Visual.module.css";
export default function CollectionPage() {
  const params = useSearchParams(),
    router = useRouter(),
    preview = usePreview();
  const [orders, setOrders] = useState<OrderRecord[]>([]),
    [threads, setThreads] = useState<Record<string, Conversation>>({}),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [add, setAdd] = useState(false),
    [selected, setSelected] = useState(sampleCards[2].card_id),
    [condition, setCondition] = useState("a"),
    [grade, setGrade] = useState("RAW"),
    [paid, setPaid] = useState("");
  const tab = params.get("tab") || "cards";
  const query = params.get("conversation")
    ? "?conversation=" + params.get("conversation")
    : "";
  const collection = collectionFor(orders, preview.added),
    summary = collection.summary;
  async function refresh() {
    setPending(true);
    setError("");
    try {
      await api("bootstrap", {});
      const list = await api<ConversationSummary[]>("chat-list", {});
      const found: OrderRecord[] = [];
      const records: Record<string, Conversation> = {};
      for (const item of list) {
        const thread = await api<Conversation>("chat-get", { id: item.id });
        records[thread.id] = thread;
        const physical = await api<PhysicalState>("physical/state", {
          conversation_id: thread.id,
          version: thread.version,
        });
        if (physical.order)
          found.push({ ...physical.order, conversationId: thread.id });
      }
      setOrders(found);
      setThreads(records);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not read sample orders.",
      );
    } finally {
      setPending(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  async function status(order: OrderRecord, value: string) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const fresh = await api<Conversation>("chat-get", {
        id: order.conversationId,
      });
      const state = await api<PhysicalState>("physical/status", {
        conversation_id: fresh.id,
        version: fresh.version,
        status: value,
      });
      if (state.order)
        setOrders((old) =>
          old.map((o) =>
            o.order_reference === order.order_reference
              ? { ...state.order!, conversationId: fresh.id }
              : o,
          ),
        );
      setThreads((old) => ({ ...old, [fresh.id]: fresh }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Status update failed.");
    } finally {
      setPending(false);
    }
  }
  function changeTab(value: string) {
    router.replace(
      POKEMON_CHAT_PATH +
        "/collection" +
        (query ? query + "&" : "?") +
        "tab=" +
        value,
      { scroll: false },
    );
  }
  return (
    <Shell view="collection">
      <div className={s.page + " " + s.collectionPage}>
        <div className={s.heading}>
          <h1>Your collection</h1>
          <div className={s.seg}>
            {[
              ["cards", `Cards · ${summary.cards}`],
              ["groups", "Sets & groups"],
              ["orders", `Orders · ${orders.length}`],
            ].map(([id, label]) => (
              <button
                key={id}
                aria-pressed={tab === id}
                onClick={() => changeTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className={s.actions}>
            <button onClick={() => setAdd(true)}>+ Add a card you own</button>
            <button disabled={pending} onClick={() => void refresh()}>
              Refresh orders
            </button>
          </div>
        </div>
        <p className={s.warning} role="status">
          {error}
        </p>
        {tab === "orders" ? (
          <>
            {pending && !orders.length && (
              <p>Reading your local sample orders…</p>
            )}
            {!pending && !orders.length && (
              <p>
                No sample orders yet. Review a listing from its card page to
                start.
              </p>
            )}
            {orders.map((o) => (
              <OrderTimeline
                key={o.order_reference}
                order={o}
                pending={pending}
                onStatus={(value) => void status(o, value)}
              />
            ))}
          </>
        ) : (
          <>
            <div
              className={s.stats + " " + s.collectionStats}
              data-backing="proposed"
            >
              <div>
                <div className={s.meta}>Cards</div>
                <div className={s.num}>{summary.cards}</div>
                <div className={s.meta}>
                  {summary.boughtHere} bought here · {summary.userAdded} added
                  by you
                </div>
              </div>
              <div>
                <div className={s.meta}>You paid, delivered</div>
                <div className={s.num}>
                  {summary.boughtHere
                    ? formatMoney(summary.paidDelivered, true)
                    : "No orders yet"}
                </div>
                <div className={s.meta}>
                  {summary.boughtHere} cards bought here · your own prices are
                  optional
                </div>
              </div>
              <div>
                <div className={s.meta}>Recent sales suggest</div>
                <div className={s.num}>
                  {summary.salesRange
                    ? formatMoney(summary.salesRange.range[0]) +
                      "–" +
                      formatMoney(summary.salesRange.range[1])
                    : "No sales data yet"}
                </div>
                <div className={s.meta}>
                  <strong>
                    {summary.salesRange?.coveredCards || 0} of {summary.cards}{" "}
                    cards
                  </strong>{" "}
                  covered · Japan, 90 days
                </div>
              </div>
            </div>
            <DotNote>
              Exact card and condition only.{" "}
              {summary.salesRange?.coveredCards || 0} of {summary.cards} cards
              covered by sample sales. Cards you add aren’t verified by Pivota.
            </DotNote>
            {tab === "cards" && (
              <section className={s.section}>
                <div className={s.sectionHead}>
                  <h2>Cards</h2>
                  <span className={s.meta}>
                    Orders keep their reviewed identity and delivered cost.
                  </span>
                </div>
                <div className={s.box + " " + s.collectionTable}>
                  {collection.items.map((item, i) => {
                    const card = sampleCards.find(
                      (c) => c.card_id === item.unit.card_id,
                    );
                    const t = card ? tileFor(card) : null;
                    const order = orders.find(
                      (o) => o.order_reference === item.order_reference,
                    );
                    return (
                      <article
                        className={s.collectionRow}
                        key={item.order_reference || "added-" + i}
                        data-backing="proposed"
                      >
                        <ArtSlot name={t?.name || item.unit.card_id} small />
                        <div>
                          <Link
                            href={cardPath(
                              item.unit.card_id,
                              order?.conversationId,
                            )}
                          >
                            <strong>
                              {t?.name || item.unit.card_id} · {t?.rarity}
                            </strong>
                          </Link>
                          <div className={s.meta}>
                            {item.unit.card_id.split(":").slice(1, 3).join(" ")}{" "}
                            ·{" "}
                            {item.unit.grade_company === "RAW"
                              ? "raw " +
                                item.unit.condition_bucket.toUpperCase()
                              : item.unit.grade_company +
                                " " +
                                item.unit.grade_value}{" "}
                            ·{" "}
                            {item.source === "user_added"
                              ? "added by you"
                              : "order " + item.order_reference?.slice(-8)}
                          </div>
                        </div>
                        <span className={s.statusBadge}>
                          {order ? statusLabels[order.status] : "Added by you"}
                        </span>
                        <div>
                          <strong className={s.num}>
                            {item.paid?.total
                              ? formatMoney(item.paid.total, true)
                              : "Price not supplied"}
                          </strong>
                          <div className={s.meta}>
                            {item.source === "pivota_order"
                              ? "card + delivery"
                              : "optional, private"}
                          </div>
                        </div>
                        <div>
                          {item.recentSales ? (
                            <>
                              <strong>
                                {item.recentSales.last
                                  ? formatMoney(item.recentSales.last.amount)
                                  : "¥4,300–¥4,800"}
                              </strong>
                              <span className={s.meta}>
                                {" "}
                                · {item.recentSales.n} sample sales, Japan, 90
                                days
                              </span>
                            </>
                          ) : (
                            <span className={s.meta}>No sales data yet</span>
                          )}
                          {item.source === "user_added" && (
                            <button
                              className={s.textButton + " " + s.removeAdded}
                              onClick={() =>
                                preview.setAdded(
                                  preview.added.filter(
                                    (a) =>
                                      a !== item &&
                                      a.unit.unit_id !== item.unit.unit_id,
                                  ),
                                )
                              }
                            >
                              Remove added card
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                  {!collection.items.length && (
                    <p style={{ padding: 24 }}>
                      No cards yet. Sample orders and cards you add appear here.
                    </p>
                  )}
                </div>
                <p className={s.meta}>
                  Cards added by you are local previews and clear on reload.
                  Bought cards appear when you place a sample order and remain
                  linked to its status.
                </p>
                {collection.removed.map((o) => (
                  <p key={o.order_reference} className={s.warning}>
                    Order {o.order_reference.slice(-8)}{" "}
                    {statusLabels[o.status].toLowerCase()}. Its card was removed
                    from Collection.
                  </p>
                ))}
              </section>
            )}
            <section className={s.section}>
              <h2>Sets and groups</h2>
              <div className={s.groups}>
                <div className={s.box} data-backing="proposed">
                  <div className={s.sectionHead}>
                    <h3 className={s.editorial}>
                      Shiny Treasure ex · special art rares
                    </h3>
                    <span className={s.num}>
                      {
                        collection.items.filter(
                          (i) =>
                            i.unit.card_id.startsWith("ja:SV4A:") &&
                            sampleCards.find(
                              (c) => c.card_id === i.unit.card_id,
                            )?.rarity === "SAR",
                        ).length
                      }{" "}
                      / [N]
                    </span>
                  </div>
                  <div className={s.setProgress}>
                    <span />
                  </div>
                  <p className={s.meta}>
                    Set total N is a placeholder. Progress is illustrative until
                    an approved set contract exists.
                  </p>
                  <Link
                    href={
                      POKEMON_CHAT_PATH +
                      query +
                      (query ? "&" : "?") +
                      "ask=" +
                      encodeURIComponent(
                        "Find Japanese Shiny Treasure ex cards",
                      )
                    }
                  >
                    See the ones you’re missing
                  </Link>
                </div>
                <div className={s.box}>
                  <h3 className={s.editorial}>My Mew cards</h3>
                  <p>
                    {
                      collection.items.filter(
                        (i) =>
                          i.unit.card_id.includes("327/190") ||
                          i.unit.card_id.includes("347/190"),
                      ).length
                    }{" "}
                    cards
                  </p>
                  <p className={s.meta}>
                    Private paid amounts and orders stay out of embed previews.
                  </p>
                  <Link
                    className={s.button}
                    href={POKEMON_CHAT_PATH + "/embed-preview/collection"}
                  >
                    Preview collection embed
                  </Link>
                </div>
              </div>
            </section>
            <p className={s.meta} style={{ marginTop: 32 }}>
              Delivered costs are in HK$. Recent sample sales are for cards
              alone in ¥. Keep these figures separate; coverage is shown with
              the sales range.
            </p>
          </>
        )}
        {add && (
          <Modal title="Add a card you own" onClose={() => setAdd(false)}>
            <p className={s.meta}>
              Local preview only · ownership isn’t verified. Choose the exact
              condition of your own copy.
            </p>
            <form
              className={s.form}
              onSubmit={(e) => {
                e.preventDefault();
                const unit = unitFor(selected, {
                  grade_company: grade,
                  grade_value: grade === "RAW" ? "raw" : "10",
                  condition_bucket: grade === "RAW" ? condition : "graded",
                });
                if (!unit) return;
                const minor = Math.round(Number(paid) * 100);
                preview.setAdded([
                  ...preview.added,
                  {
                    ...SAMPLE,
                    unit,
                    source: "user_added",
                    ownership_verified: false,
                    groups: [],
                    paid: paid
                      ? {
                          total: { currency: "HKD", minor },
                          card: { currency: "HKD", minor },
                        }
                      : null,
                  },
                ]);
                setAdd(false);
              }}
            >
              <label>
                Exact card
                <select
                  aria-label="Exact card"
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {sampleCards.map((c) => (
                    <option value={c.card_id} key={c.card_id}>
                      {tileFor(c).name} · {c.rarity} · {c.collector_number}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Grade
                <select
                  aria-label="Grade"
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                >
                  <option value="RAW">Raw</option>
                  <option value="PSA">PSA 10 (your claim)</option>
                </select>
              </label>
              {grade === "RAW" && (
                <label>
                  Condition
                  <select
                    aria-label="Condition"
                    value={condition}
                    onChange={(e) => setCondition(e.target.value)}
                  >
                    <option value="a">A</option>
                    <option value="b">B</option>
                  </select>
                </label>
              )}
              <label>
                What you paid (HKD, optional and private)
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={paid}
                  onChange={(e) => setPaid(e.target.value)}
                />
              </label>
              <button className={s.primary}>Add local preview</button>
            </form>
          </Modal>
        )}
      </div>
    </Shell>
  );
}
