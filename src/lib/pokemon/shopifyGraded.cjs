'use strict';
const {languageNames, validInventoryFilters, conflictingTitle} = require('./ebayInventoryFilters.cjs');
const {TTL, publicUrl, variantId, productId, merchantId, gradeClaim, claimsFromTitle, nonCardMerchandise} = require('./shopifyCatalog.cjs');
const {singleTitleSpecies}=require('./shopperCatalogPrinting.cjs');
const {readCatalog} = require('./shopifyCatalogServer.cjs');
const {wordingCautions} = require('./likelyMatch.cjs');
const limit = 20;
const disqualifyingCautions = new Set(['more than one card or a choice of cards','not the card itself','not an original card']);
const merchandise = /\b(?:pair|duo|trio|accessor(?:y|ies)|case|holder|display stand|sleeves?|packs?|collection box|plush|repacks?|booster|video\s?game|cartridge|pre[- ]?order|(?:replacement|replica|reproduction|custom) (?:slab )?label|grading service|set of \d+)\b|セット|オリパ|スリーブ|ケース/iu;
const multipleUnits = /\b(?:two|three|four|five|six|seven|eight|nine|ten|multiple|several|[2-9]|[1-9]\d+)[ -]+(?:cards?|copies|slabs?)\b|[×✕]\s*(?:[2-9]|[1-9]\d+)|(?:[2-9]|[1-9]\d+)\s*[×✕]|(?:[2-9]|[1-9]\d+|[两兩二三四五六七八九十])\s*[枚张張]/iu;

function invalid(code) {
  throw Object.assign(new Error(code), {code});
}

function text(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
}

// A broad result has no catalog anchor. Keep merchant claims and unit price in
// this open view only. Buying always starts with a separately confirmed printing.
function gradedOffers(catalog, filters, now) {
  const products = catalog?.products;
  if (!Array.isArray(products) || products.length > limit) invalid('invalid_commerce_response');
  const offers = [], seen = new Set();
  let checkedVariants = 0;
  for (const product of products) {
    if (!productId(product?.id) || !Array.isArray(product.variants) || product.variants.length > 250)
      invalid('invalid_commerce_response');
    for (const variant of product.variants) {
      checkedVariants++;
      const {title, price, seller} = variant || {};
      if (!variantId(variant?.id) || !text(title, 1000) || !text(product.title, 1000) ||
          !merchantId(seller?.id) || !text(seller.name, 160) || variant.availability?.available !== true ||
          variant.requires?.components === true || variant.requires?.selling_plan === true ||
          !Number.isSafeInteger(price?.amount) || price.amount <= 0 || price.amount >= filters.maxPriceExclusiveMinor ||
          price.currency !== 'USD' || !publicUrl(variant.url) || !publicUrl(seller.url, {root:true})) continue;
      const shopHost = new URL(seller.url).hostname.replace(/^www\./, '');
      if (new URL(variant.url).hostname.replace(/^www\./, '') !== shopHost) continue;
      const normalized = title.normalize('NFKC');
      const combined = (product.title + ' ' + normalized).normalize('NFKC');
      if (nonCardMerchandise(combined) || merchandise.test(combined) || multipleUnits.test(combined) ||
          wordingCautions(combined).some(reason=>disqualifyingCautions.has(reason)) || conflictingTitle(combined, filters) ||
          !/(?:\bpok[eé]mon\b|ポケモンカード|ポケカ)/iu.test(normalized)) continue;
      const grade = gradeClaim(normalized), claims = claimsFromTitle(normalized);
      if (grade.company !== 'PSA' || grade.value !== filters.grade || claims.language !== filters.language) continue;
      // A number or an explicit single-card designation keeps generic merchandise
      // and graded games out. Multiple distinct coordinates cannot identify one card.
      const numbers = [...new Set(normalized.match(/\b[A-Z]?\d{1,4}[A-Z]?\/[A-Z]?\d{1,4}[A-Z]?\b/gi) || [])];
      if (numbers.length > 1 || (!claims.collector_number && !/\bsingle (?:trading )?card\b/i.test(normalized))) continue;
      if (seen.has(variant.id)) continue;
      seen.add(variant.id);
      const species=singleTitleSpecies(normalized);
      const printedNumber=claims.collector_number && (numbers[0] || claims.collector_number);
      const coordinates=[species?.[1],claims.set_code,printedNumber].filter(Boolean);
      const lookup = (claims.set_code || species ? coordinates.join(' ') : '') ||
        normalized.replace(/\b(?:PSA\s*(?:10|[1-9])(?:\.5)?|Japanese|English|JPN|ENG|graded|single|trading|card|pok[eé]mon|gem mint)\b/giu, ' ').replace(/\s+/g,' ').trim().slice(0,150);
      if (!/[\p{L}\p{N}]/u.test(lookup)) continue;
      offers.push({variantId:variant.id, title, seller:seller.name, url:variant.url, priceMinor:price.amount, printingHint:lookup});
    }
  }
  return {source:'shopify', filters, checkedProducts:products.length, checkedVariants,
    observedAt:new Date(now).toISOString(), expiresAt:new Date(now + TTL).toISOString(), offers:offers.slice(0, 30)};
}

async function queryGraded(payload, {signal, fetchImpl, clock=Date.now} = {}) {
  if (!payload || Object.keys(payload).sort().join() !== 'platforms,shopify_graded_search' ||
      !Array.isArray(payload.platforms) || payload.platforms.length !== 1 || payload.platforms[0] !== 'shopify' ||
      !validInventoryFilters(payload.shopify_graded_search)) invalid('invalid_commerce_request');
  const filters = payload.shopify_graded_search;
  const query = ['Pokémon', languageNames[filters.language], 'PSA', filters.grade, 'graded single card'].join(' ');
  const catalog = await readCatalog({query, pagination:{limit}}, {signal, fetchImpl, clock});
  return gradedOffers(catalog, filters, clock());
}

module.exports = {queryGraded};
