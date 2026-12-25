"use strict";
// A small in-process React renderer for offline shopper journeys. It runs the page's own function components with their
// own hooks and effects (state, refs, effects, context, lazy), keeps each component's state by its place in the tree,
// and produces a plain tree of host nodes whose handlers a journey calls the way a shopper's tap would.
// It is not React: no concurrent rendering, no layout. It is enough to join the real hook, the real page and the real
// conversation service in one test, which source-pinning tests cannot do (architecture review 2026-12-09).
const React = require("react");
const MEMO = Symbol.for("react.memo"), FORWARD = Symbol.for("react.forward_ref"), PROVIDER = Symbol.for("react.provider"),
  CONTEXT = Symbol.for("react.context"), LAZY = Symbol.for("react.lazy"), PORTAL = Symbol.for("react.portal");

function createRenderer() {
  const instances = new Map(), contexts = [];
  let current = null, cursor = 0, dirty = false, seen = new Set(), queue = [], layoutQueue = [], root = null, tree = null, renders = 0, error = null;
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
  function cell(init) {
    const i = cursor++;
    if (!(i in current.cells)) current.cells[i] = init();
    return current.cells[i];
  }
  function setter(c) {
    return next => {
      const value = typeof next === "function" ? next(c.value) : next;
      if (!Object.is(value, c.value)) { c.value = value; dirty = true; }
    };
  }
  // An effect whose dependencies changed: what the last run left is cleaned up first, for every component, then all run.
  function effect(kind, fn, deps) {
    const c = cell(() => ({})), owner = current;
    if (!c.ran || !deps || changed(deps, c.deps)) {
      c.deps = deps; c.ran = true;
      owner[kind].push({clean() { const done = c.cleanup; c.cleanup = null; done?.(); }, run() { const r = fn(); c.cleanup = typeof r === "function" ? r : null; }});
    }
  }
  function perform(effects) { for (const e of effects) e.clean(); for (const e of effects) e.run(); }
  let ids = 0;
  const hooks = {
    useState(initial) { const c = cell(() => ({value: typeof initial === "function" ? initial() : initial})); if (!c.set) c.set = setter(c); return [c.value, c.set]; },
    useReducer(reducer, arg, init) { const c = cell(() => ({value: init ? init(arg) : arg})); if (!c.dispatch) c.dispatch = action => setter(c)(v => reducer(v, action)); return [c.value, c.dispatch]; },
    useRef(initial) { return cell(() => ({current: initial})); },
    useMemo(fn, deps) { const c = cell(() => ({})); if (!c.deps || changed(deps, c.deps)) { c.value = fn(); c.deps = deps; } return c.value; },
    useCallback(fn, deps) { const c = cell(() => ({})); if (!c.deps || changed(deps, c.deps)) { c.value = fn; c.deps = deps; } return c.value; },
    useEffect(fn, deps) { effect("pending", fn, deps); },
    // With the commit, before any useEffect of the same render, as in React.
    useLayoutEffect(fn, deps) { effect("layout", fn, deps); },
    useContext(context) { for (let i = contexts.length - 1; i >= 0; i--) if (contexts[i].context === context) return contexts[i].value; return context._currentValue; },
    useId() { const c = cell(() => ({value: ":j" + (++ids) + ":"})); return c.value; },
    useSyncExternalStore(subscribe, get) { return get(); },
    useTransition() { return [false, fn => fn()]; },
    useDeferredValue(v) { return v; },
    useImperativeHandle(ref, make) { if (ref && typeof ref === "object") ref.current = make(); else if (typeof ref === "function") ref(make()); },
  };
  hooks.useInsertionEffect = hooks.useLayoutEffect;
  function lazy(factory) {
    const state = {status: "idle", value: null};
    function Lazy(props) {
      if (state.status === "idle") { state.status = "pending"; Promise.resolve(factory()).then(m => { state.status = "done"; state.value = m.default || m; dirty = true; }, e => { state.status = "failed"; error = e; dirty = true; }); }
      return state.status === "done" ? React.createElement(state.value, props) : null;
    }
    return Lazy;
  }
  const domNodes = new Map(), focused = []; // which elements were given the focus, in order
  function dom(path, type, props) {
    let node = domNodes.get(path);
    if (!node) {
      node = {nodeName: String(type).toUpperCase(), tagName: String(type).toUpperCase(), open: false, style: {}, dataset: {}, classList: {add() {}, remove() {}, contains: () => false, toggle() {}},
        showModal() { this.open = true; }, show() { this.open = true; }, close() { this.open = false; }, focus() { focused.push(this.tagName); }, blur() {}, select() {}, click() {}, scrollIntoView() {}, scrollTo() {}, scrollBy() {},
        listeners: {}, addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }, removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }, contains: () => false,
        // By tag name only, which is all the page asks for.
        closest(tag) { return [...domNodes].filter(([at, n]) => n.tagName === String(tag).toUpperCase() && (path + "/").startsWith(at + "/")).sort((a, b) => b[0].length - a[0].length)[0]?.[1] ?? null; },
        // The shopper scrolls it to `top`, or the browser moves it there.
        scrolled(top) { this.scrollTop = top; for (const fn of this.listeners.scroll || []) fn({type: "scroll", target: this}); }, querySelector: () => null, querySelectorAll: () => [], setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
        getBoundingClientRect: () => ({top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0}), scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetHeight: 0, offsetWidth: 0};
      domNodes.set(path, node);
    }
    if (props && "value" in props) node.value = props.value;
    return node;
  }
  function attach(ref, node) { if (!ref) return; if (typeof ref === "function") ref(node); else ref.current = node; }
  function component(type, props, path, ref) {
    let inst = instances.get(path);
    if (!inst || inst.type !== type) { if (inst) unmount(inst); inst = {type, cells: [], pending: [], layout: []}; instances.set(path, inst); }
    seen.add(path);
    const saved = [current, cursor]; current = inst; cursor = 0;
    let out;
    try { out = type.$$typeof === FORWARD ? type.render(props, ref) : type(props); }
    finally { [current, cursor] = saved; }
    const rendered = node(out, path + "/" + (out && typeof out === "object" && out.key != null ? "k" + out.key : "0")); // another key is another one, as in React
    queue.push(...inst.pending); inst.pending = [];
    layoutQueue.push(...inst.layout); inst.layout = [];
    return rendered;
  }
  function unmount(inst) { for (const c of inst.cells) if (c && c.cleanup) { try { c.cleanup(); } catch {} } }
  function children(list, path) {
    const out = [];
    list.forEach((child, i) => {
      const key = child && typeof child === "object" && child.key != null ? "k" + child.key : "i" + i;
      const r = node(child, path + "/" + key);
      if (Array.isArray(r)) out.push(...r); else if (r !== null) out.push(r);
    });
    return out;
  }
  function node(el, path) {
    if (el === null || el === undefined || typeof el === "boolean") return null;
    if (typeof el === "string" || typeof el === "number") return String(el);
    if (Array.isArray(el)) return children(el, path);
    if (el.$$typeof === PORTAL) return children([].concat(el.children), path + "/portal");
    const {type, props} = el;
    const ref = el.ref ?? props?.ref;
    if (type === React.Fragment || type === React.Suspense || type === React.StrictMode) return children([].concat(props.children ?? []), path);
    if (typeof type === "string") {
      const host = {type, props: {...props}, children: []};
      delete host.props.children;
      host.dom = dom(path, type, props);
      attach(ref, host.dom);
      host.children = children([].concat(props.children ?? []), path);
      return host;
    }
    if (type && type.$$typeof === PROVIDER) {
      contexts.push({context: type._context, value: props.value});
      try { return children([].concat(props.children ?? []), path); } finally { contexts.pop(); }
    }
    if (type && type.$$typeof === CONTEXT) { // React 18 Consumer is the context object itself
      return node(props.children(hooks.useContext(type._context || type)), path + "/c");
    }
    if (type && type.$$typeof === MEMO) return node({...el, type: type.type}, path);
    if (type && type.$$typeof === LAZY) { const resolved = type._init(type._payload); return node({...el, type: resolved}, path); }
    if (typeof type === "function" || type?.$$typeof === FORWARD) {
      if (type.prototype?.isReactComponent) throw Error("class components are not supported: " + (type.displayName || type.name));
      return component(type, ref && type.$$typeof === FORWARD ? props : props, path, ref);
    }
    throw Error("unsupported element type: " + String(type));
  }
  function pass() {
    seen = new Set(); dirty = false; renders++;
    const out = node(root, "r");
    for (const [path, inst] of instances) if (!seen.has(path)) { unmount(inst); instances.delete(path); }
    for (const path of domNodes.keys()) if (![...seen].some(p => path.startsWith(p))) domNodes.delete(path);
    tree = out;
    perform(layoutQueue.splice(0)); perform(queue.splice(0));
  }
  function flush(limit = 40) {
    for (let i = 0; dirty && i < limit; i++) pass();
    if (error) { const e = error; error = null; throw e; }
  }
  return {focused, 
    hooks, lazy,
    mount(element) { root = element; dirty = true; flush(); },
    unmount() { for (const inst of instances.values()) unmount(inst); instances.clear(); domNodes.clear(); root = null; tree = null; },
    flush, get dirty() { return dirty; }, markDirty() { dirty = true; }, get tree() { return tree; }, get renders() { return renders; },
  };
}

// Reading the tree the way a shopper reads the page.
function walk(n, fn, out = []) {
  if (Array.isArray(n)) { n.forEach(x => walk(x, fn, out)); return out; }
  if (n && typeof n === "object") { if (fn(n)) out.push(n); walk(n.children, fn, out); }
  return out;
}
function text(n) {
  if (n === null || n === undefined) return "";
  if (typeof n === "string") return n;
  if (Array.isArray(n)) return n.map(text).join("");
  if (n.props?.hidden === true || n.props?.["aria-hidden"] === true || n.props?.["aria-hidden"] === "true") return "";
  if (n.type === "dialog" && !n.dom?.open && !n.props?.open) return "";
  const inner = text(n.children);
  return /^(p|div|li|section|header|footer|h[1-6]|tr|button|dialog|details|summary|ul|ol|label|article|aside|nav|form|br)$/.test(n.type) ? " " + inner + " " : inner;
}
const squash = s => s.replace(/\s+/g, " ").trim();
module.exports = {createRenderer, walk, text: n => squash(text(n)), squash};
