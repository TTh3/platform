import { BACKUP_EXAMPLE, CONNECTED_DRAFT, FORM_EXAMPLE, PERSISTENCE_EXAMPLE } from "../../../packages/cli/src/lib/developer-recipes";

// The @freeappstore/sdk reference the MCP hands to connecting AIs (#91). Apps
// built over the MCP only use the Shell, its navbar and the SDK components if
// this output tells the building AI they exist, so every build path (the
// reference, platform_guide, create_app) leads with the Shell and real nav.

/**
 * The build hand-off every create-app path returns: what the calling AI must do
 * first, before writing any screen.
 */
export const BUILD_HANDOFF_BLOCK = `## Build it on the Shell (supported default)
1. Wrap the whole app in \`<Shell>\` from "@freeappstore/sdk/ui" with a \`nav\` entry for every primary screen, not every detail route:
   \`<Shell app={fas} appName="My App" nav={NAV} onNavigate={navigate}>\`. The Shell renders the topbar
    (navigation and a settings icon that opens Settings; no avatar or sign-in) and the navigation as
   \`<nav aria-label="Main">\`. Do this first, on the first render, even for a one-screen app. This is the supported default.
2. Start each primary screen with \`<PageHeader title="…" />\` (its one h1). Use \`useToast\` for feedback.
3. Build repeated controls from the SDK components (\`sdk_reference\` feature "components"). A custom frame, sidebar, bottom nav, or detail route is allowed under the composable starter contract when it keeps accessibility, platform identity, and security. Do not mount \`SignInButton\` or \`ProfileMenu\` in the header. The avatar opens \`ProfilePage\` (or \`profileHref\`).
4. FreeAppStore is free: no subscription, paywall or upgrade screen. Leave \`requireAuth\` off unless
   the whole app needs sign-in.
Full example: \`sdk_reference\` feature "shell".`;

