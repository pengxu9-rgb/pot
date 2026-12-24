"use strict";
// Live 2026-12-24: a price check took 15 s and a card question 14 s, 5 to 6 of them before any work began: an empty chat was
// made first, then a note, then the search. What the shopper sees now, and that nothing is lost by it.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs"), {text: words} = require("./helpers/journey/render.cjs");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const QUESTION = "Umbreon VMAX 215/203 PSA 9 under $1500", CARD = "215/203 Secret Rare · Alternate art";
// hold(route, payload): a promise to wait for before the server answers that request, or nothing.
function shop(hold = () => null) {
  const base = scenes.offers(), backend = createBackend({catalog: scenes.catalog(), offers: base}), answer = backend.fetch, at = {hold, sent: []};
  backend.fetch = async (url, init) => {
    const route = String(url).split("/pokemon-collector/")[1], payload = init?.body ? JSON.parse(init.body) : {};
    at.sent.push({route, payload}); const wait = at.hold(route, payload); if (wait) await wait;
    if (init?.signal?.aborted) throw init.signal.reason; return answer(url, init);
  };
  return Object.assign(at, {backend, page: openShopper(backend)});
}
const gate = () => { let open; const wait = new Promise(resolve => { open = resolve; }); return {wait, open}; };
const chats = at => at.sent.filter(r => /^chat-(create|send|action)$/.test(r.route) || r.payload.conversation).map(r => r.route);
// A held request keeps the page from ever settling: give it turns of the event loop instead.
const turns = async (page, n = 40) => { for (let i = 0; i < n; i++) { await pause(1); page.renderer.flush(); } };
const checkOf = at => at.sent.find(r => r.route === "commerce/research" && r.payload.conversation);

test("cards show as soon as the search answers; what the question said is kept behind them", async () => {
  const note = gate(), at = shop(route => route === "chat-action" ? note.wait : null), {page} = at;
  try {
    await page.settle(); page.say(QUESTION).catch(() => {}); await turns(page);
    assert.match(page.text, /215\/203/, "the cards are there while the note is still being saved"); assert.equal(page.buttons("Compare buying options").some(b => !b.props.disabled), true);
    assert.doesNotMatch(page.browser.url, /conversation=/); note.open(); await page.settle(30);
    assert.match(page.browser.url, /conversation=/); assert.deepEqual(chats(at), ["chat-action"], "one save, no empty chat first");
    const chat = (await at.backend.chats.get(at.backend.owner, {id: new URL(page.browser.url).searchParams.get("conversation")}));
    assert.equal(chat.shopper_request.grade, "9"); assert.equal(chat.shopper_request.budget.minor, 150000);
    await page.tap("New chat", {index: 0}); await page.settle(20); await page.tap("Conversation history", {index: 0}); await page.settle(20);
    assert.doesNotMatch(page.find(n => n.type === "dialog" && n.dom?.open).map(words).join(" "), /New chat/, "a chat with nothing said in it is not in the history");
  } finally { note.open(); page.close(); }
});

test("a check asked for while the note is still being saved goes into that chat, and its price limit already counts", async () => {
  const note = gate(), at = shop(route => route === "chat-action" ? note.wait : null), {page} = at;
  try {
    await page.settle(); page.say(QUESTION).catch(() => {}); await turns(page);
    page.tapIn(CARD, "Compare buying options").catch(() => {}); await turns(page);
    assert.match(page.hub, /\$1,500\.00/, "the limit from the question"); assert.equal(checkOf(at), undefined, "the marketplaces wait for the chat"); assert.match(page.hub, /Shopify/, "Shopify doesn't");
    note.open(); await page.settle(40);
    const check = checkOf(at).payload.conversation; assert.equal(check.create, undefined); assert.equal(check.version, 1);
    assert.equal(new URL(page.browser.url).searchParams.get("conversation"), check.id); assert.equal(at.sent.filter(r => r.payload.create || r.payload.conversation?.create).length, 1, "one chat");
  } finally { note.open(); page.close(); }
});

