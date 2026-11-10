# Private Pot image context

Compose from one clean, committed checkout of this private repository:

```sh
python3 cloud/pokemon/compose.py --source /absolute/pot-checkout --output /absolute/new-context
docker build -t pot-private-test /absolute/new-context
python3 tests/smoke-private-image.py pot-private-test
```

The composer archives the exact commit. It maps the Pot frontend into the existing `creator/` image directory for compatibility, includes the commerce runtime from `commerce-backend/pokemon_index/`, and copies the fixed gateway closure. It emits a source-commit and per-file SHA-256 manifest. Tests, workflows, operator state, credentials and `.env` files are excluded, except the single synthetic design-preview fixture required by that existing route. The committed coverage snapshot is neutral; private catalog/image data are external.

Image defaults disable marketplace crawling, eBay Browse, BNS, PSA and fixture modes. CI runs the real image entrypoint with `--network none` and synthetic settings, then removes its container. This checks packaging, process startup and loopback sidecar behavior, not Google sign-in, live inventory, physical authenticity, live quotes or order completion.

CI has read-only repository permission and no cloud identity, registry push or deployment step. Existing private staging may preserve its separately approved read-only SNKRDUNK settings; composing or merging never enables them. Orders and payments stay disabled.

The operator-only controller in `release/` is intentionally stricter than the current read-only staging profile. It refuses that profile until an independently reviewed rollout procedure qualifies it. No access, credential or IAM configuration is in this repository. See `docs/repository-separation.md`.

## Chat acceptance

The model is off unless a reviewed private runtime sets
`POKEMON_CREATOR_MODEL_ENABLED=true`, `POKEMON_CREATOR_MODEL_PROVIDER=vertex`,
`POKEMON_CREATOR_MODEL_ID=gemini-3.5-flash-lite`,
`POKEMON_CREATOR_MODEL_LOCATION=global` and
`POKEMON_CREATOR_MODEL_PROJECT` to its own project. The runtime uses the
existing service identity. The provider-off release controller rejects model
activation. A private test window must satisfy the existing staging scope.

Use a new signed-in shopper conversation. Send “Could you recommend Japanese
Pikachu cards please?” and correlate the browser request with the server
`model_attempt` and `catalog_attempt` events and the card rendered in chat.
An accepted model event must precede the catalog result. A fallback can
still return cards, so record it separately. Send “Show me the Japanese
Charizard ex SV4a 349/190.” to verify that exact coordinates reach the
catalog through the deterministic path.

Test seller evidence separately in the reviewed read-only profile. A known
printing can have a newly observed seller listing even when no offer is
stored in the index. For an exact printing with no catalog match, use an
approved SNKRDUNK listing URL and check that the candidate is labeled
unverified and shows its source, item price, currency and observation time.
Also check that an unsupported URL or unavailable listing produces no
candidate. An external candidate has no catalog target or buying action.
Qualify the app and IAP entry images with the same
`cloud/pokemon/runtime/api-path.cjs`; the entry has its own copy of the
route allowlist and must recognize `commerce/external-candidate`.
