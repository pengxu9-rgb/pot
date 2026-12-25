"use strict";
// What a seller says about a card that is not an original one: "Proxy", "Replica", "Fan made", オリカ. Live 2026-12-25: the
// top offer for Umbreon VMAX 215/203 was "Graded PSA Style … Slab … Proxy" from "OP PROXIES TCG", $229 with a Store
// checkout button, for a card that sells for about $1,700. Only the seller's own words count, and Pot quotes them: it
// can't judge a card itself, and a listing that says nothing stays a listing to check.

const START = "(?<![\\p{L}\\p{N}])", END = "(?![\\p{L}\\p{N}])";
// "Custom case", "handmade stand": the thing beside the card, not the card.
const BESIDE = "(?!\\s+(?:[\\p{L}\\p{N}'’]+\\s+){0,2}(?:cases?|slabs?|labels?|frames?|holders?|stands?|displays?|sleeves?|box(?:es)?|toploaders?)" + END + ")";
const COPY = "pr[o0]x(?:y|ies)|replicas?|reproductions?|counterfeits?|fakes?|bootlegs?|knock[\\s-]?offs?|orica|aceo|fan[\\s-]?(?:made|art)|unofficial|inauthentic";
const WORDS = new RegExp(`${START}(?:${COPY}|(?:custom|hand|home)[\\s-]?made${BESIDE}|custom(?:i[sz]ed)?${BESIDE}\\s+(?:[\\p{L}\\p{N}'’]+\\s+){0,4}?cards?|(?:psa|bgs|cgc|beckett)[\\s-]+style|non[\\s-]?(?:authentic|genuine|official|original)|not\\s+(?:an?\\s+)?(?:authentic|genuine|official|real\\s+cards?))${END}|オリカ|プロキシ|レプリカ|自作|非公式|偽物|贋作|コピー品|假卡|高仿|仿制|仿製|[盗盜]版`, "giu");
// "Not a proxy", "no fakes or proxies", "anti-counterfeit label". Only right before the word: "No Grade, Proxy" and "Proxy
// Free Shipping" are proxies. Such a listing is no surer for saying so: it keeps the line below.
const DENIED = new RegExp(`(?:${START}(?:not|no|non|never|zero|anti|without|isn['’]?t|ain['’]?t)(?:\\s+(?:an?|any|the))?[\\s-]+(?:(?:${COPY})\\s*(?:,|/|&|\\+|or${END}|and${END}|nor${END})\\s*(?:(?:no|not|an?|any)\\s+)*){0,3}|(?:不是|非|无|無|絕非|绝非)\\s*)$`, "iu");
const DENIED_AFTER = /^\s*(?:では|じゃ)(?:ない|ありません|ございません)|^\s*(?:なし|無し|以外)/u;
const PLAIN = new RegExp(`^(?:${COPY})$`, "iu");
const SHOP = new RegExp(`${START}(?:pr[o0]x(?:y|ies)|replicas?|fakes?|orica|custom\\s+cards?)${END}|オリカ|プロキシ|レプリカ`, "iu");
const text = value => typeof value === "string" ? value.normalize("NFKC") : "";

// {word, where: "title" | "shop"} when the seller says so, else null.
function soldAsCopy(offer) {
  const title = text(offer?.title);
  const said = [...title.matchAll(WORDS)].filter(match => !DENIED.test(title.slice(0, match.index)) && !DENIED_AFTER.test(title.slice(match.index + match[0].length))).map(match => match[0]);
  // The plainest word of several: "Proxy" says more than "PSA Style".
  if (said.length) return {word: said.find(word => PLAIN.test(word)) || said[0], where: "title"};
  const shop = text(offer?.seller?.display_name), named = SHOP.exec(shop);
  return named && !DENIED.test(shop.slice(0, named.index)) ? {word: shop.trim(), where: "shop"} : null;
}
const copyLine = said => said.where === "title" ? `The seller’s title says “${said.word}”: not an original card` : `Sold by “${said.word}”: probably not an original card`;

// A word that is sometimes said of real cards too ("reprint" of the official 25th set, "metal card", "altered"), or a copy
// the title denies: the listing stays where it is, and says to look.
// likelyMatch.cjs reads offerEvidence.cjs, which reads this file: required when used.
const wordingDoubt = offer => !soldAsCopy(offer) && require("./likelyMatch.cjs").wordingCautions(offer?.title).includes("not an original card")
  ? "The title has a word sellers use for copies · check it’s an original card" : "";

module.exports = {soldAsCopy, copyLine, wordingDoubt};
