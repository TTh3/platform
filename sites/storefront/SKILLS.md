# FreeAppStore / FreeGameStore — AI Agent Guide

Point your Claude Code, Codex, or any AI agent to this file for platform-aware development.

**Add to your CLAUDE.md or agent config:**
```
See https://freeappstore.online/skills.md for platform skills.
```

---

## Per-repo CLAUDE.md convention

Every app/game/template repo on the platform ships its own `CLAUDE.md`. **Keep it minimal — only what's unique to that repo.** Anything in this SKILLS.md (tech stack, brand, deploy flow, mobile-first rules, publish flow, paths) does *not* belong in a per-repo CLAUDE.md, because copies drift out of sync with the platform and produce subtly-wrong instructions for AI agents.

Use this slim template:

````markdown
# <name>

<one-line description of what this app/game does>

- Subdomain: `<name>.freeappstore.online`   <!-- or .freegamestore.online -->
- Dev:    `pnpm install && pnpm dev`
- Build:  `pnpm build`
- Deploy: `git push origin main` (auto-deploys to R2 via GitHub Actions)

Free, MIT-licensed, no tracking. For platform conventions, read
https://freeappstore.online/skills.md
before writing or changing anything.
````

If your repo has setup steps, architecture notes, or rules that *don't* apply platform-wide (a specific OAuth flow, an unusual toolchain, an architecture diagram), add them as additional sections **below** the slim block. Those are genuinely repo-local and belong there.

What does *not* belong in a per-repo CLAUDE.md:

