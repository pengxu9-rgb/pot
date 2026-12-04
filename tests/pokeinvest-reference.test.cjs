"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript"), React = require("react");
const {renderToStaticMarkup} = require("react-dom/server");
const match = require("../src/lib/pokemon/pokeinvestMatch.cjs");
const server = require("../src/lib/pokemon/pokeinvestServer.cjs");
const {betaScope} = require("../src/lib/pokemon/betaScope.cjs");

const card = (card_id, name) => { const [language, set_code, collector_number, variant] = card_id.split(":"); return {card_id, language, set_code, collector_number, variant, name}; };
const KEY = "pk_test_0123456789abcdef";
const {dex: DEX} = require("../src/lib/pokemon/pokeinvestNames.cjs");
const DEX_OF = Object.fromEntries(Object.entries(DEX).map(([id, name]) => [name, id]));
// The catalog detail the route passes: review state clear, the card's own Pokédex numbers, and its printings at this number.
function withDetail(c, {siblings = [], card: extraCard = {}, ...extra} = {}) {
  const species = c.language === "ja" ? (match.japaneseName(c.name)?.species || []) : [];
  return {card: {...c, ...extraCard}, number_context: {observed_printed_number: {status: "catalog_text_observed"}},
    discovery_facets: species.map(n => ({facet_type: "dex_id", value: DEX_OF[n]})), identity_exception: null,
    variants_at_number: [{card_id: c.card_id, variant: c.variant}, ...siblings.map(v => ({card_id: c.card_id.replace(/:[^:]+$/, ":" + v), variant: v}))], ...extra};
}
const lookup = (c, setName = null, d) => match.lookupPlan(c, setName, d === undefined ? withDetail(c) : d);

test("lookup plans name the exact PokeInvest card for each printing", () => {
  const cases = [
    [card("ja:SV2A:025/165:normal", "ピカチュウ"), "Pikachu #25", "Japanese Scarlet & Violet 151"],
    [card("ja:SV2A:025/165:reverse_masterball", "ピカチュウ"), "Pikachu [Master Ball] #25", "Japanese Scarlet & Violet 151"],
    [card("ja:SV2A:201/165:holo", "リザードンex"), "Charizard ex #201", "Japanese Scarlet & Violet 151"],
    [card("ja:S8B:245/184:holo", "ブラッキーVMAX"), "Umbreon VMAX #245", "Japanese VMAX Climax"],
    [card("ja:SM12A:181/173:holo", "ブラッキー&ダークライGX"), "Umbreon & Darkrai GX #181", "Japanese Tag All Stars"],
    [card("ja:M6A:104/103:holo", "アローラ ナッシー"), "Alolan Exeggutor #104", "Japanese 30th Celebration"],
    [card("ja:E1:016/128:normal_1st_edition", "ピカチュウ"), "Pikachu [1st Edition] #16", "Japanese Expedition Expansion Pack"],
    [card("en:SV03.5:025/165:reverse", "Pikachu"), "Pikachu [Reverse Holo] #25", "Scarlet & Violet 151"],
    [card("en:BASE1:004/102:holo_shadowless_1st_edition", "Charizard"), "Charizard [1st Edition] #4", "Base Set"],
    [card("en:BASE1:004/102:holo_shadowless", "Charizard"), "Charizard [Shadowless] #4", "Base Set"],
    [card("en:BASE1:004/102:holo_unlimited", "Charizard"), "Charizard #4", "Base Set"],
  ];
  for (const [c, name, set] of cases) {
    const plan = lookup(c);
    assert.equal(plan.expectedName, name, c.card_id); assert.equal(plan.set, set, c.card_id);
  }
  // The search carries the printing's words, as the trial needed to reach the Master Ball card.
  assert.deepEqual(lookup(card("ja:SV2A:025/165:reverse_masterball", "ピカチュウ")).queries, ["Pikachu Master Ball 25 Japanese Scarlet & Violet 151", "Pikachu 25 Japanese Scarlet & Violet 151", "Pikachu Master Ball 25", "Pikachu 25"]);
  assert.deepEqual(lookup(card("ja:SV2A:201/165:holo", "リザードンex")).queries, ["Charizard ex 201 Japanese Scarlet & Violet 151", "Charizard ex 201"]);
  // English sets outside the table use the catalog's own set name.
  assert.equal(lookup(card("en:SWSH6:056/198:normal", "Haunter"), "Chilling Reign").set, "Chilling Reign");
});