const SHELL = `## Shell: the standard app frame (start here)
\`Shell\` is the supported default frame. It stays put while screens change:
topbar (app name only, compact avatar to the profile page), main navigation, error boundary, loading fallback, toasts, offline banner and skip link.
A custom frame, sidebar, bottom nav, or detail route is allowed under the composable starter contract. Do not mount \`SignInButton\` or \`ProfileMenu\` in the header. The settings icon opens \`ProfilePage\` (Settings) unless \`profileHref\` is set. Declare app preferences with Shell's \`settings\` prop and read them with \`useSetting(key)\`: they are saved on the device. Apps are account-less unless \`signIn\` is set.

\`\`\`tsx
import { useEffect, useState } from 'react'
import { initApp } from '@freeappstore/sdk'
import { type NavItem, PageHeader, Shell, useToast } from '@freeappstore/sdk/ui'

// Replace this example identity with the app id provisioned for your repository.
const fas = initApp({ appId: 'your-app-id' })

// One entry per primary screen. \`title\` becomes the browser tab title on that route.
const NAV: NavItem[] = [
  { label: 'Notes', href: '/', title: 'Notes' },
  { label: 'Tags', href: '/tags', title: 'Tags — Notes' },
]

export default function App() {
  const [path, setPath] = useState(location.pathname)
  useEffect(() => {
    const sync = () => setPath(location.pathname)   // back/forward
    addEventListener('popstate', sync)
    return () => removeEventListener('popstate', sync)
  }, [])
  const navigate = (href: string) => { history.pushState(null, '', href); setPath(location.pathname) }

  return (
    <Shell app={fas} appName="Notes" nav={NAV} onNavigate={navigate}>
      {path === '/tags' ? <Tags /> : <Notes />}
    </Shell>
  )
}

function Notes() {
  return <PageHeader title="Notes" />
}

function Tags() {
  const toast = useToast()
  return (
    <>
      <PageHeader title="Tags" actions={<button onClick={() => toast.show('Example notification', { variant: 'info' })}>Show notice</button>} />
      {/* screen content, built from the SDK components */}
    </>
  )
}
\`\`\`

### How do I add navigation?
- List every screen in \`nav\` (\`{ label, href, icon?, title? }\`). The Shell renders it in the topbar as
  \`<nav aria-label="Main">\`, marks the current screen \`aria-current="page"\` (\`/tags/42\` marks \`/tags\`),
  collapses to a menu button on phones, and is keyboard and screen-reader operable.
- \`onNavigate(href)\` makes nav clicks client-side (pushState + your route state, or a router's
  \`navigate\`). Without it the items are ordinary links; the host serves the app for any path, so render
  the screen for \`location.pathname\`.
- \`renderNav({ items, currentPath, onNavigate })\` replaces the built-in navbar; the result still goes in
  the topbar. Render a \`<nav aria-label="Main">\`.
- Detail routes do not need a nav item. A custom sidebar or bottom nav is allowed under the composable starter contract. Do not add a second account menu.

### Built in (nothing to enable)
- Error boundary: a screen that throws shows "Try again" instead of a white page; the topbar stays. The
  error is logged to \`fas.log\` (category \`react.error-boundary\`). \`renderError({ error, reset })\` replaces it.
- Loading: a \`<Suspense>\` spinner while a \`React.lazy\` screen loads. \`renderLoading()\` replaces it.
- Toasts: one polite live region. \`const toast = useToast(); toast.show('Saved', { variant: 'success' })\`
  (variants info | success | error; \`duration\` ms, 0 = until dismissed). \`Shell\` includes the provider.
  A custom frame mounts \`ToastProvider\`; without either, \`useToast\` throws.
- Offline banner under the topbar while the connection is down. \`useOnline()\` gives screens the same signal.
- Tab title per route: \`title\` on a nav item, or \`useDocumentTitle('…')\` in the screen (wins).
- Skip link to \`<main id="main">\`. With \`onNavigate\`, route changes scroll to the top (back/forward restores
  the position) and move focus to the new screen's \`PageHeader\`.

### Shell props
| Prop | |
|---|---|
| \`app\` | The \`initApp()\` instance. Required. |
| \`appName\` | Shown in the topbar. |
| \`nav\` | The app's screens: \`NavItem[]\`. |
| \`onNavigate(href)\` | Client-side navigation for nav clicks. |
| \`headerActions\` | Header control slot, rendered beside the profile avatar. App buttons go here. The avatar stays a profile link in both auth states and never signs in. |
| \`profileHref\` | Optional app-owned settings route. Omit it and the settings icon opens built-in \`/settings\` (\`ProfilePage\`; \`/profile\` redirects). A custom route renders its own page. |
| \`settings\` | Declared preferences (\`{ key, label, type: toggle/select/number/slider/text, default }\`), rendered first on Settings and saved on the device. Read with \`useSetting(key)\`. |
| \`signIn\` | Default false (no accounts). True adds Settings > Account with GitHub and Google sign-in. |
| \`renderNav(ctx)\` | Replace the built-in navbar. |
| \`requireAuth\` | Show a sign-in screen until the user signs in. Default false. |
| \`showThemeToggle\` | Default true. |
| \`about\` | What the app is. Shown at the very bottom of the built-in Profile, followed by a link to the app's FreeAppStore listing. About is never its own screen or nav item. |
| \`statusBar\` | Default true. Bottom strip of an installed app: its name and address; none in a browser tab. \`false\` removes it. |
| \`renderError(ctx)\` / \`renderLoading()\` | Replace the error / loading fallback. |

FreeAppStore is free: there is no paid tier, subscription or upgrade screen. The only gate is
\`requireAuth\`; use it only when the whole app needs sign-in (most apps work signed out with
localStorage). \`FasShell\` is the same component under its older name.`;