- Tech stack list (it's here, in SKILLS.md, and changes platform-wide)
- Brand guidelines (here)
- Deploy mechanism details beyond "push to main" (here)
- Mobile-first / viewport rules (here, with the auditor section)
- Storefront paths or registry locations (here)

Drift is the failure mode. If we ever update the platform conventions, only this file should need editing — never 80 per-repo copies.

---

## Publishing platform packages — never manually

**All npm publishes are automated via GitHub Actions** (`.github/workflows/publish.yml` in `freeappstore-online/platform`). Manual `npm publish` is not part of any release flow on this platform.

Affected packages: `@freeappstore/{sdk,cli,compliance,quality}`, `@freegamestore/{cli,games}`. The same workflow handles all of them.

**Release flow** (the only flow):

```bash
cd packages/<name>          # e.g. packages/sdk
npm version patch           # or minor / major. bumps version + creates a commit + tag
git push --follow-tags      # CI sees local version != npm version → publishes with provenance
```

That's it. No `npm publish`. No `npm login`. No npm token request. No local build-and-push.

**Why this matters:** the workflow uses `pnpm publish --provenance`, which attaches a signed attestation linking the tarball to a specific GitHub Actions run. Manual publishes bypass the attestation, the audit trail, and the workspace-dependency rewriting that `pnpm publish` does (without it, consumers get `EUNSUPPORTEDPROTOCOL workspace:` on install). They can also race against CI and publish from a dirty / unbuilt local tree.

**Same pattern across the family:**

- App / game repos auto-deploy to R2 via GitHub Actions on push to `main` — never `wrangler pages deploy` manually.
- Platform Workers and sites (`packages/backend`, `workers/*`, `sites/*`) deploy the same way: each has a path-filtered `.github/workflows/deploy-*.yml` that runs on push to `main`. Never `wrangler deploy` them by hand.

**As an AI agent:** if a user asks "how do I publish the SDK", the answer is the three commands in the Release flow box above. Do not suggest `npm publish`. Do not ask for an npm token.

---

## Creator Program

Anyone can publish. Provisioning is self-service; there is no application or approval queue:

1. `fas login` (GitHub device flow), then `fas init <app-id>`, or start in VibeCode at https://freeappstore.online/app/build
2. `fas check`, then `fas publish`: creates the `freeappstore-online/<app-id>` repo, hosting route and storefront entry
3. Push to `main` using the remote commands `fas publish` prints → GitHub Actions builds → live at `<app-id>.freeappstore.online`

**GitHub org teams:**
- `maintainers` — admins + AI agents, push access to ALL repos
- `creators` — approved builders, push access to THEIR repos only

**For AI agents helping a creator:** your job is to write code in the repo and push. The provisioning is already done. Don't try to create hosting routes or DNS records.

## Quick Reference

| | FreeAppStore (apps) | FreeGameStore (games) |
|---|---|---|
| **Domain** | freeappstore.online | freegamestore.online |
| **GitHub org** | freeappstore-online | freegamestore-online |
| **Store repo** | freeappstore-online/platform (`sites/storefront`) | freegamestore-online/platform (`sites/freegamestore`) |
| **Registry file** | `sites/storefront/registry.json` in platform repo | `sites/freegamestore/registry.json` in platform repo |
| **Templates** | template-standalone, template-connected | template-game-{canvas, 3d, grid, cards, phaser, kaplay, pixi, babylon, excalibur, littlejs} |
| **SDK (connected apps)** | `@freeappstore/sdk` (auth, device-local persistence and backup, counters, rooms, roles, friends, reports, proxy, keys, email, voice) | — |
| **Accent color** | Blue (#2563eb) | Emerald (#10b981) |
| **Logo** | Free **Apps** | Free **Games** |
| **Admin** | admin.freeappstore.online | admin.freegamestore.online |
| **Publish** | freeappstore.online/app/publish | publish.freegamestore.online |
| **Local path** | ~/dev/fas/ | ~/dev/fgs/ |
| **Storefront repo** | ~/dev/stores/fas/platform/sites/storefront/ | ~/dev/stores/fgs/platform/sites/freegamestore/ |

## Workspace Layout

Each app/game is its own GitHub repo. Clone whichever ones you work on flat under `~/dev/fas/` (or `~/dev/fgs/`). Each storefront lives in its store's `platform` repo (`sites/storefront`, `sites/freegamestore`), not in a repo of its own:

```
~/dev/fas/                       ~/dev/fgs/
  platform/       (storefront)     platform/        (storefront)
  timer/                           chess/
  notes/                           tetris/
  calculator/                      racing/
  ...                              ...
```

The path is a suggestion, not a requirement — the CLI doesn't care where the repo lives. The convention just keeps apps and games visually separated when you have several.

## IMPORTANT: What NOT to do

- **Do NOT ask the user for Cloudflare API tokens, keys, or secrets.** Tokens are stored as org-level GitHub secrets and used only via GitHub Actions. Wrangler CLI uses its own OAuth. Never handle raw tokens.
- **Do NOT provision via `wrangler` or raw `curl`** — provisioning goes through the admin API / console publish page (see *Provisioning* below).
- **Do NOT deploy manually** — push to main triggers auto-deploy via GitHub Actions → R2. The only deploy is `git push`.
- **Do NOT use /ship or feature branches** — this platform uses trunk-based development. Push to main = deploy.
- **Do NOT create staging environments** — there's only production. Fix forward (revert commits are fine).
- **Do NOT set per-repo secrets** — use org-level secrets only (already configured in both orgs).

## How Deployment Works

```
Push to main → GitHub Actions builds → uploads to R2 → live
```

No manual deploy commands needed. The `deploy.yml` workflow in each repo builds on every push and uploads to R2. The host Worker serves the files from R2.

## Two distinct operations — don't confuse them

### 1. PROVISION (one-time setup for a new app)
Creates the GitHub repo, hosting route (subdomain → R2 prefix), and store listing.
This is done ONCE when a new app/game is created. Use the admin API, CLI (`fas publish`), or the console publish page.

### 2. DEPLOY (automatic on every push)
After provisioning, just push code to main. GitHub Actions builds and uploads to R2.
No API calls, no scripts, no manual steps. Just `git push`.

**As an AI agent: your job is to write code and push. Provisioning is handled by the admin API.**

## Provisioning a New App or Game

Provisioning is done by the **platform admin** or by the creator via the **console publish page**.

**As an AI agent, you do NOT provision apps.** Your job is:
1. Write code in an existing repo
2. Push to main
3. It auto-deploys

If the user wants a new app created, direct them to:
- **Self-service:** https://freeappstore.online/app/publish (sign in with GitHub, create instantly)
- **Admin:** https://admin.freeappstore.online (admin only)
- **From your editor:** the MCP `create_app` / `agent_build` tools provision + deploy directly (see *MCP Server* below)

Do NOT run curl commands against Cloudflare APIs. Do NOT use wrangler for provisioning. Do NOT ask for API tokens.

### After provisioning

The app repo exists with CLAUDE.md, template code, and auto-deploy configured.
Push any code to main → GitHub Actions builds → live at `<id>.freeappstore.online`.
No further API calls or manual steps needed. Ever.

## Platform Rules

- ONE environment: production only. Push to `main` = deploy. Fix forward.
- Static hosting on Cloudflare R2 (served by the host Worker). No server-side code in apps.
- **No application data on the server** ([ADR-004](https://github.com/freeappstore-online/platform/blob/main/docs/adr/004-no-server-app-data.md)). The FAS backend relays, identifies and holds metadata and keys; it never stores app content (documents, notes, records, photos). App data stays on the user's device (`@freeappstore/sdk/persist`, with `@freeappstore/sdk/backup` for export/import). Anything multi-user or server-backed belongs on ProAppStore (https://proappstore.online).
- Backend (if needed): `@freeappstore/sdk` (auth, counters, rooms, roles, friends, proxy, keys, email, voice). `npm i @freeappstore/sdk`. `fas.kv`, `fas.collections`, data rooms and `fas.photos` are deprecated for app data.
- No ads. FreeAppStore apps never show ads or load ad networks. `fas check` fails on ad network scripts, SDKs and packages: Google AdSense, Ad Manager (GPT), IMA and H5 Games Ads/AdMob, Amazon Publisher Services, Prebid, Media.net, Carbon Ads, BuySellAds, EthicalAds, Ezoic, PropellerAds, Adsterra, Taboola, Outbrain and web-game portal ad SDKs (Poki, CrazyGames, GameDistribution, GameMonetize).
- Free means free forever. No monetization in the free version: no payments of any kind. The host blocks the Payment Request API (`payment=()`) and `fas check` fails on Payment Request, Apple Pay, Stripe/PayPal/Paddle/Lemon Squeezy/Gumroad/Google Pay SDKs or checkout links, and payment manifest members. Paid apps go on ProAppStore.
- Browser capabilities are open on your app's own origin: microphone, camera, location, motion sensors, MIDI, USB/serial/HID/Bluetooth, screen capture, clipboard, wake lock, Web Workers (including `blob:` workers) and WebAssembly all work. The browser asks the user, so handle `NotAllowedError` and missing hardware; the storefront preview delegates the same features to your app, so they work there too. Not available: payments (see the rule above) and the Topics API. `SharedArrayBuffer` and threaded wasm need cross-origin isolation: set `"crossOriginIsolated": true` in `fas.json` and run `fas publish`. That sends COOP/COEP for your app only; third-party embeds/images need CORS/CORP and popups lose `window.opener`. Full matrix: https://docs.freeappstore.online/capabilities/
- Declare the browser permissions your app asks for (microphone, camera, location, motion, notifications, midi, clipboard, screen, bluetooth, usb, serial, hid) in `web/public/manifest.json` as `"permissions": [{ "name": "microphone", "reason": "one line shown on the listing" }]`. `fas check` warns about undeclared ones, and the storefront listing shows them. Guide: https://docs.freeappstore.online/permissions/

## Tech Stack (required)

- TypeScript ^5.7, React ^19, Vite ^6, Tailwind CSS ^4.1, pnpm
- Node >=22
- 3D games: Three.js + React Three Fiber + Drei
- Games SDK: `@freegamestore/games` (GameShell, GameTopbar, GameButton)

## Styling (required)

React + Tailwind 4 on FAS tokens is **required for every React surface**:
apps, templates, `packages/sdk/src/ui`, `sites/console`, and `workers/admin`.
[ADR-001](https://github.com/freeappstore-online/platform/blob/main/docs/adr/001-tailwind-on-fas-tokens.md) defines three layers:

1. Reuse `@freeappstore/sdk/ui` or app-local React components for repeated UI
   such as buttons, cards, inputs, dialogs and empty states.
2. Write Tailwind utilities on token colours in `className`, such as
   `text-ink bg-panel border-line`, for layout and one-offs. Map the tokens
   with `@theme inline`; prefer named utilities to `text-[var(--muted)]`.
3. Keep `web/src/index.css` (or the surface's entry stylesheet) limited to
   `@import "tailwindcss"`, `@source`, token blocks (`:root` and
   `:root[data-theme='dark']`), `@theme`, and `@layer base` /
   `@layer components`. Print styles may use `@media print`.
   No unlayered rules or hex colours outside token blocks.

Never add feature classes to index.css; extract a React component instead.
Never inline `style` except for truly dynamic values such as computed positions,
transforms and progress widths; comment the reason. Static appearance uses
utilities or component variants. Runtime-injected CSS strings are prohibited,
including in the SDK.

Branding stays in token values in the light and dark token blocks. Migration
changes how tokens are used, not an app's palette. The [UI styling guide](https://docs.freeappstore.online/ui/#styling) contains the mapping and explicit SDK distribution `@source` entries needed
because Tailwind skips dependencies under `node_modules`.

Menus, drawers, popovers, modals and toasts use an opaque surface in both themes:
`bg-popover` with `--popover: var(--paper)`, or `bg-paper`. Do not apply opacity
to the container. Reserve `--panel-glass` for explicit glass effects and
`--scrim` for translucent backdrops.

| Token | Utilities via `@theme inline` |
|-------|--------------------------------|
| `--paper`, `--paper-deep` | `bg-paper`, `bg-paper-deep` |
| `--ink`, `--ink-strong`, `--muted` | `text-ink`, `text-ink-strong`, `text-muted` |
| `--line`, `--line-strong` | `border-line`, `border-line-strong` |
| `--panel`, `--popover` | `bg-panel`, `bg-popover` |
| `--accent`, `--accent-soft`, `--accent-deep`, `--accent-hover` | `text-accent`, `bg-accent-soft`, `text-accent-deep`, `hover:bg-accent-hover` |
| `--sky`, `--mint` (and soft/deep variants) | `text-sky`, `bg-sky-soft`, `text-mint-deep` |
| `--success`, `--warning`, `--danger` (and soft variants) | `text-success`, `text-warning`, `text-danger`, `bg-danger-soft` |
| `--panel-glass`, `--scrim` | `bg-panel-glass`, `bg-scrim` |

## Project Structure

```
app-name/
├── package.json           (root workspace)
├── pnpm-workspace.yaml    (packages: [web])
├── LICENSE                (MIT)
├── .github/workflows/
│   ├── compliance.yml     (checks on PR)
│   └── deploy.yml         (auto-deploy on push)
└── web/
    ├── package.json
    ├── index.html
    ├── vite.config.ts
    ├── public/manifest.json
    └── src/
        ├── main.tsx
        ├── index.css      (Tailwind + brand CSS vars)
        ├── App.tsx        (renders <Shell> from @freeappstore/sdk/ui)
        └── components/    (your screens)
```

## SDK Setup (`@freeappstore/sdk`)

Connected apps use the platform SDK for auth, storage, real-time, and more. Install it:

```bash
pnpm add @freeappstore/sdk
```

Initialize once at app startup:

```tsx
import { initApp } from '@freeappstore/sdk'

const fas = initApp({ appId: 'my-app' })
// fas.auth     — GitHub OAuth sign-in/out
// fas.kv       — deprecated for app data (ADR-004); existing apps only
// fas.counters — shared atomic counters
// fas.collections — deprecated for app data (ADR-004); existing apps only
// fas.rooms    — real-time WebSocket rooms
// fas.friends  — platform-level friend relationships
// fas.reports  — report content to the app owner (signed-in users)
// fas.proxy    — secret-injecting API proxy
// fas.push     — scheduled push-notification reminders
// fas.native   — locked-phone locations from the FreeAppStore phone app (reviewed apps only)
```

The `appId` must match the subdomain (e.g. `'timer'` for `timer.freeappstore.online`).

### Auth

**Every app that requires sign-in must offer both GitHub and Google as login options.** GitHub is the developer default; Google covers the wider audience. Apple is optional but encouraged.

```tsx
// Imperative
fas.auth.signIn()           // redirects to GitHub OAuth
fas.auth.signIn('google')   // redirects to Google OAuth
fas.auth.signIn('apple')    // redirects to Apple OAuth (optional)
fas.auth.signOut()          // signs out of this app ("sign out everywhere" lives in the console)
fas.auth.user               // { id, login, avatarUrl } | null
fas.auth.token              // session token string | null
fas.auth.onChange(listener)  // subscribe to auth state changes

// React hook (preferred)
import { useAuth } from '@freeappstore/sdk/hooks'
const { user, loading, signIn, signOut, deleteAccount, hasRole } = useAuth(fas)
// hasRole('moderator') — async, checks if current user has the role
```

When building a sign-in screen, always render both buttons:

```tsx
<button onClick={() => signIn('github')}>Sign in with GitHub</button>
<button onClick={() => signIn('google')}>Sign in with Google</button>
```

### App data: device-local

FreeAppStore stores no application data on the server ([ADR-004](https://github.com/freeappstore-online/platform/blob/main/docs/adr/004-no-server-app-data.md)). Keep an app's data on the device with `@freeappstore/sdk/persist`, and offer `@freeappstore/sdk/backup` export/import for moving it between devices. Check every result before reporting a save.

```tsx
import { setPreference } from '@freeappstore/sdk/persist'

const saved = setPreference('notes', 'draft', { text: 'hello' }, isDraft)
if (!saved.ok) showUnsaved(saved.reason) // never claim a save that failed
```

Full API: `sdk_reference` features `persistence` and `backup`, or https://docs.freeappstore.online/sdk/. Explicitly activated `fas.live` exchanges registered local state between the same account's active devices in the same app; both devices must be available together. It does not provide cloud/offline sync. Multi-user or server-backed data belongs on ProAppStore (https://proappstore.online).

### Per-user KV Storage (deprecated)

**Deprecated for app data (ADR-004).** Kept only for existing apps; do not use it in new code. Scoped per user per app. The user must be signed in.

```tsx
await fas.kv.set('preferences', { theme: 'dark', fontSize: 16 })
const prefs = await fas.kv.get('preferences')
await fas.kv.delete('preferences')
const keys = await fas.kv.list()
const filtered = await fas.kv.list({ prefix: 'draft:' })
const batch = await fas.kv.getMany(['k1', 'k2', 'k3'])
```

Limits: 1MB total per user, 100 keys max, 64KB per value, No separate daily-active-user or per-minute KV quota is enforced by the KV routes.

### Shared Counters

Not user-scoped. Atomic. Anyone can read, auth required to write. Decrementing is reserved for the app owner and users with a privileged app role (anything other than `member` / `viewer`).

```tsx
const likes = await fas.counters.get('likes')           // public, no auth
await fas.counters.increment('likes')                    // +1, requires auth
await fas.counters.increment('score', 10)                // +10
await fas.counters.increment('lives', -1)                // decrement — owner / privileged role only
const all = await fas.counters.list()                    // all counters
const votes = await fas.counters.list({ prefix: 'vote:' })
```

Use for: vote tallies, view counts, leaderboards, any shared numeric state.

### Collections (Document Database) (deprecated)

**Deprecated for app data (ADR-004).** Kept only for existing apps; do not use it in new code. Queryable JSON documents with owner-only writes. A collection is private to each document's owner by default (you list and read only your own, `owner` can only be your own id, `_owner` is hidden from everyone else). The app owner marks a collection shared once with `fas db share <collection>`; a shared collection is readable by anyone, so an owner filter there is not a privacy boundary.

```tsx
const col = fas.collections.collection('posts', { visibility: 'public-read' })

// Create (requires auth, auto-assigns id + owner)
const doc = await col.create({ title: 'Hello', body: 'World' })

// Read (your own documents, or everyone's once the collection is shared)
const post = await col.get(doc.id)

// Query (public, with filters)
const all = await col.query()
const mine = await col.query({ owner: fas.auth.user?.id })
const page2 = await col.query({ limit: 10, offset: 10, orderBy: 'created_at', order: 'desc' })

// Delete (owner only)
await col.delete(doc.id)
```

### Real-time Rooms (WebSocket)

Durable-Object-backed fan-out. Use for: cursor presence, multiplayer, chat, live collaboration. Open to any signed-in user by default; `fas.rooms.join(id, { private: true })` restricts a room to users holding an app role for this app (the automatic `member` role does not count); a refused user gets `room.denied`.

```tsx
const room = fas.rooms.join('game-lobby')

room.onMessage((msg) => {
  console.log(msg.from.login, msg.data)  // { from: RoomPeer, data: T, at: number }
})

room.onPeers((peers) => {
  console.log('connected:', peers.map(p => p.login))
})

room.onConnectionState((state) => {
  // 'connecting' | 'open' | 'closed' | 'error'
})

room.send({ type: 'move', x: 10, y: 20 })
room.close()
```

Limits: 32 peers/room, 100 msg/sec/peer, 4KB max message, 64 active rooms/app, 24h idle eviction. New rooms return 429 at capacity; existing rooms continue. No separate 50-user-hours/day limit is implemented.

### Roles (App-level RBAC)

Per-app role management with default roles out of the box. Roles are scoped to your app and enforced server-side.

Default roles (no configuration needed): **owner** (auto-assigned to app creator), **member**, **moderator**, **editor**, **viewer**.

```tsx
// Assign a role
await fas.roles.assign(userId, 'moderator')

// Revoke a role
await fas.roles.revoke(userId, 'moderator')

// Check if the current user has a role (async — hits the API)
const isMod = await fas.roles.check('moderator') // true | false

// Get the current user's roles (async — hits the API)
const roles = await fas.roles.myRoles() // ['owner', 'moderator']

// Custom roles — pass any string
await fas.roles.assign(userId, 'beta-tester')
const isBeta = await fas.roles.check('beta-tester')
```

Use for: admin panels, moderation, content gating, feature flags by role. Custom roles work identically to the built-in defaults.

### Friends

Platform-level friend relationships. Friends are shared across all FreeAppStore apps.

```tsx
await fas.friends.list()                           // all accepted friends
await fas.friends.list('pending_incoming')         // incoming requests
await fas.friends.list('pending_outgoing')         // outgoing requests
await fas.friends.request(userId)                  // send friend request
await fas.friends.respond(userId, 'accept')                   // accept request
await fas.friends.remove(userId)                   // remove friend
await fas.friends.search('username')               // search users

// React hook
import { useFriends } from '@freeappstore/sdk/hooks'
const { friends, incoming, outgoing, request, accept, remove } = useFriends(fas)
```

### Content reporting

Where the app shows content a user may find wrong, poor or offensive (generated, user-written or fetched items), add one line. Signed-out users are asked to sign in first; reports are never anonymous. The owner reviews them in the Creator Console (app > Reports): do not build a report form or admin screen.

```tsx
import { ReportButton } from '@freeappstore/sdk/ui'
<ReportButton app={fas} contentId="the-enchiridion/4" contentType="recording" />

await fas.reports.submit({ contentId, reason: 'wrong' | 'poor_quality' | 'offensive' | 'other', note })  // note optional, max 500 chars
```

`contentId` is the app's stable id for the item. One open report per user and item; 20 new reports per user and app per hour. See `docs/sdk.md`.

### Voice Input

Browser-native speech-to-text via Web Speech API. Graceful fallback when unsupported.

```tsx
import { useVoiceInput } from '@freeappstore/sdk/hooks'
const voice = useVoiceInput()
// voice.isSupported — boolean, true if browser supports speech recognition
// voice.isListening — boolean, true while actively recording
// voice.transcript — current speech text
// voice.start() — begin listening
// voice.stop() — stop listening

// Ready-made UI component
import { VoiceTextArea } from '@freeappstore/sdk/ui'
<VoiceTextArea value={text} onChange={setText} placeholder="Type or speak..." />
```

### Free APIs (no key required)

Many useful APIs require no API key. Prefer these first -- call them directly from the browser, no proxy needed.

| Category | API / Library | Notes |
|---|---|---|
| **Maps** | Leaflet + OpenStreetMap (`react-leaflet`) | `pnpm add leaflet react-leaflet`. No key. Best free-tier map. |
| **Charts** | Recharts (`recharts`) | `pnpm add recharts`. React charting. Bar, line, pie, area, radar. |
| **Rich text** | Tiptap (`@tiptap/react`) | `pnpm add @tiptap/react @tiptap/starter-kit`. Headless editor, extensible. |
| **Date/time** | date-fns (`date-fns`) | `pnpm add date-fns`. Lightweight, tree-shakable. No Moment.js. |
| **Markdown** | react-markdown (`react-markdown`) | `pnpm add react-markdown`. Render markdown as React components. |
| **PDF** | react-pdf or jsPDF | `pnpm add @react-pdf/renderer` (create) or `react-pdf` (view). |
| **QR codes** | qrcode.react (`qrcode.react`) | `pnpm add qrcode.react`. Generate QR codes as SVG/Canvas. |
| **Drag & drop** | dnd-kit (`@dnd-kit/core`) | `pnpm add @dnd-kit/core @dnd-kit/sortable`. Kanban, reorder lists. |
| **Animations** | Framer Motion (`framer-motion`) | `pnpm add framer-motion`. Layout animations, gestures, transitions. |
| **Icons** | Lucide React (`lucide-react`) | `pnpm add lucide-react`. 1500+ icons, tree-shakable, MIT. |
| **Forms** | React Hook Form (`react-hook-form`) | `pnpm add react-hook-form`. Performant forms with validation. |
| **State** | Zustand (`zustand`) | `pnpm add zustand`. Tiny state manager. Better than Redux for most apps. |
| Weather | Open-Meteo (`open-meteo.com`) | No key. 10k/day. Forecast, historical, air quality. |
| Geocoding | Nominatim (`nominatim.openstreetmap.org`) | No key. 1/sec. Set User-Agent header. |
| Routing | OSRM (`router.project-osrm.org`) | No key. Driving, cycling, walking directions. |
| Exchange rates | ExchangeRate-API (`open.er-api.com`) | No key. 1.5k requests/mo. |
| Country data | REST Countries (`restcountries.com`) | No key. Flags, currencies, languages, timezones. |
| Dictionary | Free Dictionary API (`dictionaryapi.dev`) | No key. Definitions, phonetics, audio. |
| Hacker News | Algolia HN API (`hn.algolia.com`) | No key. Search + front page + comments. |
| Wikipedia | MediaWiki API (`en.wikipedia.org/w/api.php`) | No key. Search, summaries, full articles. |
| Open Library | Open Library API (`openlibrary.org`) | No key. Book data, covers, full texts. |
| Random users | randomuser.me | No key. Fake user data for testing/demos. |
| Placeholder images | Lorem Picsum (`picsum.photos`) | No key. Random photos at any size. |
| Public datasets | data.gov, WHO, World Bank | Varies. Government + health + economic data. |

**Maps guidance:** Use Leaflet + OpenStreetMap (free, no API key) for the free tier. Google Maps requires a billing-enabled API key and is a `VITE_*` public config (see App Config section). If you need Google Maps, set `VITE_GOOGLE_MAPS_KEY` as a GitHub repo Variable restricted to `*.freeappstore.online` referrer.

### Secret-injecting API Proxy

For APIs that need a key, the proxy encrypts and injects it server-side. Two modes:

**Developer key** (all users share one key):
```tsx
// Developer sets key via Console or CLI: fas secret set WEATHER_KEY --from-env WEATHER_KEY
const weather = await fas.proxy.fetch('api.openweathermap.org/data/2.5/weather?q=London')
const data = await weather.json()
```

**User key** (each user's own key, for AI providers):
```tsx
// Developer declares the provider host once: fas proxy allow "https://api.openai.com/" --user-key --methods POST
// User configures key on the platform key page
const res = await fas.proxy.fetch('api.openai.com/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Hello' }] }),
})
```

Every proxied host must be on the app's allowlist (`fas proxy allow`); otherwise the proxy answers 403 and names the command. If the user has no key, the proxy returns `{ error: "no_key", provider: "openai" }`. Show `<KeyPrompt>` (see UI section).

**Let users choose a supported provider.** Check the provider's current model availability, pricing, and account requirements rather than promising a free tier or relying on a hardcoded model count.

### User API Key Vault

Users store their own API keys (OpenAI, Anthropic, etc.) on the platform. Apps never see the plaintext keys. Keys are encrypted at rest (AES-256-GCM envelope encryption) and injected server-side when apps call `fas.proxy.fetch()`. The key is stored once; today the proxy spends it only when the caller is the app's owner using their own app (or signed in on the console) — per-app consent for other users is tracked in platform#504. User-key proxy calls are capped at 1,000/day per user across all apps.

```tsx
// Check if user has a key configured
const hasKey = await fas.keys.has('openai')

// Redirect user to platform key management page
fas.keys.manage('openai') // opens platform page, returns to app after

// Check all configured providers
const keys = await fas.keys.status()
// [{ provider: 'openai', label: 'My key', createdAt: ..., lastUsedAt: ... }]
```

Apps should use the `KeyPrompt` component (see UI section below) to show a prompt when a key is missing, rather than building custom key-entry UI.

#### Connected providers (ProAgentStore)

Some providers are connected through OAuth instead of a pasted key. ProAgentStore (`proagentstore`) lets an app run a task on the user's own agent. The grant is per user and per app; the token stays on the platform and the proxy injects it, so the app never sees it. The app owner allows the host once: `fas proxy allow "https://mcp.proagentstore.online/" --user-key --methods GET,POST`.

```tsx
if (!(await fas.keys.has('proagentstore'))) {
  await fas.keys.connect('proagentstore') // approve at ProAgentStore, then back here with ?fas_connect_result=connected
}
// Start a task, then poll it. Only these two paths are forwarded; anything else is 403.
const start = await fas.proxy.fetch('mcp.proagentstore.online/v1/instances/self/tasks', {
  method: 'POST',
  body: JSON.stringify({ type: 'web.extract', input: { /* ... */ } }),
})
const { id } = await start.json()
const task = await fas.proxy.fetch(`mcp.proagentstore.online/v1/instances/self/tasks/${id}`)
await fas.keys.disconnect('proagentstore') // revoke the grant
```

Errors: 403 `not_connected` (call `connect`), 403 `grant_revoked`, 403 `no_grant` (only the app owner can use it for now, #504), 429 `daily_cap_reached` (50 runs per UTC day).

### Transactional Email

Send email through the platform's Cloudflare Email Service integration. Apps use the platform sending service; it must be configured for delivery.

```tsx
await fas.email.send('user@example.com', 'Welcome!', {
  html: '<h1>Welcome to my app!</h1><p>Thanks for signing up.</p>',
  text: 'Welcome to my app! Thanks for signing up.',
})
```

Subject is auto-prefixed with `[appId]`. Limits: 100 emails/day per app, 50/day per sender, plus a platform-wide daily cap. Requires auth (user must be signed in). The app owner can send to any recipient; any other signed-in user must have a role in the app and can only send to their own verified address.

### Push Reminders

Scheduled Web Push notifications for the signed-in user. Register the device from a button tap, then schedule; the platform sends the push when a reminder is due (checked every 15 minutes).

```tsx
if (fas.push.isSupported().supported) {
  await fas.push.subscribe() // from a tap: asks permission, registers this device
  await fas.push.schedule('log', { daily: '21:00' }, { quietHours: { start: '22:00', end: '07:00' } })
}
await fas.push.schedule('refill', { everyDays: 28, at: '09:00' })   // or { at: Date } for one-shot
await fas.push.list()
await fas.push.cancel('log')
```

Pushes carry **no payload**: the app's service worker shows its own text. With vite-plugin-pwa `injectManifest`, call `registerFasPushHandler({ title, body })` from `@freeappstore/sdk/push-sw` in the service worker; keep the text generic, since it can show on a lock screen. On iPhone/iPad push only works after Add to Home Screen (`isSupported().reason === 'requires-home-screen'`), so say so in the app. Limits: 10 devices and 20 reminders per user per app.

### App Config & Secrets (what goes where)

Apps need three kinds of external values. Each has a different storage path:

| Kind | Examples | Where it goes | Reaches browser? |
|------|----------|--------------|-----------------|
| **Public identifiers** | OAuth client IDs, Firebase config, Stripe publishable keys, Google Maps browser key | **R2 deploy env vars** (`VITE_*` prefix) set in GitHub repo Settings > Secrets & Variables > Variables | Yes (build-time injection, origin-restricted server-side) |
| **Quota-bearing API keys** | OpenWeather, Last.fm, CoinGecko, any key where abuse = $ | **App-secret proxy** via `fas secret set NAME --from-env VAR` (or stdin / prompt) + allowlist rule | No (injected server-side by proxy) |
| **User-owned secrets** | OpenAI key, Anthropic key | **User key vault** via `fas.keys.manage()` | No (encrypted at rest, injected by proxy) |
| **Actual secrets** | OAuth client secrets, signing keys, admin tokens | **Platform-level wrangler secrets** (managed by admin, never in app code) | No |

**Rules:**
- `.env.production` must NEVER be committed (compliance check fails the build).
- `.env.local` is gitignored and safe for local dev.
- Public identifiers (`VITE_GOOGLE_CLIENT_ID`, `VITE_FIREBASE_*`) go in GitHub repo-level environment variables. They are injected at build time by the deploy workflow and are safe to expose in browser code (they are origin-restricted on the provider's side).
- If you are unsure whether a value is "public" or "secret", use the proxy. The proxy is always safer.

**Local development:**
```bash
# .env.local (gitignored, dev only)
VITE_GOOGLE_CLIENT_ID=123456789.apps.googleusercontent.com
VITE_FIREBASE_API_KEY=AIzaSy...
```

**Production:**
Set the same variables in your GitHub repo: Settings > Secrets and variables > Actions > Variables (not Secrets). Every `VITE_*` variable reaches the build automatically; don't edit `deploy.yml` for it.

### Local AI access (`@freeappstore/sdk/bridge`)

Let an AI client on the user's computer (Claude Code, Claude Desktop) work on the app's local data through the
FreeAppStore desktop app (users install it from https://freeappstore.online/download). The app defines tools; the AI calls them with the desktop app's MCP tools
`list_open_apps`, `app_tools`, `app_call` and `open_app`. FAS keeps no app data on a server, so this is how an
AI reaches it.

```ts
import { exposeTools } from '@freeappstore/sdk/bridge';

const bridge = exposeTools({
  enabled: allowAi, // the user's "Allow AI access" toggle
  tools: [
    {
      name: 'read_range',
      description: 'Read the cell values in a range such as A1:C10 on the active sheet.',
      inputSchema: {
        type: 'object',
        properties: { range: { type: 'string' } },
        required: ['range'],
      },
      handler: ({ range }) => sheet.read(range), // any JSON value; throw for an error
    },
  ],
  onStatus: setAiStatus, // 'off' | 'connecting' | 'connected' | 'rejected'
});
bridge.setEnabled(false); // when the user turns AI access off
```

- Inside the FreeAppStore desktop app the tools go over the window's IPC channel. In a browser tab they go to
  `ws://127.0.0.1:47821/bridge`, which only accepts `https://<id>.freeappstore.online` pages registering their
  own id `<id>`. Off that host (local dev) pass `appId`; the desktop app accepts `http://localhost:*` only in dev builds.
- Keep AI access off until the user turns it on, and make the toggle visible. The bridge reconnects quietly while
  enabled, so the app can be opened before or after the desktop app.
- Messages are capped at 1 MB and each call times out after 30 s: return summaries or ranges, not whole datasets.
- Tool errors reach the AI as-is, so write them as instructions ("Sheet \"Q4\" does not exist. Sheets: Q1, Q2.").
- The desktop app relays calls on this computer only and sends none of them to a FreeAppStore server. A tool's
  result goes to the AI app the user connected; if that AI app uses a cloud model, it sends the result to its
  provider. Desktop windows and browser tabs keep separate local data. Details: [where data goes](https://docs.freeappstore.online/device-data/).

## Pregenerated audio via community generation

Apps that need many pregenerated audio files (narration, phrase audio) can have signed-in users' devices make them
with a local model (`fas.generation`). The app owner (or the app repo's CI with GitHub OIDC) creates a set and jobs;
contributors' devices claim, generate and upload; the server checks each upload's container, duration and timings (no
AI compute) and publishes the first good one write-once to a public manifest. People judge the audio: the contributor
reports Good / Not good on their device and the owner reviews it in the console. Players should fall back to bundled audio when an artifact is missing.

- A set must name a model from the catalogue (`GET https://api.freeappstore.online/v1/generation/models`, or
  `fas.generation.models()`): `model`, `modelVersion`, a `params.voice` it lists for the set's `language`. Otherwise
  creation fails with `unknown_model`, `unsupported_voice` or `unsupported_language`. Each entry's `runtimes` says which
  runners speak it. Runners today speak `kokoro` `v1.0`, `formats: ['audio/mp4']`, `params: { voice, speed? }`:
  the Android and iOS companions and the desktop app (all Kokoro v1.0 voices, Mandarin `zf_*`/`zm_*` included) and the browser runner
  `@freeappstore/sdk/generation-kokoro` (English voices only). A set whose model no runner supports is accepted but never claimed.
- Set `language` (BCP 47: `en`, `es`, `zh`, …) on non-English sets. It picks the default characters-per-second band
  (Chinese and Japanese are slower), and audio up to 3 s is never too long, so short phrases such as `对。` pass.
- Need another model? Open an issue on `freeappstore-online/platform` naming the model, licence and languages; it joins the catalogue by a reviewed commit. Don't promise a model no runner supports.

Full contract: https://docs.freeappstore.online/community-generation/ and the `fas.generation` section of
https://docs.freeappstore.online/sdk/.

## Free platform boundaries

FreeAppStore exposes the shared SDK services described here, not a dedicated server for each app.

- Static hosting and SDK services are free. There are no app payments or subscription gates.
- User-owned API keys can incur third-party charges. User-key proxy calls are limited to 1,000/day per user across apps.
- Counters, rooms, email, friendships, roles, and push reminders are supported with service-specific limits. No application data is stored on the server (ADR-004): KV, collections, data rooms and photo uploads are deprecated for app data.
- Scheduled user push reminders are supported; arbitrary app cron jobs and per-app server compute are not exposed.
- Browser maps, local file pickers, IndexedDB, camera access, workers, and wasm are browser capabilities, not paid platform features.
- There is no direct SQL API, hosted file-upload API, or custom-domain management API in this SDK.
- The app-secret proxy accepts five secrets and five rules per app, with 10,000 app-secret requests/day. Both request and response bodies are capped at 100 KiB.
- AI builds, email, sign-in, and push depend on configured platform/provider credentials. Handle configuration and permission errors.

[ProAppStore](https://proappstore.online) is a separate platform with its own SDK, pricing, and capabilities. Consult its current documentation before promising a paid feature, unlimited quota, automatic migration, or a corresponding Pro version of a FreeAppStore app.

The maintained free limits are at https://docs.freeappstore.online/platform-limits/.

## App UI Components (`@freeappstore/sdk/ui` + `@freeappstore/sdk/hooks`)

**Apps are account-less by default.** The Shell topbar shows a settings icon, never an avatar or a sign-in button, and opens the one built-in Settings page (`/settings`; `/profile` redirects there): your preferences, Appearance, Install, Account (only when the app sets `signIn`), About. With `signIn`, Account holds the GitHub and Google `SignInButton`s, sign out and account deletion. A feature that needs an account renders `<SignInPrompt app={fas} action="..." />`, which links to Settings → Account. Do not put `SignInButton` or `ProfileMenu` in the topbar. An app that sets `profileHref` renders its own settings page. Theme and text size use the SDK controls. The [composable starter contract](https://docs.freeappstore.online/composable-starter-contract/) is the layout and ownership rule.

```bash
pnpm add @freeappstore/sdk
```

### Shell -- the app wrapper (every app starts here)

**`Shell` is the supported default, with one `nav` entry per primary screen.** Detail routes do not each need a nav item. It provides: a topbar for navigation only (icon + word `nav` buttons and a settings icon that opens Settings), and a 16px bottom bar, the only place the app's name shows. It does not mount `ProfileMenu` or `SignInButton`. Primary navigation comes from `nav` (`<nav aria-label="Main">`, current screen highlighted; up to four items with icons stay in the bar on phones, more fold into a menu button). Around your screens: an error boundary, loading fallback, toast region, offline banner and skip link. Optional auth gate. Needs `@freeappstore/sdk` 0.14.30+. `FasShell` is the same component under its older name. A custom frame, sidebar, or bottom nav is allowed under the composable starter contract.

```tsx
import { useEffect, useState } from 'react'
import { initApp } from '@freeappstore/sdk'
import { type NavItem, PageHeader, Shell, useToast } from '@freeappstore/sdk/ui'

const fas = initApp({ appId: 'my-app' })

// One entry per primary screen. `title` becomes the browser tab title on that route.
const NAV: NavItem[] = [
  { label: 'Home', href: '/', title: 'My App' },
  { label: 'Settings', href: '/settings', title: 'Settings — My App' },
]

export default function App() {
  const [path, setPath] = useState(location.pathname)
  useEffect(() => {
    const sync = () => setPath(location.pathname)   // back/forward
    addEventListener('popstate', sync)
    return () => removeEventListener('popstate', sync)
  }, [])
  const navigate = (href: string) => { history.pushState(null, '', href); setPath(href) }

  return (
    <Shell app={fas} appName="My App" nav={NAV} onNavigate={navigate}>
      {path === '/settings' ? <Settings /> : <Home />}
    </Shell>
  )
}

function Home() {
  return <PageHeader title="Home" description="Your app starts here." />
}

function Settings() {
  const toast = useToast()
  return <PageHeader title="Settings" actions={<button onClick={() => toast.show('Saved', { variant: 'success' })}>Save</button>} />
}
```

Props:
- `app` -- the `FreeAppStore` instance from `initApp()`
- `appName` -- shown in the 16px bottom status bar of an installed app (with the app's address), never in the topbar
- `signIn` -- default `false`: no accounts, so Settings has no Account section. `true` when the app uses accounts: adds Settings → Account (sign in with GitHub or Google, sign out, delete account) and lets `requireAuth` work. It never changes the topbar. `fas init` and VibeCode start account-less; the connected starter sets it
- `nav` -- the app's screens: `{ label, href, icon?, title? }[]`
- `onNavigate` -- client-side navigation for nav clicks (without it, nav items are ordinary links; the host serves the app for any path)
- `renderNav` -- replace the built-in navbar (still placed in the topbar)
- `headerActions` -- the screen's own controls, rendered in the topbar beside the settings icon (inside `[data-fas-header-actions]`): tabs, new, import, edit, export, back
- `requireAuth` -- if `true`, shows a sign-in screen instead of the app when not authenticated. Only for apps where everything needs an account; there is no paid tier or upgrade screen. The frame and profile route stay reachable
- `profileHref` -- optional app-owned settings route. Omit it to use the built-in `/settings` page (`ProfilePage`)
- `settings` -- the app's preferences, declared once: `{ key, label, type: 'toggle' | 'select' | 'number' | 'slider' | 'text', default, options?, min?, max?, step? }[]`. Rendered first on Settings and saved on the device (`@freeappstore/sdk/persist`, `fas:<appId>.settings:<key>`) across sessions and tabs with no app code. Read one with `const [value, setValue] = useSetting<T>('key')`
- `showThemeToggle` -- offer the theme choice in Settings → Appearance (default `true`)
- `about` -- what the app is. Shown at the very bottom of the built-in Settings page, followed by an always-present link to the app's FreeAppStore listing (`https://freeappstore.online/apps/<app-id>`)
- `statusBar` -- the narrow bottom strip of an installed app: name and address; none in a browser tab (default `true`)
- `renderError` / `renderLoading` -- replace the error / loading fallback

Each screen has one h1, the focus target after navigation: `<PageHeader title description? actions? />`, or on phones a visually hidden `<h1 className="sr-only" tabIndex={-1} data-fas-page-heading="">`. `useToast()` raises feedback, `useDocumentTitle()` sets a screen's tab title, `useOnline()` reports the connection. Full guide: https://docs.freeappstore.online/getting-started/#build-your-app-on-the-shell

**Phones: top bar, bottom tabs, content first.** Apps are mobile-first PWAs. On a phone the Shell topbar is the only bar at the top: screen actions (new, import, edit, export, back) go into it through `headerActions`, as icon buttons with an `aria-label` and a 44px target. No second toolbar, tab row or logo strip under it, no app name or logo repeated in the page, no per-screen action bar above the content. For three to five primary screens set `navPlacement="bottom"` on `Shell`: below 640px wide the tabs render as a fixed bottom tab bar, the top bar keeps the title and actions, and the status bar is not rendered. Otherwise tabs stay in the topbar and win over the app name when space is short. A detail screen puts back, its title and its actions in the topbar (render them from deep in the tree with `createPortal` into a header slot). A media-player-style bottom transport on a playing screen is fine. Content starts right under the top bar: no big marketing-style heading ("Your songbook", "Find your next song", hero intros); keep the h1 visually hidden. `fas screencheck` warns about both at phone widths. The full rules (viewport, touch, accessibility, frame): https://docs.freeappstore.online/ui-rules/ . Example and details: https://docs.freeappstore.online/ui/#phones-top-bar-bottom-tabs-content-first

### Individual components

Use these inside `Shell`'s screens, or in a custom frame. `Shell` mounts `ProfilePage` as the Settings page. It does not mount `ProfileMenu` or `SignInButton` in the topbar. With `signIn`, `ProfilePage` renders the provider `SignInButton`s in Account.

```tsx
import {
  Avatar, SignInButton, ThemeToggle, TextSizeToggle, ProfileMenu, ProfilePage,
  Spinner, Badge, Card, Tabs, Modal, ConfirmDialog, EmptyState, ProgressBar,
  SearchInput, ListRow, ErrorBoundary, KeyPrompt,
} from '@freeappstore/sdk/ui'
```

**Auth & profile:**

| Component | What it does | Key props |
|-----------|-------------|-----------|
| `Avatar` | GitHub avatar with colored-initial fallback | `user`, `size` (px, default 32) |
| `SignInButton` | Provider sign-in button. `ProfilePage` uses it for GitHub and Google. Not the Shell header | `app`, `label`, `provider` |
| `ThemeToggle` | Sun/moon button cycling system/light/dark | none (reads theme from context) |
| `TextSizeToggle` | Button cycling five text sizes: default (A) → large (A+) → extra large (A++) → huge (A+++) → small (A−); Profile lists all five | none |
| `ProfileMenu` | Legacy dropdown (username, theme, API keys, sign out, delete account). `Shell` does not mount it | `app`, `showThemeToggle` |
| `ProfilePage` | The Settings page `Shell` renders at `/settings` unless `profileHref` is set: `settings` and children, Appearance, Install, Account (only with `signIn`: identity, sign out, delete account), then About with the app's FreeAppStore listing link | `app`, `showThemeToggle`, `appName`, `about`, `signIn`, `settings` |
| `SignInPrompt` | In-place prompt for a feature that needs an account; links to Settings → Account, hidden when signed in | `app`, `action`, `onNavigate` |
| `ReportButton` | One-line Report control for content the app shows; dialog with reason and note, asks signed-out users to sign in first. The owner reviews reports in the console | `app`, `contentId`, `contentType`, `label`, `onNavigate` |

**Reusable building blocks:**

| Component | What it does | Key props |
|-----------|-------------|-----------|
| `Spinner` | Animated border spinner | `size` (px, default 24), `color` |
| `Badge` | Small pill badge for status/tags | `variant` (`default`\|`accent`\|`success`\|`warning`\|`danger`) |
| `Card` | Bordered surface card, optionally clickable | `onClick`, `padding`, `style` |
| `Tabs` | Pill-style tab selector | `tabs` (`[{key, label}]`), `active`, `onChange` |
| `Modal` | Centered modal with backdrop, Escape to close | `open`, `onClose`, `title`, `maxWidth` |
| `ConfirmDialog` | Confirm/cancel dialog built on Modal | `open`, `onConfirm`, `onCancel`, `title`, `message`, `variant` |
| `EmptyState` | Centered placeholder with icon and message | `icon`, `title`, `message`, `action` |
| `ProgressBar` | Horizontal progress bar | `value`, `max`, `color`, `height`, `label` |
| `SearchInput` | Input with magnifying glass icon | `value`, `onChange`, `placeholder` |
| `ListRow` | Clickable list row with icon/title/subtitle/trailing | `icon`, `title`, `subtitle`, `trailing`, `onClick` |
| `ErrorBoundary` | Catches render errors, shows fallback | `children`, `fallback` |
| `KeyPrompt` | Prompt when app needs a user's API key | `app`, `provider`, `providerName`, `message` |
| `StatusBar` | Narrow bottom strip of an installed app: name and address. Nothing in a browser tab. Rendered by `Shell` | -- |
| `Footer` | PWA footer with safe-area padding (standalone only) | `text` (default: "Part of FreeAppStore") |
| `BuildInfo` | Debug overlay (Alt+click or 5-tap to reveal) | `version`, `commit`, `buildDate`, `extra` |

**Status bar behavior:** `Shell` ends with a narrow status bar (SDK 0.19.0+) only when the app runs installed (#904): the app's name and address (e.g. `timer.freeappstore.online`), a link that opens the app in a browser tab. It is a fixed 16px strip (the text-size setting doesn't change it) that keeps buttons out of the curved bottom edge and home indicator, and it pads for the home indicator. A browser tab shows no bar; Settings → Install gives the install steps for the device and links to https://freeappstore.online/your-data. Keep it in normal apps; pass `statusBar={false}` only for a full-bleed canvas or an app with its own bottom bar, and render `StatusBar` below `main` in a custom frame.

**Footer behavior:** Only renders when the app is installed to the home screen (PWA standalone mode). Hidden in regular browser tabs where the browser provides its own bottom chrome. This prevents iPhone users from accidentally triggering Siri when tapping near the bottom of the screen. The Footer adds `env(safe-area-inset-bottom)` padding automatically to keep content out of the home indicator zone. Footer is opt-in; Shell does not include it automatically. Shell's status bar (or, with `statusBar={false}`, the frame) pads for the bottom safe area. Import `Footer` explicitly when an app chooses store attribution. Use `useStandalone()` hook if you need to detect standalone mode in custom layouts.

### Hooks

```tsx
import { useAuth, useTheme } from '@freeappstore/sdk/hooks'
```

| Hook | Returns | Use for |
|------|---------|---------|
| `useAuth(app)` | `{ user, loading, signIn, signOut, deleteAccount, hasRole }` | Auth state + actions. `hasRole(role)` is async. |
| `useTheme()` | `{ theme, preference, setPreference }` | Current theme ('light'\|'dark') + preference ('system'\|'light'\|'dark') |

### When to use Shell vs individual components

- **Supported default:** Use `Shell` with `nav` for primary screens. It handles the topbar, navigation, auth gate, theme, error boundary, toasts and the bottom status bar (installed apps: name and address). It does not add store attribution. Both `fas init` presets start inside it.
- **Custom navigation:** Keep `Shell` and pass `renderNav`, use the exported `NavBar`, or replace the frame under the composable starter contract. A sidebar or bottom nav is allowed. Detail routes stay off `nav`.
- **Older apps** with a local shell or `FasShell` without `nav`: move to `Shell` with `nav`, or keep a custom frame that meets the contract. See https://docs.freeappstore.online/ui/#migrating-to-the-shell

### What NOT to do

- Do NOT drop the accessibility, platform-identity, or security contracts to get a custom frame. No payments, ads, tracking, or upgrade screen. Page zoom stays on.
- Do NOT mount `SignInButton` or `ProfileMenu` in the header. The settings icon opens `ProfilePage` or the `profileHref` route.
- Do NOT write persistence code for app preferences. Declare them in `Shell`'s `settings` and read them with `useSetting(key)`.
- Do NOT add a compulsory store attribution bar. `Footer` is opt-in.
- Do NOT add a second bar under the topbar on phones (tab row, action row, logo or app-name strip) or a big decorative screen heading. Put tabs and actions in `headerActions`; start with content.
- Do NOT give About its own screen, route or nav item. Pass the app's description as `Shell`'s `about`; it appears at the bottom of Settings with the link to the app's FreeAppStore listing.
- Do NOT handle sign-out or account deletion by bypassing the SDK account actions. `ProfilePage` covers that lifecycle, including data cleanup.
- Do NOT build custom modals, spinners, tabs, badges, or search inputs. Use the SDK components.
- Do NOT build custom API key entry UI. Use `KeyPrompt` to redirect users to the platform key management page.

### Exports

| Import path | What you get |
|---|---|
| `@freeappstore/sdk` | `initApp`, `FreeAppStore`, types, roles, keys |
| `@freeappstore/sdk/hooks` | `useAuth`, `useTheme`, `useFriends`, `useVoiceInput` |
| `@freeappstore/sdk/ui` | `Shell` (alias `FasShell`), `PageHeader`, `NavBar`, `useToast`, `useDocumentTitle`, `useOnline`, `Avatar`, `SignInButton`, `ThemeToggle`, `TextSizeToggle`, `ProfileMenu`, `ProfilePage`, `SignInPrompt`, `ReportButton`, `useSetting`, `Spinner`, `Badge`, `Card`, `Tabs`, `Modal`, `ConfirmDialog`, `EmptyState`, `ProgressBar`, `SearchInput`, `ListRow`, `ErrorBoundary`, `KeyPrompt`, `VoiceTextArea` |

## Games SDK (`@freegamestore/games`)

**Every game MUST use the SDK components.** No custom topbars, no custom shells. The SDK enforces brand consistency, viewport lock, and touch-friendly sizing across all games.

```bash
pnpm add @freegamestore/games
```

### GameShell — the root layout

Locks the game to `100svh`, prevents document scroll, disables text selection and touch callout. Every game wraps its content in this.

```tsx
import { GameShell, GameTopbar } from '@freegamestore/games';

export default function App() {
  return (
    <GameShell topbar={<GameTopbar title="Chess" score={42} />}>
      {/* your game canvas / DOM */}
    </GameShell>
  );
}
```

Hard guarantees:
- `height: 100svh`, `overflow: hidden` — no document scroll, ever
- `user-select: none` — no accidental text selection during gameplay
- `touch-action: manipulation` — no 300ms tap delay
- `-webkit-touch-callout: none` — no long-press context menus

### GameTopbar — the status bar

The **only** allowed topbar. Same font, padding, color tokens across every game.

```tsx
// Simple: just a score
<GameTopbar title="Tetris" score={42} />

// Custom stats: level, lives, time
<GameTopbar
  title="Pac-Man"
  stats={[
    { label: 'Score', value: 1200, accent: true },
    { label: 'Lives', value: 3 },
    { label: 'Level', value: 5 },
  ]}
  actions={<GameButton size="sm" variant="ghost" onClick={pause}>Pause</GameButton>}
/>
```

Props:
- `title` — game name, left side, Fraunces 700
- `score` — convenience for single-score games
- `stats` — custom stat lineup (replaces score)
- `actions` — right-side buttons (max 2)

### GameButton — prescribed touch-friendly buttons

Min 44px touch target. Three variants, three sizes — nothing custom.

```tsx
import { GameButton } from '@freegamestore/games';

<GameButton variant="primary" size="md" onClick={start}>Play Again</GameButton>
<GameButton variant="secondary" size="sm" onClick={undo}>Undo</GameButton>
<GameButton variant="ghost" size="sm" onClick={flip}>Flip</GameButton>
```

| Size | Min height | Use case |
|------|-----------|----------|
| `sm` | 44px | In-game controls, topbar actions |
| `md` | 48px | Primary actions, menus |
| `lg` | 56px | Start screen, game over CTA |

Variants: `primary` (accent bg), `secondary` (outline), `ghost` (text only).

### useSound — muted by default

Every game is muted by default. The SDK provides the sound toggle in the topbar automatically — devs cannot remove it.

```tsx
import { useSound } from '@freegamestore/games';

function MyGame() {
  const { muted } = useSound();
  // Check muted before playing any audio
  if (!muted) playSound();
}
```

- Games MUST respect the `muted` state — never play audio when `muted === true`
- The toggle is in the topbar, managed by the SDK
- Default is ALWAYS muted — no exceptions

### What NOT to do

- Do NOT build custom Shell or topbar components — use the SDK
- Do NOT override `user-select`, `touch-action`, or `overflow` on the root — GameShell handles it
- Do NOT pass custom colors to topbar or buttons — they use platform CSS tokens
- Do NOT play audio without checking `useSound().muted` first
- Do NOT add your own mute button — the SDK handles it

## No Splash Screens

Games must show the actual game field immediately on load. No title screens, no "Start Game" buttons covering the viewport, no introductory pages.

**Rules:**
- The game board/field/canvas MUST be visible from the first render
- For time-sensitive games (Tetris, Snake, Pac-Man): show the game field with a semi-transparent "Tap to play" overlay. The field is visible underneath.
- For turn-based games (Chess, Sudoku, Minesweeper): start the game immediately, no overlay needed
- Game-over screens can show a "Play Again" button — that's fine, it's after gameplay
- Difficulty selectors, theme pickers, and settings belong in the topbar or rules overlay — not as a splash screen

**Bad (splash screen):**
```
┌──────────────────┐
│                  │
│     Snake        │
│                  │
│  [Start Game]    │
│                  │
└──────────────────┘
```

**Good (game field visible, play overlay):**
```
┌──────────────────┐
│  ●               │
│    ■■■■          │
│         ┌──────┐ │
│         │ Play │ │
│         └──────┘ │
│                  │
└──────────────────┘
```

## Mobile-First Testing

FreeGameStore is a **mobile-first gaming platform**. Test on phone viewports first. Desktop is secondary.

### Quality Auditor

The platform runs an internal Playwright auditor against every live game at mobile viewports. **Any scroll = fail.** You don't run this yourself — it runs against your URL after deploy and the result determines whether your game stays in the registry.

What you *can* run pre-publish, locally, is the same scroll check on a single viewport:

```bash
# Apps:
fas screencheck

# Games:
fgs screencheck
```

It builds, serves, drives a real Chromium at the declared `min_viewport_width` in portrait + landscape, and fails if the page scrolls. Recommended before every publish.

### Reference viewports (mobile priority)

The auditor tests 12 viewports. Mobile phones are weighted highest:

| Viewport | Device | Share | Priority |
|----------|--------|-------|----------|
| 320×568 | iPhone SE | 99% | **Critical** |
| 360×800 | Android | 96% | **Critical** |
| 393×852 | iPhone 15 | 92% | **Critical** |
| 414×896 | iPhone 11 PM | 88% | High |
| 568×320 | iPhone SE landscape | 99% | **Critical** |
| 667×375 | iPhone 8 landscape | 96% | **Critical** |
| 736×414 | iPhone+ landscape | 88% | High |
| 600×800 | Tablet portrait | 60% | Medium |
| 768×1024 | iPad portrait | 35% | Low |
| 1024×768 | iPad landscape | 35% | Low |
| 1024×1366 | iPad Pro portrait | 20% | Low |
| 1366×1024 | iPad Pro landscape | 20% | Low |

**Score = worst orientation's max-passing-share.** If landscape fails at all phone sizes, score plummets even if portrait is perfect.

### Rules

- Game must fit viewport with **zero scroll** at every size from 320×568 up
- `html`, `body`, `#root` must have `overflow: hidden`
- Use `100dvh` or `100svh` (not `100vh` — iOS Safari URL bar bug)
- Canvas/game area must scale to available space, not use fixed pixel sizes
- Buttons must be minimum 44px touch target

## Brand Design

- Fonts: Manrope (body) + Fraunces (display, 700-800)
- CSS Variables: `--paper`, `--ink`, `--muted`, `--line`, `--line-strong`, `--panel`, `--accent`, `--success`, `--warning`, `--danger` (never the banned aliases `--bg`, `--surface`, `--border`, `--glass`, `--dock`, `--error`)
- Apps layout: the SDK `Shell` (topbar with the app's navigation, then the screen). See "Shell -- the app wrapper" above.
- Games layout: GameShell + GameTopbar (no sidebar, no dock — fullscreen)
- Dark mode: `:root[data-theme='dark']` (the SDK sets it from the system or the Shell's theme toggle)
- Border radius: 1.25rem cards, 0.75rem buttons

## Privacy Rules

- ZERO analytics, tracking, cookies
- All app data stays on the user's device (`@freeappstore/sdk/persist`); none on the server (ADR-004)
- No third-party scripts except Google Fonts CDN

## Compliance Checks (automated on push)

The canonical list lives in [`workflows/compliance.yml`](./workflows/compliance.yml) — that's the source of truth (this list will drift; the YAML won't):

- `pnpm build` passes
- MIT `LICENSE` file exists
- No `.env.production` committed (use GitHub repo variables for `VITE_*` public config instead; see "App Config & Secrets" section)
- No tracking SDKs (google-analytics, gtag, amplitude, mixpanel, segment, hotjar, plausible, posthog)
- No payments (Payment Request API, Apple Pay, checkout SDKs and links, payment manifest members)
- No ads (ad network scripts, SDKs and packages: AdSense, Ad Manager, IMA, Carbon Ads, EthicalAds, Amazon, Taboola, Outbrain, game-portal ad SDKs, and others)
- Brand fonts (Manrope + Fraunces) referenced in `web/src/index.css`
- Brand CSS variables (`--paper`, `--ink`, `--accent`) present
- HTML `lang`, `viewport`, and `<title>` in `web/index.html`
- PWA `manifest.json` with `name`/`display`/`start_url`
- Mobile-web-app meta tags
- `freeappstore.online` link somewhere in `web/src/`
- Dark-mode support (`prefers-color-scheme` / `data-theme` / `color-scheme`)
- Root pnpm workspace (`pnpm-workspace.yaml` + `pnpm` in `package.json`)
- Initial-load JS (entry chunk + static imports) under 300KB gzipped (307200 bytes). Lazy-loaded wasm, workers, and dynamic chunks may be up to 25MB each — put OCR, pdf.js, ffmpeg.wasm, ONNX behind `import()` / `new Worker()` so they are not in the initial graph.

### Runtime viewport check (pre-publish)

`fas check` is static. To prove the app *actually* fits at its declared `min_viewport_width`, run **`fas screencheck`** (or `fgs screencheck` for games). It builds, serves the dist, drives a real Chromium at the declared min in portrait + landscape, and fails if the page scrolls sideways or clips content (an app may scroll down; `fgs screencheck` fails a game on any scroll). Playwright is an opt-in peer dep — first run prompts you to install it. Recommended before every publish, especially for games.

## Game-specific UI primitives

Games on FreeGameStore use **`@freegamestore/games`** for layout + topbar:

```tsx
import { GameShell, GameTopbar } from '@freegamestore/games';

export default function App() {
  return (
    <GameShell topbar={<GameTopbar title="Tetris" score={42} />}>
      {/* your canvas / game DOM */}
    </GameShell>
  );
}
```

- `<GameShell>` hard-locks the layout to `100svh` and prevents overflow at every level — no document scroll, ever.
- `<GameTopbar>` is the **only** allowed topbar shape. Pass `score` for the simple case, or `stats={[…]}` for games that show level / lives / time.
- Both honor the platform CSS tokens. Don't pass custom colors.

## CLI Reference (`@freeappstore/cli`)

```bash
npm i -g @freeappstore/cli
```

| Command | What it does |
|---------|-------------|
| `fas login` | GitHub OAuth device flow, caches token at `~/.fas/config.json` |
| `fas logout` | Clear saved session |
| `fas whoami` | Print signed-in GitHub user |
| `fas init <id>` | Scaffold from template (`--template standalone\|connected`) |
| `fas check` | Run compliance checks (brand, bundle size, PWA, tracking, license) |
| `fas screencheck` | Build + viewport test in real Chromium (portrait + landscape) |
| `fas publish` | Provision repo + hosting route + store listing. Flags: `--name`, `--category`, `--type`, `--oneliner`, `--demo`, `--yes` |
| `fas list` | List your published apps (`--json` for machine output) |
| `fas logs <id>` | Recent deploy runs (GitHub Actions) |
| `fas doctor` | Health check: Node, git, pnpm, auth, API reachability |
| `fas add <capability...>` | Add bundled first-party capabilities (`pwa`, `persistence`, `realtime`, …) without overwriting edits |
| `fas build-target` | Validate the app entry, identity and build/deploy target from `fas.json` |
| `fas secret set\|list\|rm` | Manage server-side encrypted API keys. Pass the value with `--from-env VAR`, stdin, or the hidden prompt — never as an argument |
| `fas proxy allow\|list\|deny` | Manage the proxy URL allowlist |
| `fas db share\|unshare\|list` | Choose which collections other users can read (collections are deprecated for app data, ADR-004) |
| `fas quality [id]` | Quality report for an app |
| `fas migrate tailwind-tokens` | Codemod long-hand Tailwind CSS-variable utilities to token utilities (dry-run unless `--write`) |

The command is `fas init`, not `fas create`. If you see `fas create` in old docs, it's outdated.

## MCP Server

The FreeAppStore MCP server lets an AI agent drive the **full app lifecycle from inside your editor** — not just read-only info. Endpoint: `https://mcp.freeappstore.online/mcp` (Streamable HTTP).

### Connect

**Claude Code:**
```bash
claude mcp add freeappstore -- npx mcp-remote https://mcp.freeappstore.online/mcp
```

**Cursor / any MCP client** (config form):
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

### Authentication

Read-only tools (`platform_guide`, `sdk_reference`, `list_apps`, `app_info`, `deploy_status`) work unauthenticated. Tools that **build, mutate, or inspect repo contents** need a FAS session token — the same token `fas login` caches at `~/.fas/config.json`. Pass it as a bearer header through `mcp-remote`:

```bash
TOKEN=$(jq -r .token ~/.fas/config.json)
claude mcp add freeappstore -- \
  npx mcp-remote https://mcp.freeappstore.online/mcp \
  --header "Authorization: Bearer $TOKEN"
```

### Two ways to build an app over MCP

The MCP supports both "I write the code" and "the platform writes the code":

1. **Your AI writes the code, MCP ships it.** Use `create_app` to provision + scaffold + deploy, then `update_files` / `read_file` / `list_files` to iterate on the repo. You author every file; the MCP just provisions and pushes.
2. **You prompt, the platform's VibeCode agent writes + deploys it.** Use `agent_build` with a natural-language prompt — the server-side VibeCode agent writes the code and deploys it for you, using *your* vaulted AI key (so the provider you pick must match a key in your vault). Poll with `agent_status`.

### Tool reference

**Build & ship (auth required):**

| Tool | Signature | What it does |
|---|---|---|
| `create_app` | `(app_id, category, oneliner, type?, description?)` | Provision + scaffold + deploy. Goes live at `<app_id>.freeappstore.online`. `type` is `standalone` (no backend) or `connected` (SDK). |
| `update_files` | `(app_id, files: [{path, content}], message?)` | Push file edits to the repo; auto-redeploys. Owner only. |
| `read_file` | `(app_id, path)` | Read one file from an app repo. |
| `list_files` | `(app_id)` | List the file tree of an app repo. |

**VibeCode agent (auth required):**

| Tool | Signature | What it does |
|---|---|---|
| `agent_build` | `(prompt, provider?, model?, session_id?)` | The platform's VibeCode agent writes + deploys an app from your prompt. `provider` is `anthropic`\|`openai`\|`openrouter`\|`google` and must match a key in your vault. Pass `session_id` to continue an existing build. |
| `agent_status` | `(session_id)` | Poll a running `agent_build`. |

**Inspect & reference:**

| Tool | Signature | What it does |
|---|---|---|
| `list_apps` | `()` | Your published apps. |
| `app_info` | `(app_id)` | Registry + metadata for one app. |
| `deploy_status` | `(app_id)` | Latest deploy state. |
| `app_logs` | `(app_id, level?, limit?)` | Recent app logs. |
| `platform_guide` | `()` | Returns this guide. |
| `sdk_reference` | `(feature?)` | SDK docs, optionally scoped to one feature (`auth`, `persistence`, `backup`, `rooms`, …). |

### Examples (one prompt per mode)

```
# Mode 1 — your AI writes it, MCP ships it
create_app(app_id="habit-tracker", category="productivity",
           oneliner="Track daily habits with streaks", type="connected")
# then iterate:
update_files(app_id="habit-tracker",
             files=[{path:"web/src/App.tsx", content:"…"}],
             message="Add streak counter")

# Mode 2 — you prompt, the VibeCode agent writes + deploys it
agent_build(prompt="A pomodoro timer with a focus log and dark mode",
            provider="anthropic")
agent_status(session_id="…")   # poll until deployed
```

## Infrastructure

Infrastructure is managed by the admin. AI agents do NOT need access to:
- Cloudflare API tokens or keys
- DNS management
- Hosting route or R2 bucket creation
- GitHub secrets

All of this is handled automatically by the provisioning system and GitHub Actions.

## Support

Direct creators and users to the right place:

| Need | Where |
|------|-------|
| **Developer questions, platform bugs, feature ideas** | [Open an issue in the submissions repo](https://github.com/freeappstore-online/submissions/issues/new/choose) |
| **Bug reports in one app** | Open an issue on the app's GitHub repo |
| **Publishing** | Self-service, no application: `fas publish` or https://freeappstore.online/app/publish |
| **Platform docs** | This file (SKILLS.md) |

Do NOT send users to email, Slack, Discord, or any external service. All support is on GitHub.

## Quality API

Every app gets a VCQA code health score computed at deploy time.

```
GET https://api.freeappstore.online/v1/apps/{id}/quality     → JSON report
GET https://api.freeappstore.online/v1/apps/{id}/quality/badge → SVG badge
```

Embed the badge in your README:
```markdown
![Code Quality](https://api.freeappstore.online/v1/apps/YOUR_APP_ID/quality/badge)
```

## Small temporary photo uploads (deprecated)

**Deprecated for app data (ADR-004).** Kept only for existing apps; new apps keep photos on the device (`openFileStore` / `putFile` from `@freeappstore/sdk/persist`). Use `fas.photos.upload(file, { visibility: 'public' })` for listing photos.
Default visibility is private; use `download(id)` for authenticated private reads.
The SDK resizes/re-encodes; the API caps JPEG/WebP at 640 px and 200,000 bytes,
strips metadata and expires uploads after 90 days. Use the returned `expiresAt`
to hide expired content. Do not store base64 photos in collections or KV.
See `docs/photo-uploads.md` in the platform repository for quota details.