test("anything that cannot be proved gives no lookup, never a near match", () => {
  const refused = (c, setName) => lookup(c, setName).refused;
  assert.equal(refused(card("ja:SV2A:025/165:reverse_pokeball", "ピカチュウ")), "printing_not_priced_separately");
  assert.equal(refused(card("en:SV03.5:025/165:reverse_cosmos", "Pikachu")), "printing_not_priced_separately");
  assert.equal(refused(card("en:BASE1:004/102:holo_1999_2000_copyright", "Charizard")), "printing_not_priced_separately");
  assert.equal(refused(card("ja:SV4A:001/190:normal", "ピカチュウ")), "set_not_mapped", "Japanese sets are never matched by name");
  assert.equal(refused(card("en:XX1:001/100:normal", "Pikachu")), "set_not_mapped");
  assert.equal(refused(card("ja:SV2A:025/165:normal", "ダークリザードン")), "name_not_mapped", "a form name never borrows the plain species");
  assert.equal(refused(card("ja:SV2A:025/165:normal", "ハルカのピカチュウ")), "name_not_mapped");
  assert.equal(refused(card("ja:SV2A:025/165:normal", "ピカチュウGX&ライチュウ")), "name_not_mapped", "only the last tag-team part carries a suffix");
  assert.equal(refused({...card("en:SVP:001/100:holo", "Pikachu"), collector_number: "SV-P001"}, "SVP Black Star Promos"), "number_not_supported");
  assert.equal(refused({...card("ja:SV2A:025/165:normal", "x"), language: "ko"}), "unsupported_language");
  // Two catalog printings that would ask PokeInvest for the same card: neither gets a number.
  assert.equal(refused(card("en:BASE1:058/102:normal", "Pikachu")), "printing_ambiguous");
  assert.equal(refused(card("en:BASE1:058/102:normal_unlimited", "Pikachu")), "printing_ambiguous");
  // In a set with 1st edition or shadowless prints, a plain record says no edition.
  assert.equal(refused(card("en:BASE1:099/102:holo", "Pikachu")), "edition_not_stated");
  assert.equal(refused(card("ja:E1:016/128:normal", "ピカチュウ")), "edition_not_stated");
  assert.equal(refused({...card("en:BASE1:58/102:normal", "Pikachu"), collector_number: "58/102"}), "printing_ambiguous", "an unpadded number is the same number");
  assert.equal(match.numberKey("058/102"), "58/102");
  // An English catalog name can't carry its own printing bracket or number.
  for (const name of ["Pikachu [Master Ball]", "Pikachu #25", "Pikachu (Reverse)"]) assert.equal(refused(card("en:SV03.5:025/165:normal", name)), "name_not_mapped", name);
  // The catalog's own review state and Pokédex numbers are checked when the route passes them.
  const c = card("ja:SV2A:025/165:normal", "ピカチュウ"), facets = ids => ({...withDetail(c), discovery_facets: ids.map(v => ({facet_type: "dex_id", value: v}))});
  assert.equal(lookup(c, null, facets(["25"])).expectedName, "Pikachu #25");
  const at = (...variants) => withDetail(c, {siblings: variants});
  assert.equal(lookup(c, null, at("reverse_masterball")).expectedName, "Pikachu #25", "the Master Ball mirror has its own bracket");
  // Japanese 151 commons: the product owner relaxed the rule for the Poké Ball mirror only (trial titles showed no mix).
  assert.equal(lookup(c, null, at("reverse_masterball", "reverse_pokeball")).expectedName, "Pikachu #25");
  assert.equal(lookup(c, null, at("reverse_masterball", "reverse_pokeball", "normal_stamped")).refused, "lookalike_not_priced_separately", "any other lookalike still refuses");
  assert.equal(lookup(card("ja:SV2A:025/165:reverse_pokeball", "ピカチュウ"), null, withDetail(card("ja:SV2A:025/165:reverse_pokeball", "ピカチュウ"), {siblings: ["normal"]})).refused, "printing_not_priced_separately", "the mirror itself still gets no number");
  const s8 = card("ja:S8B:100/184:normal", "ブラッキーV");
  assert.equal(lookup(s8, null, withDetail(s8, {siblings: ["reverse_pokeball"]})).refused, "lookalike_not_priced_separately", "other sets are unchanged");
  const holo = card("ja:SV2A:006/165:holo", "リザードンex");
  assert.equal(lookup(holo, null, withDetail(holo, {siblings: ["reverse_pokeball"]})).refused, "lookalike_not_priced_separately", "only the plain printing");
  const en151 = card("en:SV03.5:025/165:normal", "Pikachu");
  assert.equal(lookup(en151, null, withDetail(en151, {siblings: ["reverse_pokeball"]})).refused, "lookalike_not_priced_separately", "English 151 is unchanged");
  assert.equal(lookup(card("ja:SV2A:025/165:reverse_masterball", "ピカチュウ"), null, withDetail(card("ja:SV2A:025/165:reverse_masterball", "ピカチュウ"), {siblings: ["normal", "reverse_pokeball"]})).expectedName, "Pikachu [Master Ball] #25");
  const rev = card("en:SV03.5:025/165:reverse", "Pikachu");
  assert.equal(lookup(rev, null, withDetail(rev, {siblings: ["normal", "reverse_cosmos"]})).refused, "lookalike_not_priced_separately", "a cosmos reverse may sell as [Reverse Holo]");
  assert.equal(lookup(c, null, at("holo")).refused, "printing_ambiguous", "a new sibling on the same bracket is caught live");
  assert.equal(lookup(c, null, at("normal_1st_edition")).refused, "edition_not_stated");
  assert.equal(lookup(c, null, facets(["26"])).refused, "name_not_mapped", "the name and the Pokédex number disagree");
  assert.equal(lookup(c, null, facets([])).refused, "name_not_mapped", "no Pokédex number, no Japanese name match");
  const tag = card("ja:SM12A:181/173:holo", "ブラッキー&ダークライGX");
  assert.equal(lookup(tag, null, {...withDetail(tag), discovery_facets: [{facet_type: "dex_id", value: "491"}, {facet_type: "dex_id", value: "197"}]}).expectedName, "Umbreon & Darkrai GX #181", "tag teams compare species in any order");
  assert.equal(lookup(c, null, {...facets(["25"]), card: {...c, title_review: {status: "source_title_review_pending"}}}).refused, "catalog_identity_unconfirmed");
  for (const status of ["different_text_observed", "reading_hold"]) assert.equal(lookup(c, null, {...facets(["25"]), number_context: {observed_printed_number: {status}}}).refused, "catalog_identity_unconfirmed");
  for (const hold of [{card: {variant_dimension_hold: {reason: "quarantine"}}}, {card: {identity_review: {}}}, {card: {media_availability: {status: "identity_hold"}}}, {identity_exception: {official_printing_type: "prism_star"}}])
    assert.equal(lookup(c, null, withDetail(c, hold)).refused, "catalog_identity_unconfirmed", JSON.stringify(hold));
  assert.equal(lookup(c, null, null).refused, "catalog_detail_missing");
  assert.equal(lookup(c, null, {...withDetail(c), variants_at_number: undefined}).refused, "catalog_detail_missing");
  assert.equal(lookup(c, null, withDetail(card("ja:SV2A:004/165:normal", "ヒトカゲ"))).refused, "catalog_detail_missing", "detail for another card");
});

