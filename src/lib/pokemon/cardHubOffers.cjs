"use strict";
// One offer list per card for its page: every shop's offers together, in US dollars, cheapest first, with the best one
// named and the ones that don't belong set aside with their reason (product decision, 2026-12-25).
// Pure and display-only: it never decides that an offer may be ordered; the
// quote and order paths keep their own checks.
const {comparisonQuality, comparisonAssessment, titleNamesOtherMirror, BALL} = require("./comparisonQuality.cjs");
const {sellerView} = require("./sellerEvidence.cjs");
const {snkrdunkReferenceEstimate} = require("./shopperOfferFilters.cjs");
const {money} = require("./mobileAgent.cjs");
const {bnsSandboxListingAllowed} = require("./bnsChatState.cjs");
const {sourceReadAllowed} = require("./sourceReadiness.cjs");
const {FAR_BELOW, FAR_MINIMUM_ASKS} = require("./priceExplanation.cjs");
const {rowLine, rowDetails, platformLabel} = require("./offerRowText.cjs");
const {wordingDoubt} = require("./originalCard.cjs");
const {wordingCautions, GRADING_WORDS} = require("./likelyMatch.cjs");
const {usdMinor} = require("./usdRates.cjs");
const {printingSearch, matchesPrinting} = require("./ebayPrintingMatch.cjs");

const FORWARDED = ["snkrdunk", "mercari"];

function ago(iso, clock) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "Check time not reported";
  const minutes = Math.max(0, Math.floor((clock - at) / 60000));
  if (minutes < 1) return "Checked just now";
  if (minutes < 60) return `Checked ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Checked ${hours} h ago`;
  return `Checked ${Math.floor(hours / 24)} days ago`;
}

// Whether the hub offers Buy&Ship's exact price for this offer. It reads the offer and the session, never whether a
// request is running. Live walkthrough (2026-12-08): the route was gated on "nothing in flight", so pressing Get exact
// price flipped the offer to the listing link with its bare item price and the "getting" step never showed. The
// buttons disable themselves while busy, and the quote request keeps its own checks.
function hubQuotable(offer, {sandboxReview, ready, research, cardId, clock, certificateResult}) {
  return !!(sandboxReview && ready === true && cardId && sourceReadAllowed(research, offer?.source) &&
    bnsSandboxListingAllowed(offer, cardId, clock, certificateResult));
}

// Whether the hub shows a listing Buy&Ship may quote: what the "choose where to ship" notice waits for. A row the hub
// sets aside (another grade, say) is offered no quote, so it doesn't count (review of set-aside rows, 2026-12-10).
function hubHasQuotableOffer(offers, {research, cardId, clock, certificateResults = {}, requestedPsaGrade = ""}) {
  return !!cardId && (offers || []).some(offer => sourceReadAllowed(research, offer?.source) &&
    bnsSandboxListingAllowed(offer, cardId, clock, certificateResults[offer.offer_id]) &&
    ["available", "review"].includes(comparisonAssessment(offer, cardId, clock, certificateResults[offer.offer_id], requestedPsaGrade).section));
}

// Why a SNKRDUNK or Mercari offer has no Buy&Ship route, or null where it has one (or is not forwarded at all).
// Live walkthrough (2026-12-08): an offer that needs checking said only "More forwarders are on the way".
function unquotedReason(row) {
  if (!row || !FORWARDED.includes(row.offer?.source) || row.quotable) return null;
  if (row.section === "sold") return "This listing is sold, so there is no price to get.";
  if (row.fresh?.stale) return "No exact price for this one yet: its price and availability were checked too long ago. Check prices again first.";
  if (row.reasons?.includes("not_original")) return "No exact price for this one: by the seller’s own words it isn’t an original card.";
  if (row.section === "excluded") return "No exact price for this one: it isn’t the printing or grade you asked for.";
  if (row.section === "review")
    return `No exact price for this one yet: Pot asks Buy&Ship only about listings it can match to your card, and this one needs a check (${row.match?.text || "Needs a check before buying"}). Check the listing yourself, or open an exact match.`;
  return "Buy&Ship can’t be asked about this listing right now. Check prices again to try once more.";
}

function priceOf(offer) {
  return Number.isSafeInteger(offer?.price_minor) && typeof offer?.currency === "string" ? offer.price_minor : null;
}