test("a new chat started while the note is being saved stays empty", async () => {
  const note = gate(), at = shop(route => route === "chat-action" ? note.wait : null), {page} = at;
  try {
    await page.settle(); page.say(QUESTION).catch(() => {}); await turns(page);
    page.tap("New chat", {index: 0}).catch(() => {}); await turns(page); note.open(); await page.settle(40);
    assert.doesNotMatch(page.browser.url, /conversation=/); assert.doesNotMatch(page.text, /215\/203/);
  } finally { note.open(); page.close(); }
});

test("a question for the agent goes out once, making its chat itself", async () => {
  const at = shop(), {page} = at;
  try {
    await page.settle(); await page.say("Which Umbreon cards are popular?"); await page.settle(40);
    const sends = at.sent.filter(r => r.route === "chat-send"); assert.equal(sends.length, 1); assert.equal(sends[0].payload.create, true); assert.equal(sends[0].payload.version, 0);
    assert.deepEqual(chats(at), ["chat-send"]); assert.equal(new URL(page.browser.url).searchParams.get("conversation"), sends[0].payload.id);
  } finally { page.close(); }
});

test("a first question the server never got leaves the page as it was, ready to send again", async () => {
  let refuse = true; const at = shop(route => route === "chat-send" && refuse ? Promise.reject(Object.assign(Error("offline"), {name: "TypeError"})) : null), {page} = at;
  try {
    await page.settle(); await page.say("Which Umbreon cards are popular?"); await page.settle(40);
    assert.doesNotMatch(page.browser.url, /conversation=/); refuse = false;
    await page.say("Which Umbreon cards are popular?"); await page.settle(40); assert.match(page.browser.url, /conversation=/);
  } finally { page.close(); }
});

test("Stop on a first check ends it in the chat it was making, and the page is ready again", async () => {
  // From the Watchlist there is no chat yet. The check is recorded; the marketplaces don't answer.
  const slow = gate(); let held = false; const base = scenes.offers(), backend = createBackend({catalog: scenes.catalog(), offers: {...base, sidecar: (...a) => held ? slow.wait.then(() => base.sidecar(...a)) : base.sidecar(...a)}});
  const answer = backend.fetch, sent = [];
  backend.fetch = (url, init) => { sent.push({route: String(url).split("/pokemon-collector/")[1], payload: init?.body ? JSON.parse(init.body) : {}});
    return Promise.race([answer(url, init), new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal.reason), {once: true}))]); };
  const page = openShopper(backend);
  try {
    await page.settle(); await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500"); await page.settle(20); await page.tapIn(CARD, "Compare buying options"); await page.settle(20);
    await page.tap("Watch"); await page.settle(20); await page.tap("Close panel"); await page.settle(20); await page.tap("New chat", {index: 0}); await page.settle(20); await page.tap("Watchlist", {index: 0}); await page.settle(20);
    held = true; sent.length = 0; page.tap("Check now").catch(() => {}); await turns(page);
    const made = sent.find(r => r.payload.conversation?.create)?.payload.conversation.id; assert.ok(made); assert.ok(page.buttons(/^Stop/).length, "Stop is offered");
    page.tap(/^Stop/, {index: 0}).catch(() => {}); await turns(page); await page.settle(40);
    assert.deepEqual(sent.filter(r => /^chat-(cancel|get)$/.test(r.route)).map(r => [r.route, r.payload.id]).slice(0, 2), [["chat-cancel", made], ["chat-get", made]]);
    assert.equal((await backend.chats.get(backend.owner, {id: made})).busy, false); assert.match(page.browser.url, new RegExp(made));
    held = false; await page.tap("Close panel"); await page.settle(20); await page.tap("Find", {index: 0}); await page.settle(20);
    await page.say("Which Umbreon cards are popular?"); await page.settle(40); assert.equal(sent.filter(r => r.route === "chat-send").length, 1, "the next question goes out"); assert.doesNotMatch(page.text, /still settling/);
  } finally { slow.open(); page.close(); }
});

