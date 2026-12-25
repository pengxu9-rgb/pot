"use strict";
// Pot's server side for an offline shopper journey: the real conversation service, the real catalog workspace, the
// real commerce contract checks, chat history, Shopify reader and saved Shopify choice, behind the same paths the page fetches. Only what
// lies past Pot is scripted: the catalog journey service, the catalog's card records, the commerce sidecar's listings
// and Shopify's catalog. A request nothing scripted answers is recorded and refused, so a journey notices a new call.
const {randomUUID} = require("node:crypto");
const {createConversationService} = require("../../../src/lib/pokemon/conversations.cjs");
const {createPrivateCollectorWorkspace, createMemoryStore} = require("../../../src/lib/pokemon/vendor/privateCollector.cjs");
const {validateCommerceRequest, validateCommerceResponse, validateCommerceMode} = require("../../../src/lib/pokemon/commerceContract.cjs");
const history = require("../../../src/lib/pokemon/commerceHistory.cjs");
const {runCommerce} = require("../../../src/lib/pokemon/commerceRun.cjs");
const shopifyServer = require("../../../src/lib/pokemon/shopifyCatalogServer.cjs");
const choiceServer = require("../../../src/lib/pokemon/shopifyBuyingServer.cjs"), {prepareBnsHandoff} = require("../../../src/lib/pokemon/shopifyBnsBridge.cjs");
const {createLiveCatalog} = require("../../../src/lib/pokemon/liveCatalog.cjs"), {queryGraded} = require("../../../src/lib/pokemon/shopifyGraded.cjs");
const {cardResearchQuery, researchGradeFilter} = require("../../../src/lib/pokemon/commerceChat.cjs");

const CHAT_OPERATIONS = {"chat-create": "create", "chat-send": "send", "chat-action": "action", "chat-get": "get", "chat-list": "list", "chat-cancel": "cancel",
  "chat-delete": "delete", "bookmark-list": "bookmarkList", "bookmark-add": "bookmarkAdd", "bookmark-remove": "bookmarkRemove",
  "chat-review-bookmark": "reviewBookmark", "chat-review-card": "reviewCard", "chat-compare-bookmarks": "compareBookmarks"};
const STATUS = {chat_version_conflict: 409, state_version_conflict: 409, logical_turn_in_progress: 409, chat_busy: 409, workspace_not_found: 404,
  chat_not_found: 404, invalid_chat_request: 400, invalid_commerce_request: 400, invalid_catalog_request: 400};

function memoryStore() {
  const records = new Map(), key = (o, k, id) => o + "/" + k + "/" + id;
  return {
    async get(o, k, id) { return structuredClone(records.get(key(o, k, id)) ?? null); },
    async put(o, k, id, v) { records.set(key(o, k, id), structuredClone(v)); },
    async list(o, k) { return [...records].filter(([p]) => p.startsWith(o + "/" + k + "/")).map(([, v]) => structuredClone(v)); },
    async delete(o, k, id) { records.delete(key(o, k, id)); },
  };
}

