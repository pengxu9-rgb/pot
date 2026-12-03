"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {renderToStaticMarkup} = require("react-dom/server");
const mount = require("./helpers/shopifyBuyingUiHarness.cjs");

test("each graded eBay offer labels its price and links its photo disclosure to its own listing", () => {
  const intent = {language:"ja", grader:"PSA", grade:"10", currency:"USD", priceMinor:30000, comparison:"lt", priceBasis:"item_ask"};
  const offers = [
    {title:"Pikachu 236/190", priceMinor:18470, url:"https://www.ebay.com/itm/123456789012"},
    {title:"Mew 347/190", priceMinor:22900, url:"https://www.ebay.com/itm/987654321098",
      photoUrls:["https://i.ebayimg.com/images/g/example/s-l1600.jpg"]},
  ];
  const turn = {status:"done", question:"Japanese PSA 10 under $300", intent, offset:0,
    result:{offers, observedAt:"2026-12-01T00:00:00Z", checked:2, nextOffset:null, pageStatus:"end"}};
  const view = mount("GradedListingSearch.tsx", {turn,needsContext:false}, {}, {exportName:"GradedListingTurn"});
  try {
    const rows = view.find(node => node.type === "li");
    assert.equal(rows.length, 2);
    rows.forEach((row,i) => {
      const html = renderToStaticMarkup(row), price = i ? "$229.00" : "$184.70";
      assert.ok(html.includes('<strong>'+price+'</strong><small>eBay US</small>'));
      assert.ok(html.includes('href="'+offers[i].url+'" target="_blank" rel="noopener noreferrer">'+offers[i].title+'</a>'));
      assert.ok(html.includes('<summary>eBay listing photos</summary><a href="'+offers[i].url+
        '" target="_blank" rel="noopener noreferrer">View photos on eBay ↗</a>'));
      assert.equal(html.includes(offers[1-i].url),false);
      assert.doesNotMatch(html,/<img\b/);
    });
  } finally { view.dispose(); }
});
