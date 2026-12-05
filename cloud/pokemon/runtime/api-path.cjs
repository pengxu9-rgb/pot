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
const quotaExempt = (method, url) => method === "POST" && QUOTA_EXEMPT.has(url);
module.exports = { apiPattern, quotaExempt, QUOTA_EXEMPT };
