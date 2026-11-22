"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript"), React = require("react");
const {renderToStaticMarkup} = require("react-dom/server");
const match = require("../src/lib/pokemon/pokeinvestMatch.cjs");
const server = require("../src/lib/pokemon/pokeinvestServer.cjs");
const {betaScope} = require("../src/lib/pokemon/betaScope.cjs");

const card = (card_id, name) => { const [language, set_code, collector_number, variant] = card_id.split(":"); return {card_id, language, set_code, collector_number, variant, name}; };
const KEY = "pk_test_0123456789abcdef";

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
    const plan = match.lookupPlan(c);
    assert.equal(plan.expectedName, name, c.card_id); assert.equal(plan.set, set, c.card_id);
  }
  // English sets outside the table use the catalog's own set name.
  assert.equal(match.lookupPlan(card("en:SWSH6:056/198:normal", "Haunter"), "Chilling Reign").set, "Chilling Reign");
});

test("anything that cannot be proved gives no lookup, never a near match", () => {
  const refused = (c, setName) => match.lookupPlan(c, setName).refused;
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
});

test("a candidate counts only with the expected set, name, printing and number, and only alone", () => {
  const plan = match.lookupPlan(card("ja:SV2A:025/165:normal", "ピカチュウ"));
  const c = (id, name, set) => ({id, name, set});
  assert.deepEqual(match.pickCandidate(plan, [c("pi_1", "Pikachu #25", "Scarlet & Violet 151"), c("pi_2", "Pikachu [Master Ball] #25", "Japanese Scarlet & Violet 151"), c("pi_3", "Pikachu #25", "Japanese Scarlet & Violet 151"), c("pi_4", "Pikachu #25", "Korean Scarlet & Violet 151")]), {id: "pi_3"});
  assert.deepEqual(match.pickCandidate(plan, [c("pi_3", "Pikachu #25", "Japanese Scarlet & Violet 151"), c("pi_9", "PIKACHU  #25", "Japanese Scarlet & Violet 151")]), {refused: "ambiguous"});
  assert.deepEqual(match.pickCandidate(plan, [c("pi_2", "Pikachu [Master Ball] #25", "Japanese Scarlet & Violet 151")]), {refused: "not_found"});
  assert.deepEqual(match.pickCandidate(plan, [c("../x", "Pikachu #25", "Japanese Scarlet & Violet 151")]), {refused: "not_found"}, "ids are checked before they reach a URL");
  const ex = match.lookupPlan(card("ja:SV2A:201/165:holo", "リザードンex"));
  assert.deepEqual(match.pickCandidate(ex, [c("pi_7", "Charizard EX #201", "Japanese Scarlet & Violet 151")]), {id: "pi_7"}, "case differs on PokeInvest");
});

test("a grade gets a number only with 5 or more sales inside 90 days", () => {
  const v = match.referenceValues({ungraded: {median_usd: 12.5, sales: 5, window_days: 90, low_usd: 9, high_usd: 20, newest_sale: {date: "2026-11-20", usd: 12}},
    graded: [{grader: "PSA", grade: "10", median_usd: 300, sales: 4, window_days: 90}, {grader: "PSA", grade: "9", median_usd: 120, sales: 30, window_days: 365},
      {grader: "CGC", grade: "9.5", median_usd: 80, sales: 6, window_days: 30}, {grader: "PSA<script>", grade: "10", median_usd: 1, sales: 9, window_days: 9}]});
  assert.deepEqual(v.map(x => [x.kind, x.company, x.grade, x.enough, x.median_minor]), [["raw", null, null, true, 1250], ["slab", "PSA", "10", false, null], ["slab", "PSA", "9", false, null], ["slab", "CGC", "9.5", true, 8000]]);
  assert.equal(v[1].sales, 4, "a grade below the rule keeps its count");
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
const search = {cards: [{id: "pi_62900", name: "Pikachu #25", set: "Japanese Scarlet & Violet 151"}, {id: "pi_28780", name: "Pikachu [Master Ball] #25", set: "Japanese Scarlet & Violet 151"}]};
const prices = {pokeinvest_id: "pi_62900", name: "Pikachu #25", page_url: "https://www.pokeinvest.io/card/japanese-scarlet-and-violet-151/pikachu-25",
  ungraded: {median_usd: 0.5, sales: 20, window_days: 90}, graded: [{grader: "PSA", grade: "10", median_usd: 40, sales: 2, window_days: 365}]};

test("server reads search without the key, prices with it, and keeps the answer ten minutes", async () => {
  server._reset();
  const s = stubFetch([["/api/search?", 200, search], ["/api/prices/pi_62900", 200, prices]]);
  let now = Date.parse("2026-11-22T10:00:00Z");
  const c = card("ja:SV2A:025/165:normal", "ピカチュウ");
  const r = await server.reference(c, {fetchImpl: s.fetchImpl, env, clock: () => now});
  assert.equal(r.status, "matched"); assert.equal(r.pokeinvest.id, "pi_62900"); assert.equal(r.source.attribution, "Prices by PokeInvest");
  assert.equal(r.values[0].median_minor, 50); assert.equal(r.values[1].enough, false);
  assert.equal(s.calls.length, 2);
  assert.ok(s.calls[0].url.startsWith("https://www.pokeinvest.io/api/search?q=Pikachu+25&limit=25"));
  assert.equal(s.calls[0].headers["X-API-Key"], undefined, "search is keyless");
  assert.equal(s.calls[1].headers["X-API-Key"], KEY);
  assert.ok(s.calls.every(x => x.redirect === "error" && x.credentials === "omit" && !x.url.includes(KEY)));
  now += 9 * 60000; await server.reference(c, {fetchImpl: s.fetchImpl, env, clock: () => now}); assert.equal(s.calls.length, 2);
  now += 2 * 60000; await server.reference(c, {fetchImpl: s.fetchImpl, env, clock: () => now}); assert.equal(s.calls.length, 4);
});

test("no match is an answer, not an error, and makes no keyed call", async () => {
  server._reset();
  const s = stubFetch([["/api/search?", 200, {cards: [{id: "pi_1", name: "Pikachu #25", set: "Korean Scarlet & Violet 151"}]}]]);
  const r = await server.reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: s.fetchImpl, env});
  assert.equal(r.status, "no_match"); assert.equal(r.reason, "not_found"); assert.equal(r.values, undefined); assert.equal(s.calls.length, 1);
  const none = stubFetch([]);
  const p = await server.reference(card("ja:SV2A:025/165:reverse_pokeball", "ピカチュウ"), {fetchImpl: none.fetchImpl, env});
  assert.equal(p.reason, "printing_not_priced_separately"); assert.equal(none.calls.length, 0);
});

