"use strict";
// Live 2026-12-16: the first price check on a new chat was refused ("A turn is still running. Wait or stop it first."),
// stayed refused on screen, and the chat stayed empty, so its link opened a blank page. The page asks for the check and
// for the chat's saved Shopify choice at the same moment, and each takes the shopper's one state lease.
// Here the real runtime wiring, commerce and Shopify-choice routes, conversation service and storage lease run together;
// only the storage bucket, the session cookie and the listing sidecar are substituted.
const test = require("node:test"), assert = require("node:assert/strict"), {randomUUID, createHash} = require("node:crypto");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript");
const ROOT = path.resolve(__dirname, "..");
const {createDurableState} = require("../src/lib/pokemon/googleState.cjs");
const {withOwnerTurn, withStateRequestAdmission} = require("../src/lib/pokemon/stateRequestAdmission.cjs");
// As live: the eBay deletion guard stands before the bucket, with a deletion on record. Without one it refuses nothing, and
// a chat it would refuse passed every test here (review of pot#147).
const {withDeletionGuard, tombstone} = require("../src/lib/pokemon/ebayDeletionStore.cjs"), {identityHash} = require("../src/lib/pokemon/ebayDeletion.cjs"), {memory, gate, KEY, identityRecord} = require("./helpers/ebay-memory.cjs");
async function guarded(rows) {
  const queue = memory(); await gate(queue, "open"); await tombstone(queue, identityRecord([identityHash("unrelated-user", KEY)], "unrelated-user-deletion"));
  return withDeletionGuard(rows, {queue, hashKey: KEY, now: Date.now});
}
const contract = require("../src/lib/pokemon/commerceContract.cjs"), samples = require("./commerceSamples.cjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A bucket that takes a moment to answer, like the real one, so two requests can be in it at once.
function bucket(ms = 3) {
  const rows = new Map(); let next = 0;
  const conflict = () => Object.assign(Error("state_version_conflict"), {code: "state_version_conflict"});
  // locks: how often a lease was taken.
  const at = {locks: 0};
  return {rows, at,
    async generation(key) { await wait(ms); return rows.get(key)?.generation ?? null; },
    async read(key) { await wait(ms); return structuredClone(rows.get(key) || null); },
    async write(key, value, generation) { await wait(ms); if (generation === "0" && key.endsWith("/lease.json")) at.locks++; if ((rows.get(key)?.generation || "0") !== generation) throw conflict();
      const id = String(++next); rows.set(key, {value: structuredClone(value), generation: id}); return id; },
    async remove(key, generation) { await wait(ms); if (rows.get(key)?.generation !== generation) throw conflict(); rows.delete(key); },
    async list(prefix) { return [...rows.keys()].filter(k => k.startsWith(prefix)).sort(); }};
}
function load(file, stubs, globals = {}) {
  const mod = {exports: {}}, from = path.dirname(path.join(ROOT, file));
  const code = ts.transpileModule(fs.readFileSync(path.join(ROOT, file), "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
  vm.runInNewContext(code, {module: mod, exports: mod.exports, Buffer, Date, Error, Set, Map, Promise, Object, AbortSignal, AbortController, Headers, Response, ReadableStream, URL, setTimeout, clearTimeout,
    process: {env: {}}, ...globals, require(id) {
      if (Object.hasOwn(stubs, id)) return stubs[id];
      if (id.startsWith("@/lib/")) return require(path.join(ROOT, "src/lib", id.slice(6)));
      return require(id.startsWith(".") ? path.resolve(from, id) : id);
    }});
  return mod.exports;
}
async function app({sidecar = async () => {}, slow = 3} = {}) {
  const rows = bucket(slow), store = await guarded(rows);
  const runtime = load("src/lib/pokemon/demoRuntime.ts", {
    "./googleState.cjs": {stateConfiguration: () => ({namespace: "beta-v1", expiresAt: Infinity}), createDurableState: options => createDurableState({...options, backend: store})},
    "./liveCatalog.cjs": {configuration: () => ({baseUrl: "http://127.0.0.1:1", audience: "synthetic"}), identityToken: () => async () => "synthetic", liveCatalog: () => ({validateFamilyPresentation: async v => v})},
    "./syntheticDemo.cjs": {syntheticEnabled: () => false, manualResearchEnabled: () => false},
    "./vendor/collectorClient.cjs": {createCollectorClient: () => new Proxy({}, {get: () => async () => { throw Error("no catalog call here"); }})},
    "./shopifyBuyingServer.cjs": {...require("../src/lib/pokemon/shopifyBuyingServer.cjs"), createService: options => require("../src/lib/pokemon/shopifyBuyingServer.cjs").createService({...options, isEnabled: () => true})},
    "./demoGuard.cjs": {previewOrigin: () => "http://127.0.0.1:3000", requestAllowed: () => true},
  });
  const events = [], real = {...runtime, requestAllowed: () => true, demoCookieName: () => "session", recordDemoEvent: async event => { events.push(event); }};
  const service = real.demoRuntime(), session = await real.createDemoSession(service.directory);
  const next = {NextResponse: {json: (value, options) => new Response(JSON.stringify(value), options)}};
  const commerce = load("src/app/api/creator-agent/pokemon-collector/commerce/[operation]/route.ts", {"next/server": next, "@/lib/pokemon/demoRuntime": real,
    "@/lib/pokemon/betaScope.cjs": {betaScope: () => null, principalSession: () => ""},
    "@/lib/pokemon/syntheticDemo.cjs": {syntheticEnabled: () => false, manualResearchEnabled: () => false},
    "@/lib/pokemon/commerceContract.cjs": {...contract, publicReadOperationAllowed: () => true, validateCommerceMode: () => {}, commerceConfiguration: () => ({url: "http://synthetic-backend.invalid", token: "synthetic"})},
  }, {fetch: async (url, init) => { calls.sidecar++; await sidecar(init.signal, String(url)); return new Response(JSON.stringify(samples.research()), {status: 200, headers: {"Content-Type": "application/json"}}); }});
  const choice = load("src/app/api/creator-agent/pokemon-collector/shopify-choice/route.ts", {"next/server": next, "@/lib/pokemon/demoRuntime": real, "@/lib/pokemon/shopifyBuyingServer.cjs": {enabled: () => true}});
  const calls = {sidecar: 0};
  const post = async (route, payload, params) => {
    const response = await route.POST({headers: new Headers(), cookies: {get: () => ({value: session})}, nextUrl: {search: ""}, signal: new AbortController().signal,
      body: new ReadableStream({start(c) { c.enqueue(Buffer.from(JSON.stringify(payload))); c.close(); }})}, {params: Promise.resolve(params)});
    return {status: response.status, body: await response.json()};
  };
  const ctx = {demoSession: session};
  return {calls, events, service, rows, ctx, post: (operation, payload) => post(commerce, payload, {operation}),
    chat: () => service.chats.create(ctx, {}), read: id => service.chats.get(ctx, {id}),
    research: (chat, request_id = randomUUID()) => post(commerce, {card_id: samples.research().card_id, query: "Pikachu SV2A 173/165", platforms: ["mercari"], conversation: {id: chat.id, version: chat.version, request_id, ...(chat.create ? {create: true} : {}), ...(chat.lookups ? {lookups: chat.lookups} : {})}}, {operation: "research"}),
    savedChoice: chat => post(choice, {action: "current", conversation_id: chat.id})};
}

test("a new chat's first check is answered although its saved-choice read arrives with it", async () => {
  for (const order of ["choice first", "check first"]) {
    const a = await app(), chat = await a.chat();
    const both = order === "choice first" ? [a.savedChoice(chat), a.research(chat)] : [a.research(chat), a.savedChoice(chat)];
    const [first, second] = await Promise.all(both), research = order === "choice first" ? second : first, choice = order === "choice first" ? first : second;
    assert.equal(research.status, 200, `${order}: ${JSON.stringify(research.body).slice(0, 120)}`);
    assert.equal(a.calls.sidecar, 1, "one check, asked once");
    // Once the check is running, the saved choice waits for it: the page reads it again by itself (useShopifyChoice).
    assert.ok(choice.status === 200 || choice.status === 409 && choice.body.error === "logical_turn_in_progress", JSON.stringify(choice));
    // What the chat's own link opens: the check is in it, with the card to go on from.
    const saved = await a.read(chat.id);
    assert.equal(saved.messages.length, 1); assert.equal(saved.messages[0].status, "accepted");
    assert.equal(saved.busy, false); assert.notEqual(saved.title, "New chat");
  }
});

const saves = a => [...a.rows.rows.keys()].filter(k => /\/chats\//.test(k)).length;
test("a first check makes its chat in the same save, and the marketplaces are asked while it is saved", async () => {
  let asked; const a = await app({slow: 15, sidecar: async () => { asked = saves(a); }}), chat = {id: randomUUID(), version: 0, create: true};
  const answer = await a.research(chat); assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 120));
  assert.equal(asked, 0, "asked before the chat was saved"); assert.equal(a.calls.sidecar, 1);
  const saved = await a.read(chat.id); assert.equal(saved.busy, false); assert.equal(saved.messages.length, 1); assert.equal(saved.messages[0].status, "accepted"); assert.notEqual(saved.title, "New chat");
  const [line] = a.events.filter(e => e.kind === "seller_check"); assert.deepEqual(Object.keys(line).sort(), ["begin_ms", "duration_ms", "finish_ms", "kind", "markets_ms", "operation"]); assert.ok(line.duration_ms >= line.finish_ms);
  // The same request again, or another check under that id: the chat stays as it is and nothing more is asked.
  const twice = await a.research(chat); assert.equal(twice.status, 409); assert.equal(twice.body.error, "chat_version_conflict"); assert.equal(a.calls.sidecar, 1);
  assert.equal((await a.read(chat.id)).version, saved.version);
});
test("a check that can't be saved stops the marketplaces it had already asked", async () => {
  let stopped = false;
  const a = await app({sidecar: signal => new Promise((_, reject) => signal.addEventListener("abort", () => { stopped = true; reject(signal.reason); }))});
  const write = a.rows.write; a.rows.write = (key, ...rest) => /\/chats\//.test(key) ? Promise.reject(Object.assign(Error("state_unavailable"), {code: "state_unavailable"})) : write(key, ...rest);
  const chat = {id: randomUUID(), version: 0, create: true}, answer = await a.research(chat);
  assert.equal(answer.status, 503); assert.equal(stopped, true); await assert.rejects(a.read(chat.id), {code: "chat_not_found"});
});
const stored = a => [...a.rows.rows].filter(([k]) => /\/chats\//.test(k)).map(([, row]) => row.value);
test("only reading listings starts before its save: a choice is saved first", async () => {
  const seen = []; let a; a = await app({slow: 15, sidecar: async (_signal, url) => { seen.push([url.split("/").pop(), stored(a).some(chat => chat.commercePending)]); }});
  const chat = await a.chat(), offer = samples.research().offers[0]; assert.equal((await a.research(chat)).status, 200);
  const now = await a.read(chat.id);
  await a.post("select", {card_id: samples.research().card_id, offer_id: offer.offer_id, expected_observed_at: offer.observed_at, expected_price_minor: offer.price_minor, currency: offer.currency, conversation: {id: chat.id, version: now.version, request_id: randomUUID()}});
  assert.deepEqual(seen, [["research", false], ["select", true]]);
});
test("a first check with no room for its chat says so, so the page can compare without one", async () => {
  const a = await app(); let make = 50; while (make--) { const chat = await a.chat(); await a.service.chats.beginCommerce(a.ctx, {id: chat.id, version: 0, request_id: randomUUID(), operation: "research", request: {card_id: samples.research().card_id, query: "Pikachu SV2A 173/165", platforms: ["mercari"]}}); }
  const answer = await a.research({id: randomUUID(), version: 0, create: true}); assert.equal(answer.status, 409); assert.equal(answer.body.error, "workspace_retention_limit"); assert.equal(a.calls.sidecar, 0);
});
test("an earlier question's words reach the chat through the check that carries them", async () => {
  const a = await app(), chat = {id: randomUUID(), version: 0, create: true, lookups: [{id: randomUUID(), text: "Pikachu 173/165 PSA 9 under $50"}]};
  assert.equal((await a.research(chat)).status, 200); const {shopper_request: request} = await a.read(chat.id); assert.equal(request.grade, "9"); assert.equal(request.budget.minor, 5000);
  const now = await a.read(chat.id); assert.equal((await a.research({id: chat.id, version: now.version, lookups: [{id: randomUUID(), text: "Pikachu 173/165 PSA 10"}]})).status, 200); assert.equal((await a.read(chat.id)).shopper_request.grade, "10");
  assert.equal((await a.research({id: chat.id, version: now.version + 2, lookups: [7]})).status, 400);
});
test("only a new chat's first check may name a chat that doesn't exist", async () => {
  const a = await app();
  for (const bad of [{id: randomUUID(), version: 1, create: true}, {id: "x", version: 0, create: true}]) assert.equal((await a.research(bad)).status, 400);
  assert.notEqual((await a.research({id: randomUUID(), version: 0})).status, 200, "without create it is still an unknown chat");
  assert.equal(a.calls.sidecar, 0);
});

test("a slow listing read holds no turn: the saved choice is answered while it runs", async () => {
  let open; const held = new Promise(resolve => { open = resolve; });
  const a = await app({sidecar: () => held}), chat = await a.chat(), other = await a.chat();
  const research = a.research(chat);
  while (!a.calls.sidecar) await wait(2);
  const began = Date.now(), choice = await a.savedChoice(other);
  assert.equal(choice.status, 200); assert.ok(Date.now() - began < 2000);
  open(); assert.equal((await research).status, 200);
});

test("a check's answer is saved although other requests arrive as it comes back", async () => {
  let open; const held = new Promise(resolve => { open = resolve; });
  const a = await app({sidecar: () => held}), chat = await a.chat(), other = await a.chat();
  const research = a.research(chat);
  while (!a.calls.sidecar) await wait(2);
  const reads = [a.savedChoice(other), a.savedChoice(other), a.savedChoice(other)]; open(); reads.push(a.savedChoice(other));
  assert.equal((await research).status, 200);
  assert.deepEqual((await Promise.all(reads)).map(r => r.status), [200, 200, 200, 200]);
  assert.equal((await a.read(chat.id)).messages[0].status, "accepted");
});

test("a choice whose last step never gets its turn is released, not left busy", async () => {
  const {createService} = require("../src/lib/pokemon/shopifyBuyingServer.cjs"), {fingerprint} = require("../src/lib/pokemon/shopifyBuying.cjs");
  const {normalizeCatalog} = require("../src/lib/pokemon/shopifyCatalog.cjs"), {card, product} = require("./shopifyCatalogSamples.cjs");
  const chat = randomUUID(), rows = new Map(), read = () => normalizeCatalog({products: [product()]}, card); let steps = 0, refuse = 3;
  const service = createService({authenticate: async () => ({id: "synthetic"}), isEnabled: () => true, getCard: async () => ({card}), readOffer: async () => read(),
    transaction: async (_o, _c, work) => { if (++steps === refuse) throw Object.assign(Error("logical_turn_in_progress"), {code: "logical_turn_in_progress"}); return work(); },
    store: {get: async (_o, k) => k === "chats" ? {id: chat, version: 1, expiresAt: Date.now() + 86400000} : structuredClone(rows.get(k) || null), put: async (_o, k, _i, v) => { rows.set(k, structuredClone(v)); }, delete: async (_o, k) => { rows.delete(k); }}});
  const offer = read().offers[0], c = offer.shopify_catalog;
  const select = async version => service.invoke({}, {action: "select", conversation_id: chat, choice_id: null, version, card_id: card.card_id, product_id: c.product_id, variant_id: c.variant_id, merchant_id: c.merchant_id, expected_fingerprint: await fingerprint(offer)});
  await assert.rejects(select(0), {code: "logical_turn_in_progress"});
  assert.equal(steps, 4, "reserve, check, the refused last step, and the release"); refuse = 0;
  const now = await service.invoke({}, {action: "current", conversation_id: chat});
  assert.equal(now.busy, false); assert.equal((await select(now.version)).status, "selected", "it can be asked for again at once");
});

const OWNER = "c".repeat(64);
test("a write that never got its turn says a turn is running, and never runs", async () => {
  let release, ran = 0; const held = new Promise(resolve => { release = resolve; });
  const ahead = withStateRequestAdmission(OWNER, () => held, null, Date.now() + 5000);
  await assert.rejects(withOwnerTurn(OWNER, async () => { ran++; }, {until: Date.now() + 30}), {code: "logical_turn_in_progress"});
  release(); await ahead; await wait(5);
  assert.equal(ran, 0);
});
test("a write that had its turn keeps its own error, and the next one still runs", async () => {
  await assert.rejects(withOwnerTurn(OWNER, async () => { throw Object.assign(Error("state_timeout"), {code: "state_timeout"}); }), {code: "state_timeout"});
  assert.equal(await withOwnerTurn(OWNER, async () => "next"), "next");
});
test("waiting takes nothing from the work's own time, and work with too little left doesn't start", async () => {
  let release; const held = new Promise(resolve => { release = resolve; });
  const ahead = withStateRequestAdmission(OWNER, () => held, null, Date.now() + 5000);
  const waited = withOwnerTurn(OWNER, async deadline => deadline - Date.now());
  await wait(400); release(); await ahead;
  assert.ok(await waited > 7900, "8 s from its turn, not from when it joined the line");
  assert.ok(await withOwnerTurn(OWNER, async deadline => deadline - Date.now(), {until: Date.now() + 6000}) <= 6000, "never past the request's own end");
  let ran = 0;
  await assert.rejects(withOwnerTurn(OWNER, async () => { ran++; }, {until: Date.now() + 4500}), {code: "logical_turn_in_progress"}); assert.equal(ran, 0);
});

// Review 2026-12-24: the work used what was left of the wait's 8 s, so a check that had waited 4.5 s was cut off part
// way. It failed, and the clean-up withdrew the shopper's saved listings in every chat.
test("a check that waited five seconds still runs, and the listing saved in another chat stays saved", async () => {
  const a = await app(), other = await a.chat(), chat = await a.chat(), owner = createHash("sha256").update("owner-local-demo:" + a.ctx.demoSession).digest("hex");
  const at = Date.now(), iso = ms => new Date(ms).toISOString(), keep = at + 86400000;
  a.rows.rows.set(`beta-v1/owners/${owner}/shopify_choices/${other.id}.json`, {generation: "1", value: {schema: "pokemon.shopify-choice-reference.v1", id: other.id, conversation_id: other.id, version: 1,
    retention_expires_at: iso(keep), expiresAt: keep, operation_id: null, operation_expires_at: null, choice_id: randomUUID(), card_id: "ja:SV4A:349/190:holo", product_id: "gid://shopify/p/synthetic1",
    variant_id: "gid://shopify/ProductVariant/1", merchant_id: "gid://shopify/Shop/1", fingerprint: "a".repeat(64), candidate_fingerprint: null, observed_at: iso(at), selected_at: iso(at), expires_at: iso(at + 1800000)}});
  assert.equal((await a.savedChoice(other)).body.status, "needs_recheck");
  const ahead = withStateRequestAdmission(owner, () => wait(5000), null, Date.now() + 20000);
  const research = await a.research(chat); await ahead;
  assert.equal(research.status, 200, JSON.stringify(research.body).slice(0, 120));
  assert.equal((await a.read(chat.id)).messages[0].status, "accepted");
  assert.equal((await a.savedChoice(other)).body.status, "needs_recheck", "the other chat's saved listing is untouched");
});

// Live 2026-12-24: reading the saved listing took the shopper's lock, 1.5 to 2.3 s on every opened chat, though it hardly
// ever writes.
const choiceKey = (a, id) => `beta-v1/owners/${createHash("sha256").update("owner-local-demo:" + a.ctx.demoSession).digest("hex")}/shopify_choices/${id}.json`;
function savedListing(a, id, {expiresAt = Date.now() + 86400000} = {}) {
  const at = Date.now() - 3600000, iso = ms => new Date(ms).toISOString();
  a.rows.rows.set(choiceKey(a, id), {generation: "1", value: {schema: "pokemon.shopify-choice-reference.v1", id, conversation_id: id, version: 1,
    retention_expires_at: iso(expiresAt), expiresAt, operation_id: null, operation_expires_at: null, choice_id: randomUUID(), card_id: "ja:SV4A:349/190:holo", product_id: "gid://shopify/p/synthetic1",
    variant_id: "gid://shopify/ProductVariant/1", merchant_id: "gid://shopify/Shop/1", fingerprint: "a".repeat(64), candidate_fingerprint: null, observed_at: iso(at), selected_at: iso(at), expires_at: iso(at + 1800000)}});
}
test("reading the saved listing takes no lock, also while a check runs in the chat", async () => {
  let open; const held = new Promise(resolve => { open = resolve; });
  const a = await app({sidecar: () => held}), chat = await a.chat(), locks = a.rows.at; locks.locks = 0;
  const none = await a.savedChoice(chat); assert.equal(none.status, 200); assert.equal(none.body.status, "empty"); assert.equal(none.body.version, 0);
  savedListing(a, chat.id); const saved = await a.savedChoice(chat); assert.equal(saved.body.status, "expired"); assert.equal(saved.body.version, 1); assert.ok(saved.body.choice);
  const gone = await a.savedChoice({id: randomUUID()}); assert.equal(gone.status, 409); assert.equal(gone.body.error, "chat_not_found");
  assert.equal(locks.locks, 0);
  const research = a.research(chat); while (!a.calls.sidecar || !stored(a)[0].commercePending) await wait(2); await wait(40); locks.locks = 0;
  for (let i = 0; i < 3; i++) { const busy = await a.savedChoice(chat); assert.equal(busy.status, 409); assert.equal(busy.body.error, "logical_turn_in_progress"); }
  assert.equal(locks.locks, 0, "the check's own save never waits for them"); open(); assert.equal((await research).status, 200);
});
test("a saved listing past its time is cleared away under the lock, and a lock left behind is repaired before the answer", async () => {
  const a = await app(), chat = await a.chat(), locks = a.rows.at;
  savedListing(a, chat.id, {expiresAt: Date.now() - 1000}); locks.locks = 0;
  const past = await a.savedChoice(chat); assert.equal(past.body.status, "empty"); assert.equal(locks.locks, 1); assert.equal(a.rows.rows.has(choiceKey(a, chat.id)), false);
  savedListing(a, chat.id);
  a.rows.rows.set(choiceKey(a, chat.id).replace(/shopify_choices.*/, "lease.json"), {generation: "1", value: {id: randomUUID(), conversationId: null, phase: "working", expiresAt: Date.now() - 1, cancelled: false, cancellable: true}});
  const after = await a.savedChoice(chat); assert.equal(after.body.choice, null, "an interrupted turn withdraws it, as before"); assert.equal(after.body.version, 2);
});
test("the saved-listing read runs beside the list reads, and waits for a write ahead of it", async () => {
  const owner = "d".repeat(64), order = []; let end; const held = new Promise(resolve => { end = resolve; });
  const list = withStateRequestAdmission(owner, () => held, null, Date.now() + 5000, {shared: true});
  const time = await withOwnerTurn(owner, async deadline => deadline - Date.now(), {reads: true}); assert.ok(time > 15900, "a locked run behind it keeps 8 s");
  end(); await list; let done; const writing = new Promise(resolve => { done = resolve; });
  const write = withOwnerTurn(owner, async () => { await writing; order.push("write"); }), read = withOwnerTurn(owner, async () => { order.push("read"); }, {reads: true});
  await wait(10); assert.deepEqual(order, []); done(); await Promise.all([write, read]); assert.deepEqual(order, ["write", "read"]);
});
