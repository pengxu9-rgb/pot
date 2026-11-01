# Private research budget lifecycle

Only the existing SNKRDUNK-only private runtime opts in. Source approval,
revocation, photo permission, domain/robots checks and no-fallback routing remain
independent. No eBay, BNS, PSA, order or payment capability is enabled.

An explicit user action is persisted in chat before invocation. Its server-owned
event UUID and original creation time travel over the authenticated loopback
proxy. Browser headers do not supply either value. Retries cannot replay an
admitted action. A stale action is refused even after ledger records age out.

Each action reserves 12 marketplace/image HTTP attempts for at most 70 seconds
from the persisted start. Robots requests and failed network attempts count.
All fresh certificate OCR image reads require their own explicit saved action
and share that action's 12 requests. Health, reload and service startup do not
create a budget or contact its store. A copied execution context is cancelled
when the action closes. Legacy non-action budgets retain their existing limits.

The existing private state bucket holds one fixed generation-CAS ledger at
`research-budget/v1/snkrdunk.json`. All replicas and future images use the same
policy and object. Reserve before dispatch; no refunds, local fallback or replay
after an unknown write outcome. Only definite CAS conflicts retry admission,
at most three times. Fixed-host storage/metadata I/O is separately bounded by
transport size, timeout and CAS-attempt limits; it is not marketplace dispatch.

Reservations remain charged until the last possible dispatch plus 3600 seconds.
Their sum must stay within 100, so at most eight 12-request actions are admitted
while those reservations overlap (96 reserved; four cannot fund another action).
This deliberately conservative cap survives restarts. A larger backwards clock
jump, changed policy, missing/deleted ledger or unavailable store fails closed.
There is no permission renewal implied by time-based quota recovery.

Runtime never creates a missing ledger. Before the first deployment, an operator
may initialize this exact private object once using generation-match zero. An
existing object must be validated and retained, never overwritten or reset.
Bootstrap must not overlap a previous active read allowance; the prior warm
process's expired startup budget prevents reads during this migration. Deployment
must retain all access gates and unchanged disabled transaction/provider flags.
