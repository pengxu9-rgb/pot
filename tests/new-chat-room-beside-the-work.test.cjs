"use strict";
// Live 2026-12-24: a new chat's first check or question waited 0.5 to 0.8 s while every chat (and, for a question, every
// workspace) was read to make room, although there was room. That reading now goes on beside the work. Behind the eBay
// deletion guard with a deletion on record, as live: a chat it can't sign would be refused here.
const test = require("node:test"), assert = require("node:assert/strict"), {randomUUID} = require("node:crypto");
const {memory, gate, KEY, identityRecord} = require("./helpers/ebay-memory.cjs"), {withDeletionGuard, tombstone} = require("../src/lib/pokemon/ebayDeletionStore.cjs"), {identityHash} = require("../src/lib/pokemon/ebayDeletion.cjs");
const {verifyNonEbaySeal} = require("../src/lib/pokemon/ebayStateProvenance.cjs"), {createDurableState} = require("../src/lib/pokemon/googleState.cjs");
const {createConversationService} = require("../src/lib/pokemon/conversations.cjs"), {createPrivateCollectorWorkspace} = require("../src/lib/pokemon/vendor/privateCollector.cjs"), samples = require("./commerceSamples.cjs");
const HOUR = 3600000, wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const answer = {status: "accepted", session: {turns: []}, result: {status: "followup_clarification_needed", candidate_cards: []}, next_step: {field: "q", prompt: "Which language?"}};

// `old` chats, each with a question answered and so a workspace, made `hours` ago; chats last one hour here.
async function shopper({old = 3, hours = 0} = {}) {
  const at = {now: Date.parse("2026-12-24T12:00:00Z"), asked: () => {}}, now = () => at.now, queue = memory(), state = memory(), log = [], hold = {read: () => null, remove: () => null};
  await gate(queue, "open"); await tombstone(queue, identityRecord([identityHash("unrelated-user", KEY)], "unrelated-user-deletion"));
  const bucket = {...state, async generation(key) { return state.map.get(key)?.generation ?? null; }, async read(key) { log.push(["read", key]); const wait = hold.read(key); if (wait) await wait; return state.read(key); },
    async write(key, ...rest) { log.push(["write", key]); return state.write(key, ...rest); }, async remove(key, ...rest) { const wait = hold.remove(key); if (wait) await wait; log.push(["remove", key]); return state.remove(key, ...rest); }};
  const durable = createDurableState({backend: withDeletionGuard(bucket, {queue, hashKey: KEY, now}), now, config: {scope: "beta", bucket: "synthetic-state", namespace: "beta-v1", expiresAt: Infinity}});
  const session = await durable.createSession(), owner = durable.ownerFor(session), ctx = {demoSession: session}, authenticate = async c => ({id: "owner-local-demo:" + c.demoSession});
  const workspace = createPrivateCollectorWorkspace({client: {advance: async () => { at.asked(); return structuredClone(answer); }}, authenticate, store: durable.workspaceStore, now, retentionMs: HOUR});
  const chats = durable.wrap(createConversationService({workspace, authenticate, store: durable.conversationStore, now, retentionMs: HOUR})), ids = [];
  const make = () => ({id: randomUUID(), version: 0, create: true});
  for (let i = 0; i < old; i++) { const chat = make(); ids.push(chat.id); await chats.send(ctx, {...chat, text: "Show me Mew ex"}); at.now += 1000; }
  at.now += hours * HOUR; log.length = 0;
  const names = kind => [...state.map.keys()].filter(key => key.startsWith(`beta-v1/owners/${owner}/${kind}/`)), nameOf = (kind, id) => `beta-v1/owners/${owner}/${kind}/${id}.json`;
  const check = (chat, accepted = () => {}) => chats.beginCommerce(ctx, {...chat, request_id: randomUUID(), operation: "research", request: {card_id: samples.research().card_id, query: "Pikachu SV2A 173/165", platforms: ["mercari"]}}, {onAccepted: accepted});
  const others = () => log.filter(([op, key]) => op === "read" && ids.some(id => key.includes(id))).length;
  // Nothing of the shopper is written or removed once the turn's lease is gone.
  const orderly = () => { const last = log.findLastIndex(([op]) => op !== "read"); assert.match(log[last][1], /lease\.json$/); assert.equal(log[last][0], "remove"); };
  const signed = id => assert.equal(verifyNonEbaySeal(nameOf("chats", id), state.map.get(nameOf("chats", id)).value, KEY), true, "signed as free of eBay data");
  return {at, state, log, hold, chats, ctx, ids, make, names, nameOf, check, others, orderly, signed};
}
// Opened at the end whatever happens: a turn left waiting would keep the test process alive.
const gated = t => { let open; const closed = new Promise(resolve => { open = resolve; }); t.after(open); return {closed, open}; };

test("a first check is accepted, so the marketplaces are asked, while the other chats are still being read", async t => {
  const h = await shopper(), slow = gated(t), chat = h.make(), held = new Set(h.names("chats")); let accepted = false, saved = false;
  h.hold.read = key => held.has(key) ? slow.closed : null; const check = h.check(chat, () => { accepted = true; }).then(() => { saved = true; });
  for (let i = 0; i < 200 && !accepted; i++) await wait(1);
  assert.equal(accepted, true); await wait(20); assert.equal(saved, false, "the lease is kept until the reading is over"); slow.open(); await check;
  assert.equal(h.names("chats").length, 4); h.signed(chat.id); h.orderly();
});

