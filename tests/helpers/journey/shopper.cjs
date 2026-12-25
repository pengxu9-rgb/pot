"use strict";
// A shopper using the real Pot shopper page offline: types in the message box, taps buttons by their words, reads the
// page as text and reloads the tab. The page is PrivateShopper with the flags the live page passed on 2026-12-09.
const React = require("react");
const {createRenderer, walk, text, squash} = require("./render.cjs");
const {createBrowser} = require("./browser.cjs");
const {fromEuro} = require("../../../src/lib/pokemon/usdRates.cjs");

// Read from the live page's PrivateShopper props on 2026-12-09 (the order partition is a stand-in).
const LIVE_FLAGS = Object.freeze({cardHub: true, marketReadPreview: false, invitedCheckout: true, bnsSandboxOrders: true,
  orderPartition: "0".repeat(64), browsingBeta: true, readOnlyOffers: true, readOnlySources: ["snkrdunk", "mercari"], shopifyEnabled: true,
  shopifyBuyingEnabled: true, soldReferenceEnabled: true, manualMercariHandoff: false, bnsSandboxPreview: true, ebayInviteOffersAvailable: true, ebayStandalonePage: true,
  rates: fromEuro("2026-12-24", {EUR: 1, USD: 1, JPY: 150, HKD: 7.8, GBP: 0.8, SGD: 1.3, KRW: 1400, CAD: 1.4, AUD: 1.5})}); // one dollar is ¥150
const PAGE = "https://pot.journey/creator/pokemon-collector/shopper";
// What the shopper can reach: a page kept under another one (hidden) is not on screen.
const onScreen = (n, fn, out = []) => {
  if (Array.isArray(n)) n.forEach(x => onScreen(x, fn, out));
  else if (n && typeof n === "object" && n.props?.hidden !== true) { if (fn(n)) out.push(n); onScreen(n.children, fn, out); }
  return out;
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)); // kept referenced: the journey itself is waiting

