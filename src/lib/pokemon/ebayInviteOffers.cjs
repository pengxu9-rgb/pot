'use strict';

const { listingPhotoUrl } = require('./listingEvidence.cjs');
const { identityHash, identityKeyId } = require('./ebayDeletion.cjs');
const { requireGate } = require('./ebayDeletionStore.cjs');
const { createRuntimeDeletionLedger } = require('./ebayDeletionRuntime.cjs');
const { boundedJSON, createGoogleObjectBackend } = require('./googleObjectBackend.cjs');
const { parseLegacyOwnerHold } = require('./legacyOwnerHold.cjs');
const { PROJECT, SERVICE, STATE_BUCKET } = require('./betaScope.cjs');
const { approvedOAuth, regularEbaySearchPolicy, callsPerPage, LISTINGS_PER_SEARCH, PROVIDER_CALLS_PER_SEARCH, QUEUE_BUCKET } = require('./ebaySearchConfig.cjs');

const { languageNames, validInventoryFilters, validPageOffset, inventoryPage, providerPriceFilter, matchesInventory } = require('./ebayInventoryFilters.cjs');

const api = 'https://api.ebay.com';
const marketplace = 'EBAY_US';
const singleCardCategory = '183454';
const cardGame = 'Pokémon TCG';
// Detail calls run a few at a time: ten in a row would take most of the time allowed for one search.
const detailConcurrency = 5;
const maxPreviewBudget = 4 * PROVIDER_CALLS_PER_SEARCH;
const maxWindowMs = 90 * 60_000;
const maxOperationMs = 18_000;
const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;
const itemIdPattern = /^v1\|([0-9]{8,20})\|0$/;
const listingUrlPattern = /^https:\/\/(?:www\.)?ebay\.com\/itm\/(?:[A-Za-z0-9_-]+\/)?([0-9]{8,20})(?:\?[^#\\\s]*)?$/;
const generationPattern = /^[1-9][0-9]{0,31}$/;
const disabled = 'ebay_invite_offers_disabled';
const invalidQuery = 'ebay_invite_offers_invalid_query';
const unavailable = 'ebay_invite_offers_unavailable';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const boundedText = (value, max) => typeof value === 'string' && value.length > 0 &&
  value.length <= max && value === value.trim() && !controlCharacters.test(value);
// The deletion ledger as the search found it at its lookup, against the ledger when the search began. Every eBay
// deletion notice the receiver accepts raises the ledger's epoch, about one a minute (1,561 on 2026-12-09/10), so an
// exact match withheld ~4% of searches whose ~2.4 s eBay reads overlapped one (walkthrough 6 2026-12-09 08:35:42,
// step 4 live check 2026-12-10 08:05:47). The lookup is one consistent read that already includes such a deletion, so a
// larger epoch is fine; the same restore (key, store, restore epoch, open mode) is required, as the ledger itself
// requires (ebayFirestoreDeletion.cjs), and an unchanged epoch must be the same control write.
const sameKeys = (left, right) => Object.keys(left).length === Object.keys(right).length && Object.keys(right).every(key => key in left);
const restoreFields = ['identityKeyId', 'storeBinding', 'restoreEpoch', 'mode'];
const sameRestoreSince = (now, before) => record(now) && record(before) && sameKeys(now, before) &&
  restoreFields.every(key => key in before && now[key] === before[key]) && now.mode === 'open' &&
  Number.isSafeInteger(now.epoch) && Number.isSafeInteger(before.epoch) &&
  (now.epoch > before.epoch || now.epoch === before.epoch && now.controlUpdateTime === before.controlUpdateTime);
// A guard refusal names which check refused, for the search's diagnostic line; the caller still sees only "unavailable".
const refuse = reason => { throw Object.assign(new Error(unavailable), { code: unavailable, reason }); };

function liveConfiguration(env, startedAt) {
  const until = Date.parse(env.POT_EBAY_INVITE_OFFERS_READ_UNTIL);
  const canonical = Number.isFinite(until) ? new Date(until).toISOString() : '';
  const budget = env.POT_EBAY_INVITE_OFFERS_REQUEST_BUDGET;
  if (env.POT_EBAY_SEARCH_ENABLED === 'true' || env.POT_EBAY_INVITE_OFFERS_ENABLED !== 'true' || !approvedOAuth(env) ||
      !Number.isFinite(until) || ![canonical, canonical.replace('.000Z', 'Z')].includes(env.POT_EBAY_INVITE_OFFERS_READ_UNTIL) ||
      until <= startedAt || until - startedAt > maxWindowMs || !/^[1-9][0-9]?$/.test(budget || '') ||
      Number(budget) < PROVIDER_CALLS_PER_SEARCH || Number(budget) > maxPreviewBudget) return null;
  return { until, budget: Number(budget) };
}

function createEbayInviteDeletionGuard({ queue, ledger, hashKey, restoreEpoch }) {
  const keyId = identityKeyId(hashKey);
  async function readGate(deadline) {
    const gate = await requireGate(queue, ['open'], deadline, hashKey);
    if (typeof gate.generation !== 'string' || !generationPattern.test(gate.generation)) fail(unavailable);
    return gate;
  }
  async function begin(deadline, signal) {
    signal?.throwIfAborted();
    const proof = await ledger.healthProof({ deadline });
    if (proof.mode !== 'open' || proof.identityKeyId !== keyId || proof.restoreEpoch !== restoreEpoch) fail(unavailable);
    signal?.throwIfAborted();
    const gate = await readGate(deadline);
    return { proof, generation: gate.generation };
  }
  async function suppressed(before, sellers, deadline, signal) {
    signal?.throwIfAborted();
    const byHash = new Map(sellers.map(seller => [identityHash(seller, hashKey, 'userId'), seller]));
    const queries = [...byHash.keys()].map(hash => ({ kind: 'userId', hash }));
    const view = await ledger.lookup(queries, { deadline });
    if (!sameRestoreSince(view.proof, before.proof)) refuse('deletion_restore_changed');
    if (!Array.isArray(view.deleted) || view.deleted.some(entry => entry?.kind !== 'userId' || !byHash.has(entry.hash))) refuse('deletion_lookup_invalid');
    signal?.throwIfAborted();
    if ((await readGate(deadline)).generation !== before.generation) refuse('deletion_gate_changed');
    signal?.throwIfAborted();
    // Nothing may change between the lookup and the answer: that window is the lookup's own few reads.
    // Only a control change is named as one; a Firestore timeout or outage keeps its own reason.
    try { await ledger.assertControl(view.proof, { deadline }); }
    catch (error) { if (error?.reason === 'firestore_control_changed') refuse('deletion_control_changed'); throw error; }
    return new Set(view.deleted.map(entry => byHash.get(entry.hash)));
  }
  return { begin, suppressed };
}

function productionDeletionGuard(env) {
  if (env.K_SERVICE !== SERVICE || env.GOOGLE_CLOUD_PROJECT !== PROJECT ||
      env.POKEMON_CREATOR_STATE_BUCKET !== STATE_BUCKET || env.POKEMON_CREATOR_STATE_NAMESPACE !== 'beta-v1' ||
      env.POKEMON_CREATOR_STATE_MAINTENANCE !== 'false' || env.EBAY_DELETION_STATE_GUARD_ENABLED !== 'true' ||
      env.EBAY_DELETION_QUEUE_BUCKET !== QUEUE_BUCKET) fail(unavailable);
  const hold = parseLegacyOwnerHold(env.EBAY_DELETION_LEGACY_HOLD_MANIFEST, env.EBAY_DELETION_LEGACY_HOLD_SHA256,
    { project: env.GOOGLE_CLOUD_PROJECT, bucket: env.POKEMON_CREATOR_STATE_BUCKET, namespace: env.POKEMON_CREATOR_STATE_NAMESPACE });
  return createEbayInviteDeletionGuard({
    queue: createGoogleObjectBackend({ bucket: QUEUE_BUCKET, ioMs: 3000 }),
    ledger: createRuntimeDeletionLedger(env),
    hashKey: env.EBAY_DELETION_HASH_KEY,
    restoreEpoch: hold.openRestoreEpoch,
  });
}

function itemReference(item) {
  if (!record(item) || !boundedText(item.itemId, 40) || !boundedText(item.itemWebUrl, 2048)) return null;
  const id = itemIdPattern.exec(item.itemId)?.[1];
  const urlId = listingUrlPattern.exec(item.itemWebUrl)?.[1];
  if (!id || id !== urlId || (item.legacyItemId !== undefined && item.legacyItemId !== id)) return null;
  return { itemId: item.itemId, itemUrl: `https://www.ebay.com/itm/${id}` };
}

// Browse can restrict an item's advertised price to the cart or to requests.
// This read-only panel cannot satisfy either condition.
const publicPrice = item => item?.priceDisplayCondition === undefined || item.priceDisplayCondition === 'ALWAYS_SHOW';

// Returns {candidate} or {reason}. The reason is a fixed word for the search diagnostic line; it never carries listing
// text, a seller or a URL.
function listingOffer(item, reference, observedAt) {
  if (item === null) return { reason: 'detail_not_found' };
  const detail = itemReference(item);
  if (detail?.itemId !== reference.itemId) return { reason: 'detail_identity' };
  if (!publicPrice(item)) return { reason: 'price_not_public' };
  // eBay does not guarantee a trimmed title; a stray space is not a reason to hide a listing.
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  if (!boundedText(title, 200)) return { reason: 'title' };
  if (!boundedText(item.seller?.userId, 2048)) return { reason: 'seller_id' };
  if (item.categoryId !== singleCardCategory) return { reason: 'category' };
  if (item.listingMarketplaceId !== marketplace) return { reason: 'marketplace' };
  // eBay defines a lot as two or more items sold together. A normal single listing is therefore not "lotSize 1":
  // the field is absent, 0 or 1. Only a lot of two or more is excluded; anything that is not a whole number is too.
  if (item.lotSize !== undefined && (!Number.isInteger(item.lotSize) || item.lotSize < 0 || item.lotSize > 1)) return { reason: 'lot' };
  if (!Array.isArray(item.localizedAspects)) return { reason: 'aspects_missing' };
  if (!record(item.price)) return { reason: 'price_format' };
  if (item.price.currency !== 'USD') return { reason: 'currency' };
  if (typeof item.price.value !== 'string') return { reason: 'price_format' };
  if (!Array.isArray(item.buyingOptions) || !item.buyingOptions.includes('FIXED_PRICE')) return { reason: 'buying_option' };
  const games = item.localizedAspects.filter(aspect => aspect?.name === 'Game');
  if (games.length !== 1 || games[0].value !== cardGame) return { reason: 'game_aspect' };
  if (item.itemEndDate !== undefined && (typeof item.itemEndDate !== 'string' || !(Date.parse(item.itemEndDate) > Date.parse(observedAt)))) return { reason: 'ended' };
  const amount = /^([0-9]{1,9})(?:\.([0-9]{1,2}))?$/.exec(item.price.value);
  if (!amount) return { reason: 'price_format' };
  const priceMinor = Number(amount[1]) * 100 + Number((amount[2] || '').padEnd(2, '0'));
  if (priceMinor < 1) return { reason: 'price_zero' };
  const offer = { title, priceMinor, currency: 'USD', itemUrl: detail.itemUrl, observedAt };
  if (boundedText(item.condition, 80)) offer.condition = item.condition;
  return { candidate: { seller: item.seller.userId, offer } };
}

// One line per search, so an empty or failed search can be explained afterwards. Counts, fixed reason words, HTTP
// statuses and timings only: never the query, a token, a seller, a title or a URL.
const writeDiagnostic = line => { try { process.stdout.write(JSON.stringify(line) + '\n'); } catch { /* logging never fails a search */ } };

function createEbayInviteOffers({ env = process.env, fetchImpl = fetch, now = Date.now, deletionGuard, reserveProviderCalls, log = writeDiagnostic } = {}) {
  const policy = typeof reserveProviderCalls === 'function' ? regularEbaySearchPolicy(env) : null;
  const regular = policy !== null;
  const maxResults = policy?.pageSize ?? LISTINGS_PER_SEARCH;
  const config = regular ? { until: Infinity } : liveConfiguration(env, now());
  const clientId = regular ? env.POT_EBAY_SEARCH_CLIENT_ID : env.EBAY_CLIENT_ID;
  const clientSecret = regular ? env.POT_EBAY_SEARCH_CLIENT_SECRET : env.EBAY_CLIENT_SECRET;
  let remaining = config?.budget || 0;
  let inFlight = false;
  let guard = deletionGuard;

  async function request(path, options, scope, maxBytes, allowMissing = false) {
    const { deadline, signal } = scope;
    const milliseconds = deadline - now();
    if (scope.remaining <= 0 || (!regular && remaining <= 0) || milliseconds <= 0 || signal?.aborted) fail(unavailable);
    const timeout = AbortSignal.timeout(Math.min(milliseconds, 4500));
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    scope.remaining--;
    if (!regular) remaining--;
    const response = await fetchImpl(api + path, { ...options, redirect: 'error', cache: 'no-store',
      signal: requestSignal });
    if (scope.diagnostic) {
      // Detail calls share one stage and overlap: a later 200 must not hide an earlier failure.
      const seenStatus = scope.diagnostic.http[scope.diagnostic.stage];
      if (seenStatus === undefined || seenStatus === 200) scope.diagnostic.http[scope.diagnostic.stage] = requestSignal.aborted ? 'aborted' : response.status;
    }
    if (requestSignal.aborted || response.status !== 200) {
      const retryHeader = response.headers?.get('retry-after');
      if (response.body) await response.body.cancel().catch(() => {});
      if (!requestSignal.aborted && allowMissing && response.status === 404) return null;
      if (!requestSignal.aborted && regular && response.status === 429) {
        let retryAfter = 60;
        if (typeof retryHeader === 'string') {
          const trimmed = retryHeader.trim();
          if (/^[0-9]{1,9}$/.test(trimmed)) {
            retryAfter = Math.max(1, Number(trimmed));
          } else {
            const parsedDate = Date.parse(trimmed);
            if (Number.isFinite(parsedDate) && new Date(parsedDate).toUTCString() === trimmed) {
              retryAfter = Math.max(1, Math.ceil((parsedDate - now()) / 1000));
            }
          }
        }
        const err = Object.assign(new Error('ebay_upstream_usage_limit'), { code: 'ebay_upstream_usage_limit', retryAfter });
        throw err;
      }
      fail(unavailable);
    }
    const data = await boundedJSON(response, maxBytes);
    requestSignal.throwIfAborted();
    return data;
  }

  async function search(query, { signal, principal, filters, offset } = {}) {
    if (!config || now() >= config.until) fail(disabled);
    const paged = Boolean(filters) || (regular && maxResults < LISTINGS_PER_SEARCH);
    if (typeof query !== 'string' || query.length < 2 || !boundedText(query, 120) ||
        filters !== undefined && !validInventoryFilters(filters) ||
        offset !== undefined && (!paged || !validPageOffset(offset, maxResults))) fail(invalidQuery);
    if ((!regular && (inFlight || remaining < PROVIDER_CALLS_PER_SEARCH)) ||
        (signal !== undefined && (!(signal instanceof AbortSignal) || signal.aborted))) fail(unavailable);
    if (!regular) inFlight = true;
    const started = now();
    const diagnostic = { kind: 'ebay_invite_search', surface: regular ? 'regular' : 'preview', outcome: 'unavailable', stage: 'guard', http: {},
      summaries: null, total: null, skipped: {}, details: 0, dropped: {}, candidates: 0, suppressed: 0, offers: 0 };
    const count = (bucket, key) => { bucket[key] = (bucket[key] || 0) + 1; };
    try {
      guard ??= productionDeletionGuard(env);
      const deadline = Math.min(config.until, now() + maxOperationMs + (regular ? 8000 : 0));
      const requestScope = { deadline, signal, remaining: callsPerPage(maxResults), diagnostic };
      const before = await guard.begin(deadline, signal);
      diagnostic.stage = 'reserve';
      if (regular) await reserveProviderCalls({ signal, principal });
      diagnostic.stage = 'token';
      const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
      const token = await request('/identity/v1/oauth2/token', {
        method: 'POST',
        headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', scope: `${api}/oauth/api_scope` }),
      }, requestScope, 16_384);
      // eBay application tokens are opaque and can contain ^ and #.
      if (!boundedText(token?.access_token, 8192) || !/^[!-~]+$/.test(token.access_token)) fail(unavailable);
      const headers = { Authorization: `Bearer ${token.access_token}`, 'X-EBAY-C-MARKETPLACE-ID': marketplace, Accept: 'application/json' };
      diagnostic.stage = 'search';
      const listingFilter = 'buyingOptions:{FIXED_PRICE},deliveryCountry:US';
      const searchParams = new URLSearchParams({ q: query, limit: String(maxResults), category_ids: singleCardCategory,
        filter: filters ? listingFilter + ',conditionIds:{2750},' + providerPriceFilter(filters.maxPriceExclusiveMinor) : listingFilter,
        aspect_filter: `categoryId:${singleCardCategory},Game:{${cardGame}}` + (filters ? `,Language:{${languageNames[filters.language]}}` : '') });
      if (paged) searchParams.set('offset', String(offset ?? 0));
      const summary = await request(`/buy/browse/v1/item_summary/search?${searchParams}`, { method: 'GET', headers }, requestScope, 393_216);
      const entries = summary?.itemSummaries ?? (summary?.total === 0 ? [] : null);
      if (!Array.isArray(entries) || entries.length > maxResults) fail(unavailable);
      if (paged && ((offset > 0 || summary.offset !== undefined) && summary.offset !== (offset ?? 0) ||
          summary.limit !== undefined && summary.limit !== maxResults)) fail(unavailable);
      diagnostic.summaries = entries.length;
      if (Number.isInteger(summary?.total)) diagnostic.total = summary.total;
      diagnostic.stage = 'details';
      const candidates = [];
      const seen = new Set();
      const references = [];
      const restricted = new Set(entries.filter(entry => !publicPrice(entry)).map(entry => itemReference(entry)?.itemId));
      for (const entry of entries) {
        const reference = itemReference(entry);
        if (!reference) {
          // Say which rule refused the summary: a multi-variation id, a URL that is not a plain item link, or the rest.
          count(diagnostic.skipped, !record(entry) || typeof entry.itemId !== 'string' ? 'summary_shape'
            : !itemIdPattern.test(entry.itemId) ? (/^v1\|[0-9]{8,20}\|[0-9]{1,20}$/.test(entry.itemId) ? 'variation_item' : 'item_id_format')
            : typeof entry.itemWebUrl !== 'string' || !listingUrlPattern.test(entry.itemWebUrl) ? 'item_url_format' : 'summary_identity');
          continue;
        }
        if (restricted.has(reference.itemId)) { count(diagnostic.skipped, 'price_not_public'); continue; }
        if (seen.has(reference.itemId)) { count(diagnostic.skipped, 'duplicate'); continue; }
        seen.add(reference.itemId);
        references.push(reference);
      }
      // Search seller.username has ambiguous semantics. Only a fresh, exact
      // detail response explicitly supplies the immutable deletion identity.
      // A failed detail call fails the whole search, as before; the batches after it are never sent.
      for (let start = 0; start < references.length; start += detailConcurrency) {
        const batch = references.slice(start, start + detailConcurrency);
        const settled = await Promise.allSettled(batch.map(reference =>
          request(`/buy/browse/v1/item/${encodeURIComponent(reference.itemId)}?fieldgroups=ADDITIONAL_SELLER_DETAILS`,
            { method: 'GET', headers }, requestScope, 262_144, true)));
        const failed = settled.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        // Results are read in search order, so the listings keep eBay's ranking whatever order the replies arrived in.
        settled.forEach((result, index) => {
          diagnostic.details++;
          const verdict = listingOffer(result.value, batch[index], new Date(now()).toISOString());
          if (verdict.candidate) {
            if (filters) verdict.candidate.matches = matchesInventory(result.value, verdict.candidate.offer.priceMinor, filters);
            if ((filters ? verdict.candidate.matches : regular) && /^[A-Za-z0-9._:-]{3,128}$/.test(env.EBAY_PHOTO_DISPLAY_APPROVAL || '')) {
              const item = result.value;
              const images = [item.image, ...(Array.isArray(item.additionalImages) ? item.additionalImages.slice(0, 7) : [])];
              const photos = [...new Set(images.map(image => listingPhotoUrl(image?.imageUrl, 'ebay_us')).filter(Boolean))];
              if (photos.length) verdict.candidate.offer.photoUrls = photos;
            }
            candidates.push(verdict.candidate);
          }
          else count(diagnostic.dropped, verdict.reason);
        });
      }
      signal?.throwIfAborted();
      diagnostic.candidates = candidates.length;
      diagnostic.stage = 'suppression';
      const deleted = await guard.suppressed(before, candidates.map(candidate => candidate.seller), deadline, signal);
      if (signal?.aborted || now() >= deadline || !(deleted instanceof Set)) fail(unavailable);
      const publicCandidates = candidates.filter(candidate => !deleted.has(candidate.seller));
      const offers = filters ? publicCandidates.filter(candidate => candidate.matches).map(({offer}) => ({...offer,
        language: filters.language, grader: filters.grader, grade: filters.grade})) : publicCandidates.map(candidate => candidate.offer);
      Object.assign(diagnostic, { outcome: 'ok', stage: 'done', suppressed: candidates.length - publicCandidates.length, offers: offers.length });
      return paged ? {offers, coverage: {source: 'ebay_us', checkedListings: publicCandidates.length,
        maxListings: maxResults, exhaustive: false, ...inventoryPage(offset ?? 0, entries.length, summary.total, maxResults)}} : {offers};
    } catch (error) {
      if (regular && error?.code === 'beta_usage_limit') { diagnostic.outcome = 'usage_limit'; throw error; }
      if (regular && error?.code === 'ebay_upstream_usage_limit') { diagnostic.outcome = 'upstream_usage_limit'; throw error; }
      // A fixed word only (a guard check or an error code), never listing or seller text.
      const reason = error?.reason ?? error?.code;
      if (typeof reason === 'string' && /^[A-Za-z_]{3,64}$/.test(reason)) diagnostic.reason = reason;
      fail(unavailable);
    } finally {
      if (!regular) inFlight = false;
      // A diagnostic can never change the result or the error of a search, whatever writer was injected.
      try { log({ ...diagnostic, duration_ms: Math.max(0, now() - started) }); } catch { /* ignored */ }
    }
  }

  return Object.freeze({ search });
}

module.exports = { createEbayInviteOffers, createEbayInviteDeletionGuard };
