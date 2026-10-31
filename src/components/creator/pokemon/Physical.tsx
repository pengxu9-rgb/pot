"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { Card } from "@/lib/pokemon/types";
import {
  formatMoney,
  tileFor,
  type OrderRecord,
} from "@/lib/pokemon/visual/adapter";
import { pokemonApi, POKEMON_CHAT_PATH } from "../pokemonClient";
import { Modal, ArtSlot } from "./Shared";
import s from "./Visual.module.css";
export type PhysicalMoney = {
  currency: "HKD" | "JPY" | "USD";
  subunit_amount: number;
};
export type Quote = {
  card_id: string;
  unit_id: string;
  listing: { native_id: string; ask: PhysicalMoney };
  buyship: {
    quote_id: string;
    expires_at: string;
    grand_total: PhysicalMoney;
    components: Record<string, PhysicalMoney>;
  };
};
export type PhysicalState = {
  target: {
    card_id: string;
    condition_bucket: string;
    grade_company: string;
    grade_value: string;
  } | null;
  budget_minor: number | null;
  offers: Quote[];
  excluded_offers: { native_id: string; reason: string }[];
  review: {
    review_id: string;
    quote: Quote;
    identity: {
      card_id: string;
      condition_bucket: string;
      grade_company: string;
      grade_value: string;
    };
  } | null;
  order: Omit<OrderRecord, "conversationId"> | null;
  clock: string;
};
export const physicalMoney = (m: PhysicalMoney, decimals = false) =>
  formatMoney({ currency: m.currency, minor: m.subunit_amount }, decimals);