// catalog: {cards, answer(action, turns) -> {cards, status?, next_question?} | null} (see journeyCatalog.cjs)
// offers: {sidecar(card, request) -> research | null, shopify(card, request) -> [products] | null, graded(filters) -> [products] | null, ebay(payload)}
function createBackend({catalog, offers = {}, now = Date.now}) {
  const requests = [], reads = [], unscripted = [], owner = {id: "journey-shopper"};
  const authenticate = async c => c?.id ? {id: c.id} : null;
  const client = {async advance({session, action, limit}) {
    const turns = [...(session?.turns || []), action];
    const call = catalog.advance({action, turns, limit});
    if (!call) throw Object.assign(Error("catalog_temporarily_unavailable"), {code: "catalog_temporarily_unavailable", journey: "no catalog answer for " + JSON.stringify(action)});
    return {...call, session: {turns}};
  }};
  const workspace = createPrivateCollectorWorkspace({client, authenticate, store: createMemoryStore(), now});
  const store = memoryStore(), chats = createConversationService({workspace, authenticate, store, now});
  // The stores' listings as the last search returned them: the exact read of a chosen one answers from the same rows.
  const listed = new Map();
  const shopifyAnswer = products => async () => new Response(JSON.stringify({jsonrpc: "2.0", id: 1, result: {structuredContent: {products, messages: []}}}), {status: 200, headers: {"content-type": "application/json"}});
  const readShopify = (payload, record, products, signal) => shopifyServer.query(payload, {card: record, signal, now: now(), clock: now, fetchImpl: shopifyAnswer(products)});
  const choices = choiceServer.createService({authenticate, store, now, isEnabled: () => true, getCard: async id => ({card: catalog.record(id)?.card}),
    readOffer: (payload, {card: record, signal}) => readShopify(payload, record, listed.get(payload.card_id) || [], signal), quoteBns: prepareBnsHandoff});
  const reader = catalog.page && createLiveCatalog({baseUrl: "https://pokemon-commerce-index-journey.us-west1.run.app", getIdToken: async () => "journey",
    fetchImpl: async url => { const p = new URL(url).searchParams, request = {q: p.get("q"), limit: Number(p.get("limit")), offset: Number(p.get("offset"))}; reads.push(request.q); return Response.json(catalog.page(request)); }});
  const refuse = (code, status = STATUS[code] || 503) => ({status, body: {error: code}});
  const card = id => catalog.record(id);

  async function commerce(operation, payload) {
    if (!["research", "reference", "select", "handoff", "psa", "read-certificate", "quote-preview"].includes(operation)) return refuse("route_not_found", 404);
    if (operation === "reference") { // sold prices are off in journeys unless scripted
      const sold = offers.reference?.(card(payload?.card_id)?.card, payload);
      return sold ? {status: 200, body: sold} : refuse("pokeinvest_disabled", 403);
    }
    if (operation !== "research") { unscripted.push("commerce/" + operation); return refuse("commerce_unavailable"); }
    const comparison = typeof payload?.comparison_action === "string";
    if (comparison) { payload = {...payload}; delete payload.comparison_action; }
    if (payload?.shopify_graded_search) { // a search with no card named: the stores' products through the real graded reader
      const products = offers.graded?.(payload.shopify_graded_search);
      return products ? {status: 200, body: await queryGraded(payload, {signal: undefined, clock: now, fetchImpl: shopifyAnswer(products)})} : refuse("shopify_unavailable");
    }
    if (Array.isArray(payload?.platforms) && payload.platforms.includes("shopify")) {
      const record = card(payload.card_id);
      if (!record) return refuse("catalog_record_unavailable");
      validateCommerceRequest("research", payload);
      const products = offers.shopify?.(record.card, payload);
      if (!products) { unscripted.push("shopify " + payload.card_id); return refuse("shopify_unavailable"); }
      listed.set(payload.card_id, products);
      return {status: 200, body: await readShopify(payload, record.card, products)};
    }
    const conversation = payload?.conversation;
    if (!comparison) { history.context(conversation); payload = {...payload}; delete payload.conversation; }
    validateCommerceRequest(operation, payload);
    if (comparison) {
      if (!history.catalogAnchor(payload.card_id)) return refuse("invalid_commerce_request");
      const record = card(payload.card_id);
      if (record?.card?.card_id !== payload.card_id) throw Error("invalid_commerce_response");
      const grade = researchGradeFilter(payload.query);
      payload = {...payload, query: cardResearchQuery(record.card, grade ? `PSA ${grade}` : "")};
    }
    const invoke = async () => {
      const value = await offers.sidecar?.(card(payload.card_id)?.card, payload);
      if (!value) { unscripted.push("sidecar " + payload.card_id + " " + payload.platforms); throw Error("commerce_unavailable"); }
      validateCommerceResponse(operation, value);
      if (comparison && (value.mode !== "on_demand_research" || value.offers.some(o => !payload.platforms.includes(o.source)))) throw Error("invalid_commerce_response");
      if (value.card_id !== payload.card_id) throw Error("invalid_commerce_response");
      validateCommerceMode(value.mode);
      return value;
    };
    const value = comparison ? await invoke() : await runCommerce({early: operation === "research",
      begin: onAccepted => chats.beginCommerce(owner, {id: conversation.id, version: conversation.version, request_id: conversation.request_id, operation, request: payload, ...(conversation.create ? {create: true} : {}), ...(conversation.lookups ? {lookups: conversation.lookups} : {})}, {onAccepted}),
      finish: (reservation, result) => chats.finishCommerce(owner, {id: conversation.id, event_id: reservation.event_id, operation, request: payload, ...result}),
      invoke});
    return {status: 200, body: value};
  }

  async function handle(route, payload) {
    if (route === "bootstrap") return {status: 200, body: {mode: "invite_only_beta", account_authenticated: true, retention_hours: 720, synthetic_demo: false}};
    if (route in CHAT_OPERATIONS) return {status: 200, body: await chats[CHAT_OPERATIONS[route]](owner, payload ?? {})};
    if (route === "alert-list") return {status: 200, body: []};
    if (route === "catalog/card" && Array.isArray(payload?.artwork_card_ids)) // no reference artwork in journeys: every row reads as unavailable
      return {status: 200, body: {schema: "pokemon.artwork-details.v1", rows: payload.artwork_card_ids.map(id => ({card_id: id, detail: null}))}};
    if (route === "shopify-choice") return {status: 200, body: await choices.invoke(owner, payload)};
    if (route === "catalog/card") {
      if (typeof payload?.card_id !== "string") { unscripted.push("catalog/card " + JSON.stringify(payload).slice(0, 80)); return refuse("invalid_catalog_request"); }
      const record = card(payload.card_id);
      return record ? {status: 200, body: structuredClone(record)} : refuse("catalog_record_unavailable", 404);
    }
    if (route === "catalog/search" && catalog.page) return {status: 200, body: await reader.search(payload)};
    if (route === "catalog/search") { const cards = catalog.search(String(payload?.q || "")); return {status: 200, body: {query: payload?.q, total: cards.length, offset: 0, cards}}; }
    if (route.startsWith("commerce/")) return commerce(route.slice("commerce/".length), payload);
    if (route === "ebay-invite-offers") { // eBay US Browse search behind the card hub's eBay panel
      const results = await offers.ebay?.(payload);
      return results ? {status: 200, body: results} : refuse("ebay_unavailable");
    }
    unscripted.push(route);
    return refuse("route_not_found", 404);
  }

  async function fetch(url, init = {}) {
    const u = new URL(url, "https://pot.journey");
    const prefix = "/api/creator-agent/pokemon-collector/";
    const route = u.pathname.startsWith(prefix) ? u.pathname.slice(prefix.length) : null;
    const payload = init.body ? JSON.parse(init.body) : undefined;
    const entry = {route: route ?? u.href, payload};
    requests.push(entry);
    if (init.signal?.aborted) throw init.signal.reason || Object.assign(Error("aborted"), {name: "AbortError"});
    let result;
    if (route === null) { unscripted.push(u.href); result = refuse("offline", 503); }
    else {
      try { result = await handle(route, payload); }
      catch (error) { const code = error?.code || error?.message || "unavailable"; entry.error = code; if (error?.journey) unscripted.push(error.journey); result = refuse(code); }
    }
    entry.status = result.status;
    return new Response(JSON.stringify(result.body), {status: result.status, headers: {"content-type": "application/json"}});
  }
  return {fetch, requests, reads, unscripted, chats, owner, newId: randomUUID};
}
module.exports = {createBackend};
