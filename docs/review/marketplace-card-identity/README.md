# Japanese card marketplace identity benchmark

## Initial run, December 4, 2026

The challenge cohort contains 100 distinct Japanese card targets. Selection uses 96 publicly documented SNKRDUNK product coordinates and four real searches made by operators in the signed-in Pot shopper. The product coordinates establish which cards to look for. They provide no evidence about active sellers, condition or delivered price. Each row contains its own selection reference and identity status in [cohort.json](cohort.json).

The Pot catalog has 81 verified printing rows, 14 targets whose printing is unresolved, and five coordinates absent in the catalog snapshot: S6a 089/069, 091/069, 092/069, 093/069 and 096/069. The sample includes 18 promos, anniversary releases, 31 cases sharing a card name across releases, and specified Poké Ball and Master Ball variants. Shared name across releases exercises the reprint boundary. Several rows lack enough evidence to establish that a card reproduces earlier artwork. Cohort proportions reflect a challenge sample.

| Source | Retrievals | Returned listing candidates | Outcome |
| --- | ---: | ---: | --- |
| eBay US | 2 of 2 attempted identities | 12 | All 12 corroborated the collector number. Finish and edition were unverified. |
| SNKRDUNK | 3 of 4 attempted identities | 9 | Three wrong finishes were excluded. Three assessments retained insufficient printing evidence. Three other returned rows lack individual assessment. |
| Mercari | 1 of 4 attempted identities | 1 | The readable candidate explicitly named the wrong finish. Three attempts yielded no readable listing. |

These counts use the latest available recorded search for each identity and source. Historical attempts remain in [observations.json](observations.json). A single target had two or more sources checked in the same documented window, Pikachu SV2a 025/165 Master Ball. This window had qualifying retrieval on all three sources. No pair of available exact single cards with the same reported grade or raw condition was verified for that target. The denominator for equivalent-offer coverage is one. Active-market exact match or two-source coverage for the full cohort remains unmeasured.

Mercari retrieval is reported separately from card identity. The readable candidate was Poké Ball mirror for a Master Ball target. A successful listing read can yield an identity mismatch. Failed retrieval leaves inventory unknown. Earlier read-only tests successfully retrieved two exact item pages, for Pikachu SV2a 173/165 and Charizard ex SV4a 349/190. Their copy-level printing and availability remained unresolved. See the [redacted signed-in observations](signed-in-probes-20261204.json).

Four documented Buy&Ship UAT checks bound the returned option to the original SNKRDUNK listing and quantity. The latest Dreepy example selected listing 49328538, quantity one, at ¥4,600. The Hong Kong test quote returned US$33.83 delivered. A quote confirms the selected listing and service option, while grade and card authenticity remain separate. These records contain no orders or payments.

## Scoring

From the repository root, run:

```sh
node scripts/marketplace-card-identity.cjs
node --test tests/marketplace-card-identity.test.cjs
```

Add only dated, authorized observations to the replay. A retrieved result has observable listing evidence. A successful search with no qualifying result is a separate state from a failed or blocked read. A skipped or unrecorded source contributes no market outcome. Catalog absence is recorded independently of seller inventory. Separate listing-detail checks use their own stage and never increase a search count.

Identity labels distinguish a verified exact printing, a coordinate-only candidate, a wrong identity, conflicting source fields, and evidence insufficient to decide. Listing-level labels also distinguish single cards, bundles and unknown quantity, seller-reported slab grade, raw condition, and availability. Where only redacted aggregates are permitted, listing-level scope and grade remain unmeasured. Reportable equivalent offers require contemporaneous reads, available exact single cards, and the same grader, grade and special label or the same stated raw condition. Prices stay in their source currencies. Controls verify these rules outside the observed numbers.

The initial replay uses saved observations and read-only signed-in spot checks. New eBay responses remain session-only and no raw eBay titles, prices, images or listing IDs are retained here. The recorded SNKRDUNK selection links are to marketplace product discovery and the Buy&Ship rows contain only the identifiers and quote details needed to audit listing binding.
