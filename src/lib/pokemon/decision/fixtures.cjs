"use strict";

const { catalogChatRequest } = require("../catalogChatRequest.cjs");

// Authored examples. No seller content, provider responses or card artwork.
const catalog = [
  { id: "ja:SV2A:173/165:holo", concept: "pikachu", name: "Pikachu", set: "SV2A", number: "173/165", language: "ja", finish: "holo", edition: "standard" },
  { id: "en:MEW:173/165:holo", concept: "pikachu", name: "Pikachu", set: "MEW", number: "173/165", language: "en", finish: "holo", edition: "standard" },
  { id: "ja:SV4A:349/190:holo", concept: "charizard-ex", name: "Charizard ex", set: "SV4A", number: "349/190", language: "ja", finish: "holo", edition: "standard" },
  { id: "en:OBF:223/197:holo", concept: "charizard-ex", name: "Charizard ex", set: "OBF", number: "223/197", language: "en", finish: "holo", edition: "standard" },
];

function resolveCatalog(goal, language) {
  const q = (catalogChatRequest(goal)?.question || goal).normalize("NFKC").toLowerCase().trim();
  const exact = catalog.find(card => card.id.toLowerCase() === q);
  const numbers = [...q.matchAll(/\b\d+\/\d+\b/g)].map(match => match[0]);
  const languages = [/(?:\bja\b|\bjapanese\b|日本語)/.test(q) && "ja", /(?:\ben\b|\benglish\b)/.test(q) && "en"].filter(Boolean);
  const remainder = q.replace(/\b(?:find|collect|compare|show|me|a|an|the|for|my|collection|cards?|ex|pikachu|charizard|japanese|english|ja|en|sv2a|sv4a|mew|obf)\b|ピカチュウ|リザードン|日本語|\b\d+\/\d+\b|[.!?\s]/gu, "");
  // Unhandled constraints or negations require clarification. A user must
  // still confirm even a single printing.
  if (!exact && (remainder || numbers.length > 1 || languages.length > 1)) return [];
  const sets = q.match(/\b(?:sv2a|sv4a|mew|obf)\b/g) || [];
  const concepts = [/pikachu|ピカチュウ/.test(q) && "pikachu", /charizard|リザードン/.test(q) && "charizard-ex"].filter(Boolean);
  if (!exact && (concepts.includes("pikachu") && /\bex\b/.test(q) || concepts.length > 1 || sets.length > 1 || (!concepts.length && !sets.length && !numbers.length))) return [];
  return (exact ? [exact] : catalog.filter(card =>
    (!concepts.length || concepts.includes(card.concept)) &&
    (!sets.length || sets.includes(card.set.toLowerCase())) &&
    (!numbers.length || numbers.includes(card.number)) &&
    (!languages.length || languages.includes(card.language)) &&
    // “Charizard” may refer to a non-ex card outside the fixture.
    (card.concept !== "charizard-ex" || /\bex\b|リザードンex/i.test(q) || sets.length || numbers.length)
  )).filter(card => !language || card.language === language);
}

const coordinates = card => ({
  language: card.language, set_code: card.set, collector_number: card.number,
  finish: card.finish, edition: card.edition,
});

function fixtureOffers(card, observed) {
  if (card.language !== "ja") return { offers: [], certificates: {}, partial: false };
  const observed_at = new Date(observed).toISOString();
  const fresh_until = new Date(observed + 15 * 60_000).toISOString();
  const listing = (id, price, printing = card, value = "10") => {
    const url = "https://seller.example.invalid/listing/" + id;
    const claims = coordinates(printing);
    return {
      offer_id: id, native_id: id, source: "pot_fixture", url, scope: "listing",
      card_id: printing.id, title: printing.name + " · " + printing.number,
      listing_quantity: 1, listing_status: "on_sale", availability: "available",
      price_minor: price, currency: "JPY", observed_at, fresh_until,
      copy_id: "fixture-copy-" + id,
      seller: { id: "fixture-seller-" + id, display_name: "Sample seller " + id.toUpperCase(),
        url: null, evidence_ref: "fixture:seller", observed_at, reputation: null },
      grade: value ? { kind: "slab", company: "PSA", value } : { kind: "raw" },
      ...(value ? {} : { seller_condition: "Near mint" }),
      identity_status: "exact_match",
      identity_evidence: { status: "exact_match", target_card_id: printing.id,
        target: { ...claims, evidence_ref: "fixture:catalog" }, claims,
        matched_fields: Object.keys(claims), missing_fields: [], conflicting_fields: [],
        listing_url: url, evidence_ref: "fixture:structured-listing", observed_at,
        basis: "exact_listing_structured", authenticity_verified: false },
    };
  };
  const first = listing("a", 8400);
  const conflict = listing("cert", 7300);
  const stale = listing("stale", 6700);
  stale.observed_at = stale.identity_evidence.observed_at = new Date(observed - 3600_000).toISOString();
  stale.fresh_until = new Date(observed - 60_000).toISOString();
  const candidate = listing("candidate", 7150);
  delete candidate.identity_evidence;
  candidate.identity_status = "unverified_candidate";
  const restricted = { ...listing("restricted", 1), source: "unlicensed", title: "PRIVATE FIXTURE MARKER" };
  const unsafe = listing("unsafe", 1);
  unsafe.url = unsafe.identity_evidence.listing_url = "javascript:alert(1)";
  const wrongLanguage = catalog.find(other => other.concept === card.concept && other.language === "en");
  return {
    offers: [first, structuredClone(first), listing("b", 9300), listing("raw", 3400, card, null),
      listing("grade9", 7500, card, "9"), conflict, stale, candidate,
      listing("other-language", 6000, wrongLanguage), restricted, unsafe],
    certificates: { cert: { schema: "pokemon.psa-cert.v1", provider: "psa", status: "mismatch",
      certificate_number: "0000000", checked_at: observed_at, expires_at: fresh_until, cached: false,
      record_found: true, certificate_verified: false, authenticity_verified: false, physical_authenticity_verified: false,
      reason: "Synthetic fixture", message: "Fixture record conflicts with listing",
      comparison: { status: "mismatch", matched_fields: [], mismatched_fields: ["grade"], missing_fields: [] },
      record: { certificate_number: "0000000", subject: null, card_number: null, year: null, brand: null,
        variety: null, grade: "9", grade_description: null, item_status: null } } },
    partial: card.concept === "charizard-ex",
  };
}

module.exports = { resolveCatalog, fixtureOffers };
