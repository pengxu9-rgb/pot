"use client";
import {useEffect, useRef, useState} from "react";
import type {ShopifyChoiceController} from "./useShopifyChoice";
import s from "./ShopifyBuyingPaths.module.css";

const {money} = require("@/lib/pokemon/mobileAgent.cjs");
const {absoluteTime: time} = require("@/lib/pokemon/displayTime.cjs");
const {rowLine} = require("@/lib/pokemon/offerRowText.cjs");
const {cautions} = require("@/lib/pokemon/shopifyBuying.cjs");
const BNS_COUNTRIES = [["HK", "Hong Kong"], ["US", "United States"]];

// Why a saved listing doesn't continue here (see choicePanelView), and what the shopper can do about it.
const SET_ASIDE_TEXT = {
  other_card: "Your saved Shopify listing is for another card. Open that card to continue with it, or clear it here.",
  filters: "Your saved Shopify listing isn’t in your current filters. Change the filters to continue with it, or clear it here.",
  not_listed: "Your saved Shopify listing isn’t among the offers shown now. Refresh offers to continue with it, or clear it here.",
} as const;
// An expired choice can't continue whatever the filters or offers show: changing them doesn't bring it back, so the
// note says to clear it and choose again (review 2026-12-11, readsrc1).
const EXPIRED_SET_ASIDE_TEXT = {
  other_card: "Your saved Shopify listing for another card has expired. Clear it here, or open that card and choose a listing again.",
  filters: "Your saved Shopify listing has expired, and it isn’t in your current filters. Clear it here, then choose a listing again.",
  not_listed: "Your saved Shopify listing has expired, and it isn’t among the offers shown now. Clear it here, then choose a listing again.",
} as const;
function setAsideText(reason: keyof typeof SET_ASIDE_TEXT, expired: boolean, savedCard: string | null) {
  if (reason === "other_card" && savedCard) return expired
    ? `Your saved Shopify listing for another card, ${savedCard}, has expired. Clear it here, or open that card and choose a listing again.`
    : `Your saved Shopify listing is for another card, ${savedCard}. Open that card to continue with it, or clear it here.`;
  return (expired ? EXPIRED_SET_ASIDE_TEXT : SET_ASIDE_TEXT)[reason];
}

