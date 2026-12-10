"use strict";
// Structural review 2026-12-09, step 2 (second part): the chat's request also holds the card language and the printing
// words ("alt art", "SAR") of the card question, and turns the page answers itself are kept in the chat, so the server
// owns the chat's grade and those answers survive a reload (walkthrough 10, W10-3).
const test = require("node:test"), assert = require("node:assert/strict");
const R = require("../src/lib/pokemon/shopperRequest.cjs");
const L = require("../src/lib/pokemon/localTurn.cjs");
const shared = require("../src/lib/pokemon/mobileAgent.cjs");
const {askedFirst} = require("../src/lib/pokemon/rarityMark.cjs");
const {createBackend} = require("./helpers/journey/backend.cjs");
const scenes = require("./helpers/journey/scenes.cjs");

test("the card language and printing words are read from the shopper's own words, and refused when denied or unclear", () => {
  for (const [text, language] of [["Japanese Pikachu ex 151", "ja"], ["ピカチュウ 日本語版", "ja"], ["Umbreon VMAX JP", "ja"], ["english Gengar", "en"],
    ["英文版 皮卡丘", "en"], ["Pikachu ex", null], ["not Japanese, the English one please", "en"], ["Japanese or English", null],
    ["no Japanese cards", null], ["Mew ex 151 jpn", "ja"], ["Jpeg of Pikachu", null], ["Pikachu non-Japanese", null]])
    assert.equal(R.cardLanguage(text), language, text);
  for (const [text, altArt, mark] of [["Umbreon VMAX alt art Evolving Skies", true, null], ["umbreon vmax alt-art", true, null],
    ["Giratina V alternate full art", true, null], ["Mew ex SAR 151", false, "SAR"], ["Charizard ex SAR alt art", true, "SAR"],
    ["not the alt art", false, null], ["Pikachu SAR or AR", false, null], ["no SAR please", false, null], ["Umbreon VMAX", false, null]])
    assert.deepEqual(R.printingQualifiers(text), {alt_art: altArt, rarity_mark: mark}, text);
});

test("a new card question replaces the language and printing words; a follow-up keeps them and adds its own", () => {
  let r = R.foldShopperRequest(R.EMPTY, "Japanese Umbreon VMAX alt art PSA 9", {messageId: "a", fresh: true});
  assert.deepEqual([r.grade, r.language, r.qualifiers], ["9", "ja", {alt_art: true, rarity_mark: null}]);
  assert.ok(R.validShopperRequest(r));
  r = R.foldShopperRequest(r, "the Evolving Skies one", {messageId: "b"});
  assert.deepEqual([r.language, r.qualifiers, r.from_message], ["ja", {alt_art: true, rarity_mark: null}, "a"], "a follow-up that names nothing keeps them");
  r = R.foldShopperRequest(r, "SAR", {messageId: "c"});
  assert.deepEqual([r.qualifiers, r.from_message], [{alt_art: true, rarity_mark: "SAR"}, "c"]);
  r = R.foldShopperRequest(r, "Mew ex 151", {messageId: "d", fresh: true});
  assert.deepEqual([r.grade, r.language, r.qualifiers], ["9", null, R.NO_QUALIFIERS], "a new question keeps the chat's grade, not the old card's words");
  // A record from pot#117 (v1) reads as the same grade and limit, with no language or qualifiers.
  const v1 = {schema: "pot.shopper_request.v1", grade: "9", budget: {minor: 150000, currency: "USD"}, from_message: "m"};
  assert.deepEqual(R.currentShopperRequest(v1), {...v1, schema: R.SCHEMA, language: null, qualifiers: R.NO_QUALIFIERS});
  assert.equal(R.currentShopperRequest({...v1, extra: 1}), R.EMPTY);
  assert.equal(R.currentShopperRequest({...r, language: "fr"}), R.EMPTY);
  assert.equal(R.currentShopperRequest({...r, qualifiers: {alt_art: "yes", rarity_mark: null}}), R.EMPTY);
  assert.equal(R.currentShopperRequest({...r, qualifiers: {alt_art: false, rarity_mark: "XYZ"}}), R.EMPTY);
});

