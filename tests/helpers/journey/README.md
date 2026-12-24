# Shopper journeys

Offline tests that use the real shopper page the way a shopper does: type in the message box, tap buttons by their words, read the page, reload the tab. `tests/shopper-journeys.test.cjs` holds the journeys.

## What is real, and what is scripted

| Real (Pot's own code) | Scripted (outside Pot) |
|---|---|
| `PrivateShopper` → `MobileAgent` → `PrivateWorkspace` / `CardHub`, rendered with the flags the live page passed on 2026-12-09 (`LIVE_FLAGS`) | The catalog journey service behind the workspace (`catalog.cjs`) |
| Page hooks, `pokemonClient`, and library code under `src/lib` | The catalog's card records and search |
| Conversation service, catalog workspace and commerce contract checks | The commerce sidecar's listings (`offers.cjs`) |
| Chat history, and the Shopify reader and normalizer | Shopify's catalog search (products in, real normalizer out) |

`render.cjs` is a small renderer built for these tests. It runs function components with their own hooks and effects, and keeps state by each component's place in the tree. It isn't React: there's no layout, CSS or concurrent rendering, so anything that depends on those still needs a live check.

## Adding a journey for a walkthrough finding

1. Put the walkthrough's cards and listing titles in `scenes.cjs`. Printing facts are fine to include; sellers, stores and links stay synthetic, and no live response is copied.
2. Write the journey as the shopper's steps, using `say`, `tap`, `tapIn`, `reload` and `settle`. Assert on `page.text`, `page.hub` and `backend.requests`.
3. Undo your fix and confirm the journey fails on the assertion you meant. A journey that passes without the fix tests nothing.
4. End every journey with `nothingUnscripted(backend)`. A new request the page starts making must be scripted on purpose.

A journey about finding a card sets `realSearch: true` in `createCatalog`: the page's card search then goes through Pot's own catalog reader to `catalogPage`, which keeps the real catalog's rules (every word must match; a number with no set code beside it finds nothing). `backend.reads` lists what the catalog was asked.

Prefer a journey over a test that matches source text with a regex: a journey fails when the behaviour breaks, wherever the code moves.
