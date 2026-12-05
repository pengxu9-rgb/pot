# Buy&Ship sandbox order acceptance

The invited Pot shopper can confirm one test item from an eligible Buy&Ship UAT quote. The confirmation screen displays the delivered total, test recipient and quote ID. Buy&Ship returns a short-lived Adyen test checkout link after creating the order. The buyer enters the public test card on Adyen. The order and receipt operations are disabled by default.

## Preparing a test window

Use the UAT credential already bound to the shopper sidecar. Check its OAuth scope field for `products:resolve`, `quotes:write`, `orders:write` and `orders:read`. Expired-review recovery also uses `quotes:read`. Keep the access token and credential values out of logs.

Stage the following revisions with zero ordinary traffic. Retain the deployed IAM, IAP, allowlisted egress and UAT secret bindings.

| Service | Revision tag | Settings for the test |
| --- | --- | --- |
| pot-bns-egress | sandbox-orders | Enable `POT_BNS_SANDBOX_ORDERS_ENABLED` on this revision. |
| pot-beta-app | bns-uat | Use the existing `bns_sandbox_preview_v1` mode. Enable the order flag and supply `POT_BNS_REVIEW_SIGNING_KEY` through a server-side secret reference. The key is a dedicated 256-bit random value encoded as 64 hex characters, shared by the instances of the candidate. |
| pot-beta | bns-uat | Enable the order flag on the tagged entry revision. The entry forwards the invited shopper to the matching tagged app. |

Use `bnsuat-<12 lowercase hex characters>` as the app and entry revision suffix. Both require `POT_SHOPPER_CANDIDATE_UNTIL` set to a UTC ISO timestamp within two hours of startup. The older startup-only `POT_SHOPPER_CANDIDATE_ENABLED` flag stays off. The order client addresses the tagged relay with the ordinary relay's service audience. The quote client uses the ordinary UAT relay.

The sidecar can receive an operator-approved test mailbox in `POT_BNS_TEST_RECIPIENT_EMAIL` and destination-specific test numbers in `POT_BNS_TEST_PHONE_US` and `POT_BNS_TEST_PHONE_HK`. Bind custom contact details to `POT_BNS_TEST_RECIPIENT_OWNER`, the authenticated commerce owner for that candidate revision. Other shoppers cannot use or see that recipient. Keep contact settings out of source and logs. The default US recipient uses a fictional number and a non-deliverable mailbox. Hong Kong requires an explicitly configured test number and postal code `000`.

For the ordinary invited UAT shopper, configure server-only `POT_BNS_INVITED_HK_FIXTURES` as a JSON object with an `active` profile containing `phone` and `mail_domain`. Supply a partner-approved or organization-controlled Hong Kong test number and a controlled catch-all test mail domain accepting `pot-<owner hash>@<domain>`. Verify regional number validity, ownership and mailbox routing before configuration. The app checks basic format and rejects the reserved HK 5555 block and reserved mail domains. Missing or unusable active configuration leaves Hong Kong delivery quotes available without granting a new order. US fixtures use their existing values.

On rotation, move the previous profile unchanged to the `retired` array in the same configuration. Preserve retired profiles as long as their orders can be recovered. Set `active` to null with retained profiles to pause Hong Kong orders. The previous built-in Hong Kong profile is recognized automatically for historical recovery. A retired profile can read a bound receipt or recover an order already committed by Buy&Ship.


## Verifying an order

1. Sign in to the tagged entry with an invited Google account. In a new chat, find an eligible listing, select its variant, and request its UAT quote for Hong Kong or a supported US state.
2. Check the item, quantity, test address, quote expiry and landed total. The quoted total includes the supplier fee. A historical five-component quote can be displayed, but a new six-component quote is needed to place an order.
3. Confirm the sandbox order. Record the quote ID, order ID, currency, total and provider status from the receipt. Use **Refresh order status** to verify the provider returns the same order.
4. Open **Open test checkout** before its expiry. Check the merchant and quoted amount, then pay on Adyen’s test page using a published test card. Return to Pot and refresh the same order. `CREATED` means it is awaiting payment. `IN_PROGRESS` confirms payment. Check the designated inbox for the confirmation and keep its guest passcode private.
5. If payment setup is unavailable, retry the payment link for the acknowledged order. A refusal leaves the order available for status checks and support.
6. For a lost-response rehearsal, interrupt the browser's response after submission. Reload the same tab and explicitly resume the pending order. The server must reuse the same quote and synthetic delivery address. Verify the recovered order ID and total against the first provider response. Creating a new quote exercises a different order.
7. Remove the test tags when finished and check that the ordinary revisions still receive their original traffic.

The recovery record is limited to the same signed-in shopper, tab and candidate revision. After expiry, recovery without a known order ID requires Buy&Ship to return a matching already-ordered quote. An unfamiliar status leaves the outcome unresolved.
