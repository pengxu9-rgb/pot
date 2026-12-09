"use strict";
// Buy&Ship names a listing's options with its own codes ("condition: trading_card_single_psa10 · size: 1枚").
// Shown as they are, they read as machine output in the order review (live walkthrough 2026-12-09). Known codes get
// words; anything else keeps its value with underscores spaced out, so nothing the provider said is hidden.
const KEYS = {condition: "Condition", size: "Quantity", grade: "Grade", language: "Language"};

function optionValue(value) {
  const v = String(value ?? "").normalize("NFKC").trim();
  const psa = /^trading_card_single_psa(10|[1-9](?:\.5)?)$/i.exec(v);
  if (psa) return `PSA ${psa[1]}, single card`;
  if (/^trading_card_single_(?:raw|ungraded|normal)$/i.test(v)) return "Ungraded, single card";
  const count = /^(\d{1,3})\s*枚$/.exec(v);
  if (count) return `${count[1]} ${count[1] === "1" ? "card" : "cards"}`;
  return v.replace(/_/g, " ");
}

function optionKey(key) {
  const k = String(key ?? "").trim();
  if (KEYS[k.toLowerCase()]) return KEYS[k.toLowerCase()];
  const spaced = k.replace(/_/g, " ");
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : spaced;
}

function quoteOptionText(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) return "";
  return Object.entries(options).map(([k, v]) => `${optionKey(k)}: ${optionValue(v)}`).join(" · ");
}

module.exports = {quoteOptionText, optionValue};
