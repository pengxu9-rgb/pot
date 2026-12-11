"use strict";
// Where the Shopify buying panel shows. The filters (grade, market, a graded scope) hide it when the saved listing is
// outside them, but a choice in progress, its message, or a saved choice always shows: otherwise the hub's store
// button seemed to do nothing, and "Review selected Shopify offer" opened a sheet with no way to review or clear the
// choice (review 2026-12-11). A saved listing outside the filters still doesn't continue: the panel then shows only a
// note, the check's progress and messages, and Clear choice (ShopifyBuyingPaths, filteredOut).
function choicePanelView({filtersShow, choice, pending, error, busy}) {
  const active = !!choice || !!pending || !!error || !!busy;
  return {show: filtersShow || active, filteredOut: !filtersShow && !!choice};
}
module.exports={choicePanelView};
