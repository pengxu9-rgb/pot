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
  ...printings.map(p => ({ask: new RegExp("^Inspect catalog record " + p.card_id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$"), question: true, cards: [p.card_id]})),
  {ask: /SWSH7 215\/203|Umbreon cards/i, cards: LIST}, {ask: /^ブラッキーVMAX S6A 095\/069$/i, cards: ["ja:S6A:095/069:unverified_hr_sa"]}, {ask: /^Gengar cards$/i, cards: ["en:SWSH8:157/264:holo"]}, {ask: /anything else like that/i, cards: LIST},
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
  for (const question of ["Blastoise 2/102 1st edition", "1st edition Blastoise PSA 7 under $9000"]) {
    const {text, shown} = await ask(question);
    assert.deepEqual(shown, ["en BASE1 002/102"], question); assert.match(text, /Printing: Holo Shadowless 1st Edition/); assert.doesNotMatch(text, /Unlimited|matched every word/, question);
  }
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
  await page.settle(); await page.say("Eevee https://snkrdunk.com/apparels/12345");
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
  assert.deepEqual(choices(page), UMBREON); assert.equal(old, 1, "the page has taken the grade and the price out itself");
  page.close();
});
test("an answer keeps the grade as it is now, not as the question had it", async () => {
  for (const [steps, card, row] of [[["Umbreon VMAX Evolving Skies PSA 10", "PSA 9 instead", "215/203"], UMBREON, "SWSH7 · 215/203"], [["Mew ex 205/165 PSA 10", "PSA 9 instead", "the Japanese one"], [BOTH[1]], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10", "english", "PSA 9 instead", "no, japanese"], [BOTH[1]], "SV2A · 205/165"]]) {
    const {backend, page} = shop();
    await page.settle(); for (const said of steps) await page.say(said);
    assert.deepEqual(choices(page), card);
    await page.tapIn(row, "Compare buying options");
    assert.match(page.hub, /GradePSA 9(?!\.)/); const [{id}] = await backend.chats.list(backend.owner, {});
    assert.equal((await backend.chats.get(backend.owner, {id})).shopper_request.grade, "9", "and in the chat");
    page.close();
  }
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
  await page.settle(); await page.say("Eevee https://snkrdunk.com/apparels/12345");
  assert.equal(choices(page).length, 12);
  backend.fetch = async (url, init) => String(url).endsWith("catalog/search") ? Response.json({error: "catalog_busy"}, {status: 503}) : fetch(url, init);
  await page.say("the Japanese one");
  assert.equal(choices(page).length, 12, "the search failed: the cards are still there"); assert.doesNotMatch(page.text, /None of the cards shown/);
  backend.fetch = fetch; await page.say("the Japanese one");
  assert.deepEqual(choices(page), ["ja SV8A 126/187", "ja SV8A 127/187"]);
  page.close();
});
const VMAX = ["en SWSH7 095/203", "en SWSH7 214/203", "en SWSH7 215/203", "ja S6A 048/069", "ja S6A 095/069"], ALT = ["en SWSH7 215/203", "ja S6A 095/069"];
test("art and rarity words after choices leave the cards whose record carries them, in either wording, with nothing asked", async () => {
  for (const [answer, cards] of [["alt art", ALT], ["alt", ALT], ["the alternate one", ALT], ["the alt art one", ALT], ["which one is the alt art?", ALT], ["SAの方", ALT], ["异图的", ALT], ["rainbow", ["en SWSH7 214/203"]], ["the Japanese alt art", ["ja S6A 095/069"]]]) {
    const seen = await ask("umbreon vmax", answer);
    assert.deepEqual(seen.shown, cards, answer); assert.equal(seen.searches + seen.sent, 0, answer); assert.doesNotMatch(seen.text, /None of these cards/, answer);
  }
  assert.deepEqual((await ask("Mew ex 205/165", "SAR")).shown, ["ja SV2A 205/165"], "by the record: the English one reads Hyper rare");
});
test("where no card's record carries the word, all stay and Pot says so once, in the shopper's language", async () => {
  for (const [answer, said] of [["full art", "None of these cards is marked “full art” in Pot’s card data."], ["is there a SAR?", "None of these cards is marked “SAR” in Pot’s card data."],
    ["フルアートの方", "Pot のカードデータでは、この中に「フルアート」と記載されたカードはありません。"], ["有彩虹的吗", null], ["全图的", "Pot 的卡片资料里，这些卡都没有标注“全图”。"]]) {
    const seen = await ask("umbreon vmax", answer);
    if (said) { assert.deepEqual(seen.shown, VMAX, answer); assert.equal(seen.text.split(said).length, 2, answer + ": " + said); } else assert.deepEqual(seen.shown, ["en SWSH7 214/203"], answer);
    assert.equal(seen.searches + seen.sent, 0, answer);
  }
});
test("\"the second one\" is the second card shown, and nothing is bought or checked for it", async () => {
  for (const [answer, card] of [["the first one", BOTH[0]], ["first", BOTH[0]], ["the second one", BOTH[1]], ["2nd", BOTH[1]], ["the last one", BOTH[1]], ["第一张", BOTH[0]], ["第二張", BOTH[1]], ["2番目の方で", BOTH[1]], ["最初の", BOTH[0]]]) {
    const seen = await ask("Mew ex 205/165 PSA 10", answer);
    assert.deepEqual(seen.shown, [card], answer); assert.deepEqual(seen.backend.requests.filter(r => !/^catalog\/card$/.test(r.route)).map(r => r.route), [], answer);
  }
  assert.deepEqual((await ask("show me Umbreon cards", "the third one")).shown, UMBREON, "in the chat agent's own list too");
  const art = await ask("show me Umbreon cards", "alt art");
  assert.equal(art.sent, 1, "that list may be cut: which of its cards is an alternate art is the agent's to say"); assert.deepEqual(art.shown, []);
  const none = await ask("Mew ex 205/165", "the third one");
  assert.deepEqual(none.shown, BOTH); assert.match(none.text, /None of the cards shown match that\./);
});
test("choices stay when the catalog agent answers with no card, and can still be answered", async () => {
  for (const message of ["1", "2", "which is better?", "the left one", "hello"]) {
    const seen = await ask("Mew ex 205/165", message);
    assert.equal(seen.sent, 1, message + ": asked, as before"); assert.ok(seen.text.includes(ASKED_BACK), message); assert.deepEqual(seen.shown, BOTH, message);
  }
  const {page} = shop();
  await page.settle(); await page.say("Mew ex 205/165"); await page.say("2"); await page.say("the Japanese one");
  assert.deepEqual(choices(page), [BOTH[1]]);
  await page.tapIn("SV2A · 205/165", "Compare buying options"); await page.say("which is better?"); // no choices on the page now
  assert.deepEqual(choices(page), []); page.close();
  const later = shop();
  await later.page.settle(); await later.page.say("Mew ex 205/165"); await later.page.say("2");
  await later.page.tapIn("SV03.5 · 205/165", "Compare buying options"); await later.page.say("what about the Japanese one?");
  assert.deepEqual(choices(later.page), [BOTH[1]], "still about them while one is compared"); later.page.close();
});
test("choices go when the agent shows cards or a new chat starts, and stay when its answer never comes", async () => {
  assert.deepEqual((await ask("Mew ex 205/165", "show me Umbreon cards")).shown, []);
  assert.deepEqual((await ask("Mew ex 205/165", "show me Umbreon cards", "the Japanese one")).shown, [], "nor do they come back");
  const more = await ask("Mew ex 205/165", "anything else like that?");
  assert.equal(more.sent, 1); assert.deepEqual(more.shown, [], "the message names no card, but the answer shows some"); assert.match(more.text, /095\/203/);
  const {backend, page} = shop(), fetch = backend.fetch;
  await page.settle(); await page.say("Mew ex 205/165");
  backend.fetch = async (url, init) => String(url).endsWith("chat-send") ? Response.json({error: "catalog_busy"}, {status: 503}) : fetch(url, init);
  await page.say("which is better?");
  assert.deepEqual(choices(page), BOTH, "the answer failed"); backend.fetch = fetch;
  await page.tap("New chat");
  assert.deepEqual(choices(page), []);
  page.close();
});
test("an answer is about the latest question only, found or not", async () => {
  for (const asked of ["Umbreon 999/203", "Espeon 215/203", "Gengar VMAX 1/203", "Gardevoir ex Lost Origin", "tell me about Snorlax"]) for (const answer of ["japanese", "the English one", "SV2a", "holo"]) {
    const seen = await ask("Mew ex 205/165", asked, answer);
    assert.ok(!seen.shown.some(c => c.endsWith("205/165")), asked + " / " + answer + " is not about Mew");
  }
  // A reply to the catalog agent's list is read with the question it narrowed, not the last words alone.
  const list = await ask("Umbreon cards", "holo", "215");
  assert.deepEqual(list.shown, UMBREON);
  // The same where the earlier card was already being compared.
  const {page} = shop();
  await page.settle(); await page.say("Mew ex 205/165"); await page.tapIn("SV03.5 · 205/165", "Compare buying options");
  await page.say("Umbreon 999/203"); assert.match(page.text, /I couldn’t find that card/);
  await page.say("the Japanese one"); assert.deepEqual(choices(page), []); assert.match(page.text, /I couldn’t find that card/);
  page.close();
});
test("a card's cards are the same with and without a grade or a price", async () => {
  for (const question of ["umbreon vmax", "Mew ex 205/165", "Umbreon VMAX Evolving Skies", "Gengar VMAX", "1st edition Blastoise", "reverse holo Blastoise", "Eevee", "Shining Mew", "ブラッキーVMAX"]) {
    const alone = await ask(question);
    for (const terms of ["PSA 10", "under $200", "PSA 9 $100-150", "raw", "BGS 9.5", "95$", "around 100"]) {
      const seen = await ask(question + " " + terms);
      assert.deepEqual([seen.shown, seen.sent], [alone.shown, alone.sent], question + " " + terms);
    }
  }
});
test("cards the catalog matched on parts of words are not shown as the card, with or without a grade", async () => {
  const flash = [printing("en", "XY2", "Flashfire", "011/106", "Pikachu ex", "Ultra Rare")];
  for (const question of ["Ash Pikachu ex", "Ash Pikachu ex PSA 10 under $200"]) {
    const backend = pot(flash), page = openShopper(backend);
    await page.settle(); await page.say(question);
    assert.deepEqual(choices(page), [], question); assert.equal(count(backend, "chat-send"), 1, question + ": the agent answers");
    page.close();
  }
});
test("a number that may be a price, a count or a grade never picks a card", async () => {
  for (const terms of ["$95-150", "95$", "95€", "around 95", "for 95 pounds", "95 bucks tops", "my budget is 95", "between 95 and 150", "95 sgd", "price 95", "95 max", "$50 to 95", "95円以下"])
    assert.deepEqual((await ask("umbreon vmax " + terms)).shown, VMAX, terms);
  assert.deepEqual((await ask("6x umbreon vmax")).shown, VMAX);
  // It may still be the card's: those that have it come first.
  for (const question of ["umbreon vmax 215 PSA 10", "umbreon vmax asking 215", "umbreon vmax 215 a piece", "umbreon vmax wtb 215", "2021 umbreon vmax 215"]) {
    const {shown} = await ask(question);
    assert.equal(shown[0], UMBREON[0], question); assert.deepEqual([...shown].sort(), [...VMAX].sort(), question);
  }
  for (const question of ["umbreon vmax #215 PSA 10", "umbreon vmax 215"]) assert.deepEqual((await ask(question)).shown, UMBREON, question);
});
test("a card asked for raw or from another grader is not checked at the PSA grade asked for before", async () => {
  for (const [steps, tap] of [[["Mew ex 205/165 PSA 10", "japanese raw"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10", "japanese BGS 10"], "SV2A · 205/165"], [["Umbreon VMAX 215/203 PSA 10", "Mew ex 205/165 raw"], "SV2A · 205/165"],
    [["Umbreon VMAX 215/203 PSA 10", "Mew ex 205/165 cgc 9.5", "japanese"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10", "raw instead"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10", "any grade", "japanese"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10", "raw instead", "Umbreon VMAX 215/203"], "SWSH7 · 215/203"]]) {
    const {backend, page} = shop();
    await page.settle(); for (const said of steps) await page.say(said);
    await page.tapIn(tap, "Compare buying options");
    const checks = backend.requests.filter(r => r.route === "commerce/research").map(r => r.payload.query);
    assert.ok(checks.length, steps.join(" / ")); assert.ok(checks.every(q => !/PSA/.test(q)), steps.join(" / ") + ": " + checks[0]);
    page.close();
  }
});
test("choices that stay while the catalog agent is asked are checked at the grade asked for since", async () => {
  const {backend, page} = shop();
  await page.settle(); await page.say("Mew ex 205/165"); await page.say("which one is nicer? PSA 10 pls");
  assert.deepEqual(choices(page), BOTH); assert.equal(count(backend, "chat-send"), 1);
  await page.tapIn("SV2A · 205/165", "Compare buying options");
  assert.match(backend.requests.filter(r => r.route === "commerce/research").at(-1).payload.query, /PSA 10/);
  page.close();
});
test("more printings of the card type than fit: the first of them and how many there are, with the number named on the page", async () => {
  const many = [...Array.from({length: 14}, (_, i) => printing("en", "SV0" + i, "Set " + i, "101/149", "Eevee VMAX", "Rare Holo VMAX")), printing("en", "SV09", "Set 9", "127/149", "Eevee VMAX", "Rare Holo VMAX"), printing("en", "SM1", "Sun & Moon", "101/149", "Eevee", "Common")];
  for (const question of ["Eevee VMAX", "Eevee VMAX PSA 10", "Eevee VMAX 127 PSA 10"]) {
    const page = openShopper(pot(many));
    await page.settle(); await page.say(question);
    assert.equal(choices(page).length, 12, question); assert.ok(choices(page).every(c => c !== "en SM1 101/149"), question); assert.match(page.text, /Showing 12 of 15 printings\./, question);
    if (question.includes("127")) assert.equal(choices(page)[0], "en SV09 127/149");
    page.close();
  }
  // The look-up of that number fails: the cards are there all the same.
  const backend = pot(many), page = openShopper(backend), fetch = backend.fetch;
  await page.settle(); backend.fetch = async (url, init) => /127/.test(String(init?.body)) ? Response.json({error: "catalog_busy"}, {status: 503}) : fetch(url, init);
  await page.say("Eevee VMAX 127 PSA 10");
  assert.equal(choices(page).length, 12); page.close();
});
test("the finish asked for is the printing shown, in either language; none has it: said", async () => {
  const pikachu = ["normal", "reverse", "holo_cosmos"].map(v => printing(...EN151, "025/165", "Pikachu", "Common", v)).concat(["normal", "reverse_masterball", "reverse_pokeball"].map(v => printing(...JP151, "025/165", "ピカチュウ", "Common", v)));
  for (const [question, cards] of [["master ball pikachu 151", ["ja SV2A 025/165"]], ["masterball Pikachu 151 PSA 10 under $300", ["ja SV2A 025/165"]], ["マスターボール ピカチュウ 151", ["ja SV2A 025/165"]], ["english reverse holo pikachu 151", ["en SV03.5 025/165"]]]) {
    const page = openShopper(pot(pikachu));
    await page.settle(); await page.say(question);
    assert.deepEqual(choices(page), cards, question); assert.doesNotMatch(page.text, /matched every word/, question);
    page.close();
  }
  const page = openShopper(pot(pikachu));
  await page.settle(); await page.say("shadowless pikachu 151");
  assert.equal(choices(page).length, 6); assert.match(page.text, /matched every word of your message\. Showing records for “pikachu 151”/);
  page.close();
});
test("the alternate art said short comes first and is not a word the card misses", async () => {
  for (const question of ["umbreon vmax alt evolving skies", "alternate umbreon vmax evolving skies"]) {
    const seen = await ask(question);
    assert.equal(seen.shown[0], UMBREON[0], question); assert.equal(seen.shown.length, 3); assert.doesNotMatch(seen.text, /matched every word/, question);
  }
});
test("a new price limit or grade alone keeps the cards and is used for them", async () => {
  const {backend, page} = shop();
  await page.settle(); await page.say("Mew ex 205/165 PSA 10");
  for (const [said, answer] of [["make it under $300", /Got it\. Compare buying options uses that price limit\./], ["ungraded", /Got it: no PSA grade\./], ["psa 10 pls", /Got it: PSA 10\./], ["forget the grade", /Got it: no PSA grade\./], ["PSA 9 under $200", /Got it: PSA 9\./]]) {
    backend.requests.length = 0; await page.say(said);
    assert.deepEqual(choices(page), BOTH, said); assert.match(page.text, answer, said); assert.equal(count(backend, "chat-send"), 0, said);
  }
  await page.tapIn("SV2A · 205/165", "Compare buying options");
  assert.match(page.hub, /GradePSA 9(?!\.)/); assert.match(page.hub, /Budget\$200\.00/);
  // The same once a card is being compared: the limit counts at once, a new grade checks the stores again.
  backend.requests.length = 0; await page.say("make it under $150");
  assert.match(page.hub, /Budget\$150\.00/); assert.match(page.hub, /GradePSA 9(?!\.)/); assert.match(page.text, /uses that price limit/); assert.equal(count(backend, "commerce/research") + count(backend, "chat-send"), 0);
  await page.say("ungraded instead");
  const last = backend.requests.filter(r => r.route === "commerce/research").map(r => r.payload.query);
  assert.ok(last.length && last.every(q => /SV2A 205\/165$/.test(q)), last.join()); assert.match(page.hub, /Budget\$150\.00/);
  page.close();
});
test("a name Pot can't read shows the number's cards and says so; a type written onto a name is read", async () => {
  for (const question of ["moonbreon 215/203", "moonbreon 215/203 psa 10", "umby vmax 215/203"]) {
    const seen = await ask(question);
    assert.deepEqual(seen.shown, UMBREON, question); assert.match(seen.text, /matched every word of your message\. Showing records for “(?:VMAX )?215\/203”/, question);
  }
  for (const [question, cards] of [["umbreonvmax 215/203", UMBREON], ["mewex 205/165", BOTH], ["charizardex 199/165", ["en SV03.5 199/165"]], ["umbreon vmaxx evolving skies 215/203", UMBREON],
    ["Umbreon VMAX\n215/203\nPSA 10", UMBREON], ["(PSA 10) Umbreon VMAX 215/203 <$1,200", UMBREON], ["charizard ex sv3pt5 199", ["en SV03.5 199/165"]],
    ["umbreon vmax evolving skies before 12/31", VMAX.slice(0, 3)], ["umbreon vmax evolving skies 12/31", VMAX.slice(0, 3)], ["Mew ex 205/165 by 1/15", BOTH]]) {
    const seen = await ask(question);
    assert.deepEqual(seen.shown, cards, question); assert.doesNotMatch(seen.text, /matched every word|couldn’t find/, question);
  }
});
test("what the shopper rules out is not searched for", async () => {
  for (const question of ["umbreon vmax excluding evolving skies", "umbreon vmax besides 215/203", "umbreon vmax other than Evolving Skies PSA 10", "anything but umbreon vmax 215/203", "it isn't umbreon vmax 215/203", "something instead of umbreon vmax 215/203", "instead of umbreon vmax 215/203", "rather than umbreon vmax 215/203", "umbreon vmax apart from 215/203 under $900", "all umbreon vmax but 215/203", "umbreon vmax sans Evolving Skies", "every umbreon vmax save 215/203", "I already have umbreon vmax 215/203"]) {
    const seen = await ask(question);
    assert.equal(seen.searches, 0, question); assert.equal(seen.sent, 1, question);
  }
  // The agent's own list may hold them all the same: said beside it.
  for (const [question, line] of [["Umbreon cards but not Evolving Skies", /Pot’s search can’t leave cards out, so some of these may be ones you didn’t want\./], ["Umbreon cards PSA 10 aside from Evolving Skies", /ones you didn’t want\. I asked the catalog for the card without the grade/], ["我想看看 Umbreon cards，但是不要 Evolving Skies 这个系列的卡", /Pot 的搜索不能排除卡片，所以这里可能有你不想要的卡。/]]) {
    const {text} = await ask(question);
    assert.match(text, line, question);
  }
  assert.doesNotMatch((await ask("Umbreon cards")).text, /can’t leave cards out/); assert.doesNotMatch((await ask("umbreon vmax besides 215/203")).text, /can’t leave cards out/, "no cards, no line");
  assert.deepEqual((await ask("Mew ex 205/165 not japanese")).shown, [BOTH[0]]); assert.deepEqual((await ask("Mew ex 205/165", "not the English one")).shown, [BOTH[1]]);
});
test("a card in a language the catalog doesn't have: Pot says which it has", async () => {
  for (const [question, said] of [["Korean umbreon vmax 095/069", "Pot’s catalog has Japanese and English cards only."], ["german Mew ex 205/165 PSA 10", "Pot’s catalog has Japanese and English cards only."], ["韩版 Mew ex 205/165", "Pot 的目录只有日文版和英文版的卡。"]]) {
    const seen = await ask(question);
    assert.ok(seen.text.includes(said), question); assert.match(seen.text, /No catalog record matched every word/, question);
  }
});
test("a number that is a set's own name is the set, with a price, a count or a grade beside it", async () => {
  const cards = [...PRINTINGS, printing(...JP151, "201/165", "リザードンex", "SAR"), printing("en", "ME02", "Phantasmal Flames", "125/094", "Mega Charizard X ex", "Ultra Rare"), printing("en", "BASE4", "Base Set 2", "002/130", "Blastoise", "Rare"), printing("en", "POP5", "POP Series 5", "017/017", "Umbreon ☆", "Rare"), printing("en", "POP3", "POP Series 3", "017/017", "Umbreon", "Rare")];
  const seen = async question => { const page = openShopper(pot(cards)); await page.settle(); await page.say(question); const shown = choices(page); page.close(); return shown; };
  const CHARIZARD = ["en SV03.5 199/165", "ja SV2A 201/165"], MEW = ["en SV03.5 205/165", "en SV03.5 151/165", "ja SV2A 205/165", "ja SV2A 151/165"];
  for (const question of ["charizard ex from 151", "charizard ex 151 card psa 9", "charizard ex 151 max $300", "charizard ex 151 $300", "a charizard ex like 151 for $80", "2 charizard ex 151 cards", "喷火龙ex 151 300美元以下", "リザードンex 151 PSA10 3万円まで"])
    assert.ok((await seen(question)).every(c => / (?:SV03\.5|SV2A) /.test(c)), question);
  assert.deepEqual(await seen("charizard ex from 151"), CHARIZARD); assert.deepEqual((await seen("mew ex from 151 under $90")).sort(), [...MEW].sort());
  for (const question of ["charizard ex under $151", "charizard ex 151 usd", "charizard ex 151 or less", "charizard ex $100-151"]) assert.ok((await seen(question)).includes("en ME02 125/094"), question + ": money, not the set");
  assert.deepEqual(await seen("blastoise base set 2 cards psa 8"), ["en BASE4 002/130"]); assert.deepEqual(await seen("umbreon pop series 5 psa 9 $200 max"), ["en POP5 017/017"]);
});
test("a set code with .5 in it is a set, not a grade", async () => {
  const cards = [...PRINTINGS, printing("en", "SWSH3.5", "Champion's Path", "074/073", "Charizard VMAX", "Secret Rare"), printing("en", "SWSHP", "SWSH Black Star Promos", "SWSH261/0000307", "Charizard VMAX", "Promo"), printing("en", "SM3.5", "Shining Legends", "072/073", "Mewtwo GX", "Ultra Rare"), printing("en", "SM7.5", "Dragon Majesty", "068/070", "Reshiram GX", "Ultra Rare"), printing("en", "SM1", "Sun & Moon", "068/149", "Reshiram GX", "Ultra Rare")];
  for (const [question, card] of [["charizard vmax SWSH3.5 74", "en SWSH3.5 074/073"], ["charizard vmax swsh 3.5 psa 9.5", "en SWSH3.5 074/073"], ["mewtwo gx SM3.5 72 psa 10", "en SM3.5 072/073"], ["Reshiram GX SM7.5", "en SM7.5 068/070"], ["喷火龙vmax SWSH3.5 PSA 9.5", "en SWSH3.5 074/073"]]) {
    const page = openShopper(pot(cards));
    await page.settle(); await page.say(question);
    assert.deepEqual(choices(page), [card], question); assert.doesNotMatch(page.text, /matched every word/, question);
    page.close();
  }
});
test("raw or another grader ruled out takes nothing from the PSA grade", async () => {
  for (const [steps, tap] of [[["Mew ex 205/165 PSA 10 no raw"], "SV2A · 205/165"], [["Mew ex 205/165 psa 10 not cgc"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10 (no BGS/CGC)"], "SV2A · 205/165"], [["Mew ex 205/165, no trades, PSA 10"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10", "japanese, not raw"], "SV2A · 205/165"],
    [["Mew ex 205/165 PSA 10", "PSA only, no CGC"], "SV2A · 205/165"], [["Mew ex 205/165", "PSA 10, skip the ungraded ones"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10", "not the English one"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10 不要裸卡"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 10, and please not a raw copy"], "SV2A · 205/165"], [["Mew ex 205/165 PSA 9", "not PSA 9, PSA 10"], "SV2A · 205/165"], [["Mew ex 205/165", "PSA10、未鑑定は不要"], "SV2A · 205/165"]]) {
    const {backend, page} = shop();
    await page.settle(); for (const said of steps) await page.say(said);
    assert.doesNotMatch(page.text, /no PSA grade/, steps.join(" / "));
    await page.tapIn(tap, "Compare buying options");
    assert.match(backend.requests.filter(r => r.route === "commerce/research").at(-1)?.payload.query || "", /PSA 10$/, steps.join(" / "));
    page.close();
  }
  const only = await ask("Mew ex 205/165 PSA 10", "PSA only, no CGC");
  assert.match(only.text, /Got it: PSA 10\./); assert.equal(only.sent, 0);
});
test("a number that may be a price hides none of the other cards", async () => {
  const cards = [...Array.from({length: 14}, (_, i) => printing("en", "SV0" + i, "Set " + i, "101/149", "Eevee VMAX", "Rare Holo VMAX")), printing("en", "SV09", "Set 9", "127/149", "Eevee VMAX", "Rare Holo VMAX")];
  for (const question of ["i have 127 for an eevee vmax", "eevee vmax got 127 to spend", "eevee vmax, 127 is all i can do", "想要 伊布VMAX 127"]) {
    const page = openShopper(pot(cards));
    await page.settle(); await page.say(question);
    assert.equal(choices(page)[0], "en SV09 127/149", question); assert.equal(choices(page).length, 12, question + ": the others too");
    page.close();
  }
});
test("an answer put right is looked for on the question's first list", async () => {
  const EVOLVING = "Umbreon VMAX Evolving Skies";
  for (const [steps, cards] of [[["Mew ex 205/165", "english", "japanese instead"], [BOTH[1]]], [["Mew ex 205/165", "english", "no, the japanese one"], [BOTH[1]]], [["Mew ex 205/165", "the Japanese one", "i'd rather have english"], [BOTH[0]]], [["Mew ex 205/165", "英文的", "不对，要日文的"], [BOTH[1]]], [["Mew ex 205/165", "英語版", "やっぱり日本語版で"], [BOTH[1]]],
    [[EVOLVING, "215", "214"], ["en SWSH7 214/203"]], [[EVOLVING, "215/203", "sorry, 95"], ["en SWSH7 215/203"]], [[EVOLVING, "the alt art", "actually the rainbow"], ["en SWSH7 214/203"]], [[EVOLVING, "the first one", "no the third one"], UMBREON], [[EVOLVING, "第一张", "不对，第二张"], ["en SWSH7 214/203"]], [[EVOLVING, "the rainbow", "the alt art", "2nd"], ["en SWSH7 214/203"]], [[EVOLVING, "last one", "first one instead"], ["en SWSH7 095/203"]], [[EVOLVING, "last one", "the first one"], UMBREON],
    [["Mew ex 205/165 english", "japanese instead"], [BOTH[1]]], [["Umbreon VMAX 215/203", "214 instead"], ["en SWSH7 214/203"]]]) {
    const seen = await ask(...steps);
    assert.deepEqual(seen.shown, cards, steps.join(" / "));
  }
  for (const asked of ["Umbreon VMAX 215/203 instead", "no, Umbreon VMAX 215/203", "Actually Umbreon VMAX 215/203 PSA 9", "sorry, i meant umbreon vmax 215/203", "不对，Umbreon VMAX 215/203", "やっぱり Umbreon VMAX 215/203"]) {
    const seen = await ask("Mew ex 205/165", "english", asked);
    assert.deepEqual(seen.shown, UMBREON, asked); assert.equal(seen.sent, 0, asked); assert.doesNotMatch(seen.text, /matched every word/, asked);
  }
  assert.equal((await ask("Mew ex 205/165", "english", "japanese instead")).searches, 0, "read from the list, not searched again");
  const edition = await ask("Blastoise 2/102 1st edition", "unlimited instead");
  assert.deepEqual(edition.shown, ["en BASE1 002/102"]); assert.match(edition.text, /Printing: Holo Unlimited/i); assert.doesNotMatch(edition.text, /matched every word/);
  assert.deepEqual((await ask("Mew ex 205/165", "english", "no japanese")).shown, [BOTH[0]], "not a correction");
});
test("with a card open, a place, art or finish picks from the cards it was chosen from, as a number does", async () => {
  for (const [answer, cards] of [["the second one", ["en SWSH7 214/203"]], ["the alt art", UMBREON], ["which one is the alt art?", UMBREON], ["rainbow", ["en SWSH7 214/203"]], ["215", UMBREON], ["第三张", UMBREON], ["SAの方", UMBREON]]) {
    const {backend, page} = shop();
    await page.settle(); await page.say("Umbreon VMAX Evolving Skies PSA 9"); await page.tapIn("SWSH7 · 095/203", "Compare buying options"); await page.say("PSA 10");
    backend.requests.length = 0; await page.say(answer);
    assert.deepEqual(choices(page), cards, answer); assert.equal(count(backend, "chat-send") + count(backend, "catalog/search"), 0, answer);
    await page.tapIn(cards[0].slice(3).replace(" ", " · "), "Compare buying options");
    assert.match(backend.requests.filter(r => r.route === "commerce/research").at(-1).payload.query, /PSA 10$/, answer + ": at the grade asked for last");
    page.close();
  }
  const {backend, page} = shop();
  await page.settle(); await page.say("Umbreon VMAX Evolving Skies"); await page.tapIn("SWSH7 · 215/203", "Compare buying options");
  for (const answer of ["the alt art", "215", "the third one"]) {
    backend.requests.length = 0; await page.say(answer);
    assert.match(page.text, /Umbreon VMAX · Evolving Skies · SWSH7 · 215\/203/, answer + ": the open card is the one"); assert.deepEqual(choices(page), []); assert.match(page.hub, /215\/203/); assert.equal(backend.requests.filter(r => /^(?:chat-|catalog|commerce)/.test(r.route)).length, 0);
  }
  await page.say("the ninth one");
  assert.deepEqual(choices(page), ["en SWSH7 095/203", "en SWSH7 214/203", "en SWSH7 215/203"], "none of them: the list is back"); assert.match(page.text, /None of the cards shown/);
  page.close();
});
test("no limit: Pot says the limit in force still holds, and what changes it", async () => {
  for (const said of ["no limit", "forget the budget", "price doesn't matter", "any price", "money is no object"]) {
    const seen = await ask("Mew ex 205/165 under $400", said);
    assert.match(seen.text, /Your \$400\.00 price limit still holds in this chat\. A new one, such as “under \$500”, replaces it\./, said); assert.deepEqual(seen.shown, BOTH, said); assert.equal(seen.sent, 0, said);
    assert.match((await ask("Mew ex 205/165", said)).text, /Got it: no price limit is set\./, said);
  }
  for (const said of ["japanese, no limit", "the second one, no limit"]) { const seen = await ask("Mew ex 205/165 under $400", said); assert.match(seen.text, /\$400\.00 price limit still holds/, said); }
  assert.deepEqual((await ask("Mew ex 205/165 under $400", "japanese, no limit")).shown, [BOTH[1]]);
  assert.match((await ask("Mew ex 205/165 under $400", "Umbreon VMAX 215/203, no limit")).text, /\$400\.00 price limit still holds/); assert.doesNotMatch((await ask("Umbreon VMAX 215/203, no limit")).text, /still holds/);
  assert.match((await ask("Mew ex 205/165 under $400", "show me Umbreon cards, no budget")).text, /\$400\.00 price limit still holds/, "beside the agent's answer too");
  assert.match((await ask("Mew ex 205/165 under $400", "不限价格")).text, /这个聊天里的价格上限 \$400\.00 仍然有效/); assert.match((await ask("Mew ex 205/165 を探しています under $400", "予算は気にしない")).text, /このチャットの上限価格 \$400\.00 はまだ有効です/);
  const {page} = shop();
  await page.settle(); await page.say("Mew ex 205/165 under $400"); await page.say("no limit"); await page.say("under $500"); await page.tapIn("SV2A · 205/165", "Compare buying options");
  assert.match(page.hub, /Budget\$500\.00/, "as Pot said"); page.close();
});
test("a grade turned down in the next words is not asked for: the one before stays", async () => {
  for (const [steps, grade] of [[["Mew ex 205/165 PSA 9", "psa 10? no thanks"], "9"], [["Mew ex 205/165 PSA 9", "PSA 10? no, too expensive"], "9"], [["Mew ex 205/165 PSA 9", "PSA 10, nah"], "9"], [["Mew ex 205/165 PSA 9", "PSA 10 is way too much"], "9"], [["Mew ex 205/165 PSA 9", "PSA10？太贵"], "9"],
    [["Mew ex 205/165 PSA 9", "PSA 10, no rush"], "10"]]) {
    const {backend, page} = shop();
    await page.settle(); for (const said of steps) await page.say(said);
    await page.tapIn("SV2A · 205/165", "Compare buying options");
    const query = backend.requests.filter(r => r.route === "commerce/research").at(-1)?.payload.query || "";
    assert.match(query, new RegExp(`PSA ${grade}$`), steps.join(" / ")); page.close();
  }
});
test("every card offered can be watched, not only the first one of a chat", async () => {
  const {backend, page} = shop();
  await page.settle(); await page.say("Umbreon VMAX Evolving Skies PSA 9 under $900");
  for (const number of ["215/203", "214/203", "095/203"]) { await page.tapIn("SWSH7 · " + number, /^Watch/); await page.settle(20); assert.doesNotMatch(page.text, /could not confirm/, number); }
  assert.deepEqual(choices(page).length, 3, "the choices stay");
  const saved = backend.requests.filter(r => r.route === "bookmark-add"); assert.deepEqual([saved.length, saved.every(r => r.status === 200)], [3, true]);
  const chat = backend.chats.get(backend.owner, {id: new URL(page.browser.url).searchParams.get("conversation")}); const {shopper_request: request} = await chat;
  assert.equal(request.grade, "9"); assert.equal(request.budget.minor, 90000, "and what was asked for holds");
  page.close();
});
