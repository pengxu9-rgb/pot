"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createLiveCatalog } = require("../src/lib/pokemon/liveCatalog.cjs");
const mount = require("./helpers/shopifyBuyingUiHarness.cjs");

function record(number) {
  const card = {
    card_id: `ja:TEST:${number}:normal`, name: "Pikachu", set_code: "TEST", language: "ja",
    collector_number: number, variant: "normal", provenance: "test", rights_reference: "test",
    match_eligible: 1, display_allowed: 0, rarity: null,
  };
  const snapshot = JSON.stringify(Object.fromEntries(Object.entries(card).sort(([a],[b]) => a.localeCompare(b))));
  return {
    card, set: null, discovery_facets: [], number_context: { card_id: card.card_id },
    source_image_facts: null, catalog_source_image: null,
    primary_image: {
      schema: "pokemon.catalog-primary-image.v1", card_id: card.card_id,
      endpoint_snapshot: card, identity_sha256: createHash("sha256").update(snapshot).digest("hex"),
      status: "missing", current_endpoint: false, event_id: null, basis: null, reason: "No primary",
      source_ref: null, image_sha256: null, scope: null, physical_printing_verified: false,
      price_comparable: false, automatic_offer_join_allowed: false, display_allowed: false,
    },
  };
}
const first = record("1"), second = record("2");
const ids = [first.card.card_id, second.card.card_id];
const client = (read) => createLiveCatalog({
  baseUrl: "https://pokemon-commerce-index-test.us-west1.run.app",
  getIdToken: async () => "test-reader",
  fetchImpl: async (url) => read(new URL(url).searchParams.get("card_id")),
});

test("artwork keeps a valid card when its neighbor is missing or misbound; strict batches reject", async () => {
  for (const bad of [() => Response.json(first), () => new Response(null, { status: 400 }), () => { throw new TypeError("fetch failed"); }]) {
    const catalog = client(id => id === ids[0] ? Response.json(first) : bad());
    const { rows } = await catalog.cards(ids, undefined, { artwork: true });
    assert.deepEqual(rows.map(x => x.card_id), ids);
    assert.equal(rows[0].detail.card.card_id, ids[0]);
    assert.equal(rows[0].detail.media_evidence, null, "a recorded card with no image remains a successful read");
    assert.equal(rows[1].detail, null);
    await assert.rejects(catalog.cards(ids), { code: /invalid_live_catalog_response|catalog_record_unavailable|live_catalog_unavailable/ });
  }
});

test("artwork still rejects invalid input, access errors and cancellation for the full request", async () => {
  const catalog = client(() => new Response(null, { status: 403 }));
  await assert.rejects(catalog.cards([ids[0], ids[0]], undefined, { artwork: true }), { code: "invalid_catalog_request" });
  await assert.rejects(catalog.cards(ids, undefined, { artwork: true }), { code: "catalog_access_denied" });
  await assert.rejects(catalog.cards(ids, AbortSignal.abort(), { artwork: true }), { code: "catalog_cancelled" });
});

test("retry checks just the failed card and ignores late results after navigation or unmount", async t => {
  const calls = [];
  const ui = mount("../live/CurrentCards.tsx", { cards: [first.card, second.card], children: null }, {
    "../../pokemonClient": { pokemonApi: (op, payload, signal) => new Promise(resolve => calls.push({ op, payload, signal, resolve })) },
  }, { exportName: "CurrentCards" });
  t.after(() => ui.dispose());
  const view = () => ui.tree.props.value;
  const settle = async () => { await new Promise(done => setImmediate(done)); ui.update({}); };
  assert.deepEqual([...calls[0].payload.artwork_card_ids], ids);
  calls[0].resolve({ schema: "pokemon.artwork-details.v1", rows: [
    { card_id: ids[0], detail: first }, { card_id: ids[1], detail: first },
  ] });
  await settle();
  assert.deepEqual(view().cards.map(d => d.card.card_id).join(), ids[0]);
  assert.ok(view().reads.get(ids[1]).error);
  view().retry(ids[0]);
  view().retry(ids[1]);
  view().retry(ids[1]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].payload.card_id, ids[1]);
  calls[1].resolve(first);
  await settle();
  assert.ok(view().reads.get(ids[1]).error, "a mismatch on retry is still rejected");
  view().retry(ids[1]);
  calls[2].resolve(second);
  await settle();
  assert.deepEqual(view().cards.map(d => d.card.card_id).join(), ids.join());

  ui.update({ cards: [second.card] });
  calls[3].resolve({ schema: "pokemon.artwork-details.v1", rows: [{ card_id: ids[1], detail: null }] });
  await settle();
  view().retry(ids[1]);
  ui.update({ cards: [first.card] });
  assert.equal(calls[4].signal.aborted, true);
  calls[4].resolve(second);
  await settle();
  assert.equal(view().reads.has(ids[1]), false);
  ui.dispose();
  assert.equal(calls[5].signal.aborted, true);
});

test("a failed image refreshes its current binding; stale and held evidence cannot restart it", async t => {
  const calls = [];
  const ui = mount("../live/CurrentCards.tsx", { cards: [first.card], children: null }, {
    "../../pokemonClient": { pokemonApi: (op, payload) => new Promise(resolve => calls.push({payload, resolve})) },
  }, { exportName: "CurrentCards" });
  t.after(() => ui.dispose());
  const media = { event_id: "first-event", image_sha256: "1".repeat(64), identity_sha256: "2".repeat(64), current_endpoint: true };
  const detail = { ...first, media_evidence: media, source_scan_hold: false };
  calls[0].resolve({ schema: "pokemon.artwork-details.v1", rows: [{ card_id: ids[0], detail }] });
  await new Promise(resolve => setImmediate(resolve));
  ui.update({});
  const view = () => ui.tree.props.value;
  view().retry(ids[0], {...media, identity_sha256: "3".repeat(64)});
  assert.equal(calls.length, 1);
  view().retry(ids[0], media);
  assert.equal(calls[1].payload.card_id, ids[0]);
  // The catalog can put a previously loading image on hold before a retry.
  calls[1].resolve({ ...detail, media_evidence: null, source_scan_hold: true });
  await new Promise(resolve => setImmediate(resolve));
  ui.update({});
  assert.equal(view().cards[0].media_evidence, null);
  view().retry(ids[0], media);
  assert.equal(calls.length, 2);
});

test("nested explorer and seller views share the parent reference reads without sharing card details",()=>{
  const referenceReads=new Map();
  const ui=mount("../live/CurrentCards.tsx",{cards:[],children:null},{"../../pokemonClient":{pokemonApi:assert.fail}},{exportName:"CurrentCards",
    contextValue:()=>({referenceReads,reads:new Map([[ids[0], {detail:first}]])})});
  assert.equal(ui.tree.props.value.referenceReads,referenceReads);
  assert.equal(ui.tree.props.value.reads.size,0);
  ui.dispose();
});
