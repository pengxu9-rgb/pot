# Buy&Ship egress relay

Pot's Buy&Ship (BNS) calls leave Google from one reserved address, `104.198.97.163` (`pot-egress-ip`,
NAT `pot-egress-nat` on subnet `pot-egress`, pivota-prod/us-west1), which BNS has allowlisted. Only this relay uses
that address. **Never delete or recreate `pot-egress-ip`:** the address cannot be recovered.

## What it forwards

| Pot calls | Goes to |
|---|---|
| `POST /v1/oauth/token` | `{BNS_UPSTREAM_BASE_URL}/v1/oauth/token` (fixed; there is no token URL setting) |
| `POST /v1/products/resolve`, `POST /v1/quotes` | `BNS_UPSTREAM_BASE_URL` |
| `POST /v1/orders`, `GET /v1/orders/{uuid}`, `GET /v1/quotes/{uuid}` | UAT base when `POT_BNS_SANDBOX_ORDERS_ENABLED=true` on the relay |
| `POST /v2/search`, `POST /v2/listing` | `BNS_SEARCH_BASE_URL` (the base URL when unset) |

Sandbox order clients invoke the `sandbox-orders` traffic tag and acquire an IAM token for the untagged service URL. Deploy the candidate revision with `--no-traffic --tag sandbox-orders`. Ordinary quote previews continue to use the untagged URL.

The relay refuses other paths and methods. Each host must be in its own role's list in `ALLOWED_HOSTS` in `relay.cjs` (base or search), so the client secret can never go to the search host. Adding BNS's
production hosts is a reviewed code change, not a setting. Pot must name the host each call goes to in
`X-Pot-Bns-Host`, and the relay marks its own refusals with `X-Pot-Relay-Error`.

## Sandbox settings

- `BNS_UPSTREAM_BASE_URL=https://u2p-api-uat.buyandship.ai`
- `BNS_SEARCH_BASE_URL=https://unification-service-railway-production.up.railway.app`
- `BNS_TOKEN_URL` must not be set; the relay refuses to start if it is.

The relay holds no BNS credential. Pot sends its own `Authorization` header, and the relay forwards it.

Each call logs one line: `{"message":"bns_relay","path","status","ms"}`. When the call to Buy&Ship fails, the line also
has `stage` (`connect` or `response_body`) and `cause`: `TIMEOUT`, `CALLER_CLOSED`, or Node's error codes such as
`ENOTFOUND`, `ECONNRESET`, `UND_ERR_CONNECT_TIMEOUT` or a TLS code (`UNKNOWN` when there is none). Nothing else about
the request or answer is logged.

## Deploy requirements (checked at deploy time; the relay does not check its callers itself)

The relay must **never** be invocable by anyone but Pot. Otherwise anyone holding BNS credentials could use
Pivota's allowlisted address.

- `--no-allow-unauthenticated`. After the deploy, check that `allUsers` and `allAuthenticatedUsers` hold no role
  on the service (`gcloud run services get-iam-policy`).
- `roles/run.invoker` is granted only to Pot's runtime service account.
- `--ingress=internal` if Pot reaches it over the VPC; otherwise `all`, with IAM as the gate.
- Egress: `--network`/`--subnet=pot-egress`, `--vpc-egress=all-traffic`, so every outbound call leaves from the NAT.
- `--max-instances` small (2), `--min-instances=1`, `--concurrency` 20, and no CPU always-on. One instance stays up
  because a new instance's outbound connections through Cloud NAT can take tens of seconds to start working, longer
  than Pot waits for a BNS call (`BNS_REQUEST_SECONDS`, 10 s). Each route's limit in `ROUTES` stays longer than that.
- Startup probe: `--startup-probe=httpGet.path=/startupz,httpGet.port=8080,periodSeconds=2,timeoutSeconds=1,failureThreshold=60`.
  `/startupz` answers 200 only after a plain TCP connection to the base host's port 443 has succeeded (closed at
  once, before TLS; nothing is sent). Until then the instance gets no requests. The relay logs one
  `bns_relay_egress` line with `attempts`, `ms` and the last failure's `last_cause`.
- Pot gets `BNS_EGRESS_RELAY_URL` (the relay's `https://pot-bns-egress-….run.app` URL) only when BNS is turned on.
  While `POKEMON_COMMERCE_BNS_ENABLED` and `POKEMON_COMMERCE_BNS_URL_PREVIEW` are false, deploying the relay sends
  no traffic to BNS.

Deploying, granting the invoker role and the first real BNS call each need their own go.
