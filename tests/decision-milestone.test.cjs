"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/lib/pokemon/decision/store.cjs");
const { createDecisionService } = require("../src/lib/pokemon/decision/service.cjs");
const { createExecutionScaffold } = require("../src/lib/pokemon/decision/execution.cjs");
const { handleDecision } = require("../src/lib/pokemon/decision/http.cjs");
const { config } = require("../src/lib/pokemon/decision/config.cjs");

const printing = "ja:SV2A:173/165:holo";
const english = "en:MEW:173/165:holo";
const principal = { tenant: "studio", owner: "fixture-user", scopes: ["discover", "select", "save", "execution_fixture"] };
const tenants = {
  studio: { catalogs: ["pot_fixture"], capabilities: ["discover", "select", "save"] },
  other: { catalogs: ["pot_fixture"], capabilities: ["discover"] },
};
const hasCode = decisionCode => ({ decisionCode });
const ref = record => ({ id: record.id, version: record.version });
const fixed = Date.parse("2026-11-09T00:00:00Z");

function local(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "pot-decision-test-"));
  const store = openStore(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  let clock = fixed;
  const service = createDecisionService({ store, tenants, now: () => clock });
  return { store, directory, service, advance: delta => { clock += delta; }, now: () => clock,
    call: (operation, input) => service(principal, "ui", operation, input) };
}

function comparison(call, constraints = { condition: "graded", grade: "10" }) {
  const proposal = call("resolve", { id: randomUUID(), goal: "Pikachu", constraints });
  return call("choose_printing", { ...ref(proposal), printingId: printing });
}

test("fixed fixture comparison and exact-offer precision/coverage across both surfaces", t => {
  const { call, service } = local(t);
  const proposal = comparison(call);
  assert.deepEqual(service(principal, "mcp", "get", { id: proposal.id }), proposal);
  assert.deepEqual(service(principal, "api", "get", { id: proposal.id }), proposal);
  const admitted = proposal.comparison.exact.map(offer => offer.id);
  const labeledExact = ["a", "b"];
  const truePositives = admitted.filter(id => labeledExact.includes(id)).length;
  assert.deepEqual([truePositives, admitted.length, labeledExact.length], [2, 2, 2]);
  assert.equal(proposal.comparison.duplicateObservations, 1);
  assert.deepEqual(proposal.comparison.unresolved.map(row => row.id), ["stale", "candidate"]);
  assert.deepEqual(proposal.comparison.alternatives.map(row => row.id), ["raw", "grade9", "other-language"]);
  assert.equal(proposal.comparison.excluded[0].certificate.evidence, "fixture_record_conflict");
  assert.equal(proposal.comparison.excluded[0].certificate.physicalAuthenticity, "unknown");
  assert.equal(proposal.comparison.exact[0].media.actualItemPhoto, null);
  assert.equal(proposal.comparison.exact[0].grade.evidence, "seller_claim");
  assert.equal(proposal.comparison.exact[0].seller.id, "fixture-seller-a");
  assert.equal(proposal.recommendations[0].offerId, "a");
  assert.equal(proposal.shipping.components.total.minor, null);
  assert.equal(proposal.shipping.components.tax.minor, null);
  assert.equal(proposal.authentication.fee.minor, null);
  assert.doesNotMatch(JSON.stringify(proposal), /PRIVATE FIXTURE MARKER|unlicensed|javascript:|restricted|unsafe/);
  assert.equal(proposal.execution.status, "disabled");
});