function row(entry, options) {
  const {offer, section, reasons, labels} = entry;
  const {clock, quotable = () => false, budget = null} = options;
  const minor = priceOf(offer);
  const fee = snkrdunkReferenceEstimate(offer, true);
  const freshUntil = Date.parse(offer?.fresh_until || "");
  const seller = sellerView(offer);
  const names = !!options.target && matchesPrinting(options.target, offer.title);
  const match = section === "excluded" && entry.reasons[0] === "grade_mismatch" && options.asked && gradeName(offer.grade) ?
    {tone: "other", text: `${gradeName(offer.grade)} copy; you’re looking at ${options.asked === "Ungraded" ? "ungraded ones" : options.asked}`, said: ["grade_mismatch"]} :
    rowLine(entry, {requestedPsaGrade: options.requestedPsaGrade, names});
  const slab = offer.grade?.kind === "slab", unclearGrade = !gradeName(offer.grade) && speaksOfGrade(offer);
  const usd = minor === null ? null : usdMinor(fee ? fee.estimatedMinor : minor, fee ? fee.currency : offer.currency, options.rates);
  return {
    id: offer.offer_id,
    offer,
    section,
    platform: platformLabel(offer.source),
    seller: seller.label,
    // Whose ask it is: one shop's three listings are one opinion of the price. A shop is its web address: the search names
    // it by name and the card's own check by number (re-check 2026-12-25).
    sellerKey: offer.source === "shopify" && host(offer.url) || (seller.reported ? seller.identityKey || offer.source + "|" + seller.label : offer.offer_id),
    price: minor === null ? null : {minor, currency: offer.currency, label: money(minor, offer.currency)},
    estimate: fee ? {minor: fee.estimatedMinor, currency: fee.currency, label: money(fee.estimatedMinor, fee.currency),
      note: `Includes SNKRDUNK’s 3.5% fee (${money(fee.feeMinor, fee.currency)}); delivery is priced in the quote`,
      // What the shopper pays SNKRDUNK when they buy on the site themselves.
      siteNote: `About ${money(fee.estimatedMinor, fee.currency)} with SNKRDUNK’s 3.5% fee (${money(fee.feeMinor, fee.currency)}), as in the list`} : null,
    // The line (offerRowText.cjs), the assessment's reason codes and labels, and the labels the line doesn't say.
    match,
    reasons,
    labels,
    details: rowDetails(entry, match),
    // What to look at first in one that belongs here: never the best offer while there is something (judgePrices adds to it).
    doubt: section === "available" || section === "review" ? wordingDoubt(offer) || (section === "review" && unnamedPrinting(offer, options.cardId, options.card)) ||
      titleDoubt(offer, options.card, slab) || (unclearGrade && "The title speaks of grading · look at the photo for the grade") || (reasons.includes("stock_unknown") ? "The shop doesn’t say whether it’s still for sale" : "") : "",
    // Whether a forwarder can be asked for its exact price right now: never for one set aside or sold.
    quotable: (section === "available" || section === "review") && !!quotable(offer),
    fresh: {label: ago(offer.observed_at, clock), stale: Number.isFinite(freshUntil) && freshUntil <= clock},
    // The price every offer is compared by, SNKRDUNK's with its fee: what the shopper would pay before delivery.
    usd: usd && {...usd, label: (usd.about ? "about " : "") + dollars(usd.minor, usd.about)},
    grade: gradeName(offer.grade),
    unclearGrade,
    // Whether the listing names this very printing, by the card's number and set: only then is it ever called the best.
    sure: section === "available" || (section === "review" && namesPrinting(offer, match, names)),
    // In the limit's own currency where the shop asks in it, or else in dollars at the page's rates.
    overBudget: !!(budget && minor !== null && (budget.currency === offer.currency ? (fee ? fee.estimatedMinor : minor) > budget.minor :
      usd && shown(usd) > (usdMinor(budget.minor, budget.currency, options.rates)?.minor ?? Infinity))),
  };
}

// Converted prices are close, not exact: no cents. A limit is held against the price as the row shows it.
const shown = usd => usd.about ? Math.round(usd.minor / 100) * 100 : usd.minor;
const dollars = (minor, about) => "$" + (about ? Math.max(minor > 0 ? 1 : 0, Math.round(minor / 100)).toLocaleString("en-US") : (minor / 100).toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2}));

// The seller's grade in a few words; "" when the listing names none.
function gradeName(grade) {
  if (grade?.kind === "slab" && grade.company && grade.value) return `${grade.company} ${grade.value}`;
  return grade?.kind === "raw" ? "Ungraded" : "";
}

