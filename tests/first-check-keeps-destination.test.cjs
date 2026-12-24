"use strict";
// Review of pot#149: a first price check with a destination other than Hong Kong came to nothing. Its chat, once made, put
// the destination back to Hong Kong, and changing the destination ends a check.
const test = require("node:test"), assert = require("node:assert/strict");
const harness = require("./helpers/shopifyHookHarness.cjs"), {createBackend} = require("./helpers/journey/backend.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function open(t) {
  const at = {address: null}, dependencies = {"next/navigation": {useRouter: () => ({replace() {}}), useSearchParams: () => ({get: () => at.address})}};
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()});
  const api = async (route, payload, signal) => { const reply = await backend.fetch("https://pot.journey/api/creator-agent/pokemon-collector/" + route, {body: JSON.stringify(payload), signal}), body = await reply.json(); if (!reply.ok) throw Object.assign(Error(body.error), {code: body.error}); return body; };
  const h = harness("shopper/useMobileAgent.ts", {props: {browsingBeta: true, readOnlyOffers: true, readOnlySources: ["snkrdunk", "mercari"], bnsSandboxPreview: true}, api, dependencies}); t.after(() => h.dispose());
  const run = async n => { for (let i = 0; i < n; i++) { await pause(1); await h.settle(); } }; await run(30); return {h, at, run, flow: () => h.value.flow};
}
test("a first check to California keeps its destination and its listings; a new chat, or an old one opened, starts from Hong Kong again", async t => {
  const {h, at, run, flow} = await open(t); flow().setCountry("US"); await run(3); flow().setRegion("CA"); await run(3);
  const card = scenes.MEW[2].card || scenes.MEW[2]; void h.value.researchCard(card); await run(80);
  const id = h.value.thread?.id; assert.ok(id); assert.equal(flow().pending, ""); assert.equal(flow().research?.card_id, card.card_id); assert.equal(flow().country, "US"); assert.equal(flow().region, "CA");
  h.value.newChat(); await run(5); assert.equal(flow().country, "HK"); assert.equal(flow().region, "");
  flow().setCountry("US"); await run(3); at.address = id; h.render(); await run(30); assert.equal(h.value.thread?.id, id); assert.equal(flow().country, "HK", "as the chat has none of its own");
});
