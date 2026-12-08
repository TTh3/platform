# Live device exchange

`fas.live` (SDK 0.22.0+) connects a user's active devices in the same app. It is useful for
moving a document or playlist, continuing a draft on another device, or exchanging
registered local state. It is a free platform capability with bounded usage.

**Both devices must open the same app, sign into the same account, and activate
the feature at the same time.** Signing in alone does not synchronize anything.
There is no offline mailbox, cloud backup or server-held copy of the app's data.
Transport uses authenticated TLS WebSockets. The relay sees a payload while
forwarding it; the checksum checks integrity and is not end-to-end encryption.

## Install the capability

Use the shared first-party installer to add the activation/cleanup helper and
integration guide without opening a connection:

```sh
fas add live --dry-run
fas add live
```

The same `live` capability is available through the builder/MCP capability
catalog. Fresh apps can use `fas init myapp --preset live`; the fresh-template
planner selects SDK `^0.22.0` or a compatible newer range. For existing apps,
the installer preserves package ownership: an old SDK produces an incomplete
preview before writing any files, with the supported upgrade command. In a
standard app run `(cd web && pnpm add '@freeappstore/sdk@^0.22.0')`; in a root-only
app run `pnpm add '@freeappstore/sdk@^0.22.0'`. Preview the capability again after
the package-manager upgrade. Edited generated helpers are preserved as conflicts.

Import `activateLive` from `web/src/fas-capabilities/live.ts`, pass the existing
app-owned `fas` instance and an AbortSignal, and call it only from the feature's
explicit activation action. Sign-in is needed for this feature, not for unrelated
public screens. The app still supplies payload validation and its local save or
merge policy; installation does not read, replace or delete app data.

## Activation and presence

Call `join` from an explicit action such as **Connect devices**, not during app
startup. Use a stable topic for the workflow. Topics isolate workflows inside
this app/account; another user or the app owner cannot join your channel.

```ts
const activation = new AbortController();
const channel = await fas.live.join('document-handoff', {
  label: 'My laptop', signal: activation.signal,
});
const stopPeers = channel.onPeers((peers) => renderDevices(peers));
const stopState = channel.onConnectionState((state) => renderConnection(state));
const stopErrors = channel.onError((error) => showError(error));

// Stop button or feature teardown:
function stopLive() {
  activation.abort();
  stopPeers(); stopState(); stopErrors();
  channel.close();
}
```

Each peer has a distinct connection `id` and optional label. Multiple tabs count
as separate peers. Select a peer explicitly for handoff; never infer identity from
a label. Display waiting, connected, transfer progress/failure and stopped states
without claiming a save before the receiver confirms it.

`join` lazily loads the transfer engine and resolves to a channel. This does not
mean the WebSocket is open yet: enable sending only when `channel.state` is
`open`. An activation's AbortSignal also cancels during module loading, before
the channel is returned, so UI teardown can call `activation.abort()` immediately.
The SDK does not eagerly import the transfer/sync engine. An app's service worker
may still download it according to that app's explicit precache policy.

An activation closes after two minutes without activity by default and at most
15 minutes overall. Reconnection attempts are bounded and do not extend that
deadline. After expiry, the user activates again. Sign-out/account changes close
the channel and invalidate pending work; same-account token refresh does not
silently transfer ownership of a task.

## Reliable handoff

Register a receiver before advertising readiness. An app chooses which payloads
it accepts, validates them and saves through its normal checked persistence path.
The receiver's promise must finish only when the operation has succeeded.

```ts
const stopReceiving = channel.receive(async (value, context) => {
  if (context.signal.aborted) throw new Error('Transfer stopped');
  const document = validateIncomingDocument(value); // app-owned schema/limits
  await saveDocument(document, { signal: context.signal }); // checked local save
});

// Chosen in the device picker after the channel is open:
await channel.transfer(selectedPeer.id, selectedDocument, {
  signal: transferAbort.signal,
  metadata: { purpose: 'document' },
});
showTransferred();

// Teardown also calls channel.close().
stopReceiving();
```

The SDK checks a checksum, chunks/paces the JSON payload, acknowledges chunks and
waits for the receiver handler's success. It rejects a missing receiver, invalid
payload, checksum mismatch, size limit, cancellation or timeout. `send(data, to?)`
is also available for small ephemeral control messages, with `onMessage` for
delivery. It throws when closed or backpressured; it does not promise application
acknowledgement. Use `transfer` for data that needs acceptance confirmation.

