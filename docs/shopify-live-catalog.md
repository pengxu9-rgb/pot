# Private query-time Shopify catalog lane

`POKEMON_SHOPIFY_CATALOG_ENABLED=true` opts the existing private, read-only beta
into this lane. It defaults off and refuses outside that private scope. The
public Creator app is not a deployment target. BNS, PSA, orders and payments stay
off; Shopify offers cannot be selected or handed off through commerce mutations.

The mobile journey dispatches Shopify and the existing requested marketplaces
independently on an explicit listing-research action. Each reports its own
completion, failure or empty result. Shopify is never an empty-result/error
fallback. The comparison keeps non-USD results in separate currency groups and
does not turn merchant title claims into exact printing or authenticated cards.

The existing `commerce/research` route authenticates the private session and
checks caller intent before its narrowly scoped Shopify branch. That branch
re-reads the catalog anchor, permits one fixed-host MCP search or exact-variant
detail request, and returns directly without the durable commerce/chat history
path. A mixed platform request, arbitrary merchant URL, saved conversation or
caller-supplied target facts is refused. The existing runtime's generation-CAS
account/global request quota admits each POST before dispatch, across replicas
and restarts. No SNKRDUNK ledger, quota reset, new IAM grant or access window is
needed. Each Shopify request has at most one outgoing call, a20-second deadline,
a2MiB response bound, redirects disabled and no automatic retry.

The official Global Catalog MCP endpoint is
`https://catalog.shopify.com/api/ucp/mcp`. The selected mode is Shopify's documented
keyless access using Pivota's existing hosted agent profile at
`https://ucp.pivota.cc/.well-known/ucp-agent`. It never switches to a demo profile
or another endpoint. No client secret, customer identity or private conversation
is transmitted. The beauty saved catalog is not used; no saved catalog is edited.
The initial scope is US discovery, not a delivery-price or shipping guarantee.

Merchant Shop GIDs, product GIDs and exact variant GIDs remain distinct. A detail
read must resolve the same three coordinates. Seller names/IDs are source data,
not a seller-trust endorsement. Title-derived language, set, number and grade
claims retain uncertainty and contradiction flags. Inferred catalog marketing,
general review ratings and `secondhand` are not grading evidence. Certificate
option numbers are candidates; stock-photo and varying-certificate disclosures
remain visible. Neither filenames nor SKU/barcode digits supply certificates.

Only variant-scoped media becomes attached merchant listing image evidence.
Product/UPID media stays separately labelled shared catalog imagery, without a
merchant or physical-copy attribution. Direct CDN images remain associated with
the unmodified merchant listing URL. There is no image download/proxy or rehost.

Responses use `no-store`, are not written to chat, localStorage, a database or a
search-result cache, and survive only in the currently displayed React view.
Two clocks apply (owner decision, 2026-11-12). A read is current for buying
actions for 60 seconds (`TTL`): the choice, checkout-link and Buy&Ship paths
re-check that window in the browser and again on the server. A read list may
stay on screen, marked stale after those 60 seconds, for 10 minutes
(`DISPLAY_TTL`). The client releases it at that point, and on panel/context
changes, unmount or disabling the feature. The window is checked again when the
tab returns, because browsers pause timers in a background tab.

Backgrounding no longer releases a completed list. It still aborts a read in
flight, blocks new reads, and clears failure text; returning does not retry.
Late responses cannot restore a cleared view.

A stale row offers a re-read of that exact variant. That detail read replaces
only its own row, keeps the rest of the list and its display window, and shows
changed price/availability/grade warnings. A failed or substituted detail
response replaces nothing. "Find other stores" still needs a current row and
replaces the whole list. Browser HTTP caching follows the
merchant CDN; this implementation does not claim to disable native browser cache.

Tests use wholly synthetic protocol fixtures and block external networking.
Real read-only probes retain only counts/IDs/diagnostics, not raw catalog results
or images. Reuse requires a fresh user-requested read.

References:

- https://shopify.dev/docs/agents/catalog/global-catalog
- https://shopify.dev/docs/agents/catalog

## Multi-merchant coverage

Search requests a bounded sample of up to 20 product clusters in one official
API call. Normalization accepts at most 60 merchant variants; larger responses
fail explicitly instead of silently dropping offers. No automatic paging or retries
are added, and the existing account/global admission and 2 MiB/20-second limits remain.

`Find other stores` is an explicit current-view product-detail read, distinct from
`Recheck variant & photos`. It sends only the selected product GID to the fixed
API, verifies that the product GID is unchanged, and displays its merchant variants.
It releases the preceding results before IO. Exact variant checks still bind
product, merchant and variant together. Neither action accepts stale callbacks
after release or a backgrounded view, and neither creates selection or checkout.

The board reports listings and distinct reported Shop GIDs separately. Evidence
coverage counts are computed from the currently visible rows and are cleared with
them. Multiple-store candidate groups require matching title language/set/number,
grade, explicit quantity, currency and fresh available observations; they remain
unverified for finish, edition and physical copy and receive no cheapest badge.
The current response does not establish a structured listing quantity. It remains
unknown; titles such as single-card or multiple-pack text never default it to one. Variant images, shared reference-only imagery and missing imagery have
separate counts; certificate numbers remain unverified claims.