test("a first question reaches the catalog while the other chats or workspaces are still being read, and its turn ends after them", async t => {
  for (const kind of ["chats", "workspaces"]) {
    const h = await shopper(), slow = gated(t), chat = h.make(), held = new Set(h.names(kind)); let asked = false, done = false;
    h.hold.read = key => held.has(key) ? slow.closed : null; h.at.asked = () => { asked = true; };
    const turn = h.chats.send(h.ctx, {...chat, text: "Show me Mew ex"}).then(value => { done = true; return value; });
    for (let i = 0; i < 200 && !asked; i++) await wait(1);
    assert.equal(asked, true, kind); await wait(20); assert.equal(done, false, `${kind}: the lease is kept until the reading is over`); assert.ok([...h.state.map.keys()].some(key => key.endsWith("/lease.json")));
    slow.open(); const reply = await turn; assert.equal(reply.messages.length, 2); assert.equal(reply.busy, false); h.signed(chat.id); h.orderly();
  }
});

test("expired chats still go, a few at a time, and before the turn is over", async () => {
  for (const [name, act, gone] of [["check", (h, chat) => h.check(chat), 1], ["question", (h, chat) => h.chats.send(h.ctx, {...chat, text: "Show me Mew ex"}), 3],
    ["note", (h, chat) => h.chats.action(h.ctx, {...chat, action: {type: "note", kind: "lookup", text: "Mew ex under $400"}}), 3]]) {
    const h = await shopper({old: 4, hours: 2}), chat = h.make(); await act(h, chat);
    assert.equal(h.names("chats").length, 4 - gone + 1, name); assert.ok(h.names("chats").includes(h.nameOf("chats", chat.id)));
    // Expired workspaces are left to the next question, which clears them all, as it did.
    assert.equal(h.names("workspaces").length, name === "question" ? 1 : 4, name); h.signed(chat.id); h.orderly();
  }
});

test("a chat or workspace that can't be read, or cleared, doesn't cost the shopper their question", async () => {
  for (const kind of ["chats", "workspaces"]) {
    const h = await shopper({old: 2, hours: 2}), chat = h.make(), broken = h.names(kind)[0];
    h.hold.read = key => key === broken ? Promise.reject(Object.assign(Error("state_unavailable"), {code: "state_unavailable"})) : null;
    const reply = await h.chats.send(h.ctx, {...chat, text: "Show me Mew ex"}); assert.equal(reply.messages.length, 2); assert.ok(h.names(kind).includes(broken), kind); h.orderly();
  }
});

test("with 50 chats, room is made first, as before", async () => {
  const h = await shopper({old: 0}); let made = 0, read = null; while (made++ < 50) { const chat = h.make(); h.ids.push(chat.id); await h.chats.action(h.ctx, {...chat, action: {type: "note", kind: "lookup", text: "Mew ex under $400"}}); h.at.now += 1000; }
  assert.equal(h.names("chats").length, 50); h.log.length = 0; const chat = h.make(); await h.check(chat, () => { read = h.others(); });
  assert.ok(read >= 50, "looked through first"); assert.equal(h.names("chats").length, 50); assert.equal(h.names("chats").includes(h.nameOf("chats", h.ids[0])), false, "the least recently used one went"); h.signed(chat.id); h.orderly();
});

// Review of pot#149: the work was saved already, so waiting for a slow read ran the turn out of time, and a turn that
// runs out of time after a write is withdrawn, with the shopper's saved listings.
test("a slow read of another chat is given up once the work is saved, and removes nothing later", async t => {
  for (const [slowly, stuck] of [["the list", h => h.names("chats")], ["an expired chat itself", h => [h.nameOf("chats", h.ids[0])]]]) {
    const h = await shopper({old: 2, hours: 2}), slow = gated(t), chat = h.make(), held = new Set(stuck(h)); let reads = 0;
    // The list reads each chat first; "itself" is the read after that.
    h.hold.read = key => held.has(key) && (slowly === "the list" || ++reads > 1) ? slow.closed : null;
    const began = Date.now(); await h.check(chat); const took = Date.now() - began; assert.ok(took < 2000, `${slowly}: ${took} ms`); h.signed(chat.id); h.orderly();
    const before = h.names("chats").length; h.log.length = 0; slow.open(); await wait(30); assert.equal(h.names("chats").length, before, slowly);
    // Not even tried: a removal looks at the lease first, and would hold up the shopper's next turn.
    assert.deepEqual(h.log.filter(([, key]) => /lease\.json$/.test(key)), [], slowly);
  }
});
test("a removal under way is waited for, however long it takes", async t => {
  const h = await shopper({old: 1, hours: 2}), slow = gated(t), chat = h.make(); let done = false;
  h.hold.remove = key => key === h.nameOf("chats", h.ids[0]) ? slow.closed : null; const check = h.check(chat).then(() => { done = true; });
  await wait(700); assert.equal(done, false); slow.open(); await check; assert.deepEqual(h.names("chats"), [h.nameOf("chats", chat.id)]); h.orderly();
});