test("the data tables are modules, so the standalone build never copies them beside the library folder", () => {
  // The image recipe copies src/lib/pokemon over the standalone output; a traced JSON file there nests the folder
  // inside itself and fails the image seal (build bdb55ce5, 22 Nov).
  const dir = path.join(__dirname, "../src/lib/pokemon");
  assert.deepEqual(fs.readdirSync(dir).filter(f => /^pokeinvest.*\.json$/.test(f)), []);
  for (const f of fs.readdirSync(dir).filter(f => /^pokeinvest.*\.cjs$/.test(f))) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), "utf8"), /require\([^)]*\.json["']\)/, f);
});

test("the name tables hold plain species only", () => {
  const {ja, dex} = require("../src/lib/pokemon/pokeinvestNames.cjs");
  for (const [k, v] of [["バドレックス", "Calyrex"], ["メタモン", "Ditto"], ["ポリゴンZ", "Porygon-Z"], ["ニョロトノ", "Politoed"], ["バリヤード", "Mr. Mime"], ["カモネギ", "Farfetch'd"], ["タイプ：ヌル", "Type: Null"], ["メガニウム", "Meganium"], ["ダークライ", "Darkrai"]]) assert.equal(ja[k], v, k);
  for (const form of ["同上", "政治", "メガアブソル", "メガドラミドロ", "ダークリザードン", "はくばバドレックス"]) assert.equal(ja[form], undefined, form);
  assert.ok(Object.keys(ja).every(k => /^[ァ-ヴー・♀♂2ZＺ：]{2,12}$/.test(k)));
  assert.equal(dex["25"], "Pikachu"); assert.equal(dex["422"], "Shellos"); assert.equal(dex["901"], "Ursaluna");
  const printings = require("../src/lib/pokemon/pokeinvestPrintings.cjs");
  assert.ok(printings.edition_sets.includes("en:BASE1") && printings.ambiguous.includes("en:BASE1:58/102"));
});

test("a candidate counts only with the expected set, name, printing and number, and only alone", () => {
  const plan = lookup(card("ja:SV2A:025/165:normal", "ピカチュウ"));
  const c = (id, name, set) => ({id, name, set});
  assert.deepEqual(match.pickCandidate(plan, [c("pi_1", "Pikachu #25", "Scarlet & Violet 151"), c("pi_2", "Pikachu [Master Ball] #25", "Japanese Scarlet & Violet 151"), c("pi_3", "Pikachu #25", "Japanese Scarlet & Violet 151"), c("pi_4", "Pikachu #25", "Korean Scarlet & Violet 151")]), {id: "pi_3"});
  assert.deepEqual(match.pickCandidate(plan, [c("pi_3", "Pikachu #25", "Japanese Scarlet & Violet 151"), c("pi_9", "PIKACHU  #25", "Japanese Scarlet & Violet 151")]), {refused: "ambiguous"});
  assert.deepEqual(match.pickCandidate(plan, [c("pi_2", "Pikachu [Master Ball] #25", "Japanese Scarlet & Violet 151")]), {refused: "not_found"});
  assert.deepEqual(match.pickCandidate(plan, [c("../x", "Pikachu #25", "Japanese Scarlet & Violet 151")]), {refused: "not_found"}, "ids are checked before they reach a URL");
  const ex = lookup(card("ja:SV2A:201/165:holo", "リザードンex"));
  assert.deepEqual(match.pickCandidate(ex, [c("pi_7", "Charizard EX #201", "Japanese Scarlet & Violet 151")]), {id: "pi_7"}, "case differs on PokeInvest");
  // A label Pot doesn't know beside the plain card: the plain card may be the other printing.
  const fallback = lookup(card("en:ECARD1:006/165:holo", "Charizard"), "Expedition Base Set");
  assert.deepEqual(match.pickCandidate(fallback, [c("pi_1", "Charizard #6", "Expedition Base Set"), c("pi_2", "Charizard [Holo] #6", "Expedition Base Set")]), {refused: "printing_ambiguous"});
  assert.deepEqual(match.pickCandidate(fallback, [c("pi_1", "Charizard #6", "Expedition Base Set"), c("pi_2", "Charizard [Reverse Holo] #6", "Expedition Base Set")]), {id: "pi_1"});
  assert.deepEqual(match.pickCandidate(lookup(card("ja:SV2A:151/165:holo", "ミュウex")), [c("pi_5", "Mew ex #151", "Japanese Scarlet & Violet 151"), c("pi_6", "Mewtwo ex #151", "Japanese Scarlet & Violet 151")]), {id: "pi_5"}, "Mewtwo is another name, not a label");
  // A full page from a set Pot hasn't checked may hide a label; a checked set may not.
  const full = Array.from({length: match.SEARCH_LIMIT - 1}, (_, i) => c("pi_9" + i, "Charizard #" + (i + 100), "Other"));
  assert.deepEqual(match.pickCandidate(fallback, [c("pi_1", "Charizard #6", "Expedition Base Set"), ...full]), {refused: "search_incomplete"});
  assert.deepEqual(match.pickCandidate(plan, [c("pi_3", "Pikachu #25", "Japanese Scarlet & Violet 151"), ...full]), {refused: "search_incomplete"}, "a checked set's full page may hide one too");
  // Numbers written another way still count as this card's number.
  const sk = lookup(card("en:SWSH7:095/203:holo", "Pikachu"));
  for (const other of ["Pikachu [Holo] #095", "Pikachu [Holo] #95/203"]) assert.deepEqual(match.pickCandidate(sk, [c("pi_1", "Pikachu #95", "Evolving Skies"), c("pi_2", other, "Evolving Skies")]), {refused: "printing_ambiguous"}, other);
  assert.deepEqual(match.pickCandidate(sk, [c("pi_1", "Pikachu #095", "Evolving Skies")]), {id: "pi_1"});
  assert.deepEqual(match.pickCandidate(sk, [c("pi_1", "Pikachu #95", "Evolving Skies"), c("pi_2", "Pikachu #96", "Evolving Skies")]), {id: "pi_1"});
});

