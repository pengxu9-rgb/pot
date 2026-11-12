"use strict";

const { inviteOffersRequestMode } = require("./ebayInviteAccess.cjs");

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

async function readQuery(request) {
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
    if (!input || Array.isArray(input) || Object.keys(input).join() !== "query" || typeof input.query !== "string") return null;
    if (/[\x00-\x1f\x7f]/u.test(input.query)) return null;
    const query = input.query.trim();
    return query.length >= 2 && query.length <= 120 ? query : null;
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
    const query = await readQuery(request);
    if (!query) return error(400, "ebay_invite_offers_invalid_query");
    if (request.signal.aborted) return error(503, "ebay_invite_offers_unavailable");
    if (mode === "synthetic") {
      return reply(200, { mode, offers: syntheticOffers(query), observedAt: new Date(now()).toISOString() });
    }
    try {
      const result = await search(query, { signal: request.signal, principal: request.headers.get("x-pot-beta-principal") });
      if (request.signal.aborted || inviteOffersRequestMode(request, env, now()) !== "live")
        return error(503, "ebay_invite_offers_unavailable");
      const offers = result.offers.map(({ title, priceMinor, itemUrl, condition }) => ({
        title, priceMinor, url: itemUrl, ...(condition ? { condition } : {}),
      }));
      const observedAt = result.offers[0]?.observedAt || new Date(now()).toISOString();
      return reply(200, { mode, offers, observedAt });
    } catch (failure) {
      if (failure?.code === "ebay_invite_offers_invalid_query")
        return error(400, "ebay_invite_offers_invalid_query");
      if (failure?.code === "beta_usage_limit") {
        const retry = Number.isInteger(failure.retryAfter) ? Math.max(1, failure.retryAfter) : 60;
        return new Response(JSON.stringify({ error: "beta_usage_limit" }), {
          status: 429, headers: { ...headers, "Retry-After": String(retry) },
        });
      }
      return error(503, "ebay_invite_offers_unavailable");
    }
  };
}

module.exports = { createInviteOffersHandler };
