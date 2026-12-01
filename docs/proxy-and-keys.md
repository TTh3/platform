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

OpenAI, Anthropic, Google AI, OpenRouter, Replicate, Stability AI, ElevenLabs.

### Security

- Keys encrypted with AES-256-GCM
- Per-user, per-provider isolation
- Apps never see plaintext keys
- A key is spent only from a first-party (console) session or by the app's owner inside their own app; for everyone else the proxy answers 403 `no_grant` (the SDK throws `ProxyNoGrantError`, with `.provider`) until per-app consent lands (#504)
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
