"use strict";
// The browser the page runs in during a journey: one tab of the shopper page, its address bar, storage that survives a
// reload, and modules compiled from the page's own TypeScript. Only the network is replaced (by the journey backend).
const fs = require("node:fs"), path = require("node:path"), ts = require("typescript"), React = require("react");
const ROOT = path.resolve(__dirname, "../../..");

function storage(map = new Map()) {
  return {map, get length() { return map.size; }, key: i => [...map.keys()][i] ?? null, getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => void map.set(String(k), String(v)), removeItem: k => void map.delete(k), clear: () => map.clear()};
}
function events() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    // In the order they were added, capturing or not: what Chrome does for events on the window itself (measured in
    // Chrome 156, 2026-12-24). stopImmediatePropagation ends it.
    dispatchEvent(event) {
      let stopped = false; event.stopImmediatePropagation = () => { stopped = true; };
      for (const fn of [...(listeners.get(event.type) || [])]) { if (stopped) break; (typeof fn === "function" ? fn : fn.handleEvent).call(fn, event); }
      return true;
    },
  };
}

// One page load. `persisted` carries what a real tab keeps across a reload: the address and both storages.
function createBrowser({url, fetch, renderer, persisted = {}, width = 390}) {
  const timers = new Set();
  const location = new URL(persisted.url || url);
  const local = storage(persisted.local), session = storage(persisted.session);
  const go = next => { const u = new URL(next, location.href); location.href = u.href; renderer.markDirty(); };
  // The tab's own history: Back and go() land later, as in a browser, and tell the page with popstate.
  const entries = persisted.entries || [{url: location.href, state: null}]; let at = persisted.at || 0, reloads = 0;
  const native = {
    replaceState(state, _t, next) { if (next != null) go(String(next)); entries[at] = {url: location.href, state}; },
    pushState(state, _t, next) { if (next != null) go(String(next)); entries.splice(at + 1, entries.length, {url: location.href, state}); at++; },
  };
  // Next's app router on that history (next 15.5.28, app-router.js): it wraps pushState and replaceState, hears popstate
  // before the page does, ignores an entry with an empty state, reloads for one it didn't write, and writes its own
  // address and state on the current entry when a change commits, a moment later. A new address drops a navigation still
  // loading.
  let shown = location.href, coming = shown, loading = null, hold = null;
  const commit = () => { shown = coming; native.replaceState({...entries[at].state, __NA: true}, "", shown); renderer.markDirty(); };
  // slowRouter: milliseconds until a commit lands, on whichever entry is current by then.
  let slowRouter = 0;
  const restore = next => { coming = new URL(next, location.href).href; loading = null; if (slowRouter) win.setTimeout(commit, slowRouter); else queueMicrotask(commit); };
  const navigate = next => {
    const mine = loading = {}, to = new URL(next, location.href).href;
    const done = () => { if (loading === mine) { loading = null; coming = to; commit(); } };
    if (hold) hold.push(done); else queueMicrotask(done);
  };
  const wrapped = name => (state, _t, next) => {
    if (!state?.__NA) { state = {...state, ...(entries[at].state?.__NA ? {__NA: true} : {})}; if (next) restore(next); }
    native[name](state, "", next);
  };
  // Steps through the history still on their way: the page isn't settled before they land.
  let moving = 0;
  const history = {
    get state() { return entries[at].state; }, get length() { return entries.length; },
    replaceState: wrapped("replaceState"), pushState: wrapped("pushState"),
    go(by = 0) { moving++; win.setTimeout(() => {
      moving--;
      if (!by || !entries[at + by]) return;
      const old = new URL(location.href); at += by; go(entries[at].url); arrived(old);
    }, 0); },
    back() { this.go(-1); }, forward() { this.go(1); },
  };
  // The address moved within the page: popstate, then hashchange when only the #part differs.
  function arrived(old) {
    const now = new URL(location.href);
    win.dispatchEvent({type: "popstate", state: entries[at].state});
    if (old.hash !== now.hash && old.pathname + old.search === now.pathname + now.search) win.dispatchEvent({type: "hashchange", oldURL: old.href, newURL: now.href});
    renderer.markDirty();
  }
  const loc = new Proxy({}, {get: (_, k) => k === "assign" || k === "replace" ? go : k === "reload" ? () => { reloads++; } : k === "toString" ? () => location.href : location[k],
    set: (_, k, v) => { if (k === "href") go(v);
      else if (k === "hash") { const old = new URL(location.href), next = new URL(location.href); next.hash = v; if (next.hash !== old.hash) { native.pushState(null, "", next.href); arrived(old); } }
      else location[k] = v; return true; }});
  const doc = Object.assign(events(), {visibilityState: "visible", hidden: false, activeElement: null, title: "", cookie: "",
    body: {style: {}, classList: {add() {}, remove() {}}, appendChild() {}, removeChild() {}}, documentElement: {style: {}, classList: {add() {}, remove() {}}, lang: "en"},
    createElement: () => ({style: {}, setAttribute() {}, appendChild() {}, click() {}, remove() {}}), getElementById: () => null, querySelector: () => null, querySelectorAll: () => []});
  const track = (set, clear) => (fn, ms, ...a) => { const t = set(() => { timers.delete(t); fn(...a); }, ms); t.unref?.(); timers.add(t); return t; };
  const win = Object.assign(events(), {
    location: loc, history, localStorage: local, sessionStorage: session, document: doc, innerWidth: width, innerHeight: 844, devicePixelRatio: 3,
    scrollX: 0, scrollY: 0, scrollTo() {}, scrollBy() {}, open: () => null, focus() {}, print() {},
    matchMedia: q => ({matches: /max-width:\s*(\d+)/.test(q) ? width <= Number(RegExp.$1) : /min-width:\s*(\d+)/.test(q) ? width >= Number(RegExp.$1) : false,
      media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}}),
    getComputedStyle: () => ({getPropertyValue: () => ""}), requestAnimationFrame: fn => track(setTimeout, clearTimeout)(() => fn(Date.now()), 0), cancelAnimationFrame: clearTimeout,
    setTimeout: track(setTimeout, clearTimeout), clearTimeout: t => { timers.delete(t); clearTimeout(t); },
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); timers.add(t); return t; }, clearInterval: t => { timers.delete(t); clearInterval(t); },
    navigator: {userAgent: "pot-journey", language: "en-US", languages: ["en-US"], onLine: true, clipboard: {async writeText() {}}, share: undefined},
    fetch, crypto: globalThis.crypto, alert() { throw Error("the page opened an alert"); }, confirm() { throw Error("the page opened a confirm"); },
  });
  // The tab's entries and which one it is on (Chrome, Safari 26.2 and Firefox 147 have it; `navigation: false` is an older one).
  if (persisted.navigation !== false) win.navigation = {entries: () => entries.map((entry, index) => ({url: entry.url, index, sameDocument: true})), get currentEntry() { return {index: at, url: entries[at].url}; }};
  win.window = win; win.self = win; win.globalThis = win; win.History = {prototype: native};
  win.addEventListener("popstate", event => { if (!event.state) return; if (!event.state.__NA) { reloads++; return; } restore(location.href); });
  commit(); // the page's first render
  class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
  const globals = {window: win, self: win, document: doc, navigator: win.navigator, location: loc, history, localStorage: local, sessionStorage: session,
    fetch, matchMedia: win.matchMedia, requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: win.cancelAnimationFrame,
    getComputedStyle: win.getComputedStyle, setTimeout: win.setTimeout, clearTimeout: win.clearTimeout, setInterval: win.setInterval, clearInterval: win.clearInterval,
    IntersectionObserver: Observer, ResizeObserver: Observer, MutationObserver: Observer, HTMLElement: class {}, HTMLDialogElement: class {}, HTMLInputElement: class {},
    Event: class { constructor(type, o = {}) { Object.assign(this, o, {type}); } preventDefault() {} stopPropagation() {} }, CustomEvent: class { constructor(type, o = {}) { Object.assign(this, o, {type}); } },
    alert: win.alert, confirm: win.confirm, process: {env: {NODE_ENV: "test"}}};
  const names = Object.keys(globals);

  const icon = name => function Icon(props) { return React.createElement("svg", {"data-icon": name, "aria-hidden": "true", className: props?.className}); };
  const fakeReact = {...React, ...renderer.hooks, lazy: renderer.lazy, default: undefined};
  fakeReact.default = fakeReact;
  const stubs = {
    react: fakeReact,
    "react-dom": {createPortal: (children) => ({$$typeof: Symbol.for("react.portal"), children}), flushSync: fn => { const r = fn(); renderer.flush(); return r; }},
    "lucide-react": new Proxy({}, {get: (_, k) => k === "__esModule" ? true : icon(String(k))}),
    "next/link": {__esModule: true, default: ({href, children, prefetch, ...rest}) => React.createElement("a", {href: typeof href === "string" ? href : href?.pathname, ...rest}, children)},
    "next/navigation": {
      useSearchParams: () => new URL(shown).searchParams,
      useRouter: () => ({replace: navigate, push: navigate, back() {}, refresh() {}, prefetch() {}}),
      usePathname: () => new URL(shown).pathname, notFound() { throw Error("notFound"); },
    },
  };
  const cache = new Map();
  function resolve(id, from) {
    let base;
    if (id.startsWith("@/")) base = path.join(ROOT, "src", id.slice(2));
    else if (id.startsWith("./") || id.startsWith("../")) base = path.resolve(path.dirname(from), id);
    else return null;
    for (const p of [base, base + ".tsx", base + ".ts", base + ".cjs", base + ".js", path.join(base, "index.tsx"), path.join(base, "index.ts")])
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    throw Error("cannot resolve " + id + " from " + from);
  }
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    if (/\.(cjs|js|json)$/.test(file)) return require(file); // library code runs as itself
    if (/\.css$/.test(file)) return {__esModule: true, default: new Proxy({}, {get: (_, k) => String(k)})};
    const module = {exports: {}};
    cache.set(file, module);
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {fileName: file, compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText;
    const req = id => {
      if (id === "react/jsx-runtime" || id === "react/jsx-dev-runtime") return require(id);
      if (id in stubs) return stubs[id];
      if (id.endsWith(".css")) return load(id);
      const p = resolve(id, file);
      if (!p) return require(id);
      return load(p);
    };
    new Function("exports", "require", "module", "__filename", "__dirname", ...names, code)(module.exports, req, module, file, path.dirname(file), ...names.map(n => globals[n]));
    return module.exports;
  }
  return {
    load: relative => load(path.join(ROOT, relative)), window: win, document: doc,
    get url() { return location.href; }, get entries() { return entries; }, get at() { return at; }, get reloads() { return reloads; }, get moving() { return moving; },
    set slowRouter(ms) { slowRouter = ms; },
    // A navigation that takes its time: Next's router.replace waits until this is called.
    holdNavigation() { hold = []; return () => { const waiting = hold; hold = null; for (const done of waiting) done(); }; },
    keep: () => ({url: location.href, entries, at, local: local.map, session: session.map}),
    hide() { doc.visibilityState = "hidden"; doc.hidden = true; doc.dispatchEvent({type: "visibilitychange"}); renderer.markDirty(); },
    show() { doc.visibilityState = "visible"; doc.hidden = false; doc.dispatchEvent({type: "visibilitychange"}); renderer.markDirty(); },
    close() { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers.clear(); },
  };
}
module.exports = {createBrowser, ROOT};
