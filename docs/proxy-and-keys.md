# Proxy & Keys

Two systems for calling third-party APIs without exposing secrets in the browser.

## App secret proxy (`fas.proxy`)

For APIs that need a **developer-owned** API key (weather, geocoding, etc.). The developer stores the key on the platform; the proxy injects it server-side on each request.

### How it works

1. Developer stores a secret: `fas secret set OPENWEATHER_KEY --from-env OPENWEATHER_KEY`
2. Developer creates an allowlist rule: `fas proxy allow "https://api.openweathermap.org/" --secret OPENWEATHER_KEY --inject "query:appid"`
3. App calls the proxy: `fas.proxy.fetch('api.openweathermap.org/data/2.5/weather?q=London')`
4. Platform Worker decrypts the key, injects it into the request, forwards to the upstream API, returns the response

The key never reaches the browser.

### Injection modes

| Mode | Flag | Example |
|------|------|---------|
| Query parameter | `--inject "query:appid"` | Appends `?appid=<key>` |
| Header | `--inject "header:X-API-Key"` | Adds `X-API-Key: <key>` header |
| Bearer token | `--inject bearer` | Adds `Authorization: Bearer <key>` |
| OAuth2 client credentials | `--inject oauth2_cc` | Exchanges credentials for access token |

### Security

- Keys encrypted at rest with AES-256-GCM (envelope encryption)
- Mandatory per-app allowlist -- the proxy refuses every host the app has not declared with `fas proxy allow`, including key-vault provider hosts (see below). The refusal is a 403 whose message names `fas proxy allow`
- AI provider hosts (openai.com, anthropic.com, etc.) cannot carry an app secret -- declare them with `--user-key` so the user's own vault key is used
- App-secret requests: 10,000/day per app
- User-key requests: 1,000/day per user across all apps

### Limits

| Resource | Limit |
|----------|-------|
| Secrets per app | 5 |
| Allowlist rules per app | 5 |
| Proxy requests per day | 10,000 |
| Request body | 100KB |
| Response body | 100KB |

## User API key vault (`fas.keys`)

For APIs that need an **end-user-owned** API key (OpenAI, Anthropic, etc.). Users store their own keys on the platform once; apps request access without seeing the plaintext.

### How it works

1. User configures their API key on the platform key management page
2. App checks if the user has a key: `await fas.keys.has('openai')`
3. If not, prompt them: `<KeyPrompt app={fas} provider="openai" providerName="OpenAI" />`
4. The app owner declares the provider host once: `fas proxy allow "https://api.openai.com/" --user-key --methods POST`
5. App calls `fas.proxy.fetch('api.openai.com/v1/...', options)` (or another supported provider host). The proxy maps the host to the user's provider key and injects it automatically. Without the `--user-key` rule from step 4 the proxy answers 403 and names `fas proxy allow`. For Anthropic the proxy also sends `anthropic-version: 2023-06-01`; browsers cannot send that header through CORS.

### SDK

```ts
const hasKey = await fas.keys.has('openai');
fas.keys.manage('openai');            // redirect to key management
const keys = await fas.keys.status(); // all configured providers
```

### Supported providers

OpenAI, Anthropic, Google AI, OpenRouter, Replicate, Stability AI, ElevenLabs (pasted keys), and ProAgentStore (connected, below).

### Connected providers (OAuth)

A connected provider is not a pasted key: the user approves the app at the provider, and the platform keeps the OAuth tokens. The grant is per **(user, provider, app)**, so connecting in one app gives nothing to another. The tokens are sealed with the same AES-256-GCM envelope as vault keys and the proxy injects them server-side; they never reach the browser or the app.

Today: **ProAgentStore** (`proagentstore`), so an app can run a task on the user's own PAGS agent.

1. The app owner declares it once: `fas proxy allow "https://mcp.proagentstore.online/" --user-key --methods GET,POST`
2. In the app: `await fas.keys.connect('proagentstore')` sends the user to ProAgentStore to approve the app (PKCE, scope `web.extract`, 50 runs/day), then back to the page with `?fas_connect=proagentstore&fas_connect_result=connected|denied|error`.
3. `await fas.keys.has('proagentstore')` is true when this app holds a grant.
4. `fas.proxy.fetch('mcp.proagentstore.online/v1/instances/self/tasks', { method: 'POST', body: JSON.stringify({ type: 'web.extract', input: { ... } }) })` then `GET .../v1/instances/<instanceId>/tasks/<taskId>` to read the result.
5. `await fas.keys.disconnect('proagentstore')` revokes the grant at ProAgentStore and deletes it here.

