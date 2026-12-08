# ADR-007: Opt-in live exchange between an account's devices

## Status

Accepted — 2026-12-08. Owner authorization and delivery: #956; backend #957,
SDK #958. This amends ADR-004 only for live, same-account exchange. It does not
authorize server-held app content or general multi-user storage.

## Context

Local apps need to move a document, playlist, draft or progress between a user's
phone and computer. Requiring every app to invent room privacy, reliable file
transport and account lifecycle handling is unsafe and wasteful. Public rooms
admit other signed-in users; private rooms admit app roles. Neither means only
this account's devices, and their presence list collapses devices into one user.

The owner explicitly accepts both devices opening the same app and activating
the feature simultaneously. Keeping FAS free and inexpensive to operate takes
priority over always-on convenience or offline delivery.

## Decision

1. Add `fas.live`, activated explicitly by the app after a user action.
   `await fas.live.join(...)` lazily loads its engine; an AbortSignal may cancel
   while it loads. Creating an SDK instance does not open a connection or load
   the transfer engine. Both devices must be signed into
   the same account in the same app, join the same topic and remain available.
2. The backend derives a relay identity from the authenticated app and account.
   Topics are scoped inside it. No caller supplies a destination account, and
   app ownership grants no access to another user's channel. Tickets require
   the exact app audience. Device presence uses distinct connection IDs and
   optional user-chosen labels, without exposing credentials or IP addresses.
3. Use a separate SQLite-backed, hibernating Durable Object. Forward bounded
   WebSocket frames without persisting or logging content. Socket attachments
   contain only identity, topic, lease and rate-limit metadata. One stored
   account quota counter bounds accepted joins per UTC day. Sweep expired
   leases before delivery, presence and capacity decisions; no periodic alarm,
   activity write or polling is needed merely to retain an idle connection.
   Quota database writes happen on joins, not messages. One cleanup alarm expires
   the used day's quota metadata; it preserves a newer day's counter and leaves
   no future alarm after cleanup, allowing inactive object storage to be reclaimed.
4. Provide reliable, targeted handoff in the SDK: bounded chunks, checksums,
   acknowledgements, pacing, cancellation and deadlines. A successful transfer
   means the receiver's handler completed, not that a socket accepted a send.
   A lost final acknowledgement is an uncertain outcome; apps must make their
   application operation idempotent before retrying it.
5. Provide opt-in local-state exchange through explicit app callbacks. Apps
   register a schema, validation, revision comparison and apply/merge policy.
   The SDK does not scan storage or choose a last-writer-wins policy. Suppress
   echo during remote apply; surface stale, incompatible or conflicting data.
   Use the existing validated backup envelope when the payload is a backup.
6. Nothing is queued on the server for an offline device. Pending payloads are
   bounded and local to this activation. Sign-out or principal changes close
   channels and invalidate in-flight work; closing releases sockets, timers and
   listeners. Reconnection is bounded, with an absolute activation deadline.

## Cost and limits

No background connection by default, no heartbeats/polling, and no server content
storage. Hibernation avoids idle duration charges; it does not make the relay
zero-usage. Joining and actual messages consume Cloudflare resources. Batching
and debouncing changes are mandatory integration guidance. This service is for
occasional handoff and local-state exchange, not media streaming or a perpetual
high-frequency bus.

The relay enforces 16 KiB frames, 20 messages/second/socket, aggregate account
rate/byte caps, 8 sockets/topic, 16 sockets/account/app and 8 active topics/account/app.
Each connection has a 16 MiB incoming wire and 4,096-frame budget per lease,
and closes after three rate-limit violations, with at most 64
accepted connections/account/app/UTC day. The daily counter is metadata only,
read and written once per accepted join, rather than on every message.
SDK transfers are paced
below the relay limit and bounded to 4 MiB. Default idle expiry is two minutes;
an activation lasts at most 15 minutes and then requires explicit reactivation.
The 15-minute server authorization lease is checked on every activity: an idle
expired socket may remain physically connected but cannot receive or send data.
These account limits are independent of the old 64 public rooms/app limit.

Current Cloudflare allowances are shared with other platform usage; they are not
an unlimited free entitlement. See [Cloudflare pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
and [WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/).

## Consequences

- Reusable SDK plumbing serves any FAS app. Each app still chooses which data
  to exchange and must explicitly integrate an activation/stop flow.
- Local storage remains the source of truth. Merely signing in does not restore
  or synchronize data. Both active devices are needed for live exchange.
- No offline delivery, cloud backup, recovery after all local copies are lost,
  or access between different accounts/apps is implied. User-held backup files
  remain useful; server-backed and multi-user app data belongs on PAS.
- Existing rooms and native companion protocols remain compatible. The older
  native-specific #613/#614 proposals overlap in ideas but are not completed by
  this feature; current native behavior remains governed by ADR-002.
