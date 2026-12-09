"use strict";
// How a card's rarity is shown. For Japanese Scarlet & Violet sets the card-data provider names rarities with English
// tiers, and some are wrong for the Japanese card: walkthrough 4 (2026-12-09) showed Mew ex 195/165 (a Japanese SR) as
// "Ultra Rare" and the gold 208/165 (UR) as "Mega Hyper Rare", a Mega-era name. Those cards show the Japanese code the
// card carries instead. The stored value is not changed, and other sets and languages show it as before.
// Some sets already store the bare code: walkthrough 6 (2026-12-09) showed Super Electric Breaker (SV8) as "SAR", "SR"
// and "RR" beside 151's "SAR · Special Art Rare", and a "SAR" search did not put its SAR first. Codes read the same.
const SV_JA = [
  [/^(?:special (?:illustration|art) rare|sar)$/, "SAR · Special Art Rare"],
  [/^(?:(?:illustration|art) rare|ar)$/, "AR · Art Rare"],
  [/^(?:ultra rare|sr)$/, "SR · Super Rare"],
  [/^(?:(?:mega )?hyper rare|ur)$/, "UR · gold"],
  [/^(?:double rare|rr)$/, "RR · Double Rare"],
];

function rarityLabel(card) {
  const raw = typeof card?.rarity === "string" ? card.rarity.trim() : "";
  if (!raw || raw === "None") return "Rarity unreported";
  const language = card.language || String(card.card_id || "").split(":")[0];
  if (language === "ja" && /^SV\d/i.test(String(card.set_code || ""))) {
    const hit = SV_JA.find(([pattern]) => pattern.test(raw.toLowerCase()));
    if (hit) return hit[1];
  }
  return raw;
}

module.exports = {rarityLabel};
