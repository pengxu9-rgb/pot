"use strict";
// The catalog a journey shops in: printings written out by hand in the shapes Pot's catalog returns (journey result
// shape from tests.chat_identity_rehearsal; card record and search shapes read from the live catalog's field names on
// 2026-12-09). Card coordinates are public printing facts; nothing here was copied from a live response.
const MEDIA = () => ({schema: "pokemon.catalog-media-availability.v1", status: "missing_source_scan_evidence", evidence_basis: null, reason: "no exact imported source scan evidence",
  with_source_scans_eligible: false, source_scan_event_id: null, warnings: [], inspection_tier: null, current_endpoint: false, source_ref: null, image_sha256: null,
  live_fetch_verified: false, display_allowed: false, physical_printing_verified: false});

// printing("en", "SWSH7", "Evolving Skies", "215/203", "Umbreon VMAX", "Secret Rare", "holo", "2021-08-27")
function printing(language, set_code, set_name, collector_number, name, rarity, variant = "holo", release_date = null) {
  return {card_id: `${language}:${set_code}:${collector_number}:${variant}`, language, set_code, collector_number, variant, name, rarity,
    provenance: "synthetic:journey-catalog", set_name, release_date, release_provenance: null};
}
const asCandidate = c => ({...c, structural_match_eligible: true, support_status: "research_candidate", price_comparable: false, automatic_offer_join_allowed: false, media_availability: MEDIA()});

// The catalog service's own /catalog-search, by its rules (core.py catalog_search_internal, checked against the real
// catalog on 2026-12-24): every word must be in the card's text, in any place; a printed number is refused unless a set
// code stands beside it. set: the name a Japanese card's set has in Japanese is the only one the catalog knows.
const PRINTED = /^(?:[a-z]{1,4})?\d{1,3}\/[a-z0-9-]{1,32}$/;
function catalogPage(printings, {q, limit, offset}) {
  const words = q.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean), codes = new Set(printings.map(p => p.set_code.toLowerCase()));
  const languages = words.filter(w => w === "ja" || w === "en"), rest = words.filter(w => w !== "ja" && w !== "en"), numbers = rest.filter(w => PRINTED.test(w));
  const beside = numbers.length === 1 && [-1, 1].map(step => rest[rest.indexOf(numbers[0]) + step]).filter(w => codes.has(w));
  const text = p => [p.name, p.set_name, p.set_code, p.collector_number, p.language, p.variant, p.also].filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
  const found = numbers.length && !(beside && beside.length === 1) ? [] : printings.filter(p => languages.every(l => l === p.language) && rest.every(w => text(p).includes(w)));
  const cards = found.map(({also, release_date, release_provenance, ...p}) => ({...p, rights_reference: "synthetic:journey", display_allowed: 0, match_eligible: 1, official_printing_type: null, attributes: {}, media_availability: MEDIA()}));
  return {query: q, total: cards.length, total_before_source_scan_filter: cards.length, with_source_scans: false, offset, cards: cards.slice(offset, offset + limit)};
}

