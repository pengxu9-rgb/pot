"use strict";
const operations =
  "(?:bootstrap|chat-create|chat-send|chat-action|chat-get|chat-list|chat-cancel|chat-delete|bookmark-list|bookmark-add|bookmark-remove|chat-review-bookmark|chat-review-card|chat-compare-bookmarks|shopify-choice|ebay-invite-offers|collection-(?:list|add|update|remove)|alert-(?:list|add|update|remove))";
const apiPattern = new RegExp(
  "^/api/creator-agent/pokemon-collector/(?:" +
    operations +
    "|catalog/(?:search|card|status|market)|commerce/(?:sandbox-order|sandbox-order-status|quote-preview|research|select|handoff|recheck-handoff|psa|read-certificate|reference))$",
);
module.exports = { apiPattern };