test("cards are ordered by the request's printing words and language; the name still comes from this turn's words", () => {
  const card = (n, name, rarity, language = "en", variant = "holo") => ({card_id: `${language}:SWSH7:${n}:${variant}`, collector_number: n, name, rarity, language, set_code: "SWSH7", variant});
  const cards = [card("095/203", "Umbreon VMAX", "Holo Rare VMAX"), card("188/203", "Umbreon V", "Ultra Rare"), card("215/203", "Umbreon VMAX", "Secret Rare"),
    card("095/069", "ブラッキーVMAX", "RR", "ja")];
  const order = list => list.map(c => c.collector_number);
  const altArt = R.foldShopperRequest(R.EMPTY, "Umbreon VMAX alt art", {fresh: true});
  assert.deepEqual(order(askedFirst(cards, "the Evolving Skies one", altArt)), ["215/203", "095/203", "188/203", "095/069"], "a follow-up keeps the alt art first");
  assert.deepEqual(order(askedFirst(cards, "the Evolving Skies one")), order(cards), "the follow-up's words alone order nothing");
  const japanese = R.foldShopperRequest(R.EMPTY, "Japanese Umbreon", {fresh: true});
  assert.deepEqual(order(askedFirst(cards, "Japanese Umbreon", japanese)), ["095/069", "095/203", "188/203", "215/203"]);
  const denied = R.foldShopperRequest(R.EMPTY, "Umbreon VMAX, not the alt art", {fresh: true});
  assert.deepEqual(order(askedFirst(cards, "Umbreon VMAX, not the alt art", denied)), ["095/203", "215/203", "188/203", "095/069"], "a denied alt art is not put first");
});

test("a turn the page answered is kept only with an answer the page gives for those words", () => {
  const giratina = [{name: "Giratina V", collector_number: "185/196", rarity: "Ultra Rare", language: "en"}, {name: "Giratina V", collector_number: "186/196", rarity: "Ultra Rare", language: "en"}];
  const messages = [{role: "user", text: "Giratina V alt art"}, {role: "assistant", status: "accepted", text: "Here are…", cards: giratina}];
  const altArt = shared.altArtAnswer("Which one is the alt art?", giratina);
  assert.ok(L.record("alt_art", "Which one is the alt art?", altArt, {messages, request: R.EMPTY}));
  assert.equal(L.record("alt_art", "Which one is the alt art?", "It is 186/196.", {messages, request: R.EMPTY}), null, "an answer Pot did not write");
  assert.equal(L.record("alt_art", "Which one is the alt art?", altArt, {messages: [], request: R.EMPTY}), null, "no cards were shown");
  for (const flags of [{}, {listings: false}, {sold: false, buyingOptions: false}, {testQuotes: true}])
    assert.ok(L.record("unsupported", "track this price for me", shared.unsupportedAnswer("alerts", flags), {request: R.EMPTY}), JSON.stringify(flags));
  assert.equal(L.record("unsupported", "Pikachu ex 151", shared.unsupportedAnswer("alerts"), {request: R.EMPTY}), null, "words that are not that request");
  assert.equal(L.record("buying_advice", "should I buy this?", shared.BUYING_ADVICE, {request: R.EMPTY})?.request, R.EMPTY);
  assert.equal(L.record("weather", "hi", "hello", {request: R.EMPTY}), null);
  // Words naming eBay are read into the request but never kept: the eBay deletion worker refuses chat text naming it.
  for (const text of ["can you buy it on ebay for me?", "track the price on eBay", "alert me when it drops on ｅＢａｙ"]) {
    const answer = shared.unsupportedAnswer(shared.unsupportedAsk(text));
    assert.ok(L.record("unsupported", text, answer, {request: R.EMPTY}), text);
    assert.deepEqual(L.turnMessages("unsupported", text, answer, {ids: ["a", "b"], time: 1}), [], text);
  }
  const graded = L.record("grade", "PSA 9 on ebay", shared.gradeFilteredNotice("9"), {request: R.EMPTY});
  assert.equal(graded.request.grade, "9", "a grade typed beside eBay is still the chat's");
  assert.equal(L.record("lookup", "Umbreon VMAX 215/203 PSA 9 under $1200 on ebay", undefined, {request: R.EMPTY}).request.budget.minor, 120000);
  // A grade turn: the grade is the chat's from now on, with any of the page's answers for it.
  const nine = L.record("grade", "actually PSA 9", shared.gradeOnlyNotice("9", {listings: true, started: true}), {request: R.EMPTY, messageId: "g"});
  assert.deepEqual([nine.request.grade, nine.request.from_message], ["9", "g"]);
  assert.equal(L.record("grade", "PSA 9", shared.gradeFilteredNotice("9"), {request: R.EMPTY}).request.grade, "9");
  assert.equal(L.record("grade", "PSA 9", shared.gradeFilteredNotice("10"), {request: R.EMPTY}), null, "the answer names another grade");
  const kept = R.foldShopperRequest(R.EMPTY, "PSA 9", {messageId: "x"});
  assert.equal(L.record("grade", "PSA 11", shared.INVALID_GRADE_NOTICE, {request: kept}).request, kept, "a grade Pot cannot filter by changes nothing");
  // A lookup is read in as a new card question and adds no message.
  const lookup = L.record("lookup", "Japanese Umbreon VMAX 215/203 PSA 9 under ¥200,000", undefined, {request: R.EMPTY});
  assert.deepEqual([lookup.request.grade, lookup.request.budget, lookup.request.language], ["9", {minor: 200000, currency: "JPY"}, "ja"]);
  assert.deepEqual(L.turnMessages("lookup", "x", undefined, {ids: [], time: 1}), []);
});

