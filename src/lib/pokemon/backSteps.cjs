"use strict";
// The browser's Back inside Pot's sheet: an open offer goes back to the offer list, and the list back to what was under
// it, as "All offers" and Close do. Live 2026-12-24: Back from an open offer left the chat for the start page, and the
// offers were gone.
//
// Each layer (1 = a sheet is open, 2 = an offer is open in it) is one history entry, added when the shopper opens it:
// Chrome skips over entries a page adds on its own. Going back never changes chats: the entry gone back to takes the
// address the page had, also when the chat was created while the sheet was open.
//
// Next's router must not act on these moves: it would load the address the entry had when the sheet opened, which may
// be from before the chat existed, and drop a chat switch still loading. Its popstate handler can't be stopped, as it
// was added first and window handlers run in that order (Chrome 156, capture or not). It does ignore an entry with an
// empty state, so an entry holds an empty value while a layer is open on it, and gets its own state back when that layer
// closes. There is one value per layer, so a long press on Back that skips the list is known for what it is; none is
// null, which is what an entry made by a #link holds. These writes go to the browser's own functions, not to Next's
// wrappers around them, for the same reason.
const STEPS = [0, false, ""];

function createBackSteps(win, stepTo) {
  const history = win?.history;
  if (typeof history?.pushState !== "function" || typeof history.go !== "function") return {update() {}, listen: () => () => {}, owns: () => false};
  const write = (name, state, url) => (win.History?.prototype?.[name] || history[name]).call(history, state, "", url);
  // below: for each open layer, the state of the entry it was opened on. want: layers on screen. travelling: the layer
  // our own history.go is on its way to. handled: the last Back these steps took.
  const below = [];
  let want = 0, travelling = null, address = "", handled = null;

  function reconcile() {
    if (travelling !== null) return;
    if (want < below.length) { travelling = want; history.go(want - below.length); return; }
    while (below.length < want) {
      const step = below.push(history.state ?? null);
      write("replaceState", STEPS[step - 1]);
      write("pushState", STEPS[step]);
    }
  }
  function land(step) {
    const state = below[step];
    below.length = step;
    write("replaceState", state, address);
  }
  const owns = event => event === handled || below.length > 0 && STEPS.includes(event.state);
  function onPop(event) {
    const step = STEPS.indexOf(event.state);
    if (!below.length) {
      // An entry of ours after a reload, or Forward to one: nothing is open, so the router takes its address.
      if (step >= 0) history.replaceState(null, "", win.location.href);
      return;
    }
    if (step < 0 || step >= below.length) {
      // Past all of ours (a long press on Back): the page's own navigation. Or Forward to an offer that was closed: the
      // sheet closes, and the entry takes the page's address.
      if (step >= 0) { handled = event; write("replaceState", null, address); }
      below.length = 0; want = 0; travelling = null;
      stepTo(0);
      return;
    }
    handled = event;
    const ours = travelling !== null;
    travelling = null;
    land(step);
    if (ours) { reconcile(); return; } // something opened or closed meanwhile
    want = step;
    stepTo(step);
  }
  return {
    // After each render: how many layers are on screen. The page's address is read here, while its entry is on top.
    update(layers) {
      if (below.length || layers) address = win.location.href;
      if (layers === want) return;
      want = layers;
      reconcile();
    },
    listen() {
      win.addEventListener("popstate", onPop);
      return () => win.removeEventListener("popstate", onPop);
    },
    // Whether a popstate is one of these steps, asked before or after they took it.
    owns,
  };
}

module.exports = {createBackSteps};
