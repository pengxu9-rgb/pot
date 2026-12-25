"use strict";
// Which shopper page a URL fragment opens. With the card hub on there are three, Find, Watchlist and Orders (product
// decision, 2026-12-25), and an old link to a research page opens Find. Without it the saved cards stay a sheet and
// #watchlist opens chat.
const PAGES = new Set(["explorer", "compare", "offers", "orders"]), HUB_PAGES = new Set(["watchlist", "orders"]);

function viewFromHash(hash, cardHub) {
  const value = String(hash || "").replace(/^#/, "");
  return (cardHub ? HUB_PAGES : PAGES).has(value) ? value : "chat";
}

module.exports = { viewFromHash };