/** Every export of @freeappstore/sdk/ui, with its props. */
const COMPONENTS = `## Components (@freeappstore/sdk/ui)
Everything below imports from '@freeappstore/sdk/ui'. Components use the CSS tokens (--ink, --accent, …)
so they follow the app's light/dark theme. Prefer them to hand-rolled equivalents.

**App frame and screens**
- \`Shell\` (alias \`FasShell\`) — the app frame; see feature "shell". Props: app, appName?, nav?, onNavigate?, headerActions?, profileHref?, settings?, signIn?, renderNav?, requireAuth?, showThemeToggle?, about?, statusBar?, renderError?, renderLoading?
- \`PageHeader\` — a screen's single h1. Props: title, description?, actions?
- \`NavBar\` — the navbar Shell renders from \`nav\`, for custom layouts. Props: items, currentPath?, onNavigate?
- \`activeHref(items, path)\` — which nav item is current. \`useCurrentPath()\` — [path, setPath], follows back/forward.
- \`OfflineBanner\` — the offline notice Shell shows; for layouts without Shell.
- \`ToastProvider\` — toast queue for a custom frame. \`Shell\` already includes one. Props: children.
- \`ShellErrorBoundary\` — the render-error boundary \`Shell\` uses around the screen. Props: app, resetKey, renderError?, children.
- \`SkipLink\` — skip link targeting \`<main id="main">\`. Props: mainRef.
- \`useRouteChangeEffects(location, mainRef, enabled)\` — focus and scroll on client-side moves. Returns the function to call before a forward navigation.

**Feedback**
- \`useToast()\` — { show(message, { variant?, duration? }), dismiss(id) }. Needs \`Shell\` or \`ToastProvider\`.
- \`Spinner\` — size?, color?
- \`ProgressBar\` — value, max?, color?, height?, label?
- \`Badge\` — children, variant? ('default' | 'accent' | 'success' | 'warning' | 'danger')
- \`EmptyState\` — message, title?, icon?, action?
- \`ErrorBoundary\` — children, fallback? (Shell already has one around every screen)

**Content**
- \`Card\` — children, onClick?, padding?
- \`ListRow\` — title, subtitle?, icon?, trailing?, onClick?
- \`Tabs\` — tabs: { key, label }[], active, onChange (for switching within one screen; screens go in \`nav\`)
- \`SearchInput\` — value, onChange, placeholder?

**Overlays**
- \`Modal\` — open, onClose, children, title?, maxWidth?
- \`ConfirmDialog\` — open, onConfirm, onCancel, title, message, confirmLabel?, variant? ('danger' | 'default')

**Account (the Shell header is a compact avatar, not these buttons)**
- \`AccountSection\` — embeddable account block for a custom frame. Signed out it offers GitHub and Google and a link to Settings. Signed in, the avatar and name link to Settings. \`children\` is app-specific settings. The link never signs in. Props: app, profileHref?, onNavigate?, location?, children?
- \`useSetting\` — (key). Hook returning [value, setValue] for a setting declared on Shell's \`settings\`; saved on the device and synced across tabs.
- \`SignInPrompt\` — app, action?, onNavigate?. In-place prompt for a feature that needs an account; links to Settings > Account. Hidden when signed in.
- \`ReportButton\` — app, contentId, contentType?, label?, onNavigate?, className?. One-line Report control for content the app shows; opens a dialog (reason + note). Signed-out users are asked to sign in first. The owner reviews reports in the Creator Console.
- \`SignInButton\` — app, label?, provider?. Used in the Account section of \`ProfilePage\` for GitHub and Google. Not the Shell header.
- \`Avatar\` — user, size?. The compact profile link.
- \`ProfileMenu\` — app, showThemeToggle?, children?. Legacy dropdown. Shell does not mount it.
- \`ProfilePage\` — app, showThemeToggle?, appName?, about?, signIn?, settings?. The Settings page Shell renders at \`/settings\` unless \`profileHref\` is set: settings, Appearance, Install, Account (only with signIn), About (\`about\`, then a link to the app's FreeAppStore listing).
- \`ThemeToggle\`, \`TextSizeToggle\` — no props. \`useTextSize()\` — the text size preference (\`sm\`, \`default\`, \`lg\`, \`xl\`, \`xxl\`); \`TEXT_SIZES\` — those steps with labels and root font-size scale.

**Friends**
- \`FriendsList\` — app, onSelectFriend?
- \`AddFriendButton\` — app, userId
- \`FriendRequestBadge\` — app

**Voice** (with \`useVoiceInput\` from '@freeappstore/sdk/hooks')
- \`VoiceButton\` — voice, disabled?, size?
- \`VoiceTextArea\` — value, onChange, voice, placeholder?, disabled?, rows?, onSubmit?

**API keys and info**
- \`KeyPrompt\` — app, provider, providerName?, message? (asks the user to add a key to their vault)
- \`BuildInfo\` — version?, commit?, buildDate?, extra?
- \`StatusBar\` — no props. Narrow bottom strip of an installed app: its name and address; nothing in a browser tab. Shell renders it by default; \`statusBar={false}\` on Shell removes it. Keep it in normal apps.
- \`Footer\` — text? (opt-in; Shell does NOT include it automatically)

**Routing** (keep pathname, query and hash; these do not replace the app's router)
- \`routeUrl(href)\` — resolve an href against the current page. Returns a URL or null.
- \`routeHref(url)\` — pathname + query + hash for a same-origin URL, otherwise the full href.
- \`canFollowLink(event, href)\` — true for a plain left click on an in-app link. Modified clicks, downloads, external URLs and other windows stay with the browser.
- \`isLocalRoute(url)\` — whether a resolved URL stays on this origin.
- \`useCurrentLocation(controlled?)\` — [href, setHref], including query and hash. Follows back/forward.
- \`profileReturnHref(location)\` — a safe in-app \`returnTo\`, or \`/\`.

**Hooks**
- \`useDocumentTitle(title)\` — the tab title for the current screen.
- \`useOnline()\` — whether the browser is online.
- \`useStandalone()\` — whether the app runs installed (PWA standalone).

For a complete editable dialog with labels, validation and rejected-save handling,
request feature "forms". The example is optional and keeps its model app-owned.`;

