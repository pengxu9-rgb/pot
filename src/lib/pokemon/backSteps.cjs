"use strict";
// The browser's Back inside Pot: a sheet goes back to the page under it, and a card's page to the results, chat or
// Watchlist it was opened from, as Close and the page's own Back do. Live 2026-12-24: Back from an open offer left the
// chat for the start page, and the offers were gone.
//
// Each layer (1 = a card's page or a sheet is open, 2 = a sheet is open over a card's page) is one history entry, added
// when the shopper opens it: Chrome skips over entries a page adds on its own. Going back never changes chats: the entry
// gone back to takes the address the page had, also when the chat was created while the layer was open.
//
// A card's page has an address of its own (#card=…), so a reload, a bookmark or a shared link opens it. Then no entry of
// ours is under it (floor), and Back goes wherever the shopper came from.
//
// Next's router must not act on these moves: it would load the address the entry had when the sheet opened, which may
// be from before the chat existed, and drop a chat switch still loading. Its popstate handler can't be stopped, as it
// was added first and window handlers run in that order (Chrome 156, capture or not). It does ignore an entry with an
// empty state, so an entry holds an empty value while a layer is open on it, and gets its own state back when that layer
// closes. There is one value per layer, so a long press on Back that skips one is known for what it is; none is
// null, which is what an entry made by a #link holds. These writes go to the browser's own functions, not to Next's
// wrappers around them, for the same reason.
const STEPS = [0, false, ""];
const CARD = "#card=";

const cardHash = id => id ? CARD + encodeURI(id) : "";
function cardFromHash(hash) {
  if (!String(hash || "").startsWith(CARD)) return "";
  try { const id = decodeURI(hash.slice(CARD.length)); return /^(ja|en):[^\s:|]+:[^\s:|]+:[^\s:|]+$/.test(id) && id.length <= 240 ? id : ""; } catch { return ""; }
}

function createBackSteps(win, stepTo, openCard = () => {}) {
  const history = win?.history;
  if (typeof history?.pushState !== "function" || typeof history.go !== "function") return {update() {}, listen: () => () => {}, owns: () => false, release() {}, toFind() {}, back() {}};
  const write = (name, state, url) => (win.History?.prototype?.[name] || history[name]).call(history, state, "", url);
  // below: for each open layer with an entry of ours under it, that entry's state. floor: 1 when the lowest layer has none.
  // want: layers on screen. travelling: the place in `below` our own history.go is on its way to. handled: the last Back
  // these steps took. page: the address without its #part; base: the #part under the layers; top: the one on them.
  const below = [];
  // returning: the page's own Back was pressed, not a way on to Find.
  let floor = 0, want = 0, travelling = null, handled = null, page = "", base = "", top = "", returning = false;

  // Whether the entry under a card opened by its address (a reload, Forward) is a page of Pot in the same chat: then its
  // Back goes there and leaves no second one behind. Browsers without the Navigation API don't say.
  function openedFrom() {
    const all = win.navigation?.entries?.() || [], entry = all[(win.navigation?.currentEntry?.index ?? 0) - 1];
    if (!entry?.url || entry.sameDocument === false) return false;
    const url = new URL(entry.url);
    return url.pathname + url.search === win.location.pathname + win.location.search && !cardFromHash(url.hash);
  }
  function reconcile() {
    if (travelling !== null) return;
    const entries = Math.max(0, want - floor);
    if (entries < below.length) { travelling = entries; history.go(entries - below.length); return; }
    if (want < floor) {
      floor = 0;
      if (returning && openedFrom()) history.go(-1); // the page follows the address, as for the browser's own Back
      else write("replaceState", history.state, page + base);
      return;
    }
    while (below.length < entries) {
      const step = floor + below.push(history.state ?? null);
      write("replaceState", STEPS[step - 1]);
      write("pushState", STEPS[step], page + top);
    }
  }
  function land(place) {
    const state = below[place];
    below.length = place;
    write("replaceState", state, page + (place + floor ? top : base));
  }
  function forgetSteps() { below.length = 0; floor = 0; want = 0; travelling = null; }
  const owns = event => event === handled || below.length > 0 && STEPS.includes(event.state);
  function onPop(event) {
    const step = STEPS.indexOf(event.state), place = step - floor, card = cardFromHash(win.location.hash);
    const same = !!card && cardHash(card) === top;
    if (!below.length || place < 0 || place >= below.length) {
      // Not a step down our own entries: a long press on Back past all of them, Forward to one that was closed, one left
      // by a menu, or an entry from before a reload. The page follows the address: a card's opens that card.
      const open = below.length > 0 || floor > 0;
      if (open && step >= 0 && card) handled = event; // any other address says itself which page it is of (Find, Watchlist)
      if (open && step >= 0 && !card) write("replaceState", null, page + win.location.hash); // the chat now open, on the page that entry shows
      else if (step >= 0) history.replaceState(null, "", win.location.href); // the router takes its address
      forgetSteps();
      if (open && !same) stepTo(0);
      // The same card at an older entry: it stays, now opened by its address, and a sheet over it closes.
      if (open && same) { floor = 1; want = 1; base = ""; stepTo(1); }
      if (card && !(open && same)) openCard(card);
      return;
    }
    handled = event;
    const ours = travelling !== null;
    travelling = null;
    land(place);
    if (ours) { reconcile(); return; } // something opened or closed meanwhile
    want = place + floor;
    stepTo(want);
  }
  return {
    // After each render: how many layers are on screen, and the card whose page is one of them. The page's address is read
    // here, while its entry is on top.
    update(layers, card = "") {
      const open = below.length > 0 || floor > 0, hash = cardHash(card);
      if (!open && !layers) return;
      if (!open) {
        if (hash && win.location.hash === hash) { floor = 1; base = ""; } else base = win.location.hash;
      }
      page = win.location.pathname + win.location.search;
      top = hash || base;
      if (layers !== want) { want = layers; reconcile(); returning = false; }
      // A chat created meanwhile, or the router, wrote the address without the card.
      if (want && travelling === null && win.location.hash !== top) write("replaceState", history.state, page + top);
    },
    listen() {
      win.addEventListener("popstate", onPop);
      const card = cardFromHash(win.location.hash);
      if (card) openCard(card);
      return () => win.removeEventListener("popstate", onPop);
    },
    // Whether a popstate is one of these steps, asked before or after they took it.
    owns,
    // The shopper goes on to another page from here (a menu): the layers' entries stay behind, to come back to.
    release: forgetSteps,
    // The layers about to close lead to Find, whichever page they were opened from.
    toFind() { base = ""; },
    // The card about to close goes back to the page before it: its own Back. Any other way to close a card opened by its
    // address leads to Find (re-check 2026-12-25: Find, and a new search, led to the Watchlist after a reload).
    back() { returning = true; },
  };
}

module.exports = {createBackSteps, cardFromHash, cardHash};
