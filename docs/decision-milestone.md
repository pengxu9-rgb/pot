# Pot decision milestone

## Bounded acceptance set

Use four catalog printings across Pikachu and Charizard ex. All seller records, copy IDs, asks, observation times and certificate outcomes are synthetic. Use a Japanese Pikachu slab to compare two same-printing offers, a raw selection as a separate comparison, a duplicate, a stale observation, a grade mismatch, a certificate conflict, a wrong-language listing and an unresolved candidate. An English printing stays resolved with zero supply. A denied source, arbitrary URL, and source imagery must never cross either response boundary.

Check equivalent UI API and MCP evidence, explicit printing and offer choices, budget basis and currency, recovery, optimistic revisions, object ownership, scope and unknown delivery costs. For execution, check bound one-time approval, expiry, material changes, concurrent replays and uncertain outcomes followed by reconciliation. Run the inherited comparison, recovery and deletion suites. Report fixture precision and coverage with their denominators.

## Repository and runtime

GitHub identifies [Pot](https://github.com/pengxu9-rgb/pot) as a separate private repository. The local baseline combines the shopper release at `f294a25` with the eBay safeguards from the verified main-line PR head `e349444`, whose merge on main is `2c1a16d`. The common baseline was `98bfdef`. The isolated local integration retains the release shopper stop handler and Shopify-choice validation alongside the eBay unavailable-history handling, sealed state, and two-source beta allowlist. [eBay restore availability change](https://github.com/pengxu9-rgb/pot/commit/2c1a16deed611e80f90a6aef7aba1b820937e557)

The inherited Next.js pages and routes live under `src/app/creator/pokemon-collector` and `src/app/api/creator-agent/pokemon-collector`. The runtime proxy in `cloud/pokemon/runtime` admits the private shopper routes and binds the IAP principal to its server session. Pot keeps chat, bookmarks, and related account state in owner-scoped stores with GCS in the beta profile. The primary catalog is a separately configured private service called with a server identity. The public status of the upstream source repository does not grant access to that catalog or its artwork. I inspected the index checkout at `b6b8a6a`, including its separate catalog, matching, source policy, and URL-to-quote implementation. [Pokémon Commerce Index at the inspected commit](https://github.com/pengxu9-rgb/pokemon-commerce-index/tree/b6b8a6a03d542717f3deb38a2caae0246fa9ecda)

The Python commerce sidecar owns seller research, listing evidence, certificate checks and BNS quote preview. Existing Pot uses an outbound Shopify Catalog MCP client. I found no inbound Pot MCP server or white-label administration in the inspected release. Existing release docs and prior IAP, closed receiver and candidate receipts describe earlier deployments and checks. This milestone was exercised locally, including the compiled Next build. I did not revalidate the current production image, live catalog, marketplace calls, or partner endpoints.

The fixture desk mounts inside the existing shopper route under a local-only opt-in. The UI transport, JSON API and MCP call `decision/service.cjs` and use the same proposal calculation. The fixture resolver uses the existing exact-card request grammar and a four-printing allowlist. The proposal reuses `comparisonQuality`, `offerEvidence`, and `certificateRecordView`. Pot’s local journal records fixed comparison, refresh and selection events without object IDs, credentials or user text. The existing chat and catalog remain available through their original gated paths.

## Walkthrough

Use Node 22.13 or newer. From the isolated Pot checkout, install the locked dependencies if needed. The following uses a publicly labeled synthetic test token and a new local database.

```sh
npm ci --ignore-scripts
export POT_DECISION_FIXTURE_ENABLED=true
export POKEMON_CREATOR_SYNTHETIC_DEMO=true
export POKEMON_CREATOR_DEMO_ENABLED=true
export POKEMON_CREATOR_DEMO_ORIGIN=http://127.0.0.1:4319
export POT_DECISION_FIXTURE_STORAGE="$(mktemp -d /tmp/pot-decision.XXXXXX)"
export POT_DECISION_FIXTURE_CLIENTS="$(node -e '
const hash = require("node:crypto").createHash("sha256");
console.log(JSON.stringify([{tenant:"studio",subject:"fixture-collector",
  scopes:["discover","select","save"],sha256:hash.update("pot-demo-test-bearer-only").digest("hex")}]));
')"
export NEXT_TELEMETRY_DISABLED=1
npm run dev -- --hostname 127.0.0.1 --port 4319
```

Open `http://127.0.0.1:4319/creator/pokemon-collector/shopper`. Set PSA 10, JPY 10,000 item-price budget, and Hong Kong. Ask for Pikachu and choose Japanese SV2A 173/165. Compare the two current synthetic offers. The lower ask is JPY 8,400. Expand the review sections to see the stale offer, unresolved match, alternative printing and grades, and certificate conflict. Choose Sample seller A, save the decision, and add it to a wantlist. Reload or use Back to recover it. Change the budget basis to delivered cost to require renewed review. Use Change printing and choose English MEW 173/165 for a resolved target with zero supply.

### JSON API and MCP

Both routes accept POST JSON at `/api/pot/v1/decision` and `/api/pot/v1/mcp`. The JSON API accepts `{ "operation": ..., "input": ... }` and returns `{ "result": ... }`. MCP is a stateless Streamable HTTP endpoint using JSON responses. Initialize, send `notifications/initialized`, then call `tools/list` and `tools/call`. Send `Accept: application/json, text/event-stream` and the negotiated `MCP-Protocol-Version` on later requests. The tool descriptors advertise the same validated schemas used by the JSON API. On success, MCP returns the proposal in `structuredContent` and repeats it as JSON text for compatible clients. [MCP Streamable HTTP specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) · [MCP tools and schemas](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

```sh
pot_url=http://127.0.0.1:4319/api/pot/v1
pot_id="$(node -p 'require("node:crypto").randomUUID()')"
pot_api() {
  curl --silent --show-error --fail-with-body "$pot_url/decision" \
    -H 'Content-Type: application/json' \
    -H 'Authorization: Bearer pot-demo-test-bearer-only' -d "$1"
}
pot_api "{\"operation\":\"resolve\",\"input\":{\"id\":\"$pot_id\",\"goal\":\"Pikachu\",\"constraints\":{\"condition\":\"graded\",\"grade\":\"10\",\"currency\":\"JPY\",\"budgetMinor\":10000,\"budgetBasis\":\"item\",\"destination\":\"HK\"}}}"
pot_api "{\"operation\":\"choose_printing\",\"input\":{\"id\":\"$pot_id\",\"version\":1,\"printingId\":\"ja:SV2A:173/165:holo\"}}"
pot_api "{\"operation\":\"select\",\"input\":{\"id\":\"$pot_id\",\"version\":2,\"offerId\":\"a\"}}"
pot_api "{\"operation\":\"save\",\"input\":{\"id\":\"$pot_id\",\"version\":3}}"
```

Equivalent MCP request bodies follow. Use the same bearer and endpoint origin. Use a new UUID to start another decision, or reuse the API-created decision ID with the same authenticated agent.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"fixture-client","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"pot_resolve","arguments":{"id":"00000000-0000-4000-8000-000000000101","goal":"Pikachu","constraints":{"condition":"graded","grade":"10","destination":"HK"}}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"pot_choose_printing","arguments":{"id":"00000000-0000-4000-8000-000000000101","version":1,"printingId":"ja:SV2A:173/165:holo"}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"pot_select","arguments":{"id":"00000000-0000-4000-8000-000000000101","version":2,"offerId":"a"}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"pot_get","arguments":{"id":"00000000-0000-4000-8000-000000000101"}}}
```

Amounts use integer minor units. The fixture supports JPY, USD and HKD budget currencies and supplies asks in JPY only. Unknown costs and FX timestamps are null. The browser brief makes the budget basis explicit. A quote expiry is absent until an eligible partner returns a quote. Freshness is recomputed at read time. The proposal separates catalog identity, offer, claimed physical copy, seller, certificate record, and unavailable physical authentication. Only like-for-like asks are ranked. The fixture listing URLs use the reserved `.invalid` domain, and no original-listing action is available. Actual-item photos and representative provider images are withheld. Card markers in the UI are original illustrations.

Each stored reference is scoped to the server-resolved tenant, subject and object type. A signed-in production account and a locally generated browser fixture session are different identities. The local browser uses an opaque 24-hour session cookie and exact origin checks. Agents use a configured fixture bearer hash and `discover`, `select`, and `save` scopes, independently of the browser. Branding, catalog allowlists and capabilities come from two server-owned fixture profiles. Set `POT_DECISION_FIXTURE_TENANT=archive` to see the read-only Juniper profile. There is no browser or MCP tenant override. SQLite stores record references and compare-and-swap revisions. A repeated create with the same UUID and original input resumes the original record. Conflicting payloads or outdated revisions return 409. Missing or foreign IDs return 404. The local limit is 90 operations per principal per minute per process, with an 8 KiB body cap. JSON API errors use `{ "error": "code" }`. MCP tool failures use `isError`, with transport auth, rate and origin failures at HTTP level. Project adds accept one to eight owned references, deduplicate them, and reject a batch with any foreign reference before mutation. Projects can retain a target that has no supply and refresh each decision manually. SQLite and the static fixture bearer are local rehearsal infrastructure.

### Execution contract

Both public surfaces report `execution.status = "disabled"`. The internal scaffold stores `pending_confirmation`, `confirmed`, `processing`, `unknown`, and terminal outcomes. It resolves an owned, currently eligible selected proposal and revalidates the provider quote. The reviewed digest includes quote ID, printing, copy, seller, price, currency, complete fees, expiry, delivery method, destination binding, and terms and restrictions revisions. A separate verified shopper session must confirm the matching digest. A compare-and-swap transition consumes that confirmation and records processing before sending a stable idempotency key. A second submit returns recorded state. A timeout remains unknown and requires lookup. A provider acknowledgement leaves purchase unset. Only a fixture provider’s definitive receipt can populate a simulated purchase result. Shipment and authentication have separate fields.

A future first-party approval handoff would use the existing sign-in boundary. The server would issue a short-lived opaque resume reference bound to the execution ID, authorized tenant and shopper, redirect only to an allowlisted first-party return path, and recover the review after sign-in without trusting the initiating agent’s identity as shopper consent. The agent would poll an owned status reference. The fixture state machine verifies the server-side shopper hook in tests. The live login handoff, credentials, partner webhooks and payment settlement are outside this change.

## Acceptance and remaining gates

The authored PSA 10 comparison admitted 2 exact eligible offers. Precision was 2 correct of 2 admitted. Coverage was 2 admitted of 2 labeled eligible. The fixture catalog has four printings, and two have fixture seller observations. The English Pikachu target stays resolved with no supply. These are engineering measurements on authored cases. Market precision and coverage require an authorized, independently labeled sample.

The inherited Python checks exercise BNS quote parsing and binding, marketplace evidence, and eBay deletion and recovery. The inherited Node tests exercise session recovery, stop handling, source controls and the comparison UI. New checks cover the shared proposal, ownership and write conflicts, stale observations and selection, budget uncertainty, provider and source restrictions, project references, verified fixture shopper approval, material changes, duplicate requests, and timeout reconciliation. The Playwright flow includes desktop and mobile clarification, selection, saving, wantlists, reset, browser Back, reload, repeated clicks and a second browser session. The localhost MCP rehearsal starts without a Pot UI session and compares the actual MCP response with the JSON API record.

The next product step is to bring this decision flow into Pot’s existing private shopper. Use the catalog and offer readers already approved for that beta, beginning with one bounded card cohort. Review exactly which fields the same decision can expose through the external agent boundary. Keep BNS quote and checkout gates separate from discovery. Production catalog, external-agent source permissions, live BNS/PSA and real checkout remain unverified.

CardFlow is a design reference. Its collector flow centers the exact card and the evidence attached to a listing. Its assistant presents a proposal with a review step. Pot applies those ideas by labeling item asks, showing the recommendation trade-off, and carrying the exact printing, seller, grade claim and costs into the selected decision. The comparison and review use Pot’s own proposal. [CardFlow collector experience](https://www.cardflowmarket.com/collectors) · [CardFlow Pro assistant workflow](https://www.cardflowmarket.com/pro)

## Private shopper pilot

In the existing private shopper, use the Charizard ex seller research entry point and choose Japanese SV4A 349/190 holo. The decision review appears inside the comparison sheet for that exact printing. Pot’s existing catalog card, research routes, account scope, and source status supply the current view. The review makes no additional provider requests.

The private review and fixture proposal share the comparison code. The review ranks comparable asks within a source, printing, condition and currency. Shopify candidates stay in the existing listing board and count toward the evidence that needs checking. An incomplete or released channel leaves a partial view. If a source returns only coordinate evidence or title matches, the review can correctly show zero comparable asks. Delivered costs remain unknown.

The review is current-view only. Shopify results clear under the existing view lifetime rules. Saving uses the existing owner-bound catalog shortlist and records the card printing. The external API and MCP fixture schemas remain separate from private provider evidence. The pilot adds no checkout or provider authorization.

To verify locally, run the offline suite and the Next production build. The private-decision and native renderer tests inject authored protocol responses through the existing shopper components, including exact and unresolved listings, an empty completed check, partial and released channels, revoked source rights, and a saved card. Live inventory and deployment still require a private staging walkthrough.
