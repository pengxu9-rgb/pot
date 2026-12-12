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
  freshOffer = null, freshIsRead = false, freshJustRead = false, inFilters = () => true, pending = false, error = "", busy = false}) {
  let reason = null, refreshable = false, justRead = false;
  if (choice) {
    if (cardId && choice.card_id !== cardId) reason = "other_card";
    else if (filtered && !showShopify) reason = "filters";
    else if (freshOffer && !inFilters(freshOffer)) {reason = "filters"; refreshable = !!freshIsRead || !!freshJustRead; justRead = !freshIsRead && !!freshJustRead;}
    else if (filtered && !matchingOffers.some(offer => sameListing(offer, choice)))
      reason = offers.some(offer => sameListing(offer, choice)) ? "filters" : "not_listed";
  }
  const active = !!choice || !!pending || !!error || !!busy;
  // refreshable: Pot's remembered read of the listing (freshIsRead) is what sets it aside. Its price or title may have
  // changed back since, so the panel offers to read it again, not only to change the filters (review 2026-12-11,
  // verlog1). Not for a search row (Pot never read the listing).
  // justRead: the server read it just now (freshJustRead) and it is still outside. Reading it again at once would
  // only repeat that read (newest1), but hiding Refresh until the read is released made it vanish and come back a
  // minute later (readsrc1): the panel keeps it, says so, and holds it until the read is released.
  return {show: (filtered ? showShopify : true) || active, filteredOut: reason, refreshable, justRead};
}
// Which card a choice saved for another card belongs to, as the shopper knows it: its name and number from the cards
// Pot has shown them (current results, Watchlist). Unknown: null, and the note says only "another card"
// (review 2026-12-11, cardlog1).
// Name and number first; the set, printing and language follow only as far as needed to tell the saved card from the
// open one. Two cards Pot can't tell apart get no name: the note says only "another card" (review 2026-12-11,
// lastread1: a holo and a reverse holo of one card both read "Charizard ex 125/197").
const LANGUAGES = {ja: "Japanese", en: "English", ko: "Korean", "zh-Hans": "Simplified Chinese", "zh-Hant": "Traditional Chinese",
  fr: "French", de: "German", es: "Spanish", it: "Italian", pt: "Portuguese"};
const word = value => typeof value === "string" ? value.trim() : "";
function cardParts(card) {
  if (!card || !word(card.name)) return [];
  // Every part of the id after the number names the printing ("holo", "holo:promo"): each in words.
  const {variantLabel} = require("./variantLabel.cjs");
  const codes = typeof card.card_id === "string" ? card.card_id.split(":").slice(3).filter(code => code.trim()) : [];
  const printing = codes.map(variantLabel).join(" ");
  return [[word(card.name), word(card.collector_number)].filter(Boolean).join(" "), word(card.set_code),
    printing, LANGUAGES[card.language] || word(card.language)];
}
// The saved card's parts up to the first one it names that the open card doesn't share. A part the saved card lacks
// tells the shopper nothing, so it never ends the label.
function savedCardLabel(choice, cards = [], openCard = null) {
  const card = choice && cards.find(c => c && c.card_id === choice.card_id);
  const saved = cardParts(card);
  if (!saved.length) return null;
  const open = openCard && openCard.card_id !== card.card_id ? cardParts(openCard) : [];
  // Text that differs only in letter case or width ("SV4a", "SV4A") reads the same to the shopper: no difference.
  const same = (a, b) => typeof b === "string" && a.normalize("NFKC").toLowerCase() === b.normalize("NFKC").toLowerCase();
  const at = saved.findIndex((part, i) => part && !same(part, open[i]));
  return at < 0 ? null : saved.slice(0, at + 1).filter(Boolean).join(" · ").slice(0, 120);
}
module.exports = {choicePanelView, savedCardLabel};
