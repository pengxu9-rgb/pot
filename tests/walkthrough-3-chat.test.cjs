"use strict";
// Live walkthrough re-run (2026-12-09): the first send showed "Finding exact catalog printings" for about a second
// before the shopper's own words appeared, and a reply with no cards still got the grade note.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const {answerHasCards} = require("../src/lib/pokemon/mobileAgent.cjs");
const read = f => fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper", f), "utf8");

test("the grade note follows only an answer that shows cards", () => {
  const card = {card_id: "ja:SV4A:349/190:holo"};
  assert.equal(answerHasCards({messages: [{role: "user", content: "x"}, {role: "assistant", status: "accepted", cards: [card]}]}), true);
  assert.equal(answerHasCards({messages: [{role: "assistant", status: "accepted", cards: []}]}), false);
  // The latest accepted answer decides, not an earlier one with cards.
  assert.equal(answerHasCards({messages: [{role: "assistant", status: "accepted", cards: [card]}, {role: "user"}, {role: "assistant", status: "accepted"}]}), false);
  // A pending answer is not the answer yet.
  assert.equal(answerHasCards({messages: [{role: "assistant", status: "accepted", cards: [card]}, {role: "assistant", status: "pending"}]}), true);
  assert.equal(answerHasCards(null), false);assert.equal(answerHasCards({messages: "x"}), false);
  assert.match(read("useMobileAgent.ts"), /grade&&shared\.answerHasCards\(threadRef\.current\)\)setNotice\(/);
});

test("the shopper's words show while the catalog lookup runs, and clear if it never reaches the agent", () => {
  const hook = read("useMobileAgent.ts");
  const find = hook.slice(hook.indexOf("async function findCatalog"));
  assert.ok(find.indexOf("setSending({text") < find.indexOf('task("catalog"'));
  assert.match(find, /finally\{if\(!agent\)setSending\(null\);\}/);
  assert.match(read("MobileAgent.tsx"), /a\.sending&&\(a\.pending==="agent"\|\|a\.pending==="catalog"\)/);
});
