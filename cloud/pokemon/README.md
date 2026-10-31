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
