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
    assert.match(hub, /\$1,899\.00Check the language, set, finish and edition · the seller’s text names no gradeStore checkout ↗Over budget/);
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

// The order the chat lists the printings in, by the words beside each card.
function cardOrder(text, labels) {
  const at = labels.map(label => text.indexOf(label));
  assert.ok(at.every(i => i >= 0), "every printing is listed: " + labels.filter((_, i) => at[i] < 0).join(", "));
  return at;
}

test("walkthroughs 3–5: Mew ex SAR 151 — rarity codes, SAR first, product-page rows, a far-below ask, a gold eBay title and certificate lines", async () => {
  const backend = createBackend({catalog: scenes.catalog(), offers: scenes.offers({ebay: true})});
  const page = openShopper(backend);
  try {
    await page.settle();
    await page.say("Japanese Mew ex SAR 151 PSA 10");
    // Walkthroughs 3–4: the SAR the shopper named comes first, and every 151 rarity shows the Japanese code it carries.
    const [sar, rr, sr, ur] = cardOrder(page.text, ["205/165 SAR · Special Art Rare", "151/165 RR · Double Rare", "195/165 SR · Super Rare", "208/165 UR · gold"]);
    assert.ok(sar < rr && sar < sr && sar < ur, "the SAR is the first card");
    assert.doesNotMatch(page.text, /Ultra Rare|Mega Hyper Rare/, "no English tier names a Japanese 151 card");

    await page.tapIn("205/165 SAR", "Compare buying options");
    const hub = page.hub;
    // Walkthrough 3: SNKRDUNK's product page names the set and number; the row says so, and asks for the rest.
    assert.match(hub, /¥150,000 itemSet and number match SNKRDUNK’s product page · check the language, finish and edition/);
    assert.doesNotMatch(hub, /Check the language, set, number, finish and edition/);
    // Walkthrough 4: the $40 "PSA10 Mew ex SAR" is marked far below the other asks, and listed after them.
    assert.match(hub, /\$40\.00Check the set, number, finish and editionFar below the other 4 USD asks · check it’s genuine and the same card/);
    assert.ok(hub.indexOf("$40.00") > hub.indexOf("$359.00"), "the far-below ask is not the first USD price");
    assert.doesNotMatch(hub, /Cheapest exact match \$40/);
    // Walkthrough 4: eBay titles are read, but "Hyper Rare … 205/165" is the gold 208/165 and is never a row.
    assert.match(hub, /\$325\.00The seller’s title names this card, set and number/);
    assert.doesNotMatch(hub, /\$200\.00/, "the gold card's title is refused by its rarity");

    // Walkthrough 5: a slab copy with photos may show its certificate there; an ungraded copy never points at a slab.
    await page.tap(/seller 70000001/);
    assert.match(page.text, /GradePSA 10 · seller claim\s*PSA certificateNot in the seller’s text · it may be on the slab in the photos/);
    await page.tap("All offers");
    await page.tap(/^Other printings and grades/);
    assert.match(page.hub, /¥98,000 itemSeller grade claim differs from the requested PSA grade/, "the ungraded copy is set aside in a PSA 10 search");
    await page.tap(/seller 70000003/);
    assert.match(page.text, /GradeUngraded\s*PSA certificateNot in the seller’s text(?! · it may)/);
    nothingUnscripted(backend);
  } finally { page.close(); }
});

test("walkthrough 6: Pikachu ex SV8 — bare rarity codes read as codes, SAR first, and a hub whose filters hide every offer says so", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Japanese Pikachu ex SAR Super Electric Breaker PSA 10");
    const [sar, rr, sr, ur] = cardOrder(page.text, ["132/106 SAR · Special Art Rare", "033/106 RR · Double Rare", "120/106 SR · Super Rare", "136/106 UR · gold"]);
    assert.ok(sar < rr && sar < sr && sar < ur, "the SAR is the first card");

    await page.tapIn("132/106 SAR", "Compare buying options");
    assert.match(page.hub, /3 offers/);
    await page.tap(/^Grades/);
    await page.tap("Clear all");
    assert.match(page.hub, /Your filters hide all 3 offers\./);
    assert.doesNotMatch(page.hub, /No offers yet/);
    await page.tap("Show all platforms and grades");
    assert.match(page.hub, /3 offers/);
    assert.match(page.hub, /Needs checking · 2/);
    nothingUnscripted(backend);
  } finally { page.close(); }
});

test("walkthrough 8: when every listing to check is over the chat's limit, the headline says so", async () => {
  const {backend, page} = shop();
  try {
    await page.settle();
    await page.say("Umbreon V Evolving Skies 189/203 PSA 9 under $300");
    await page.tapIn("189/203", "Compare buying options");
    const hub = page.hub;
    assert.match(hub, /Budget\$300\.00 · this chat/);
    assert.match(hub, /No exact match yet, and every USD listing to check is above your budget of \$300\.00\. Check the listings below before buying\./);
    assert.equal(hub.match(/Over budget/g)?.length, 2);
    nothingUnscripted(backend);
  } finally { page.close(); }
});
