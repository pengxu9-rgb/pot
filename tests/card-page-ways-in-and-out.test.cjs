"use strict";
// The second review of the card's own page (2026-12-25): every way in opens the card or says why not, a question asked
// there is answered, and every way out leads to the page the card was opened from. The real page, hooks and services.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), {text} = require("./helpers/journey/render.cjs");
const scenes = require("./helpers/journey/scenes.cjs"), results = require("./helpers/results-shop.cjs");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), ROOT = "https://pot.journey/creator/pokemon-collector/shopper";
const UMBREON = "#card=en:SWSH7:215/203:holo", route = address => String(address).split("/pokemon-collector/")[1];
const refuse = (error, status = 503) => Response.json({error}, {status});

// `on(route, body, answer)` may answer a request in the back end's place, or hold it.
function shop({url, on, offers} = {}) {
  const backend = createBackend({catalog: scenes.catalog(), offers: {...scenes.offers(), ...offers}}), answer = backend.fetch, at = {backend, on, asked: []};
  backend.fetch = async (address, init) => { at.asked.push(route(address)); return await at.on?.(route(address), init?.body ? JSON.parse(init.body) : {}, () => answer(address, init)) || answer(address, init); };
  return Object.assign(at, {page: openShopper(backend, url ? {url} : {})});
}
async function atUmbreon(at = shop()) {
  await at.page.settle(); await at.page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
  await at.page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options"); await at.page.settle(20);
  return at;
}
const where = page => [...new Set(page.find(n => n.props?.["aria-current"] === "page").map(text))].join();
const dialog = page => page.find(n => n.type === "dialog" && n.dom?.open).map(text).join();

test("a question on a card opened from the results is about that card: it is answered there, never dropped", async () => {
  const {page} = results.shop();
  try {
    await results.ask(page); await page.tap(/Rayquaza.*3 offers/); await page.settle(60); assert.match(page.hub, /056\/076/);
    await page.say("Should I buy it?"); await page.settle(20);
    assert.match(page.hub, /056\/076/, "the card stays open"); assert.match(page.hub, /Should I buy it\? For this printing, compare listings in the same grade/);
    await page.say("actually PSA 9"); await page.settle(60); assert.match(page.hub, /056\/076/); assert.equal(page.grade, "PSA 9", "the card's grade, in place, as on a card opened from the chat");
    await page.tap("Japanese PSA 10s under $300"); await page.settle(20); assert.equal(page.hub, ""); assert.ok(results.tiles(page).length, "the results are still under it");
  } finally { page.close(); }
});

test("a question that leaves such a card is answered on Find, not hidden under the results", async () => {
  const {page, backend} = results.shop();
  try {
    await results.ask(page); await page.tap(/Rayquaza.*3 offers/); await page.settle(60);
    await page.say("Is it real?"); await page.settle(60); assert.ok(backend.requests.some(r => r.route === "chat-send" && r.payload.text === "Is it real?"), "Pot was asked");
    assert.equal(page.hub, ""); assert.equal(results.area(page), undefined, "the earlier results make room"); assert.match(page.text, /Is it real\? Pot ?Catalog agent/);
  } finally { page.close(); }
});

// Umbreon's first card was open and is closed; the second one's check is running; the first one is pressed meanwhile.
async function pressedMeanwhile(at, held) {
  const {page} = at, turn = async () => { await pause(10); page.renderer.flush(); };
  const press = (words, index) => { page.buttons(words)[index].props.onClick({preventDefault() {}, stopPropagation() {}}); page.renderer.flush(); };
  await page.back(); at.on = held;
  press("Compare buying options", 1); await turn(); assert.match(page.hub, /095\/203 .*Looking for offers…/);
  page.browser.window.history.back(); await turn(); at.pressed = true; press("Compare buying options", 0); await turn();
}