test("the server keeps a page-answered turn in the chat, refuses one it would not give, and leaves the research on screen", async () => {
  const backend = createBackend({catalog: scenes.catalog()});
  const {chats, owner} = backend;
  let chat = await chats.create(owner, {});
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "Giratina V alt art Lost Origin PSA 10"});
  assert.deepEqual([chat.shopper_request.grade, chat.shopper_request.qualifiers.alt_art], ["10", true]);
  const shown = chat.messages.at(-1).cards;
  const answer = shared.altArtAnswer("Which one is the alt art?", shown);
  await assert.rejects(chats.action(owner, {id: chat.id, version: chat.version, action: {type: "note", kind: "alt_art", text: "Which one is the alt art?", answer: "186/196."}}),
    {code: "invalid_chat_request"});
  await assert.rejects(chats.action(owner, {id: chat.id, version: chat.version, action: {type: "note", kind: "alt_art", text: "Which one is the alt art?", answer, extra: 1}}),
    {code: "invalid_chat_request"});
  chat = await chats.action(owner, {id: chat.id, version: chat.version, action: {type: "note", kind: "alt_art", text: "Which one is the alt art?", answer}});
  const [asked, said] = chat.messages.slice(-2);
  assert.deepEqual([asked.role, asked.text, asked.local, said.role, said.text, said.local], ["user", "Which one is the alt art?", "alt_art", "assistant", answer, "alt_art"]);
  chat = await chats.action(owner, {id: chat.id, version: chat.version, action: {type: "note", kind: "grade", text: "actually PSA 9",
    answer: shared.gradeOnlyNotice("9", {listings: true, started: true})}});
  assert.equal(chat.shopper_request.grade, "9", "the chat's grade is the server's");
  assert.equal((await chats.get(owner, {id: chat.id})).shopper_request.grade, "9", "and stays with the chat");
  // A lookup changes the request without a message; the chat list still shows only chats with messages.
  const before = chat.messages.length;
  chat = await chats.action(owner, {id: chat.id, version: chat.version, action: {type: "note", kind: "lookup", text: "Umbreon VMAX 215/203 under $1200"}});
  assert.equal(chat.messages.length, before);
  assert.deepEqual(chat.shopper_request.budget, {minor: 120000, currency: "USD"});
  const empty = await chats.create(owner, {});
  await chats.action(owner, {id: empty.id, version: empty.version, action: {type: "note", kind: "lookup", text: "Umbreon VMAX PSA 9"}});
  assert.ok(!(await chats.list(owner, {})).some(c => c.id === empty.id), "a lookup alone does not make a chat to list");
  // The next message is read as it would be without the page-answered turns between (the earlier question is the
  // shopper's, not "Which one is the alt art?").
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "the Giratina V one"});
  let control = await chats.create(owner, {});
  control = await chats.send(owner, {id: control.id, version: control.version, text: "Giratina V alt art Lost Origin PSA 10"});
  control = await chats.send(owner, {id: control.id, version: control.version, text: "the Giratina V one"});
  assert.equal(chat.messages.at(-1).text, control.messages.at(-1).text);
  assert.deepEqual(chat.messages.at(-1).cards.map(c => c.card_id), control.messages.at(-1).cards.map(c => c.card_id));
});

test("a new question, and only a new one, starts without the earlier question's printing words", async () => {
  const {chats, owner} = createBackend({catalog: scenes.catalog()});
  let chat = await chats.create(owner, {});
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "Umbreon VMAX alt art Evolving Skies"});
  assert.equal(chat.shopper_request.qualifiers.alt_art, true);
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "the Evolving Skies ones"});
  assert.equal(chat.shopper_request.qualifiers.alt_art, true, "a follow-up keeps them");
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "Giratina V Lost Origin SWSH11 186/196"});
  assert.equal(chat.shopper_request.qualifiers.alt_art, false, "a new question does not");
});