test("a grade gets a number only with 5 or more sales inside 90 days", () => {
  const v = match.referenceValues({ungraded: {median_usd: 12.5, sales: 5, window_days: 90, low_usd: 9, high_usd: 20, newest_sale: {date: "2026-11-20", usd: 12}},
    graded: [{grader: "PSA", grade: "10", median_usd: 300, sales: 4, window_days: 90}, {grader: "PSA", grade: "9", median_usd: 120, sales: 30, window_days: 365},
      {grader: "CGC", grade: "9.5", median_usd: 80, sales: 6, window_days: 30}, {grader: "PSA<script>", grade: "10", median_usd: 1, sales: 9, window_days: 9}]});
  assert.deepEqual(v.map(x => [x.kind, x.company, x.grade, x.enough, x.median_minor]), [["raw", null, null, true, 1250], ["slab", "PSA", "10", false, null], ["slab", "PSA", "9", false, null], ["slab", "CGC", "9.5", true, 8000]]);
  assert.equal(v[1].sales, 4, "a grade below the rule keeps its count");
  const twice = match.referenceValues({graded: [{grader: "PSA", grade: "10", median_usd: 50, sales: 9, window_days: 90}, {grader: "psa", grade: "10", median_usd: 500, sales: 9, window_days: 90}]});
  assert.deepEqual(twice.map(x => [x.company, x.grade, x.enough, x.median_minor, x.sales]), [["PSA", "10", false, null, null]], "two PSA 10 rows show no number");
});

function stubFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, headers: init.headers, redirect: init.redirect, credentials: init.credentials});
    const hit = routes.find(([pattern]) => url.includes(pattern));
    if (!hit) throw Error("unexpected " + url);
    const [, status, body] = hit;
    return new Response(body === undefined ? "" : JSON.stringify(body), {status});
  };
  return {calls, fetchImpl};
}
const env = {POKEMON_POKEINVEST_ENABLED: "true", POKEINVEST_API_KEY: KEY};
const reference = (c, o = {}) => server.reference(c, {detail: withDetail(c), ...o});
const search = {cards: [{id: "pi_62900", name: "Pikachu #25", set: "Japanese Scarlet & Violet 151"}, {id: "pi_28780", name: "Pikachu [Master Ball] #25", set: "Japanese Scarlet & Violet 151"}]};
// Shaped like PokeInvest's real answer in the 22 Nov trial: the set name carries a "Pokemon " prefix.
const prices = {pokeinvest_id: "pi_62900", name: "Pikachu #25", set_name: "Pokemon Japanese Scarlet & Violet 151", page_url: "https://www.pokeinvest.io/card/japanese-scarlet-and-violet-151/pikachu-25",
  ungraded: {median_usd: 0.5, sales: 20, window_days: 90}, graded: [{grader: "PSA", grade: "10", median_usd: 40, sales: 2, window_days: 365}]};

test("server reads search without the key, prices with it, and keeps the answer ten minutes", async () => {
  server._reset();
  const s = stubFetch([["/api/search?", 200, search], ["/api/prices/pi_62900", 200, prices]]);
  let now = Date.parse("2026-11-22T10:00:00Z");
  const c = card("ja:SV2A:025/165:normal", "ピカチュウ");
  const r = await reference(c, {fetchImpl: s.fetchImpl, env, clock: () => now});
  assert.equal(r.status, "matched"); assert.equal(r.pokeinvest.id, "pi_62900"); assert.equal(r.source.attribution, "Prices by PokeInvest");
  assert.equal(r.values[0].median_minor, 50); assert.equal(r.values[1].enough, false);
  assert.equal(s.calls.length, 2);
  assert.ok(s.calls[0].url.startsWith("https://www.pokeinvest.io/api/search?q=Pikachu+25+Japanese+Scarlet+%26+Violet+151&limit=25"));
  assert.equal(s.calls[0].headers["X-API-Key"], undefined, "search is keyless");
  assert.equal(s.calls[1].headers["X-API-Key"], KEY);
  assert.ok(s.calls.every(x => x.redirect === "error" && x.credentials === "omit" && !x.url.includes(KEY)));
  now += 9 * 60000; await reference(c, {fetchImpl: s.fetchImpl, env, clock: () => now}); assert.equal(s.calls.length, 2);
  now += 2 * 60000; await reference(c, {fetchImpl: s.fetchImpl, env, clock: () => now}); assert.equal(s.calls.length, 4);
});

test("the real Japanese 151 search answer gives the plain card, with its [Reverse] and [Master Ball] siblings", async () => {
  // Shaped like PokeInvest's answer to "Pikachu 25 Japanese 151" in the 22 Nov search test.
  const real = [{id: "pi_62900", name: "Pikachu #25", set: "Japanese Scarlet & Violet 151"}, {id: "pi_28780", name: "Pikachu [Master Ball] #25", set: "Japanese Scarlet & Violet 151"}, {id: "pi_28781", name: "Pikachu [Reverse] #25", set: "Japanese Scarlet & Violet 151"}];
  const c = card("ja:SV2A:025/165:normal", "ピカチュウ");
  assert.deepEqual(match.pickCandidate(lookup(c, null, withDetail(c, {siblings: ["reverse_masterball", "reverse_pokeball"]})), real), {id: "pi_62900"});
  const mb = card("ja:SV2A:025/165:reverse_masterball", "ピカチュウ");
  assert.deepEqual(match.pickCandidate(lookup(mb, null, withDetail(mb, {siblings: ["normal", "reverse_pokeball"]})), real), {id: "pi_28780"});
  // The relaxation holds only where PokeInvest lists the Poké Ball mirror as its own [Reverse] card.
  assert.deepEqual(match.pickCandidate(lookup(c, null, withDetail(c, {siblings: ["reverse_masterball", "reverse_pokeball"]})), real.slice(0, 2)), {refused: "lookalike_not_priced_separately"});
  assert.deepEqual(match.pickCandidate(lookup(c, null, withDetail(c, {siblings: ["reverse_masterball"]})), real.slice(0, 2)), {id: "pi_62900"}, "no Poké Ball sibling, nothing required");
  // "[Reverse]" is a known label only in Japanese 151.
  const other = lookup(card("ja:S8B:101/184:holo", "ブラッキーVMAX"));
  assert.deepEqual(match.pickCandidate(other, [{id: "pi_1", name: "Umbreon VMAX #101", set: "Japanese VMAX Climax"}, {id: "pi_2", name: "Umbreon VMAX [Reverse] #101", set: "Japanese VMAX Climax"}]), {refused: "printing_ambiguous"});
});

