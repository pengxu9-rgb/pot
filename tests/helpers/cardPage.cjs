"use strict";
// The card page (CardHub.tsx) on its own, with only the props a test cares about: its words, its rows, and an open offer.
const React = require("react"), {renderToStaticMarkup} = require("react-dom/server");
const component = require("./shopifyBuyingUiHarness.cjs");
const words = html => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, "\"").replace(/\s+/g, " ").trim();

module.exports = function cardPage(props) {
  const ui = component("CardHub.tsx", {title: "The card", facts: "", requestedPsaGrade: "", shipTo: {country: "HK", region: "", label: "Hong Kong", onCountry() {}}, budget: null, budgetLabel: "Not set",
    watching: false, onWatch() {}, onGrade() {}, quotable: () => false, storeCheckout: true, onQuote() {}, onAskForwarder() {}, onRefresh() {}, onShowAll() {}, busy: false, ...props});
  const rows = () => ui.find(n => typeof n.props?.onToggle === "function" && n.props.row);
  const at = {
    ui, words,
    get text() { return words(ui.html); },
    update(next) { ui.update(next); return at; },
    // Each row as the shopper reads it closed, by its offer's id.
    get rows() { return Object.fromEntries(rows().map(row => [row.props.row.id, words(renderToStaticMarkup(React.cloneElement(row, {open: false})))])); },
    press(label) {
      const found = ui.find(n => n.type === "button" && words(renderToStaticMarkup(n)).includes(label));
      if (found.length !== 1) throw Error(`${found.length} buttons say ${JSON.stringify(label)}`);
      found[0].props.onClick(); ui.update({}); return at;
    },
    toggle(id) { const row = id === undefined ? rows()[0] : rows().find(r => r.props.row.id === id); if (!row) throw Error("no offer " + id); row.props.onToggle(); ui.update({}); return at; },
    // The open offer: its markup, its words and its links with an action (the way to pay first).
    get open() {
      const row = rows().find(r => r.props.open); if (!row) return null;
      const html = renderToStaticMarkup(row), inside = html.slice(html.indexOf("</button>")), links = [];
      const item = row.type(row.props);
      (function walk(n) { if (Array.isArray(n)) n.forEach(walk); else if (React.isValidElement(n)) { if (n.type?.name === "OfferDetail") return walk(n.type(n.props)); if (n.type === "a" && n.props.onClick) links.push(n); walk(n.props.children); } })(item);
      return {id: row.props.row.id, html: inside, text: words(inside), links};
    },
  };
  return at;
};
module.exports.words = words;
