"use strict";

const {gradeForOffer}=require("./shopperOfferFilters.cjs");

// A catalog search target is not evidence of the language of a seller's card.
// No exchange rate or delivered-price estimate is implied by an item-ask search.
function gradedOfferScope(offer, card, intent) {
  if (!card || card.language!==intent.language || offer.card_id && offer.card_id!==card.card_id ||
      gradeForOffer(offer)!=="PSA:"+intent.grade || !Number.isSafeInteger(offer.price_minor) || offer.price_minor<=0)
    return "excluded";
  if (offer.listing_quantity!=null && offer.listing_quantity!==1) return "excluded";
  const evidence=offer.identity_evidence;
  if (evidence?.status==="conflict" || evidence?.target_card_id && evidence.target_card_id!==card.card_id) return "excluded";
  const reported=evidence?.claims?.language || (evidence?.status==="exact_match"?evidence.target?.language:null);
  if (reported && reported!=="unknown" && reported!==intent.language) return "excluded";
  if (offer.currency==="USD" && (intent.comparison==="lt" ? offer.price_minor>=intent.priceMinor : offer.price_minor>intent.priceMinor)) return "excluded";
  return offer.currency==="USD" && reported===intent.language && offer.listing_quantity===1 ? "matching" : "needs_check";
}
module.exports={gradedOfferScope};
