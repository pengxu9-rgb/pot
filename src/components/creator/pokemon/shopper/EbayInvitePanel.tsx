"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowUpRight, Search } from "lucide-react";
import Link from "next/link";
import EbayListingPhotos from "./EbayListingPhotos";
const { listingPhotoUrl } = require("@/lib/pokemon/listingEvidence.cjs");
import styles from "./EbayInvitePanel.module.css";
import pot from "./MobileAgent.module.css";

const endpoint = "/api/creator-agent/pokemon-collector/ebay-invite-offers";
const freshnessMs = 5 * 60 * 1000;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const checkedAt = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

type Offer = { title: string; priceMinor: number; url: string; condition?: string; photoUrls?: string[] };
type Results = { mode: "synthetic" | "live"; offers: Offer[]; observedAt: string };
type SearchState =
  | { status: "ready" }
  | { status: "searching" }
  | { status: "failed"; message: string }
  | { status: "expired" }
  | { status: "results"; query: string; results: Results };

function listingUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && ["www.ebay.com", "ebay.com"].includes(url.host) &&
        !url.username && !url.password && url.pathname.startsWith("/itm/")) return url.href;
  } catch {
    return undefined;
  }
}

function isOffer(value: unknown): value is Offer {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<Offer>;
  return typeof row.title === "string" && !!row.title && typeof row.priceMinor === "number" &&
    Number.isSafeInteger(row.priceMinor) && row.priceMinor >= 0 && typeof row.url === "string" &&
    (row.condition === undefined || typeof row.condition === "string") &&
    (row.photoUrls === undefined || Array.isArray(row.photoUrls) && row.photoUrls.length <= 8 &&
      row.photoUrls.every(url => listingPhotoUrl(url, "ebay_us")));
}

function parseResults(value: unknown): Results | null {
  if (!value || typeof value !== "object") return null;
  const result = value as Partial<Results>;
  if ((result.mode !== "synthetic" && result.mode !== "live") || !Array.isArray(result.offers) ||
      !result.offers.every(isOffer) || typeof result.observedAt !== "string" ||
      !Number.isFinite(Date.parse(result.observedAt))) return null;
  return { mode: result.mode, offers: result.offers, observedAt: result.observedAt };
}

function errorMessage(status: number) {
  if (status === 400) return "Enter a Pokémon card name or collector number and try again.";
  if (status === 401 || status === 403 || status === 404) return "This eBay search is unavailable for your account.";
  if (status === 429) return "Too many searches. Wait a moment and try again.";
  return "eBay search is temporarily unavailable. Try again in a moment.";
}

export default function EbayInvitePanel({ mode }: { mode: Results["mode"] }) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ status: "ready" });
  const request = useRef<AbortController | null>(null);
  const searching = state.status === "searching";

  useEffect(() => {
    const clear = () => {
      request.current?.abort();
      request.current = null;
      flushSync(() => {
        setQuery("");
        setState({ status: "ready" });
      });
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    return () => {
      request.current?.abort();
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  useEffect(() => {
    if (state.status !== "results") return;
    const expiresAt = Math.min(Date.now(), Date.parse(state.results.observedAt)) + freshnessMs;
    const expire = () => setState((current) => current === state ? { status: "expired" } : current);
    const timer = window.setTimeout(expire, Math.max(0, expiresAt - Date.now()));
    const checkFreshness = () => {
      if (!document.hidden && Date.now() >= expiresAt) expire();
    };
    document.addEventListener("visibilitychange", checkFreshness);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkFreshness);
    };
  }, [state]);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = query.trim();
    if (!term || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ status: "searching" });

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Collector-Intent": "decision" },
        body: JSON.stringify({ query: term }),
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setState({ status: "failed", message: errorMessage(response.status) });
        return;
      }
      const results = parseResults(await response.json());
      if (controller.signal.aborted) return;
      if (results?.mode === mode) setState({ status: "results", query: term, results });
      else setState({ status: "failed", message: errorMessage(502) });
    } catch {
      if (!controller.signal.aborted) setState({ status: "failed", message: errorMessage(502) });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <span className={pot.wordmark}>
          <span className={pot.dot} aria-hidden="true"><span /><span /></span>
          Pot
        </span>
        <Link className={styles.back} href="/creator/pokemon-collector/shopper" prefetch={false}>
          <ArrowLeft size={16} aria-hidden="true" /> Back to Pot
        </Link>
      </header>

      <section className={styles.panel} aria-labelledby="ebay-search-heading">
        <div className={styles.intro}>
          <h1 id="ebay-search-heading">Search eBay US</h1>
          {mode === "synthetic" && <p className={styles.synthetic}>Synthetic test data</p>}
          <p>Find Pokémon card listings and see their asking prices in USD. Check shipping and current availability on eBay.</p>
        </div>
        <form className={styles.form} method="post" onSubmit={search}>
          <label htmlFor="ebay-card-query">Pokémon card</label>
          <div className={styles.formRow}>
            <input id="ebay-card-query" type="search" name="query" value={query}
              onChange={(event) => setQuery(event.target.value)} placeholder="Pikachu 025/165"
              autoComplete="off" spellCheck={false} maxLength={120} disabled={searching} required />
            <button type="submit" disabled={searching || !query.trim()}>
              <Search size={17} aria-hidden="true" /> {searching ? "Searching…" : "Search eBay"}
            </button>
          </div>
        </form>
        {searching && <p className={styles.message} role="status">Searching eBay US…</p>}
        {state.status === "failed" && <p className={`${styles.message} ${styles.error}`} role="alert">{state.message}</p>}
        {state.status === "expired" && <p className={styles.message} role="status">Search again for current listings.</p>}
        {state.status === "results" && <OfferResults query={state.query} results={state.results} />}
      </section>
    </main>
  );
}

function OfferResults({ query, results }: { query: string; results: Results }) {
  const { offers, mode, observedAt } = results;
  const synthetic = mode === "synthetic";

  return (
    <section className={styles.results} aria-labelledby="ebay-offers-heading">
      <h2 id="ebay-offers-heading">Results for “{query}”</h2>
      <p className={styles.resultMeta} role="status">
        {offers.length ? `${offers.length} ${offers.length === 1 ? "listing" : "listings"}` : "No listings found. Try adding a set name or collector number."}
        {!synthetic && offers.length > 0 && <> · Checked <time dateTime={observedAt}>{checkedAt.format(new Date(observedAt))} UTC</time></>}
      </p>
      {offers.length > 0 && <ul className={styles.list}>
        {offers.map((offer, index) => {
          const url = synthetic ? undefined : listingUrl(offer.url);
          return (
            <li key={`${index}:${offer.url}`} className={styles.offer}>
              <div className={styles.offerDetails}>
                <h3>{offer.title}</h3>
                {offer.condition && <p>{offer.condition}</p>}
                {url && <a className={styles.listingLink} href={url} target="_blank" rel="noopener noreferrer"
                  aria-label={`View ${offer.title} on eBay (opens in a new tab)`}>
                  View on eBay <ArrowUpRight size={16} aria-hidden="true" />
                </a>}
                {url && <EbayListingPhotos key={observedAt+url} offer={{url,photoUrls:offer.photoUrls}}/>}
              </div>
              <div className={styles.price}>
                <strong>{usd.format(offer.priceMinor / 100)}</strong>
                <span>USD item price</span>
              </div>
            </li>
          );
        })}
      </ul>}
    </section>
  );
}