function sortKey(r) {
  return r.estimate ? r.estimate.minor : r.price ? r.price.minor : Number.MAX_SAFE_INTEGER;
}

// By US dollars. A price Pot has no rate for can't be compared: it comes last.
function byPrice(a, b) {
  return (a.usd ? a.usd.minor : Number.MAX_SAFE_INTEGER) - (b.usd ? b.usd.minor : Number.MAX_SAFE_INTEGER) || sortKey(a) - sortKey(b) || String(a.id).localeCompare(String(b.id));
}

// A printing whose set and number another, cheaper one shares: only a listing that says which one it is can be the best
// offer. A "Pikachu 025/165" at $45 isn't the Master Ball mirror that sells for $1,600 (review 2026-12-25).
// Its words are read here as sellers write them ("1st Ed", "Rev Holo", "RH", "Monster Ball"), and one the title denies
// ("Not 1st Edition", "Non-Reverse") names another printing (re-check 2026-12-25).
const SPECIAL = [["1st_edition", "1st Edition", "\\b(?:1\\s?st|first)[\\s-]*ed(?:ition|n)?\\b|\\b1ed\\b|初版"], ["shadowless", "Shadowless", "\\bshadowless\\b|\\bno[\\s-]shadow\\b"],
  ["masterball", "the Master Ball mirror", BALL.reverse_masterball], ["pokeball", "the Poké Ball mirror", BALL.reverse_pokeball],
  ["cosmos", "the cosmos holo", "\\bcosmos?\\b|コスモス"], ["reverse", "the reverse holo", "\\brev(?:erse)?\\b|\\brh\\b|\\bmirror\\b|リバース|ミラー"]];
