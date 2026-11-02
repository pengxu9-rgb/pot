# Pot

Private source repository for Pot, the Pokémon card shopping agent at https://pot.pivota.cc/creator/pokemon-collector/shopper.

This repository owns the Pot frontend, commerce backend, offline acceptance tests and private image build. It has no Creator deployment workflow or cloud deployment credentials. Merging here runs tests and builds a local CI image; it does not publish to creator.pivota.cc or change any runtime access policy.

## Structure

- `src/`: Pot chat, card catalog, seller comparison, photo and certificate evidence UI, and their existing guarded API routes.
- `commerce-backend/`: read-only offer research, exact listing selection, inventory evidence, certificate strategy and BNS quote contracts.
- `cloud/pokemon/`: Pot gateway, sidecar, image composer and operator-only release tooling.
- `tests/` and `commerce-backend/tests/`: offline and loopback-only synthetic acceptance tests.

Existing `/creator/pokemon-collector/` URL segments are retained for conversation and link compatibility. They do not deploy or depend on the Creator app.

## Development and validation

Use Node 22 and Python 3.11 or newer. Install with `npm ci --ignore-scripts`. Run `npm run check:offline` and `npm run check:types`; the backend acceptance runner is `python3 scripts/check-commerce.py`. `npm run build` builds only Pot routes. Follow `cloud/pokemon/README.md` to compose and smoke-test an image from one clean commit.

### Release smoke

Before each release, on staging, click every first-screen example in the shopper chat. The research example (`WELCOME_RESEARCH` in `src/lib/pokemon/mobileAgent.cjs`) must show at least one catalog printing within 8 seconds, and its comparison must return listings from at least one channel. A fallback, a reload or a substitute channel does not count as a pass. Change the example if it fails; do not ship a dead first click.

All credentials, catalog databases, card images, seller-photo copies, OAuth configuration, account allowlists and deployment snapshots stay outside this repository. The committed coverage snapshot is deliberately neutral. Test BNS responses are synthetic and do not establish a real quote or order.

## Runtime boundaries

Image defaults keep marketplace crawling, eBay Browse, BNS, PSA, fixtures and purchase paths disabled. Existing private staging retains its separately approved read-only SNKRDUNK mode; splitting this repository does not expand that access. Orders and payments remain disabled. PSA certificate records are distinct from seller claims and cannot authenticate the physical card by themselves.

See `docs/repository-separation.md` for extraction and release boundaries. Public catalog/image display rights remain unconfirmed, so Pot stays private.