function openShopper(backend, {flags = LIVE_FLAGS, persisted, url = PAGE} = {}) {
  const renderer = createRenderer();
  let inFlight = 0;
  const fetch = async (...a) => { inFlight++; try { return await backend.fetch(...a); } finally { inFlight--; renderer.markDirty(); } };
  const browser = createBrowser({url, fetch, renderer, persisted});
  const PrivateShopper = browser.load("src/components/creator/pokemon/shopper/PrivateShopper.tsx").default;
  renderer.mount(React.createElement(PrivateShopper, flags));
  const page = {
    renderer, browser, backend,
    get tree() { return renderer.tree; },
    get text() { return text(renderer.tree); },
    find: fn => walk(renderer.tree, fn),
    // Waits until nothing is loading and nothing re-renders for a few turns of the event loop (or `ms` passes).
    async settle(ms = 0) {
      const end = Date.now() + ms;
      let quiet = 0;
      for (let i = 0; i < 4000; i++) {
        await tick();
        if (renderer.dirty) { renderer.flush(); quiet = 0; continue; }
        if (inFlight || browser.moving) { quiet = 0; await pause(1); continue; }
        if (++quiet > 6 && Date.now() >= end) break;
        if (quiet > 6) await pause(5);
      }
      renderer.flush();
      return page;
    },
    buttons(match) {
      return onScreen(renderer.tree, n => n.type === "button" || n.props?.role === "button" || (n.type === "a" && typeof n.props?.onClick === "function"))
        .filter(n => match === undefined || (match instanceof RegExp ? match.test(text(n)) || match.test(n.props["aria-label"] || "") : text(n) === match || n.props["aria-label"] === match));
    },
    // Taps the one enabled button whose words (or label) match.
    async tap(match, {index} = {}) {
      const all = page.buttons(match), enabled = all.filter(n => !n.props.disabled);
      if (!enabled.length) throw Error(`no enabled button ${match} on the page. Buttons: ${page.buttons().map(n => JSON.stringify(text(n) || n.props["aria-label"] || "")).join(", ")}`);
      if (enabled.length > 1 && index === undefined) throw Error(`${enabled.length} buttons match ${match}: ${enabled.map(n => JSON.stringify(text(n))).join(", ")}`);
      const node = enabled[index ?? 0];
      const event = {preventDefault() {}, stopPropagation() {}, currentTarget: node.dom, target: node.dom, type: "click"};
      if (typeof node.props.onClick === "function") node.props.onClick(event);
      else {
        const form = walk(renderer.tree, n => n.type === "form" && walk(n.children, x => x === node).length)[0];
        if (node.props.type !== "button" && form?.props.onSubmit) form.props.onSubmit(event); else throw Error(`button ${match} does nothing when tapped`);
      }
      return page.settle();
    },
    // Types into the message box and sends, as a shopper pressing the send arrow.
    async say(words) {
      const box = onScreen(renderer.tree, n => (n.type === "input" || n.type === "textarea") && walk(renderer.tree, f => f.type === "form" && walk(f.children, x => x === n).length).length);
      if (box.length !== 1) throw Error(`expected one message box, found ${box.length}`);
      box[0].props.onChange({target: {value: words}, currentTarget: {value: words}});
      renderer.flush();
      const form = onScreen(renderer.tree, f => f.type === "form" && walk(f.children, x => (x.type === "input" || x.type === "textarea")).length)[0];
      form.props.onSubmit({preventDefault() {}, stopPropagation() {}});
      return page.settle();
    },
    // Taps the button named `match` inside the smallest part of the page that shows `words` (one card, one row).
    async tapIn(words, match) {
      const holders = onScreen(renderer.tree, n => typeof n === "object" && text(n).includes(words) && page.buttons(match).some(b => walk(n, x => x === b).length));
      const smallest = holders.sort((a, b) => text(a).length - text(b).length)[0];
      if (!smallest) throw Error(`nothing showing ${JSON.stringify(words)} has a ${match} button`);
      const inside = page.buttons(match).filter(b => !b.props.disabled && walk(smallest, x => x === b).length);
      if (inside.length !== 1) throw Error(`${inside.length} ${match} buttons beside ${JSON.stringify(words)}`);
      inside[0].props.onClick({preventDefault() {}, stopPropagation() {}, currentTarget: inside[0].dom, target: inside[0].dom, type: "click"});
      return page.settle();
    },
    // The open card's own page (its card, best offer and rows), or "" when none is open.
    get hub() {
      const open = onScreen(renderer.tree, n => n.type === "section" && walk(n.children, x => String(x.props?.className || "").split(" ").includes("hub")).length);
      return open.length ? text(open[0]) : "";
    },
    // The open card's offers, as a shopper reads each row, in the order they are listed.
    get rows() { return onScreen(renderer.tree, n => n.type === "button" && n.props.className === "row").map(text); },
    // The grade the open card is looked at in.
    get grade() { return onScreen(renderer.tree, n => n.props?.className === "grades").flatMap(n => walk(n.children, x => x.type === "button" && x.props["aria-pressed"] === true)).map(n => text(n.children[0])).join(); },
    // Opens (or closes) the row matching `match`: its offer unfolds in place.
    async row(match) {
      const found = onScreen(renderer.tree, n => n.type === "button" && n.props.className === "row" && match.test(text(n)));
      if (found.length !== 1) throw Error(`${found.length} offers match ${match}: ${page.rows.join(" | ")}`);
      found[0].props.onClick({preventDefault() {}, stopPropagation() {}, currentTarget: found[0].dom, target: found[0].dom, type: "click"});
      return page.settle();
    },
    // The browser's Back button.
    async back() { browser.window.history.back(); await page.settle(20); return page; },
    async forward() { browser.window.history.forward(); await page.settle(20); return page; },
    // The chat's messages as the shopper sees them, oldest first.
    get said() { return walk(renderer.tree, n => n.type === "article" || n.props?.role === "article").map(text); },
    close() { renderer.unmount(); browser.close(); },
    // The shopper reloads the tab: the page starts again from the same address and storage, against the same server.
    async reload() { const kept = browser.keep(); page.close(); return openShopper(backend, {flags, persisted: kept}).settle(); },
  };
  return page;
}
// The words of the page section headed by `heading` (a dialog, region or section), for focused assertions.
function region(page, heading) {
  const named = page.find(n => ["dialog", "section", "article", "aside", "details"].includes(n.type) && (heading instanceof RegExp ? heading.test(text(n)) : text(n).includes(heading)));
  return named.length ? squash(text(named.at(-1))) : "";
}
module.exports = {openShopper, region, LIVE_FLAGS};
