# Hosted app runtime: cost evidence, 2026-12-10

**Decision: cost acceptance is blocked; keep production disabled.** This report
records partial evidence for #963. It does not approve a rollout, establish a
total operating cost, or claim that the feature is free. Dates in the evidence
are UTC; this report was prepared on 2026-12-10 in Australia/Melbourne.

## Evidence and source identity

| Evidence | Source | What it establishes |
| --- | --- | --- |
| [Hosted canary 48307359458](https://github.com/freeappstore-online/platform/actions/runs/48307359458) | Workload source `fcc3c40c7ce398b65d3bb374685bd5b13725be8a` | Reference MCP client, real OAuth/PKCE/consent/provider and app runtime, synthetic browser app, partial provider metrics |
| [Collector run 48311534555](https://github.com/freeappstore-online/platform/actions/runs/48311534555) | Same workload; collector `f8ef15ab5bc96167c61f2e695e379b8ca71590cb` | A later query of the original resource IDs/windows; not another execution of the workload |
| [Schema inspection 48307352856](https://github.com/freeappstore-online/platform/actions/runs/48307352856) | Provider schema inspection | Available fields/units only; not a workload measurement |
| [Billing metadata collection 48315699808](https://github.com/freeappstore-online/platform/actions/runs/48315699808) | Collector `dbacf5760c329b9e5f650f0892dda052f43570ed` | Read-only subscription lookup failed; no account plan or billing period was verified |

The primary artifact is `runtime-evidence-48307359458/runtime-evidence.json`.
Its workload ran from **2026-12-09 13:01:22.863 to 13:03:02.193 UTC**. The first
analytics snapshot was collected at 13:04:02.281 UTC; the later snapshot at
13:24:32.593 UTC. Both report `analytics.complete: false` and
`releaseReady: false`.

These source revisions precede later implementation and authorization changes.
Their results cannot certify the current source. Record a fresh exact SHA and
its Actions results when replacing this report's provisional measurements.

## Functional observations

The primary artifact records 16 successful checks with a reference MCP client,
Chromium mobile emulation and WebKit mobile emulation. It includes live UI and
local-persistence updates, account isolation, read-only and destructive scope
boundaries, validation, explicit selection between two device sessions, Stop and
sign-out, uncertain mutation outcomes, and the global activation cap.

| Recorded phase | Duration | Limitation |
| --- | ---: | --- |
| Active commands | 1.325 s | A small synthetic workload, not a throughput/load benchmark |
| Connected idle | 65.000 s | Browser stays open without explicit app commands; missing DO duration prevents billing conclusions |
| Slow mutation | 10.150 s | Mutation occurred before delayed acknowledgement; the client received an unknown outcome without replay |
| Activation burst | 3.194 s | Five additional explicit activate/stop actions filled the eight-admission budget; the ninth activation was denied |

The burst check confirms no addressable denied session, no additional app handler
calls and unchanged local state after a rejected operation against the stopped
session. It exercises bounded deliberate reactivation, not an unbounded reconnect
storm. Neither this run nor its mobile emulation verifies a physical iPhone,
Dot/ChatGPT, Grok Bot, Muse, or adoption by an existing Pantry app. Slow consumer
streams and sustained concurrent load still need separate cost evidence.

## Measurements and attribution limits

The original collector explicitly filtered the recorded canary Worker names, but
the provider returned the dimension `scriptName: "__unknown__"`. Retain these
numbers as **provisional filtered telemetry**, not accepted attribution. Do not
substitute unrelated account rows with that name or use them as a feature total.

| Meter | First snapshot | Later snapshot | Acceptance |
| --- | --- | --- | --- |
| Worker requests | 116 | No samples | Provisional; script-name attribution needs confirmation |
| Worker CPU | 443,919 microseconds (443.919 ms) | No samples | CPU unit known; attribution still provisional |
| Worker reported errors | 0 in returned row | No samples | Does not establish error-free behavior outside that row |
| D1 analytics rows read/written | 51 / 27 | 100 / 27 | Explicit canary database ID; counts changed with later collection |
| D1 query dataset rows read/written | 50 / 42 | 99 / 42 | Separately sampled query dataset; do not add to D1 analytics totals |
| Durable Object invocations and duration | No attributable samples | No attributable samples | Unknown, including MCP, relay and admission objects |
| Durable Object storage | Missing/unscopable | No attributable samples | Unknown |
| KV operations and storage | No attributable samples | No attributable samples | Unknown, including OAuth token/grant operations |
| D1 stored bytes | No attributable samples | No attributable samples | Unknown |

The first Worker row reports sample interval 1; D1 query samples report varying
intervals. None of this supplies a billing reconciliation. The later collector
preferred recorded immutable namespace IDs and recognized more storage datasets,
yet the deleted canary's Worker/DO/KV queries still returned no evidence. An empty
query is unavailable evidence, never a measured zero.

The Worker dataset also reports `duration` and `wallTime`. They must not be
priced as if they were a measured Durable Object bill. Request datasets overlap,
and periodic duration/storage records can span short phase boundaries. The idle
phase's returned Worker row contains one request; it cannot prove zero idle
cost or complete hibernation across the hosted path.

The artifact reports four successful cleanup operations. It does not separately
prove that every namespace disappeared or include all cleanup operations in the
measured window. The newer canary procedure must keep resources available during
collection, then verify removal with its cleanup evidence.

## Pricing and shared headroom

Official pricing checked on **2026-12-10**, in USD:

- [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/):
  standard paid usage includes 10 million requests and 30 million CPU-ms monthly,
  then $0.30 per million requests and $0.02 per million CPU-ms, with a $5 account
  minimum. These are shared allocations, not allowances reserved for this feature.
- [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/):
  requests and duration are separate meters. Hibernation can remove eligible idle
  duration; waiting calls can still incur duration. Included usage, message
  billing ratios and billable-unit rounding must be applied at account level.
- [KV](https://developers.cloudflare.com/kv/platform/pricing/) and
  [D1](https://developers.cloudflare.com/d1/platform/pricing/) add their own
  operation and storage meters. OAuth traffic is part of this cost model.

If the provisional Worker attribution is confirmed, applying only the paid
Workers overage rates to the first snapshot would give the unrounded arithmetic
`116 × $0.30 / 1,000,000 + 443.919 × $0.02 / 1,000,000 = $0.00004367838`.
This excludes DO, KV, D1, storage, observability, setup/cleanup, subscription and
billing rounding. It is **not a total feature estimate or an invoice** and is not
a basis for activation while its attribution remains provisional.

Shared-account snapshots include many other services. For example, the later
collector's trailing 30-day Worker telemetry sums to approximately 15.322 million
requests and 109.297 million CPU-ms. This is a rolling analytics window, not the
actual subscription billing cycle or invoice. The account plan, billing-period
usage and remaining paid/free entitlements were not reconciled here. Consequently
**remaining shared billing headroom is unknown**; do not subtract these totals
from published allowances or infer that the pilot will fit for free.

The [read-only billing metadata run 48315699808](https://github.com/freeappstore-online/platform/actions/runs/48315699808),
collected at **2026-12-09 13:44:56.448 UTC**, records the exact access blocker:
Cloudflare `GET /subscriptions` returned **HTTP 403**, error **10000,
"Authentication error"**. Its `subscriptionEvidence.status` is `unknown`, with
no verified plan and `currentPeriod: null`. The current Actions credential cannot
read this account's subscription/period metadata. The collector also retains
nine analytics errors, so resolving billing metadata alone would not complete
cost acceptance. This report does not request a permission change or treat a
successful analytics query as proof of billing access.

## Conditions for accepting a pilot

Production stays at `RUNTIME_ENABLED=0` in both Workers. The existing configured
pilot ceiling is eight activations per UTC day; it is not a monetary spending
cap. It limits admitted sessions, not public OAuth/denied traffic or unrelated
account charges. No dollar-denominated feature budget is approved by this report.

Before enabling it, attach updated evidence to #963 and amend this report:

1. Run the current exact source through all build, behavior, authorization and
   deployment gates. Repeat the functional scenarios with the reference client.
2. Keep disposable resources alive for at least ten minutes after the workload
   while collecting samples. Preserve the resource selectors, collection times,
   unit definitions and sampling information. A longer wait alone is not proof
   that missing metrics have become complete.
3. Attribute Workers, every involved DO namespace, OAuth KV, D1 and storage to
   those resources. Include idle baseline, in-flight wait, timeouts, stopped or
   suspended phone, concurrent sessions, burst, slow consumer and cleanup costs.
4. Reconcile the account plan and actual billing period separately, then publish
   a conservative monthly workload estimate, rounding and a numeric incremental
   feature budget. If a required meter remains unknown, keep activation blocked.
5. Verify the configured GitHub activation-budget monitor and operational issue
   destination, including threshold/deduplication and failure behavior. This
   polls aggregate usage rather than subscribing to console events. Record who
   responds, disable steps and post-disable verification. No global account
   spending settings change.
6. Record real client and physical-phone compatibility individually. Protocol
   support does not establish consumer UI compatibility.

Operational limits, user controls and rollback remain documented in
[the app runtime guide](app-runtime.md).
