"use strict";
// Pot answers a card question with the card (live 2026-12-24: "Umbreon VMAX 215/203 Evolving Skies PSA 10" and "Mew ex
// 205/165 PSA 10" got a question back and no card). The real page, chat service and catalog reader; only the catalog
// service itself is scripted, by the rules it has (journey/catalog.cjs catalogPage). Card facts are public.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs");
const {openShopper} = require("./helpers/journey/shopper.cjs");
const {conversationText} = require("../src/lib/pokemon/conversationText.cjs");
const {createCatalog, printing} = require("./helpers/journey/catalog.cjs");

const EVS = ["en", "SWSH7", "Evolving Skies"], EN151 = ["en", "SV03.5", "151"], JP151 = ["ja", "SV2A", "ポケモンカード151"], EEVEE = ["ja", "S6A", "イーブイヒーローズ"];
const PRINTINGS = [
  printing(...EVS, "095/203", "Umbreon VMAX", "Holo Rare VMAX"), printing(...EVS, "214/203", "Umbreon VMAX", "Secret Rare", "holo_rainbow"), printing(...EVS, "215/203", "Umbreon VMAX", "Secret Rare"),
  printing(...EVS, "218/203", "Rayquaza VMAX", "Secret Rare"), printing(...EEVEE, "048/069", "ブラッキーVMAX", null), printing(...EEVEE, "095/069", "ブラッキーVMAX", "HR", "unverified_hr_sa"),
  printing(...EN151, "205/165", "Mew ex", "Hyper rare"), printing(...EN151, "151/165", "Mew ex", "Double rare"), {...printing(...JP151, "205/165", "ミュウex", "Special illustration rare"), also: "Mew ex"},
  printing(...JP151, "151/165", "ミュウex", "Double rare"), printing(...EN151, "150/165", "Mewtwo", "Rare"), printing(...EN151, "199/165", "Charizard ex", "Special illustration rare"),
  printing("ja", "SV4A", "シャイニートレジャーex", "349/190", "リザードンex", "SAR"), printing("ja", "SV2D", "クレイバースト", "096/071", "ナンジャモ", "SAR"), printing("en", "SV02", "Paldea Evolved", "269/193", "Iono", "Special illustration rare"),
  printing("en", "BASE1", "Base Set", "002/102", "Blastoise", "Rare", "holo_unlimited"), printing("en", "BASE1", "Base Set", "002/102", "Blastoise", "Rare", "holo_shadowless_1st_edition"),
  printing("en", "SM12", "Cosmic Eclipse", "215/236", "Guzma & Hala", "Ultra Rare"), printing("en", "SWSH8", "Fusion Strike", "157/264", "Gengar VMAX", "Holo Rare VMAX"),
];
const LIST = PRINTINGS.filter(p => p.name === "Umbreon VMAX").map(p => p.card_id);
const ASKED_BACK = "Which printed set code or release name accompanies that number?";
const pot = (printings = PRINTINGS) => createBackend({catalog: createCatalog({printings, realSearch: true, answers: [
  {ask: /SWSH7 215\/203|Umbreon cards/i, cards: LIST}, {ask: /^ブラッキーVMAX S6A 095\/069$/i, cards: ["ja:S6A:095/069:unverified_hr_sa"]}, {ask: /^Gengar cards$/i, cards: ["en:SWSH8:157/264:holo"]},
  {ask: /./, cards: [], next_question: ASKED_BACK}]})});
function shop() { const backend = pot(); return {backend, page: openShopper(backend)}; }
// The printings on the page after the last message, as "language SET number", in the order shown.
function choices(page) {
  const at = page.text.lastIndexOf("CURRENT PRINTING CHOICE");
  return at < 0 ? [] : [...page.text.slice(at).matchAll(/(ENGLISH|JAPANESE) .+? (\S+) · (\S+)/g)].map(m => `${m[1] === "ENGLISH" ? "en" : "ja"} ${m[2]} ${m[3]}`);
}
const count = (backend, route) => backend.requests.filter(r => r.route === route).length;
async function ask(...messages) {
  const {backend, page} = shop();
  await page.settle();
  for (const message of messages) { backend.requests.length = 0; backend.reads.length = 0; await page.say(message); }
  const seen = {backend, page, text: page.text, shown: choices(page), searches: count(backend, "catalog/search"), sent: count(backend, "chat-send")};
  page.close();
  return seen;
}
const BOTH = ["en SV03.5 205/165", "ja SV2A 205/165"], UMBREON = ["en SWSH7 215/203"];

