'use strict';
const {languageNames, validInventoryFilters, conflictingTitle} = require('./ebayInventoryFilters.cjs');
const {TTL, publicUrl, variantId, productId, merchantId, gradeClaim, claimsFromTitle, nonCardMerchandise} = require('./shopifyCatalog.cjs');
const {singleTitleSpecies}=require('./shopperCatalogPrinting.cjs');
const {readCatalog, logRefused, logSkipped} = require('./shopifyCatalogServer.cjs');
const {wordingCautions} = require('./likelyMatch.cjs');
const {soldAsCopy} = require('./originalCard.cjs');
const limit = 20;
const disqualifyingCautions = new Set(['more than one card or a choice of cards','not the card itself','not an original card']);
const merchandise = /\b(?:pair|duo|trio|accessor(?:y|ies)|case|holder|display stand|sleeves?|packs?|collection box|plush|repacks?|booster|video\s?game|cartridge|pre[- ]?order|(?:replacement|replica|reproduction|custom) (?:slab )?label|grading service|set of \d+)\b|セット|オリパ|スリーブ|ケース/iu;
const multipleUnits = /\b(?:two|three|four|five|six|seven|eight|nine|ten|multiple|several|[2-9]|[1-9]\d+)[ -]+(?:cards?|copies|slabs?)\b|[×✕]\s*(?:[2-9]|[1-9]\d+)|(?:[2-9]|[1-9]\d+)\s*[×✕]|(?:[2-9]|[1-9]\d+|[两兩二三四五六七八九十])\s*[枚张張]/iu;

// The listing's own photos: a product with none of its own shows the catalog's picture of the card.
const photos = variant => [...new Set((Array.isArray(variant.media) ? variant.media : []).filter(item => item?.type === 'image' && publicUrl(item.url, {image:true})).map(item => item.url))].slice(0, 4);

function invalid(code, reason) {
  throw Object.assign(new Error(code), {code}, reason ? {reason} : {});
}

function text(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
}

// A broad result has no catalog anchor. Keep merchant claims and unit price in
// this open view only. Buying always starts with a separately confirmed printing.
// As in a card search (shopifyCatalog.cjs): one malformed product is left out and counted, not a refusal of every
// store's rows; a catalog that reports an error, or whose every product is malformed, is refused, never "no results"
// (review 2026-12-11).
function gradedOffers(catalog, filters, now, onSkip) {
  const products = catalog?.products;
  if (!Array.isArray(products)) invalid('invalid_commerce_response', catalog?.ucp?.status === 'error' ? 'catalog_error' : 'products_missing');
  if (!products.length && catalog?.ucp?.status === 'error') invalid('invalid_commerce_response', 'catalog_error');
  if (products.length > limit) invalid('invalid_commerce_response', 'products_over_limit');
  const offers = [], seen = new Set(), skipped = {};
  let checkedVariants = 0, readable = 0;
  for (const product of products) {
    const reason = !product || typeof product !== 'object' || Array.isArray(product) ? 'product_shape' : !productId(product.id) ? 'product_id' :
      !Array.isArray(product.variants) ? 'variants_shape' : product.variants.length > 250 ? 'variants_over_limit' : null;
    if (reason) {skipped[reason] = (skipped[reason] || 0) + 1; continue;}
    readable++;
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
          soldAsCopy({title: combined, seller: {display_name: seller.name}}) || wordingCautions(combined).some(reason=>disqualifyingCautions.has(reason)) || conflictingTitle(combined, filters) ||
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
      offers.push({variantId:variant.id, title, seller:seller.name, url:variant.url, priceMinor:price.amount, printingHint:lookup, photoUrls:photos(variant)});
    }
  }
  const reasons = Object.keys(skipped);
  if (reasons.length && !readable) invalid('invalid_commerce_response', reasons[0]);
  if (reasons.length && typeof onSkip === 'function') onSkip({...skipped});
  return {source:'shopify', filters, checkedProducts:products.length, checkedVariants,
    observedAt:new Date(now).toISOString(), expiresAt:new Date(now + TTL).toISOString(), offers:offers.slice(0, 30)};
}

async function queryGraded(payload, {signal, fetchImpl, clock=Date.now} = {}) {
  if (!payload || Object.keys(payload).sort().join() !== 'platforms,shopify_graded_search' ||
      !Array.isArray(payload.platforms) || payload.platforms.length !== 1 || payload.platforms[0] !== 'shopify' ||
      !validInventoryFilters(payload.shopify_graded_search)) invalid('invalid_commerce_request');
  const filters = payload.shopify_graded_search;
  const query = ['Pokémon', languageNames[filters.language], 'PSA', filters.grade, 'graded single card'].join(' ');
  // Logged as the card search's reads are: the check that refused, or how many products were left out, as fixed words.
  const started = clock(), tool = 'search_catalog_graded';
  try {
    const catalog = await readCatalog({query, pagination:{limit}}, {signal, fetchImpl, clock});
    let skipped = null;
    const value = gradedOffers(catalog, filters, clock(), counts => {skipped = counts;});
    if (skipped) logSkipped(tool, skipped, started, clock);
    return value;
  } catch (error) {logRefused(tool, error, started, clock); throw error;}
}

module.exports = {queryGraded};
