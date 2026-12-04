"use strict";

const { inviteOffersRequestMode } = require("./ebayInviteAccess.cjs");

const { listingPhotoUrl } = require("./listingEvidence.cjs");
const { LISTINGS_PER_SEARCH, searchPageSize } = require("./ebaySearchConfig.cjs");
const { validInventoryFilters, validPageOffset } = require("./ebayInventoryFilters.cjs");

const samples = [
  { title: "Pokémon TCG Pikachu 025/165 Scarlet & Violet 151", priceMinor: 595,
    url: "https://www.ebay.com/itm/100000000001", condition: "Near Mint" },
  { title: "Pokémon TCG Pikachu 025/165 Scarlet & Violet 151 Reverse Holo", priceMinor: 450,
    url: "https://www.ebay.com/itm/100000000002", condition: "Lightly Played" },
];
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};
const reply = (status, value) => new Response(JSON.stringify(value), { status, headers });
const error = (status, code) => reply(status, { error: code });

async function readQuery(request, pageSize) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 1024) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!input || Array.isArray(input) || Object.keys(input).some(key => !["query", "filters", "offset"].includes(key)) || typeof input.query !== "string") return null;
    if (/[\x00-\x1f\x7f]/u.test(input.query)) return null;
    const query = input.query.trim();
    if (query.length < 2 || query.length > 120 || input.filters !== undefined && !validInventoryFilters(input.filters) ||
        input.offset !== undefined && ((!input.filters && pageSize === LISTINGS_PER_SEARCH) || !validPageOffset(input.offset, pageSize))) return null;
    return {query, filters: input.filters, offset: input.offset};
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function syntheticOffers(query) {
  const tokens = query.toLowerCase().match(/[a-z0-9]+/g) || [];
  return samples.filter(row => tokens.length && tokens.every(token =>
    token === "card" || token === "cards" || row.title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().includes(token)));
}

function createInviteOffersHandler({ env = process.env, now = Date.now, search } = {}) {
  return async function handle(request) {
    const mode = inviteOffersRequestMode(request, env, now());
    if (!mode || (mode === "live" && !search)) return error(403, "ebay_invite_offers_unavailable");
    const pageSize = env.POT_EBAY_SEARCH_ENABLED === "true" ? searchPageSize(env) : LISTINGS_PER_SEARCH;
    if (pageSize === null) return error(503, "ebay_invite_offers_unavailable");
    const input = await readQuery(request, pageSize);
    if (!input || (env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED === "true" && env.POT_SHOPPER_CANDIDATE_MARKET_READS !== "true" && !input.filters)) return error(400, "ebay_invite_offers_invalid_query");
    if (request.signal.aborted) return error(503, "ebay_invite_offers_unavailable");
    const {query, filters, offset} = input;
    if (mode === "synthetic") {
      if (filters) return error(503, "ebay_invite_offers_unavailable");
      return reply(200, { mode, offers: syntheticOffers(query), observedAt: new Date(now()).toISOString() });
    }
    try {
      const paged = Boolean(filters) || pageSize < LISTINGS_PER_SEARCH;
      const result = await search(query, { signal: request.signal, principal: request.headers.get("x-pot-beta-principal"), ...(filters ? {filters} : {}), ...(paged ? {offset:offset ?? 0} : {}) });
      if (request.signal.aborted || inviteOffersRequestMode(request, env, now()) !== "live")
        return error(503, "ebay_invite_offers_unavailable");
      let coverage;
      if (paged) {
        const checked = result.coverage?.checkedListings;
        const page = result.coverage;
        if (!page || page.offset !== (offset ?? 0) || !["more","end","limit","unknown"].includes(page.pageStatus) ||
            (page.pageStatus === "more" ? !validPageOffset(page.nextOffset, pageSize) || page.nextOffset !== page.offset + pageSize :
              page.nextOffset !== null)) return error(503, "ebay_invite_offers_unavailable");
        if (result.coverage?.source !== "ebay_us" || result.coverage.maxListings !== pageSize ||
            result.coverage.exhaustive !== false || !Number.isInteger(checked) || checked < 0 || checked > pageSize ||
            !Array.isArray(result.offers) || result.offers.length > checked || filters && !result.offers.every(offer =>
              offer.language === filters.language && offer.grader === filters.grader && offer.grade === filters.grade &&
              offer.currency === "USD" && Number.isSafeInteger(offer.priceMinor) && offer.priceMinor > 0 &&
              offer.priceMinor < filters.maxPriceExclusiveMinor)) return error(503, "ebay_invite_offers_unavailable");
        coverage = {source: "ebay_us", checkedListings: checked, maxListings: pageSize, exhaustive: false,
          offset: page.offset, nextOffset: page.nextOffset, pageStatus: page.pageStatus};
      }
      const offers = result.offers.map(({ title, priceMinor, itemUrl, condition, language, grader, grade, currency, photoUrls }) => ({
        title, priceMinor, url: itemUrl, ...(condition ? { condition } : {}), ...(filters ? {language, grader, grade, currency} : {}),
        ...((filters || env.POT_EBAY_SEARCH_ENABLED === "true") && /^[A-Za-z0-9._:-]{3,128}$/.test(env.EBAY_PHOTO_DISPLAY_APPROVAL || "") &&
            Array.isArray(photoUrls) && photoUrls.length > 0 && photoUrls.length <= 8 &&
            photoUrls.every(url => listingPhotoUrl(url, "ebay_us")) ? {photoUrls} : {}),
      }));
      const observedAt = result.offers[0]?.observedAt || new Date(now()).toISOString();
      return reply(200, { mode, offers, observedAt, ...(filters ? {filters} : {}), ...(coverage ? {coverage} : {}) });
    } catch (failure) {
      if (failure?.code === "ebay_invite_offers_invalid_query")
        return error(400, "ebay_invite_offers_invalid_query");
      if (failure?.code === "beta_usage_limit" || failure?.code === "ebay_upstream_usage_limit") {
        const retry = Number.isInteger(failure.retryAfter) ? Math.max(1, failure.retryAfter) : 60;
        return new Response(JSON.stringify({ error: failure.code }), {
          status: 429, headers: { ...headers, "Retry-After": String(retry) },
        });
      }
      return error(503, "ebay_invite_offers_unavailable");
    }
  };
}

module.exports = { createInviteOffersHandler };