test("species the shopper declined stay out of the shown results after a turn Pot answered itself", async () => {
  const {chats, owner} = createBackend({catalog: scenes.catalog()});
  let chat = await chats.create(owner, {});
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "Umbreon"});
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "no Umbreon"});
  const names = c => (c.workspace?.result?.candidate_cards || []).map(card => card.name);
  assert.ok(!names(chat).some(n => /Umbreon/.test(n)), "declined");
  chat = await chats.action(owner, {id: chat.id, version: chat.version, action: {type: "note", kind: "unsupported", text: "track this price for me",
    answer: shared.unsupportedAnswer("alerts")}});
  assert.ok(!names(chat).some(n => /Umbreon/.test(n)), "still declined after the kept turn");
});

test("the previous catalog question is the shopper's own, never a turn the page answered", () => {
  const {lastShopperQuestion} = require("../src/lib/pokemon/conversations.cjs");
  const messages = [{role: "user", text: "Japanese Umbreon VMAX SWSH7 215/203"}, {role: "assistant", text: "…"}, {role: "user", text: "research", commerce: {}},
    ...L.turnMessages("unsupported", "track this price for me", shared.unsupportedAnswer("alerts"), {ids: ["a", "b"], time: 1})];
  assert.equal(lastShopperQuestion(messages).text, "Japanese Umbreon VMAX SWSH7 215/203");
});

test("a turn's words are kept exactly when the eBay deletion worker's seal accepts them in a chat", () => {
  const {sealNonEbayState} = require("../src/lib/pokemon/ebayStateProvenance.cjs");
  const {KEY, stateKey} = require("./helpers/ebay-memory.cjs");
  const id = "00000000-0000-4000-8000-0000000000c1", name = stateKey("chats", undefined, id), NOW = 1900000000000;
  const fresh = {id, version: 0, title: "New chat", createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86400000, messages: [], workspaceId: null, pending: null, requiresReconfirmation: true};
  const sealed = sealNonEbayState(name, fresh, KEY, {origin: "catalog", sources: ["catalog"]});
  for (const text of ["PSA 9", "track this price for me", "PSA 9 on ebay", "ｅＢａｙ", "PSA 9 https://%65bay.com/itm/1", "PSA 9 https://e\u00adbay.com/x",
    "PSA 9 //EBAY.com/x", "PSA 9 https://example.com/ebay-like", "PSA 9 https://example.com/a", "PSA 9 https://shop.example/?q=e%62ay"]) {
    const accepted = !!sealNonEbayState(name, {...fresh, version: 1, messages: [{id: "m", role: "user", status: "submitted", text, createdAt: NOW}]}, KEY,
      {origin: "catalog", sources: ["catalog"]}, sealed);
    assert.equal(L.keepsText(text), accepted, text);
  }
});

test("a chat with kept local turns and the v2 request still passes the eBay deletion worker's seal check", () => {
  const {sealNonEbayState, verifyNonEbaySeal} = require("../src/lib/pokemon/ebayStateProvenance.cjs");
  const {KEY, stateKey} = require("./helpers/ebay-memory.cjs");
  const id = "00000000-0000-4000-8000-0000000000a1", name = stateKey("chats", undefined, id), NOW = 1900000000000;
  const fresh = {id, version: 0, title: "New chat", createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86400000, messages: [], workspaceId: null, pending: null, requiresReconfirmation: true};
  const sealed = sealNonEbayState(name, fresh, KEY, {origin: "catalog", sources: ["catalog"]});
  assert.ok(sealed);
  const request = R.foldShopperRequest(R.EMPTY, "Japanese Umbreon VMAX alt art SAR PSA 9 under ¥200,000", {messageId: "m1", fresh: true});
  const messages = L.turnMessages("grade", "actually PSA 9", shared.gradeOnlyNotice("9", {listings: true, started: true}),
    {messages: [], ids: ["00000000-0000-4000-8000-0000000000b1", "00000000-0000-4000-8000-0000000000b2"], time: NOW});
  const next = {...fresh, version: 1, updatedAt: NOW + 1, title: "actually PSA 9", messages, shopperRequest: request};
  const resealed = sealNonEbayState(name, next, KEY, {origin: "catalog", sources: ["catalog"]}, sealed);
  assert.ok(resealed, "the worker's rules accept the new shape");
  assert.equal(verifyNonEbaySeal(name, resealed, KEY), true);
});
