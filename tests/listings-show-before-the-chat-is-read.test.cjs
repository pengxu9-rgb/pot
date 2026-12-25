"use strict";
// Live 2026-12-24: SNKRDUNK's and Mercari's listings were in at 6.6 s and shown at 7.1 s: the page read the chat back
// first. They show at once now. The buttons still wait for the read, and nothing goes on from listings it could not follow.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs"), {openShopper} = require("./helpers/journey/shopper.cjs"), scenes = require("./helpers/journey/scenes.cjs");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const CARD = "215/203 Secret Rare · Alternate art", QUESTION = "Umbreon VMAX alt art Evolving Skies PSA 9 under $1500";
const turns = async (page, n = 80) => { for (let i = 0; i < n; i++) { await pause(1); page.renderer.flush(); } };
// What the marketplaces answered here: they were read, and list nothing for this card.
const shown = page => /SNKRDUNK\s*No listings found in this check/.test(page.hub);
const enabled = (page, name) => page.buttons(name).some(b => !b.props.disabled);
// readBack(): what the chat's read-back waits for once the check has been answered.
async function checking(readBack) {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()}), answer = backend.fetch, at = {answered: false, readBack}; let {page} = at;
  backend.fetch = async (url, init) => {
    const cut = new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal.reason), {once: true}));
    if (/chat-get$/.test(url) && at.answered) await Promise.race([at.readBack(), cut]);
    const reply = await answer(url, init); if (/commerce\/research$/.test(url) && /"conversation":/.test(init.body)) at.answered = true; return reply;
  };
  page = at.page = openShopper(backend); await page.settle(); await page.say(QUESTION); await page.settle(20); page.tapIn(CARD, "Compare buying options").catch(() => {}); await turns(page, 120);
  assert.equal(at.answered, true); return at;
}

test("what the marketplaces answered shows while the chat is read back, and can be acted on once it is", async () => {
  let open; const slow = new Promise(resolve => { open = resolve; }), {page} = await checking(() => slow);
  try {
    assert.ok(shown(page), "shown before the chat is read"); assert.equal(enabled(page, "Check prices again"), false, "the buttons wait");
    open(); await page.settle(40); assert.ok(shown(page)); assert.ok(enabled(page, "Check prices again")); assert.match(page.browser.url, /conversation=/);
  } finally { open(); page.close(); }
});

test("Stop while the chat is read back takes it away again", async () => {
  let open; const slow = new Promise(resolve => { open = resolve; }), at = await checking(() => slow), {page} = at;
  try {
    assert.ok(shown(page)); at.readBack = () => null; page.tap(/^Stop/, {index: 0}).catch(() => {}); await turns(page); await page.settle(40);
    assert.equal(shown(page), false); open(); await page.settle(40);
    assert.equal(shown(page), false, "also once the late read is in"); assert.ok(enabled(page, "Check prices again"), "and the check can be asked for again");
  } finally { open(); page.close(); }
});

test("an answer whose chat can't be read back is taken away: nothing goes on from it", async () => {
  let fail; const lost = new Promise((_, reject) => { fail = () => reject(Object.assign(Error("The connection dropped"), {name: "TypeError"})); }); lost.catch(() => {});
  const {page} = await checking(() => lost);
  try {
    assert.ok(shown(page)); fail(); await page.settle(60); assert.equal(shown(page), false); assert.match(page.hub, /SNKRDUNK\s*Didn’t respond/); assert.match(page.hub, /The connection dropped/);
  } finally { page.close(); }
});