// answers: [{ask: RegExp (matched against the question or reply text), cards: [card_id], status?, next_question?, task?}]
// question: true: only as a question of its own, as the live catalog takes a record's id; a reply with it finds nothing.
// realSearch: the page's card search goes through Pot's own catalog reader (liveCatalog.cjs) to catalogPage.
function createCatalog({printings, answers, realSearch = false}) {
  const byId = new Map(printings.map(p => [p.card_id, p]));
  const pick = ids => ids.map(id => { const p = byId.get(id); if (!p) throw Error("journey catalog has no printing " + id); return p; });
  function result({question, turns, cards, status, next_question, task, limit, selected = null}) {
    const shown = cards.slice(0, limit).map(asCandidate), ids = shown.map(c => c.card_id);
    const prompt = next_question || (shown.length ? "Choose a shown catalog record or narrow the collection scope; source-declared finish does not verify a physical copy."
      : "Clarify the language, printed release code, number or source-declared finish, or start a new collection question.");
    return {schema: "pokemon.collector-journey.v1", catalog_revision: "journey-catalog-r1", turn_count: turns.length, status, goal_question: question, scope_filters: {},
      candidate_cards: shown,
      discovery: {schema: "pokemon.collector-discovery.v1", question, languages: [...new Set(shown.map(c => c.language))], task, status: shown.length ? "printing_clarification_needed" : "no_match",
        cards: shown, next_question: prompt, with_source_scans: false, market_status: "no_live_market_evidence", live_offers: [], prices: [], public_display_allowed: false,
        unfulfilled_constraints: [], complete_answer_established: false, scope: "Internal catalog results; printing/character membership is not physical-copy, availability or price evidence",
        coverage: {matched_catalog_records: cards.length, total_before_source_scan_filter: cards.length, returned: shown.length, offset: 0, limit, has_more: cards.length > shown.length,
          undated_records: 0, release_metadata_missing: 0, global_printing_completeness_established: false, missing_character_facets_excluded: true, artwork_cameos_supported: false},
        ordering: "release date ascending; unknown dates last; stable printing coordinates"},
      inventory: null, artwork_review_leads: [], selection_allowed: true, card_selection_blockers: Object.fromEntries(ids.map(id => [id, []])), recommendation: null,
      selection_blockers: [], selected_catalog_target: selected, target_reset_reason: null, preferences: {}, preferences_applied_to_market: false,
      next_step: {field: shown.length ? "variant" : "scope_or_new_question", prompt}, target_intent: null,
      trace: turns.map((t, i) => ({turn: i + 1, action: t.type, task, displayed_card_ids: ids, selection_blockers: [], selected_card_id: selected?.card_id ?? null, clarification_needed: i > 0})),
      resume: {caller_resubmits_turns: true, expected_revision: "journey-catalog-r1", max_turns: 20}, conversation_persisted: false, inventory_persisted: false,
      ownership_assertions_verified: false, physical_copy_verified: false, ready_for_offer_tracking: false, purchase_ready: false, complete_collection_established: false,
      public_display_allowed: false, prices: [], live_offers: [],
      interpretation: "Caller-owned bounded action replay; catalog selection and user inventory assertions only. AI leads, copy evidence, market preferences and transaction approval remain separate."};
  }
  return {
    printings,
    ...(realSearch ? {page: request => catalogPage(printings, request)} : {}),
    record(id) {
      const p = byId.get(id);
      if (!p) return null;
      const {set_name, release_date, release_provenance, ...card} = p; // the card record keeps the set apart, as the live catalog does
      return {card: {...card, rights_reference: "synthetic:journey", display_allowed: 0, match_eligible: 1, official_printing_type: null, attributes: {}, media_availability: MEDIA()},
        set: {language: p.language, set_code: p.set_code, name: set_name, release_date, official_card_count: Number(p.collector_number.split("/")[1]) || null, display_allowed: 0},
        variants_at_number: printings.filter(x => x.set_code === p.set_code && x.collector_number === p.collector_number).map(x => x.variant)};
    },
    // The live catalog search needs every word in the printing's own fields: "alt art" finds nothing (live, 2026-12-09).
    search(q) {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      return printings.filter(p => { const hay = [p.name, p.set_name, p.set_code, p.collector_number, p.rarity].join(" ").toLowerCase(); return words.every(w => hay.includes(w)); })
        .map(p => ({...p, rights_reference: "synthetic:journey", display_allowed: 0, match_eligible: 1, official_printing_type: null, set_name_ja: null, attributes: {}, media_availability: MEDIA()}));
    },
    advance({action, turns, limit}) {
      const question = turns[0]?.question ?? "";
      if (action.type === "select") {
        const p = byId.get(action.card_id);
        return p && {schema: "pokemon.collector-journey.v1", status: "accepted", target_intent: null,
          result: result({question, turns, cards: [p], status: "catalog_target_selected", task: "exact_coordinates", limit, selected: asCandidate(p)}), next_step: {field: "done", prompt: "Selected."}};
      }
      if (action.type === "preferences") { // saved preferences applied in the chat: kept on the result, as the catalog does
        const r = {...result({question, turns, cards: [], status: "followup_clarification_needed", task: "character_cards", limit}), preferences: action.preferences};
        return {schema: "pokemon.collector-journey.v1", status: "accepted", target_intent: null, result: r, next_step: r.next_step};
      }
      const said = action.type === "ask" ? action.question : action.text ?? "";
      const answer = answers.find(a => a.ask.test(said) && (!a.question || action.type === "ask"));
      if (!answer) return null;
      const r = result({question: action.type === "ask" ? said : question, turns, cards: pick(answer.cards), status: answer.status || (action.type === "ask" ? "candidate_clarification_needed" : "followup_clarification_needed"),
        next_question: answer.next_question, task: answer.task || "character_cards", limit});
      return {schema: "pokemon.collector-journey.v1", status: "accepted", target_intent: null, result: r, next_step: r.next_step};
    },
  };
}
module.exports = {createCatalog, printing, catalogPage};
