"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { Search, Columns2, Bell, Package } from "lucide-react";
import type { Card } from "@/lib/pokemon/types";
import type {
  ResultTile as Tile,
  SampleTag,
} from "@/lib/pokemon/visual/view-models";
import { SAMPLE, formatMoney, tileFor } from "@/lib/pokemon/visual/adapter";
import { POKEMON_CHAT_PATH } from "../pokemonClient";
import { usePreview } from "./PreviewContext";
import s from "./Visual.module.css";
export const cardPath = (
  id: string,
  conversation?: string | null,
  message?: string,
) =>
  POKEMON_CHAT_PATH +
  "/card/" +
  encodeURIComponent(id) +
  (conversation
    ? "?conversation=" +
      encodeURIComponent(conversation) +
      (message ? "&message=" + encodeURIComponent(message) : "")
    : "");
export function Modal({
  title,
  onClose,
  children,
  badge,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  badge?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const prior = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => {
      prior?.isConnected && prior.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={s.dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className={s.dialogHead}>
        <h2>{title}</h2>
        {badge && <span className={s.sample}>{badge}</span>}
        <button aria-label={"Close " + title} onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function SamplePill({ model = SAMPLE }: { model?: SampleTag }) {
  const [open, setOpen] = useState(false);
  if (!model.sample) return null;
  return (
    <>
      <button className={s.sample} onClick={() => setOpen(true)}>
        Sample data
      </button>
      {open && (
        <Modal title="About this data" onClose={() => setOpen(false)}>
          <p>
            Prices and sales here are made up for the demo. Listings and orders
            are practice runs. Nothing is bought.
          </p>
          <p>
            CS-01 is a separate synthetic chart dataset, dated 10 October 2026.
            It is independent of the five purchase scenarios.
          </p>
          <p>
            Only sales with payment proof belong in a real sold series. A
            listing that disappears is never counted as a sale.
          </p>
          <p>
            Japan, Hong Kong and US are illustrative market scopes, not inferred
            from card language or currency. The typical-sale threshold of 10 and
            stale threshold of 72 hours are design placeholders.
          </p>
          <p>
            Card art and seller photos need authorized media. Watch targets and
            user-added cards are local previews and clear when you reload.
          </p>
        </Modal>
      )}
    </>
  );
}
export type View =
  "chat" | "card" | "compare" | "watchlist" | "collection" | "saved";
export function Shell({ view, children }: { view: View; children: ReactNode }) {
  const params = useSearchParams(),
    router = useRouter(),
    preview = usePreview();
  const [ask, setAsk] = useState("");
  const conversation = params.get("conversation");
  const query = conversation
    ? "?conversation=" + encodeURIComponent(conversation)
    : "";
  const nav = [
    ["Discover", "", Search],
    ["Compare", "/compare", Columns2],
    ["Watchlist", "/watchlist", Bell],
    ["Collection", "/collection", Package],
  ] as const;
  const active =
    view === "chat" || view === "card"
      ? "Discover"
      : view === "saved"
        ? "Watchlist"
        : view[0].toUpperCase() + view.slice(1);
  return (
    <main
      className={
        s.root +
        " " +
        (view === "chat" ? s.chatScreen : "") +
        " " +
        (params.get("annotations") === "1" ? s.annotations : "")
      }
    >
      <header className={s.bar}>
        <Link
          href={POKEMON_CHAT_PATH + query}
          className="pv-lockup"
          aria-label="Pivota home"
        >
          <span
            className="pv-logo pv-logo--purple pv-logo--sm"
            aria-hidden="true"
          />
          <span className="pv-wordmark pv-wordmark--sm">Pivota</span>
        </Link>
        <span className={s.mobileTitle}>
          {view === "chat" && <span className={s.dot}>Pot</span>}
          {view === "card" ? "Card" : active}
        </span>
        <form
          className={s.search}
          onSubmit={(e) => {
            e.preventDefault();
            if (ask.trim())
              router.push(
                POKEMON_CHAT_PATH +
                  query +
                  (query ? "&" : "?") +
                  "ask=" +
                  encodeURIComponent(ask.trim()),
              );
          }}
        >
          <Search size={18} aria-hidden="true" />
          <label className={s.srOnly} htmlFor="top-ask">
            Search a card, or ask Pot
          </label>
          <input
            id="top-ask"
            value={ask}
            onChange={(e) => setAsk(e.target.value)}
            placeholder="Search a card, or ask Pot anything"
          />
        </form>
        <nav className={s.nav} aria-label="Collector navigation">
          {nav.map(([label, path]) => (
            <Link
              key={label}
              href={POKEMON_CHAT_PATH + path + query}
              aria-current={active === label ? "page" : undefined}
            >
              {label}
              {label === "Compare" && preview.pins.length > 0
                ? " · " + preview.pins.length
                : ""}
            </Link>
          ))}
        </nav>
        {preview.environment === "google-cloud-test" && (
          <span className={s.backendBadge}>Cloud test</span>
        )}
        <SamplePill />
      </header>
      {children}
      <nav className={s.bottom} aria-label="Mobile collector navigation">
        {nav.map(([label, path, Icon]) => (
          <Link
            key={label}
            href={POKEMON_CHAT_PATH + path + query}
            aria-current={active === label ? "page" : undefined}
          >
            <Icon size={19} aria-hidden="true" />
            {label}
          </Link>
        ))}
      </nav>
    </main>
  );
}
export function ArtSlot({
  name,
  role = "catalog_art",
  small = false,
  face = "front",
}: {
  name: string;
  role?: "catalog_art" | "listing_front" | "listing_back" | "slab" | "missing";
  small?: boolean;
  face?: string;
}) {
  const caption =
    role === "listing_front"
      ? "Seller photo pending · front"
      : role === "listing_back"
        ? "Seller photo pending · back"
        : "Art pending rights" + (face === "back" ? " · back" : "");
  return (
    <div
      className={s.art + (small ? " " + s.artSmall : "")}
      role="img"
      aria-label={name + " · " + caption}
      data-backing="dependency"
    >
      <span>{caption}</span>
    </div>
  );
}
export function ResultTile({
  card,
  onOpen,
  onSave,
  saved = false,
  disabled = false,
  reason,
}: {
  card: Card;
  onOpen: () => void;
  onSave?: () => void;
  saved?: boolean;
  disabled?: boolean;
  reason?: string;
}) {
  const t = tileFor(card),
    { pins, setPins } = usePreview();
  const pinned = pins.some((c) => c.card_id === card.card_id);
  return (
    <article
      className={s.tile}
      data-card-id={card.card_id}
      data-sample={t.sample}
      data-backing="current"
    >
      <span className={s.badge}>
        {t.rarity}
        {t.unit?.grade_company === "PSA" ? " · PSA 10" : ""}
      </span>
      <button
        className={s.tileLink}
        style={{
          border: 0,
          padding: 0,
          width: "100%",
          display: "block",
          textAlign: "left",
          background: "none",
        }}
        onClick={onOpen}
        disabled={disabled}
        aria-label={"View " + t.name + " " + t.rarity}
      >
        <ArtSlot name={t.name} />
        <h3>
          {t.name}
          {t.rarity === "SSR" ? " · SSR" : t.rarity === "SAR" ? " · SAR" : ""}
        </h3>
      </button>
      <div className={s.meta}>{t.meta}</div>
      <p>
        {t.delivered ? (
          <>
            <span className={s.num}>{formatMoney(t.delivered.total)}</span>{" "}
            <span className={s.meta}>delivered to HK</span>
          </>
        ) : (
          <span className={s.meta}>
            {t.unit ? "No listings right now" : "No delivered price yet"}
          </span>
        )}
      </p>
      <div className={s.meta}>{t.soldLine || "No sales data yet"}</div>
      {reason && <p className={s.meta}>{reason}</p>}
      <div className={s.actions}>
        {onSave && (
          <button
            aria-label={(saved ? "Unsave " : "Save ") + t.name + " " + t.rarity}
            aria-pressed={saved}
            disabled={disabled}
            onClick={onSave}
          >
            {saved ? "Saved ✓" : "Save"}
          </button>
        )}
        <button
          aria-label={
            (pinned ? "Remove from compare " : "Compare ") +
            t.name +
            " " +
            t.rarity
          }
          aria-pressed={pinned}
          disabled={disabled || (!pinned && pins.length >= 3)}
          onClick={() =>
            setPins(
              pinned
                ? pins.filter((c) => c.card_id !== card.card_id)
                : [...pins, card],
            )
          }
        >
          {pinned ? "Pinned ✓" : "Compare"}
        </button>
      </div>
    </article>
  );
}
export function DotNote({ children }: { children: ReactNode }) {
  return (
    <aside className={s.dotNote}>
      <span className={s.dot}>Pot</span>
      <div>{children}</div>
    </aside>
  );
}