export const statusLabels: Record<string, string> = {
  instruction_received: "Sent to Buy&Ship",
  purchased: "Bought",
  dispatched: "On its way",
  delivered: "Delivered",
  cancelled: "Cancelled",
  fulfillment_failed: "Couldn’t complete",
  refunded: "Refunded",
};
export const transitions: Record<string, string[]> = {
  instruction_received: ["purchased", "cancelled", "fulfillment_failed"],
  purchased: ["dispatched", "fulfillment_failed", "refunded"],
  dispatched: ["delivered", "fulfillment_failed"],
  fulfillment_failed: ["refunded"],
  delivered: [],
  cancelled: [],
  refunded: [],
};
export function usePhysical(
  conversationId: string | null,
  version: number | undefined,
  reviewVisible: boolean,
) {
  const [state, setState] = useState<PhysicalState | null>(null),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const current = useRef({ conversationId, version }),
    flight = useRef<Promise<void> | null>(null),
    mutationWaiting = useRef(false),
    mounted = useRef(true);
  current.current = { conversationId, version };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const call = useCallback(
    async (
      operation: string,
      body: Record<string, unknown> = {},
      v = version,
      id = conversationId,
    ) => {
      if (!id || v === undefined) return null;
      const mutation = operation !== "state";
      if (!mutation && (flight.current || mutationWaiting.current)) return null;
      if (mutation) {
        if (mutationWaiting.current) return null;
        mutationWaiting.current = true;
        setPending(true);
        if (flight.current) {
          // Cloud reads can take several seconds. Keep the user's operation
          // instead of dropping it when a background poll owns the request.
          await flight.current;
          if (
            !mounted.current ||
            current.current.conversationId !== id ||
            current.current.version !== v
          ) {
            mutationWaiting.current = false;
            if (mounted.current) setPending(false);
            return null;
          }
        }
      }
      let release!: () => void;
      const settled = new Promise<void>((resolve) => {
        release = resolve;
      });
      flight.current = settled;
      setError("");
      try {
        const response = await fetch(
          "/api/creator-agent/pokemon-collector/physical/" + operation,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-Collector-Intent": "decision",
            },
            body: JSON.stringify({ conversation_id: id, version: v, ...body }),
          },
        );
        const value = await response.json();
        if (!response.ok) {
          if (
            value.state &&
            current.current.conversationId === id &&
            current.current.version === v
          )
            setState(value.state);
          throw new Error(value.error || "Local fixture unavailable");
        }
        if (
          current.current.conversationId === id &&
          current.current.version === v
        )
          setState(value);
        return value;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Local fixture unavailable");
        if (["confirm", "match", "review"].includes(operation))
          setState((old) => (old ? { ...old, review: null } : null));
        return null;
      } finally {
        if (flight.current === settled) flight.current = null;
        release();
        if (mutation) {
          mutationWaiting.current = false;
          if (mounted.current) setPending(false);
        }
      }
    },
    [conversationId, version],
  );
  useEffect(() => {
    setState(null);
    if (conversationId && version !== undefined) void call("state");
  }, [conversationId, version, call]);
  useEffect(() => {
    if (
      !reviewVisible ||
      !state?.review?.review_id ||
      state.order ||
      Date.parse(state.review.quote.buyship.expires_at) <=
        Date.parse(state.clock)
    )
      return;
    const timer = setInterval(() => void call("state"), 3000);
    const refresh = () => void call("state");
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [
    reviewVisible,
    state?.review?.review_id,
    state?.review?.quote.buyship.expires_at,
    state?.clock,
    state?.order,
    call,
  ]);
  return { state, setState, pending, error, call };
}
export function Breakdown({ quote }: { quote: Quote }) {
  const labels: Record<string, string> = {
    items: "Card",
    local_shipping: "Local shipping",
    international_shipping: "International shipping",
    duties: "Duties",
    bns_service_fee: "Buy&Ship fee",
  };
  return (
    <dl className={s.breakdown}>
      {Object.entries(quote.buyship.components).map(([name, m]) => (
        <div key={name}>
          <dt>{labels[name] || name}</dt>
          <dd>{physicalMoney(m, true)}</dd>
        </div>
      ))}
    </dl>
  );
}
export function ReviewSheet({
  state,
  card,
  onClose,
  onCall,
  pending,
  error,
  onOrdered,
  onRefresh,
}: {
  state: PhysicalState;
  card: Card;
  onClose: () => void;
  onCall: (
    operation: string,
    body?: Record<string, unknown>,
  ) => Promise<PhysicalState | null>;
  pending: boolean;
  error: string;
  onOrdered: () => void;
  onRefresh: (nativeId?: string) => void;
}) {
  const [consentBinding, setConsentBinding] = useState<string | null>(null),
    [openedAt] = useState(Date.now()),
    [now, setNow] = useState(Date.now());
  const review = state.review;
  const binding = JSON.stringify([
    review?.review_id,
    review?.identity,
    review?.quote,
    state.target,
    state.budget_minor,
  ]);
  const initialBinding = useRef(binding);
  const changed = !!review && binding !== initialBinding.current;
  const consent = consentBinding === binding && !changed;
  const setConsent = (checked: boolean) =>
    setConsentBinding(checked ? binding : null);
  useEffect(() => setConsentBinding(null), [binding]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const remaining = review
    ? Math.max(
        0,
        Math.floor(
          (Date.parse(review.quote.buyship.expires_at) -
            Date.parse(state.clock) -
            (now - openedAt)) /
            1000,
        ),
      )
    : 0;
  const expired = !review || remaining <= 0;
  useEffect(() => {
    if (expired || pending) setConsentBinding(null);
  }, [expired, pending]);
  const t = tileFor(card);
  return (
    <Modal title="Review your order" badge="Sample order" onClose={onClose}>
      <div className={s.reviewItem}>
        <ArtSlot name={t.name} small />
        <div>
          <strong>
            {t.name} · {t.rarity}
          </strong>
          <div className={s.meta}>{t.meta}</div>
          <div className={s.meta}>
            {review?.quote.listing.native_id || "Review cleared"} · no seller
            photos
          </div>
        </div>
      </div>
      <div className={s.delivery}>
        <span>To Hong Kong · standard delivery</span>
        <span className={s.meta}>A change needs a new quote</span>
      </div>
      {review && (
        <>
          <Breakdown quote={review.quote} />
          <div className={s.total}>
            <strong>Total</strong>
            <span className={s.num}>
              {physicalMoney(review.quote.buyship.grand_total, true)}
            </span>
          </div>
          <p className={s.meta}>
            Price held for {Math.floor(remaining / 60)}:
            {String(remaining % 60).padStart(2, "0")} more
          </p>
          <details>
            <summary>Exact review binding</summary>
            <p className={s.meta}>
              {review.identity.card_id}
              <br />
              {review.quote.unit_id}
              <br />
              {review.quote.listing.native_id}
              <br />
              {review.quote.buyship.quote_id}
              <br />
              Expires {review.quote.buyship.expires_at}
            </p>
          </details>
        </>
      )}
      {changed && (
        <div className={s.banner}>
          <p>
            The listing, condition or total changed. Your tick was cleared.
            Please review the current quote again.
          </p>
          <button
            disabled={pending}
            onClick={() =>
              void onCall("review", {
                native_id: review!.quote.listing.native_id,
              })
            }
          >
            Review current quote
          </button>
        </div>
      )}
      {expired && (
        <p className={s.warning} role="status">
          This price is no longer held. Your tick was cleared. Close this sheet
          and get a fresh price.
          <button
            disabled={pending}
            onClick={() => onRefresh(review?.quote.listing.native_id)}
          >
            Get fresh price
          </button>
        </p>
      )}
      <p className={s.meta}>
        Buy&Ship buys this card, ships it and takes payment on their side.
        Buy&Ship is the merchant of record. In this demo, nothing is bought.
      </p>
      <form
        id="physical-confirm-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!consent || expired || pending || !review) return;
          setConsent(false);
          const value = await onCall("confirm", {
            review_id: review.review_id,
            explicit_confirmation: true,
          });
          if (value?.order) onOrdered();
        }}
      >
        <label className={s.consent}>
          <input
            type="checkbox"
            checked={consent && !expired}
            disabled={pending || expired || changed}
            onChange={(e) => setConsent(e.target.checked)}
          />
          I’ve checked the card, condition, total and delivery.
        </label>
        <button
          className={s.primary}
          disabled={pending || expired || changed || !consent}
        >
          Place sample order
          {review
            ? " · " + physicalMoney(review.quote.buyship.grand_total, true)
            : ""}
        </button>
      </form>
      <div className={s.actions}>
        <button
          className={s.textButton}
          disabled={pending}
          onClick={() => {
            setConsent(false);
            void onCall("expire");
          }}
        >
          Demo: let the price hold run out
        </button>
        <button
          className={s.textButton}
          disabled={pending}
          onClick={() => {
            setConsent(false);
            onClose();
          }}
        >
          Change listing · review again
        </button>
      </div>
      <p role="status" className={s.warning}>
        {error}
      </p>
    </Modal>
  );
}
export function OrderTimeline({
  order,
  pending = false,
  onStatus,
}: {
  order: OrderRecord;
  pending?: boolean;
  onStatus?: (status: string) => void;
}) {
  const steps = [
    "instruction_received",
    "purchased",
    "dispatched",
    "delivered",
  ];
  const name = tileFor({
    card_id: order.instruction.card_id,
    name: order.instruction.card_id,
    language: "ja",
    set_code: order.instruction.card_id.split(":")[1],
    collector_number: order.instruction.card_id.split(":")[2],
  }).name;
  return (
    <article className={s.order} id="physical-order" data-backing="current">
      <div className={s.actions}>
        <h2>Order {order.order_reference.slice(-8).toUpperCase()}</h2>
        <span className={s.sample}>Sample order</span>
      </div>
      <span className={s.meta}>Status</span>
      <h1>{statusLabels[order.status] || order.status}</h1>
      <div className={s.timeline}>
        {steps.map((k, i) => (
          <div key={k} data-reached={order.events.some((e) => e.status === k)}>
            {["Ordered", "Bought", "Shipped", "Delivered"][i]}
          </div>
        ))}
      </div>
      <div className={s.box + " " + s.reviewItem}>
        <ArtSlot name={name} small />
        <div style={{ flex: 1 }}>
          <strong>{name}</strong>
          <div className={s.meta}>{order.instruction.unit_id}</div>
          <div className={s.meta}>To Hong Kong</div>
        </div>
        <strong className={s.num}>
          {formatMoney(
            { currency: "HKD", minor: order.instruction.total.subunit_amount },
            true,
          )}
        </strong>
      </div>
      {order.events
        .slice()
        .reverse()
        .map((e) => (
          <div className={s.delivery} key={e.sequence}>
            <span>{statusLabels[e.status]}</span>
            <span className={s.meta}>Fixture update from Buy&Ship</span>
          </div>
        ))}
      <p className={s.meta}>
        Buy&Ship handles payment, delivery and refunds. Instruction receipt is
        not proof of payment or purchase. The order keeps the exact card and
        price you reviewed.
      </p>
      {onStatus && (
        <div className={s.actions}>
          {transitions[order.status]?.map((status) => (
            <button
              disabled={pending}
              key={status}
              onClick={() => onStatus(status)}
            >
              Simulate {status.replaceAll("_", " ")}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}
