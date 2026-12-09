"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {quoteOptionText} = require("../src/lib/pokemon/quoteOptionText.cjs");

// Live walkthrough (2026-12-09): the order review read "condition: trading_card_single_psa10 · size: 1枚".
test("Buy&Ship option codes read as words in the review; unknown ones keep their value", () => {
  assert.equal(quoteOptionText({condition: "trading_card_single_psa10", size: "1枚"}), "Condition: PSA 10, single card · Quantity: 1 card");
  assert.equal(quoteOptionText({condition: "trading_card_single_psa9.5"}), "Condition: PSA 9.5, single card");
  assert.equal(quoteOptionText({condition: "trading_card_single_raw", size: "3枚"}), "Condition: Ungraded, single card · Quantity: 3 cards");
  assert.equal(quoteOptionText({box_type: "sealed_case"}), "Box type: sealed case");
  assert.equal(quoteOptionText({}), "");assert.equal(quoteOptionText(null), "");assert.equal(quoteOptionText(["x"]), "");
});

test("the review and the option chooser use the readable text, and the Quote ID label never breaks", () => {
  const fs = require("node:fs"), path = require("node:path");
  const review = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/live/BnsReview.tsx"), "utf8");
  assert.doesNotMatch(review, /map\(\(\[k,v(alue)?\]\)=>`\$\{k\}: \$\{v(alue)?\}`\)/);
  assert.equal((review.match(/quoteOptionText\(/g) || []).length, 2);
  const css = fs.readFileSync(path.resolve(__dirname, "../src/components/creator/pokemon/shopper/ShopperOrders.module.css"), "utf8");
  assert.match(css, /\.review dt,\.saved dt \{[^}]*white-space:nowrap/);
});
