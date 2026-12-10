"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {rarityFirst, namedMarks} = require("../src/lib/pokemon/rarityMark.cjs");

// Walkthrough 3 (2026-12-09): "Japanese Mew ex SAR 151 PSA 10" listed all four Mew ex printings with the SAR third.
const mew = [["151/165", "Double rare"], ["195/165", "Ultra Rare"], ["205/165", "Special illustration rare"], ["208/165", "Mega Hyper Rare"]]
  .map(([n, rarity]) => ({card_id: "ja:SV2A:" + n + ":holo", set_code: "SV2A", collector_number: n, rarity}));
const order = cards => cards.map(c => c.collector_number);

test("a named rarity mark puts the printings it names first and keeps every card", () => {
  assert.deepEqual(order(rarityFirst(mew, "Japanese Mew ex SAR 151 PSA 10")), ["205/165", "151/165", "195/165", "208/165"]);
  assert.deepEqual(order(rarityFirst(mew, "ミュウex ＳＡＲ 151")), ["205/165", "151/165", "195/165", "208/165"], "full-width letters");
  assert.deepEqual(order(rarityFirst(mew, "Mew ex RR")), ["151/165", "195/165", "205/165", "208/165"]);
  assert.deepEqual(order(rarityFirst(mew, "Mew ex UR")), ["208/165", "151/165", "195/165", "205/165"], "UR is the gold card");
  assert.deepEqual(order(rarityFirst(mew, "Mew ex SR")), ["195/165", "151/165", "205/165", "208/165"], "the provider's Ultra Rare is the Japanese SR");
});

// A card that shows no Japanese code is ordered by the catalog names the mark may mean (rarityTiers.cjs, "mark").
test("a mark orders English cards by the catalog rarity names it may mean", () => {
  const en = [["151/165", "Double Rare"], ["193/165", "Ultra Rare"], ["205/165", "Special Illustration Rare"], ["207/165", "Hyper Rare"]]
    .map(([n, rarity]) => ({card_id: "en:SV3PT5:" + n + ":holo", language: "en", set_code: "SV3PT5", collector_number: n, rarity}));
  assert.equal(order(rarityFirst(en, "Mew ex SAR"))[0], "205/165");
  assert.equal(order(rarityFirst(en, "Mew ex HR"))[0], "207/165");
  assert.deepEqual(order(rarityFirst(en, "Mew ex UR")).slice(0, 2), ["193/165", "207/165"], "UR may be an English Ultra Rare or Hyper Rare");
  assert.equal(order(rarityFirst(en, "Mew ex RR"))[0], "151/165");
});

test("no mark, two marks, a word that only contains a mark, or a mark nothing matches leaves the order alone", () => {
  for (const text of ["Japanese Mew ex 151 PSA 10", "Mew ex SAR or AR", "Mew ex STAR", "Mew ex CSR", undefined])
    assert.deepEqual(order(rarityFirst(mew, text)), order(mew), String(text));
  assert.deepEqual(namedMarks("Charizard ex SAR"), ["SAR"]);
  assert.equal(rarityFirst(null, "SAR"), null);
});

// The chat reply orders its cards by the shopper's words, through the real conversation service: a follow-up keeps the
// printing words of its question (the chat's shopper request), and a new question starts without them.
test("the chat reply orders its cards by the shopper's own words, and a follow-up keeps its question's", async () => {
  const {createBackend} = require("./helpers/journey/backend.cjs");
  const {chats, owner} = createBackend({catalog: require("./helpers/journey/scenes.cjs").catalog()});
  const first = chat => chat.messages.at(-1).cards.map(c => c.collector_number);
  let chat = await chats.create(owner, {});
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "Umbreon VMAX alt art Evolving Skies"});
  assert.deepEqual(first(chat).slice(0, 1), ["215/203"], "the alt art first");
  chat = await chats.send(owner, {id: chat.id, version: chat.version, text: "the Evolving Skies ones"});
  assert.deepEqual(first(chat).slice(0, 1), ["215/203"], "the follow-up keeps it first");
  let fresh = await chats.create(owner, {});
  fresh = await chats.send(owner, {id: fresh.id, version: fresh.version, text: "Umbreon VMAX Evolving Skies"});
  assert.deepEqual(first(fresh).slice(0, 3), ["095/203", "214/203", "215/203"], "a question without the words: the named cards, in the catalog's order");
});
