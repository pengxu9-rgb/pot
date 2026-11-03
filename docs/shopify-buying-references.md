# Explicit Shopify choices

`POKEMON_SHOPIFY_BUYING_ENABLED` defaults off. The dedicated authenticated
`shopify-choice` route also requires the existing private Shopify catalog scope.
It does not enable legacy commerce mutations, BNS API calls, PSA, orders or payments.

Search results, titles, URLs, prices and image references remain transient. A
user's explicit selection creates a separate owner/conversation-scoped reference:
catalog card, merchant, product and variant IDs, an opaque choice ID, monotonic
version, confirmed and pending evidence hashes, and timestamps. Only that
reference survives backgrounding or reload. It is never a saved search cache.

Choice authority expires 30 minutes after explicit selection, or earlier when
the conversation expires. Rechecking and confirming do not extend that deadline.
The reference's cleanup deadline is bounded by the conversation lifetime and
30 days. **A timestamp is not automatic physical deletion.** Records are removed
when read after their cleanup deadline; Clear immediately overwrites source IDs
and hashes with a versioned empty tombstone. Without a later read or a separately
configured object lifecycle, an expired record can remain physically stored.
This is new retention of source IDs and hashes, distinct from the previously
approved current-view-only policy, and requires review before enabling the flag.

The current action reads storage only. Select, recheck, confirm and either buying
path re-read the exact merchant/product/variant through the fixed Shopify API.
Stable evidence fingerprints exclude capture clocks; price, currency, merchant
URL, checkout URL, grade, certificate, identity, availability and image changes
require explicit confirmation against another fresh read. Source ID substitutions,
identity conflicts, expired evidence, unavailable stock and missing prices refuse.
Unknown printing, card quantity and certificate evidence remain warnings.

Network work runs outside the existing owner-state lease. A short CAS transaction
reserves an operation; another short transaction publishes only if the operation,
choice version and conversation version still match. Clear/replacement cannot be
undone by late responses. Finite operation reservations are not reusable provider
authorization and do not cause retries.

Direct checkout uses only the current API-supplied, validated merchant checkout
URL. An ordinary product page is not relabelled as checkout. The BNS path prepares
an informational manual URL/variant/destination packet with no provider request
or quote. Its entry page is not a prefilled submission, and BNS has not accepted
the merchant, item or destination. One merchant checkout unit is not evidence of
one physical card. Both paths leave authenticity, stock changes and final costs
for review; neither creates an order or payment.

The supported checkout form is the exact merchant variant cart permalink,
quantity one, with only documented `checkout` / `payment=shop_pay` selectors.
Subscription, bundle-component or unknown eligibility remains unavailable in
this first lane. Shopify's [Global Catalog extension](https://shopify.dev/docs/agents/catalog/global-catalog-extension)
and [catalog guide](https://shopify.dev/docs/agents/get-started/search-catalog)
document the returned checkout, eligibility and purchase requirements. External
non-Shopify merchants are not supported by this lane. A BNS packet also refuses
an explicit conflicting or duplicate variant in the merchant product URL; a
product URL without a variant still requires manual option confirmation.

Staging activation requires a paired application and phone-entry update. The
entry's exact API allowlist must include `shopify-choice`; merely deploying the
application cannot make that endpoint available through `pot.pivota.cc`. Keep
the existing identity, quota, source-read, legacy mutation and payment guards.