test("a full page on the narrowest search refuses at once, and an unmatched printing tries all four searches", async () => {
  server._reset();
  const full = Array.from({length: 25}, (_, i) => ({id: "pi_" + (900 + i), name: "Pikachu #" + (100 + i), set: "Japanese Scarlet & Violet 151"}));
  const a = stubFetch([["/api/search?", 200, {cards: full}]]);
  const r = await reference(card("ja:SV2A:201/165:holo", "リザードンex"), {fetchImpl: a.fetchImpl, env});
  assert.equal(r.reason, "search_incomplete"); assert.equal(a.calls.length, 1);
  server._reset();
  const b = stubFetch([["/api/search?", 200, {cards: []}]]);
  const m = await reference(card("ja:SV2A:025/165:reverse_masterball", "ピカチュウ"), {fetchImpl: b.fetchImpl, env});
  assert.equal(m.reason, "not_found"); assert.equal(b.calls.length, 4); assert.ok(b.calls.every(x => x.url.includes("/api/search?") && !x.headers["X-API-Key"]));
});

test("a printing's own words come first, then the plain search, both without the key", async () => {
  server._reset();
  const calls = [], mb = {pokeinvest_id: "pi_28780", name: "Pikachu [Master Ball] #25", set_name: "Pokemon Japanese Scarlet & Violet 151", ungraded: {median_usd: 30, sales: 6, window_days: 90}, graded: []};
  const fetchImpl = async (url, init) => { calls.push({url, key: init.headers["X-API-Key"]});
    if (url.includes("q=Pikachu+Master+Ball+25")) return new Response(JSON.stringify({cards: []}), {status: 200});
    if (url.includes("/api/search?")) return new Response(JSON.stringify(search), {status: 200});
    return new Response(JSON.stringify(mb), {status: 200}); };
  const r = await reference(card("ja:SV2A:025/165:reverse_masterball", "ピカチュウ"), {fetchImpl, env});
  assert.equal(r.status, "matched"); assert.equal(r.values[0].median_minor, 3000);
  assert.deepEqual(calls.map(c => [c.url.replace(/&limit=25$/, "").replace("https://www.pokeinvest.io", ""), !!c.key]), [["/api/search?q=Pikachu+Master+Ball+25+Japanese+Scarlet+%26+Violet+151", false], ["/api/search?q=Pikachu+25+Japanese+Scarlet+%26+Violet+151", false], ["/api/prices/pi_28780", true]]);
});

test("no match is an answer, not an error, and makes no keyed call", async () => {
  server._reset();
  const s = stubFetch([["/api/search?", 200, {cards: [{id: "pi_1", name: "Pikachu #25", set: "Korean Scarlet & Violet 151"}]}]]);
  const r = await reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: s.fetchImpl, env});
  assert.equal(r.status, "no_match"); assert.equal(r.reason, "not_found"); assert.equal(r.values, undefined); assert.equal(s.calls.length, 2, "the set-name search, then the plain one");
  const none = stubFetch([]);
  const p = await reference(card("ja:SV2A:025/165:reverse_pokeball", "ピカチュウ"), {fetchImpl: none.fetchImpl, env});
  assert.equal(p.reason, "printing_not_priced_separately"); assert.equal(none.calls.length, 0);
});

test("the price answer must describe the requested card, and concurrent reads share one call", async () => {
  server._reset();
  const other = stubFetch([["/api/search?", 200, search], ["/api/prices/", 200, {...prices, name: "Pikachu [Master Ball] #25"}]]);
  assert.equal((await reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: other.fetchImpl, env})).status, "no_match");
  server._reset();
  const wrongSet = stubFetch([["/api/search?", 200, search], ["/api/prices/", 200, {...prices, set_name: "Pokemon Korean Scarlet & Violet 151"}]]);
  assert.equal((await reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: wrongSet.fetchImpl, env})).status, "no_match");
  server._reset();
  const s = stubFetch([["/api/search?", 200, search], ["/api/prices/", 200, prices]]), c = card("ja:SV2A:025/165:normal", "ピカチュウ");
  const all = await Promise.all([1, 2, 3].map(() => reference(c, {fetchImpl: s.fetchImpl, env})));
  assert.equal(s.calls.length, 2); assert.ok(all.every(r => r === all[0]));
});

test("a rejected key switches reads off for the day, and a broken body is a logged failure", async () => {
  server._reset();
  const warn = console.warn, lines = []; console.warn = l => lines.push(l);
  try {
    const now = Date.parse("2026-11-22T10:00:00Z");
    const bad = stubFetch([["/api/search?", 200, search], ["/api/prices/", 401, {error: "Missing, unknown or exhausted key"}]]);
    await assert.rejects(reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: bad.fetchImpl, env, clock: () => now}), {code: "pokeinvest_unavailable"});
    await assert.rejects(reference(card("ja:SV2A:004/165:normal", "ヒトカゲ"), {fetchImpl: stubFetch([["/api/search?", 200, {cards: [{id: "pi_62816", name: "Charmander #4", set: "Japanese Scarlet & Violet 151"}]}]]).fetchImpl, env, clock: () => now}), {code: "pokeinvest_unavailable"});
    assert.match(lines.join("\n"), /"outcome":"key_rejected"/);
    server._reset(); lines.length = 0;
    const broken = async () => new Response(new ReadableStream({start(c) { c.enqueue(new TextEncoder().encode("{")); c.error(Error("reset")); }}), {status: 200});
    await assert.rejects(reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: broken, env}), {code: "pokeinvest_unavailable"});
    assert.match(lines[0], /"outcome":"body"/);
  } finally { console.warn = warn; }
});

