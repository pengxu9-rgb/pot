"use strict";
// Shopper journeys: the real shopper page (PrivateShopper with the live flags), its real hooks, the real conversation
// service, catalog workspace, commerce contract and Shopify reader, offline. A shopper types, taps and reloads; the
// assertions read the page's words. These replace source-pinning checks for the walkthrough findings they cover
// (architecture review 2026-12-09): a fix that is wired in the source but lost between send, hub and reload fails here.
const test = require("node:test"), assert = require("node:assert/strict");
const {createBackend} = require("./helpers/journey/backend.cjs");
const {openShopper} = require("./helpers/journey/shopper.cjs");
const scenes = require("./helpers/journey/scenes.cjs");

function shop() {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers()});
  return {backend, page: openShopper(backend)};
}
const sends = backend => backend.requests.filter(r => r.route === "chat-send").length;
function nothingUnscripted(backend) { assert.deepEqual(backend.unscripted, [], "every request the page made has a scripted answer"); }

test("walkthroughs 7–9: a budget typed in chat, the alt art first, and a hub that survives a reload", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    // Walkthrough 7: the printing the shopper asked for ("alt art") is the first card, and says so.
    assert.match(page.text, /Here are 5 source-backed options/);
    const first = page.text.indexOf("ENGLISH Umbreon");
    assert.match(page.text.slice(first, first + 120), /^ENGLISH Umbreon VMAX Evolving Skies SWSH7 · 215\/203 Secret Rare · Alternate art/);

    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options");
    let hub = page.hub;
    assert.match(hub, /Umbreon VMAX 215\/203 · Evolving Skies English Holo Alt art/);
    assert.match(hub, /GradePSA 9/);
    assert.match(hub, /Budget\$1,500\.00 · this chat/, "walkthrough 7: the budget typed in chat is the hub's budget");
    assert.match(hub, /5 offers/);
    assert.match(hub, /Needs checking · 3/);
    // Walkthrough 8: "#094" and "SWSH203" listings are other printings, never a 215/203 to check.
    assert.match(hub, /Other printings and grades · 2/);
    assert.doesNotMatch(hub, /\$329\.99|\$450\.00/, "other printings stay folded");
    // Walkthrough 9: an over-budget copy that names no grade says both.
    assert.match(hub, /\$1,899\.00Check the language, set, finish and edition · the seller’s text names no gradeStore checkoutOver budget/);
    // Journey harness, 2026-12-09: the platform list counts the Shopify rows the hub shows.
    assert.match(page.text, /Shopify stores5 listings(?! ·)/);
    assert.doesNotMatch(page.text, /0 shown/);

    // Walkthrough 9: after a reload, the chat keeps its budget, and the hub its set name and its offers.
    const after = await page.reload();
    try {
      assert.match(after.browser.url, /\?conversation=[0-9a-f-]{36}$/);
      assert.match(after.text, /Umbreon VMAX alt art Evolving Skies PSA 9 under \$1500/, "the chat came back");
      const openers = after.buttons("Compare buying options");
      await after.tap("Compare buying options", {index: openers.length - 1}); // the card the chat was researching
      hub = after.hub;
      assert.match(hub, /Umbreon VMAX 215\/203 · Evolving Skies/, "the set name, not SWSH7");
      assert.match(hub, /Budget\$1,500\.00 · this chat/, "the typed budget survived the reload");
      assert.match(hub, /5 offers/, "the hub checked again instead of opening on 0 offers");
      assert.doesNotMatch(hub, /No offers yet/);
      nothingUnscripted(backend);
    } finally { after.close(); }
  } finally { page.close(); }
});

test("walkthrough 9: \"which one is the alt art?\" is answered from the cards shown, and an ungraded row says so", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Giratina V alt art Lost Origin PSA 10 under $800");
    assert.match(page.text, /Here are 5 source-backed options/);
    const before = sends(backend);
    await page.say("Which one is the alt art?");
    assert.equal(sends(backend), before, "answered on the page, not sent to the catalog");
    assert.match(page.text, /Pot’s card data doesn’t mark which of these is an alternate art: Giratina V 185\/196 and Giratina V 186\/196 are both listed as “Ultra Rare”\./);
    assert.doesNotMatch(page.text, /couldn’t find “Which one is the alt art\?”/);

    await page.tapIn("186/196 Ultra Rare", "Compare buying options");
    const hub = page.hub;
    assert.match(hub, /GradePSA 10/);
    assert.match(hub, /Budget\$800\.00 · this chat/);
    assert.match(hub, /\$784\.00Check the language, set, finish and edition · the seller’s text names no grade/, "the only row under budget is not a PSA 10 as far as its title says");
    assert.doesNotMatch(hub, /every USD listing to check is above your budget/, "one row to check is under budget");
    nothingUnscripted(backend);
  } finally { page.close(); }
});

test("walkthrough 7: a budget typed in one chat is that chat's alone; a new chat starts without it", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    await page.tap("New chat", {index: 0});
    await page.say("Umbreon VMAX Evolving Skies PSA 9");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options");
    assert.match(page.hub, /GradePSA 9/);
    assert.doesNotMatch(page.hub, /\$1,500\.00|this chat/, "the other chat's budget stays with it");
    nothingUnscripted(backend);
  } finally { page.close(); }
});