export default function ShopifyBuyingPaths({controller, disabled = false, filteredOut = null, savedCard = null, refreshable = false, justRead = false, listing = null, onAskAgain, shipTo}: {
  controller: ShopifyChoiceController;
  disabled?: boolean;
  // Why the saved listing doesn't fit what the shopper is looking at (see choicePanelView): no buying path shows.
  filteredOut?: keyof typeof SET_ASIDE_TEXT | null;
  // For other_card: the card the listing was saved for, as the shopper knows it (name and number), when Pot has it.
  savedCard?: string | null;
  // For filters: the listing itself is outside them as Pot last knew it, so reading it again may bring it back.
  refreshable?: boolean;
  // With refreshable: Pot read it just now and it is still outside them, so Refresh waits until that read is released.
  justRead?: boolean;
  // Inside an open offer (its Shopify variant id): only the Buy&Ship request for that listing shows. The offer already
  // shows the title, photos, price and store link. Live 2026-12-16: the whole panel sat on top of the open offer.
  listing?: string | null;
  // Where the shopper asked to ship to: the Buy&Ship request starts there.
  shipTo?: {country: string; state?: string};
  // With listing: ask for this listing again after Pot declined or couldn't read it.
  onAskAgain?: () => void;
}) {
  const {result, pending, hidden} = controller;
  // Hand-made controllers in older callers carry no assessment: treat that as not set aside.
  const setAside = controller.setAside || null;
  // After a reload, before any read: Pot doesn't know whether the listing still fits, so it offers only a refresh.
  const unread = controller.offerKnown === false && !setAside;
  const [path, setPath] = useState<"direct" | "bns" | null>(null);
  // Buy&Ship takes requests for these two only. Anywhere else, the shopper chooses, or doesn't: Pot doesn't pick for them.
  const covered = !shipTo || BNS_COUNTRIES.some(([value]) => value === shipTo.country);
  // Details already prepared keep the place they were prepared for: the offer closed and opened again showed them beside
  // another place, and copying them then did nothing (review 2026-12-24).
  const from = controller.result.bns?.handoff?.destination || (shipTo ? covered ? shipTo : {country: ""} : {country: "HK"});
  const [country, setCountry] = useState<string>(from.country), [state, setState] = useState<string>(from.country === "US" ? from.state || "" : "");
  const [copyStatus, setCopyStatus] = useState("");
  const choice = result.choice, offer = result.offer;
  // A request for another listing that Pot declined says nothing about this one; where it still blocks the panel, the
  // panel says what it needs instead (review 2026-12-24). Every other message is about the saved listing, also when
  // another tab has just changed which one that is.
  const elsewhere = controller.errorAction === "select" && !!controller.errorListing && !!(listing || choice) && controller.errorListing !== (listing || choice?.variant_id);
  const error = !controller.error ? "" : !elsewhere ? controller.error : controller.errorSettled ? "" : "Pot needs to read your saved listing again.";
  // An error the hook has moved past (the read-again has the server's version, or a choose Pot declined) leaves the
  // panel usable; any other error waits for Reopen saved listing. Hand-made controllers carry no errorSettled.
  const busy = disabled || !!pending || result.busy || hidden || !!error && !controller.errorSettled;
  const confirmation = result.status === "needs_confirmation";
  const expired = result.status === "expired" || !!choice && Date.parse(choice.expires_at) <= Date.now();
  const needsRecheck = !offer || expired;
  const claims = offer?.identity_evidence?.claims;
  const gradeLabel = offer?.grade.kind === "raw" ? "Raw / ungraded" : [offer?.grade.company || "Grader unknown", offer?.grade.value].filter(Boolean).join(" ");
  const lotQuantity = offer && "lot_quantity" in offer ? offer.lot_quantity : undefined;
  useEffect(() => {setPath(null);}, [choice?.choice_id, choice?.merchant_id, choice?.variant_id]);
  useEffect(() => {setCopyStatus("");}, [result]);
  // The panel sits above the listings. A choice made further down the sheet would otherwise open out of view and
  // read as the button doing nothing, so bring the panel to the top of the sheet when the shopper chooses a listing.
  const panel = useRef<HTMLElement>(null), heading = useRef<HTMLHeadingElement>(null);
  // A choose Pot declined shows its reason here: bring the panel into view for it too, once per notice.
  const notice = controller.notice || 0, shownNotice = useRef(notice);
  useEffect(() => {
    const fresh = notice !== shownNotice.current; shownNotice.current = notice;
    if (pending !== "select" && !fresh) return;
    const reduced = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    panel.current?.scrollIntoView?.({block: "start", behavior: reduced ? "auto" : "smooth"});
    heading.current?.focus({preventScroll: true});
  }, [pending, notice]);
  const destination = {country, ...(country === "US" ? {state} : {})};
  function follow(event: {preventDefault: () => void}, action: "review" | "direct" | "bns" = "review") {
    if (!controller.guard(result, action, destination)) event.preventDefault();
  }
  async function copyPacket() {
    if (!choice || !offer || busy || !controller.guard(result, "copy", destination)) return;
    const packet = ["Shopify merchant variant · manual buying review", `Catalog intent: ${choice.card_id}`,
      `Merchant: ${choice.merchant_id}`, `Product: ${choice.product_id}`, `Variant: ${choice.variant_id}`,
      `Merchant product URL: ${offer.url}`, `Merchant item ask: ${money(offer.price_minor, offer.currency)}`,
      `Seller grade claim: ${offer.grade.company || "Unknown"} ${offer.grade.value || ""}`,
      `Destination: ${country}${country === "US" ? " · " + state : ""}`,
      "One merchant checkout unit does not establish one card. Printing, grade, certificate and physical copy are unverified.",
      "No BNS quote, delivery eligibility, order or payment is established."].join("\n");
    try {await navigator.clipboard.writeText(packet); setCopyStatus("Details copied");}
    catch {setCopyStatus(listing ? "Couldn’t copy. Open the listing and copy its link instead." : "Couldn’t copy. You can find the listing references above.");}
  }

  // The store's checkout is offered only where Shopify gave a link for this listing, as Pot last knew it.
  const storeLink = !!(offer || controller.lastRead)?.shopify_catalog?.checkout_url;
  if (!choice && !pending && !error && !result.busy) return null;
  const progress = pending && <p role="status">{pending === "current" ? "Opening your saved listing…" : pending === "select" ? "Checking the listing you chose…" : "Checking your listing…"}</p>;
  const waiting = result.busy && !pending && <p role="status">Your last check is still finishing. <button type="button" className={s.textButton} disabled={disabled} onClick={() => void controller.restore()}>Reopen saved listing</button></p>;
  const recheckNote = needsRecheck && !confirmation && <div className={s.recheck} role="status"><p>{expired ? setAside ? "This choice expired." : "This choice expired. Refresh Shopify and choose the listing again." : unread ? "Refresh this listing to check it still fits your search, and for its current price and photos." : "Refresh this listing for its current price and photos."}</p>{!expired && <button type="button" disabled={busy} onClick={controller.recheck}>Refresh this listing</button>}</div>;
  const changedNote = confirmation && !setAside && <div className={s.changed} role="alert"><strong>The offer changed</strong><p>Review the updated price, availability and listing details before you continue.</p>
        <button type="button" disabled={busy || !offer} onClick={() => void controller.confirm()}>Confirm changes</button></div>;
  const asideNote = setAside && <div className={s.changed} role="status"><strong>{setAside.reasons.includes("not_original") ? "Set aside" : "Set aside for this search"}</strong>
        <p>{rowLine(setAside).text}. Pot won’t check out or prepare Buy&amp;Ship details for it.</p>
        {offer && <a href={offer.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}>See the listing ↗</a>}
      </div>;
  const evidence = offer && <details className={s.evidence} aria-label="Current merchant evidence" open={confirmation || undefined}>
        <summary>Listing details and photos</summary>
        <dl>
          <div><dt>Seller grade claim</dt><dd>{gradeLabel}{offer.grade.special_label ? ` · ${offer.grade.special_label.replaceAll("_", " ")}` : ""} · unverified{offer.grade.review_required ? " · needs review" : ""}{offer.seller_condition ? ` · condition: ${offer.seller_condition}` : ""}</dd></div>
          <div><dt>Certificate number claim</dt><dd>{offer.certificate_number_claim || offer.certificate?.number_claim || "Not supplied"} · not verified with the grader{offer.certificate ? ` · record status: ${offer.certificate.status.replaceAll("_", " ")}` : ""}</dd></div>
          <div><dt>Availability</dt><dd>{offer.availability.replaceAll("_", " ")} · source report, no reservation{offer.listing_status ? ` · listing status: ${offer.listing_status.replaceAll("_", " ")}` : ""}</dd></div>
          <div><dt>Card quantity</dt><dd>{Number.isSafeInteger(offer.listing_quantity) && offer.listing_quantity! > 0 ? `${offer.listing_quantity} reported · merchant claim` : "Unknown. One merchant item does not establish one card."}{lotQuantity !== undefined ? ` Lot quantity field: ${String(lotQuantity)} · unverified.` : ""}</dd></div>
          <div><dt>Merchant printing claims</dt><dd>Language: {claims?.language || "not reported"} · set: {claims?.set_code || "not reported"} · number: {claims?.collector_number || "not reported"} · finish: {claims?.finish || "not reported"} · edition: {claims?.edition || "not reported"}. Printing remains unverified.</dd></div>
          <div><dt>Photo and certificate disclosures</dt><dd>{offer.shopify_catalog?.stock_photo_disclosed ? "Merchant discloses stock photos." : "No stock-photo disclosure returned; actual-copy photos are not confirmed."} {offer.shopify_catalog?.certificate_varies ? "Merchant says certificate numbers may vary." : "No varying-certificate disclosure returned; the exact certificate is not confirmed."}</dd></div>
          <div><dt>Reported seller</dt><dd>{offer.seller?.display_name || "Name not reported"}. Source-reported identity, not a trust endorsement.</dd></div>
          <div><dt>Fresh source</dt><dd><a href={offer.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}>{offer.url}</a><br/>Checked {time(offer.observed_at)}. Prices, stock and evidence can change.</dd></div>
        </dl>
        <div className={s.photoEvidence}><strong>Listing photos</strong>
          {offer.listing_photos?.length ? <ul>{offer.listing_photos.map((photo, index) => <li key={photo.url}><a href={photo.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}><img src={photo.url} alt={`Store photo ${index + 1}`} loading="lazy" referrerPolicy="no-referrer"/>Open store photo {index + 1} ↗</a></li>)}</ul> : <p>No listing photos supplied.</p>}
          {!!offer.shopify_catalog?.product_images.length && <><strong>Shared catalog images</strong><ul>{offer.shopify_catalog.product_images.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}><img src={url} alt={`Shared catalog reference ${index + 1}`} loading="lazy" referrerPolicy="no-referrer"/>Open shared catalog image {index + 1} ↗</a></li>)}</ul></>}
        </div>
      </details>;
  const request = <section className={s.pathDetail} aria-label="BNS proxy buying review"><h4>Use Buy&amp;Ship</h4><p>Confirm availability, price and delivery with Buy&amp;Ship.</p>
        <div className={s.destination}><label>Deliver to<select aria-label="Shopify BNS destination" disabled={busy} value={country} onChange={event => {controller.release(); setCountry(event.target.value); setState("");}}>{!country && <option value="">Choose a place</option>}{BNS_COUNTRIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {country === "US" && <label>US state<input aria-label="Shopify BNS US state" disabled={busy} maxLength={2} value={state} onChange={event => {controller.release(); setState(event.target.value.toUpperCase());}}/></label>}</div>
        {!covered && <p>Buy&amp;Ship takes requests for Hong Kong and the United States only. Choose one if you can receive the card there.</p>}
        <button type="button" disabled={busy || confirmation || expired || !country || country === "US" && !/^[A-Z]{2}$/.test(state)} onClick={() => controller.bns({country, ...(country === "US" ? {state} : {})})}>Prepare Buy&amp;Ship details</button>
        {result.bns && <p role="status">{result.status === "bns_unavailable" ? "Buy&Ship is unavailable for this listing. " : ""}{result.bns.message}</p>}
        {!confirmation && result.bns?.status === "manual" && <div className={s.recheck}><strong>Copy details for Buy&amp;Ship</strong><p>Use these details to request your own quote. Check how many cards the listing includes.</p>
          {result.bns.handoff?.mode === "synthetic_fixture" ? <p>Simulation only. Outbound buying actions are unavailable.</p> : <><button type="button" disabled={busy || !offer} onClick={() => void copyPacket()}>Copy buying details</button>{result.bns.entry_url && <a className={s.continue} href={result.bns.entry_url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event, "bns")}>{country === "US" ? "Open Buy&Ship Global website ↗" : "Open Buy&Ship request form ↗"}</a>}</>}
          <p>{country === "US" ? "For US delivery, open Buy&Ship Global and ask about this listing. Enter the details yourself." : "Paste the listing URL and option details into the form, then request a quote from Buy&Ship."}</p>{copyStatus && <p role="status">{copyStatus}</p>}
        </div>}
      </section>;

  if (listing) {
    // The one saved choice may still be another listing's (this one was declined, or its read failed): then nothing here
    // may act on it.
    const mine = !!choice && choice.variant_id === listing;
    return <section ref={panel} className={s.embedded} aria-label="Buy&amp;Ship request" aria-busy={!!pending}>
      <header className={s.header}><h4 ref={heading} tabIndex={-1}>Ask Buy&amp;Ship to buy it</h4>
        {mine && <button type="button" className={s.textButton} disabled={busy} onClick={controller.clear}>Cancel</button>}</header>
      {progress}{waiting}
      {/* Preparing the details reads the listing again, so only an expired or never-read choice needs a step first. */}
      {mine && !filteredOut && (expired ? <div className={s.recheck} role="status"><p>This request expired.</p>{onAskAgain && <button type="button" disabled={!!pending || disabled} onClick={onAskAgain}>Start again</button>}</div> : <>
        {unread && recheckNote}{changedNote}
        {confirmation && offer && <p>Item price now: {money(offer.price_minor, offer.currency)}</p>}{confirmation && evidence}
        {asideNote || !unread && request}</>)}
      {mine && filteredOut && <p role="status">{setAsideText(filteredOut, expired, savedCard)}</p>}
      {error && <p className={s.changed} role="alert">{error} {mine && !controller.errorSettled ? <button type="button" disabled={!!pending || disabled} onClick={() => void controller.restore()}>Reopen saved listing</button> :
        !mine && onAskAgain && <button type="button" disabled={!!pending || disabled} onClick={onAskAgain}>Try again</button>}</p>}
    </section>;
  }
  return <section ref={panel} className={s.panel} aria-label="Selected Shopify buying paths" aria-busy={!!pending}>
    <header className={s.header}><div><span className={s.eyebrow}>SHOPIFY</span><h3 ref={heading} tabIndex={-1}>Buying options</h3></div>
      {choice && <button type="button" className={s.textButton} disabled={busy} onClick={controller.clear}>Clear choice</button>}
    </header>
    {/* A set-aside listing doesn't continue: only why, its progress, messages and Clear choice show. */}
    {filteredOut && choice && <p role="status">{setAsideText(filteredOut, expired, savedCard)}</p>}
    {/* Its price or title may have changed back since Pot read it: offer to read it again (review 2026-12-11, verlog1). */}
    {filteredOut === "filters" && refreshable && choice && !expired && <div className={s.recheck}><p>{justRead ? "Pot read this listing just now, and it’s still outside your filters. You can read it again in a minute." : "The listing may have changed since Pot last read it."}</p>
      <button type="button" disabled={busy || justRead} onClick={controller.recheck}>Refresh this listing</button></div>}
    {choice && !filteredOut && <ul className={s.warning}>{cautions(offer).map((text: string) => <li key={text}>{text}</li>)}</ul>}
    {progress}
    {waiting}
    {choice && !filteredOut && <>
      <div className={s.identity}>
        <strong>{offer?.title || "Saved Shopify listing"}</strong>
        {offer?.seller?.display_name && <p>{offer.seller.display_name}</p>}
        <details>
          <summary>Listing references</summary>
          <dl className={s.references}>
            <div><dt>Card</dt><dd>{choice.card_id}</dd></div>
            <div><dt>Merchant</dt><dd>{choice.merchant_id}</dd></div>
            <div><dt>Product</dt><dd>{choice.product_id}</dd></div>
            <div><dt>Variant</dt><dd>{choice.variant_id}</dd></div>
          </dl>
        </details>
      </div>
      {evidence}
      {recheckNote}
      <dl className={s.costs} aria-label="Item price">
        <div><dt>Item price</dt><dd>{offer ? money(offer.price_minor, offer.currency) : "Refresh needed"}</dd><small>{offer?.currency ? `${offer.currency} · ` : ""}Before shipping and fees</small></div>
      </dl>
      {changedNote}
      {asideNote || !unread && <>
      <div className={s.paths} role="group" aria-label="Choose a Shopify buying path">
        {storeLink ? <button type="button" aria-pressed={path === "direct"} disabled={busy} onClick={() => setPath("direct")}><strong>Buy from the store</strong><span>Open the store’s own checkout.</span></button> :
          offer && <a className={s.continue} href={offer.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}>View on the store ↗</a>}
        <button type="button" aria-pressed={path === "bns"} disabled={busy} onClick={() => setPath("bns")}><strong>Use Buy&amp;Ship</strong><span>Prepare details for a Buy&amp;Ship request.</span></button>
      </div>
      {path === "direct" && storeLink && <section className={s.pathDetail} aria-label="Direct merchant checkout review"><h4>Buy from the store</h4><p>The store handles availability, shipping and payment.</p>
        <button type="button" disabled={busy || confirmation || expired} onClick={controller.direct}>Check store checkout</button>
        {!confirmation && !expired && result.status === "direct_ready" && result.direct?.status === "ready" && result.direct.checkout_url && <a className={s.continue} href={result.direct.checkout_url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event, "direct")}>Open merchant checkout ↗</a>}
        {result.status === "direct_unavailable" && <p role="status">Checkout link unavailable. You can still view the store’s listing.</p>}
        {offer && <a href={offer.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}>View merchant product page ↗</a>}
      </section>}
      {path === "bns" && request}
      </>}
    </>}
    {error && <p className={s.changed} role="alert">{error} <button type="button" disabled={!!pending || disabled} onClick={() => void controller.restore()}>Reopen saved listing</button></p>}
    <p className={s.scope}>Refresh after 60 seconds for current prices and photos. Orders and payments are handled by the store or Buy&Ship.</p>
  </section>;
}