test("the message box is ready after sign-in, before the saved cards and the chat list arrive", async () => {
  // The lists are read at once, and only their answers are slow: they don't know the chat made meanwhile.
  const lists = gate(), backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), answer = backend.fetch;
  backend.fetch = async (url, init) => { const reply = await answer(url, init); if (/(bookmark|chat)-list$/.test(url)) await lists.wait; return reply; };
  const page = openShopper(backend);
  const box = () => page.find(n => n.type === "textarea")[0].props;
  try {
    await turns(page); assert.equal(!!box().disabled, false); page.say("Which Umbreon cards are popular?").catch(() => {}); await turns(page);
    assert.match(page.browser.url, /conversation=/); assert.match(page.text, /Umbreon/);
    page.tap("Watchlist", {index: 0}).catch(() => {}); await turns(page, 6); assert.doesNotMatch(page.text, /Nothing watched yet/, "not yet known"); page.tap("Find", {index: 0}).catch(() => {}); await turns(page, 6); lists.open(); await page.settle(40);
    await page.tap("Conversation history", {index: 0}); await page.settle(20); assert.match(page.find(n => n.type === "dialog" && n.dom?.open).map(words).join(" "), /Which Umbreon cards are popular\?/, "the list that arrived late doesn't drop the new chat");
  } finally { lists.open(); page.close(); }
});

test("an old chat shows when it arrives, not after the lists", async () => {
  const first = shop(); await first.page.settle(); await first.page.say("Which Umbreon cards are popular?"); await first.page.settle(40);
  const lists = gate(), kept = first.page.browser.keep(); first.page.close();
  const answer = first.backend.fetch; first.backend.fetch = async (url, init) => { if (/(bookmark|chat)-list$/.test(url)) await lists.wait; return answer(url, init); };
  const page = openShopper(first.backend, {persisted: kept});
  try { await turns(page); assert.match(page.text, /Which Umbreon cards are popular\?/); assert.equal(!!page.find(n => n.type === "textarea")[0].props.disabled, false); }
  finally { lists.open(); page.close(); }
});

test("saved cards that fail to load leave the page usable, say so, and Refresh reads them again", async () => {
  let fail = true; const at = shop(route => route === "bookmark-list" && fail ? Promise.reject(Object.assign(Error("lost"), {name: "TypeError"})) : null), {page} = at;
  try {
    await page.settle(40); assert.equal(!!page.find(n => n.type === "textarea")[0].props.disabled, false);
    await page.tap("Watchlist", {index: 0}); await page.settle(20); assert.doesNotMatch(page.text, /Nothing watched yet/, "unread is not empty"); await page.tap("Find", {index: 0}); await page.settle(20);
    const asked = () => at.sent.filter(r => r.route === "bookmark-list").length, before = asked(); fail = false;
    const again = page.buttons(/Refresh conversation|Try again|Refresh$/).filter(b => !b.props.disabled); assert.ok(again.length, page.text.slice(-300));
    await page.tap(/Refresh conversation|Try again|Refresh$/, {index: 0}); await page.settle(40); assert.ok(asked() > before);
    await page.tap("Watchlist", {index: 0}); await page.settle(20); assert.match(page.text, /Nothing watched yet/);
  } finally { page.close(); }
});