test("eBay US listings are rows of the hub, each with its buying option, not a summary line (Peng, 2026-12-09)", async () => {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers({ebay: true})});
  const page = openShopper(backend);
  try {
    await page.settle();
    await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options");
    const hub = page.hub;
    assert.doesNotMatch(page.text, /matched by title|See eBay listings/, "no summary in place of the listings, anywhere on the page");
    assert.match(hub, /6 offers/, "5 Shopify listings and the eBay listing whose title names the card and the grade");
    assert.match(hub, /Needs checking · 4/);
    // The PSA 9 under budget is to check, saying what its title proves, with its buying option on the row.
    assert.match(hub, /eBaySeller not reported\$1,450\.00The seller’s title names this card, set and number · check the photo for language, finish and editionBuy on eBay ↗/);
    // eBay's title matcher keeps only titles naming the asked grade (ebayPrintingMatch.cjs): an ungraded copy and a PSA 10 are not listed.
    assert.doesNotMatch(hub, /\$1,250\.00|\$2,900\.00/);
    assert.match(hub, /No exact match yet\. Check the listings below before buying\./, "a listing to check is under budget");
    // Each row opens to its eBay link.
    await page.tapIn("$1,450.00", /eBay offer/);
    const {text} = require("./helpers/journey/render.cjs");
    const buy = page.find(n => n.type === "a" && /^Buy on eBay/.test(text(n)));
    assert.deepEqual(buy.map(n => n.props.href), ["https://www.ebay.com/itm/100000000001"], "the row's buying option is the listing on eBay");
    assert.ok(backend.requests.every(r => !(r.route === "chat-send" || r.route?.startsWith("commerce/")) || !JSON.stringify(r.payload).includes("ebay.com/itm")),
      "eBay listings never reach the chat or the commerce service");
    nothingUnscripted(backend);
  } finally { page.close(); }
});

test("walkthrough 10: a limit typed in another currency is the chat's budget, kept with the chat across a reload", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under HK$12,000");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options");
    assert.match(page.hub, /BudgetHK\$12,000\.00 · this chat/, "not dropped as \"Not set\"");
    // Listings in US dollars are never compared with a Hong Kong dollar limit.
    assert.doesNotMatch(page.hub, /Over budget/);
    const sent = backend.requests.find(r => r.route === "chat-send");
    assert.ok(!/budget|minor|currency/.test(Object.keys(sent.payload).join()), "the page sends the words; the server reads the limit");
    const after = await page.reload();
    try {
      const openers = after.buttons("Compare buying options");
      await after.tap("Compare buying options", {index: openers.length - 1});
      assert.match(after.hub, /BudgetHK\$12,000\.00 · this chat/, "kept with the chat");
    } finally { after.close(); }
    nothingUnscripted(backend);
  } finally { page.close(); }
});

test("walkthrough 10 (W10-3): answers the page gives itself stay in the chat after a reload, and a grade changed that way is the chat's", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Giratina V alt art Lost Origin PSA 10 under $800");
    const before = sends(backend), actions = page.buttons("Set catalog target").length;
    assert.ok(actions > 0);
    await page.say("Which one is the alt art?");
    // The cards of the answer above keep their actions: the kept answer is not the latest catalog answer.
    assert.equal(page.buttons("Set catalog target").length, actions, "the shown cards keep their actions");
    await page.say("actually PSA 9");
    assert.equal(sends(backend), before, "neither goes to the catalog");
    assert.match(page.text, /Got it: PSA 9\./);
    assert.doesNotMatch(page.text, /Not saved to this chat/);

    const after = await page.reload();
    try {
      assert.match(after.text, /Which one is the alt art\?/, "the shopper's question came back");
      assert.match(after.text, /Giratina V 185\/196 and Giratina V 186\/196 are both listed as “Ultra Rare”/, "and Pot's answer with it");
      assert.match(after.text, /actually PSA 9[\s\S]*Got it: PSA 9\./);
      await after.tapIn("186/196 Ultra Rare", "Compare buying options");
      assert.match(after.hub, /GradePSA 9/, "the grade typed on its own is the chat's, after a reload too");
      assert.match(after.hub, /Budget\$800\.00 · this chat/);
      nothingUnscripted(backend);
    } finally { after.close(); }
  } finally { page.close(); }
});

test("a seller check stays open across a reload after a question Pot answers itself", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Umbreon VMAX alt art Evolving Skies PSA 9 under $1500");
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options");
    assert.match(page.hub, /5 offers/);
    await page.say("track this price for me");
    assert.match(page.text, /Pot can't track prices or send alerts yet/);
    const after = await page.reload();
    try {
      assert.match(after.text, /track this price for me[\s\S]*Pot can't track prices or send alerts yet/, "the answer is in the chat");
      // The answer kept in the chat does not end the seller check: the card comes back to check again.
      assert.match(after.text, /Umbreon VMAX · 215\/203 Check this card for current seller listings\. Check fresh listings/);
      const id = new URL(after.browser.url, "https://pot.journey").searchParams.get("conversation");
      const chat = await backend.chats.get(backend.owner, {id});
      assert.equal(chat.research_resume?.card_id, "en:SWSH7:215/203:holo", "the server still offers the check to resume");
      assert.equal(chat.research_resume?.grade_filter, "9");
      nothingUnscripted(backend);
    } finally { after.close(); }
  } finally { page.close(); }
});

test("a card looked up by its number keeps the grade and limit typed with it, for the chat", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Umbreon VMAX 215/203 PSA 9 under $1200");
    assert.match(page.text, /CURRENT PRINTING CHOICE/, "the page looked the card up itself");
    assert.equal(sends(backend), 0);
    await page.tapIn("215/203 Secret Rare · Alternate art", "Compare buying options");
    assert.match(page.hub, /GradePSA 9/);
    assert.match(page.hub, /Budget\$1,200\.00 · this chat/, "the limit typed with the lookup is the chat's");
    nothingUnscripted(backend);
  } finally { page.close(); }
});
