"use client";
import {useEffect, useState} from "react";
import type {ShopifyChoiceController} from "./useShopifyChoice";
import s from "./ShopifyBuyingPaths.module.css";

const {money} = require("@/lib/pokemon/mobileAgent.cjs");

export default function ShopifyBuyingPaths({controller, disabled = false}: {
  controller: ShopifyChoiceController;
  disabled?: boolean;
}) {
  const {result, pending, error, hidden} = controller;
  const [path, setPath] = useState<"direct" | "bns" | null>(null);
  const [country, setCountry] = useState("HK"), [state, setState] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const choice = result.choice, offer = result.offer;
  const busy = disabled || !!pending || result.busy || hidden || !!error;
  const confirmation = result.status === "needs_confirmation";
  const expired = result.status === "expired" || !!choice && Date.parse(choice.expires_at) <= Date.now();
  const needsRecheck = !offer || expired;
  const claims = offer?.identity_evidence?.claims;
  const gradeLabel = offer?.grade.kind === "raw" ? "Raw / ungraded" : [offer?.grade.company || "Grader unknown", offer?.grade.value].filter(Boolean).join(" ");
  const lotQuantity = offer && "lot_quantity" in offer ? offer.lot_quantity : undefined;
  useEffect(() => {setPath(null);}, [choice?.choice_id, choice?.merchant_id, choice?.variant_id]);
  useEffect(() => {setCopyStatus("");}, [result]);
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
    catch {setCopyStatus("Copy unavailable; review the exact references above.");}
  }

  if (!choice && !pending && !error && !result.busy) return null;
  return <section className={s.panel} aria-label="Selected Shopify buying paths" aria-busy={!!pending}>
    <header className={s.header}><div><span className={s.eyebrow}>YOUR CHOICE · SHOPIFY</span><h3>Selected offer, two buying paths</h3></div>
      {choice && <button type="button" className={s.textButton} disabled={busy} onClick={controller.clear}>Clear choice</button>}
    </header>
    <p className={s.warning}>This is your selected merchant and variant. Printing, grade, certificate and the physical copy remain unverified. Choosing it does not qualify it for a cheapest-price comparison.</p>
    {!!result.warnings?.length && <ul className={s.warning}>{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
    {pending && <p role="status">{pending === "current" ? "Opening the saved choice…" : pending === "select" ? "Checking the exact merchant and variant…" : "Checking your selected offer…"}</p>}
    {result.busy && !pending && <p role="status">Another choice action is still settling. <button type="button" className={s.textButton} disabled={disabled} onClick={() => void controller.restore()}>Reopen saved choice</button></p>}
    {choice && <>
      <div className={s.identity}><strong>{offer?.title || "Saved merchant and variant intent"}</strong><p>{choice.card_id}</p>
        <details><summary>Exact selected references</summary><dl className={s.references}><div><dt>Merchant</dt><dd>{choice.merchant_id}</dd></div><div><dt>Product</dt><dd>{choice.product_id}</dd></div><div><dt>Variant</dt><dd>{choice.variant_id}</dd></div></dl></details>
      </div>
      {offer && <section className={s.evidence} aria-label="Current merchant evidence"><h4>Current merchant evidence</h4>
        <dl>
          <div><dt>Seller grade claim</dt><dd>{gradeLabel}{offer.grade.special_label ? ` · ${offer.grade.special_label.replaceAll("_", " ")}` : ""} · unverified{offer.grade.review_required ? " · needs review" : ""}{offer.seller_condition ? ` · condition: ${offer.seller_condition}` : ""}</dd></div>
          <div><dt>Certificate number claim</dt><dd>{offer.certificate_number_claim || offer.certificate?.number_claim || "Not supplied"} · not verified with the grader{offer.certificate ? ` · record status: ${offer.certificate.status.replaceAll("_", " ")}` : ""}</dd></div>
          <div><dt>Availability</dt><dd>{offer.availability.replaceAll("_", " ")} · source report, no reservation{offer.listing_status ? ` · listing status: ${offer.listing_status.replaceAll("_", " ")}` : ""}</dd></div>
          <div><dt>Card quantity</dt><dd>{Number.isSafeInteger(offer.listing_quantity) && offer.listing_quantity! > 0 ? `${offer.listing_quantity} reported · merchant claim` : "Unknown. One merchant item does not establish one card."}{lotQuantity !== undefined ? ` Lot quantity field: ${String(lotQuantity)} · unverified.` : ""}</dd></div>
          <div><dt>Merchant printing claims</dt><dd>Language: {claims?.language || "not reported"} · set: {claims?.set_code || "not reported"} · number: {claims?.collector_number || "not reported"} · finish: {claims?.finish || "not reported"} · edition: {claims?.edition || "not reported"}. Printing remains unverified.</dd></div>
          <div><dt>Photo and certificate disclosures</dt><dd>{offer.shopify_catalog?.stock_photo_disclosed ? "Merchant discloses stock photos." : "No stock-photo disclosure returned; actual-copy photos are not confirmed."} {offer.shopify_catalog?.certificate_varies ? "Merchant says certificate numbers may vary." : "No varying-certificate disclosure returned; the exact certificate is not confirmed."}</dd></div>
          <div><dt>Reported seller</dt><dd>{offer.seller?.display_name || "Name not reported"} · {offer.seller?.id || "Seller ID not reported"}. Source-reported identity, not a trust endorsement.</dd></div>
          <div><dt>Fresh source</dt><dd><a href={offer.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}>{offer.url}</a><br/>Observed {offer.observed_at}. Prices, stock and evidence can change.</dd></div>
        </dl>
        <div className={s.photoEvidence}><strong>Variant image evidence · exact copy unconfirmed</strong>
          {offer.listing_photos?.length ? <ul>{offer.listing_photos.map((photo, index) => <li key={photo.url}><a href={photo.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}><img src={photo.url} alt={`Variant image ${index + 1}; physical copy unconfirmed`} loading="lazy" referrerPolicy="no-referrer"/>Open variant image {index + 1} ↗</a><span>Attached to this merchant listing; physical-copy connection unverified. Source: {photo.evidence_ref} · observed {photo.observed_at}.</span></li>)}</ul> : <p>No variant images supplied. Catalog art does not establish this copy.</p>}
          {!!offer.shopify_catalog?.product_images.length && <><strong>Shared catalog images · merchant and copy unconfirmed</strong><ul>{offer.shopify_catalog.product_images.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}><img src={url} alt={`Shared catalog reference ${index + 1}; merchant and copy unconfirmed`} loading="lazy" referrerPolicy="no-referrer"/>Open shared catalog image {index + 1} ↗</a><span>Product reference only; this is not additional variant or physical-copy evidence.</span></li>)}</ul></>}
        </div>
      </section>}
      {needsRecheck && !confirmation && <div className={s.recheck} role="status"><p>{expired ? "This choice expired. Read the source again and explicitly choose the merchant and variant anew." : "Only your choice reference is saved. Source prices and photos have been released."}</p>{!expired && <button type="button" disabled={busy} onClick={controller.recheck}>Recheck selected offer</button>}</div>}
      <dl className={s.costs} aria-label="Separate buying costs">
        <div><dt>Product price</dt><dd>{offer ? money(offer.price_minor, offer.currency) : "Fresh check needed"}</dd><small>{offer?.currency ? `${offer.currency} · ` : ""}Merchant item ask. Shipping and provider fees are separate.</small></div>
        <div><dt>BNS purchase quote</dt><dd>Not quoted</dd><small>Manual buying review only. This handoff does not contact a quote API or establish provider acceptance.</small></div>
        <div><dt>International shipping</dt><dd>Not quoted</dd><small>Destination eligibility, shipping, tax and customs need separate confirmation.</small></div>
      </dl>
      {confirmation && <div className={s.changed} role="alert"><strong>The offer changed. Review it again.</strong><p>The fresh price, grade, stock or evidence differs from your earlier view. Neither buying path proceeds until you explicitly accept this exact offer.</p>
        <button type="button" disabled={busy || !offer} onClick={() => void controller.confirm()}>Confirm reviewed changes</button></div>}
      <div className={s.paths} role="group" aria-label="Choose a Shopify buying path">
        <button type="button" aria-pressed={path === "direct"} disabled={busy} onClick={() => setPath("direct")}><strong>Direct merchant checkout</strong><span>Continue on the merchant’s checkout, if an exact checkout link is available.</span></button>
        <button type="button" aria-pressed={path === "bns"} disabled={busy} onClick={() => setPath("bns")}><strong>BNS proxy buying</strong><span>Prepare a manual review for proxy buying and cross-border delivery.</span></button>
      </div>
      {path === "direct" && <section className={s.pathDetail} aria-label="Direct merchant checkout review"><h4>Direct merchant checkout</h4><p>The merchant controls checkout, stock, delivery and payment. Pot does not create an order or pay.</p>
        <button type="button" disabled={busy || confirmation || expired} onClick={controller.direct}>Recheck and prepare merchant checkout</button>
        {!confirmation && !expired && result.status === "direct_ready" && result.direct?.status === "ready" && result.direct.checkout_url && <a className={s.continue} href={result.direct.checkout_url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event, "direct")}>Open merchant checkout ↗</a>}
        {result.status === "direct_unavailable" && <p role="status">An exact merchant checkout link is unavailable. Recheck the variant or view the ordinary merchant product page.</p>}
        {offer && <a href={offer.url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event)}>View merchant product page ↗</a>}
      </section>}
      {path === "bns" && <section className={s.pathDetail} aria-label="BNS proxy buying review"><h4>BNS proxy buying</h4><p>A selected Shopify variant does not establish BNS support, a purchase quote or cross-border shipping.</p>
        <div className={s.destination}><label>Deliver to<select aria-label="Shopify BNS destination" disabled={busy} value={country} onChange={event => {controller.release(); setCountry(event.target.value); setState("");}}>{[["HK", "Hong Kong"], ["US", "United States"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {country === "US" && <label>US state<input aria-label="Shopify BNS US state" disabled={busy} maxLength={2} value={state} onChange={event => {controller.release(); setState(event.target.value.toUpperCase());}}/></label>}</div>
        <button type="button" disabled={busy || confirmation || expired || country === "US" && !/^[A-Z]{2}$/.test(state)} onClick={() => controller.bns({country, ...(country === "US" ? {state} : {})})}>Prepare BNS manual handoff</button>
        {result.bns && <p role="status">{result.status === "bns_unavailable" ? "BNS buying is unavailable for this choice. " : ""}{result.bns.message}</p>}
        {!confirmation && result.bns?.status === "manual" && <div className={s.recheck}><strong>Manual handoff · no quote or submission</strong><p>Copy the exact merchant, product and variant details, then review them with Buy&amp;Ship. Stock, product eligibility and delivery support remain unconfirmed. One merchant item does not establish one card.</p>
          {result.bns.handoff?.mode === "synthetic_fixture" ? <p>Simulation only. Outbound buying actions are unavailable.</p> : <><button type="button" disabled={busy || !offer} onClick={() => void copyPacket()}>Copy full buying details</button>{result.bns.entry_url && <a className={s.continue} href={result.bns.entry_url} target="_blank" rel="noopener noreferrer" onClick={event => follow(event, "bns")}>{country === "US" ? "Open Buy&Ship Global website ↗" : "Open Buy&Ship request entry ↗"}</a>}</>}
          <p>{country === "US" ? "The US guest entry and prefilled quote return are pending. This opens the general website; no listing or destination is transmitted." : "Paste the listing URL into the request form and include the exact variant details. Opening it does not submit a request or confirm a price."}</p>{copyStatus && <p role="status">{copyStatus}</p>}
        </div>}
      </section>}
    </>}
    {error && <p className={s.changed} role="alert">{error} <button type="button" disabled={!!pending || disabled} onClick={() => void controller.restore()}>Reopen saved choice</button></p>}
    <p className={s.scope}>Each next step is explicit. No automatic order, payment or stock reservation. Source prices and photos expire after 60 seconds; the saved choice is a reference, not saved listing evidence.</p>
  </section>;
}