test("a card pressed while another's check is stopped waits on its own page, says what is wrong and can be tried again", async () => {
  const at = await atUmbreon(), {page} = at; let broken = true;
  try {
    await pressedMeanwhile(at, async (name, body, answer) => name === "commerce/research" && !at.pressed ? (await pause(150), answer()) : name === "chat-get" && at.pressed && broken ? refuse("beta_limit", 429) : null);
    await page.settle(300); assert.match(page.text, /Umbreon VMAX couldn’t open yet\. This request could not finish\. Please try again\./); assert.match(page.browser.url, /#card=en:SWSH7:215\/203:holo$/);
    broken = false; await page.tap("Try again"); await page.settle(60); assert.match(page.hub, /215\/203 .*3 offers/, "and then it opens");
    // The same from the Watchlist, which has no room for the reason: a card pressed there says it on its page.
    await page.tap("Watch the price", {index: 0}); await page.settle(20); await page.back(); broken = true; at.pressed = false;
    await pressedMeanwhile(Object.assign(at, {}), at.on); await page.settle(300); page.browser.window.history.back(); await page.settle(20);
    await page.tap("Watchlist", {index: 0}); await page.settle(20); await page.tap("Check now", {index: 0}); await page.settle(20); assert.match(page.text, /Umbreon VMAX couldn’t open yet\./);
    broken = false; await page.tap("Try again"); await page.settle(60); assert.match(page.hub, /^Watchlist .*215\/203/);
  } finally { page.close(); }
});

test("a card pressed while the server still finishes the last check opens when that is done", async () => {
  const at = await atUmbreon(), {page} = at; let busy = 2;
  try {
    await pressedMeanwhile(at, async (name, body, answer) => {
      if (name === "commerce/research" && !at.pressed) { await pause(150); return answer(); }
      if (name !== "chat-get" || !at.pressed || !busy) return null;
      busy--; return Response.json({...await (await answer()).json(), busy: true});
    });
    await page.settle(300); assert.match(page.text, /Opening Umbreon VMAX… Your last check is still finishing\./); assert.equal(page.buttons("Try again").length, 0, "nothing to do but wait");
    await page.settle(3200); assert.match(page.hub, /215\/203 .*3 offers/);
  } finally { page.close(); }
});

test("saved cards that could not be read back hold a card up with a word and a way on, not for good", async () => {
  const at = await atUmbreon(), {page} = at; let broken = true;
  try {
    at.on = name => broken && /^bookmark-/.test(name) ? refuse("catalog_busy") : null;
    await page.tap("Watch the price", {index: 0}); await page.settle(40); await page.back(); await page.settle(20);
    await page.forward(); await page.settle(60); assert.match(page.text, /couldn’t open yet\./); assert.equal(page.buttons("Try again").length, 1);
    broken = false; await page.tap("Try again"); await page.settle(60); assert.match(page.hub, /215\/203/);
  } finally { page.close(); }
});

test("a card that could not be read this time keeps its page and its address; one the catalog has not does not", async () => {
  let broken = true; const {page} = shop({url: ROOT + UMBREON, on: name => name === "catalog/card" && broken ? refuse("live_catalog_unavailable") : null});
  try {
    await page.settle(60); assert.match(page.text, /This card couldn’t open yet\. The live catalog is unavailable\. Please try again\./); assert.ok(page.browser.url.endsWith(UMBREON), "a reload would open it too");
    broken = false; await page.tap("Try again"); await page.settle(60); assert.match(page.hub, /215\/203/);
  } finally { page.close(); }
});

test("a shared link to a card opens it, also when its chat is another account's or has expired", async () => {
  const {page, asked} = shop({url: ROOT + "?conversation=00000000-0000-4000-8000-000000000999" + UMBREON});
  try {
    await page.settle(80); assert.ok(asked.includes("chat-get")); assert.match(page.hub, /Umbreon VMAX .*3 offers/); assert.ok(page.browser.url.endsWith(UMBREON));
    assert.doesNotMatch(page.browser.url, /00000000-0000/, "the chat it can't read is let go"); assert.doesNotMatch(page.text, /expired or is unavailable/);
    await page.tap("Back"); await page.settle(20); assert.equal(page.hub, ""); assert.equal(where(page), "Find"); await page.say("Umbreon VMAX 215/203"); assert.match(page.text, /215\/203/, "and Pot can be asked");
  } finally { page.close(); }
  // Also before the card's check has made a chat of its own: a reload then would meet the same dead end.
  const early = shop({url: ROOT + "?conversation=00000000-0000-4000-8000-000000000999" + UMBREON, on: async (name, body, answer) => name === "commerce/research" ? (await pause(250), answer()) : null});
  try { for (let i = 0; i < 12; i++) { await pause(10); early.page.renderer.flush(); } assert.match(early.page.hub, /Looking for offers…/); assert.equal(early.page.browser.url, ROOT + UMBREON); await early.page.settle(60); } finally { early.page.close(); }
  const other = shop({url: ROOT + "?conversation=00000000-0000-4000-8000-000000000999"});
  try { await other.page.settle(60); assert.match(other.page.text, /This conversation expired or is unavailable\. Start a new chat\./, "with no card in it, the link says so"); } finally { other.page.close(); }
});

test("after Back and Forward, and after a reload, the page's own Back returns to the page before it and leaves nothing behind", async () => {
  const at = await atUmbreon(); let {page} = at;
  try {
    const chat = page.browser.at - 1, address = page.browser.entries[chat].url;
    await page.back(); await page.forward(); await page.settle(20); assert.match(page.hub, /215\/203/);
    await page.tap("Back"); await page.settle(20); assert.equal(page.hub, ""); assert.equal(page.browser.at, chat, "a step back, not a second chat entry"); assert.equal(page.browser.url, address);
    await page.forward(); await page.settle(20); page = await page.reload(); await page.settle(40); assert.match(page.hub, /215\/203/);
    await page.tap("Back"); await page.settle(20); assert.equal(page.hub, ""); assert.equal(page.browser.at, chat); assert.equal(page.browser.reloads, 0); assert.equal(where(page), "Find");
    // From the Watchlist: it is the Watchlist again, not Find.
    await page.tap("Compare buying options", {index: 0}); await page.settle(20); await page.tap("Watch the price", {index: 0}); await page.settle(20); await page.back();
    await page.tap("Watchlist", {index: 0}); await page.settle(20); const list = page.browser.at;
    await page.tap("Check now", {index: 0}); await page.settle(40); await page.back(); await page.forward(); await page.settle(20); assert.match(page.hub, /215\/203/);
    await page.tap("Back"); await page.settle(20); assert.equal(page.hub, ""); assert.equal(where(page), "Watchlist"); assert.equal(page.browser.at, list); assert.match(page.browser.url, /#watchlist$/);
  } finally { page.close(); }
});

// A card opened from the Watchlist and come back to by its address: a reload, Back and Forward, or Orders and Back.
async function cameBack(way, from) {
  const at = await atUmbreon(from); let {page} = at;
  await page.tap("Watch the price", {index: 0}); await page.settle(20); await page.back(); await page.tap("Watchlist", {index: 0}); await page.settle(20); await page.tap("Check now", {index: 0}); await page.settle(40);
  if (way === "reload") page = await page.reload(); else if (way === "forward") { await page.back(); await page.forward(); } else { await page.tap("Orders", {index: 0}); await page.settle(20); await page.back(); }
  await page.settle(40); assert.match(page.hub, /215\/203/, way); return page;
}
test("a card come back to by its address leads to Find when the shopper asks for Find, and only its own Back to the Watchlist", async () => {
  // Re-check 2026-12-25: every one of these showed the Watchlist, and the new search was lost.
  const ways = {"the Find tab": async page => { await page.tap("Find", {index: 0}); }, "a question about another card": async page => { await page.say("Pikachu ex SAR"); },
    "the chat already open": async page => { await page.tap("Conversation history", {index: 0}); await page.settle(20); await page.tap(/^Umbreon VMAX alt art/); }};
  for (const way of ["reload", "forward", "orders"]) for (const [name, leave] of Object.entries(ways)) {
    const page = await cameBack(way), label = way + ", " + name;
    try {
      await leave(page); await page.settle(60); assert.equal(page.hub, "", label); assert.equal(where(page), "Find", label); assert.doesNotMatch(page.browser.url, /#(card|watchlist)/, label);
      if (name.startsWith("a question")) assert.match(page.text, /Pikachu ex SAR .*132\/106/, label);
    } finally { page.close(); }
  }
  const forward = await cameBack("forward"); try { assert.equal(forward.renderer.focused.slice(forward.renderer.focused.lastIndexOf("P")).join(), "P,H2", "the card's page takes the focus, not Find's heading"); } finally { forward.close(); }
  const page = await cameBack("reload"); try { await page.tap("Back"); await page.settle(20); assert.equal(where(page), "Watchlist"); } finally { page.close(); }
});

test("a new search typed on a card come back to by its address shows its results on Find", async () => {
  for (const way of ["reload", "forward", "orders"]) {
    const page = await cameBack(way, shop({offers: {graded: () => []}}));
    try { await page.say("English PSA 9 under $1400"); await page.settle(60); assert.equal(page.hub, "", way); assert.equal(where(page), "Find", way); assert.match(page.text, /English PSA 9 under \$1400 .*English · PSA 9, as the sellers say/, way); } finally { page.close(); }
  }
});

test("a question typed on a card that couldn't open is answered on Find", async () => {
  // Re-check 2026-12-25: the answer lay under the waiting page, or was given there about the chat's last card.
  const {page} = shop({url: ROOT + UMBREON, on: name => name === "catalog/card" ? refuse("live_catalog_unavailable") : null});
  try {
    await page.settle(60); assert.match(page.text, /couldn’t open yet/); assert.equal(page.find(n => n.type === "textarea")[0].props.placeholder.startsWith("Ask about this card"), false);
    await page.say("Pikachu ex SAR"); await page.settle(40); assert.equal(where(page), "Find"); assert.match(page.text, /Pikachu ex SAR .*132\/106/); assert.doesNotMatch(page.text, /couldn’t open yet/); assert.doesNotMatch(page.browser.url, /#card/);
  } finally { page.close(); }
  const at = await atUmbreon(); at.on = name => name === "catalog/card" ? refuse("live_catalog_unavailable") : null;
  try {
    at.page.browser.window.location.hash = "#card=en:SWSH7:095/203:holo"; await at.page.settle(60); assert.match(at.page.text, /couldn’t open yet/);
    await at.page.say("Should I buy it?"); await at.page.settle(40); assert.equal(where(at.page), "Find"); assert.equal(at.page.hub, ""); assert.doesNotMatch(at.page.text, /couldn’t open yet/);
  } finally { at.page.close(); }
});

test("a search refined on a card that couldn't open is refined, as on Find", async () => {
  const at = shop({offers: {graded: () => []}}), {page} = at;
  try {
    await page.settle(); await page.say("English PSA 9 under $1400"); await page.settle(40); at.on = name => name === "catalog/card" ? refuse("live_catalog_unavailable") : null;
    page.browser.window.location.hash = UMBREON; await page.settle(60); assert.match(page.text, /couldn’t open yet/);
    await page.say("under $900"); await page.settle(40); assert.match(page.text, /English · PSA 9, as the sellers say · under \$900\.00/);
  } finally { page.close(); }
});

test("a card left just as its check makes the chat is not what the address says", async () => {
  // Re-check 2026-12-25: the router writes the chat's address a moment later, on the page the shopper is on by then.
  const first = await atUmbreon(); await first.page.tap("Watch the price", {index: 0}); await first.page.settle(20); first.page.close(); first.on = null;
  const page = openShopper(first.backend, {url: ROOT + "#watchlist"}), turn = async () => { await pause(2); page.renderer.flush(); };
  try {
    await page.settle(20); page.browser.slowRouter = 60; page.buttons("Check now")[0].props.onClick({preventDefault() {}, stopPropagation() {}}); page.renderer.flush();
    for (let i = 0; i < 400 && !/conversation=/.test(page.browser.url); i++) await turn(); assert.match(page.browser.url, /conversation=/);
    page.browser.window.history.back(); await pause(10); page.renderer.flush(); assert.equal(page.hub, ""); await page.settle(200); assert.equal(where(page), "Watchlist"); assert.doesNotMatch(page.browser.url, /#card/, "a reload doesn't open the card that was left");
  } finally { page.close(); }
});

test("a first load that takes long can be begun again, more than once", async t => {
  let held = true; const at = shop({url: ROOT + UMBREON, on: name => name === "bootstrap" && held ? new Promise(() => {}) : null}), {page} = at, boots = () => at.asked.filter(r => r === "bootstrap").length;
  const turn = async ms => { await pause(ms); page.renderer.flush(); };
  try {
    await turn(8200); assert.match(page.text, /This is taking longer than usual\./); assert.equal(boots(), 1);
    page.buttons("Try again")[0].props.onClick(); page.renderer.flush(); await turn(20); assert.equal(boots(), 2, "it asks again"); assert.equal(page.buttons("Try again").length, 0);
    await turn(8200); assert.equal(page.buttons("Try again").length, 1, "and may be asked to once more");
    held = false; await page.tap("Try again"); await page.settle(60); assert.match(page.hub, /215\/203/);
  } finally { page.close(); }
});

test("a first load whose card takes long is begun again too, once its chat has come", async () => {
  // Last look 2026-12-25: "Try again" stopped the read and started nothing, for another eight seconds.
  const first = await atUmbreon(), kept = first.page.browser.keep(); first.page.close(); let reads = 0;
  first.on = name => name === "catalog/card" && !reads++ ? new Promise(() => {}) : null; const page = openShopper(first.backend, {persisted: kept});
  try {
    for (let i = 0; i < 83; i++) { await pause(100); page.renderer.flush(); } assert.equal(page.hub, ""); const before = reads;
    page.buttons("Try again")[0].props.onClick(); page.renderer.flush(); await page.settle(60); assert.ok(reads > before); assert.match(page.hub, /215\/203 .*3 offers/); assert.equal(page.browser.url, kept.url);
  } finally { page.close(); }
});

test("when Pot loses sight of the last check, the waiting page and an open card both offer to look again", async () => {
  // Re-check 2026-12-25: three failed reads left "Your last check is still finishing." with no button and nobody looking.
  const at = await atUmbreon(), {page} = at; let down = false;
  const busy = async answer => Response.json({...await (await answer()).json(), busy: true});
  try {
    await pressedMeanwhile(at, async (name, body, answer) => name === "commerce/research" && !at.pressed ? (await pause(150), answer()) : name === "chat-get" && at.pressed !== "done" ? down ? refuse("unavailable") : busy(answer) : null);
    await page.settle(300); assert.match(page.text, /Your last check is still finishing\./); down = true; await page.settle(5200);
    assert.match(page.text, /couldn’t open yet\. Pot couldn’t find out whether your last check has finished\./); assert.doesNotMatch(page.text, /still finishing/);
    at.pressed = "done"; await page.tap("Try again"); await page.settle(60); assert.match(page.hub, /215\/203 .*3 offers/);
    // Stopped on the card's own page.
    at.on = async (name, body, answer) => name === "commerce/research" ? (await pause(400), answer()) : name === "chat-get" && at.pressed !== "over" ? down ? refuse("unavailable") : busy(answer) : null; down = false;
    page.buttons("Check prices again")[0].props.onClick(); await pause(20); page.renderer.flush(); page.buttons("Stop this check")[0].props.onClick(); await page.settle(300); down = true; await page.settle(5200);
    assert.match(page.hub, /Pot couldn’t find out whether your last check has finished\./); assert.equal(page.buttons("Check prices again").length, 0, "no button that does nothing");
    at.pressed = "over"; at.on = null; await page.tapIn("whether your last check has finished", "Try again"); await page.settle(60); assert.doesNotMatch(page.hub, /find out whether/); assert.equal(page.buttons("Check prices again")[0].props.disabled, false);
  } finally { page.close(); }
});

test("Forward to the card whose check still runs shows it at once", async () => {
  const at = await atUmbreon(), {page} = at, turn = async () => { await pause(10); page.renderer.flush(); };
  try {
    await page.back(); at.on = async (name, body, answer) => name === "commerce/research" ? (await pause(300), answer()) : null;
    page.buttons("Compare buying options")[1].props.onClick({preventDefault() {}, stopPropagation() {}}); page.renderer.flush(); await turn(); assert.match(page.hub, /095\/203/);
    page.browser.window.history.back(); await turn(); await turn(); assert.equal(page.hub, ""); page.browser.window.history.forward(); await turn(); await turn();
    assert.match(page.hub, /095\/203 .*Looking for offers…/); assert.doesNotMatch(page.text, /Opening /);
    // The page that shows it takes the focus, not Find's own heading.
    await page.settle(400); assert.match(page.hub, /095\/203/); assert.equal(page.renderer.focused.at(-1), "H2");
  } finally { page.close(); }
});

test("conversation history lies over the card; closing it shows the card, choosing a chat shows that chat on Find", async () => {
  const {page} = await atUmbreon();
  try {
    const first = page.browser.url.replace(/#.*/, "");
    await page.back(); await page.tap("New chat", {index: 0}); await page.settle(20); await page.say("Mew ex SAR 151 Japanese PSA 10 under $500"); await page.tapIn("205/165", "Compare buying options"); await page.settle(20);
    await page.tap("Watch the price", {index: 0}); await page.settle(20); await page.back(); await page.tap("Watchlist", {index: 0}); await page.settle(20);
    for (const from of ["Watchlist", "Find"]) {
      if (from === "Watchlist") await page.tap("Check now", {index: 0}); else { await page.tapIn("215/203", "Compare buying options"); }
      await page.settle(40); const card = page.browser.at; assert.notEqual(page.hub, "", from);
      await page.tap("Conversation history", {index: 0}); await page.settle(20); assert.match(dialog(page), /Your conversations/, from); assert.notEqual(page.hub, "", "the card is still there: " + from); assert.equal(page.browser.at, card + 1);
      await page.back(); assert.equal(dialog(page), ""); assert.notEqual(page.hub, "", from); assert.equal(page.browser.at, card);
      await page.tap("Conversation history", {index: 0}); await page.settle(20); await page.tap(from === "Watchlist" ? /^Umbreon VMAX alt art/ : /^Mew ex SAR 151/); await page.settle(60);
      assert.equal(page.hub, "", from); assert.equal(where(page), "Find", from); assert.match(page.text, from === "Watchlist" ? /215\/203 Secret Rare/ : /205\/165/, from); assert.doesNotMatch(page.browser.url, /#/, from);
      if (from === "Watchlist") assert.equal(page.browser.url, first);
      assert.equal(page.browser.reloads, 0);
    }
  } finally { page.close(); }
});

test("the page under a card is where the shopper left it: its scroll place, and the focus on the button that was pressed", async () => {
  const at = await atUmbreon(), {page} = at, frame = () => page.find(n => n.type === "main")[0].dom;
  try {
    await page.tap("Watch the price", {index: 0}); await page.settle(20); await page.back(); await page.tap("Watchlist", {index: 0}); await page.settle(20);
    let given = 0; const pressed = {isConnected: true, focus() { given++; }}, view = page.browser.window.document;
    // Another card's check still runs, so this one opens by way of its waiting page.
    frame().scrolled(150); at.on = async (name, body, answer) => name === "catalog/card" ? (await pause(60), answer()) : null;
    view.activeElement = pressed; page.buttons("Check now")[0].props.onClick({preventDefault() {}, stopPropagation() {}}); page.renderer.flush(); view.activeElement = view.body;
    await page.settle(200); assert.match(page.hub, /215\/203/); frame().scrolled(0); // the card's page is shorter
    await page.back(); assert.equal(where(page), "Watchlist"); assert.equal(frame().scrollTop, 150); await page.settle(20); assert.equal(given, 1);
    // A card opened by its address has no button to go back to, and another page starts where it is.
    await page.tap("Check now", {index: 0}); await page.settle(40); frame().scrolled(0); await page.tap("Orders", {index: 0}); await page.settle(20); assert.equal(frame().scrollTop, 0);
  } finally { page.close(); }
});

test("a card's waiting page takes the focus, and the button that led to it gets it back", async () => {
  const at = await atUmbreon(), {page} = at; let given = 0;
  try {
    const pressed = {isConnected: true, focus() { given++; }}, view = page.browser.window.document;
    const press = (words, index) => { view.activeElement = pressed; page.buttons(words)[index].props.onClick({preventDefault() {}, stopPropagation() {}}); page.renderer.flush(); view.activeElement = view.body; };
    const turn = async () => { await pause(10); page.renderer.flush(); };
    await page.back(); at.on = async (name, body, answer) => name === "commerce/research" && !at.pressed ? (await pause(120), answer()) : null;
    press("Compare buying options", 1); await turn(); page.browser.window.history.back(); await turn(); await turn(); given = 0; at.pressed = true;
    press("Compare buying options", 0); assert.match(page.text, /Opening Umbreon VMAX…/); assert.equal(page.renderer.focused.at(-1), "P");
    await page.settle(300); assert.match(page.hub, /215\/203/); await page.back(); await page.settle(20); assert.equal(given, 1);
  } finally { page.close(); }
});

test("a card left before its first check has made a chat: the Watchlist it was opened from keeps its address", async () => {
  const first = await atUmbreon(); await first.page.tap("Watch the price", {index: 0}); await first.page.settle(20); first.page.close();
  first.on = async (name, body, answer) => name === "commerce/research" ? (await pause(150), answer()) : null;
  const page = openShopper(first.backend, {url: ROOT + "#watchlist"}), turn = async () => { await pause(10); page.renderer.flush(); };
  try {
    await page.settle(20); page.buttons("Check now")[0].props.onClick({preventDefault() {}, stopPropagation() {}}); page.renderer.flush(); await turn(); await turn(); assert.match(page.hub, /215\/203/);
    page.browser.window.history.back(); await turn(); await turn(); assert.equal(page.hub, ""); assert.doesNotMatch(page.browser.url, /conversation/, "no chat yet");
    await page.settle(300); assert.equal(where(page), "Watchlist"); assert.match(page.browser.url, /conversation=.*#watchlist$/, "a reload shows the same page");
  } finally { page.close(); }
});
