"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import type { Card, Conversation } from "@/lib/pokemon/types";
import {
  sampleCards,
  fixtureFor,
  tileFor,
  pricesFor,
  unitFor,
  formatMoney,
  SAMPLE,
} from "@/lib/pokemon/visual/adapter";
import { POKEMON_CHAT_PATH, pokemonApi as api } from "../pokemonClient";
import { Source } from "../PokemonCards";
import { Shell, ArtSlot, DotNote, Modal } from "./Shared";
import { PriceHistoryChart, MarketTable, RecentSales } from "./Market";
import { usePhysical, ReviewSheet, Breakdown, physicalMoney } from "./Physical";
import { usePreview } from "./PreviewContext";
import s from "./Visual.module.css";
export default function CardPage({ cardId }: { cardId: string }) {
  const params = useSearchParams(),
    router = useRouter(),
    desired = params.get("conversation");
  const [thread, setThread] = useState<Conversation | null>(null),
    [card, setCard] = useState<Card | null>(
      sampleCards.find((c) => c.card_id === cardId) || null,
    ),
    [ready, setReady] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [unitChoice, setUnitChoice] = useState("default"),
    [face, setFace] = useState("front"),
    [zoom, setZoom] = useState(false),
    [sheet, setSheet] = useState(false),
    [dot, setDot] = useState(false),
    [question, setQuestion] = useState("");
  const loaded = useRef<{ cardId: string; conversationId: string } | null>(
    null,
  );
  const preview = usePreview();
  const physical = usePhysical(thread?.id || null, thread?.version, sheet);
  const f = fixtureFor(cardId);
  const unit = unitFor(
    cardId,
    unitChoice === "b"
      ? { grade_company: "RAW", grade_value: "raw", condition_bucket: "b" }
      : unitChoice === "a"
        ? { grade_company: "RAW", grade_value: "raw", condition_bucket: "a" }
        : unitChoice === "psa"
          ? {
              grade_company: "PSA",
              grade_value: "10",
              condition_bucket: "graded",
            }
          : undefined,
  );
  const compatible = unit?.unit_id === unitFor(cardId)?.unit_id;
  const samplePrice = card ? pricesFor(card, unit) : null;
  const backendTarget = physical.state?.target;
  const exactBackendUnit =
    unit &&
    backendTarget?.card_id === cardId &&
    backendTarget.grade_company === unit.grade_company &&
    backendTarget.grade_value === unit.grade_value &&
    backendTarget.condition_bucket === unit.condition_bucket;
  const backendOffers = exactBackendUnit ? physical.state?.offers || [] : [];
  const lowestQuote = backendOffers
    .slice()
    .sort(
      (a, b) =>
        a.buyship.grand_total.subunit_amount -
        b.buyship.grand_total.subunit_amount,
    )[0];
  const price =
    samplePrice && exactBackendUnit
      ? {
          ...samplePrice,
          lowestDelivered: lowestQuote
            ? {
                total: {
                  currency: lowestQuote.buyship.grand_total.currency,
                  minor: lowestQuote.buyship.grand_total.subunit_amount,
                },
                destination: "HK",
                listings: backendOffers.length,
              }
            : null,
        }
      : samplePrice;
  const t = card ? tileFor(card) : null;
  const busy = pending || physical.pending;
  useEffect(() => {
    let active = true;
    // Updating the URL after our own selection must retain the completed
    // conversation and quotes, rather than start a competing restore request.
    if (
      desired &&
      loaded.current?.cardId === cardId &&
      loaded.current.conversationId === desired
    ) {
      setReady(true);
      return () => {
        active = false;
      };
    }
    loaded.current = null;
    setReady(false);
    setSheet(false);
    setThread(null);
    setCard(sampleCards.find((c) => c.card_id === cardId) || null);
    (async () => {
      try {
        await api("bootstrap", {});
        if (desired) {
          const value = await api<Conversation>("chat-get", { id: desired });
          if (!active) return;
          setThread(value);
          loaded.current = { cardId, conversationId: value.id };
          const found =
            value.messages
              .flatMap((m) => m.cards || [])
              .find((c) => c.card_id === cardId) ||
            value.target?.catalog_target;
          if (found?.card_id === cardId) setCard(found);
        }
        if (active) setReady(true);
      } catch (e) {
        if (!active) return;
        setError(e instanceof Error ? e.message : "Cannot restore this card.");
        setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [desired, cardId]);
  useEffect(() => {
    setSheet(false);
  }, [unitChoice, cardId, thread?.version]);
  async function selectAndMatch() {
    if (!card || busy || !ready || !compatible) return;
    setPending(true);
    setSheet(false);
    setError("");
    try {
      let value = thread;
      if (!value) {
        value = await api<Conversation>("chat-create", {});
        value = await api<Conversation>("chat-send", {
          id: value.id,
          version: value.version,
          text: "Show " + cardId,
        });
      }
      if (
        value.target?.card_id !== cardId ||
        value.workspace?.needs_reconfirmation
      ) {
        let latest = value.messages
          .filter((m) => m.role === "assistant" && m.status === "accepted" && !m.local)
          .at(-1);
        if (
          !latest?.cards?.some((c) => c.card_id === cardId) ||
          !latest.selectionAllowed
        ) {
          const evidence = value.messages.find((m) =>
            m.cards?.some((c) => c.card_id === cardId),
          );
          if (!evidence) {
            value = await api<Conversation>("chat-action", {
              id: value.id,
              version: value.version,
              action: { type: "ask", question: "Show " + cardId },
            });
          } else
            value = await api<Conversation>("chat-review-card", {
              conversation_id: value.id,
              message_id: evidence.id,
              card_id: cardId,
            });
          latest = value.messages
            .filter((m) => m.role === "assistant" && m.status === "accepted" && !m.local)
            .at(-1);
        }
        if (
          !latest?.selectionAllowed ||
          (latest.blockers?.[cardId] || []).length
        )
          throw new Error(
            "Current catalog evidence blocks selection. Review this card in chat.",
          );
        value = await api<Conversation>("chat-action", {
          id: value.id,
          version: value.version,
          action: { type: "select", card_id: cardId },
        });
      }
      const budget =
        value.target?.preferences.currency === "HKD"
          ? value.target.preferences.budget_minor
          : f?.budget_minor;
      const state = await api<import("./Physical").PhysicalState>(
        "physical/match",
        {
          conversation_id: value.id,
          version: value.version,
          budget_minor: budget ?? f?.budget_minor,
          desired_unit: f?.unit,
        },
      );
      setThread(value);
      physical.setState(state);
      loaded.current = { cardId, conversationId: value.id };
      window.history.replaceState(
        null,
        "",
        POKEMON_CHAT_PATH +
          "/card/" +
          encodeURIComponent(cardId) +
          "?conversation=" +
          value.id,
      );
      document
        .getElementById("listings")
        ?.scrollIntoView({ behavior: "smooth" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Current offers unavailable.");
    } finally {
      setPending(false);
    }
  }
  async function review(id: string) {
    const value = await physical.call("review", { native_id: id });
    if (value?.review) setSheet(true);
  }
  async function freshReview(nativeId?: string) {
    if (busy || !thread || !f || physical.state?.order) return;
    const budget = physical.state?.budget_minor ?? f.budget_minor;
    const reset = await physical.call("reset");
    if (!reset) return;
    const matched = await physical.call("match", {
      budget_minor: budget,
      desired_unit: f.unit,
    });
    if (!matched?.offers.length) return;
    const id =
      nativeId &&
      matched.offers.some(
        (q: { listing: { native_id: string } }) =>
          q.listing.native_id === nativeId,
      )
        ? nativeId
        : matched.offers[0].listing.native_id;
    await physical.call("review", { native_id: id });
    setSheet(true);
  }
  function chooseUnit(value: string) {
    setSheet(false);
    setUnitChoice(value);
    physical.setState((old) =>
      old ? { ...old, review: null, offers: [], target: null } : null,
    );
  }
  const matched = compatible && physical.state?.target?.card_id === cardId;
  const offers = matched ? physical.state?.offers || [] : [];
  const watch = () => {
    if (!unit) return;
    preview.setWatches([
      ...preview.watches.filter((w) => w.unit_id !== unit.unit_id),
      {
        ...SAMPLE,
        unit_id: unit.unit_id,
        markets: ["JP"],
        metric: "new_verified_sale",
        rule_version: 1,
        status: "preview",
      },
    ]);
    router.push(
      POKEMON_CHAT_PATH +
        "/watchlist" +
        (thread ? "?conversation=" + thread.id : ""),
    );
  };
  const compare = () => {
    if (!card) return;
    if (
      !preview.pins.some((c) => c.card_id === cardId) &&
      preview.pins.length < 3
    )
      preview.setPins([...preview.pins, card]);
    router.push(
      POKEMON_CHAT_PATH +
        "/compare" +
        (thread ? "?conversation=" + thread.id : ""),
    );
  };
  return (
    <Shell view="card">
      <div className={s.page + " " + s.cardPage}>
        <Link
          href={
            POKEMON_CHAT_PATH + (thread ? "?conversation=" + thread.id : "")
          }
        >
          ← Back to chat
        </Link>
        {!card ? (
          <p role="status">
            Card not available in this session. Open an exact result from chat.
          </p>
        ) : (
          <>
            <div className={s.cardHero}>
              <div className={s.cardArt}>
                <ArtSlot name={t!.name} face={face} />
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
                  <button onClick={() => setZoom(true)}>Zoom</button>
                </div>
                <p className={s.meta}>
                  Catalog art would show the design, not a specific listing.
                </p>
              </div>
              <div className={s.cardInfo}>
                <h1>{t!.name}</h1>
                <p className={s.meta}>
                  {t!.rarity} · {card.set_code} {card.collector_number} ·{" "}
                  {card.language === "ja" ? "Japanese" : card.language} ·{" "}
                  {card.card_id.split(":")[3] || "Finish not supplied"}
                </p>
                <details className={s.unitPicker}>
                  <summary>
                    Condition ·{" "}
                    {unit?.grade_company === "PSA"
                      ? "PSA 10"
                      : "Raw " + unit?.condition_bucket.toUpperCase()}
                  </summary>
                  <div className={s.seg} aria-label="Condition">
                    {[
                      ["a", "Raw · A"],
                      ["b", "Raw · B"],
                      ["psa", "PSA 10"],
                    ].map(([id, label]) => (
                      <button
                        disabled={busy}
                        key={id}
                        aria-pressed={
                          unitChoice === id ||
                          (unitChoice === "default" &&
                            ((f?.unit.grade_company === "PSA" &&
                              id === "psa") ||
                              f?.unit.condition_bucket === id))
                        }
                        onClick={() => chooseUnit(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className={s.meta}>
                    Each exact condition and grade has its own prices. Grade
                    claims are synthetic.
                  </p>
                </details>
                <div
                  className={s.stats}
                  data-backing={exactBackendUnit ? "current" : "proposed"}
                >
                  <div>
                    <div className={s.meta}>Last sold · Japan</div>
                    <div
                      className={s.num + " " + (price?.lastSold ? s.price : "")}
                    >
                      {price?.lastSold
                        ? formatMoney(price.lastSold.amount)
                        : "No sales data yet"}
                    </div>
                    <div className={s.meta}>
                      {price?.lastSold
                        ? "4 Oct · 12 sales in 90 days"
                        : "No covered sales for this exact unit"}
                    </div>
                  </div>
                  <div>
                    <div className={s.meta}>Typical sale · 90 days</div>
                    <div className={s.num}>
                      {price?.typical90d && "median" in price.typical90d
                        ? formatMoney(price.typical90d.median)
                        : "No sales data yet"}
                    </div>
                    <div className={s.meta}>
                      {price?.typical90d && "median" in price.typical90d
                        ? "12 sales · most between ¥4,375 and ¥4,675"
                        : "Exact condition and language only"}
                    </div>
                  </div>
                  <div>
                    <div className={s.meta}>Lowest delivered to Hong Kong</div>
                    <div className={s.num + " " + s.purple}>
                      {price?.lowestDelivered
                        ? formatMoney(price.lowestDelivered.total)
                        : compatible
                          ? "No listings right now"
                          : "No matching listings"}
                    </div>
                    <div className={s.meta}>
                      {price?.lowestDelivered
                        ? price.lowestDelivered.listings +
                          " listings · fees included"
                        : "No purchase review available"}
                    </div>
                  </div>
                </div>
                <div className={s.actions}>
                  <button
                    className={s.primary}
                    disabled={
                      busy ||
                      !ready ||
                      !compatible ||
                      !price?.lowestDelivered ||
                      !!physical.state?.order
                    }
                    onClick={() => void selectAndMatch()}
                  >
                    {matched
                      ? "Refresh listings"
                      : "Use this exact card · compare listings"}
                  </button>
                  <button onClick={watch}>Watch price</button>
                  <button onClick={compare}>Compare</button>
                </div>
                <DotNote>
                  {unit?.unit_id === "ja:SV4A:347/190:holo|RAW|raw|a" ? (
                    <>
                      Listings drifted down in this sample. Sales stayed between
                      ¥4,300 and ¥4,800.{" "}
                    </>
                  ) : (
                    <>
                      There isn’t enough covered sales evidence for this exact
                      unit.{" "}
                    </>
                  )}
                  <button className={s.textButton} onClick={() => setDot(true)}>
                    Ask a follow-up
                  </button>
                </DotNote>
              </div>
            </div>
            <PriceHistoryChart
              key={unit?.unit_id}
              unitId={unit?.unit_id || cardId}
            />
            <MarketTable unitId={unit?.unit_id || cardId} />
            <section className={s.section} id="listings" data-backing="current">
              <div className={s.sectionHead}>
                <h2>Listings</h2>
                <span className={s.meta}>
                  {unit?.grade_company === "PSA"
                    ? "PSA 10"
                    : `Raw · ${unit?.condition_bucket.toUpperCase() || "not resolved"}`}{" "}
                  · delivered to Hong Kong
                </span>
              </div>
              {!compatible ? (
                <p>No matching listings for this exact condition and grade.</p>
              ) : !f?.listings.some((l) => l.available) ? (
                <p>
                  No listings right now. This card cannot reach purchase review.
                </p>
              ) : !matched ? (
                <div className={s.box}>
                  <p>
                    Select this exact catalog card to compare current fixture
                    quotes. Selection is separate from purchase consent.
                  </p>
                  <button
                    className={s.primary}
                    disabled={busy || !ready || !!physical.state?.order}
                    onClick={() => void selectAndMatch()}
                  >
                    Use this exact card · compare listings
                  </button>
                </div>
              ) : (
                <>
                  {offers.map((quote, i) => (
                    <article
                      key={quote.listing.native_id}
                      className={s.box + " " + s.listing}
                    >
                      <div className={s.listingPhotos}>
                        <ArtSlot name={t!.name} role="listing_front" />
                        <ArtSlot name={t!.name} role="listing_back" />
                      </div>
                      <div>
                        <h3>Listing {i + 1}</h3>
                        <p className={s.meta}>
                          {unit?.grade_company === "PSA"
                            ? "PSA 10 · synthetic slab claim"
                            : `Condition ${unit?.condition_bucket.toUpperCase()} on the seller’s scale · raw`}
                        </p>
                        <p className={s.meta}>
                          Listed at {physicalMoney(quote.listing.ask)} · seller
                          location not shared
                        </p>
                        <p className={s.warning + " " + s.meta}>
                          The seller hasn’t shared photos of this card.
                        </p>
                        <p className={s.meta}>{quote.listing.native_id}</p>
                      </div>
                      <div>
                        <p>
                          <strong className={s.num} style={{ fontSize: 28 }}>
                            {physicalMoney(quote.buyship.grand_total, true)}
                          </strong>{" "}
                          <span className={s.meta}>delivered</span>
                        </p>
                        <details open={i === 0}>
                          <summary className={s.purple}>
                            Price breakdown
                          </summary>
                          <Breakdown quote={quote} />
                        </details>
                        <p className={s.meta}>
                          Quote expires {quote.buyship.expires_at}
                        </p>
                        {physical.state?.budget_minor !== null &&
                          quote.buyship.grand_total.subunit_amount >
                            (physical.state?.budget_minor ?? Infinity) && (
                            <p className={s.warning}>Over your budget</p>
                          )}
                        <button
                          className={s.primary}
                          disabled={
                            busy ||
                            !!physical.state?.order ||
                            Date.parse(quote.buyship.expires_at) <=
                              Date.parse(physical.state!.clock) ||
                            quote.buyship.grand_total.subunit_amount >
                              (physical.state?.budget_minor ?? Infinity)
                          }
                          onClick={() => void review(quote.listing.native_id)}
                        >
                          Buy · review Listing {i + 1}
                        </button>
                      </div>
                    </article>
                  ))}
                  {!offers.length && (
                    <p>
                      No listings right now. Refresh current quotes to continue.
                    </p>
                  )}
                </>
              )}
              <p className={s.meta}>
                Buy&Ship buys, ships and takes payment. Pivota coordinates the
                instruction. No real purchase occurs.
              </p>
              {physical.state?.order && (
                <Link
                  className={s.button}
                  href={
                    POKEMON_CHAT_PATH +
                    "/collection?conversation=" +
                    thread?.id +
                    "&tab=orders"
                  }
                >
                  View your sample order
                </Link>
              )}
              <p className={s.warning} role="status">
                {error || physical.error}
              </p>
            </section>
            <RecentSales unitId={unit?.unit_id || cardId} />
            <section className={s.section} data-backing="current">
              <details>
                <summary>
                  <strong>Details and sources</strong>
                </summary>
                <p>{card.card_id}</p>
                <Source
                  label="Catalog source"
                  value={card.provenance}
                  url={card.catalog_source_url}
                />
                <Source
                  label="Release source"
                  value={card.release_provenance}
                  url={card.release_source_url}
                />
                {card.current_illustrators?.map((c, i) => (
                  <Source
                    key={i}
                    label={c.value}
                    value={c.source_ref}
                    url={c.source_url}
                  />
                ))}
                {card.title_review && <p>{card.title_review.explanation}</p>}
                {card.identity_review && <p>{card.identity_review.reason}</p>}
                <p className={s.meta}>
                  Market panels use independent CS-01 synthetic observations.
                  They don’t authenticate any seller’s physical copy.
                </p>
              </details>
            </section>
            <div className={s.stickyBuy}>
              <button onClick={watch} aria-label="Watch price">
                ♡
              </button>
              <button onClick={() => setDot(true)}>Ask Pot</button>
              <button
                className={s.primary}
                disabled={
                  busy ||
                  !ready ||
                  !compatible ||
                  !price?.lowestDelivered ||
                  !!physical.state?.order
                }
                onClick={() => {
                  if (offers[0]) void review(offers[0].listing.native_id);
                  else void selectAndMatch();
                }}
              >
                {price?.lowestDelivered
                  ? "Buy from " + formatMoney(price.lowestDelivered.total)
                  : "No listings"}
              </button>
            </div>
          </>
        )}
        {sheet && card && physical.state && (
          <ReviewSheet
            key={physical.state.review?.review_id || "cleared"}
            state={physical.state}
            card={card}
            pending={physical.pending}
            error={physical.error}
            onCall={physical.call}
            onRefresh={(id) => void freshReview(id)}
            onClose={() => setSheet(false)}
            onOrdered={() => {
              setSheet(false);
              router.push(
                POKEMON_CHAT_PATH +
                  "/collection?conversation=" +
                  thread?.id +
                  "&tab=orders",
              );
            }}
          />
        )}
        {zoom && card && (
          <Modal title="Catalog art" onClose={() => setZoom(false)}>
            <ArtSlot name={t!.name} face={face} />
            <p className={s.meta}>
              Art pending rights. No authorized artwork has been supplied.
            </p>
          </Modal>
        )}
        {dot && (
          <Modal
            title={"About " + (t?.name || "this card")}
            onClose={() => setDot(false)}
          >
            <DotNote>
              {unit?.unit_id === "ja:SV4A:347/190:holo|RAW|raw|a" ? (
                <>
                  <p>
                    I can’t predict prices. In CS-01, listed asks moved from
                    about ¥5,200 to ¥4,700. Sample paid sales stayed between
                    ¥4,300 and ¥4,800.
                  </p>
                  <p>
                    The cheapest delivered fixture is HK$283, and the seller
                    hasn’t shared photos.
                  </p>
                </>
              ) : (
                <p>
                  No sales data yet for this exact unit. I can help inspect its
                  catalog evidence in chat.
                </p>
              )}
            </DotNote>
            <form
              className={s.composeForm}
              style={{ marginTop: 24 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (question.trim())
                  router.push(
                    POKEMON_CHAT_PATH +
                      (thread ? "?conversation=" + thread.id + "&" : "?") +
                      "ask=" +
                      encodeURIComponent(question),
                  );
              }}
            >
              <label className={s.srOnly} htmlFor="dot-question">
                Ask Pot a follow-up
              </label>
              <input
                id="dot-question"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask a follow-up…"
              />
              <button className={s.primary} disabled={!question.trim()}>
                Send
              </button>
            </form>
          </Modal>
        )}
      </div>
    </Shell>
  );
}