test("a chat opened from the Watchlist shows in the chat, and New chat is there at once: neither reloads the page", async () => {
  const at = shop(), {page} = at;
  try {
    await page.settle(); await page.say("Which Umbreon cards are popular?"); await page.settle(40); const chat = page.browser.url;
    const boots = () => at.sent.filter(r => r.route === "bootstrap").length;
    page.tap("New chat", {index: 0}).catch(() => {}); page.renderer.flush(); await turns(page, 3); assert.equal(!!page.find(n => n.type === "textarea")[0].props.disabled, false); assert.doesNotMatch(page.browser.url, /conversation=/);
    await page.settle(20); await page.tap("Watchlist", {index: 0}); await page.settle(20); await page.tap("Conversation history", {index: 0}); await page.settle(20);
    await page.tap(/Which Umbreon cards are popular/, {index: 0}); await page.settle(40);
    assert.equal(page.browser.url.replace(/#.*/, ""), chat); assert.ok(page.find(n => n.type === "textarea").length, "the chat's own view"); assert.match(page.text, /Which Umbreon cards are popular\?/);
    assert.equal(boots(), 1); assert.equal(page.browser.reloads, 0);
  } finally { page.close(); }
});

test("in a chat the agent has answered before, a new question is noted as one before it goes to the agent", async () => {
  const at = shop(), {page} = at;
  try {
    await page.settle(); await page.say("Japanese Umbreon alt art cards, PSA 9 under $1500"); await page.settle(40); at.sent.length = 0;
    await page.say("Giratina alt art PSA 10 under $900"); await page.settle(40);
    assert.deepEqual(chats(at), ["chat-action", "chat-send"]); assert.equal(at.sent.some(r => r.payload.create), false);
    const chat = await at.backend.chats.get(at.backend.owner, {id: new URL(page.browser.url).searchParams.get("conversation")});
    assert.equal(chat.shopper_request.language, null, "the first question's language is not carried into the new one"); assert.equal(chat.shopper_request.grade, "10"); assert.equal(chat.shopper_request.budget.minor, 90000);
  } finally { page.close(); }
});

test("saved cards that failed to load are read again with the shopper's next action", async () => {
  let fail = true; const at = shop(route => route === "bookmark-list" && fail ? Promise.reject(Object.assign(Error("lost"), {name: "TypeError"})) : null), {page} = at;
  try {
    await page.settle(40); fail = false; const asked = () => at.sent.filter(r => r.route === "bookmark-list").length, before = asked();
    await page.say("Which Umbreon cards are popular?"); await page.settle(40); assert.equal(asked(), before + 1);
    await page.tap("Watchlist", {index: 0}); await page.settle(20); assert.match(page.text, /Nothing watched yet/);
  } finally { page.close(); }
});

// Independent review of pot#147.
const SECOND = "Umbreon V 189/203 PSA 10 under $900";
const chatOf = page => new URL(page.browser.url).searchParams.get("conversation");
const box = page => page.find(n => n.type === "textarea")[0].props;
const lost = () => Promise.reject(Object.assign(Error("The connection dropped"), {name: "TypeError"}));

test("two quick questions share one chat, and the second one's limit is the one that counts", async () => {
  let first = true; const note = gate(), at = shop(route => { if (route !== "chat-action" || !first) return null; first = false; return note.wait; }), {page} = at;
  try {
    await page.settle(); page.say(QUESTION).catch(() => {}); await turns(page); page.say(SECOND).catch(() => {}); await turns(page);
    note.open(); await page.settle(40); const notes = at.sent.filter(r => r.route === "chat-action").map(r => r.payload);
    assert.equal(notes.length, 2); assert.equal(notes[0].create, true); assert.equal(notes[1].create, undefined); assert.equal(notes[1].id, notes[0].id); assert.equal(chatOf(page), notes[0].id);
    const chat = await at.backend.chats.get(at.backend.owner, {id: chatOf(page)}); assert.equal(chat.shopper_request.grade, "10"); assert.equal(chat.shopper_request.budget.minor, 90000);
    await page.tap("Compare buying options", {index: 0}); await page.settle(20); assert.match(page.hub, /\$900\.00/);
  } finally { note.open(); page.close(); }
});

test("a question for the agent waits for the note before it, and goes into the chat that note makes", async () => {
  const note = gate(), at = shop(route => route === "chat-action" ? note.wait : null), {page} = at;
  try {
    await page.settle(); page.say(QUESTION).catch(() => {}); await turns(page); page.say("Which Umbreon cards are popular?").catch(() => {}); await turns(page);
    assert.equal(at.sent.some(r => r.route === "chat-send"), false); note.open(); await page.settle(40);
    const [send] = at.sent.filter(r => r.route === "chat-send").map(r => r.payload); assert.equal(send.create, undefined); assert.equal(send.version, 1); assert.equal(send.id, at.sent.find(r => r.route === "chat-action").payload.id);
  } finally { note.open(); page.close(); }
});

test("Stop lets go of a stuck note: the next question is sent at once, and the note isn't cut off", async () => {
  let cut = false; const note = gate(), at = shop(route => route === "chat-action" ? note.wait : null), {page} = at, answer = at.backend.fetch;
  at.backend.fetch = (url, init) => { if (/chat-action$/.test(url)) init.signal?.addEventListener("abort", () => { cut = true; }); return answer(url, init); };
  try {
    await page.settle(); page.say(QUESTION).catch(() => {}); await turns(page); page.say("Which Umbreon cards are popular?").catch(() => {}); await turns(page);
    page.tap(/^Stop/, {index: 0}).catch(() => {}); await turns(page); assert.equal(!!box(page).disabled, false);
    page.say("Which Umbreon cards are popular?").catch(() => {}); await turns(page); const sends = at.sent.filter(r => r.route === "chat-send"); assert.equal(sends.length, 1); assert.equal(sends[0].payload.create, true);
    const chat = chatOf(page); assert.equal(chat, sends[0].payload.id); note.open(); await page.settle(40); assert.equal(chatOf(page), chat, "the note that ends late doesn't change the chat"); assert.equal(cut, false);
  } finally { note.open(); page.close(); }
});

test("a note that takes longer than ten seconds holds nothing up", async () => {
  const note = gate(), at = shop(route => route === "chat-action" ? note.wait : null), {page} = at;
  try {
    await page.settle(); page.say(QUESTION).catch(() => {}); await turns(page); page.say("Which Umbreon cards are popular?").catch(() => {}); await turns(page, 100);
    assert.equal(at.sent.some(r => r.route === "chat-send"), false); await pause(10200); await turns(page); assert.equal(at.sent.filter(r => r.route === "chat-send").length, 1);
  } finally { note.open(); page.close(); }
});

test("New chat mends a page whose last save was never read back", async () => {
  let fail = false; const at = shop(route => fail && /^bookmark-/.test(route) ? lost() : null), {page} = at;
  try {
    await page.settle(); await page.say("Which Umbreon cards are popular?"); await page.settle(40); fail = true;
    await page.tap(/^Watch /, {index: 0}); await page.settle(60); assert.equal(!!box(page).disabled, true, "nothing may act on an unknown save"); fail = false;
    await page.tap("New chat", {index: 0}); await page.settle(40); assert.equal(!!box(page).disabled, false); assert.doesNotMatch(page.browser.url, /conversation=/);
  } finally { page.close(); }
});

test("an old chat is asked for before the lists, which the server would answer first", async () => {
  const first = shop(); await first.page.settle(); await first.page.say("Which Umbreon cards are popular?"); await first.page.settle(40);
  const kept = first.page.browser.keep(), held = gate(), answer = first.backend.fetch, sent = []; first.page.close();
  first.backend.fetch = async (url, init) => { const route = String(url).split("/pokemon-collector/")[1]; sent.push(route); if (route === "chat-get") await held.wait; return answer(url, init); };
  const page = openShopper(first.backend, {persisted: kept});
  try { await turns(page); assert.deepEqual(sent, ["bootstrap", "chat-get"]); held.open(); await page.settle(40); assert.ok(sent.includes("chat-list") && sent.includes("bookmark-list")); }
  finally { held.open(); page.close(); }
});

test("a chat the server no longer has leaves the history when the lists are read again", async () => {
  const at = shop(), {page} = at;
  try {
    await page.settle(); await page.say("Which Umbreon cards are popular?"); await page.settle(40); const gone = chatOf(page);
    await page.tap("New chat", {index: 0}); await page.settle(20); await page.say("Which Giratina cards are popular?"); await page.settle(40); const other = chatOf(page);
    await page.tap("New chat", {index: 0}); await page.settle(20); await at.backend.chats.delete(at.backend.owner, {id: gone});
    const history = async () => { await page.tap("Conversation history", {index: 0}); await page.settle(20); return page.find(n => n.type === "dialog" && n.dom?.open).map(words).join(" "); };
    assert.match(await history(), /Which Umbreon/); await page.tap(/Which Giratina cards/, {index: 0}); await page.settle(40); assert.equal(chatOf(page), other);
    const shown = await history(); assert.match(shown, /Which Giratina/); assert.doesNotMatch(shown, /Which Umbreon/);
  } finally { page.close(); }
});

test("an older server that can't make a chat this way: the page says to reload", async () => {
  const at = shop(), {page} = at, answer = at.backend.fetch;
  at.backend.fetch = (url, init) => /"create":true/.test(init?.body || "") ? Promise.resolve(new Response(JSON.stringify({error: /commerce/.test(url) ? "invalid_commerce_request" : "invalid_chat_request"}), {status: 400})) : answer(url, init);
  try { await page.settle(); await page.say("Which Umbreon cards are popular?"); await page.settle(40); assert.match(page.text, /Pot has changed since this page was opened\. Reload the page, then try again\./); }
  finally { page.close(); }
});