test("clarification, exact no supply, grade and budget refinement preserve independent constraints", t => {
  const { call } = local(t);
  const started = call("resolve", { id: randomUUID(), goal: "Pikachu", constraints: { destination: "SG", currency: "USD", budgetMinor: 12_000 } });
  assert.equal(started.state, "choose_printing");
  assert.equal(started.catalog.candidates.length, 2);
  assert.equal(started.selection, null);
  assert.throws(() => call("choose_printing", { ...ref(started), printingId: "ja:SV4A:349/190:holo" }), hasCode("printing_unavailable"));
  const empty = call("choose_printing", { ...ref(started), printingId: english });
  assert.equal(empty.state, "no_supply");
  assert.equal(empty.catalog.target.id, english);
  assert.deepEqual(empty.comparison.exact, []);
  assert.equal(empty.shipping.destination, "SG");
  assert.equal(empty.shipping.status, "unavailable");
  const changed = call("refine", { ...ref(empty), constraints: { language: "ja", budgetBasis: "delivered", currency: "JPY" } });
  assert.equal(changed.catalog.target, null);
  assert.equal(changed.constraints.destination, "SG");
  assert.equal(changed.constraints.budgetMinor, 12_000);
  const offerView = call("choose_printing", { ...ref(changed), printingId: printing });
  assert.equal(offerView.comparison.exact[0].budget, "unknown");
  assert.equal(offerView.allowedNextActions.includes("select"), false);
  const raw = call("refine", { ...ref(offerView), constraints: { condition: "raw", budgetBasis: "item" } });
  assert.deepEqual(raw.comparison.exact.map(row => row.id), ["raw"]);
  assert.throws(() => call("refine", { ...ref(raw), constraints: { grade: "10" } }), hasCode("raw_grade_conflict"));
  const partial = call("resolve", { id: randomUUID(), goal: "Charizard ex SV4A 349/190" });
  const selected = call("choose_printing", { ...ref(partial), printingId: "ja:SV4A:349/190:holo" });
  assert.equal(selected.state, "partial");
  assert.equal(selected.comparison.partial, true);
});

test("scoped persistence, idempotent starts, write conflicts, and selection invalidation", t => {
  const { call, service, advance, directory } = local(t);
  const input = { id: randomUUID(), goal: "Pikachu" };
  assert.equal(call("resolve", input).version, 1);
  advance(1);
  assert.equal(call("resolve", input).version, 1);
  assert.throws(() => call("resolve", { ...input, goal: "Charizard ex" }), hasCode("id_conflict"));
  const proposal = comparison(call);
  const selected = call("select", { ...ref(proposal), offerId: "a" });
  assert.deepEqual(selected.selection, { offerId: "a", copyId: "fixture-copy-a", reserved: false, purchaseApproved: false });
  assert.deepEqual(call("select", { ...ref(selected), offerId: "a" }), selected);
  assert.throws(() => call("select", { ...ref(proposal), offerId: "a" }), hasCode("version_conflict"));
  const saved = call("save", ref(selected));
  assert.equal(saved.saved, true);
  const reopened = openStore(directory);
  try { assert.equal(reopened.get(principal, "proposal", saved.id).selectedId, "a"); }
  finally { reopened.close(); }
  for (const outsider of [{ ...principal, owner: "someone-else" }, { ...principal, tenant: "other" }]) {
    assert.throws(() => service(outsider, "mcp", "get", { id: saved.id }), hasCode("not_found"));
    assert.deepEqual(service(outsider, "mcp", "list", {}), { proposals: [], projects: [] });
  }
  assert.throws(() => service({ ...principal, scopes: ["discover"] }, "mcp", "select", { ...ref(saved), offerId: "b" }), hasCode("capability_denied"));
  assert.throws(() => service({ ...principal, scopes: ["select"] }, "mcp", "select",
    { ...ref(saved), offerId: "b" }), hasCode("capability_denied"));
  assert.throws(() => service({ ...principal, scopes: ["save"] }, "mcp", "save",
    ref(saved)), hasCode("capability_denied"));
  assert.throws(() => call("get", { id: saved.id, owner: "fixture-user" }), hasCode("invalid_arguments"));
  advance(15 * 60_000);
  const stale = call("get", { id: saved.id });
  assert.equal(stale.selection, null);
  assert.equal(stale.selectionNeedsReview, true);
  assert.equal(stale.allowedNextActions.includes("save"), false);
  const refreshed = call("refresh", ref(stale));
  assert.equal(refreshed.selection, null);
  assert.equal(refreshed.comparison.exact.length, 2);
});

test("wantlists hold owned proposal references, deduplicate and reject a mixed unauthorized batch atomically", t => {
  const { call } = local(t);
  const project = call("project_create", { id: randomUUID(), name: "November collection" });
  const p = comparison(call);
  assert.throws(() => call("project_add", { ...ref(project), proposalIds: [p.id, randomUUID()] }), hasCode("not_found"));
  assert.deepEqual(call("list", {}).projects[0].proposalIds, []);
  const updated = call("project_add", { ...ref(project), proposalIds: [p.id, p.id] });
  assert.deepEqual(updated.proposalIds, [p.id]);
  assert.equal(call("get", { id: p.id }).catalog.target.id, printing);
});

