"use strict";
const {betaScope, PROJECT, SERVICE} = require("./betaScope.cjs");

const {createHash} = require("node:crypto");
const reviewedSources = require("./privateReferenceTiles/scrydex-sources.json");

const apiLicense = "https://github.com/tcgdex/cards-database/blob/master/LICENSE";
const coordinate = s => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,42}$/.test(s);
const equalNumber = (a,b) => coordinate(a) && coordinate(b) &&
  (a === b || (/^\d{1,6}$/.test(a) && /^\d{1,6}$/.test(b) && Number(a) === Number(b)));

function referenceDeadline(env = process.env, now = Date.now()) {
  if (env.GOOGLE_CLOUD_PROJECT !== PROJECT || env.K_SERVICE !== SERVICE ||
      env.POT_BNS_SANDBOX_ORDERS_ENABLED === "true") return 0;
  const revision = env.K_REVISION || "";
  if (/^pot-beta-app-shopreg-[a-f0-9]{12}$/.test(revision)) {
    if (env.POT_SHOPPER_CANDIDATE_ENABLED === "true" || env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED === "true" ||
        env.POT_SHOPPER_CANDIDATE_UNTIL !== undefined || env.POKEMON_CREATOR_STATE_MAINTENANCE !== "false") return 0;
    try { return betaScope(env, now) ? Infinity : 0; }
    catch { return 0; }
  }
  const until = Date.parse(env.POT_SHOPPER_CANDIDATE_UNTIL);
  return /^pot-beta-app-shopprev-[a-f0-9]{12}$/.test(revision) &&
    env.POT_SHOPPER_CANDIDATE_ENABLED === "true" && env.POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED === "true" &&
    env.POT_EBAY_SEARCH_ENABLED === "true" && Number.isFinite(until) && now < until && until - now <= 7200000 ? until : 0;
}
function missing(d) {
  return d?.primary_image?.status === "missing" && d.primary_image.reason === "no_primary_image_recorded" &&
    !d.media_evidence && !d.source_scan_hold && !d.card.variant_dimension_hold && !d.catalog_source_image &&
    d.card.media_availability?.status === "missing_source_scan_evidence";
}
// The release, file and API id are authoritative coordinates from the catalog.
// Native ids for git variants can come from a separately read, matching API record.
function identity(d) {
  const c = d.card, s = d.set;
  const apiSet = /^tcgdex-api:v2:(ja|en):sets\/([a-zA-Z0-9_.-]+):sha256:[a-f0-9]{64}$/.exec(s?.provenance || "");
  const gitSet = /^tcgdex:([a-f0-9]{40}):([^:]+)\.ts$/.exec(s?.provenance || "");
  const setId = apiSet ? apiSet[2] : c.set_code;
  const fraction = /^([^/]+)\/(\d{1,6})$/.exec(c.collector_number);
  if ((!apiSet && !gitSet) || !fraction || !coordinate(setId) || !coordinate(fraction[1]) ||
      (apiSet && (apiSet[1] !== c.language || s.rights_reference !== apiLicense)) ||
      (gitSet && s.rights_reference !== "https://github.com/tcgdex/cards-database/blob/"+gitSet[1]+"/LICENSE") ||
      setId.toUpperCase() !== c.set_code || s.set_code !== c.set_code || s.language !== c.language || !s.name ||
      !Number.isSafeInteger(s.official_card_count) || s.official_card_count < 1 ||
      Number(fraction[2]) !== s.official_card_count || c.title_review || c.variant_dimension_hold ||
      c.attributes?.identity_review_required) return null;
  const git = /^tcgdex:([a-f0-9]{40}):([^:]+)\.ts:sha256:[a-f0-9]{64}$/.exec(c.provenance);
  let nativeId = null;
  if (git) {
    const path = git[2].split("/");
    if (path.length < 3 || path[0] !== (c.language === "ja" ? "data-asia" : "data") ||
        path.some(p => !p || p === "." || p === ".." || p.includes("\\")) ||
        (path.at(-2) !== s.name && path.at(-2).toLowerCase() !== setId.toLowerCase()) ||
        (gitSet && (gitSet[1] !== git[1] || gitSet[2] !== path.slice(0,-1).join("/"))) ||
        !equalNumber(path.at(-1), fraction[1]) ||
        c.rights_reference !== "https://github.com/tcgdex/cards-database/blob/" + git[1] + "/LICENSE") return null;
  } else {
    const ids = c.attributes?.source_card_ids;
    if (!apiSet || c.provenance !== s.provenance || c.rights_reference !== apiLicense || !Array.isArray(ids) || ids.length !== 1 ||
        !coordinate(ids[0]) || !ids[0].startsWith(setId + "-") ||
        !equalNumber(ids[0].slice(setId.length + 1), fraction[1])) return null;
    nativeId = ids[0];
  }
  return { language:c.language, name:c.name, set:setId, release:s.name, total:s.official_card_count,
    number:fraction[1], nativeId };
}
function sameRecord(a,b) {
  return a && b && ["language","set","release","total","number","name"].every(k => a[k] === b[k]);
}
// Both printed variants and unresolved catalog families can use a set-and-number
// reference. Bind each to the reviewed snapshot; a new identity needs a new review.
function reviewedReferenceFor(detail) {
  if (!missing(detail)) return null;
  const {card, primary_image} = detail;
  if (card.card_id !== [card.language,card.set_code,card.collector_number,card.variant].join(":") ||
      !/^[a-f0-9]{64}$/.test(primary_image.identity_sha256 || "")) return null;
  const id = identity(detail);
  if (!id) return null;
  return reviewedSources.find(source =>
    Object.hasOwn(source.targets,card.card_id) && source.targets[card.card_id] === primary_image.identity_sha256 &&
    source.language === id.language && source.name === id.name &&
    source.set_name === id.release && source.printed_total === id.total &&
    (id.nativeId === null || id.nativeId === source.native_id)) ?? null;
}