Keep receiver operations idempotent. If a connection drops after the receiver
saved but before its final acknowledgement arrives, the sender cannot know that
the save happened. Use a stable app operation/document ID and handle a retry
without duplicating records. An AbortSignal cannot undo an already committed
local write; app persistence owns transactions and rollback.

For backup transfer, send the existing `@freeappstore/sdk/backup` envelope and
run the normal preview/validation/import workflow on the receiver. Live transport
does not replace backup schema validation, explicit merge/replace choice or
transactional import. Do not send credentials, API keys, account sessions or
pending AI requests as part of an app backup.

## Opt-in local-state exchange

`sync` is an adapter for explicitly registered state. It uses the channel's one
receiver slot, so do not register `receive` on the same channel. Separate topics
can support independent handoff and synchronization workflows.

```ts
const exchange = channel.sync({
  schema: 'my-app.document',
  version: 1,
  read: () => readCurrentSnapshot(), // { revision: string, data: Document }
  validate: isDocument,             // (unknown) => value is Document
  compare: compareDocumentRevisions,
  merge: resolveDocumentConflict,   // optional; absent => conflicts reject
  apply: (snapshot, context) => commitRemoteSnapshot(snapshot, context),
  subscribe: onLocalDocumentChange, // optional => debounced push while active
  onError: showError,
});

await exchange.push(selectedPeer.id); // omit peer id to push to current peers
exchange.close();                     // releases receiver and local subscription
channel.close();                      // ends network activation
```

`compare(incomingRevision, localRevision)` returns `newer`, `equal`, `older` or
`conflict`: newer may apply, equal is a no-op, older rejects, and conflict requires
the app's `merge(incomingSnapshot, localSnapshot)` callback. Revisions must encode
the app's actual version/ancestry policy. Two independent per-device counters or
wall-clock timestamps are insufficient for safe conflict detection. The SDK
does not impose last-writer-wins or read arbitrary device storage.

`apply(snapshot, { from, signal, expectedRevision })` is app-owned and must respect
cancellation and atomically check the current local revision against
`expectedRevision` before committing. Return `false` when a newer local edit won
the race. The adapter re-reads after asynchronous work and verifies the applied
snapshot before acknowledging success. Remote
apply suppresses subscription echoes. Keep schema/version changes explicit;
incompatible state must be migrated or refused visibly. This is live exchange
while devices are active, not a durable distributed database or offline sync.

Asynchronous `read({ signal })` and `merge(incoming, local, { from, signal })`
callbacks may also observe cancellation. The adapter checks again after awaits
before invoking another callback; an account change cannot resume an old merge
against the new account's state. A real local edit during asynchronous apply is
retained and propagated rather than suppressed as a remote echo.

## Limits and operating cost

- Relay: 16 KiB/frame, 20 messages/second/socket, 8 connections/topic,
  16 connections/account/app, 8 active topics/account/app. Aggregate account
  rate/byte limits also apply. Each connection has a 16 MiB incoming wire budget;
  at most 4,096 incoming frames/lease and 64 accepted connections/account/app/UTC
  day. Three rate-limit violations terminate the lease.
- SDK: up to 4 MiB JSON/transfer, 8 KiB chunks paced at no more than
  10 messages/second, a two-minute transfer deadline and bounded reconnection.
- No default connection, polling, heartbeat or server content storage.
  Idle sockets use Durable Object hibernation. Debounce/batch changes and close
  the feature when the user finishes; do not use it for media streaming.
  A small metadata-only daily quota counter is updated once per accepted join;
  forwarding messages requires no quota database writes. A single cleanup alarm
  expires the counter after its UTC day, preserving a newer day's counter if one
  exists. Cleanup leaves no ongoing alarm when no metadata remains, so inactive
  relay storage can be reclaimed. This is retention cleanup, not a heartbeat.

Cloudflare still meters joins, incoming messages and active compute. Included
allowances are shared with the rest of the platform; this is not unlimited or
guaranteed zero-cost. Outgoing WebSocket messages have no request charge and
hibernation avoids idle duration charges under [Cloudflare's pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
See [limits](platform-limits.md) and [ADR-007](https://github.com/freeappstore-online/platform/blob/main/docs/adr/007-live-device-exchange.md).
