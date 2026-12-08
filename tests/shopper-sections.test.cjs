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

test("the card hub's phone tabs and sidebar are Find, Watchlist and Orders; explorer, compare and offers move under the tools", () => {
  const html = page({cardHub: true, shortlistLabel: "Watchlist"});
  assert.equal(text(region(html, "Shopper sections")), "Find Watchlist Orders");
  assert.equal(text(region(html, "Shopper workspace")), "Find Watchlist Orders");
  const tools = text(railTools(html));
  for (const name of ["Card explorer", "Compare cards", "Seller offers", "Conversation history", "Shopping preferences"]) assert.match(tools, new RegExp(name));
  assert.doesNotMatch(tools, /Watchlist|Shortlist/, "the Watchlist is a section, not also a tool");
  assert.doesNotMatch(html, /aria-label="Watchlist" title="Watchlist"/, "no second Watchlist button in the chat bar");
  assert.match(html, /<h1[^>]*>Find<\/h1>/);
});

test("an open research page keeps its own title and is marked current among the tools", () => {
  const html = page({cardHub: true, view: "compare"});
  assert.match(html, /<h1[^>]*>Compare cards<\/h1>/);
  assert.match(railTools(html), /aria-current="page"[^>]*>(?:(?!<\/button>).)*Compare cards/);
  assert.doesNotMatch(region(html, "Shopper sections"), /aria-current/, "no section claims a research page");
});

test("without the card hub the shell keeps its five sections and the Shortlist tool", () => {
  const html = page({});
  assert.equal(text(region(html, "Shopper sections")), "Chat Explore Compare Offers Orders");
  assert.match(text(railTools(html)), /^Shortlist/);
  const {shellSections} = shell();
  assert.equal(JSON.stringify(shellSections(false).more.map(item => item.key)), "[]");
  assert.equal(JSON.stringify(shellSections(true).main.map(item => item.key)), '["chat","watchlist","orders"]');
});

test("#watchlist opens the Watchlist page only with the card hub on; other fragments are unchanged", () => {
  assert.equal(viewFromHash("#watchlist", true), "watchlist");
  assert.equal(viewFromHash("#watchlist", false), "chat");
  for (const view of ["explorer", "compare", "offers", "orders"]) assert.equal(viewFromHash("#" + view, true), view);
  for (const hash of ["", "#", "#chat", "#nope"]) assert.equal(viewFromHash(hash, true), "chat");
});

function workspace(t, {hash, cardHub}) {
  const Empty = () => null, mod = {__esModule: true, default: Empty}, Shell = ({children}) => children, Marker = () => null;
  const sheets = [], window = {location: {hash}, addEventListener() {}, removeEventListener() {}};
  const agent = {ready: true, sheet: null, thread: null, messages: [], bookmarks: [], cards: [], flow: {grade: "10"}, setSheet: sheet => sheets.push(sheet)};
  const h = mount("PrivateWorkspace.tsx", {agent, cardHub, watchlist: React.createElement(Marker), input: "", onInput() {}, onSubmit() {}, canAct: true, canFindSellers: true},
    {"./ShopperShell": {__esModule: true, default: Shell, ShopperWelcome: Empty, shopperStyles: {}}, "./GradedListingSearch": {GradedListingTurn: Empty, useGradedListingSearch: () => ({turn: null, clear() {}})},
      "./ShopperResearch": mod, "./SellerPrintingPicker": mod, "./ShopifyGradedListings": mod, "./ShopperOrders": mod, "./OrderTimeline": mod, "./PartnerHandoff": {PartnerRequestBanner: Empty}},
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
