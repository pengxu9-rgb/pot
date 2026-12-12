export const POKEMON_CHAT_PATH = "/creator/pokemon-collector";
const { withReadRetry } = require("@/lib/pokemon/readRetry.cjs");
const ERRORS: Record<string, string> = {
  workspace_retention_limit:"Every saved chat has a check or order in progress. Finish one in an existing chat, then start a new one.",
  shopify_buying_disabled:"Buying paths are not enabled for this private preview.",
  shopify_choice_version_conflict:"Your selected listing changed in another request. Restore the current choice before continuing.",
  shopify_choice_busy:"A selected-listing check is still running. Wait, or clear the choice before starting another check.",
  shopify_choice_expired:"This choice needs a new check before continuing.",
  shopify_choice_identity_changed:"The product, seller or variant changed. Choose the listing again.",
  shopify_choice_identity_conflict:"This listing conflicts with the selected catalog card. Choose another listing.",
  shopify_choice_set_aside:"This listing doesn’t fit your search. Pot won’t choose it, check out or prepare Buy&Ship details for it.",
  shopify_choice_offer_unavailable:"Current stock and price could not be confirmed. Choose another listing or explicitly check again.",
  shopify_choice_evidence_expired:"The displayed evidence expired. Read the listing again before choosing it.",
  shopify_choice_unavailable:"The selected listing could not be safely checked. No checkout or BNS handoff was accepted.",
  shopify_disabled:"Shopify listing reads are not enabled in this private preview.",
  shopify_unavailable:"Shopify did not complete this live check. No saved or substitute results were used.",
  shopify_rate_limited:"Shopify temporarily limited this check. Wait before starting a fresh read.",
  shopify_listing_changed:"The Shopify product, merchant or variant identity changed. Search again before continuing.",
  shopify_product_changed:"This product reference changed. Search again before comparing stores.",
  shopify_result_limit:"This product returned too many variants for one safe comparison. Refine the card and grade, then search again.",
  shopify_listing_unavailable:"This exact Shopify variant did not resolve. Its availability is unconfirmed; search again.",
  beta_usage_limit: "This beta has reached its usage limit. Please try again later.",
  rate_limited: "Pot is getting too many requests from this connection. Wait a minute and try again.",
  beta_limit_unavailable: "The beta could not check its usage limit. Please try again shortly.",
  beta_sign_in_required: "You're signed out. Reload the page to sign in again.",
  browsing_beta_only: "This browsing beta supports catalog cards and saved preferences. Live listings, certificates and quotes are not enabled.",
  read_only_scope: "This private test only reads the approved listing. Certificate queries and quotes are disabled.",
  grade_review_required: "This listing's grading evidence needs review. It cannot be selected or quoted.",
  commerce_reservation_expired: "This check expired before it could be recorded. Refresh the conversation and check again.",
  commerce_check_already_recorded: "This check is already recorded. Refresh the conversation before starting a new check.",
  commerce_reselection_required: "Choose this listing again in the current conversation before continuing.",
  commerce_history_limit: "This conversation reached its listing-check limit. Start a new chat to continue.",
  commerce_not_configured: "Live listing research is not available in this private preview yet. Try again later.",
  source_shared_allowance_exhausted: "The shared listing-read allowance is used up. Restarting or retrying cannot reset it. Wait before starting another check.",
  source_shared_budget_unavailable: "The shared listing-read allowance could not be safely checked. No new check was admitted.",
  source_window_closed: "This research action expired or was already admitted. Its allowance cannot be renewed by retrying.",
  commerce_unavailable: "Listing research could not reach its source. Please try again.",
  invalid_commerce_response: "The listing response failed validation. No selection or handoff was accepted.",
  invalid_commerce_request: "Check your query and up to five HTTPS product URLs.",
  commerce_mode_mismatch: "The commerce service mode does not match this live or synthetic session.",
  offer_changed: "The source listing changed. Review its current price and choose it again.",
  offer_unavailable: "This listing research is no longer current. Research it again before selecting.",
  selection_expired: "This selection expired. Research and choose the listing again.",
  selection_not_found: "This selection is unavailable in your session. Choose the listing again.",
  quote_unavailable: "A provider quote is unavailable for this listing and destination.",
  unsupported_url: "Use a supported HTTPS Mercari, eBay or SNKRDUNK product URL.",
  unsupported_forwarder: "This buying path is unavailable. Choose another reported forwarder.",
  catalog_market_display_denied:
    "The catalog source has not approved market data display for this card.",
  catalog_market_unavailable:
    "The backend could not provide market data for this exact card.",
  invalid_personal_request:
    "Check the card, quantity, condition and consent before saving.",
  personal_version_conflict:
    "This record changed. Reload your collection before editing it.",
  personal_id_conflict:
    "This save identifier was already used. Reload before continuing.",
  personal_not_found: "This personal record expired or is unavailable.",
  personal_limit: "This preview supports up to 100 personal records per type.",
  catalog_busy: "The live catalog is busy. Please try again shortly.",
  live_catalog_unavailable:
    "The live catalog is unavailable. Please try again.",
  invalid_live_catalog_response:
    "The catalog response failed validation. Please try again.",
  invalid_catalog_response:
    "The collector response failed validation. Please try again.",
  catalog_record_unavailable:
    "This exact card is unavailable in the connected catalog.",
  catalog_access_denied: "The private catalog connection is unavailable.",
  chat_reply_too_long:
    "Keep this follow-up within 200 characters, or start a new chat for a longer collection question.",
  chat_version_conflict: "This chat changed. Resume it before continuing.",
  logical_turn_in_progress: "A turn is still running. Wait or stop it first.",
  catalog_cancelled:
    "The turn was stopped. Your chat and saved cards are still here.",
  catalog_timeout: "The turn timed out. Your saved cards are unchanged.",
  collector_caller_denied:
    "This private demo session is unavailable. Reload to begin again.",
  chat_not_found:
    "This conversation expired or is unavailable. Start a new chat.",
  catalog_rejected_action:
    "This choice needs current scope or evidence. Check the latest reply.",
  bookmark_not_found: "This saved card expired or is unavailable.",
  journey_turn_limit:
    "This chat reached the catalog turn limit. Start a new chat; your saved cards remain available.",
};
// No request may wait forever (seen live 2026-11-17: a chat reply complete at both Pot services never reached the
// page). The app proxy ends a request by 42 s (55 s for research) after the beta quota admission (up to 8 s), and the
// entry by 55 s, so a response still outstanding at 65 s is stuck in transit: end it with a clear error.
export const CLIENT_LIMIT_MS = 65000;
export const CLIENT_LIMIT_TEXT = "This request took too long to arrive. Refresh before continuing.";
export async function pokemonApi<T>(
  operation: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return withReadRetry(
    operation,
    async () => {
      const limit = new AbortController();
      const relay = () => limit.abort(signal?.reason);
      const timer = setTimeout(
        () => limit.abort(Object.assign(new Error(CLIENT_LIMIT_TEXT), { code: "client_timeout" })),
        CLIENT_LIMIT_MS,
      );
      if (signal?.aborted) relay();
      else signal?.addEventListener("abort", relay, { once: true });
      try {
      const response = await fetch(
        "/api/creator-agent/pokemon-collector/" + operation,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Collector-Intent": "decision",
            "X-Creator-Request-Id": crypto.randomUUID(),
          },
          body: JSON.stringify(payload),
          signal: limit.signal,
        },
      );
      const value = await response.json();
      if (!response.ok) {
        const header = response.headers?.get?.("retry-after")?.trim() || "";
        const error = new Error(
          ERRORS[value.error] ||
            "This request could not finish. Please try again.",
        );
        Object.assign(error, {
          code: value.code || value.error,
          // The server's wait in seconds: in the body, or else its Retry-After header (the beta usage limit sends only
          // the header; review 2026-12-11, newest1).
          ...(Number.isSafeInteger(value.retry_after) && value.retry_after > 0 ? { retryAfter: value.retry_after }
            : /^[0-9]{1,6}$/.test(header) && Number(header) > 0 ? { retryAfter: Number(header) } : {}),
        });
        throw error;
      }
      return value as T;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", relay);
      }
    },
    signal,
  );
}
