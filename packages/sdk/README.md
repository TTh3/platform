# @freeappstore/sdk

Browser SDK for free apps published on **freeappstore.online**.

PWA lifecycle APIs live at `@freeappstore/sdk/pwa`, with Vite options at
`@freeappstore/sdk/pwa-config`. See [safe updates and offline capabilities](https://github.com/freeappstore-online/platform/blob/main/docs/pwa-lifecycle.md).

Device-local preferences, IndexedDB, and large-file metadata live at
`@freeappstore/sdk/persist`. This is where app data lives: FreeAppStore stores
no application data on the server ([ADR-004](https://github.com/freeappstore-online/platform/blob/main/docs/adr/004-no-server-app-data.md)).
`fas.kv`, `fas.collections`, data rooms and `fas.photos` are deprecated for app
data and kept only for existing apps; multi-user or server-backed data belongs on
[ProAppStore](https://proappstore.online). A failed save returns a status instead of throwing a
success path, and corrupt values are left in place. See
[device-local persistence](https://github.com/freeappstore-online/platform/blob/main/docs/sdk.md#device-local-persistence-freeappstoresdkpersist).

Validated backup, import, and browser file export live at `@freeappstore/sdk/backup`.
This subpath requires `@freeappstore/sdk >=0.16.21`.
The app owns the records and the merge policy. Import is all-or-nothing and does
not delete data when the capability is installed or removed. See
[backup and file export](https://github.com/freeappstore-online/platform/blob/main/docs/sdk.md#backup-and-file-export-freeappstoresdkbackup).

## Live devices

`fas.live` provides explicitly activated, private exchange between devices signed
into the same account in the same app: device presence, acknowledged transfer and
registered local-state exchange with app-owned conflict handling. Both devices
must be active together. No background connection, offline delivery or server
content storage is introduced. See [live device exchange](https://github.com/freeappstore-online/platform/blob/main/docs/live.md)
for activation, shutdown, schema/merge rules and bounded usage.

## Installation

```bash
npm i @freeappstore/sdk
```

## Usage

```ts
import { initApp } from '@freeappstore/sdk';

const fas = initApp({ appId: 'my-app' });

// Capture the OAuth callback if we're returning from sign-in. Call this once
// at app start, before any UI that depends on auth state.
await fas.auth.init();

// React to sign-in / sign-out.
fas.auth.onChange((user) => {
  console.log(user ? `Hello @${user.login}` : 'signed out');
});

// Trigger sign-in (redirects to GitHub).
document.querySelector('#signin')?.addEventListener('click', () => {
  fas.auth.signIn();
});
```

## Modules

### Auth

GitHub OAuth via redirect. Session persists in `localStorage`.

```ts
fas.auth.user;             // User | null
fas.auth.token;            // string | null
fas.auth.signIn();         // redirects to GitHub
fas.auth.signOut();        // signs out of this app
fas.auth.onChange(cb);     // fires immediately + on change, returns Unsubscribe
await fas.auth.init();     // capture callback, must be called once
```

### Data access contract

| Model | Service | Guarantee |
| --- | --- | --- |
| Device-local | `@freeappstore/sdk/persist` | This browser profile and origin only; not account sync. |
| Private per-account (deprecated, ADR-004) | `fas.kv` | Server-side `(appId, userId)` isolation; authentication required. |
| Shared documents (deprecated, ADR-004) | `fas.collections` | Owner-only until the app owner shares the collection (`fas db share`); then public reads, owner-only writes. A shared collection is public even when a query filters by owner. |
| Room-restricted (deprecated, ADR-004) | Backend data-room HTTP API | Authenticated endpoints enforce room membership. They are separate from public collections and realtime room broadcasts; the SDK does not yet provide a wrapper. See the [data-room API](../../docs/data-rooms.md). |

A collection is `'private'` (owner-only) by default. `fas.collections.collection(name, { visibility: 'public-read' })` declares in code that the collection is shared; the server enforces what the app owner set with `fas db share`. Any other visibility is rejected by the SDK type and runtime.

### Per-user KV

**Deprecated for app data (ADR-004); existing apps only.** Private per-account cloud storage scoped to `(appId, userId)` server-side. Use it for data that follows a signed-in user across devices. Requests require the account; do not gate unrelated public screens behind sign-in.

```ts
await fas.kv.set('theme', { color: 'plum' });
const theme = await fas.kv.get<{ color: string }>('theme');
await fas.kv.delete('theme');

const allKeys = await fas.kv.list();
const noteKeys = await fas.kv.list({ prefix: 'note:' });
const notes = await fas.kv.getMany<Note>(noteKeys);

// All methods accept { signal } for AbortController cleanup
const ctrl = new AbortController();
await fas.kv.get('key', { signal: ctrl.signal });
```

Limits (server-enforced): max 1MB per user, max 100 keys per user, max 64KB per value.

### Shared counters

App-wide atomic counters — not user-scoped. Anyone can read; authenticated users can increment. Decrementing is reserved for the app owner and users with a privileged app role (anything other than `member` / `viewer`). Use for vote tallies, view counts, leaderboards.

```ts
// Read (no auth required)
const all = await fas.counters.list();           // { likes: 5, views: 100 }
const views = await fas.counters.get('views');   // 100

// Increment (auth required)
const newVal = await fas.counters.increment('likes');      // +1, returns new value
const newVal2 = await fas.counters.increment('score', 10); // +10
await fas.counters.increment('lives', -1);                 // decrement — owner / privileged role only
```

Limits: max 1000 counters per app, increment range -1000 to +1000 per call.

### Realtime rooms

Durable-Object-backed WebSocket fan-out. Ephemeral — messages are not persisted. Sized for cursor presence, light collab, and Slither-style multiplayer (low state, high frequency).

```ts
const room = fas.rooms.join('lobby');

room.onPeers((peers) => console.log('peers:', peers));
room.onMessage<{ text: string }>((msg) => {
  console.log(msg.from, msg.data.text);
});

room.send({ text: 'hello' });
// later:
room.close();
```

Rooms provide ephemeral realtime broadcast, not durable storage. Rooms are open to any signed-in user by default. `fas.rooms.join('staff', { private: true })` marks a room private: from then on only users who hold an app role for this app (the app's owner, or anyone the owner granted a role with the roles API; the `member` role every user gets automatically does not count) can join it, and only such a user can make a room private. Everyone else gets `room.denied === true` (state `error`, no retry). `{ private: false }` opens a private room again. Private rooms gate who can join; messages are still ephemeral broadcast, not stored. Do not claim confidentiality beyond who can join. Limits (server-enforced): 32 peers per room, 100 msgs/sec per peer, 4KB per message, 24h idle eviction, 64 active rooms per app.

### Collections (document database)

**Deprecated for app data (ADR-004); existing apps only.** Document store for queryable data. Documents are private to their owner by default; `fas db share <collection>` lets everyone read a collection (authenticated owners still write only their own). `owner` can only be your own id, and `_owner` is hidden from other users. No SQL required — just JSON in, JSON out.

```ts
const posts = fas.collections.collection('posts', { visibility: 'public-read' });

// Create (auth required, you become the owner)
const post = await posts.create({ title: 'Hello', body: '...' });

// Query (your own documents, or everyone's once shared)
const { documents, total } = await posts.query({
  limit: 20,
  orderBy: 'created_at',
  order: 'desc',
  owner: userId,  // optional: only ever your own id
});

// Get single document
const doc = await posts.get('doc-id');

// Update (owner only)
await posts.update('doc-id', { title: 'Updated' });

// Delete (owner only)
await posts.delete('doc-id');
```

Limits: 10,000 documents per collection, 64KB per document.

### Free APIs & libraries (no proxy needed)

Many useful tools require no API key. Use them directly: Leaflet (maps), Recharts (charts), Tiptap (rich text), date-fns, react-markdown, qrcode.react, dnd-kit (drag & drop), Framer Motion, Lucide React (icons), React Hook Form, Zustand. Free APIs: Open-Meteo (weather), Nominatim (geocoding), OSRM (routing), REST Countries, and more. See [SKILLS.md](https://freeappstore.online/skills.md) for the full list.

### Secret-injecting proxy

For APIs that DO need a key, the proxy encrypts and injects it server-side.

```ts
const res = await fas.proxy.fetch('api.openweathermap.org/data/2.5/weather?q=London');
const data = await res.json();
```

### User API Key Vault

Users store their own API keys on the platform (encrypted AES-256-GCM). Apps never see plaintext keys.

```ts
// Check if user has a key configured
const hasKey = await fas.keys.has('openai');

// Redirect to platform key management page
fas.keys.manage('openai'); // key management and explicit per-app permission
const managementUrl = fas.keys.manageUrl('openai'); // native new-tab link preserves drafts

// Check all configured providers
const keys = await fas.keys.status();
```

Supported providers: OpenAI, Anthropic, Google AI, OpenRouter, Replicate, Stability AI, ElevenLabs.

### Push reminders (`fas.push`)

Scheduled Web Push notifications for the signed-in user. The platform sends a push to each of the user's devices for your app when a reminder comes due (checked every 15 minutes).

```ts
const { supported, reason } = fas.push.isSupported();
// reason 'requires-home-screen': on iPhone/iPad, add the app to the Home Screen first

// From a button tap (browsers block permission prompts outside a user gesture):
await fas.push.subscribe(); // asks permission, registers this device

await fas.push.schedule('period-due', { at: new Date('2026-11-02T09:00') });
await fas.push.schedule('log', { daily: '21:00' }, { quietHours: { start: '22:00', end: '07:00' } });
await fas.push.schedule('refill', { everyDays: 28, at: '09:00' }, { tz: 'Europe/London' });

const reminders = await fas.push.list(); // [{ reminderId, when, tz, quietHours, nextAt }]
await fas.push.cancel('log');
await fas.push.unsubscribe(); // this device only
```

Errors: `PushNotSignedInError`, `PushNotSupportedError` (with `reason`), `PushPermissionDeniedError`, `PushNotConfiguredError`.

Pushes carry **no payload**: your service worker shows the notification text, so nothing about the reminder passes through the browser's push service. With vite-plugin-pwa's `injectManifest` strategy, add this to your service worker:

```ts
import { registerFasPushHandler } from '@freeappstore/sdk/push-sw';
registerFasPushHandler({ title: 'Cycle', body: 'Time to check in.', onClick: () => '/' });
```

Keep the text generic for anything sensitive; it can show on a lock screen. Limits: 10 devices and 20 reminders per user per app.

### React Hooks

Import from `@freeappstore/sdk/hooks`. Requires React 18+ as a peer dependency.

```tsx
import { useAuth, useTheme } from '@freeappstore/sdk/hooks';

function App() {
  const { user, loading, signIn, signOut, deleteAccount } = useAuth(fas);
  const { theme, preference, setPreference } = useTheme();
  // ...
}
```

### App shell

Every app wraps itself in `Shell` from `@freeappstore/sdk/ui`: the topbar (the app's navigation and a settings icon), the app's main navigation from `nav`, and an error boundary, loading fallback, toast region, offline banner and skip link around your screens. The settings icon opens the built-in `/settings` page (`/profile` redirects): your `settings`, Appearance, Install, Account (only with `signIn`: GitHub and Google sign-in, sign out, delete account) and About. Apps are account-less by default. Declare preferences with `settings={[{ key, label, type, default }]}` and read them with `useSetting(key)`; they are saved on the device and sync across tabs. Pass `profileHref` for an app-owned settings route. The optional sign-in gate (`requireAuth`) protects app content while keeping the profile page accessible.

```tsx
import { type NavItem, PageHeader, Shell, useToast } from '@freeappstore/sdk/ui';

const NAV: NavItem[] = [
  { label: 'Notes', href: '/', title: 'Notes' },
  { label: 'Tags', href: '/tags', title: 'Tags — Notes' },
];

<Shell app={fas} appName="Notes" nav={NAV} onNavigate={navigate}>
  <Screen />
</Shell>

// In a screen: its single h1, and feedback through the shell
<PageHeader title="Tags" />
const toast = useToast(); toast.show('Saved', { variant: 'success' });
```

`onNavigate` makes nav clicks client-side (scroll and focus are handled on route changes); without it the items are ordinary links. `FasShell` is the same component under its older name. Full reference: [docs/ui.md](../../docs/ui.md#shell-the-standard-app-frame).

Omit `profileHref` and the settings icon opens the built-in `/settings` page (`ProfilePage`). Set `profileHref` for an app-owned route and render it yourself. `headerActions` is the header control slot. A custom frame uses `ToastProvider`, `AccountSection`, and the router helpers instead of patching the Shell DOM. `ProfileMenu` is a legacy dropdown. `Shell` does not mount it. Layout ownership: [composable starter contract](../../docs/composable-starter-contract.md). Migration: [Migrating from DOM overrides](../../docs/ui.md#migrating-from-dom-overrides).

### UI Components

Drop-in React components. Import from `@freeappstore/sdk/ui`. Components use CSS custom properties (`--ink`, `--accent`, etc.) to blend into your app's theme.

```tsx
import {
  Shell, PageHeader, NavBar, useToast, useDocumentTitle, useOnline,
  Avatar, SignInButton, ThemeToggle, ProfileMenu, ProfilePage,
  Spinner, Badge, Card, Tabs, Modal, ConfirmDialog, EmptyState,
  ProgressBar, SearchInput, ListRow, ErrorBoundary, KeyPrompt,
} from '@freeappstore/sdk/ui';

// Building blocks
<Spinner size={24} />
<Badge variant="success">Live</Badge>
<Card onClick={fn}>content</Card>
<Tabs tabs={[{key:'a',label:'A'}]} active="a" onChange={setTab} />
<Modal open={show} onClose={close} title="Settings">content</Modal>
<ConfirmDialog open={show} onConfirm={ok} onCancel={cancel} title="Delete?" message="Sure?" variant="danger" />
<EmptyState message="Nothing here yet" />
<ProgressBar value={75} label="Progress" />
<SearchInput value={q} onChange={setQ} />
<ListRow title="Item" subtitle="details" onClick={fn} />
<ErrorBoundary>{children}</ErrorBoundary>
<KeyPrompt app={fas} provider="openai" providerName="OpenAI" />
```

Full docs: [freeappstore.online/skills.md](https://freeappstore.online/skills.md)

## For AI Agents

Building with Claude Code, Cursor, or another AI tool? Two options:

**MCP Server (recommended)** -- your agent gets tools to check deploys, look up SDK docs, and list apps:
```json
{
  "mcpServers": {
    "freeappstore": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp.freeappstore.online/mcp"]
    }
  }
}
```

**SKILLS.md** -- full platform guide (tech stack, SDK reference, CLI, deploy flow, compliance):
```
https://freeappstore.online/skills.md
```

## Live app access for remote AI clients

`fas.runtime.expose()` lets a connected MCP client call deliberately exposed
tools in the user's open phone or browser app. Invoke it only after the user
turns on a visible **Allow AI access** control; call `session.stop()` when they
turn it off or leave that screen. Constructing `fas` does not open a relay.

```ts
// Run from the app's explicit activation action after sign-in.
const session = fas.runtime.expose({
  label: 'My phone',
  tools: [{
    name: 'list_items',
    description: 'Read the items currently shown in this pantry.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    readOnly: true,
    destructive: false,
    handler: () => pantry.getItems(),
  }],
  onStatus: (status) => setAiStatus(status),
});
// UI Stop action / screen cleanup:
session.stop();
```

Mutating tools must set `readOnly: false`, use the same state/persistence methods
as the app UI, and honor the handler's second argument `{ signal, deadline }`
before committing asynchronous work. Mark destructive tools explicitly. The
strict supported JSON Schema subset rejects unsupported constraints; local data
is never scanned or exposed automatically. Tool errors are content-free; a
mutation whose outcome cannot be confirmed is reported as `unknown_outcome`
and must not be retried blindly.

Sessions expire after 15 minutes or two minutes without a call and do not
reconnect automatically. Sign-out, account/token change, page exit and Stop
release the connection. The hosted relay forwards bounded calls/results to the
connected AI provider; app data stays local and no content is stored by FAS.
Availability is controlled by the platform rollout flag. See the
[runtime setup, limits and rollout guide](../../docs/app-runtime.md).

## License

MIT.

## Tailwind styling (SDK 0.16+)

React UI requires Tailwind 4. SDK styles are compiled by your app; they are no
longer injected at runtime. In `web/src/index.css`, after the Tailwind import, add:

```css
@source "../node_modules/@freeappstore/sdk/dist";
@source "../../node_modules/@freeappstore/sdk/dist";
```

Paths are relative to the stylesheet and cover web-local and root-hoisted installs.
Also add the token `@theme inline` mapping and animation keyframes from
[the styling guide](https://github.com/freeappstore-online/platform/blob/main/docs/ui.md#styling).
Both official templates include the complete setup. Floating UI uses opaque
`--popover` (default `var(--paper)`); `--panel` is opaque and glass is opt-in.


The connected draft hook and example are a supported SDK recipe. The canonical generated connected template is not wired to this feature in #350; carry starter wiring and adoption into #352 rather than claiming existing generated templates changed.

## Temporary photos (`fas.photos`)

**Deprecated for app data (ADR-004); existing apps only.** Keep new photos on the device (`openFileStore` / `putFile`).

```ts
const photo = await fas.photos.upload(file, { visibility: 'public' });
// photo.url works in <img>; photo.expiresAt is an epoch timestamp in milliseconds.
await fas.photos.delete(photo.id);
```

Omit `visibility` for private photos; use `fas.photos.download(id)` to retrieve
those with authentication. `fas.photos.list()` returns your live photos.
The SDK resizes to 640 px on the longest edge, re-encodes as JPEG (stripping
metadata) and targets 100 KB or less. The server independently enforces a
200,000-byte maximum, JPEG/WebP still images, dimensions and metadata stripping.
Every upload expires after 90 days, including private photos. Upload quotas are
20/user/day across all apps, 100 live/user/app and 10,000 live/app, with byte and
app daily limits too. This is temporary photo storage, not durable file storage.
See [the platform contract](../../docs/photo-uploads.md).

## Shared audio library (`fas.generation.speech`)

Browse public speech without signing in at
[the audio library](https://freeappstore.online/app/audio-library), or from your app:

```ts
const page = await fas.generation.speech.list({ state: 'ready', limit: 50 });
for (const clip of page.clips) {
  if (clip.state === 'ready') console.log(clip.text, clip.url);
}
// Keep the same filters and pass page.nextCursor to read the next page.
```

`page.counts` contains totals for the whole shared catalog, independent of your
filters. Search with `q`, filter by `profileId`, and use `speech.profiles()` to
list voices. Missing audio is generated asynchronously by contributing devices;
app owners queue public phrases with `speech.request()`. Keep private text on
device. App-specific narration remains separate from the shared catalog.
See [community generation](../../docs/community-generation.md) for job creation,
authorization and generation status details.