test("authenticated HTTP and MCP can start without the UI and never accept the browser cookie as agent auth", async t => {
  const { directory } = local(t);
  const fixtureBearer = "fixture-token-for-tests-only";
  const host = "127.0.0.1:4319";
  const env = { POT_DECISION_FIXTURE_ENABLED: "true", POKEMON_CREATOR_SYNTHETIC_DEMO: "true",
    POKEMON_CREATOR_DEMO_ENABLED: "true", POKEMON_CREATOR_DEMO_ORIGIN: "http://" + host,
    POT_DECISION_FIXTURE_STORAGE: directory,
    POT_DECISION_FIXTURE_CLIENTS: JSON.stringify([{ tenant: "studio", subject: "agent", scopes: ["discover", "select", "save"],
      sha256: createHash("sha256").update(fixtureBearer).digest("hex") }]),
  };
  const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  assert.equal(config({ ...env, K_SERVICE: "cloud" }), null);
  assert.equal(config({ ...env, POT_DECISION_FIXTURE_ENABLED: "false" }), null);
  const browserHeaders = { origin: "http://" + host, "x-collector-intent": "decision" };
  const auth = { authorization: "Bearer " + fixtureBearer };
  const request = (transport, input, headers) => handleDecision(new Request("http://" + host, {
    method: "POST", headers: { host, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(input),
  }), transport);
  const rpc = (method, params) => ({ jsonrpc: "2.0", id: 1, method, params });
  const tools = await (await request("mcp", rpc("tools/list"), auth)).json();
  assert.ok(tools.result.tools.some(tool => tool.name === "pot_resolve" && tool.inputSchema && tool.outputSchema));
  assert.equal(tools.result.tools.some(tool => /execute|purchase/.test(tool.name)), false);
  const id = randomUUID();
  const agentStart = await (await request("mcp", rpc("tools/call", { name: "pot_resolve", arguments: { id, goal: "Pikachu" } }), auth)).json();
  assert.equal(agentStart.result.structuredContent.state, "choose_printing");
  const agentCompare = await (await request("mcp", rpc("tools/call", { name: "pot_choose_printing",
    arguments: { id, version: 1, printingId: printing } }), auth)).json();
  const apiCompare = await (await request("api", { operation: "get", input: { id } }, auth)).json();
  assert.deepEqual(agentCompare.result.structuredContent, apiCompare.result);
  assert.equal((await request("mcp", rpc("ping"), { ...auth, origin: "https://untrusted.invalid" })).status, 403);
  const boot = await request("api", { operation: "browser_session" }, browserHeaders);
  assert.equal(boot.status, 200);
  const cookie = boot.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("mcp", rpc("ping"), { ...browserHeaders, cookie })).status, 401);
  assert.equal((await request("api", { operation: "get", input: { id } }, { ...browserHeaders, cookie })).status, 404);
  assert.equal((await request("api", { operation: "get", input: { id, tenant: "studio" } }, auth)).status, 400);
});

function executionFixture(t) {
  const { store, advance, now } = local(t);
  const selected = { version: 4, fixture: true, executionEligible: true, available: true,
    printingId: printing, copyId: "sample-copy", sellerId: "sample-seller", offerId: "sample-offer", destination: "HK", currency: "JPY", item: 8500 };
  const fees = { domesticShipping: 200, internationalShipping: 500, tax: 0, duty: 0, serviceFee: 300, authentication: 0, insurance: 0 };
  const quote = { ...selected, id: "sample-quote", fixture: true, provider: "Test adapter", fees, total: 9500,
    deliveryMethod: "test-forwarding", destinationBinding: "fixture-address-hash", termsRevision: "t1", restrictionsRevision: "r1",
    expiresAt: new Date(fixed + 60_000).toISOString() };
  const authenticatedShopper = {};
  let submissions = 0;
  let lookup = null;
  const adapter = { fixture: true, async recheck() { return quote; },
    async submit() { submissions++; throw new Error("simulated timeout"); },
    async lookup({ idempotencyKey }) { return lookup && { ...lookup, idempotencyKey }; },
  };
  const execution = createExecutionScaffold({ store, adapter, now,
    selectedProposal: async () => selected,
    verifyShopper: async context => context === authenticatedShopper ? principal : null,
  });
  return { execution, adapter, authenticatedShopper, quote, selected, advance,
    submissions: () => submissions, setLookup: value => { lookup = value; },
    prepare: () => execution.prepare(principal, { proposalId: "owned-proposal", proposalVersion: 4, quoteId: quote.id }) };
}

