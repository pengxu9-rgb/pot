# eBay search on Pot

Signed-in Pot users can open **Search eBay US** from the shopper page. The panel shows current US fixed-price single-card offers in USD and links to the listing. Search results use private, no-store responses and stay out of Pot conversations, saved state, and image caches.

The paired ENTRY and APP changes extend the R4 release source that passed signed-in acceptance. The starting APP build was `cb4bc563-d0f9-46a9-8553-1b900c906e27` on serving source tree `00bc803ebe8d81fbda4e5848ac8fb9240b5d7d84`. That release includes production overlays beyond the current Pot repository main branch. Use the paired private release sources when qualifying an image.

Regular search is disabled by default. To configure a release:

- Set `POT_EBAY_SEARCH_ENABLED=true` in both ENTRY and APP. Keep the separate preview flags off on that pair. ENTRY derives the regular-search marker only after IAP verification on `https://pot.pivota.cc`. Preserve the private APP invocation boundary and the existing signed IAP assertion verification.
- On APP, map `POT_EBAY_SEARCH_CLIENT_ID` and `POT_EBAY_SEARCH_CLIENT_SECRET` to reviewed numeric versions of the eBay Secret Manager resources. Set `EBAY_PRODUCTION_APPROVED`, `EBAY_DISPLAY_APPROVED`, and the reviewed `EBAY_SOURCE_ACCESS_APPROVAL` reference. The application gateway keeps these credentials outside the Next process and the commerce sidecar.
- Set `POT_EBAY_SEARCH_API_LIMIT_PER_MINUTE` and `POT_EBAY_SEARCH_API_LIMIT_PER_DAY` to approved integer provider budgets. Each search shows up to ten listings and reserves twelve calls before contacting eBay (one token call, one search call and one detail call per listing), so both limits must be at least 12; a lower value turns regular search off. The dedicated account and global objects under `beta-v1/rate/` use generation preconditions across instances. Limits apply to UTC reservation windows. Ordinary Pot operations use their existing quota objects.
- Preserve the named Firestore deletion authority, hash key reference, legacy hold manifest, open restore gate, and `POKEMON_COMMERCE_EBAY_BROWSE_ENABLED=false`. The search checks deletion state before provider calls and again before returning offers. An unavailable or changed gate fails the search.

Run `npm run check:offline`, `npm run check:types`, and `npm run lint`. After `npm run build`, run `node --require ./tests/helpers/offline-network-guard.cjs ./tests/smoke-regular-ebay.cjs` with loopback access. The ENTRY tests use `POT_EBAY_ENTRY_TEST_RETAINED_ROOT` to locate the retained gateway dependencies and verify their hashes. The local smoke uses a synthetic IAP assertion.

Qualify both images, confirm the runtime identity and quota object access, and verify a signed-in search on the intended host before promotion. The existing image-only release controller cannot set provider credentials or flags. Disabling the feature on both services or restoring their previous revisions is the rollback.
