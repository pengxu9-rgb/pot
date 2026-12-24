"use strict";
// The page's half of the 2026-12-16 fix: when the server still says another request holds the chat, the check is sent
// again under the same request id, but only once the chat shows it was never recorded. Real hook; only IO is replaced.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript");
const SOURCE = path.resolve(__dirname, "../src/components/creator/pokemon/live/useConversationCommerce.ts");
const CHAT = "11111111-1111-4111-8111-111111111111";
const busy = () => Object.assign(Error("A turn is still running. Wait or stop it first."), {code: "logical_turn_in_progress"});

// answers: one entry per time the check is sent ("busy", "ok" or an error); chats: what each read of the chat returns.
// made: the page has no chat yet, so the check makes it; until a check is recorded, reading it finds nothing.
function page(answers, {chats = [], signal, made = false} = {}) {
  const sent = [], reads = [], seen = {unavailable: 0};
  let version = 0;
  const chat = changes => ({id: made ? sent.at(-1).id : CHAT, version, busy: false, messages: [], ...changes});
  const api = async (operation, payload) => {
    if (operation === "chat-get" && made && !version && !chats.length) { reads.push(1); throw Object.assign(Error("missing"), {code: "chat_not_found"}); }
    if (operation === "chat-get") { const next = chats[reads.length]; reads.push(1); if (next instanceof Error) throw next; return chat(next); }
    sent.push(payload.conversation);
    const answer = answers[sent.length - 1];
    if (answer === "ok") { version += 2; return {offers: ["found"]}; }
    throw answer === "busy" || !answer ? busy() : answer;
  };
  const timers = new Map(), mod = {exports: {}}; let id = 0;
  const code = ts.transpileModule(fs.readFileSync(SOURCE, "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(code, {module: mod, exports: mod.exports, Date, Error, Object, Promise, AbortController, crypto: require("node:crypto").webcrypto,
    setTimeout: (fn, ms) => { timers.set(++id, {fn, ms}); return id; }, clearTimeout: key => timers.delete(key),
    require: name => name === "react" ? {useRef: value => ({current: value}), useCallback: fn => fn} : {pokemonApi: api}});
  const transport = mod.exports.default(made ? null : chat(), value => { seen.shown = value; }, () => { seen.unavailable++; });
  const run = () => transport("commerce/research", {card_id: "x"}, signal).then(value => ({value}), error => ({error}));
  const tick = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  // Only the retry's own pause is let through, never a chat read's 8 s limit.
  const pass = async () => { await tick(); for (const [key, {fn, ms}] of [...timers]) if (ms === mod.exports.TURN_BUSY_PAUSE_MS) { timers.delete(key); fn(); } await tick(); };
  return {sent, reads, seen, run, pass, tick};
}

test("a check refused once is sent again and its result kept, under one request id", async () => {
  const p = page(["busy", "ok"]), done = p.run();
  await p.pass(); await p.pass();
  assert.deepEqual((await done).value, {offers: ["found"]}); assert.equal(p.seen.unavailable, 0);
  assert.equal(p.sent.length, 2);
  assert.equal(p.sent[0].request_id, p.sent[1].request_id, "the server records one request id at most once");
  assert.equal(p.sent[1].version, 0);
});

test("a check the chat already holds is never sent twice", async () => {
  // The begin was recorded and only the answer was refused: the chat has moved on, or still holds the check.
  for (const after of [{version: 1}, {version: 1, busy: true}, {busy: true}]) {
    const p = page(["busy", "ok"], {chats: [after, after, after]}), done = p.run();
    await p.pass(); await p.pass();
    const {error} = await done;
    assert.equal(p.sent.length, 1, JSON.stringify(after)); assert.equal(error.code, "logical_turn_in_progress");
  }
});

test("a chat that can't be read is not guessed about", async () => {
  const p = page(["busy", "ok"], {chats: [Error("offline"), Error("offline")]}), done = p.run();
  await p.pass(); await p.pass();
  assert.equal((await done).error.code, "logical_turn_in_progress"); assert.equal(p.sent.length, 1);
});

test("after three more tries it stops and says what to do, not 'a turn is still running'", async () => {
  const p = page(["busy", "busy", "busy", "busy", "ok"]), done = p.run();
  for (let i = 0; i < 6; i++) await p.pass();
  const {error} = await done;
  assert.equal(p.sent.length, 4);
  assert.equal(error.message, "Pot is still finishing another check in this chat. Wait a few seconds, then try again.");
});

test("any other refusal is not retried", async () => {
  const p = page([Object.assign(Error("changed"), {code: "chat_version_conflict"}), "ok"]), done = p.run();
  await p.pass(); await p.pass();
  assert.equal((await done).error.code, "chat_version_conflict"); assert.equal(p.sent.length, 1);
});

test("Stop during the pause ends the check at once", async () => {
  const stop = new AbortController(), p = page(["busy", "ok"], {signal: stop.signal}), done = p.run();
  await p.tick(); stop.abort(); await p.tick();
  assert.equal((await done).error.message, "The check was stopped."); assert.equal(p.sent.length, 1);
});

test("a first check makes its chat itself: refused while another save runs, it is sent again under the same id", async () => {
  const p = page(["busy", "ok"], {made: true}), done = p.run();
  await p.pass(); await p.pass();
  assert.deepEqual((await done).value, {offers: ["found"]}); assert.equal(p.seen.unavailable, 0); assert.equal(p.sent.length, 2);
  assert.deepEqual([p.sent[0].create, p.sent[0].version, p.sent[1].create, p.sent[1].id, p.sent[1].request_id], [true, 0, true, p.sent[0].id, p.sent[0].request_id]);
  assert.equal(p.seen.shown.id, p.sent[0].id, "the page shows the chat it made");
});
test("a first check whose chat the server already holds is not sent twice", async () => {
  const p = page(["busy", "ok"], {made: true, chats: [{version: 1, busy: true}, {version: 1, busy: true}]}), done = p.run();
  await p.pass(); await p.pass();
  assert.equal((await done).error.code, "logical_turn_in_progress"); assert.equal(p.sent.length, 1);
});
test("a first check that never made its chat leaves the page usable and says nothing was asked", async () => {
  const p = page([Object.assign(Error("limit"), {code: "beta_usage_limit"})], {made: true}), {error} = await p.run();
  assert.equal(error.code, "beta_usage_limit"); assert.equal(error.sellerResearchNotStarted, true); assert.equal(p.seen.unavailable, 0); assert.equal(p.seen.shown, undefined);
  const q = page([Object.assign(Error("lost"), {})], {made: true, chats: [Error("offline")]}), lost = await q.run();
  assert.equal(lost.error.message, "lost"); assert.equal(q.seen.unavailable, 1, "a chat that can't be read is not guessed about");
});
