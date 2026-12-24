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
    addEventListener(type, fn, capture) { if (!listeners.has(type)) listeners.set(type, new Map()); if (!listeners.get(type).has(fn)) listeners.get(type).set(fn, (capture?.capture ?? capture) === true); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    // Capturing listeners first, as browsers do on the target itself; stopImmediatePropagation ends it.
    dispatchEvent(event) {
      let stopped = false; event.stopImmediatePropagation = () => { stopped = true; };
      for (const [fn] of [...(listeners.get(event.type) || [])].sort((a, b) => b[1] - a[1])) { if (stopped) break; (typeof fn === "function" ? fn : fn.handleEvent).call(fn, event); }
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
  // The tab's own history. Back and go() land later, as in a browser, and tell the page with popstate.
  const entries = [{url: location.href, state: null}]; let at = 0;
  const arrive = next => { const before = location.hash; go(next); return before !== location.hash; };
  const history = {
    get state() { return entries[at].state; }, get length() { return entries.length; },
    replaceState(state, _t, next) { if (next != null) go(String(next)); entries[at] = {url: location.href, state}; },
    pushState(state, _t, next) { if (next != null) go(String(next)); entries.splice(at + 1, entries.length, {url: location.href, state}); at++; },
    go(by = 0) { win.setTimeout(() => {
      if (!by || !entries[at + by]) return;
      at += by; const hashMoved = arrive(entries[at].url);
      win.dispatchEvent({type: "popstate", state: entries[at].state}); if (hashMoved) win.dispatchEvent({type: "hashchange"});
      renderer.markDirty();
    }, 0); },
    back() { this.go(-1); }, forward() { this.go(1); },
  };
  const loc = new Proxy({}, {get: (_, k) => k === "assign" || k === "replace" ? go : k === "reload" ? () => {} : k === "toString" ? () => location.href : location[k],
    set: (_, k, v) => { if (k === "href") go(v);
      else if (k === "hash" && location.hash !== v && location.hash !== "#" + v) { location.hash = v; entries.splice(at + 1, entries.length, {url: location.href, state: null}); at++; win.dispatchEvent({type: "hashchange"}); renderer.markDirty(); }
      else if (k !== "hash") location[k] = v; return true; }});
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
  win.window = win; win.self = win; win.globalThis = win;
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
      useSearchParams: () => new URL(location.href).searchParams,
      useRouter: () => ({replace: u => go(u), push: u => go(u), back() {}, refresh() {}, prefetch() {}}),
      usePathname: () => new URL(location.href).pathname, notFound() { throw Error("notFound"); },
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
    get url() { return location.href; }, get entries() { return entries.map(e => e.url); }, get at() { return at; },
    keep: () => ({url: location.href, local: local.map, session: session.map}),
    hide() { doc.visibilityState = "hidden"; doc.hidden = true; doc.dispatchEvent({type: "visibilitychange"}); renderer.markDirty(); },
    show() { doc.visibilityState = "visible"; doc.hidden = false; doc.dispatchEvent({type: "visibilitychange"}); renderer.markDirty(); },
    close() { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers.clear(); },
  };
}
module.exports = {createBrowser, ROOT};
