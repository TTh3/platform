# Hosted app runtime: cost evidence, 2026-12-10

**Decision: cost acceptance is blocked; keep production disabled.** This report
records partial evidence for #963. It does not approve a rollout, establish a
total operating cost, or claim that the feature is free. Dates in the evidence
are UTC; this report was prepared on 2026-12-10 in Australia/Melbourne.

> Subsequent operating decisions: the owner enabled the capped pilot on
> 2026-12-10 and raised its shared ceiling from eight to 50 activations per UTC
> day on 2026-12-11 (#968). The measurements and cost gaps in this dated report
> remain unchanged; these decisions do not establish full cost acceptance. See
> [current operating limits](app-runtime.md#initial-operating-limits).

## Latest verified behavior and delivery

The final expanded [hosted validation 48320883089](https://github.com/freeappstore-online/platform/actions/runs/48320883089)
**succeeded** on source `dccbbf593a8f3b31d321088ef9b26ff2742a6cbc`. Its real
Cloudflare/reference-MCP/browser workload ran **2026-12-09
14:17:48.813–14:19:52.094 UTC**, with all **20 behavior checks passing**. The
validation report was finalized at 14:31:12.508 UTC; the independent cleanup job
completed at 14:31:29 UTC. Its
`runtime-evidence-48320883089/runtime-evidence.json` artifact records the exact
source, checks, phases and collection status.

| Final scenario | Verified result |
| --- | --- |
| Foreground Chromium/WebKit app operations | Current local reads, immediate UI/persistence updates, permissions, account isolation and exact device targeting passed |
| Concurrent device calls | Two calls share the account cap; a third invokes no handler |
| Debugger-suspended phone | The dispatched operation returned an unknown outcome after 10.147 s; resuming JavaScript executed no expired command |
| Transport loss and reactivation | Access closed; no background reconnect, queued command, replay or redirection to the new session ID occurred |
| Connected idle | 64.999 s without app commands, then a successful current-state read; this is behavior evidence, not proof of zero idle billing |
| Delayed mutation acknowledgement | Unknown outcome without automatic replay; Stop and sign-out prevent later dispatch |
| Global activation budget | Eight admissions succeeded; overflow was rejected without an app handler or offline queue |
| Cleanup | The artifact reports four successful resource removals; a separate independent cleanup check also succeeded |

Debugger suspension pauses browser JavaScript; it is not physical iOS background
suspension. The reference MCP client is not Dot/ChatGPT, Grok Bot or Muse. Actual
consumer-client use, a physical phone, and adoption by an existing Pantry app
remain unverified. True external slow-consumer streaming backpressure is also
unverified: an unread fetch body can fit a bounded result in transport buffers
and cannot establish that behavior by itself.

The [MCP deployment 48319501568](https://github.com/freeappstore-online/platform/actions/runs/48319501568)
succeeded for `89026d0127c389f8e53d5f4cf244a6388bc1bbdf`, which contains the bounded
response-buffer implementation used by the expanded workload. Deployment and
hosted behavior are complete for those revisions; **production activation is
still withheld**. A read-only live backend probe continues to return HTTP 503
with `runtime_disabled`.

Analytics collected at **14:29:52.313 UTC** still set `complete`,
`billingTotalsComplete` and `idleDurationEvidenceComplete` to false. The remaining
total-meter gaps are **DO SQLite storage, KV operations and KV storage**. A
read-only application of the stricter attribution assessor from `60facc28` to
this existing artifact confirms all three recorded DO namespaces in invocation
and periodic totals. Worker attribution remains incomplete because its script
dimension is `__unknown__`. The connected-idle window contains a periodic
observation, but its required active-duration control has none; the idle cost
comparison is therefore still incomplete. These are remaining cost blockers,
not failed behavior tests. No complete monetary budget or rollout approval is
inferred from the successful workflow.

## Evidence and source identity

| Evidence | Source | What it establishes |
| --- | --- | --- |
| [Final expanded hosted validation 48320883089](https://github.com/freeappstore-online/platform/actions/runs/48320883089) | `dccbbf593a8f3b31d321088ef9b26ff2742a6cbc` | 20 behavior checks and cleanup passed; total billing and idle/control evidence still incomplete |
| [Ten-minute hosted recheck 48315119178](https://github.com/freeappstore-online/platform/actions/runs/48315119178) | `2de7c09beb1e093c5551ff7d7e928b0af7675b7f` | 16 behavior checks passed; resources retained for ten-minute ingestion wait; DO/KV cost evidence still missing |
| Late read-only recollection of run 48315119178, 2026-12-09 14:07:32.893 UTC | Same workload; collector `dbacf5760c329b9e5f650f0892dda052f43570ed` | Some DO and D1 storage measurements arrived after cleanup; four billing meters and exact idle duration remain unknown |
| [Hosted canary 48307359458](https://github.com/freeappstore-online/platform/actions/runs/48307359458) | Workload source `fcc3c40c7ce398b65d3bb374685bd5b13725be8a` | Reference MCP client, real OAuth/PKCE/consent/provider and app runtime, synthetic browser app, partial provider metrics |
| [Collector run 48311534555](https://github.com/freeappstore-online/platform/actions/runs/48311534555) | Same workload; collector `f8ef15ab5bc96167c61f2e695e379b8ca71590cb` | A later query of the original resource IDs/windows; not another execution of the workload |
| [Schema inspection 48307352856](https://github.com/freeappstore-online/platform/actions/runs/48307352856) | Provider schema inspection | Available fields/units only; not a workload measurement |
| [Billing metadata collection 48315699808](https://github.com/freeappstore-online/platform/actions/runs/48315699808) | Collector `dbacf5760c329b9e5f650f0892dda052f43570ed` | Read-only subscription lookup failed; no account plan or billing period was verified |
| Read-only account reconciliation, collected 2026-12-09 13:51:55.344 UTC | Collector `dbacf5760c329b9e5f650f0892dda052f43570ed`; account identity checked against FAS configuration | Existing read-only access resolved the plan/period lookup; no credential or account setting changed |

The original artifact is `runtime-evidence-48307359458/runtime-evidence.json`.
Its workload ran from **2026-12-09 13:01:22.863 to 13:03:02.193 UTC**. The first
analytics snapshot was collected at 13:04:02.281 UTC; the later snapshot at
13:24:32.593 UTC. Both report `analytics.complete: false` and
`releaseReady: false`.

The original source predates later authorization changes. The ten-minute recheck
uses `2de7c09b`, which includes the renewed effective-scope authorization boundary,
but it does not certify later source changes. The expanded `8ed5bc02` validation,
[run 48316589168](https://github.com/freeappstore-online/platform/actions/runs/48316589168),
was cancelled and supplies no accepted final evidence. It is superseded for
behavior by the successful `dccbbf59` expanded run above. The historical raw
measurements below remain explicitly tied to their earlier sources.

## Functional observations

The original artifact records 16 successful checks with a reference MCP client,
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

### Ten-minute hosted recheck

[Run 48315119178](https://github.com/freeappstore-online/platform/actions/runs/48315119178)
completed successfully. Its workload ran **13:43:52.503–13:45:33.831 UTC on
2026-12-09** and repeated all 16 checks in Chromium/WebKit emulation. The recorded
phases were active commands 1.369 s, connected idle 65.001 s, slow mutation
10.194 s and activation burst 3.646 s. Analytics were collected at
**13:55:34.111 UTC**, after keeping the disposable resources available for
approximately ten minutes. The run finished at 13:56:07.986 UTC.

| Feature meter in this recheck | Observation |
| --- | --- |
| Worker requests / CPU | 116 requests / 379,369 microseconds (379.369 ms); provisional `__unknown__` script dimension under recorded-name filter |
| D1 analytics rows read / written | 100 / 27, filtered to the canary database |
| D1 query rows read / written | 106 / 34, a separately sampled overlapping dataset |
| DO invocations, active duration and SQLite storage | No samples under the three recorded namespace IDs, including compact/UUID variants |
| KV operations and stored bytes | No samples under the recorded canary namespace |
| D1 stored bytes | No samples under the recorded database |

The collector records **six missing-meter errors**, `analytics.complete: false`
and `releaseReady: false`. The legacy KV-backed DO storage dataset is not an
additional missing cost meter for these SQLite classes. Ten minutes improved
neither DO nor KV attribution; it is no longer reasonable to describe a longer
ingestion wait alone as sufficient evidence. Periodic records may still span
phase boundaries. The idle window's Worker row reports two requests; it does not
prove a zero-cost idle session. The four cleanup operations report success, but
this artifact contains no separate namespace-removal proof.

The hosted functional success therefore closes a behavior gate for `2de7c09b`,
not the complete cost gate or later slow-consumer/source validation.

### Late-arriving object evidence

A **read-only recollection at 2026-12-09 14:07:32.893 UTC** queried the same
recorded resources and workload windows, without repeating operations or
deploying. This is after the original canary's cleanup. The
[sanitized feature evidence](runtime-evidence/feature-2026-12-10-late.json)
preserves aggregates, per-phase observations, coverage and a raw-evidence hash;
resource identifiers, credentials and app content are omitted.

| Late feature meter | Observed aggregate | Qualification |
| --- | ---: | --- |
| DO invocation requests / reported errors | 87 / 23 | All three namespace classes observed; some rows sampled |
| Invocation types | HTTP 34; JavaScript RPC 36; hibernation 17 | Raw categories, not one uniformly priced request meter |
| DO active time / CPU | 23,836,948 / 209,423 microseconds | Returned periodic rows only |
| DO duration | 3.051129344 GB-s | Periodic total covers relay and MCP classes, not the admission class |
| DO SQLite rows read / written | 1,258 / 182 | Periodic rows; includes platform/session metadata work |
| D1 analytics rows read / written | 100 / 27 | Database-scoped, overlapping query dataset excluded |
| D1 maximum database size | 36,864 bytes | Observed maximum, not a GB-month invoice |

Invocation totals include all three registered classes (`RuntimeRelay`,
`RuntimeAdmissions`, `FasMcpAgent`). Their row sample intervals range from 1 to
1.44. The periodic total includes only two classes, with returned sample interval
1 for each. It omits `RuntimeAdmissions`, although an independent active-phase
query contains that class. These separate observations do not establish a
complete, reconciled all-class periodic total. The reported error count is also
not independently classified into expected denials, stream closures and
unexpected failures; do not silently equate it with 23 failed user operations.

| Periodic-duration window | Returned duration | Status |
| --- | ---: | --- |
| Active commands | 0.026778496 GB-s | Two returned class rows, sample interval 1 |
| Connected idle | Unknown | No returned periodic sample; not zero |
| Slow mutation | 2.821259136 GB-s | Two returned class rows, sample interval 1 |
| Activation burst | Unknown | No returned periodic sample; not zero |

The earlier empty DO results were therefore affected by evidence freshness:
measurements eventually appeared even after the ten-minute collection attempt.
Independent diagnostic queries reported second-level periods in the workload's
13:44–13:46 UTC interval. This does not confirm a coarse-bucket filter bug as
the cause of every missing dataset. Different filters, sampling and ingestion
freshness must remain explicit in comparisons.

There is a useful conditional test, but it is **not established by this
artifact**: if a complete unsampled all-class total covering the idle window were
confirmed, its nonnegative total would bound idle duration from above. A single
128 MB object billed awake for the entire 65.001-second idle interval would
consume about 8.320128 GB-s. The present 3.051129344 GB-s aggregate lacks complete
class/period coverage and cannot alone rule that behavior out or supply an exact
idle cost. Worker CPU and duration are not substitutes for the missing idle DO
observation.

The late collector still reports `billingTotalsComplete: false` and
`idleDurationEvidenceComplete: false`. Four billing datasets remain without
samples: Worker usage after cleanup, DO SQLite storage, KV operations and KV
storage. Earlier provisional Worker figures remain historical evidence; they
must not be combined with this snapshot as a reconciled invoice. Production
cost acceptance remains blocked.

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
Workers overage rates to the ten-minute recheck would give the unrounded arithmetic
`116 × $0.30 / 1,000,000 + 379.369 × $0.02 / 1,000,000 = $0.00004238738`.
This excludes DO, KV, D1, storage, observability, setup/cleanup, subscription and
billing rounding. It is **not a total feature estimate or an invoice** and is not
a basis for activation while its attribution remains provisional.

Shared-account snapshots include many other services. The earlier trailing
30-day snapshot is superseded for period comparisons by the read-only
reconciliation collected at **2026-12-09 13:51:55.344 UTC**. Subscription metadata
identifies **Workers Paid** (`workers_paid`), state `Paid`, monthly USD, with no
custom-contract marker. Its current billing period is **2026-11-11 00:00:00 UTC
through 2026-12-11 00:00:00 UTC**. The account identity was checked against FAS
configuration. No credential names, values or other services' identifiers are
included in this report. The [sanitized billing evidence](runtime-evidence/billing-2026-12-10.json)
records the aggregate meters, plan/period, collector revision and raw-evidence
hash without publishing resource identities or credentials.

The collector's `currentBillingPeriod` query uses that actual subscription
window, rather than a rolling 30 days:

| Shared-account meter | Observed current-period usage | Interpretation |
| --- | ---: | --- |
| Worker requests | 14,673,310 | Already above the published 10-million request allocation |
| Worker CPU | 102,844,196.42 ms | Already above the published 30-million CPU-ms allocation |
| DO invocation requests | 5,938,132 raw requests | Not a billable request total; request types and WebSocket billing ratio require reconciliation |
| DO duration | 68,239.395452 GB-s | Observed below the published 400,000 GB-s allocation; not an invoice/headroom guarantee |
| D1 rows read / written | 5,073,264,035 / 44,580,126 | D1 analytics dataset only; do not add the overlapping query dataset |
| KV reads | 8,101,600 | Action-specific telemetry across namespaces |
| KV writes / deletes / lists | 489,240 / 304,090 / 173,690 | Distinct operation meters, not one interchangeable request allowance |

**Free Worker request/CPU headroom must not be assumed.** The observed paid-plan
period already exceeds both published included allocations, so an estimate must
budget additional Worker usage at the applicable marginal rates. Other meters
remain sampled or incomplete; no total remaining billing headroom or exact
incremental invoice is established. The billing reconciliation retains ten
feature analytics errors; the ten-minute hosted recheck retains six and its
late recollection retains four. The final expanded run retains three total-meter
errors, incomplete Worker attribution and missing active-duration control.
None establishes a total runtime cost estimate.

Historically, the [Actions billing metadata run 48315699808](https://github.com/freeappstore-online/platform/actions/runs/48315699808),
collected at **2026-12-09 13:44:56.448 UTC**, records the exact access blocker:
Cloudflare `GET /subscriptions` returned **HTTP 403**, error **10000,
"Authentication error"**. Its `subscriptionEvidence.status` is `unknown`, with
no verified plan and `currentPeriod: null`. That Actions credential cannot read
this account's subscription/period metadata. **The later read-only reconciliation
resolved this metadata blocker using existing access**, without changing
credentials, permissions or billing settings. It did not resolve missing
feature-meter evidence. A successful analytics query is not itself proof of
billing access.

## Verified operational gates

| Gate | Evidence | What remains unproven |
| --- | --- | --- |
| Expanded hosted behavior | [48320883089](https://github.com/freeappstore-online/platform/actions/runs/48320883089), source `dccbbf59`, succeeded with 20 checks | Consumer UIs, physical iOS suspension, true external slow-consumer backpressure and complete operating cost |
| MCP deployment with bounded response handling | [48319501568](https://github.com/freeappstore-online/platform/actions/runs/48319501568), source `89026d01`, succeeded | Production remains disabled; deployment is not rollout approval |
| Backend deployment | [48317308348](https://github.com/freeappstore-online/platform/actions/runs/48317308348), source `32644debe64373698b694e38361142411d5ed46a`, succeeded | Deployment is not production activation or complete cost acceptance |
| Disabled budget monitor using real GitHub OIDC | [48317699926](https://github.com/freeappstore-online/platform/actions/runs/48317699926), source `f50abf75bf42d1e14a4367368301b5bbd05a44ce`, succeeded | Disabled branch correctly performs no DO usage read and creates no alert; it does not prove a live threshold notification |

Threshold and deduplication behavior has unit coverage. Live non-disabled
threshold routing and operator response are not demonstrated by the disabled
monitor run. Production switches remain off. The operational monitor polls
aggregate admission metadata; it does not poll app state or retain app content.

The schedule nominally adds 96 metadata observations per day, plus manual runs
and retries. Each reaches the API Worker; enabled observations also make one
admission-object status request and metadata read. Disabled observations skip
that object entirely. Monitoring CPU, duration, metadata storage and provider
rounding must be included in the estimate; no zero-cost assumption is made.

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
4. Use the verified paid plan and actual billing-period window above, refresh
   its usage at acceptance time, then publish a conservative monthly workload
   estimate, rounding and a numeric incremental feature budget. If a required
   meter remains unknown, keep activation blocked.
5. Verify the configured GitHub activation-budget monitor and operational issue
   destination, including threshold/deduplication and failure behavior. This
   polls aggregate usage rather than subscribing to console events. Record who
   responds, disable steps and post-disable verification. No global account
   spending settings change.
6. Record real client and physical-phone compatibility individually. Protocol
   support does not establish consumer UI compatibility.

Operational limits, user controls and rollback remain documented in
[the app runtime guide](app-runtime.md).