const DENIED = /(?:(?:\b(?:not|isn['’]?t|never|no|non|without|except|excluding)\b|非|不是)[\s-]*(?:(?:an?|the)\s+)?|\bnot\s[^.,;:|()[\]]{1,24}?\s(?:or|nor)\s+(?:(?:an?|the)\s+)?)$/iu, DENIED_AFTER = /^\s*(?:ではない|じゃない|ではありません|なし|無し|以外)/u;
function unnamedPrinting(offer, cardId, card) {
  const finish = String(cardId || "").split(":")[3] || "", special = SPECIAL.find(([word]) => finish.includes(word));
  if (!special) return "";
  const title = String(offer.title || "").normalize("NFKC"), said = [...title.matchAll(new RegExp(special[2], "giu"))];
  if (said.some(hit => DENIED.test(title.slice(0, hit.index)) || DENIED_AFTER.test(title.slice(hit.index + hit[0].length)))) return `The seller’s title says it isn’t ${special[1]}`;
  if (!said.length) return `The seller’s title doesn’t say it’s ${special[1]} · look at the photo`;
  // "1st Edition or Unlimited", "Reverse Holo or Holo": one of them is sold, or either.
  if (/\bor\s+(?:non[\s-]*)?(?:holo|normal|regular|rev(?:erse)?|unlimited|1st)\b/iu.test(title) || finish.includes("1st_edition") && /\bunlimited\b/iu.test(title)) return "The seller’s title names more than one version · look at the photo";
  // A plain reverse holo isn't one of the ball mirrors, which share its number too. A card that is itself a ball says so.
  return finish === "reverse" && !/ball|ボール/iu.test(card?.name || "") && titleNamesOtherMirror(offer.title, "normal") ? "The seller’s title names a Poké Ball or Master Ball mirror" : "";
}

// What else in a title keeps a listing from being the best offer: several cards for one price, something that isn't the
// card, damage on a copy nobody graded. "No creases or scratches" and 傷なし name none, and a free sticker beside the card isn't
// the card (last look 2026-12-25: such copies lost the best offer for damage their title denies). Only the words denied go:
// "no creases, bent corner" is still a damaged one, and "no major creases" still has some.
const HARM = "(?:creas(?:es?|ing)|scratch(?:es)?|scuffs?|stains?|dents?|bends?|tears?|rips?|whitening|wrinkles?|damages?|ink\\s+marks?)", HARM_JA = "(?:傷|キズ|折れ|凹み|へこみ|ダメージ|破れ|汚れ|スレ|白かけ)";
const UNHARMED = new RegExp(`\\b(?:no|without|zero)\\s+${HARM}(?:\\s*(?:\\b(?:or|nor|and)\\b|&|/)\\s*(?:no\\s+)?${HARM})*\\b|\\b(?:not|un|non)[\\s-]*(?:damaged|creased|bent|scratched)\\b|無傷|(?<!目立つ|目立った|大きな)${HARM_JA}(?:[・、や]?${HARM_JA})*\\s*(?:なし|無し|ナシ|(?:は|も)?ありません)`, "giu");
// Things sold under a card's name that likelyMatch.cjs doesn't list.
const NO_CARD = /\b(?:deposit|raffle|(?:break|razz)\s+spot|play\s?mat|key\s?(?:chain|ring))s?\b|プレイマット|キーホルダー/iu;
const GIFT = /(?:\bw\/|\bwith\b|\bplus\b|\+|&)\s*(?:a\s+)?(?:free|bonus)\s+(?:display\s+case|sticker|sleeve|poster)s?\b|\bdisplay\s+case\s+(?:is\s+)?included\b/giu;
function titleDoubt(offer, card, slab) {
  const title = String(offer.title || "").normalize("NFKC").replace(UNHARMED, " ").replace(GIFT, " "), said = wordingCautions(title, card?.name);
  return said.includes("more than one card or a choice of cards") ? "The title speaks of several cards or a choice · read the listing first" :
    said.includes("not the card itself") || NO_CARD.test(title) ? "The title may not mean the card itself · read the listing first" :
    said.includes("damage mentioned") && !slab ? "The title mentions damage · read the listing first" : "";
}

// A title that speaks of a grade Pot can't read ("PSA-9", "SGC 10", "PSA 7 No Reserve"): no copy to call ungraded. One that only
// hopes for a grade ("Raw, PSA ready", 鑑定推奨) or calls the card pristine is ungraded.
const HOPES = /\b(?:(?:not|non|un|never)[\s-]*(?:been\s+)?graded|(?:(?:psa|bgs|cgc|sgc)[\s-]*)?(?:(?:10|9)[\s-]*)?(?:ready(?!\s+to)|worthy|candidate|contender|potential)|pristine(?![\s-]*10))\b|鑑定(?:推奨|向け|用|候補|前)/giu;
const speaksOfGrade = offer => offer.grade?.kind !== "raw" && !/^ungraded/iu.test(offer.seller_condition || "") &&
  (/^graded/iu.test(offer.seller_condition || "") || GRADING_WORDS.test(String(offer.title || "").normalize("NFKC").replace(HOPES, " ")));
function host(url) { try { return "shop|" + new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }

// A price too low to be true. Walkthrough 4 (2026-12-09): a Shopify "PSA10 Mew ex SAR" at $40, against every other ask at
// $172 or more, was listed first and became the Watchlist's price: it may be a fake, a deposit, a different card or a typo.
//  - Where Pot knows what the card sells for in this copy's own grade, that decides alone: half of it or less is set
//    aside, and a fair ask stays however much the others ask.
//  - Or else the other sellers' asks for that grade are counted, each seller by the lowest: it is set aside where at least
//    FAR_MINIMUM_ASKS ask twice as much or more, and more of them than ask about the same. With fewer it stays in the
//    list, never as the best offer, unless another seller asks about the same. (Counted, not averaged: two dear sellers
//    set three fair copies aside, re-check 2026-12-25.)
//  - Copies at a small part of what others ask keep a warning even where they are many: fakes come in numbers. So do those at
//    a quarter of it, where as many sellers ask that much more as ask about the same.
//  - A shop never speaks for its own price: one that listed the same cheap copy twice had the best offer (last look 2026-12-25).
// Every currency counts together: two shops asked $47 for an Umbreon that SNKRDUNK's sellers asked ¥80,000 for (live
// 2026-12-25). A yen ask is held to yen ones, though: prices in Japan are often well under those abroad.
// eBay listings matched by title alone never mark a checked listing (pot#116 review), only one that needs a check too.
const inGrade = (r, asked) => r.grade === asked || (asked === "Ungraded" && !r.grade); // few sellers write "ungraded"
const CHECK = "check it’s genuine and the same card";
const TWICE = 1 / FAR_BELOW, FOUR = 2 * TWICE, TINY = 8, ALIKE = 1.5;
const DEAR = 10000, WORTH = 2000; // a fake asks a tenth or less of a card worth $100 and more; a $1 card at $5 is nobody's fake
function judgePrices(rows, sold) {
  const kind = r => r.grade || (r.unclearGrade ? "unclear" : "Ungraded"), byTitle = r => r.offer.ebay_title_match === true, yen = r => r.offer.currency === "JPY";
  let live = rows.filter(r => r.usd && (r.section === "available" || r.section === "review"));
  const beside = r => live.filter(o => o !== r && kind(o) === kind(r)), near = r => yen(r) ? beside(r).filter(yen) : beside(r);
  const asks = others => { const lowest = new Map(); for (const o of others) lowest.set(o.sellerKey, Math.min(o.usd.minor, lowest.get(o.sellerKey) ?? Infinity)); return [...lowest.values()]; };
  // How many other sellers ask about the same as r (or less), and how many `times` as much or more, at least `least`. eBay's
  // title matches can speak for a price; against one Pot could check better only where `titles` says so.
  const weigh = (r, others, times, titles = false, least = 0) => ({same: asks(others.filter(o => o.sellerKey !== r.sellerKey)).filter(ask => ask < r.usd.minor * times).length,
    dear: asks(others.filter(o => titles || byTitle(r) || !byTitle(o))).filter(ask => ask >= r.usd.minor * times && ask >= least).length});
  const words = (r, {same, dear}, others) => (same ? dear === 1 ? "another ask" : dear + " other asks" : dear === 1 ? "the other ask" : `the other ${dear} asks`) + (yen(r) && others.every(yen) ? " in yen" : "");
  const setAside = marks => { for (const [r, text] of marks) r.farBelow = {text}; live = live.filter(r => !r.farBelow); };
  const known = r => sold?.[kind(r)] > 0 ? sold[kind(r)] : 0, low = [];
  const far = r => { const found = weigh(r, near(r), TWICE); return found.dear >= FAR_MINIMUM_ASKS && found.dear > found.same ? found : null; };
  setAside(live.filter(r => r.usd.minor <= 0).map(r => [r, "Its price says $0, which can’t be right"]));
  setAside(live.filter(r => known(r) && r.usd.minor <= known(r) * FAR_BELOW).flatMap(r => {
    const copies = `what ${r.grade && r.grade !== "Ungraded" ? r.grade : "ungraded"} copies sell for (${dollars(known(r), known(r) % 100 === 0)})`;
    // Sold prices are American ones. Where other sellers in Japan ask about the same the copy stays, with the difference said.
    const agree = yen(r) && weigh(r, near(r), ALIKE).same >= FAR_MINIMUM_ASKS && !far(r);
    if (agree) low.push([r, `Far below ${copies}, though others ask about the same in yen · ${CHECK}`]);
    return agree ? [] : [[r, `Far below ${copies} · ${CHECK}`]];
  }));
  setAside(live.filter(r => !known(r) && far(r)).map(r => [r, `Far below ${words(r, far(r), near(r))} · ${CHECK}`]));
  // Those set aside say nothing about the price of the rest (re-check 2026-12-25: two asks of $47 made $400 the best offer
  // beside two of $1,000).
  for (const r of live) if (!known(r)) {
    const titles = r.section === "review", here = near(r), all = beside(r), few = weigh(r, here, TWICE, titles), any = weigh(r, all, FOUR, titles), many = weigh(r, all, FOUR, titles, WORTH), tiny = weigh(r, all, TINY, titles, DEAR);
    const found = !few.same && few.dear > 1 ? [few, here] : !any.same && any.dear ? [any, all] : many.dear > 1 && many.dear > many.same ? [many, all] : tiny.dear > 1 || tiny.dear && tiny.dear >= tiny.same ? [tiny, all] : null;
    if (found) low.push([r, `Much cheaper than ${words(r, ...found)} · ${CHECK}`]);
  }
  for (const [r, text] of low) { r.low = true; r.doubt = r.doubt || text; }
}

function namesPrinting(offer, match, names) {
  if (offer.ebay_title_match === true) return offer.ebay_title_names !== "number";
  if (names || match.text.startsWith("Set and number match")) return true;
  const missing = offer.identity_evidence?.missing_fields;
  return Array.isArray(missing) && !missing.includes("set_code") && !missing.includes("collector_number");
}

// options.ungraded: the shopper wants copies nobody graded (a PSA grade is options.requestedPsaGrade).
// options.sold: the middle price it sold for by grade ({"PSA 10": 170000, Ungraded: 90000}), in US cents, where there are enough sales.
function cardHubOffers(offers, options = {}) {
  const {cardId, clock = Date.now(), certificateResults = {}, requestedPsaGrade = "", ungraded = false, sold = null} = options;
  const wanted = ungraded ? "" : requestedPsaGrade, asked = ungraded ? "Ungraded" : wanted && `PSA ${wanted}`, target = options.card ? printingSearch(options.card) : null;
  // Every offer Pot knows says what is too cheap, also those the shopper's filters hide: with two shops unticked, a $40
  // copy was the best offer (re-check 2026-12-25). Only the ones asked for are listed.
  const listed = Array.isArray(offers) ? offers : [], here = new Set(listed.map(o => o?.offer_id)), beside = (Array.isArray(options.known) ? options.known : []).filter(o => o && !here.has(o.offer_id));
  const quality = comparisonQuality([...listed, ...beside], cardId, clock, certificateResults, wanted);
  const judged = quality.rows.map(entry => ungraded && entry.offer.grade?.kind === "slab" && (entry.section === "available" || entry.section === "review") ?
    {...entry, section: "excluded", reasons: ["grade_mismatch"], labels: [""]} : entry).map(entry => row(entry, {...options, clock, asked, target, requestedPsaGrade: wanted}));
  judgePrices(judged, sold);
  const rows = judged.filter(r => here.has(r.id));
  const of = (...sections) => rows.filter(r => sections.includes(r.section)).sort((a, b) => !!a.farBelow - !!b.farBelow || byPrice(a, b));
  const exact = of("available"), check = of("review"), other = of("excluded", "sold");
  const list = [...exact, ...check].filter(r => !r.farBelow).sort(byPrice), aside = [...[...exact, ...check].filter(r => r.farBelow), ...other];
  const sound = list.filter(r => r.usd && !r.doubt && r.sure), named = asked ? sound.filter(r => inGrade(r, asked)) : sound;
  const pick = named[0] || (asked ? sound.find(r => !r.grade) : null) || null;
  // Cheaper ones with something to check first: the page says so beside its pick.
  const unsure = pick ? list.filter(r => r.usd && r.usd.minor < pick.usd.minor && (r.doubt || !r.sure) && (!asked || inGrade(r, asked))).length : 0;
  return {exact, check, other, list, aside, asked: asked || "", best: pick && {row: pick, named: !asked || named[0] === pick, unsure}, converted: list.some(r => r.usd?.about), total: rows.length};
}

// Every way to buy one offer, the best one first, for a shopper in `country`. A new way (another forwarder, ordering
// inside Japan, paying in Pot) is one more entry here; a set-aside or sold listing gets none but its own page.
const FORWARDER = {name: "Buy&Ship", countries: ["HK", "US"]};
const forwards = country => FORWARDER.countries.includes(country);
function buyRoutes(r, {storeCheckout = false, country = ""} = {}) {
  // The button names what the shop itself charges, in its own currency.
  const source = r.offer.source, url = /^https:\/\//.test(r.offer.url || "") ? r.offer.url : null, price = r.price?.label || "", routes = [];
  const see = label => url && {kind: "link", label, note: `It opens on ${r.platform} in a new tab; this page stays open.`};
  if (r.section === "excluded" || r.section === "sold" || r.farBelow) return [see(`See it on ${r.platform}`)].filter(Boolean);
  const abroad = FORWARDED.includes(source) && country !== "JP";
  if (r.quotable && forwards(country)) routes.push({kind: "forwarder", label: `${FORWARDER.name} buys it for me`, note: `${FORWARDER.name} buys it on ${r.platform} and sends it to you. You see the exact price before you pay.`});
  const checkout = storeCheckout && source === "shopify" && r.offer.shopify_catalog?.checkout_url;
  if (checkout) routes.push({kind: "store", label: `Buy for ${price}`, note: "You pay on the shop’s own checkout. It opens in a new tab; this page stays open."});
  else if (url && abroad) routes.push({...see(`See it on ${r.platform}`), note: source === "mercari" ? "Mercari sells inside Japan only." : `You pay on ${r.platform}, with your own account. It opens in a new tab; this page stays open.`});
  else if (url) routes.push({kind: "link", label: price ? `Buy for ${price}` : `Buy on ${r.platform}`,
    note: `You pay on ${source === "shopify" ? "the shop’s own site" : r.platform}. It opens in a new tab; this page stays open.`});
  return routes;
}

module.exports = {cardHubOffers, platformLabel, buyRoutes, forwards, hubQuotable, unquotedReason, hubHasQuotableOffer};
