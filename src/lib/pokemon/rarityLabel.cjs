"use strict";
// How a card's rarity is shown. A Japanese Scarlet & Violet card shows the Japanese code it carries ("SR · Super Rare"),
// read from the one rarity table (rarityTiers.cjs): the provider's English tier names are wrong for some of those cards.
// The stored value is not changed, and other sets and languages show it as before.
const {japaneseCode, codeLabel} = require("./rarityTiers.cjs");

// Walkthrough 7 (2026-12-09): the Umbreon VMAX alternate art (Evolving Skies 215/203) read "Secret Rare" with printing
// "Holo", the same words as any secret rare, so nothing said it was the alt art the shopper asked for. The card data
// has no alt-art field. In the English Sword & Shield sets a VMAX secret rare is either the rainbow (variant
// holo_rainbow) or the alternate art (variant holo): Umbreon 215, Rayquaza 218, Sylveon 212, Glaceon 209, Leafeon 205,
// Mew 269 and Gengar 271 all read that way. Only that combination is named; a V alternate art cannot be told from
// its full art in this data, so it is not named.
function isAltArt(card) {
  const language = card?.language || String(card?.card_id || "").split(":")[0];
  return language === "en" && /^SWSH\d/i.test(String(card?.set_code || "")) && card?.variant === "holo" &&
    typeof card?.rarity === "string" && card.rarity.trim().toLowerCase() === "secret rare" &&
    typeof card?.name === "string" && /\sVMAX$/u.test(card.name.trim());
}

function rarityLabel(card) {
  const raw = typeof card?.rarity === "string" ? card.rarity.trim() : "";
  if (!raw || raw === "None") return "Rarity unreported";
  const language = card.language || String(card.card_id || "").split(":")[0];
  if (language === "ja" && /^SV\d/i.test(String(card.set_code || ""))) {
    const label = codeLabel(japaneseCode(raw));
    if (label) return label;
  }
  if (isAltArt(card)) return raw + " · Alternate art";
  return raw;
}

module.exports = {rarityLabel, isAltArt};
