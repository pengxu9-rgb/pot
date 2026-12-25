"use strict";
// With the card hub on, the shopper's sections are Find, Watchlist and Orders:
// the Watchlist is a page, and the research pages stay reachable under the tools.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript");
const React = require("react"), {renderToStaticMarkup} = require("react-dom/server");
const mount = require("./helpers/shopifyBuyingUiHarness.cjs");
const {viewFromHash} = require("../src/lib/pokemon/shopperSections.cjs");

const shellFile = path.resolve(__dirname, "../src/components/creator/pokemon/shopper/ShopperShell.tsx");
function shell() {
  const m = {exports: {}};
  const code = ts.transpileModule(fs.readFileSync(shellFile, "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText;
  vm.runInNewContext(code, {module: m, exports: m.exports, require: id => id.endsWith(".css") ? {__esModule: true, default: new Proxy({}, {get: (_, k) => String(k)})} : require(id)});
  return m.exports;
}
const text = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const railTools = html => html.match(/class="railTools">([\s\S]*?)<\/div>/)[1];
const region = (html, label) => html.match(new RegExp(`<(nav|div|aside)[^>]*aria-label="${label}"[^>]*>([\\s\\S]*?)</\\1>`))?.[2] || "";
function page(props) {
  const {default: ShopperShell} = shell();
  const noop = () => {};
  return renderToStaticMarkup(React.createElement(ShopperShell, {view: "chat", onNavigate: noop, onNewChat: noop, onHistory: noop, onShortlist: noop,
    onPreferences: noop, children: "PAGE", ...props}));
}

test("the shopper's pages are Find, Watchlist and Orders; the menu's other tools are the chats, the preferences and signing out", () => {
  const html = page({cardHub: true, shortlistLabel: "Watchlist"});
  assert.equal(text(region(html, "Shopper sections")), "Find Watchlist Orders");
  assert.equal(text(region(html, "Shopper workspace")), "Find Watchlist Orders");
  assert.equal(text(railTools(html)), "Conversation history Shopping preferences Sign out");
  assert.doesNotMatch(html, /Card explorer|Compare cards|Seller offers/, "a card's own page does what these did");
  assert.doesNotMatch(html, /aria-label="Watchlist" title="Watchlist"/, "no second Watchlist button in the chat bar");
  assert.match(html, /<h1[^>]*>Find<\/h1>/);
});

test("a card's page marks itself, so the page's own bar and tabs can make room for it", () => {
  assert.match(page({cardHub: true, card: true}), /data-view="card"/); assert.doesNotMatch(page({cardHub: true}), /data-view="card"/);
});

test("without the card hub the shell keeps its five sections and the Shortlist tool", () => {
  const html = page({});
  assert.equal(text(region(html, "Shopper sections")), "Chat Explore Compare Offers Orders");
  assert.match(text(railTools(html)), /^Shortlist/);
  const {shellSections} = shell(), keys = hub => JSON.stringify(shellSections(hub).map(item => item.key));
  assert.equal(keys(true), '["chat","watchlist","orders"]'); assert.equal(keys(false), '["chat","explorer","compare","offers","orders"]');
});

test("an old link to a research page opens Find; without the card hub each keeps its page", () => {
  assert.equal(viewFromHash("#watchlist", true), "watchlist"); assert.equal(viewFromHash("#orders", true), "orders");
  assert.equal(viewFromHash("#watchlist", false), "chat");
  for (const view of ["explorer", "compare", "offers"]) assert.deepEqual([viewFromHash("#" + view, true), viewFromHash("#" + view, false)], ["chat", view]);
  for (const hash of ["", "#", "#chat", "#nope", "#card=en:SWSH7:215/203:holo"]) assert.equal(viewFromHash(hash, true), "chat");
});

function workspace(t, {hash, cardHub}) {
  const Empty = () => null, mod = {__esModule: true, default: Empty}, Shell = ({children}) => children, Marker = () => null;
  const sheets = [], window = {location: {hash}, addEventListener() {}, removeEventListener() {}};
  const agent = {ready: true, sheet: null, thread: null, messages: [], bookmarks: [], cards: [], flow: {grade: "10"}, setSheet: sheet => sheets.push(sheet)};
  const h = mount("PrivateWorkspace.tsx", {agent, cardHub, watchlist: React.createElement(Marker), input: "", onInput() {}, onSubmit() {}, canAct: true, canFindSellers: true},
    {"./ShopperShell": {__esModule: true, default: Shell, ShopperWelcome: Empty, shopperStyles: {}}, "./ProductResults": mod, "./GradedListingSearch": {useGradedListingSearch: () => ({turn: null, clear() {}})},
      "./ShopperResearch": mod, "./SellerPrintingPicker": mod, "./ShopperOrders": mod, "./OrderTimeline": mod, "./PartnerHandoff": {PartnerRequestBanner: Empty}},
    {window});
  t.after(() => h.dispose());
  const shellProps = () => h.find(n => n.type === Shell)[0].props;
  return {h, window, sheets, shellProps, watchlistShown: () => h.find(n => n.type === Marker).length > 0};
}

test("the Watchlist page shows the same Watchlist the sheet used, and the Watchlist tool goes to the page", t => {
  const w = workspace(t, {hash: "#watchlist", cardHub: true});
  assert.equal(w.shellProps().view, "watchlist");
  assert.equal(w.shellProps().cardHub, true);
  assert.ok(w.watchlistShown());
  w.shellProps().onNavigate("chat");
  w.h.update({});
  assert.equal(w.watchlistShown(), false);
  w.shellProps().onShortlist();
  w.h.update({});
  assert.equal(w.window.location.hash, "watchlist");
  assert.ok(w.watchlistShown());
  assert.deepEqual(w.sheets, [], "no sheet opens for the Watchlist");
});

test("without the card hub, #watchlist opens chat and the Shortlist still opens its sheet", t => {
  const w = workspace(t, {hash: "#watchlist", cardHub: false});
  assert.equal(w.shellProps().view, "chat");
  assert.equal(w.watchlistShown(), false);
  w.shellProps().onShortlist();
  assert.deepEqual(w.sheets, ["saved"]);
});
