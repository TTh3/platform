# Live app access through MCP

Implementation: #963, [ADR-008](https://github.com/freeappstore-online/platform/blob/main/docs/adr/008-hosted-app-runtime.md). The pilot was
**enabled** on 2026-12-10 by owner decision, before full cost acceptance. The owner
raised the shared cap from eight to **50 activations per UTC day** on 2026-12-11
(#968). SDK publication alone does not enable the service.

## User flow

Open an app that has integrated runtime tools, sign in, and choose its **Allow AI
access** control. Connect your assistant to `https://mcp.freeappstore.online/mcp`
and explicitly grant `app_read`, plus `app_write` to make changes and
`app_destructive` for destructive operations. Existing app-building permissions
do not include access to device-local data. Clients must actually request these
new scopes; reconnecting with only the default scopes does not grant them.

The assistant uses `list_open_apps`, selects the exact `app_id` and `session_id`,
reads `app_tools`, then calls `app_call`. When two devices have the same app open,
they remain distinct targets. App ownership is irrelevant: an ordinary user can
operate their own active app, and an owner cannot discover another user's state.

The app runs its own handlers, so mutations should call the same validation,
persistence and UI-update functions as buttons in the app. Successful calls update
the open app without a deploy or refresh. FAS does not scan storage or invent tools
for an app. Existing apps must integrate this API before the flow works.

Keep the phone app foregrounded where possible. Closing, suspending, changing account or stopping
AI access can make it unavailable. Manual sessions require explicit activation
again after expiry. Apps may separately offer remembered **while this app is open**
consent, described below; it does not grant the assistant missing OAuth scopes.
No offline command queue exists. An unknown outcome means
an operation might already have run: inspect current state before issuing a new
mutation. Do not automatically retry it.

## Console controls

Open [Console → Online apps](https://freeappstore.online/app/online-apps) to see
this account's currently available AI-enabled app sessions. The list shows app and
device/tab labels, reported browser/OS/device class, availability mode, expiry and exposed tool names, never food
logs, sheets, photos or other app content. Refresh checks routing metadata without
keeping sessions alive or spending a device's tool-call allowance. An app session
being online does not grant an assistant OAuth permission to read or change it.

Browser/device hints come from the app browser that requested the activation,
not the browser viewing the Console. Only bounded family/class labels are kept;
raw User-Agent strings, IP addresses, hardware models and fingerprints are not
retained for this view. Some browsers hide or mimic these details (an iPad in
desktop mode can look like a Mac). Sessions created before this metadata was added
show details unavailable until they next reconnect; they are not forced offline.

Use **Rename** to distinguish otherwise similar devices, for example
“Kitchen laptop” and “Work phone”. The friendly name is scoped to that exact active
session and survives relay hibernation, but a new connection starts with the app's
normal label. The short connection ID remains visible to distinguish tabs or
sessions that have identical browser/OS hints. This is not a persistent device
registration or a guarantee of physical device identity.

- **Disconnect** stops one exact session. Automatic recovery stays stopped for that
  running instance; reopening an app with remembered consent can connect again.
- **Pause app** stops all current sessions for that app and blocks new ones across
  browsers and reloads until **Allow app** is chosen in the Console.
- **Pause all app access** does the same for the account. **Allow app access** lifts
  the account pause and preserves individual app pauses.

Allowing access does not reactivate sessions or enable an app's consent settings.
Reconnect or reopen the app when ready. Revoking during an in-flight action has an
unknown outcome: it may already have run. Inspect app state and never blindly retry
a mutation. Pauses do not erase local data, sign the account out or change an
assistant's OAuth grant. These first-party account controls are not available to
app-scoped sessions.

The relay persists only bounded access policy metadata. Pauses and resumes update
a signed-activation cutoff so already-held or legacy activation tickets cannot
bypass revocation. Policy survives hibernation and daily admission-quota cleanup.

## App integration

Call `fas.runtime.expose` in response to an explicit user action. Display connection
status and a stop control. Explain that the connected assistant/provider receives
tool results. This is encrypted transport, not end-to-end encryption.

Also tell the user how to connect, next to the control: add FreeAppStore to their
assistant once (`https://mcp.freeappstore.online/mcp`, allowing live app access),
tap Connect, then ask the assistant to "list my open FreeAppStore apps". Link to
the user guide, <https://freeappstore.online/connect-ai>, for per-assistant steps
rather than repeating them. Name the control **Connect remote AI** under **AI
access** so the guide's wording matches every app.

Return a handler's instructive errors as an `{ error }` result: the relay passes a
thrown error on only as `tool_failed` (or `unknown_outcome` for a mutation), so the
assistant would not learn what to fix. Do the same when a result would pass the
12 KiB limit.

```ts
// The application's existing state/persistence functions.
let session: ReturnType<typeof fas.runtime.expose> | undefined;

function allowAiAccess() {
  session?.stop();
  session = fas.runtime.expose({
    label: 'My phone',
    onStatus: showAiStatus,
    tools: [
      {
        name: 'read_items',
        description: 'Read pantry item names and quantities.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        readOnly: true,
        destructive: false,
        handler: () => readPantrySummary(),
      },
      {
        name: 'add_item',
        description: 'Add a named pantry item.',
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', minLength: 1, maxLength: 64 } },
          required: ['name'],
          additionalProperties: false,
        },
        readOnly: false,
        destructive: false,
        handler: async ({ name }, { signal }) => {
          if (signal.aborted) throw new Error('Stopped');
          await addPantryItemAndUpdateUi(String(name), { signal });
          return { saved: true };
        },
      },
    ],
  });
}
function stopAiAccess() { session?.stop(); }
```

### Remembered availability while open (#975)

An app may offer a separate, off-by-default **Automatically allow remote AI while
this app is open** setting. Store consent for the exact signed-in account on this
device, outside data backups. Existing desktop/local AI permission must not silently
enable remote access. Clear the remembered permission on explicit sign-out/account
change and provide a visible disable/stop control.

While that consent is enabled and matches `fas.auth.user.id`, use:

```ts
const availability = fas.runtime.keepAvailable({
  accountId: fas.auth.user.id,
  label: 'My browser',
  tools: appTools,
  onStatus: showAiStatus,
});
// On disable, sign-out, account change, or app teardown:
availability.stop();
```

`RuntimeAvailability` exposes the same `status`, `error`, `sessionId`, `expiresAt`
and `stop()` shape as `RuntimeSession`. It announces a `while-open` session with
an authorization lease of at most eight hours, bounded by app authentication and
UTC midnight. That mode has no idle expiry or keepalive traffic. A finite lease
ends old handlers before a new admission is requested. Per-session call, byte and
request limits remain unchanged; every successful replacement connection still
spends an activation. A continuous, uninterrupted authenticated page needs about
three admissions/day, rather than reconnecting every two minutes. Navigation,
network recovery and credential rotation can add admissions.

Pagehide, browser freeze and offline events withdraw the local session; pageshow,
resume and online events can re-advertise it while consent remains enabled. Transient
failures use at most three retries with 2/10/30-second backoff, shared with rapid
offline/online flaps. Only a connection stable for at least a minute resets that
retry budget. Ordinary visibility events do not replace a healthy connection.
Quota, feature, protocol and revocation failures stay stopped until explicit
recovery. A fresh same-account credential can recover an expired token, but cannot
reset a quota refusal. Stop never reconnects.

A sleeping or OS-frozen phone may miss lifecycle events, so an advertised device
is not a promise of reachability. An actual tool-call timeout removes stale
while-open availability, reports an unknown outcome and never replays the call.
Once the page can run again, bounded recovery may create a new target session.
No application data is persisted on the platform and no lifecycle permission
substitutes for the assistant's `app_read`/`app_write` grant.

Read-only and destructive declarations are security contracts. A read-only handler
must never mutate state. Honor the handler's `AbortSignal` before side effects;
JavaScript cannot forcibly undo or stop a handler that ignores cancellation.
If a handler throws after a mutation, the relay reports an unknown outcome. Raw
handler error messages are not returned, to avoid accidental disclosure.

Schemas support object properties/required/additionalProperties; arrays with
items/minItems/maxItems; strings with minLength/maxLength; numbers and integers
with minimum/maximum; booleans, null and scalar enums. Unsupported keywords,
references, excessive nesting and prototype-related keys are rejected. Include
only API descriptions in schemas, never user content, secrets or default data.

## Initial operating limits

These are intentionally conservative admission limits, pending measurements. The
source of truth is `packages/sdk/src/runtime-protocol.ts` and backend route/relay
enforcement. The desktop loopback bridge and `fas.live` retain their own limits.

| Resource | Initial limit |
| --- | --- |
| Activation | Manual explicit action, or separate remembered account-bound while-open consent |
| Ticket | 30 seconds, single-use |
| Authorization lease | Manual: 15 minutes; while-open: 8 hours; both bounded by app authentication and UTC midnight |
| Idle expiry | Manual: 2 minutes; while-open: none; discovery does not extend authorization |
| Sessions | 4/account, 2/account/app |
| Admissions | 32/account/UTC day |
| Platform pilot budget | 50 activations total/UTC day, shared across accounts |
| Tool catalog | 16 tools, 8 KiB total metadata |
| Arguments / result / frame | 8 KiB / 12 KiB / 16 KiB |
| Tool response deadline | 10 seconds; MCP upstream request 12 seconds |
| MCP response delivery | 64 KiB transient edge buffer; 15-second absolute bound |
| Pending calls | 2/account; SDK also bounds unresolved handlers |
| Call budget | 100/session; 30/account/minute |
| Discovery and dispatch requests | 60/account/minute, with session request budget |
| Session wire budget | 512 KiB and 256 inbound frames |

The server checks authorization/idle leases before every discovery, dispatch and
response. An expired idle socket may remain physically connected while its Durable
Object hibernates, but cannot carry new data. The SDK closes it locally. This avoids
periodic server alarms merely to expire idle sockets.

The global pilot gate reserves a slot at actual activation, rather than at ticket
creation. Reservations are atomic, idempotent and are not refunded after a failed
downstream connection. Each activation ends by the current UTC day's boundary so
the previous day's sessions cannot double the next day's admitted-work budget.
A successful app-to-relay connection spends one activation even if the assistant
has missing OAuth permissions or never calls a tool. Stopping, idle expiry and
reconnecting the app do not refund that activation; a new app connection spends
another. Refreshing tools or reconnecting only the assistant account does not
activate an app and does not spend this budget. Rejected attempts after a full
budget do not spend an additional slot.

`global_daily_activation_limit` means the shared platform allowance is full;
`daily_activation_limit` means this account has used its 32 activations. Both
reset at 00:00 UTC (11:00 am in Melbourne during daylight saving). Show users the
reset in their local time. Repeated retries cannot fix an exhausted allowance,
but a deliberate availability check can succeed if an operator raises the finite
cap that day. A cap increase preserves the existing used count. Operators review
measured shared headroom and explicit owner authorization before changing
`RUNTIME_DAILY_ADMISSIONS`; a higher activation cap is not full cost acceptance.

## Cost model and release gate

The relay uses the WebSocket Hibernation API and has no idle polling, application
heartbeats or idle writes. An actual call holds a response open for at most ten
seconds. Its pending I/O may incur duration charges in both the hosted MCP and
relay Durable Objects. User think-time must not hold pending calls or timers.

Schemas, routing and quota metadata may survive hibernation. Arguments, results,
app state and handler errors never enter FAS durable storage or content logs. The
MCP library's default durable response event store is disabled; lost streams cannot
be replayed. Daily admissions and bounded lifecycle quota checkpoints may write
metadata; each tool message does not write a storage record.

Runtime tool replies drain into a bounded transient edge buffer before reaching
the external client. A slow reader therefore cannot keep the internal response
writer or its heartbeat waiting. Runtime calls must be individual MCP requests,
with request ids no larger than 128 UTF-8 bytes; batches containing runtime calls
are rejected before dispatch. Response-limit failures report an unknown outcome
without automatically retrying the operation. This bounds delivery behavior; it
does not replace provider measurements of billed duration. Upstream cancellation
is best effort: failed delivery cannot undo a mutation or prove all work stopped.

`App runtime validation` runs a real OAuth/PKCE/consent and MCP reference-client
exchange, backed by the actual runtime handlers and SDK. Its mobile browser fixture
uses synthetic app data, with Chromium and WebKit UI/persistence checks. Local mode
runs workerd on a GitHub runner. Remote mode provisions isolated, disposable
Cloudflare Workers, D1 and KV, substitutes only external GitHub identity sign-in,
and removes all canary resources after validation. It never accesses production app
content or provisions an app repository.

Run local behavior validation with `gh workflow run runtime-validation.yml`. Run
the Cloudflare measurement with
`gh workflow run runtime-validation.yml -f remote=true`. Inspect the run's
`runtime-evidence-*` artifact. Missing or delayed analytics, absent permissions,
unknown billing units, or account metrics attributed to the feature block cost
acceptance. A green local test is not cost evidence.

Before enabling either production flag, record in #963 and a dated report:

1. Exact source SHA, successful build/test/deploy runs and measured scenarios.
2. Connected-idle, active calls, slow mutation/timeout, stopped/suspended device,
   concurrent sessions, burst and reconnect results, including awake duration.
3. Feature-specific request/CPU/duration/storage usage, baseline account usage,
   plan allowances and remaining shared headroom. Account totals are not feature
   usage. Explain provider sampling, ingestion delay and measurement resolution.
4. Workload and pricing assumptions, billable-unit rounding, a numeric incremental
   feature budget and alert thresholds. Do not present an unrounded marginal
   estimate as a guaranteed bill or imply zero cost just because usage is included.
5. A conservative rollout size, then limits tightened if the budget is exceeded.
   The initial public activation stays off until these values are supported.

Pricing references (check again when accepting a report):
[Workers](https://developers.cloudflare.com/workers/platform/pricing/),
[Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/),
[provider metrics](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/).
The assistant's model subscription/token charges are separate.

Current assessment: [2026-12-10 cost evidence and rollout report](app-runtime-cost-2026-12-10.md).
It records partial hosted measurements and unresolved attribution/billing gaps;
full cost acceptance remains open; the owner enabled the capped pilot on 2026-12-10 anyway.

## Stop and rollback

Users stop immediately with the app's control, close the page or sign out.
Operators disable `RUNTIME_ENABLED` in both `packages/backend/wrangler.toml` and
`workers/mcp/wrangler.toml`, commit to main, and verify both Actions deploys.
The backend gate is authoritative; MCP's gate provides an earlier error. Existing
live sockets also check the backend flag on activity, and the SDK has finite leases.
Do not set global Cloudflare spending limits as part of this feature.

Use provider namespace/script metrics and existing operational tooling for
feature-specific usage/budget alerts. No per-message content logging or permanent
usage dashboard is required. Exhausted quotas return actionable errors and never
silently queue work. Before public activation, record the exact alert configuration
and operator response in the cost acceptance report.

The global admission gate emits only bounded, content-free threshold events at
50%, 75% and 100% of its daily budget, at most three per UTC day. These events are
diagnostic signal sources. The configured GitHub monitor below independently
reads aggregate admission usage; it does not subscribe to these console events.
The gate caps admitted-session work; it does not cap public OAuth, denied traffic
or unrelated platform charges.

## Client compatibility

The reference MCP client validates the protocol, not the consumer UIs. Dot/ChatGPT,
Grok Bot and Muse must be tested separately for OAuth, explicit scope requests,
session discovery and mutation rendering. Known related connection work is #912
(Grok Bot) and #879/#880 (Muse). A physical iPhone test is separate from WebKit
mobile emulation. Record untested or blocked clients honestly in #963.

## Operational activation-budget alerts

The configured operational destination is one open platform issue titled **Live
app runtime budget alert**, labelled `runtime-budget`, maintained by
`.github/workflows/runtime-budget-monitor.yml`. The workflow runs on a best-effort
15-minute GitHub schedule and on manual dispatch. It reads only the protected
`GET /v1/runtime-monitor/budget` aggregate metadata endpoint; it cannot discover
app sessions or execute app tools. No Cloudflare token or new stored credential is
needed: GitHub Actions OIDC is restricted to this repository's immutable id, the
org's immutable id, this exact workflow on `main`, and scheduled/manual events.

When runtime is disabled, the endpoint reports `enabled: false` and unknown
(`null`) counters without waking or reading the admission object. Runtime stays
disabled until its separate functional and measured-cost gates are accepted.

When enabled, the monitor posts the highest observed threshold: **50%, 75%, or
100%** of the global daily activation cap (currently 50). Threshold notices
are deduplicated per UTC day and level. Exhaustion or an unavailable monitor also
fails the workflow; repeated identical observation failures are suppressed for
six hours using the latest notice. Reset, recovery or disabling the feature
comments on and closes the open alert. Issue bodies contain only aggregate
counts/limits, UTC budget date, fixed reason codes and the workflow run link.

This polls the aggregate status; the server's threshold console events are not
an event stream wired to GitHub. GitHub schedules can run late and polling can
miss a last-minute threshold burst before the UTC counter resets. The server's
hard admission stop remains immediate and independent of notification delivery.
The monitor's status read is a bounded metadata read and never creates an app
session, reserves an activation or writes a per-message usage record.

Operators review #963 and the measured cost report before changing the cap. To
stop access, set `RUNTIME_ENABLED` to `0` in both backend and MCP configuration,
commit to `main`, and verify deployment. Do not raise limits or alter global
Cloudflare billing automatically in response to an alert. This is an
**activation-budget alert**, not a Cloudflare invoice or whole-account spending
limit; provider usage/headroom evidence remains a separate release requirement.

After deployment, verify the configured read path with
`gh workflow run runtime-budget-monitor.yml --ref main` and inspect its run. A
green disabled-mode run proves the protected metadata observation path; it does
not claim a real threshold was reached or a notification was delivered.