test("refusals log status only, a foreign page link is dropped, and the daily cap holds", async () => {
  server._reset();
  const warn = console.warn, lines = []; console.warn = l => lines.push(l);
  try {
    const limited = stubFetch([["/api/search?", 429, {error: "secret body"}]]);
    await assert.rejects(server.reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: limited.fetchImpl, env}), {code: "pokeinvest_rate_limited"});
    assert.equal(lines.length, 1); assert.deepEqual(Object.keys(JSON.parse(lines[0])), ["kind", "call", "outcome", "http", "duration_ms"]);
    assert.ok(!lines[0].includes("secret body") && !lines[0].includes(KEY));
  } finally { console.warn = warn; }
  server._reset();
  const foreign = stubFetch([["/api/search?", 200, search], ["/api/prices/", 200, {...prices, page_url: "https://evil.example/x"}]]);
  assert.equal((await server.reference(card("ja:SV2A:025/165:normal", "ピカチュウ"), {fetchImpl: foreign.fetchImpl, env})).pokeinvest.page_url, null);
  server._reset();
  const many = stubFetch([["/api/search?", 200, {cards: [{id: "pi_62900", name: "Pikachu #25", set: "Japanese Scarlet & Violet 151"}]}], ["/api/prices/", 200, prices]]);
  const now = Date.parse("2026-11-22T10:00:00Z");
  for (let i = 0; i < server.DAILY_KEYED; i++) await server.reference({...card("ja:SV2A:025/165:normal", "ピカチュウ"), card_id: "ja:SV2A:025/165:normal#" + i}, {fetchImpl: many.fetchImpl, env, clock: () => now});
  await assert.rejects(server.reference({...card("ja:SV2A:025/165:normal", "ピカチュウ"), card_id: "ja:SV2A:025/165:normal#x"}, {fetchImpl: many.fetchImpl, env, clock: () => now}), {code: "pokeinvest_daily_limit"});
  await server.reference({...card("ja:SV2A:025/165:normal", "ピカチュウ"), card_id: "ja:SV2A:025/165:normal#y"}, {fetchImpl: many.fetchImpl, env, clock: () => now + 86400000});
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
  assert.match(runtime, /delete sidecarEnv\.POKEINVEST_API_KEY;\nconst commerce = require\("\.\/commerce-sidecar\.cjs"\)\.start\(root, sidecarEnv\)/, "the sidecar never receives the key");
  assert.match(require("../cloud/pokemon/runtime/api-path.cjs").apiPattern.source, /read-certificate\|reference\)/);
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
  assert.match(html, /\$12\.50/); assert.match(html, /median of 20 sales · 90 days/); assert.match(html, /Too few recent sales \(2 in 1 year\)/);
  assert.match(html, /Prices by PokeInvest/); assert.match(html, /href="https:\/\/www\.pokeinvest\.io"/); assert.match(html, /Seller asks below are not sales/);
  assert.match(html, /class="asked"/, "the requested grade is marked");
  const words = html.replace(/PokeInvest|pokeinvest\.io/g, "");
  for (const word of [/\bworth\b/i, /\bvalue\b/i, /bargain/i, /good deal/i, /invest/i]) assert.doesNotMatch(words, word);
  const none = panel({pending: false, error: "", reference: {...base, status: "no_match", reason: "printing_not_priced_separately"}});
  assert.match(none, /doesn&#x27;t price this printing separately/); assert.match(none, /Prices by PokeInvest/);
  assert.equal(panel({pending: false, error: "", reference: null}), "");
});
