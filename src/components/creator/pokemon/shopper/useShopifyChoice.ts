"use client";
import {useCallback, useEffect, useRef, useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {CommerceTransport, Offer} from "@/lib/pokemon/commerceTypes";
import type {ShopifyChoiceDestination, ShopifyChoiceResponse} from "./shopifyChoiceTypes";

const {fingerprint, validateResponse, validateBns} = require("@/lib/pokemon/shopifyBuying.cjs");
const {comparisonAssessment} = require("@/lib/pokemon/comparisonQuality.cjs");
// A saved choice the hub now sets aside (the shopper changed the grade, say, or the listing sold): its assessment,
// or null. The server can't tell, since it doesn't know the grade asked for, so the panel offers no buying for it.
// The listing as Pot knows it now: the offer the server just returned; else Pot's last read for this choice; else the
// hub's own row for the listing. One rule for the filters (lastRead) and for the buying checks (setAside, offerKnown),
// so they never judge different reads (review 2026-12-11, verlog1: after another tab moved the version on, the
// filters judged an "unavailable" read while the buying checks fell back to an older "available" row).
// - Pot's read of the exact listing beats a search row, however new: the search index can lag the listing (a store
//   retitles PSA 10 to PSA 9; get_product says 9, search still 10), and observed_at is when Pot asked, not how fresh
//   Shopify's answer is. Where the read sets the listing aside, the panel offers Refresh this listing instead, which
//   reads it again (review 2026-12-11, newest1: a newer search row brought the buying buttons back for a listing the
//   read set aside, and the server refused them each time; a row stamped in the future beat every later read).
// - Lag argues only against a row that says the listing fits. A row newer than the read that says it isn't available
//   (sold, withdrawn, stock unknown) still decides, so the panel offers no buying while the hub shows it sold
//   (review 2026-12-11, readsrc1: a read that fitted kept Buy from the store and Use Buy&Ship up beside a newer sold
//   row; only the server refused). A row stamped more than a minute ahead of this clock never counts as newer.
// - The last read outlives the panel releasing the offer (60 s, a hidden tab) and version moves (a tab hidden while a
//   read came back, a failed action's resync, another tab): otherwise the older search row would decide again
//   (reviews 2026-12-10, 2026-12-11).
// - It is kept per choice id: the server gives every select a new one (shopifyBuyingServer), so a read is never
//   another listing's. Merchant, product and variant are checked too.
// - After a page reload the server returns only the saved reference: the hub's own row decides, as the hub shows it;
//   with no row and no read, Pot doesn't know yet whether the listing fits, and the panel offers only a refresh
//   (2026-12-10: after a reload the panel offered buying for a listing the search sets aside).
type Seen = {listing: string; offer: Offer} | null;
type Choice = NonNullable<ShopifyChoiceResponse["choice"]>;
const listingKey = (choice: Choice) => `${choice.choice_id}:${choice.merchant_id}:${choice.product_id}:${choice.variant_id}`;
function remember(seen: {current: Seen}, value: ShopifyChoiceResponse) {
  if (!value.choice) seen.current = null;
  else if (value.offer) seen.current = {listing: listingKey(value.choice), offer: value.offer};
}
const hubRow = (choice: Choice, offers: Offer[]) => offers.find(row => row.source === "shopify" && row.card_id === choice.card_id &&
  row.shopify_catalog?.merchant_id === choice.merchant_id && row.shopify_catalog?.product_id === choice.product_id &&
  row.shopify_catalog?.variant_id === choice.variant_id) || null;
const observed = (offer: Offer) => {
  const at = Date.parse(offer.observed_at || "");
  return Number.isFinite(at) && at <= Date.now() + 60000 ? at : -Infinity;
};
// Where the listing as Pot knows it comes from: the server just now, Pot's remembered read, or the hub's search row.
type ReadSource = "server" | "read" | "row";
function knownOffer(value: ShopifyChoiceResponse, seen: Seen, offers: Offer[] = []): {offer: Offer; source: ReadSource} | null {
  if (!value.choice) return null;
  if (value.offer) return {offer: value.offer, source: "server"};
  const row = hubRow(value.choice, offers);
  if (seen?.listing === listingKey(value.choice))
    return row && row.availability !== "available" && observed(row) > observed(seen.offer) ? {offer: row, source: "row"} : {offer: seen.offer, source: "read"};
  return row ? {offer: row, source: "row"} : null;
}
const offerFor = (value: ShopifyChoiceResponse, seen: Seen, offers: Offer[] = []) => knownOffer(value, seen, offers)?.offer || null;
function setAsideFor(value: ShopifyChoiceResponse, requestedGrade: string, seen: Seen, offers: Offer[] = [], certificateResults: Record<string, unknown> = {}) {
  const offer = offerFor(value, seen, offers);
  if (!value.choice || !offer) return null;
  const assessment = comparisonAssessment(offer, value.choice.card_id, Date.now(), certificateResults[offer.offer_id], requestedGrade);
  return assessment.section === "excluded" || assessment.section === "sold" ? {offer, ...assessment} : null;
}
const EMPTY: ShopifyChoiceResponse = {schema: "pokemon.shopify-choice.v1", status: "empty", version: 0, busy: false, choice: null};

// Shopify's keyless catalog refusing a read is not a broken choice: say so, and say how long Shopify asked to wait.
// Review 2026-12-10: no refresh button shows with an error, and a refused select is no checkout: say only what Pot won’t do.
export const SET_ASIDE_TEXT = "This listing doesn’t fit your search now. Pot won’t choose it, check out or prepare Buy&Ship details for it.";
// Shopify's catalog can no longer find the exact listing (live 2026-12-11: search still showed it). Say that, not "could not be checked".
export const LISTING_GONE_TEXT = "Shopify can’t find this exact listing right now, so Pot won’t use it. Refresh offers, or pick another listing.";
// Each refusal says what happened and what to do next; only an unknown failure is "could not be checked" (review
// 2026-12-11: a version conflict, a sold listing and a changed listing all said "could not be checked").
export const CHOICE_ERROR_TEXT: Record<string, string> = {
  shopify_choice_set_aside: SET_ASIDE_TEXT,
  shopify_listing_unavailable: LISTING_GONE_TEXT,
  shopify_choice_version_conflict: "Your choice changed in another tab or check. Reopen the saved listing, then try again.",
  shopify_choice_busy: "Another check of this choice is still running. Try again once it finishes.",
  logical_turn_in_progress: "A price check is running in this chat. Try again once it finishes.",
  shopify_choice_expired: "This choice’s check is too old. Refresh this listing, then try again.",
  shopify_choice_evidence_expired: "This listing’s check is too old. Refresh offers, then choose it again.",
  shopify_choice_offer_unavailable: "Shopify doesn’t confirm this listing’s stock and price right now. Refresh offers, or pick another listing.",
  shopify_choice_identity_changed: "The store changed this listing’s product, seller or variant. Refresh offers and choose it again.",
  shopify_listing_changed: "The store changed this listing’s product, seller or variant. Refresh offers and choose it again.",
  shopify_product_changed: "The store changed this listing’s product, seller or variant. Refresh offers and choose it again.",
  shopify_choice_identity_conflict: "This listing doesn’t match the card you’re shopping for. Pick another listing.",
  shopify_buying_disabled: "Buying from Shopify isn’t turned on for this preview.",
};
// Once the read-again has the server's version, a version conflict needs no Reopen: say so.
export const VERSION_RECOVERED_TEXT = "Your choice changed in another tab or check. Pot has read it again; try once more.";
export const UNKNOWN_CHOICE_ERROR = "This choice could not be checked. Reopen the saved choice or try again explicitly.";
// Pot's beta allowance is used up (per minute or per day; the account's or the whole beta's, which the server doesn't
// say): say so, and when it resets, not "could not be checked" (live 2026-12-11, newest1: the daily allowance ran out
// and the panel said only that). Not "your account": the beta-wide limit sends the same code (review readsrc1).
export const BETA_LIMIT_UNAVAILABLE_TEXT = "Pot couldn’t check its usage limit just now. Try again shortly.";
function waitText(seconds: number) {
  return seconds < 90 ? `in about ${seconds} seconds` : seconds < 5400 ? `in about ${Math.ceil(seconds / 60)} minutes` : `in about ${Math.round(seconds / 3600)} hours`;
}
// saved: whether the listing asked about is the saved one. A first ask Shopify refused saved nothing.
export function choiceError(failure: unknown, saved = true) {
  const {code, retryAfter} = (failure || {}) as {code?: unknown; retryAfter?: unknown};
  if (typeof code === "string" && Object.hasOwn(CHOICE_ERROR_TEXT, code)) return CHOICE_ERROR_TEXT[code];
  if (code === "beta_limit_unavailable") return BETA_LIMIT_UNAVAILABLE_TEXT;
  if (code === "beta_usage_limit") {
    const wait = Number.isSafeInteger(retryAfter) && (retryAfter as number) > 0 && (retryAfter as number) <= 86400 ? retryAfter as number : 0;
    return `Pot’s beta usage limit is reached. Try again ${wait ? waitText(wait) : "later"}.`;
  }
  // The sign-in entry limits how many requests one connection sends (429 rate_limited, with Retry-After): say that, not
  // "could not be checked" (review 2026-12-11, readsrc1).
  if (code === "rate_limited") {
    const wait = Number.isSafeInteger(retryAfter) && (retryAfter as number) > 0 && (retryAfter as number) <= 86400 ? retryAfter as number : 0;
    return `Pot is getting too many requests from this connection. Try again ${wait ? waitText(wait) : "in a minute"}.`;
  }
  if (code !== "shopify_rate_limited") return UNKNOWN_CHOICE_ERROR;
  const wait = Number.isSafeInteger(retryAfter) && (retryAfter as number) > 0 && (retryAfter as number) <= 3600 ? retryAfter as number : 0;
  const when = !wait ? "in a minute" : waitText(wait);
  return saved ? `Shopify is limiting listing checks right now. Your choice is saved; reopen it and check again ${when}.` :
    `Shopify is limiting listing checks right now. Ask for this listing again ${when}.`;
}

// Opening a card's offers starts a price check, and the server refuses to read the saved choice while a check runs
// (409 logical_turn_in_progress). That isn't a failed choice: read it again once the check has had time to finish.
// Live check (2026-12-09): the hub said "This choice could not be checked" right after Check now on the Watchlist.
export const BUSY_RETRY_MS = 3000, BUSY_RETRIES = 15;
export const STILL_BUSY_TEXT = "Your saved Shopify choice can be reopened once the current check finishes.";
// The hub's store button shows for every Shopify row that fits; when Pot won't choose it, say why rather than do
// nothing (review 2026-12-11: after a minute on the page the button silently did nothing).
export const CHOOSE_UNAVAILABLE_TEXT = "Shopify doesn’t report this listing as available, so Pot won’t choose it. Refresh offers to check again.";
export const CHOOSE_BUSY_TEXT = "Your saved choice is still being checked. Try again in a moment.";

export default function useShopifyChoice({enabled, conversationId, madeHere, cardId, offers = [], requestedGrade = "", certificateResults = {}, transport = pokemonApi}: {
  enabled: boolean;
  conversationId?: string;
  // The chat this page made last: nothing can be saved in it yet.
  madeHere?: string | null;
  cardId?: string;
  offers?: Offer[];
  requestedGrade?: string;
  // The PSA record lookups the hub uses: a record that conflicts sets the row aside there, so it does here too.
  certificateResults?: Record<string, unknown>;
  transport?: CommerceTransport;
}) {
  const [result, setResult] = useState<ShopifyChoiceResponse>(EMPTY);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  // An error the panel can move past: the read-again has the server's version, or nothing changed on the server
  // (a choose Pot declined). The message stays; the panel's buttons work (review 2026-12-11: after the read-again the
  // buttons stayed disabled until Reopen saved listing).
  const [settled, setSettled] = useState(false);
  // Counts the choose notices, so the panel can bring itself into view for one.
  const [notice, setNotice] = useState(0);
  const lastCode = useRef<unknown>(null);
  // What the message on screen is about: the action, and the listing it was for. The page shows it with that listing,
  // also when the choice itself is gone (cleared in another tab), and never as a saved listing when a choose was declined.
  const about = useRef<{action: string; variant: string | null}>({action: "", variant: null});
  function showError(text: string, code: unknown = null) {lastCode.current = code; setSettled(false); setError(text);}
  function showNotice(text: string) {setSettled(true); setError(text); setNotice(n => n + 1);}
  const [hidden, setHidden] = useState(false);
  const current = useRef(result), generation = useRef(0), flight = useRef<AbortController | null>(null);
  const running = useRef(""), selecting = useRef("");
  // A choice action the page stopped waiting for (the tab was hidden, Stop, a card change, a second choose) may still
  // have moved the saved choice's version on: the server reserves, then finishes or withdraws, whatever the page does.
  // The next action reads the saved choice first, so it carries the server's version (review 2026-12-11: after a
  // stopped check the next action said "Your choice changed in another tab", and a quick second choose could save the
  // first listing). The same until the saved choice of a chat has been read: the page doesn't wait for that read, so a
  // listing can be chosen before it is in ("unread").
  const outOfStep = useRef<boolean | "unread">(false), skipped = useRef<string | null>(null);
  function abortFlight() {
    // Only a request on the wire can have reached the server; choose() holds "select" while it fingerprints.
    if (running.current && running.current !== "current" && flight.current && !flight.current.signal.aborted) outOfStep.current ||= true;
    flight.current?.abort();
  }
  const busyRetry = useRef<ReturnType<typeof setTimeout> | null>(null), busyTries = useRef(0);
  function stopBusyRetry() {if (busyRetry.current) clearTimeout(busyRetry.current); busyRetry.current = null;}
  const seenCard = useRef(cardId);
  const context = useRef({enabled, conversationId, cardId, offers, requestedGrade, certificateResults});
  context.current = {enabled, conversationId, cardId, offers, requestedGrade, certificateResults};
  const seen = useRef<Seen>(null);
  const setAsideNow = () => setAsideFor(current.current, context.current.requestedGrade, seen.current, context.current.offers, context.current.certificateResults);
  // A checkout link or Buy&Ship details are asked for only once Pot knows the listing and it fits the search.
  const buyingBlocked = () => !offerFor(current.current, seen.current, context.current.offers) || !!setAsideNow();

  function show(value: ShopifyChoiceResponse) {
    remember(seen, value);
    current.current = value; setResult(value);
  }
  function referenceOnly(value = current.current): ShopifyChoiceResponse {
    return {schema: EMPTY.schema, status: value.choice ? "needs_recheck" : "empty", version: value.version, busy: value.busy, choice: value.choice};
  }
  const release = useCallback(() => {
    // Restoring an owner reference contains no source view or provider action.
    // Let it settle when the panel starts closed, so reload can offer Resume.
    if (running.current === "current") {show(referenceOnly()); return;}
    const left = !!running.current;
    generation.current++;
    abortFlight();
    running.current = ""; selecting.current = ""; setPending(""); setError("");
    // Only the server reference survives. Source prices, photos and path responses do not.
    show(referenceOnly());
    // A choice that was left before the saved one was known ended that read too: ask again, or a saved listing would
    // stay off the page (review of pot#149).
    if (left && outOfStep.current === "unread") void request("current");
  }, []);

  async function request(action: string, payload: Record<string, unknown> = {}, replace = false) {
    const ctx = context.current;
    if (!ctx.enabled || !ctx.conversationId || running.current && !replace || !["current", "clear"].includes(action) && current.current.busy) return;
    if (action !== "current" && action !== "clear" && document.visibilityState === "hidden") {
      setHidden(true); release(); return;
    }
    if (action !== "current") stopBusyRetry();
    const mine = ++generation.current, controller = new AbortController();
    about.current = {action, variant: action === "select" ? String(payload.variant_id) : current.current.choice?.variant_id || null};
    let resyncAfter = false;
    abortFlight(); flight.current = controller; running.current = action;
    setPending(action); setError("");
    // Never keep a previous checkout or quote actionable during another check.
    show(referenceOnly());
    try {
      // The grade the hub shops at goes with every buying action: the server refuses what the hub sets aside.
      const grade = ["select", "direct", "bns"].includes(action) ? {requested_grade: ctx.requestedGrade || ""} : {};
      if (action !== "current" && outOfStep.current) {
        const fresh = await transport<ShopifyChoiceResponse>("shopify-choice", {action: "current", conversation_id: ctx.conversationId}, controller.signal);
        validateResponse(fresh);
        if (fresh.offer || fresh.direct || fresh.bns) throw Error("restore must contain only a reference");
        if (mine !== generation.current || controller.signal.aborted || !context.current.enabled || context.current.conversationId !== ctx.conversationId) return;
        if (fresh.choice && fresh.choice.conversation_id !== ctx.conversationId) throw Error("choice context mismatch");
        outOfStep.current = false;
        // The stopped action still holds the choice: say so and read it again once it's free, as for another tab's.
        if (fresh.busy && action !== "clear") {show(referenceOnly(fresh)); showNotice(CHOOSE_BUSY_TEXT); readLater(ctx.conversationId); return;}
        // Choosing or clearing replaces whatever is saved now; an action on the shown choice keeps its choice id, so
        // the server refuses it if the saved choice is another one.
        payload = {...payload, version: fresh.version, ...(action === "select" || action === "clear" ? {choice_id: fresh.choice?.choice_id || null} : {})};
        // What is saved shows, also when this action is left before its answer is in.
        show(referenceOnly(fresh));
      }
      const value = await transport<ShopifyChoiceResponse>("shopify-choice", {action, conversation_id: ctx.conversationId, ...payload, ...grade}, controller.signal);
      validateResponse(value);
      if (action === "bns" && value.bns) validateBns(value.bns, value.offer, payload.destination);
      if (action === "current" && (value.offer || value.direct || value.bns)) throw Error("restore must contain only a reference");
      if (mine !== generation.current || controller.signal.aborted || !context.current.enabled || context.current.conversationId !== ctx.conversationId) return;
      if (value.choice && value.choice.conversation_id !== ctx.conversationId) throw Error("choice context mismatch");
      if (document.visibilityState === "hidden" && (value.offer || value.direct || value.bns)) {
        // The read itself is kept for this choice version: Pot knows the listing, only the page doesn't show it.
        remember(seen, value); show(referenceOnly(value));
        setHidden(true); release(); return;
      }
      show(value);
      if (action === "current") outOfStep.current = false;
      // A saved choice another tab's action still holds: read it again until it's free (or the tries run out), not
      // once. The server lets such a hold lapse within 40 s (review 2026-12-11: the page could stay busy after that).
      if (action === "current" && value.busy) readLater(ctx.conversationId!);
      else busyTries.current = 0;
    } catch (failure) {
      if (mine !== generation.current || controller.signal.aborted) return;
      if (action !== "current") resyncAfter = true;
      if (action === "current" && (failure as {code?: unknown})?.code === "logical_turn_in_progress") {
        if (!readLater(ctx.conversationId!)) showError(STILL_BUSY_TEXT);
        return;
      }
      showError(choiceError(failure, action !== "select"), (failure as {code?: unknown})?.code);
    } finally {
      if (mine === generation.current) {running.current = ""; selecting.current = ""; setPending(""); flight.current = null;}
    }
    if (resyncAfter && mine === generation.current) void resync(ctx.conversationId!, mine);
  }

  // Reads the saved choice again once a check holding it has had time to finish; false once the tries are used up.
  function readLater(conversation: string) {
    if (busyTries.current++ >= BUSY_RETRIES) return false;
    stopBusyRetry();
    // Tied to the conversation, not a request: opening a card releases the panel, which must not drop the read.
    busyRetry.current = setTimeout(() => {
      busyRetry.current = null;
      const now = context.current, shown = current.current;
      if (now.enabled && now.conversationId === conversation && !running.current && !shown.offer && !shown.direct && !shown.bns) void request("current");
    }, BUSY_RETRY_MS);
    return true;
  }

  // A refused or failed action can still have moved the saved choice's version on: the server reserves the choice,
  // then withdraws it. Read the choice again so the next action carries the server's version; the error stays on
  // screen. Live check (2026-12-10): after one failed choice, every later choice on any listing failed with a version
  // conflict until the page was reloaded.
  async function resync(conversation: string, mine: number) {
    try {
      const value = await transport<ShopifyChoiceResponse>("shopify-choice", {action: "current", conversation_id: conversation});
      validateResponse(value);
      if (value.offer || value.direct || value.bns) return;
      const now = context.current;
      if (mine !== generation.current || running.current || !now.enabled || now.conversationId !== conversation) return;
      if (value.choice && value.choice.conversation_id !== conversation) return;
      show(referenceOnly(value)); outOfStep.current = false;
      // The page now carries the server's version: the error stays shown, and the panel can act again.
      if (lastCode.current === "shopify_choice_version_conflict") setError(VERSION_RECOVERED_TEXT);
      setSettled(true);
      // Another tab's action still holds the choice: choosing waits while it's busy, so read it again once that ends
      // (review 2026-12-10: the hub's choose buttons otherwise did nothing, silently).
      if (value.busy) readLater(conversation);
    } catch {
      // The error already shown stands; Reopen saved listing reads the choice again.
    }
  }

  function bound(action: string, extra: Record<string, unknown> = {}) {
    const choice = current.current.choice;
    if (choice) return request(action, {choice_id: choice.choice_id, version: current.current.version, ...extra});
  }
  function guard(expected: ShopifyChoiceResponse, action: "review" | "direct" | "bns" | "copy" = "review", destination?: ShopifyChoiceDestination) {
    const ctx = context.current, value = current.current, now = Date.now();
    const valid = value === expected && ctx.enabled && !!ctx.conversationId && value.choice?.conversation_id === ctx.conversationId &&
      !running.current && !value.busy && document.visibilityState !== "hidden" && !!value.offer &&
      Date.parse(value.choice!.expires_at) > now && Date.parse(value.offer.fresh_until || "") > now;
    const pathValid = action === "review" || !value.choice?.candidate_fingerprint && (
      action === "direct" ? value.status === "direct_ready" && value.direct?.status === "ready" :
        value.status === "bns_manual" && value.bns?.status === "manual" && !!destination &&
        value.bns.handoff?.destination?.country === destination.country && value.bns.handoff?.destination?.state === destination.state);
    // Opening the listing stays allowed; a checkout link, Buy&Ship details or the copied packet don't.
    const setAside = action !== "review" && !!setAsideFor(value, ctx.requestedGrade, seen.current, ctx.offers, ctx.certificateResults);
    if (!valid || !pathValid || setAside) {
      if (document.visibilityState === "hidden") setHidden(true);
      release(); return false;
    }
    return true;
  }
  async function choose(offer: Offer) {
    const ctx = context.current, now = Date.now(), evidence = offer.shopify_catalog;
    if (document.visibilityState === "hidden") {setHidden(true); release(); return;}
    if (!ctx.enabled || !ctx.conversationId || !ctx.cardId || offer.source !== "shopify" || offer.card_id !== ctx.cardId || !evidence) return;
    about.current = {action: "select", variant: evidence.variant_id};
    // A busy choice is already being read again until it's free (see request): say so.
    if (current.current.busy) {showNotice(CHOOSE_BUSY_TEXT); return;}
    const live = ctx.offers.find(row => row.offer_id === offer.offer_id && row.shopify_catalog?.merchant_id === evidence.merchant_id && row.shopify_catalog?.product_id === evidence.product_id && row.shopify_catalog?.variant_id === evidence.variant_id);
    if (!live || live !== offer) return;
    // However old the row is, choosing reads the exact listing again on the server and asks the shopper to confirm if
    // anything they saw has changed. Live 2026-12-16: a minute after a search, no listing could be chosen any more.
    const section = comparisonAssessment(offer, ctx.cardId, now, ctx.certificateResults[offer.offer_id], ctx.requestedGrade).section;
    if (section === "excluded" || section === "sold") {showNotice(SET_ASIDE_TEXT); return;}
    if (offer.availability !== "available") {showNotice(CHOOSE_UNAVAILABLE_TEXT); return;}
    if (running.current === "select" && selecting.current === offer.offer_id) return;
    stopBusyRetry();
    const mine = ++generation.current;
    abortFlight(); running.current = "select"; selecting.current = offer.offer_id; setPending("select"); show(referenceOnly());
    try {
      const expected = await fingerprint(offer);
      if (mine !== generation.current) return;
      if (!context.current.enabled || context.current.conversationId !== ctx.conversationId || !context.current.offers.includes(offer)) {release(); return;}
      const previous = current.current.choice;
      await request("select", {choice_id: previous?.choice_id || null, version: current.current.version, card_id: ctx.cardId,
        product_id: evidence.product_id, variant_id: evidence.variant_id, merchant_id: evidence.merchant_id, expected_fingerprint: expected}, true);
    } catch {
      if (mine === generation.current) {running.current = ""; selecting.current = ""; setPending(""); showError("This offer could not be bound to a choice. Read it again before choosing.");}
    }
  }

  useEffect(() => {
    outOfStep.current = false; release(); show(EMPTY); setHidden(document.visibilityState === "hidden");
    stopBusyRetry(); busyTries.current = 0;
    // Once per chat: a choice made in it since must come back when the page is ready again after Stop.
    if (enabled && conversationId && conversationId === madeHere && skipped.current !== conversationId) skipped.current = conversationId;
    else if (enabled && conversationId) {outOfStep.current = "unread"; void request("current");}
    return () => {generation.current++; stopBusyRetry(); flight.current?.abort(); running.current = ""; current.current = EMPTY;};
  }, [enabled, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {if (seenCard.current !== cardId) {seenCard.current = cardId; release();}}, [cardId, release]);
  useEffect(() => {
    const visibility = () => {const isHidden = document.visibilityState === "hidden"; setHidden(isHidden); if (isHidden) release();};
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [release]);
  useEffect(() => {
    if (!result.offer && !result.direct && !result.bns) return;
    const now = Date.now(), until = Date.parse(result.offer?.fresh_until || ""), authority = Date.parse(result.choice?.expires_at || "");
    const timer = setTimeout(release, Math.max(0, Math.min(60000, Number.isFinite(until) ? until - now : 0, Number.isFinite(authority) ? authority - now : 0)));
    return () => clearTimeout(timer);
  }, [result, release]);

  // working: a choice is being made or checked. Reading what was saved earlier is not that: nobody has to wait for it.
  return {result, pending, working: !!pending && pending !== "current", error, errorSettled: !!error && settled, errorAction: about.current.action, errorListing: about.current.variant, notice, hidden, choose, release, guard, setAside: setAsideFor(result, requestedGrade, seen.current, offers, certificateResults),
    offerKnown: !!offerFor(result, seen.current, offers),
    // The listing as Pot knows it now (offerFor): what the filters judge, by the same rule as the buying checks; and
    // where it comes from. Only a remembered read is worth reading again from the panel: a search row isn't Pot's
    // read, and the server's offer was read just now (review 2026-12-11, newest1).
    lastRead: offerFor(result, seen.current, offers),
    lastReadSource: knownOffer(result, seen.current, offers)?.source || null,
    restore: () => request("current"), recheck: () => bound("recheck"),
    confirm: async () => {
      const value = current.current;
      if (!value.choice || !value.offer || value.status !== "needs_confirmation" || running.current) return;
      try {
        const mine = generation.current, expected = await fingerprint(value.offer);
        if (mine === generation.current && current.current === value) return bound("confirm", {expected_fingerprint: expected});
      } catch {showError("Read the selected offer again before confirming its changes.");}
    },
    // A set-aside or unread choice asks the server for no checkout link or Buy&Ship details; a recheck reads it again.
    direct: () => buyingBlocked() ? undefined : bound("direct"),
    bns: (destination: ShopifyChoiceDestination, variantKey?: string) => buyingBlocked() ? undefined : bound("bns", {destination, ...(variantKey ? {variant_key: variantKey} : {})}),
    clear: () => request("clear", {choice_id: current.current.choice?.choice_id || null, version: current.current.version}, true)};
}

export type ShopifyChoiceController = ReturnType<typeof useShopifyChoice>;