test("refusals log status only, a foreign page link is dropped, and the daily cap holds", async () => {
  server._reset();
  const warn = console.warn, lines = []; console.warn = l => lines.push(l);
  try {
    const limited = stubFetch([["/api/search?", 429, {error: "secret body"}]]);
    await assert.rejects(reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: limited.fetchImpl, env}), {code: "pokeinvest_rate_limited"});
    assert.equal(lines.length, 1); assert.deepEqual(Object.keys(JSON.parse(lines[0])), ["kind", "call", "outcome", "http", "duration_ms"]);
    assert.ok(!lines[0].includes("secret body") && !lines[0].includes(KEY));
  } finally { console.warn = warn; }
  server._reset();
  const foreign = stubFetch([["/api/search?", 200, search], ["/api/prices/", 200, {...prices, page_url: "https://evil.example/x"}]]);
  assert.equal((await reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: foreign.fetchImpl, env})).pokeinvest.page_url, null);
  server._reset();
  const many = stubFetch([["/api/search?", 200, {cards: [{id: "pi_62900", name: "Pikachu #25", set: "Japanese Scarlet & Violet 151"}]}], ["/api/prices/", 200, prices]]);
  const now = Date.parse("2026-11-22T10:00:00Z");
  for (let i = 0; i < server.DAILY_KEYED; i++) await reference({...card("ja:SV2A:025/165:normal", "ピカチュウ"), card_id: "ja:SV2A:025/165:normal#" + i}, {fetchImpl: many.fetchImpl, env, clock: () => now});
  await assert.rejects(reference({...card("ja:SV2A:025/165:normal", "ピカチュウ"), card_id: "ja:SV2A:025/165:normal#x"}, {fetchImpl: many.fetchImpl, env, clock: () => now}), {code: "pokeinvest_daily_limit"});
  await reference({...card("ja:SV2A:025/165:normal", "ピカチュウ"), card_id: "ja:SV2A:025/165:normal#y"}, {fetchImpl: many.fetchImpl, env, clock: () => now + 86400000});
});

function betaEnv(extra = {}) {
  return {POKEMON_CREATOR_BETA_MODE: "true", K_SERVICE: "pot-beta-app", GOOGLE_CLOUD_PROJECT: "pivota-prod", POKEMON_CREATOR_GOOGLE_ONLY: "true", POKEMON_CREATOR_STATE_DRIVER: "gcs",
    POKEMON_CREATOR_STATE_BUCKET: "pivota-prod-pot-beta-state-388293626878", POKEMON_CREATOR_STATE_NAMESPACE: "beta-v1", POKEMON_CREATOR_IMAGE_DRIVER: "gcs",
    POKEMON_CREATOR_IMAGE_BUCKET: "pivota-prod-pot-beta-media-388293626878", POKEMON_CREATOR_IMAGE_NAMESPACE: "ui-20261013-full-ea57651c",
    POKEMON_CREATOR_CATALOG_URL: "https://pokemon-commerce-index-beta-388293626878.us-west1.run.app", POKEMON_CREATOR_CATALOG_AUDIENCE: "https://pokemon-commerce-index-beta-gpx4jyrubq-uw.a.run.app",
    POKEMON_COMMERCE_BETA_CRAWL: "snkrdunk_readonly_v1", POKEMON_COMMERCE_MANAGED_SIDECAR: "true", POKEMON_COMMERCE_CRAWL_ENABLED: "true",
    ...Object.fromEntries(["POKEMON_CREATOR_TEST_MODE", "POKEMON_CREATOR_SYNTHETIC_DEMO", "POKEMON_CREATOR_MANUAL_RESEARCH", "POKEMON_PHYSICAL_FIXTURE_ENABLED", "POKEMON_COMMERCE_FIXTURE", "POKEMON_COMMERCE_BNS_ENABLED", "POKEMON_COMMERCE_PSA_ENABLED", "POKEMON_COMMERCE_BNS_URL_PREVIEW"].map(k => [k, "false"])), ...extra};
}

test("the flag is exact, needs the read-only beta and a well-formed key, and a key never sits beside a switched-off flag", () => {
  assert.ok(betaScope(betaEnv()));
  assert.equal(server.enabled(betaEnv()), false);
  assert.equal(server.enabled(betaEnv({POKEMON_POKEINVEST_ENABLED: "false"})), false);
  assert.equal(server.enabled(betaEnv({POKEMON_POKEINVEST_ENABLED: "true", POKEINVEST_API_KEY: KEY})), true);
  assert.throws(() => server.enabled(betaEnv({POKEMON_POKEINVEST_ENABLED: "true"})), {code: "pokeinvest_not_configured"});
  assert.throws(() => server.enabled(betaEnv({POKEMON_POKEINVEST_ENABLED: "yes", POKEINVEST_API_KEY: KEY})), /invalid_beta_configuration|invalid_pokeinvest_configuration/);
  assert.throws(() => betaScope(betaEnv({POKEINVEST_API_KEY: KEY})), /invalid_beta_configuration/);
  assert.throws(() => server.enabled({POKEMON_POKEINVEST_ENABLED: "true", POKEINVEST_API_KEY: KEY}), {code: "pokeinvest_private_scope_required"});
  const runtime = fs.readFileSync(path.join(__dirname, "../cloud/pokemon/runtime/runtime.cjs"), "utf8");
  const strip=runtime.indexOf("delete sidecarEnv.POKEINVEST_API_KEY;");
  const start=runtime.indexOf('require("./commerce-sidecar.cjs").start(root, sidecarEnv)');
  assert.ok(strip>=0&&start>strip, "all sidecars receive the scrubbed environment");
  assert.match(require("../cloud/pokemon/runtime/api-path.cjs").apiPattern.source, /read-certificate\|reference\)/);
  // The beta proxy lets the read-only crawl modes reach it (otherwise testers get browsing_beta_only).
  assert.match(runtime, /beta\.readOnlyCrawl&&\[[^\]]*"\/api\/creator-agent\/pokemon-collector\/commerce\/reference"\]\.includes\(req\.url\)/);
});

