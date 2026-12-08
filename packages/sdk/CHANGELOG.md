# @freeappstore/sdk

## Unreleased

- `fas.live` (platform#956/#958): explicitly activated account-private device channels with distinct connection presence, targeted messaging, acknowledged/checksummed JSON handoff and opt-in local-state exchange. Both devices must be online in the same app. No polling, background activation, persisted payloads or offline mailbox. Default two-minute inactivity and hard fifteen-minute activation limits; finite reconnect attempts, bounded frame/transfer sizes, and immediate account-change cleanup. Apps supply schema validation, revision comparison and atomic apply/merge policies. Builds and publication use Actions.

- Shell `navPlacement="bottom"` (platform#924): opt-in bottom tab bar on phones (below 640px) for 3 to 5 primary screens. The same `<nav aria-label="Main" data-fas-bottom-nav>`, fixed, icon over label, 49px plus the bottom safe area (icon-only 44px on a touch device in landscape). While it shows, the status bar is not rendered, `main` reserves its height and toasts sit above it. `NavBar` takes `placement`. Nav labels use `clamp(11px, 0.6875rem, 14px)`: they grow with the text size to a cap, and bar heights never change. The topbar, `main` and the status bar pad `env(safe-area-inset-left/right)` for a notch in landscape.
- `StatusBar` is never taller than max(16px, the bottom safe area) (platform#916): with a home indicator the strip fills the safe area, text at its top, instead of adding 16px above it (about 50px on a Face ID iPhone, now about 34px).
- Nothing in the Shell topbar scales with the text size any more (platform#915): the text-size and theme toggles are 44px with a 13px label (they were `h-9`/`0.85rem`, about 63px at Huge, which thickened the 49px bar), and the nav list's gap and drawer are px.
- `StatusBar` never shows on a touch device in landscape (platform#913), where the screen is short; the Shell frame pads for the bottom safe area there instead. Desktop windows keep it.
- `StatusBar` takes `appId` (Shell passes it) and links the address to the app's FreeAppStore page, which opens in the browser (platform#909). The old link to the app's own address stayed inside the installed app, so a tap did nothing. Fresh starters no longer pad `body` by the bottom safe area, which the Shell already pads.
- Shell topbar is a fixed 49px at every text size (platform#908): 44px targets with 2px vertical / 8px horizontal padding and px label sizes, in place of rem padding that made it 61px at default and up to 164px at Huge. The phone menu drawer opens right under it.
- `StatusBar` shows only in an installed app (platform#904): the app's name and address in a fixed 16px strip that keeps buttons out of the curved bottom edge and home indicator. A browser tab has no bar and the Shell frame pads for the safe area itself. Settings → Install now always shows: in a browser tab, the install steps for this device (plus **Install app** when the browser offers a prompt) and a link to freeappstore.online/install; installed, "Installed on this device." Both link to freeappstore.online/your-data.
- `StatusBar` words install for the device and browser (platform#900): **Install app** in a browser tab, **Add to Home Screen** on iPhone and iPad, **Add to Dock** in Safari on a Mac, in place of "Save to home screen" everywhere. The fallback steps dialog covers iPhone/iPad, Android, Safari on Mac, Edge, Chrome and Firefox (which can't install web apps).
- Shell topbar and Settings (platform#896): the topbar always shows a settings icon and never an avatar or sign-in button. One built-in Settings page at `/settings` (`/profile` redirects to it): your preferences, Appearance, Install, Account, About. `signIn` now defaults to `false` (accounts are opt-in) and only adds the Account section. New `settings` prop on `Shell` declares preferences (`toggle`, `select`, `number`, `slider`, `text`) that are saved on the device through `@freeappstore/sdk/persist` and sync across tabs; read one with `useSetting(key)`. New `SignInPrompt` asks for an account in place and links to Settings → Account. Migration: add `signIn` to apps that rely on the Account section, drop `signIn={false}`, and point any `profileHref="/profile"` at `/settings` or the built-in page.
- `fas.generation` (platform#831): no AI compute verifies anything. `wer` is gone from `mySubmissions()` and `listJobs()`, and `maxWer` from set options. People judge quality instead: `report(submissionId, good, note?)` for the caller's own uploads, `review(jobId, submissionId, status, note?)` for the owner (console session), and `report` / `review` (`GenerationReport`, `GenerationReview`) on listed submissions and artifacts.
- `useFriends` follows sign-in and sign-out (platform#775): it loads for the signed-in account, clears on sign-out and ignores responses superseded by an account change. `useVoiceInput` no longer calls `onResult` after unmount.
- `fas.generation`: sets take an optional `language` (BCP 47, platform#810), echoed on claimed jobs and `openWork()` sets; `createSet` options also type `minCharsPerSecond`, `maxCharsPerSecond` and `maxWer`.
- Add `@freeappstore/sdk/generation-kokoro` (platform#795): the browser Kokoro TTS runner for `fas.generation` (kokoro-js in a Web Worker, sentence timings, WebCodecs AAC in MP4), shared by Books and the Creator Console. `kokoro-js` and `mp4-muxer` are optional peer dependencies.
- Add `fas.generation.getJob(setId, jobId)`: one job with its whole input, for the owner.
- Add `@freeappstore/sdk/bridge` (platform#797): `exposeTools()` offers an app's tools to a local AI client through the FreeAppStore desktop app, over desktop IPC or the loopback WebSocket, with quiet reconnects, a 1 MB message cap and an `enabled` toggle.
- Add `fas.generation` (platform#727): owner job sets and jobs, a `contribute()` claim → generate → submit loop for local-model contributors, and the public write-once artifact manifest.
- Sessions are scoped to the app that received them (platform#495). The token an app stores works for that app's data and the user-level routes only; publish, app settings, the key vault and account deletion need a console sign-in.
- `auth.deleteAccount()` opens the console's account settings instead of deleting from inside the app.
- `proxy.fetch()` to a vault provider throws `ProxyNoGrantError` (403 `no_grant`) unless the caller owns the app; `api.stripe.com` is no longer a vault provider.
- "Sign out everywhere" is a console action (`POST /v1/auth/logout` needs a console session); `auth.signOut()` signs out of this app only.

## 0.16.26

- Add optional media lifecycle helpers under `@freeappstore/sdk/media` for permission-aware capture, recorder/track cleanup, busy update guards, MIME negotiation, and share/download export.
- Keep a permanently closed realtime room terminal when tickets or stale socket callbacks settle late; isolate state observer failures during cleanup.
- Remove failed-download anchors and URLs in both media and backup export paths.

## 0.16.25

- Preserve the corrected JSON-normalized backup result types from #360.
- Add explicit public-read collection selection and security-model types/docs.
- Add a race-safe connected KV draft hook and account-isolation guards for stale 401, profile, and account-delete responses.


## 0.16.0

- Migrate all React UI to compiled Tailwind 4 utilities on design tokens. Apps upgrading must add the SDK `@source`, token mapping and animation setup documented in `docs/ui.md#styling`; runtime stylesheets are no longer injected.
- Use opaque `--popover` for navigation, profile menus, dialogs and toasts. Mobile navigation opens a right-slide panel while header controls stay visible.
- Add `className` to Badge, Card, Tabs and SearchInput. Preserve caller-supplied dynamic styles and dimensions.
- Add styling policy and light/dark browser regression coverage for both templates.

## 0.1.2

- **Fix:** `auth.init()` no longer leaves the `#fas_session=…` hash on the URL when the auth fetch fails. Previously a bad/expired token meant every reload retried it and the user was stuck.
- **Fix:** `auth.signIn()` strips the page's `location.hash` from `return_to` so apps using hash-based routers don't lose their route across the OAuth bounce.
- **Fix:** `kv.get/set/delete('')` and other invalid keys now throw clearly instead of producing a `404` with no useful message. Keys must be non-empty strings ≤ 128 chars.
- First unit tests for the SDK (auth + kv).

## 0.1.1

- Docs: clearer JSDoc on `auth.init()` with usage example.
- No runtime changes — first release published via the auto-publish CI workflow.

## 0.1.0

- Initial release. Browser SDK with three modules:
  - `auth` — GitHub OAuth via redirect, session persisted in `localStorage`.
  - `kv` — per-user, per-app key-value store. Limits: 1MB/user, 100 keys/user, 64KB/value.
  - `rooms` — Durable-Object-backed WebSocket fan-out with reconnect + connection-state events. Limits: 32 peers/room, 100 msgs/sec/peer, 4KB/msg, 64 active rooms/app, 24h idle TTL.