test("only verified shopper confirmation can unlock one fixture submission; timeout needs reconciliation", async t => {
  const f = executionFixture(t), { execution } = f;
  const first = await f.prepare();
  assert.equal(first.status, "pending_confirmation");
  assert.equal((await f.prepare()).id, first.id);
  await assert.rejects(execution.submit(principal, first.id), hasCode("shopper_confirmation_required"));
  await assert.rejects(execution.confirm({ approved: true }, first.id, first.reviewDigest), hasCode("shopper_confirmation_required"));
  await assert.rejects(execution.confirm(f.authenticatedShopper, first.id, "altered"), hasCode("confirmation_unavailable"));
  await execution.confirm(f.authenticatedShopper, first.id, first.reviewDigest);
  await assert.rejects(execution.confirm(f.authenticatedShopper, first.id, first.reviewDigest), hasCode("confirmation_unavailable"));
  await Promise.all([execution.submit(principal, first.id), execution.submit(principal, first.id)]);
  assert.equal(f.submissions(), 1);
  assert.equal(execution.status(principal, first.id).status, "unknown");
  assert.equal((await execution.submit(principal, first.id)).status, "unknown");
  f.selected.version++;
  await assert.rejects(execution.prepare(principal, { proposalId: "new-decision", proposalVersion: 5, quoteId: f.quote.id }),
    hasCode("execution_already_recorded"));
  f.selected.version--;
  assert.equal((await execution.reconcile(principal, first.id)).status, "unknown");
  f.setLookup({ status: "processing" });
  assert.equal((await execution.reconcile(principal, first.id)).purchase, null);
  f.setLookup({ status: "succeeded", fixture: true, purchaseRef: "fixture-receipt" });
  const done = await execution.reconcile(principal, first.id);
  assert.equal(done.purchase.status, "simulated");
  assert.equal(done.shipment, null);
  assert.equal(done.authentication, null);
  assert.equal(f.submissions(), 1);
  assert.throws(() => execution.status({ ...principal, owner: "other" }, first.id), hasCode("not_found"));
});

test("terms, eligibility, expiry and cancellation independently stop execution", async t => {
  const f = executionFixture(t), { execution } = f;
  const first = await f.prepare();
  f.quote.deliveryMethod = "changed";
  await assert.rejects(execution.confirm(f.authenticatedShopper, first.id, first.reviewDigest), hasCode("quote_changed"));
  const changed = await f.prepare();
  assert.equal(changed.status, "pending_confirmation");
  assert.notEqual(changed.reviewDigest, first.reviewDigest);
  await assert.rejects(execution.confirm(f.authenticatedShopper, first.id, first.reviewDigest), hasCode("confirmation_unavailable"));
  await execution.confirm(f.authenticatedShopper, changed.id, changed.reviewDigest);
  f.selected.version++;
  await assert.rejects(execution.submit(principal, first.id), hasCode("proposal_changed"));
  f.selected.version--;
  f.advance(60_000);
  await assert.rejects(execution.submit(principal, first.id), hasCode("quote_unavailable"));
  assert.equal(execution.cancel(principal, first.id).status, "cancelled");
  assert.equal((await execution.submit(principal, first.id)).status, "cancelled");
  assert.equal(f.submissions(), 0);
  await assert.rejects(execution.submit({ ...principal, scopes: ["discover"] }, first.id), hasCode("execution_disabled"));
});

test("execution requires all exact offer identity fields before review", async t => {
  const f = executionFixture(t);
  for (const field of ["printingId", "copyId", "sellerId", "offerId"]) {
    const original = f.selected[field];
    delete f.selected[field];
    delete f.quote[field];
    await assert.rejects(f.prepare(), hasCode("quote_unavailable"));
    f.selected[field] = original;
    f.quote[field] = original;
  }
  assert.equal(f.submissions(), 0);
});