function routeHarness({enabled = true} = {}) {
  const calls = [], m = {exports: {}};
  const body = fs.readFileSync(path.join(__dirname, "../src/app/api/creator-agent/pokemon-collector/commerce/[operation]/route.ts"), "utf8");
  const code = ts.transpileModule(body, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  const history = new Proxy({}, {get() { return () => { calls.push("PERSISTENCE"); throw Error("must not persist"); }; }});
  vm.runInNewContext(code, {module: m, exports: m.exports, Buffer, AbortSignal, Error, require(id) {
    if (id === "node:crypto") return require(id);
    if (id === "next/server") return {NextResponse: {json: (value, options) => ({value, ...options})}};
    if (id === "@/lib/pokemon/demoRuntime") return {requestAllowed: () => true, demoCookieName: () => "session", validDemoSession: async () => true, demoRuntime: () => ({directory: "synthetic", chats: history})};
    if (id === "@/lib/pokemon/commerceHistory.cjs") return history;
    if (id === "@/lib/pokemon/commerceRun.cjs") return {runCommerce: () => { calls.push("PERSISTENCE"); throw Error("must not run"); }};
    if (id === "@/lib/pokemon/syntheticDemo.cjs") return {manualResearchEnabled: () => false, syntheticEnabled: () => false};
    if (id === "@/lib/pokemon/pokeinvestServer.cjs") return {enabled: () => enabled, reference: async (c, o) => { calls.push(["reference", c.card_id, o.setName]); return {schema: "pot.sold-reference.v1", card_id: c.card_id, status: "no_match"}; }};
    if (id === "@/lib/pokemon/liveCatalog.cjs") return {liveCatalog: () => ({card: async cid => { calls.push("anchor"); return {card: card(cid, "ピカチュウ"), set: {name: "ポケモンカード151"}}; }})};
    if (id.startsWith("@/lib/")) return require(path.resolve(__dirname, "../src/lib", id.slice(6)));
    throw Error("Unexpected dependency " + id);
  }});
  const req = payload => ({headers: new Headers(), nextUrl: {search: ""}, cookies: {get: () => ({value: "s"})}, signal: new AbortController().signal,
    body: new ReadableStream({start(c) { c.enqueue(Buffer.from(JSON.stringify(payload))); c.close(); }})});
  return {calls, post: payload => m.exports.POST(req(payload), {params: Promise.resolve({operation: "reference"})})};
}

test("the reference route anchors on the catalog card and never touches chat history", async () => {
  const h = routeHarness(), r = await h.post({card_id: "ja:SV2A:025/165:normal"});
  assert.equal(r.status, 200); assert.equal(r.headers["Cache-Control"], "no-store");
  assert.deepEqual(h.calls, ["anchor", ["reference", "ja:SV2A:025/165:normal", "ポケモンカード151"]]);
  for (const bad of [{card_id: "ja:SV2A:025/165:normal", conversation: {id: "x"}}, {card_id: 5}, []]) {
    const b = routeHarness(), v = await b.post(bad); assert.equal(v.status, 400); assert.deepEqual(b.calls, []);
  }
  const off = routeHarness({enabled: false}), v = await off.post({card_id: "ja:SV2A:025/165:normal"});
  assert.equal(v.status, 403); assert.deepEqual(off.calls, []);
});

function panel(props) {
  const file = path.join(__dirname, "../src/components/creator/pokemon/shopper/SoldReferencePanel.tsx"), m = {exports: {}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText,
    {module: m, exports: m.exports, require(id) { if (id === "react") return React; if (id === "react/jsx-runtime") return require(id); if (id.endsWith(".css")) return {__esModule: true, default: new Proxy({}, {get: (_, k) => String(k)})}; throw Error("Unexpected dependency " + id); }});
  return renderToStaticMarkup(React.createElement(m.exports.default, props));
}
const base = {schema: "pot.sold-reference.v1", card_id: "ja:SV2A:025/165:normal", checked_at: "2026-11-22T10:00:00Z", currency: "USD", basis: "completed_sales", rule: {min_sales: 5, max_window_days: 90}, source: {name: "PokeInvest", attribution: "Prices by PokeInvest", url: "https://www.pokeinvest.io"}};

test("the panel shows sold medians with their sale counts, says too few, and always credits PokeInvest", () => {
  const html = panel({pending: false, error: "", requestedPsaGrade: "10", reference: {...base, status: "matched", pokeinvest: {id: "pi_1", name: "Pikachu #25", set: "Japanese Scarlet & Violet 151", page_url: "https://www.pokeinvest.io/card/a/b"},
    values: [{kind: "raw", company: null, grade: null, enough: true, sales: 20, window_days: 90, median_minor: 1250, low_minor: null, high_minor: null, newest_sale: null},
      {kind: "slab", company: "PSA", grade: "10", enough: false, sales: 2, window_days: 365, median_minor: null, low_minor: null, high_minor: null, newest_sale: null}]}});
  assert.match(html, /\$12\.50/); assert.match(html, /median of 20 sales · 90 days/); assert.match(html, /Not enough sales in the last 90 days \(2 in the last year\)/); assert.match(html, /your grade/); assert.match(html, /opens in a new tab/);
  assert.match(html, /Prices by PokeInvest/); assert.match(html, /href="https:\/\/www\.pokeinvest\.io"/); assert.match(html, /Seller asks below are not sales/);
  assert.match(html, /class="asked"/, "the requested grade is marked");
  const words = html.replace(/PokeInvest|pokeinvest\.io/g, "");
  for (const word of [/\bworth\b/i, /\bvalue\b/i, /bargain/i, /good deal/i, /invest/i]) assert.doesNotMatch(words, word);
  const none = panel({pending: false, error: "", reference: {...base, status: "no_match", reason: "printing_not_priced_separately"}});
  assert.match(none, /doesn’t price this printing separately/); assert.match(none, /Prices by PokeInvest/);
  assert.equal(panel({pending: false, error: "", reference: null}), "");
  const src = fs.readFileSync(path.join(__dirname, "../src/components/creator/pokemon/shopper/SoldReferencePanel.tsx"), "utf8"), match_ = fs.readFileSync(path.join(__dirname, "../src/lib/pokemon/pokeinvestMatch.cjs"), "utf8");
  for (const reason of new Set([...match_.matchAll(/refused: "([a-z_]+)"/g)].map(m => m[1]))) assert.ok(src.includes(reason + ":"), "the panel explains " + reason);
});

test("the real hook shows each card only its own answer, and an error only under the card that failed", async () => {
  const harness = require("./helpers/shopifyHookHarness.cjs");
  let fail = false;
  const answer = id => ({...base, card_id: id, status: "no_match", reason: "not_found"});
  const h = harness("shopper/useSoldReference.ts", {props: {enabled: true, transport: async (op, payload) => { assert.equal(op, "commerce/reference"); assert.deepEqual(Object.keys(payload), ["card_id"]); if (fail) throw Error("down"); return answer(payload.card_id); }}});
  await h.settle();
  await h.value.load("ja:SV2A:025/165:normal"); await h.settle();
  assert.equal(h.value.forCard("ja:SV2A:025/165:normal").reference.card_id, "ja:SV2A:025/165:normal");
  assert.equal(h.value.forCard("ja:SV2A:004/165:normal").reference, null, "another card never sees it");
  fail = true; await h.value.load("ja:SV2A:004/165:normal"); await h.settle();
  assert.equal(h.value.forCard("ja:SV2A:004/165:normal").error, "Sold prices could not be checked right now.");
  assert.equal(h.value.forCard("ja:SV2A:025/165:normal").error, "", "the failure belongs to the card that failed");
  assert.equal(h.value.forCard(undefined).error, "");
  const wrong = harness("shopper/useSoldReference.ts", {props: {enabled: true, transport: async () => answer("ja:SV2A:999/165:normal")}});
  await wrong.settle(); await wrong.value.load("ja:SV2A:025/165:normal"); await wrong.settle();
  assert.equal(wrong.value.forCard("ja:SV2A:025/165:normal").reference, null); assert.match(wrong.value.forCard("ja:SV2A:025/165:normal").error, /could not be checked/);
  const off = harness("shopper/useSoldReference.ts", {props: {enabled: false, transport: async () => { throw Error("must not call"); }}});
  await off.settle(); await off.value.load("ja:SV2A:025/165:normal"); await off.settle(); assert.equal(off.value.forCard("ja:SV2A:025/165:normal").pending, false);
});

test("edition selection and historical chart render exact dated points, a readable table and useful empty states", () => {
  const props={pending:false,error:"",standalone:true,onRead(){}};
  const reference={...base,card_id:"en:BASE5:021/082:normal",edition_choices:["first","unlimited"]};
  const choice=panel({...props,reference:{...reference,status:"no_match",reason:"edition_not_stated"}});
  assert.match(choice,/Edition for sales history/);assert.match(choice,/Choose an edition/);
  for(const unavailable of [
    panel({...props,reference:{...reference,status:"no_match",reason:"edition_not_stated",edition_choices:[]}}),
    panel({...props,onRead:undefined,reference:{...reference,status:"no_match",reason:"edition_not_stated"}})
  ]){
    assert.doesNotMatch(unavailable,/Choose an edition|Edition for sales history/);
    assert.match(unavailable,/doesn’t identify an edition/);
  }
  assert.match(choice,/1st Edition/);assert.match(choice,/Unlimited/);assert.doesNotMatch(choice,/<svg/);
  const matched={...reference,status:"matched",edition:"first",history:{grade:"PSA 9",points:[]}};
  const empty=panel({...props,reference:matched});
  assert.match(empty,/No dated PSA 9/);assert.doesNotMatch(empty,/<svg/);
  const sample={date:"2026-10-08",price_minor:24500,sales:7,window_days:90};
  const one=panel({...props,reference:{...matched,history:{grade:"PSA 9",points:[sample]}}});
  assert.match(one,/One reported date/);assert.match(one,/2026-10-08/);assert.doesNotMatch(one,/<svg/);
  const chart=panel({...props,reference:{...matched,history:{grade:"PSA 9",points:[sample,{...sample,date:"2026-10-29",price_minor:25350}]}}});
  assert.match(chart,/PSA 9.*historical weekly medians/);assert.match(chart,/<table/);
  assert.match(chart,/2026-10-29/);assert.match(chart,/\$253\.50/);assert.match(chart,/Prices by PokeInvest/);
  assert.equal((chart.match(/<circle/g)||[]).length,2);
});

test("history controls send the explicit edition and reject a mismatched provider grade response",async()=>{
  const harness=require("./helpers/shopifyHookHarness.cjs");
  const cid="en:BASE5:021/082:normal";
  const calls=[];
  let wrong=false;
  const h=harness("shopper/useSoldReference.ts",{props:{enabled:true,transport:async(op,payload)=>{
    calls.push([op,payload]);
    return {...base,card_id:cid,status:"matched",edition:payload.edition,
      history:{grade:wrong?"PSA 8":payload.history_grade,points:[]}};
  }}});
  await h.settle();
  await h.value.forCard(cid).onRead({edition:"first",history_grade:"PSA 9"});await h.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])),["commerce/reference",{card_id:cid,edition:"first",history_grade:"PSA 9"}]);
  assert.equal(h.value.forCard(cid).reference.history.grade,"PSA 9");
  wrong=true;
  await h.value.forCard(cid).onRead({edition:"unlimited",history_grade:"PSA 10"});await h.settle();
  assert.ok(h.value.forCard(cid).error);
  assert.equal(h.value.forCard(cid).reference.edition,"first");
});
