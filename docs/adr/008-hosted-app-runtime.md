# ADR-008: Opt-in hosted MCP access to an active app

## Status

Accepted for implementation — 2026-12-09, #963. Production activation is gated
on functional and cost evidence. This extends ADR-004's ephemeral relay allowance;
it does not introduce server-held application content.

## Decision

An app may explicitly offer a bounded catalog of tools to authenticated MCP clients
of the same FAS account while that app remains open. Handlers run on the device,
against its local state. The app must offer visible activation, status and stop
controls, and explain that tool results reach the connected AI client/provider.
There is no claim of end-to-end encryption or that content stays on the device.

The existing `fas.live` relay remains a same-account, same-app device exchange.
Hosted AI clients have different discovery, authorization and request/response
needs. A separate `RuntimeRelay` Durable Object, keyed by authenticated account,
routes app-defined tools without weakening `fas.live` or sharing public rooms.
An app-bound session admits a device for that exact app. A console session behind
MCP OAuth selects an explicit app and session; app ownership grants no extra access.

New OAuth scopes `app_read`, `app_write` and `app_destructive` require explicit
grants. Existing publishing and builder scopes do not imply app-runtime access.
Discovery requires `app_read`; dispatch checks the registered tool's read-only and
destructive declarations against the actual granted permissions. Read-only mode
removes mutation permissions. Apps still validate operations in their handlers.

The relay registers sockets with the WebSocket Hibernation API. Attachments hold
only routing, bounded tool schemas and authorization/quota metadata. Application
arguments, results, errors and state are never written to storage, attachments or
logs. A small daily admission counter may be stored with bounded cleanup. Tool
schemas describe APIs and must not embed user content or secrets.

No connection starts merely because the SDK is initialized. No polling, heartbeat,
whole-state stream, offline mailbox, inference, voice or media service is added.
Manual activation retains its short authorization and idle leases; reconnection
requires another deliberate user activation. On 2026-12-11 the owner requested
remembered, account-bound availability while an app is open (#975). Apps may now
offer a separate off-by-default setting and use `runtime.keepAvailable`. It grants
a finite while-open lease, at most eight hours/auth expiry/UTC midnight, with no
idle expiry, polling or keepalive. Legacy manual activation does not change.
The SDK may re-advertise after finite lease expiry or page/network recovery under
that remembered consent, with a shared three-retry 2/10/30-second backoff budget.
Rapid successful welcome/disconnect or offline/online cycles do not reset retries;
a stable minute does. Quota/feature/revocation failures require explicit recovery.
Every replacement connection spends the existing admission allowance; neither
the global 50/day nor account 32/day caps are increased. All call/frame/byte
limits remain enforced over the longer session.

Remembered permission is a device/account preference, not backup app data or a
new OAuth grant. Stop, disable, sign-out and account change invalidate the local
session and pending work; a new account must independently opt in. A suspended
phone cannot accept an indefinitely queued command. Page freeze/hide events
withdraw when available; stale while-open availability is closed after an actual
call timeout, preserving its unknown outcome. No mutation is retried.

A dispatched call holds a bounded HTTP response open while the device handles it.
This pending I/O can incur Durable Object duration: hibernation is an idle-session
optimization, not a claim that calls are free. The initial call deadline is ten
seconds; completed/failed calls release their timers and pending state. Discovery
and calls have rate limits, sessions have finite call and byte budgets, and daily
admissions bound reconnect abuse. All limits are enforced on the trusted relay.

A separate global admission object reserves a finite, configured number of pilot
activations per UTC day across accounts. Initially eight, the owner raised this
cap to 50 on 2026-12-11 (#968); the per-account cap remains 32. Reservation writes occur only on activation, never on
tool messages, and leases end by the reservation day's boundary. A cap must not
be confused with a complete account bill cap: unauthenticated traffic, OAuth and
other platform work remain outside these admitted-session limits.

After a mutation is sent, a lost response is an **unknown outcome**, not evidence
the mutation failed. Neither the relay nor SDK automatically replays it. The
assistant should inspect current state before deciding whether to issue a new
operation. A success means the app's handler completed; handlers must use the same
validation, persistence and UI state-update path as direct user actions.

## Rollout and cost gate

The backend feature switch defaults to off during validation. Existing MCP and
device exchange remain usable. Activation requires a reviewed functional run and
a dated cost report covering the full hosted MCP/OAuth/backend/device path,
connected idle time, slow calls, timeouts and concurrent sessions. Shared-account
headroom must be reported separately from feature usage. Missing analytics is a
release blocker, not evidence of zero usage.

Numeric limits, measured assumptions, budget and rollback procedure live in
[the runtime operations guide](../app-runtime.md). Prefer provider metrics over
per-message application logging. Stop controls must be specific to this feature;
this work does not change account-wide Cloudflare billing settings.

## Consequences

Published apps need to adopt the SDK and deliberately expose meaningful tools.
Publishing an app alone does not make its local data remotely accessible. Pantry
is the motivating workflow, not an implicit migration of every published app.
Client OAuth compatibility and physical phone background restrictions are measured
and reported individually; a protocol smoke test does not prove a ChatGPT, Grok Bot
or Muse integration has been exercised.