function privateThumbnail(source) {
  if (!source) return null;
  const thumbnail = require("./privateReferenceTiles/scrydex-thumbnails.json")[source.source_id];
  if (typeof thumbnail !== "string" ||
      createHash("sha256").update(Buffer.from(thumbnail, "base64")).digest("hex") !== source.thumbnail_sha256)
    throw new Error("invalid reviewed reference thumbnail");
  return {provider:"Scrydex", native_id:source.source_id, source_url:source.source_page, thumbnail};
}

function peerFor(detail) {
  if (!missing(detail)) return null;
  const id = identity(detail);
  if (!id || id.nativeId) return null;
  const c = detail.card;
  const peerId = [c.language,c.set_code,c.collector_number,"unverified_api_family"].join(":");
  return detail.variants_at_number?.some(r=>r.card_id===peerId && r.variant==="unverified_api_family") ? peerId : null;
}
function createReferenceLookup({preview=(...args)=>require("./imagePreview.cjs").imagePreview(...args)} = {}) {
  // Cache only decoded derivatives. Each request first revalidates the source
  // card, its binding and the bytes retrieved by the existing media store.
  const thumbnails = new Map();
  return async function lookup(detail, {readPeer,readMedia,signal}) {
    signal.throwIfAborted();
    const reviewed = reviewedReferenceFor(detail);
    const peerId = peerFor(detail);
    if (!peerId) return reviewed && identity(detail)?.nativeId ? privateThumbnail(reviewed) : null;
    const peer = await readPeer(peerId,signal);
    const source = identity(peer);
    if (peer.card.card_id !== peerId || !source?.nativeId || !sameRecord(identity(detail),source) ||
        peer.source_scan_hold || peer.card.variant_dimension_hold) return null;
    if (reviewed && reviewedReferenceFor(peer) === reviewed) return privateThumbnail(reviewed);
    if (peer.primary_image?.status !== "current" || !peer.media_evidence) return null;
    const ev = peer.media_evidence, ref = peer.catalog_source_image;
    if (ev.basis !== "catalog_source_reference" || ref?.status !== "current" ||
        !ev.current_endpoint || !ref.current_endpoint || ref.card_id !== peerId ||
        ref.binding_scope !== "source_card_reference" || ev.binding_scope !== ref.binding_scope ||
        !["event_id","identity_sha256","image_sha256","source_ref"].every(k=>ev[k] && ev[k] === ref[k])) return null;
    const provider = ref.source_provider === "tcgdex" && ref.source_card_id === source.nativeId ? "TCGdex"
      : ref.source_provider === "pokemon_tcg_data_reference" && ref.endpoint_native_card_id === source.nativeId
        ? "Pokémon TCG data" : null;
    if (!provider) return null;
    const media = await readMedia(peerId,signal,ev);
    signal.throwIfAborted();
    const cacheKey = [detail.primary_image.identity_sha256,ev.identity_sha256,ev.event_id,ev.image_sha256].join(":");
    let thumbnail = thumbnails.get(cacheKey);
    if (!thumbnail) {
      const tile = await preview(media,signal,"tile");
      signal.throwIfAborted();
      thumbnail = tile.body.toString("base64");
      if (thumbnails.size >= 16) thumbnails.delete(thumbnails.keys().next().value);
      thumbnails.set(cacheKey,thumbnail);
    }
    return {provider,native_id:ref.source_card_id,thumbnail};
  };
}
module.exports={createReferenceLookup,referenceDeadline,peerFor,reviewedReferenceFor};
