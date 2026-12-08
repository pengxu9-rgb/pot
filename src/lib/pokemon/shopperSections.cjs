"use strict";
// Which shopper page a URL fragment opens. The Watchlist is a page only with the
// card hub on; without it the saved cards stay a sheet and #watchlist opens chat.
const PAGES = new Set(["explorer", "compare", "offers", "orders"]);

function viewFromHash(hash, cardHub) {
  const value = String(hash || "").replace(/^#/, "");
  if (value === "watchlist") return cardHub ? "watchlist" : "chat";
  return PAGES.has(value) ? value : "chat";
}

module.exports = { viewFromHash };
