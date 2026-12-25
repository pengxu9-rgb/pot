'use strict';

const { LISTINGS_PER_SEARCH } = require('./ebaySearchConfig.cjs');
const { gradeChoices } = require('./shopperOfferFilters.cjs');
const { soldAsCopy } = require('./originalCard.cjs');

const languageNames = { ja: 'Japanese', en: 'English' };
const psaGrades = new Set(gradeChoices.filter(id => id.startsWith('PSA:')).map(id => id.slice(4)));

function validInventoryFilters(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === 5 && typeof value.language === 'string' && Object.hasOwn(languageNames, value.language) &&
    value.grader === 'PSA' && psaGrades.has(value.grade) && value.currency === 'USD' &&
    Number.isSafeInteger(value.maxPriceExclusiveMinor) && value.maxPriceExclusiveMinor >= 1 &&
    value.maxPriceExclusiveMinor <= 100_000_000_000;
}

// Browse caps each result set at 10,000 and requires offsets aligned to its page size.
const resultWindow = 10_000;
function validPageOffset(offset, pageSize = LISTINGS_PER_SEARCH) {
  return Number.isInteger(offset) && offset >= 0 && offset + pageSize <= resultWindow && offset % pageSize === 0;
}

function inventoryPage(offset, count, total, pageSize = LISTINGS_PER_SEARCH) {
  const next = offset + pageSize;
  let pageStatus = 'unknown';
  if (Number.isSafeInteger(total) && total >= 0 && (!count || offset + count <= total)) {
    if (!validPageOffset(next, pageSize) && (total > next || total >= resultWindow)) pageStatus = 'limit';
    else if (offset + count >= total) pageStatus = 'end';
    else if (count === pageSize) pageStatus = 'more';
  }
  return {offset, nextOffset: pageStatus === 'more' ? next : null, pageStatus};
}

// Browse price ranges are inclusive. The fresh item detail is checked independently in integer cents.
function providerPriceFilter(exclusiveMinor) {
  const cents = exclusiveMinor - 1;
  return `price:[..${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}],priceCurrency:USD`;
}

function hasSellerClaims(item, filters) {
  const seen = new Set();
  function read(label, raw) {
    if (typeof label !== 'string') return false;
    const key = label.trim().toLowerCase();
    if (!['language', 'professional grader', 'grade'].includes(key)) return true;
    if (typeof raw !== 'string') return false;
    const value = raw.trim();
    if (key === 'language' && value.toLowerCase() !== languageNames[filters.language].toLowerCase()) return false;
    if (key === 'professional grader' && !/^(?:psa|professional sports authenticator(?: \(psa\))?)$/i.test(value)) return false;
    if (key === 'grade') {
      // Browse uses numeric condition descriptors. Some explicit aspects spell out PSA's grade-10 designation.
      const gemMintTen = /^(?:10(?:\.0)?\s*[-–]?\s*gem[ -]?(?:mint|mt)|gem[ -]?(?:mint|mt)\s*[-–]?\s*10(?:\.0)?)$/i.test(value);
      const reportsGrade = /^(?:10|[1-9])(?:\.[05])?$/.test(value) && Number(value) === Number(filters.grade);
      if (!reportsGrade && !(filters.grade === '10' && gemMintTen)) return false;
    }
    seen.add(key);
    return true;
  }
  if (item.localizedAspects.length > 100 || !item.localizedAspects.every(a => read(a?.name, a?.value))) return false;
  const descriptors = item.conditionDescriptors ?? [];
  if (!Array.isArray(descriptors) || descriptors.length > 100) return false;
  for (const descriptor of descriptors) {
    if (typeof descriptor?.name !== 'string') return false;
    // An optional certification number can use additionalInfo instead of values.
    if (!['grade', 'professional grader', 'language'].includes(descriptor.name.trim().toLowerCase())) continue;
    if (!Array.isArray(descriptor.values) || !descriptor.values.length || descriptor.values.length > 100 ||
        !descriptor.values.every(value => read(descriptor.name, value?.content))) return false;
  }
  return seen.size === 3;
}

// Seller titles can contradict the structured fields. They never provide a missing facet.
function conflictingTitle(rawTitle, filters) {
  const title = rawTitle.normalize('NFKC');
  const wrongItem = /\b(?:raw|ungraded|replica|proxy card|custom slab|counterfeit|lot|bundle|fake|digital card|pick your|grade ready|graded? potential)\b/i;
  const digitalOnly = /\b(?:digital(?:[ -]+(?:download|file|code))?|download)[ -]+only\b/i;
  const noCard = /\b(?:slab[ -]+(?:case|holder)[ -]+only|no[ -]+(?:physical[ -]+)?cards?[ -]+included|cards?[ -]+not[ -]+included)\b/i;
  const fanProxy = /\bfan[ -]+made[ -]+(?:proxy|proxies)\b/i;
  const formerGrade = /\b(?:former(?:ly)?|previously)\s+(?:graded\s+(?:by\s+)?)?PSA|\bex[-‐‑–—]PSA|^ex\s+PSA/i;
  const otherGrader = /\b(?:BGS|CGC|ARS|PGC|SGC)(?![a-z])/i;
  const disclaimed = /\b(?:not|non)[ -]*(?:PSA|Japanese|English|graded)/i;
  const emptySlab = /\b(?:empty|cracked)\s*(?:out|slab|case|holder)|out of (?:the )?slab|未鑑定|ケース割/i;
  if ([wrongItem, digitalOnly, noCard, fanProxy, formerGrade, otherGrader, disclaimed, emptySlab].some(pattern => pattern.test(title)) || soldAsCopy({title})) return true;
  for (const mention of title.matchAll(/\bPSA\s*[-:]?\s*(?:graded\s*)?(?:(?:gem[ -]?(?:mt|mint)|mint|nm(?:[ -]?mt)?)\s*)?((?:10|[1-9])(?:\.[05])?)(?![\d.])/gi)) {
    if (Number(mention[1]) !== Number(filters.grade) || /^\s*(?:[?+]|candidate\b|potential\b|contender\b|ready\b)/i.test(title.slice(mention.index + mention[0].length))) return true;
  }
  if (/\b(?:French|German|Korean|Italian|Portuguese|Spanish|Chinese)\b|中文|韓国語/i.test(title)) return true;
  return filters.language === 'en' ? /\b(?:Japanese|JPN)\b|日本語|日文|日版/i.test(title)
    : /\b(?:English|ENG)\b|英語|英文|英版/i.test(title);
}

function matchesInventory(item, priceMinor, filters) {
  if (priceMinor >= filters.maxPriceExclusiveMinor || Object.keys(item.price).some(k => k.startsWith('convertedFrom'))) return false;
  if (item.conditionId !== undefined && item.conditionId !== '2750') return false;
  if (item.condition !== undefined && (typeof item.condition !== 'string' || item.condition.trim().toLowerCase() !== 'graded')) return false;
  const stock = item.estimatedAvailabilities;
  if (!Array.isArray(stock) || !stock.length || stock.length > 10 || !stock.every(s =>
    ['IN_STOCK', 'LIMITED_STOCK'].includes(s?.estimatedAvailabilityStatus) &&
    (s.estimatedAvailableQuantity === undefined || Number.isSafeInteger(s.estimatedAvailableQuantity) && s.estimatedAvailableQuantity > 0))) return false;
  return hasSellerClaims(item, filters) && !conflictingTitle(item.title, filters);
}

module.exports = { languageNames, validInventoryFilters, validPageOffset, inventoryPage, providerPriceFilter, conflictingTitle, matchesInventory };