test("the five live questions: the card shows at once, with one search and no question back", async () => {
  for (const [messages, cards] of [
    [["Umbreon VMAX 215/203 Evolving Skies PSA 10"], UMBREON],
    [["Mew ex 205/165 PSA 10"], BOTH],
    [["Japanese Mew ex 205/165 PSA 10 under $400"], ["ja SV2A 205/165"]],
    [["Umbreon VMAX SWSH7 215/203", "Mew ex 205/165"], BOTH],
    [["Umbreon VMAX SWSH7 215/203 PSA 9 under $1500"], UMBREON],
  ]) {
    const seen = await ask(...messages), said = messages.join(" / ");
    assert.deepEqual(seen.shown, cards, said);
    assert.equal(seen.searches, 1, said + ": one search"); assert.equal(seen.sent, 0, said + ": the catalog agent is not asked");
    assert.equal(seen.backend.reads.length, 1, said + ": one read of the catalog");
    assert.doesNotMatch(seen.text, /Which printed set code|couldn’t use|matched every word/, said);
  }
});
test("a grade, a grade range, another grading scale or a price never keeps the card from being found", async () => {
  for (const extra of ["PSA 10", "PSA 9 or 10", "PSA 10 or BGS 9.5", "PSA 9 or better", "BGS 9.5", "graded 10", "near mint", "under $900", "max 800 usd", "¥50,000以下", "budget $400"])
    for (const card of ["Umbreon VMAX 215/203", "Umbreon VMAX #215"]) {
      const seen = await ask(card + " " + extra);
      assert.deepEqual(seen.shown, UMBREON, card + " " + extra); assert.doesNotMatch(seen.text, /matched every word/, card + " " + extra);
    }
});
test("a set counts as the set in words, by its printed letters, or by the English name of a Japanese set", async () => {
  for (const [question, cards] of [
    ["Umbreon VMAX Evolving Skies", ["en SWSH7 095/203", "en SWSH7 214/203", "en SWSH7 215/203"]],
    ["Umbreon VMAX Eevee Heroes", ["ja S6A 048/069", "ja S6A 095/069"]], ["Umbreon VMAX 095/069", ["ja S6A 095/069"]],
    ["Mew ex Pokemon 151", ["en SV03.5 205/165", "en SV03.5 151/165", "ja SV2A 205/165", "ja SV2A 151/165"]], ["Japanese Mew ex 151", ["ja SV2A 205/165", "ja SV2A 151/165"]],
    ["Iono 269/193", ["en SV02 269/193"]], ["ナンジャモ 096/071", ["ja SV2D 096/071"]], ["Iono 96/71", ["ja SV2D 096/071"]],
    ["月亮伊布VMAX 215/203", UMBREON], ["Umbreon VMAX #215", UMBREON],
  ]) assert.deepEqual((await ask(question)).shown, cards, question);
});
test("the printing asked for comes first: the alternate art, the edition", async () => {
  assert.equal((await ask("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500")).shown[0], UMBREON[0]);
  const {text} = await ask("Blastoise 2/102 1st edition");
  assert.ok(text.indexOf("1st edition") > 0 && text.search(/Printing: [^·]*1st/i) < text.search(/Printing: [^·]*unlimited/i), "both editions, the first edition first");
});
test("which of the cards shown: answered from them, with no search", async () => {
  for (const [answer, cards] of [["the Japanese one", ["ja SV2A 205/165"]], ["SV2a", ["ja SV2A 205/165"]], ["Pokemon Card 151, SV2a", ["ja SV2A 205/165"]], ["English please", ["en SV03.5 205/165"]]]) {
    const seen = await ask("Mew ex 205/165 PSA 10", answer);
    assert.deepEqual(seen.shown, cards, answer); assert.equal(seen.searches + seen.sent, 0, answer);
  }
  assert.deepEqual((await ask("Umbreon VMAX Evolving Skies", "215/203")).shown, UMBREON);
  assert.deepEqual((await ask("show me Umbreon cards", "215/203")).shown, UMBREON, "a number picks from the chat's own list");
});
test("an answer none of the cards shown fits leaves them there and says so", async () => {
  const seen = await ask("Umbreon VMAX Evolving Skies", "SV9");
  assert.deepEqual(seen.shown, ["en SWSH7 095/203", "en SWSH7 214/203", "en SWSH7 215/203"]); assert.match(seen.text, /None of the cards shown match that\. Choose one of them, or type the card’s name and number\./);
  assert.equal(seen.sent, 0);
});
test("a new card in a chat is a new search, whatever the chat was about; \"New question:\" works too", async () => {
  for (const message of ["Mew ex 205/165 PSA 10", "what about Mew ex 205/165", "New question: Mew ex 205/165 PSA 10 under $400"])
    for (const before of ["show me Umbreon cards", "Umbreon VMAX 215/203", "Japanese Umbreon VMAX Eevee Heroes PSA 10 under $900"])
      assert.deepEqual((await ask(before, message)).shown, BOTH, before + " / " + message);
});
test("a name or a word mistyped is shown as a choice, never as a match", async () => {
  for (const question of ["Umberon VMAX 215/203", "Umbreon VMAX 215/203 evolving skys", "Umbreon VMAX 215/203 Lost Origin", "Japanese Umbreon VMAX 215/203"]) {
    const seen = await ask(question);
    assert.deepEqual(seen.shown, UMBREON, question); assert.match(seen.text, /No catalog record matched every word of your message\. Showing records for “Umbreon VMAX 215\/203”/, question);
  }
  const wrongTotal = await ask("Umbreon VMAX 215/208");
  assert.deepEqual(wrongTotal.shown, UMBREON); assert.match(wrongTotal.text, /Showing records for “Umbreon VMAX”/);
});
test("another Pokémon's number is not this one's: Pot says so, and shows no card", async () => {
  for (const question of ["Pikachu 215/203", "Pikachu 215/203 PSA 10", "Mewtwo 205/165"]) {
    const seen = await ask(question);
    assert.deepEqual(seen.shown, [], question); assert.match(seen.text, /I couldn’t find that card in Pot’s catalog\. Check the name and the number printed at the bottom of the card\./, question);
    assert.equal(seen.sent, 0, question);
  }
  assert.match((await ask("ピカチュウ 215/203")).text, /このカードはカタログに見つかりませんでした。/);
});
test("questions about cards in general, exclusions and comparisons still go to the catalog agent, with no search first", async () => {
  for (const question of ["recommend me a card", "hello", "show me Umbreon cards", "cute Eevee cards", "who illustrated Umbreon VMAX?", "cards like Umbreon VMAX 215/203", "Umbreon VMAX 215/203 but not that one", "compare Umbreon VMAX 215/203 and Rayquaza VMAX 218/203"]) {
    const seen = await ask(question);
    assert.equal(seen.sent, 1, question); assert.equal(seen.searches, 0, question);
  }
});
test("a chat that already has Pot's question in it takes the set as its answer", async () => {
  for (const answer of ["Pokemon Card 151, SV2a", "SV2a", "151"]) {
    const backend = pot(), made = await backend.chats.create(backend.owner, {});
    const chat = await backend.chats.send(backend.owner, {id: made.id, version: made.version, text: "Japanese Mew ex 205/165 PSA 10 under $400", grade_kept: true});
    assert.equal(chat.messages.at(-1).text, ASKED_BACK);
    const page = openShopper(backend, {url: "https://pot.journey/creator/pokemon-collector/shopper?conversation=" + made.id});
    await page.settle(); await page.say(answer);
    assert.deepEqual(choices(page), ["ja SV2A 205/165"], answer); assert.doesNotMatch(page.text, /couldn’t use/, answer);
    page.close();
  }
});
test("the other language of a card being compared: \"what about the Japanese one?\"", async () => {
  const {page} = shop();
  await page.settle(); await page.say("Mew ex 205/165 PSA 10");
  await page.tapIn("SV03.5 · 205/165", "Compare buying options");
  assert.deepEqual(choices(page), [], "the choice is made");
  await page.say("what about the Japanese one?");
  assert.deepEqual(choices(page), ["ja SV2A 205/165"]);
  page.close();
});
test("in the chat itself, a card goes by its set's printed letters or its Japanese name", async () => {
  for (const [question, cards] of [["Umbreon VMAX EVS 215/203", LIST], ["Umbreon VMAX S6a 095/069", ["ja:S6A:095/069:unverified_hr_sa"]], ["Japanese Umbreon VMAX S6a 095/069", []]]) {
    const backend = pot(), made = await backend.chats.create(backend.owner, {}), chat = await backend.chats.send(backend.owner, {id: made.id, version: made.version, text: question});
    assert.equal(chat.messages[0].text, question, "the shopper's own words stay"); assert.deepEqual(chat.messages.at(-1).cards.map(c => c.card_id).sort(), [...cards].sort(), question);
    if (!cards.length) assert.equal(chat.messages[0].catalogText, "Japanese ブラッキーVMAX S6a 095/069");
  }
});
test("in the chat itself, another Pokémon is a new question and \"the Japanese ones\" is the language", () => {
  const list = {status: "candidate_clarification_needed", goal_question: "Umbreon cards", discovery: {task: "character_cards"}, candidate_cards: PRINTINGS.filter(p => /Umbreon|ブラッキー/.test(p.name))};
  const said = (text, result = list) => JSON.parse(JSON.stringify(conversationText(text, result, "Umbreon cards")));
  for (const [text, question] of [["Lugia", "Lugia cards"], ["Charizard ex", "Charizard ex cards"], ["New question: Lugia", "Lugia cards"], ["New question: Umbreon", "Umbreon cards"], ["ルギア", "ルギア cards"]])
    assert.deepEqual(said(text).action, {type: "ask", question}, text);
  assert.match(said("Lugia", {...list, scope_filters: {language: "ja"}}).notice, /named a language; this search doesn’t keep it/);
  assert.deepEqual(said("Lugia", {...list, scope_filters: {language: "ja"}}).action, {type: "ask", question: "Lugia cards"});
  // The Pokémon shown, or a card whose name can't be read, keeps its reply: it may narrow the list.
  assert.equal(said("Umbreon").action.type, "reply"); assert.equal(said("Lugia", {...list, candidate_cards: [{card_id: "en:X:1:holo"}]}).action.type, "reply");
  for (const [text, reply] of [["the Japanese ones", "Japanese"], ["the Evolving Skies one", "SWSH7"], ["Japanese", "Japanese"], ["Pokemon 151", "Pokemon 151"], ["holo", "holo"], ["the Japanese Evolving Skies ones", "the Japanese Evolving Skies ones"]])
    assert.deepEqual(said(text).action, {type: "reply", text: reply}, text);
});
test("more printings than fit are counted, not shown as all", async () => {
  const backend = pot(Array.from({length: 14}, (_, i) => printing("en", "SM" + (i + 1), "Set " + (i + 1), "101/149", "Eevee", "Common"))), page = openShopper(backend);
  await page.settle(); await page.say("Eevee PSA 10");
  assert.equal(choices(page).length, 12); assert.match(page.text, /Showing 12 of 14 printings\. Add the set or the card’s number to see fewer\./);
  page.close();
});
test("a page kept open over a release that is taken back still finds cards the old way", async () => {
  const {backend, page} = shop(), fetch = backend.fetch;
  let old = 0;
  // The release before this one: it knows no `near`, and searches for the words as they are.
  backend.fetch = async (url, init) => {
    const payload = init?.body && JSON.parse(init.body);
    if (!String(url).endsWith("catalog/search")) return fetch(url, init);
    if (payload.near) return Response.json({error: "invalid_catalog_request"}, {status: 400});
    old++; return Response.json(require("./helpers/journey/catalog.cjs").catalogPage(PRINTINGS, {q: payload.q, limit: 12, offset: 0}));
  };
  await page.settle(); await page.say("Umbreon VMAX SWSH7 215/203 PSA 9 under $1500");
  assert.deepEqual(choices(page), UMBREON); assert.equal(old, 2, "the words as typed, then without the question's own");
  page.close();
});
test("an answer keeps the grade as it is now, not as the question had it", async () => {
  const {backend, page} = shop();
  await page.settle();
  for (const said of ["Umbreon VMAX Evolving Skies PSA 10", "PSA 9 instead", "215/203"]) await page.say(said);
  assert.deepEqual(choices(page), UMBREON);
  await page.tapIn("SWSH7 · 215/203", "Compare buying options");
  assert.match(page.hub, /GradePSA 9(?!\.)/); const [{id}] = await backend.chats.list(backend.owner, {});
  assert.equal((await backend.chats.get(backend.owner, {id})).shopper_request.grade, "9", "and in the chat");
  page.close();
});
test("an answer is about the cards offered, not once another card is being compared", async () => {
  const {page} = shop();
  await page.settle(); await page.say("show me Umbreon cards"); await page.say("Mew ex 205/165");
  assert.deepEqual(choices(page), BOTH);
  await page.tapIn("SWSH7 · 095/203", "Compare buying options"); await page.say("the Japanese one");
  assert.deepEqual(choices(page), [], "Mew is not brought back");
  page.close();
});
test("choices cut to a page are searched again for the answer; choices stay when the search fails", async () => {
  const eevees = [...Array.from({length: 14}, (_, i) => printing("en", "SV0" + i, "Set " + i, "101/149", "Eevee", "Common")), printing("ja", "SV8A", "テラスタルフェスex", "126/187", "イーブイ", "Common"), printing("ja", "SV8A", "テラスタルフェスex", "127/187", "イーブイ", "Common")];
  const backend = pot(eevees), page = openShopper(backend), fetch = backend.fetch;
  await page.settle(); await page.say("Eevee PSA 10");
  assert.equal(choices(page).length, 12);
  backend.fetch = async (url, init) => String(url).endsWith("catalog/search") ? Response.json({error: "catalog_busy"}, {status: 503}) : fetch(url, init);
  await page.say("the Japanese one");
  assert.equal(choices(page).length, 12, "the search failed: the cards are still there"); assert.doesNotMatch(page.text, /None of the cards shown/);
  backend.fetch = fetch; await page.say("the Japanese one");
  assert.deepEqual(choices(page), ["ja SV8A 126/187", "ja SV8A 127/187"]);
  page.close();
});
