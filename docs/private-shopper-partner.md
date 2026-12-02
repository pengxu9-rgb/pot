# Private shopper partner interface

The partner connection is disabled in this frontend release. The browser and the order API share the same closed release policy. Setting an origin cannot enable it. The following protocol is implemented for testing and a future pilot.

In a connected pilot, an invited buyer can open the private shopper from a registered partner web app, review its card request, compare listings and approve a Buy&Ship sandbox order. The buyer sees the requesting origin, exact catalog printing, California destination and delivered USD limit before accepting. Pot sends the originating window the provider’s order reference and status after it verifies the receipt. The partner’s own server handles its user sign-in and authorizes who may view that request.

## Preview configuration

Use the invite-only Buy&Ship order preview described in [Sandbox order acceptance](buyship-sandbox-order.md). A future pilot must register the exact HTTPS origin of its trusted partner application in a reviewed release. Use an origin controlled by that partner for all its paths. The existing UAT order and invited-buyer checks govern availability.

The buyer opens a top-level Pot window from a click on the partner site. This integration requires a browser that retains the opener through sign-in. The partner keeps the same window handle and sends messages only to the exact private preview origin. The provider's hosted payment link may open separately. The private shopper window must remain available to refresh an order.

## Open a request

Persist the same random request UUID and immutable terms while retrying a single request. The `card_id` comes from a real catalog result and includes the language, set code, collector number and variant. The search phrase helps the buyer locate that printing. The first supported destination is California, US. A USD limit of 18500 minor units means $185.00 delivered.

The following is browser-side partner code. Supply the real preview URL and catalog result through your app configuration. Register the result handler before opening the shopper.

```js
const protocol = "pot.shopper.partner.v1";
const target = new URL(privateShopperUrl).origin;
const request = {
  request_id: savedRequestId,
  card_id: selectedCard.card_id,
  search: cardSearchPhrase,
  currency: "USD",
  limit_minor: 18500,
  destination: "US-CA"
};
let shopper;
let deliver;

function stopDelivery() {
  clearInterval(deliver);
}

window.addEventListener("message", event => {
  const result = event.data;
  if (event.source !== shopper || event.origin !== target ||
      result?.protocol !== protocol || result.type !== "result" ||
      result.request_id !== request.request_id) return;
  stopDelivery();
  // Validate the result schema and render it for this buyer and request.
  showPartnerStatus(result);
});

// Run this inside the buyer's click handler.
function openShopper() {
  stopDelivery();
  shopper = window.open(privateShopperUrl, "pot-" + request.request_id);
  if (!shopper) return showPopupBlocked();
  const deadline = Date.now() + 120000;
  function sendRequest() {
    if (shopper.closed || Date.now() > deadline) return stopDelivery();
    shopper.postMessage({protocol, type: "request", request}, target);
  }
  deliver = setInterval(sendRequest, 1000);
  sendRequest();
}

function readReceipt() {
  if (shopper && !shopper.closed) {
    shopper.postMessage({protocol, type: "read", request_id: request.request_id}, target);
  }
}
```

Pot compares both the origin and the actual opener window on each incoming message. The buyer explicitly accepts the handoff in Pot. A different request cannot overwrite an active one. At approval, Pot checks the requested catalog card, selected marketplace URL, delivered currency, total and destination against the reviewed quote. The first submitted quote becomes bound to this request before the provider call. Retrying an interrupted submission uses that same quote and the shopper's existing recovery flow.

## Read the outcome

`accepted` means the buyer accepted sharing. `awaiting_receipt` means the buyer submitted the quote and readback is pending. A complete result has the following shape (values are illustrative).

```json
{
  "protocol": "pot.shopper.partner.v1",
  "type": "result",
  "request_id": "0cc87bb7-3065-41d3-b312-9ef2d21622db",
  "state": "order",
  "order": {
    "card_id": "ja:SV4a:236/190:standard",
    "marketplace": "snkrdunk",
    "listing_id": "53389859",
    "currency": "USD",
    "delivered_minor": 18405,
    "destination": "US-CA",
    "order_id": "UAT0001",
    "status": "IN_PROGRESS",
    "environment": "buyship_uat"
  }
}
```

The status field is the Buy&Ship order state. Card identity refers to the catalog printing selected for research. The seller’s physical copy and grade have their own evidence in the shopper.

After a shopper reload, send the same original request again to reconnect the opener. A previously saved receipt reports `refresh_required` until the buyer uses **Refresh order status**. A successful provider read then results in the same order reference, listing and refreshed status in Pot and in the initiating window. **End partner sharing** stops subsequent updates. Provider checkout links, recipient details, review grants and receipt proofs stay within the existing shopper and provider flow.

This handoff supports one purchase request per shopper tab at a time. The private account and app revision scope its session recovery. A standalone partner backend that requires independent proof of settlement or cross-device polling needs a server-side purchase ledger and an authenticated readback contract. The Buy&Ship sandbox order reference and the platform’s agent-purchase ID belong to separate execution paths.