const SECTIONS = {
  shell: SHELL,
  components: COMPONENTS,
  forms: `## Editable forms
Use the existing Modal and labelled native controls. The app owns validation and persistence;
an SDK result failure must cause onSave to throw. This is an editable example, not a required schema.
\`\`\`tsx
${FORM_EXAMPLE}\`\`\``,
  "connected-data": `## Private account data in a public app
Deprecated for app data (ADR-004): FreeAppStore stores no application data on the server. Kept only for existing apps; new apps use feature "persistence" (device-local), and multi-user or server-backed data belongs on ProAppStore (proappstore.online).
This complete component is the connected starter's actual example. Place it at
web/src/components/ConnectedDraft.tsx; it uses the starter's existing PWA controller.
Custom frames can adapt that import to their own controller. Account state, stale loads,
save failures and account changes are handled by useConnectedKvDraft. Device storage is
not account synchronization, and filtering public collections does not make them private.
\`\`\`tsx
${CONNECTED_DRAFT}\`\`\``,
  auth: `## Auth
\`\`\`tsx
import { initApp } from '@freeappstore/sdk'
const fas = initApp({ appId: 'my-app' })
// fas.auth.signIn()  — GitHub by default; google, apple, email when configured
// fas.auth.signOut()
// fas.auth.token     — current session token (string | null)
// fas.auth.user      — current user ({ id, login, avatarUrl } | null)
\`\`\``,
  kv: `## Per-user KV Storage
Deprecated for app data (ADR-004): FreeAppStore stores no application data on the server. Kept only for existing apps; new apps use feature "persistence" (device-local), and multi-user or server-backed data belongs on ProAppStore (proappstore.online).
The following are API call fragments: fas is an initialized app. Call them inside an
authenticated feature handler and handle rejection; public screens stay reachable.
For a complete account-switch-safe component, request feature "connected-data".
\`\`\`tsx
await fas.kv.set('key', { any: 'json' })
const val = await fas.kv.get('key')
await fas.kv.delete('key')
const keys = await fas.kv.list()                // all keys
const filtered = await fas.kv.list({ prefix: 'draft:' })
const many = await fas.kv.getMany(['k1', 'k2']) // batch read
\`\`\`
Limits: 1 MiB/user/app, 100 keys/user/app, 64 KiB/value. The KV routes do not enforce separate daily-active-user or per-minute KV caps.`,
  persistence: `## Device-local persistence

This is where FreeAppStore app data lives: the platform stores no application data on the server (ADR-004). Data stays on this device and origin; it is not \`fas.kv\` (deprecated for app data). Use feature "backup" to move it between devices; multi-user or server-backed data belongs on ProAppStore. Check every result.ok before accessing result.value or reporting a successful save. A missing record is different from a failed read; never silently reset unreadable data.

\`\`\`ts
${PERSISTENCE_EXAMPLE}\`\`\`

Preferences use getPreference(namespace, key, validator) and setPreference(namespace, key, value). watchPreference is a cross-tab storage-changed notification, not a merge and not conflict resolution. The SDK also provides withTransaction, openFileStore, putFile, getFile, getFileMetadata, listFiles, installCapability and getCapability. putFile requires app-owned resolveConflict when IDs collide. not-installed is different from unavailable. See the optional persistence capability guide for integration.`,
  backup: `## Validated backup and file export

Device-local copy of app-owned data, not fas.kv. The app owns its schema, migrations and conflict policy. Installing or removing the capability does not delete saved data.

\`\`\`ts
${BACKUP_EXAMPLE}\`\`\`

previewBackup checks the envelope version, checksum, size and whole payload before writes. Check result.ok before reading result.value.preview.counts. Display those counts and require an explicit merge or replace choice. Never filter malformed records into a valid empty replacement.

A failed apply causes an attempt to restore the snapshot. A successful restore reports failure with the previous data restored; reason 'rollback' means restore also failed and stored data may be partial. Do not promise unconditional atomicity. shareOrDownloadBackup uses navigator.share when canShare permits, otherwise an object URL download with release cleanup, otherwise copyable JSON text. registerBackupCapability and mountBackupExample support optional integration; mountBackupExample disables import until preview and an explicit choice exist.`,
  counters: `## Shared Counters
\`\`\`tsx
const count = await fas.counters.get('likes')        // public, no auth
await fas.counters.increment('likes')                 // +1, requires auth
await fas.counters.increment('score', 10)             // +10
await fas.counters.increment('lives', -1)             // decrement
const all = await fas.counters.list()                 // all counters
const filtered = await fas.counters.list({ prefix: 'vote:' })
\`\`\`
Not user-scoped. Atomic. Use for votes, views, leaderboards.`,
  collections: `## Collections (Document Database)
Deprecated for app data (ADR-004): FreeAppStore stores no application data on the server. Kept only for existing apps; new apps use feature "persistence" (device-local), and multi-user or server-backed data belongs on ProAppStore (proappstore.online).
\`\`\`tsx
const posts = fas.collections.collection('posts', { visibility: 'public-read' })
const doc = await posts.create({ title: 'Hello', body: '...' })
const post = await posts.get(doc.id)
const all = await posts.query()
const mine = await posts.query({ owner: fas.auth.user?.id })
await posts.update(doc.id, { title: 'Updated' })
await posts.delete(doc.id)
\`\`\`
Queryable JSON documents with ownership. A collection is private to each document's owner
by default (you read only your own; \`owner\` can only be your own id; \`_owner\` is hidden
from others). Other users can read it only after the app owner runs \`fas db share posts\`;
shared data is public: a client-side owner filter or hidden UI is not confidentiality.
Room access rules require a separately authorized backend.`,
  rooms: `## Real-time Rooms (WebSocket)
\`\`\`tsx
const room = fas.rooms.join('my-room')
room.onMessage((msg) => console.log(msg.from.login, msg.data))
room.onPeers((peers) => console.log('peers:', peers))
room.onConnectionState((state) => console.log('connection:', state))
room.send({ type: 'move', x: 10, y: 20 })
room.close()
\`\`\`
Limits: 32 peers/room, 64 active rooms/app, 100 messages/second/peer, 4 KiB/message. New rooms return 429 at capacity; messages are ephemeral. Rooms are open to any signed-in user; \`fas.rooms.join(id, { private: true })\` restricts a room to users holding an app role for this app (the automatic member role does not count); a refused user gets \`room.denied\`.`,
  live: `## Live devices (private same-account exchange)
Install through the first-party capability installer with id live (CLI: fas add live --dry-run, then fas add live). New projects may use fas init --preset live. Requires SDK0.22.0+; older existing apps receive the exact dependency upgrade command before any capability files are changed.
Explicitly activate on both devices, signed into the same account in the same app. Creating an SDK instance opens no socket. Use a stable topic per workflow; channels are app/account-isolated, including from app owners. Existing rooms are a separate public/app-role capability.
\`\`\`ts
const channel = await fas.live.join('document-handoff', { label: 'My laptop', signal: activation.signal })
channel.onPeers((peers) => renderDevices(peers))
channel.onConnectionState((state) => renderConnection(state))
channel.onError((error) => showError(error))
channel.receive(async (value, { signal }) => {
  await validateAndSaveLocally(value, signal)
})
await channel.transfer(selectedPeer.id, selectedDocument, { signal: abort.signal })
channel.close()
\`\`\`
Transfer resolves only after the receiver handler succeeds. Keep operations idempotent because a lost final ACK leaves the outcome uncertain. For backups, send the SDK backup envelope and preserve preview/validation/merge/replace/transaction semantics.
\`channel.sync({schema,version,read,validate,compare,apply,merge?,subscribe?})\` exchanges explicitly registered snapshots \`{revision,data}\`; compare incoming/local revisions as newer/equal/older/conflict, require an app merge for conflicts, and atomically guard apply with expectedRevision. It owns the one receiver slot; do not combine sync and receive on the same channel. Never scan storage or send credentials/pending account requests.
Limits:16KiB frames,4MiB SDK transfer,20messages/s/socket,8connections/topic,16/account/app,8topics/account/app,16MiB and4096incomingframes/connection lease,3rate-limit violations terminate a lease,64acceptedjoins/account/app/UTCday. SDK defaults:2min idle,15min absolute activation,3bounded reconnect attempts; explicit reactivation after close. Join lazily loads the engine and resolves a channel; enable sending only once state is open. No default connection/polling/heartbeat/offline queue/server content storage. Hibernating relay, one metadata quota update/join, no per-message quota database writes. Expired quota metadata is reclaimed by a cleanup alarm with no ongoing schedule after cleanup. Cloudflare usage is bounded, not unlimited/free of infrastructure consumption. Full contract: https://docs.freeappstore.online/live/.`,
  proxy: `## Secret-injecting API Proxy
\`\`\`tsx
const weather = await fas.proxy.fetch('api.openweathermap.org/data/2.5/weather?q=London')
const data = await weather.json()
\`\`\`
Calls third-party APIs without exposing keys. Every host must be on the app's allowlist (\`fas proxy allow\`; a host with no rule gets a 403 naming it): developer-key hosts need \`--secret\`/\`--inject\`, user-key vault providers (OpenAI, Anthropic, ...) need \`--user-key\`.`,
  keys: `## User API Key Vault
\`\`\`tsx
// Check if user has a key
const hasKey = await fas.keys.has('openai')

// Redirect to platform key management page
fas.keys.manage('openai') // key management + explicit app consent
const url = fas.keys.manageUrl('openai') // safe native new-tab link; no grant/navigation

// Check all configured providers
const keys = await fas.keys.status()
// [{ provider: 'openai', label: '...', createdAt: ..., lastUsedAt: ... }]
\`\`\`
Users store their API keys on the platform (encrypted AES-256-GCM). Apps never see plaintext keys. Use \`<KeyPrompt>\` component to prompt users when a key is missing. Supported providers: OpenAI, Anthropic, Google AI, OpenRouter, Replicate, Stability AI, ElevenLabs. A key is used only from a first-party session, by the app owner, or after that user explicitly permits this provider/app on the hosted key page. Opening the page or saving a key never grants access. status exposes configured providers plus granted; has is false when granted is false. Revoke blocks future requests. Deleting a key revokes its app grants. App tokens cannot grant themselves permission. Preserve drafts with a native new-tab link to manageUrl and explicit retry after the user returns.`,
  push: `## Push Reminders (fas.push)
\`\`\`tsx
const { supported, reason } = fas.push.isSupported()
// reason: 'ok' | 'requires-home-screen' (iPhone/iPad: Add to Home Screen first) | 'browser-unsupported'
fas.push.permission()            // 'default' | 'granted' | 'denied'

await fas.push.subscribe()       // call from a button tap: asks permission, registers this device
await fas.push.unsubscribe()     // this device only

// One-shot, daily, or every N days; times are HH:MM in tz (default: the device's zone)
await fas.push.schedule('period-due', { at: new Date('2026-11-02T09:00') })
await fas.push.schedule('log', { daily: '21:00' }, { quietHours: { start: '22:00', end: '07:00' } })
await fas.push.schedule('refill', { everyDays: 28, at: '09:00' }, { tz: 'Europe/London' })
await fas.push.list()            // [{ reminderId, when, tz, quietHours, nextAt }]
await fas.push.cancel('log')
\`\`\`
Errors: PushNotSignedInError, PushNotSupportedError (.reason), PushPermissionDeniedError, PushNotConfiguredError. Sent by the platform every 15 minutes; repeats keep local time across DST; quiet hours hold a reminder until they end.

Pushes carry NO payload: the service worker shows the text. With vite-plugin-pwa \`strategies: 'injectManifest'\`:
\`\`\`ts
// src/sw.ts
import { registerFasPushHandler } from '@freeappstore/sdk/push-sw'
registerFasPushHandler({ title: 'Cycle', body: 'Time to check in.', onClick: () => '/' })
\`\`\`
Keep the text generic for anything sensitive (it can show on a lock screen). Limits: 10 devices and 20 reminders per user per app.`,
  generation: `## Community generation (fas.generation)
Signed-in users' devices generate pregenerated assets (TTS narration) with a local model the app supplies; the server verifies each upload and stores the first accepted result write-once.
\`\`\`tsx
// Owner
const set = await fas.generation.createSet({ kind: 'tts', model: 'kokoro', modelVersion: '1.0', params: {}, formats: ['audio/ogg'], maxBytes: 5_000_000, replicas: 1 })
await fas.generation.addJobs(set.id, [{ key: 'ch1:p1', input: { text: 'Hello.' } }])  // 1-500 per call
await fas.generation.withdraw(jobId)            // job reopens
await fas.generation.blockContributor(userId)   // withdraws all their artifacts
await fas.generation.listSets()                 // [{ ...set, counts: { jobs, open, accepted, leased, pending, rejected, withdrawn } }]
await fas.generation.listJobs(set.id, { status: 'open', cursor })  // { jobs: [{ key, status, inputPreview, artifact, submissions }], nextCursor }

// Contributor: claim → generate → submit until no work, abort, or lease expiry
const { submitted, stopped } = await fas.generation.contribute({
  models: [{ model: 'kokoro', modelVersion: '1.0' }],
  generate: async (job) => ({ file: await synthesize(job.input.text), meta: undefined }),
})
await fas.generation.claim({ models: [{ model: 'kokoro', modelVersion: '1.0' }] })  // job | null (15-min lease)
await fas.generation.extendLease(job)          // +15 min, at most 2 h after the claim; contribute() does this itself
await fas.generation.mySubmissions()            // [{ id, jobId, status, reason, createdAt }]
await fas.generation.openWork()                 // this app's sets the user could claim now: [{ setId, model, modelVersion, params, open, ... }]

// Public, no sign-in
const artifacts = await fas.generation.manifest(set.id)  // [{ key, url, metaUrl?, contentType, durationMs, sha256, ... }]
\`\`\`
\`submit(job, file, { meta?, attestation? })\` uploads one result against the job's lease. Uploads stay private until verified (format, size, duration, optional replicas; no AI compute).`,
  reports: `## Content reporting (fas.reports)
\`\`\`tsx
import { ReportButton } from '@freeappstore/sdk/ui'
<ReportButton app={fas} contentId="the-enchiridion/4" contentType="recording" />   // one line next to any user-visible item

// Or call it yourself (signed-in users only; reports are never anonymous):
await fas.reports.submit({ contentId: 'the-enchiridion/4', contentType: 'recording', reason: 'poor_quality', note: 'crackly' })
// reason: 'wrong' | 'poor_quality' | 'offensive' | 'other'; note: at most 500 characters
\`\`\`
\`contentId\` is the app's own stable id for the item (an asset key, a generation job key). One open report per user and item, 20 new reports per user and app per hour. The owner reviews reports grouped by item in the Creator Console (app > Reports) and resolves or dismisses them; for community-generated assets they can also reject the asset and requeue its job. The owner sees the reporter's GitHub login, never an email. Show Report wherever user-visible content (generated or user-submitted) is displayed.`,
  hooks: `## React Hooks
\`\`\`tsx
import { useAuth, useTheme } from '@freeappstore/sdk/hooks'

const { user, loading, signIn, signOut, deleteAccount } = useAuth(fas)
const { theme, preference, setPreference } = useTheme()

// Screen helpers, from '@freeappstore/sdk/ui' (inside Shell, or ToastProvider for useToast):
import { useToast, useDocumentTitle, useOnline } from '@freeappstore/sdk/ui'
const toast = useToast()               // toast.show('Saved', { variant: 'success' })
useDocumentTitle('Tags — Notes')       // tab title for this screen
const online = useOnline()             // false while the connection is down
\`\`\``,
  ui: `## UI Components
\`\`\`tsx
import {
  Shell, PageHeader, NavBar, useToast, useDocumentTitle, useOnline,
  Avatar, SignInButton, ThemeToggle, ProfileMenu, ProfilePage,
  Spinner, Badge, Card, Tabs, Modal, ConfirmDialog, EmptyState,
  ProgressBar, SearchInput, ListRow, ErrorBoundary, KeyPrompt,
} from '@freeappstore/sdk/ui'

// The app frame (see feature "shell"): topbar, navigation, error boundary, toasts
<Shell app={fas} appName="My App" nav={NAV} onNavigate={navigate}>{screens}</Shell>

// Each screen:
<PageHeader title="Tags" description="Group your notes" actions={<button>New</button>} />

// Building blocks:
<Spinner size={24} />
<Badge variant="success">Live</Badge>
<Card onClick={handleClick}>content</Card>
<Tabs tabs={[{key:'a',label:'Tab A'},{key:'b',label:'Tab B'}]} active="a" onChange={setTab} />
<Modal open={isOpen} onClose={close} title="Settings">content</Modal>
<ConfirmDialog open={show} onConfirm={ok} onCancel={cancel} title="Delete?" message="Are you sure?" variant="danger" />
<EmptyState message="No items yet" action={<button>Add one</button>} />
<ProgressBar value={75} label="Upload" />
<SearchInput value={query} onChange={setQuery} />
<ListRow title="Item" subtitle="description" onClick={handleClick} />
<KeyPrompt app={fas} provider="openai" providerName="OpenAI" />
\`\`\`
Every export with its props: feature "components".`,
  "free-apis": `## Free Libraries & APIs (no key needed)

**Client-side libraries** (install and use directly):
- **Maps:** Leaflet + OpenStreetMap (\`pnpm add leaflet react-leaflet\`)
- **Charts:** Recharts (\`pnpm add recharts\`)
- **Rich text:** Tiptap (\`pnpm add @tiptap/react @tiptap/starter-kit\`)
- **Date/time:** date-fns (\`pnpm add date-fns\`)
- **Markdown:** react-markdown (\`pnpm add react-markdown\`)
- **PDF:** react-pdf or jsPDF (\`pnpm add @react-pdf/renderer\`)
- **QR codes:** qrcode.react (\`pnpm add qrcode.react\`)
- **Drag & drop:** dnd-kit (\`pnpm add @dnd-kit/core @dnd-kit/sortable\`)
- **Animations:** Framer Motion (\`pnpm add framer-motion\`)
- **Icons:** Lucide React (\`pnpm add lucide-react\`) — 1500+ icons
- **Forms:** React Hook Form (\`pnpm add react-hook-form\`)
- **State:** Zustand (\`pnpm add zustand\`)

**Free APIs** (no key, call directly from browser):
- Weather: Open-Meteo, Geocoding: Nominatim, Routing: OSRM
- Exchange rates: ExchangeRate-API, Countries: REST Countries
- Dictionary: dictionaryapi.dev, Hacker News: hn.algolia.com
- Wikipedia: MediaWiki API, Open Library: openlibrary.org
- Random users: randomuser.me, Images: picsum.photos

Prefer these before using the proxy. No key = no cost = no setup.`,
} as const;

export type SdkReferenceFeature = keyof typeof SECTIONS;

/** Feature names in output order: `shell` and `components` lead. */
export const SDK_REFERENCE_FEATURES = Object.keys(SECTIONS) as [SdkReferenceFeature, ...SdkReferenceFeature[]];

/** The sdk_reference tool's text for one feature, or every section (shell first) for "all"/none. */
export function getSdkReference(feature?: string): string {
  const selected =
    !feature || feature === "all"
      ? Object.values(SECTIONS).join("\n\n")
      : ((SECTIONS as Record<string, string>)[feature] ?? `Unknown feature: ${feature}`);
  return `# @freeappstore/sdk Reference\n\n${selected}`;
}

/** platform_guide's output: the fetched guide, then the build hand-off, which wins over it. */
export function withBuildHandoff(guide: string): string {
  return `${guide}\n\n---\n\n# Current app-building rules (supersede any older shell/layout guidance above)\n\n${BUILD_HANDOFF_BLOCK}`;
}