The proxy sets `Authorization: Bearer <token>` (refreshing an expired token, and once more on a 401) and `X-FAS-App: <this app>`, overwriting anything the app sent. It forwards only `POST /v1/instances/*/tasks` and `GET /v1/instances/*/tasks/*`; every other path is 403 `path_not_allowed`. Other answers: 403 `not_connected` (no grant for this user and app, call `connect`), 403 `grant_revoked` (revoked at ProAgentStore; the grant is dropped), 429 `daily_cap_reached` from ProAgentStore. Any signed-in app user can use the connection they explicitly approved for that app; app ownership is not required. Grants are never shared with the app owner, another user or another app. Until the backend's `FAS_OAUTH_CLIENT_SECRET` secret is set, `connect` fails with 503 `not_configured`.

### Security

- Keys encrypted with AES-256-GCM
- Per-user, per-provider isolation
- Apps never see plaintext keys
- A pasted vault key is spent only from a first-party (console) session or by the app's owner inside their own app; for everyone else the proxy answers 403 `no_grant` (the SDK throws `ProxyNoGrantError`, with `.provider`) until pasted-key per-app consent lands (#504). Connected OAuth providers use their existing per-user/app consent grants instead.
- Users can revoke keys at any time
- Provider usage and charges belong to the user's upstream account

## Free APIs (no proxy needed)

Many useful APIs require no key at all. Prefer these first:

| Category | Options |
|----------|---------|
| Maps | Leaflet, OpenStreetMap |
| Charts | Recharts |
| Weather | Open-Meteo |
| Geocoding | Nominatim |
| Routing | OSRM |
| Countries | REST Countries |
| Rich text | Tiptap |
| Icons | Lucide React |
| Animation | Framer Motion |
| Drag & drop | dnd-kit |
| QR codes | qrcode.react |
| Dates | date-fns |
| Markdown | react-markdown |
| Forms | React Hook Form |
| State | Zustand |
## Diagnosing a connected proxy request

Each proxy HTTP response includes `X-FAS-Request-Id`, an opaque server-issued UUID,
and `X-FAS-Receipt-State`: `recorded`, `quota_limited`, `unavailable` or
`unattributed`. These headers are browser-readable through CORS, including on
denials. A request that never reaches the API has no server receipt.

An app may send `X-FAS-Attempt-Id`, a UUID shared by one logical operation's POST,
polls and explicit retries. Invalid attempt IDs are ignored. Each HTTP call still
gets a different receipt. Neither ID is an authorization or idempotency key, and
receipts add no task retries. The existing connected-provider OAuth refresh may
retry one upstream 401; the single receipt lists those inner statuses and refresh
attempt count separately. Existing request/response size and redirect rules remain.

Authenticated, app-scoped requests to real apps retain a transport receipt in the
existing owner-readable log store for seven days. The receipt contains the
platform-known provider, method, route template, stage/status and elapsed time,
not raw paths/queries, credentials, bodies, lyrics or provider error text. Server
provenance is stored outside client JSON and cannot be forged through log ingestion.
Transport completion establishes no AI validation, review or save result.

Receipts share the existing 5,000 rows/account/day log quota. At the cap, requests
still proceed and the owner read reports counted quota gaps. Storage failures are
best effort and may be uncounted. Invalid/absent sessions receive a response ID
without a durable user-attributed log. Missing history is unknown, possibly expired,
rather than proof that no request happened. The daily cleanup removes expired rows;
structured reads exclude expired payloads even before cleanup runs.

Owner REST reads use `/v1/apps/:appId/logs?structured=1`, with optional
`receipt_id`, `attempt_id`, `level`, `limit` and the preceding page's `cursor`.
`logs` contains complete bounded JSON and explicit `client` versus `proxy`
provenance. `page` includes `count`, `hasMore` and `nextCursor`; `coverage` describes
retention and recording gaps. Pages use server row IDs, so new events do not move
an older cursor. Oversized historical rows expose an explicit size/omission marker,
never a partial JSON body. Client events remain client observations.

The MCP `app_logs` tool accepts `structured: true`, `receipt_id`, `attempt_id` and
`cursor` for the same complete structured read. The legacy text preview remains
compatible. Continue while `hasMore` is true; a page is not the whole history.

SDK `fas.proxy.fetch` still returns Responses for normal results, with these headers
available through `response.headers`. `ProxyRequestError` and the existing
`ProxyNoGrantError` retain optional `proxyReceiptId`, `attemptId`, `status` and
`recordingState` when a response causes an exception. Offline errors have no
invented receipt. Apps must preserve their own originating-account guards before
logging delayed callbacks; the SDK logger binds ownership at enqueue time.

Diagnostic headers are stripped from generic upstream requests and responses.
Provider receipt forwarding requires explicit support in the registered provider
contract after that provider's compatible deployment; adding a receipt does not
widen provider paths, OAuth scopes or task JSON.
The registry's `diagnosticHeaders` flag controls that adoption. When enabled, the
proxy replaces caller receipt headers with its own request ID and forwards only
the validated optional attempt UUID; receipt-state headers are never forwarded.
