"use strict";
// Live walkthrough (2026-12-08): Japanese cards showed only their Japanese name ("リザードンex").
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const {englishName} = require("../src/lib/pokemon/englishName.cjs");

test("a Japanese card gets the English name from Pot's reviewed lists, or none", () => {
  assert.equal(englishName({language: "ja", name: "リザードンex"}), "Charizard ex");
  assert.equal(englishName({language: "ja", name: "ピカチュウ"}), "Pikachu");
  assert.equal(englishName({language: "ja", name: "ガラルフリーザー"}), "Galarian Articuno");
  assert.equal(englishName({language: "ja", name: "ﾋﾟｶﾁｭｳ"}), "Pikachu", "half-width katakana reads as the same name");
  assert.equal(englishName({language: "ja", name: "博士の研究"}), null, "a name the lists do not cover gets no guess");
  assert.equal(englishName({language: "en", name: "Pikachu"}), null, "an English card already shows its English name");
  assert.equal(englishName({language: "ja", name: "Pikachu"}), null);
  assert.equal(englishName(null), null);
});

test("the chat card, the hub header and the Watchlist show the English name under the card's own", () => {
  const read = f => fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper", f), "utf8");
  const agent = read("MobileAgent.tsx"), watch = read("Watchlist.tsx");
  assert.ok(agent.includes('<h2>{card.name}</h2>{englishName(card)&&<span lang="en"'));
  assert.ok(agent.includes('{englishName(a.card)&&<span lang="en"'));
  assert.ok(watch.includes('{englishName(r.card)&&<small lang="en">'));
});
