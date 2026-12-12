"use strict";
const operations =
  "(?:bootstrap|chat-create|chat-send|chat-action|chat-get|chat-list|chat-cancel|chat-delete|bookmark-list|bookmark-add|bookmark-remove|chat-review-bookmark|chat-review-card|chat-compare-bookmarks|shopify-choice|ebay-invite-offers|collection-(?:list|add|update|remove)|alert-(?:list|add|update|remove))";
const apiPattern = new RegExp(
  "^/api/creator-agent/pokemon-collector/(?:" +
    operations +
    "|catalog/(?:search|card|status|market)|commerce/(?:sandbox-order|sandbox-order-status|quote-preview|research|select|handoff|recheck-handoff|psa|read-certificate|reference))$",
);
// Read-only owner-state calls are not counted against the beta usage limit (L5). They make no
// provider call, each still runs under the owner's state lease, and a page load fires several at
// once: counting them queued every call a second apart on the account counter. Exact paths only.
const QUOTA_EXEMPT = new Set(
  ["bootstrap", "chat-list", "chat-get", "bookmark-list", "alert-list", "collection-list"].map(
    (operation) => "/api/creator-agent/pokemon-collector/" + operation,
  ),
);
// A saved-choice read (shopify-choice, action "current") only reads the owner's saved reference: no Shopify call. Pot
// itself sends it to open the panel, after a failed action, and every 3 s while a price check holds the chat, so
// counting it spent the shopper's 30-a-minute allowance on Pot's own reads (review 2026-12-11, readsrc1). The gateway
// reads the body to decide and forwards those same bytes, so the app runs the action the gateway saw.
const SHOPIFY_CHOICE = "/api/creator-agent/pokemon-collector/shopify-choice";
const SHOPIFY_CHOICE_BODY_LIMIT = 16384;
function readsSavedChoice(body) {
  if (!Buffer.isBuffer(body) || body.length > SHOPIFY_CHOICE_BODY_LIMIT) return false;
  try {
    const value = JSON.parse(body.toString("utf8"));
    return !!value && typeof value === "object" && !Array.isArray(value) && value.action === "current";
  } catch { return false; }
}
const quotaExempt = (method, url, body) => method === "POST" &&
  (QUOTA_EXEMPT.has(url) || url === SHOPIFY_CHOICE && readsSavedChoice(body));
module.exports = { apiPattern, quotaExempt, QUOTA_EXEMPT, SHOPIFY_CHOICE, SHOPIFY_CHOICE_BODY_LIMIT };
