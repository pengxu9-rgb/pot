"use strict";
// Where the Shopify buying panel shows, and whether its saved listing may continue here. A choice in progress, its
// message, or a saved choice always shows: otherwise the hub's store button seemed to do nothing, and "Review selected
// Shopify offer" opened a sheet with no way to review or clear the choice (review 2026-12-11). A saved listing that
// doesn't fit what the shopper is looking at doesn't continue: the panel then shows only a note saying why, the
// check's progress and messages, and Clear choice (ShopifyBuyingPaths, filteredOut).
//
// Why a saved listing is set aside, checked in this order (review 2026-12-11, panel1):
// - other_card: it was saved for another card than the one open now.
// - filters: the filters leave Shopify out; or the listing as Pot last read it (a recheck can show a new title and
//   grade) is outside them; or the search row for it is outside them.
// - not_listed: the filters or a graded scope are set, and the current offers don't list it at all (the search is
//   still running, failed, or no longer finds it), so Pot can't tell whether it fits.
const sameListing = (offer, choice) => offer?.shopify_catalog?.merchant_id === choice.merchant_id &&
  offer.shopify_catalog?.product_id === choice.product_id && offer.shopify_catalog?.variant_id === choice.variant_id;

function choicePanelView({choice = null, cardId = null, filtered = false, showShopify = true, offers = [], matchingOffers = [],
  freshOffer = null, inFilters = () => true, pending = false, error = "", busy = false}) {
  let reason = null;
  if (choice) {
    if (cardId && choice.card_id !== cardId) reason = "other_card";
    else if (filtered && !showShopify) reason = "filters";
    else if (freshOffer && !inFilters(freshOffer)) reason = "filters";
    else if (filtered && !matchingOffers.some(offer => sameListing(offer, choice)))
      reason = offers.some(offer => sameListing(offer, choice)) ? "filters" : "not_listed";
  }
  const active = !!choice || !!pending || !!error || !!busy;
  return {show: (filtered ? showShopify : true) || active, filteredOut: reason};
}
// Which card a choice saved for another card belongs to, as the shopper knows it: its name and number from the cards
// Pot has shown them (current results, Watchlist). Unknown: null, and the note says only "another card"
// (review 2026-12-11, cardlog1).
function savedCardLabel(choice, cards = []) {
  const card = choice && cards.find(c => c && c.card_id === choice.card_id);
  if (!card || typeof card.name !== "string" || !card.name.trim()) return null;
  return [card.name.trim(), typeof card.collector_number === "string" ? card.collector_number.trim() : ""].filter(Boolean).join(" ").slice(0, 120);
}
module.exports = {choicePanelView, savedCardLabel};
