"use strict";
// The browser's Back inside Pot's sheet: an open offer goes back to the offer list, and the list back to what was under
// it, as "All offers" and Close do. Live 2026-12-24: Back from an open offer left the chat for the start page, and the
// offers were gone.
//
// Each layer (1 = a sheet is open, 2 = an offer is open in it) is one history entry, added when the shopper opens it:
// Chrome skips over entries a page adds on its own. Going back never changes chats: the entry gone back to takes the
// address the page had, also when the chat was created while the sheet was open.
//
// Next's router hears of none of these moves. It would load the address an entry had when it was added, which may be
// from before the chat existed. So they are stopped before they reach it, and an entry carries Next's own state where
// the page has one: its history wrapper then passes the call through. Without it, an address change there also cancels
// a chat switch that is still loading.
function createBackSteps(win, stepTo) {
  const history = win?.history;
  if (typeof history?.pushState !== "function" || typeof history.go !== "function") return {update() {}, listen: () => () => {}};
  // have: layers in the history. want: layers on screen. travelling: the layer our own history.go is on its way to.
  let have = 0, want = 0, travelling = null, address = "", router = null;
  // What the page's entry holds. Read while it is on top: after Back, only the entry gone back to can be read.
  function note() {
    address = win.location.href;
    router = history.state?.__NA ? history.state : null;
  }
  function reconcile() {
    if (travelling !== null) return;
    if (want < have) { travelling = want; history.go(want - have); return; }
    while (have < want) { have++; history.pushState(router, ""); }
  }
  function land(step) {
    have = step;
    if (win.location.href !== address) history.replaceState(router, "", address);
  }
  function onPop(event) {
    if (!have) return; // none of ours left: the page's own navigation
    event.stopImmediatePropagation();
    const step = travelling;
    travelling = null;
    if (step !== null) {
      land(step);
      reconcile(); // something opened or closed meanwhile
      return;
    }
    land(have - 1);
    want = have;
    stepTo(have);
  }
  return {
    // After each render: how many layers are on screen.
    update(layers) {
      if (travelling === null && (have || layers)) note();
      if (layers === want) return;
      want = layers;
      reconcile();
    },
    // Capture: Next's own listener was added first.
    listen() {
      win.addEventListener("popstate", onPop, true);
      return () => win.removeEventListener("popstate", onPop, true);
    },
  };
}

module.exports = {createBackSteps};
