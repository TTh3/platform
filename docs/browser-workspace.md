# Browser draft workspace

The VibeCode builder at `/app/build` previews saved draft source before publishing
(#974, following the development experience assessment #973). The AI still runs
server-side; compilation and the draft app run in the creator's browser.

The authenticated agent session remains the source of truth. The builder fetches
an owner-only `/session/:id/workspace` snapshot on open, after turns and while the
AI is editing. It stores a recovery copy in IndexedDB, scoped to the account and
project. Source recovery is best effort when browser storage is unavailable. The
browser does not write files back or overwrite a newer agent draft.

Each account/project gets its own hashed `preview-<32 hex>.freeappstore.online`
origin, separate from the console and published app. The host serves only three
static runtime files from the console's current immutable release. Draft source
passes directly from the builder to the iframe through an origin-checked
MessageChannel. Neither AI keys nor platform session tokens enter that channel.
The preview has its own local storage and IndexedDB; production app data is not
copied into it. Its iframe cannot navigate the top window, open popups or submit
forms. The draft does not install an app service worker. Preview source is not uploaded to the
dependency CDNs.

The runtime uses MIT-licensed `esbuild-wasm` 0.25.12 and
`@tailwindcss/browser` 4.1.18. It loads published npm dependencies through
jsDelivr/esm.sh and resolves declared package ranges to exact versions for that
preview. This requires a network connection for uncached dependencies. It is a
React browser preview, not a Node environment or a reproduction of the production
lockfile and Vite plugin pipeline. The actual FAS SDK is used, with one shared
React instance. Tailwind observes rendered markup, including SDK components.

The first delivery supports the real standalone and connected React starters,
local TS/TSX/JS/JSX/JSON imports, CSS and text/SVG imports. Unsupported Node or
virtual modules, worker transforms, `import.meta.glob`, custom asset pipelines,
unpublished dependencies and additional HTML scripts report errors rather than
silently pretending to work. PWA registration is disabled by the starter's
normal development-mode setting. Account sign-in and production-only integration
should be checked in the published app. Use **Published** to inspect the deployed
version; it remains available when a draft cannot run.

**Ask AI to fix** first records bounded error messages against the current source
revision, then explicitly requests a repair. Errors are untrusted application
output, included as data in the next requested AI turn. Stale revisions are
rejected. Preview errors do not automatically spend AI tokens. **Publish draft**
asks the agent to deploy the canonical session source through the existing
compliance, build, verification and GitHub Actions path.

`deploy-console.yml` builds the console on Actions and gates deployment on
Chromium checks using its built preview assets, the host's actual CSP, both real
starter presets and the published SDK. These exercise source updates, typing,
reload persistence, isolated storage, missing-import diagnostics and repair.
Worker tests also cover owner authorization, stale diagnostic rejection and
serving the runtime from R2. Chromium is verified; other browser engines and
physical devices are not claimed by this gate.
