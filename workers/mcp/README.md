# FreeAppStore MCP Server

Remote [MCP](https://modelcontextprotocol.io/) server for AI agents to interact with the [FreeAppStore](https://freeappstore.online) platform.

**Endpoint:** `https://mcp.freeappstore.online/mcp`

## Connect

### Claude Code

Add to `~/.claude.json`:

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

### Cursor

Settings > MCP > Add Server: `npx mcp-remote https://mcp.freeappstore.online/mcp`

### Any MCP client

Streamable HTTP transport at `https://mcp.freeappstore.online/mcp`

## Tools

| Tool | Auth | Description |
|------|------|-------------|
| `deploy_status` | None | Check last 5 GitHub Actions runs for a public app repo (server-side GitHub auth; reports rate limits vs permission errors) |
| `app_info` | None | Live URL, repo, store listing, up/down status |
| `sdk_reference` | None | SDK docs. Start with `shell` (the standard app frame), then `components` (every UI component); also auth, persistence and backup (where app data lives), counters, rooms, proxy, keys, push, hooks. KV and collections are marked deprecated for app data (ADR-004) |
| `platform_guide` | None | Fetch full SKILLS.md, followed by the current app-building rules |
| `list_apps` | FAS token | List your published apps |
| `app_logs` | Owner | Recent errors, warnings, SDK calls, build info |
| `list_files` | None | List files in a public app repo |
| `read_file` | None | Read one file from a public app repo |
| `create_app` | FAS token | Provision repo + hosting + listing and scaffold the starter (`dry_run` supported) |
| `update_files` | Owner | Write/overwrite files in an app you own; auto-redeploys (`dry_run` supported) |
| `agent_build` | FAS token + AI key | Hand a prompt to the VibeCode agent, which writes and deploys the app |
| `agent_status` | Own session | Check an owned MCP or Console builder session for progress and live URL |
| `agent_activity` | Own session | Read your conversation with the build agent for a session |
| `agent_diagnostics` | Own session + read scope | Inspect retained phase, step/check evidence, deployment and preview diagnostics |
| `mcp_audit_log` | FAS token | Your recent MCP audit events (writes, dry-runs, denials), newest first |

`MCP_READ_ONLY=1` refuses every non-read tool server-wide. `create_app`, `update_files` and
`agent_build` record redacted audit events per user in `OAUTH_KV` (90-day TTL, `src/safety.ts`),
read back with `mcp_audit_log`. The write tools and authenticated GitHub reads need the
`GITHUB_TOKEN` secret.

`agent_status` and `agent_activity` also accept browser builder session ids from
Console URLs shaped like `/app/build/app/<id>`. For these sessions the backend
first verifies the signed-in caller owns the saved session; absent or inaccessible
records are refused before contacting the agent. The agent independently enforces
its owner and console-token audience checks. Inspection only reads the existing
session and never starts, restarts, or resets a build. MCP-created hashed and
legacy session ids retain their existing namespace checks without a saved Console
record. Read failures are tool errors; a failed ownership check does not imply
that the session belongs to another account.

Agent inspection uses `API_SERVICE` for ownership and `AGENT_SERVICE` for agent
reads, with the configured `API_BASE` / `AGENT_BASE` used only when those bindings
are absent. Calls are time bounded and refuse redirects without forwarding the
authorization bearer.

### Inspect builder diagnostics

`agent_diagnostics` reads a saved session without starting, resuming, resetting or
deploying it. `agent_status` includes the same structured diagnostics and a short
text summary for read-authorized clients, so existing clients can inspect failures
without refreshing their tool list. Runtime-only grants retain the narrow status
view and cannot read diagnostic history.

Diagnostics include the pending phase, loop/retry counts, available heartbeat and
step event timestamps, up to 30 safe tool steps, the latest three available
compliance reports with rule codes and fixed remediation, classified provider and
build failures, deployment phases, and the current preview revision. Package
export failures can include the package entry/version and importing file, while
TypeScript argument-count failures include the compiler code and numeric counts.
Preview errors remain browser-reported evidence, with revision matching shown.

The projection excludes prompts, source bodies, raw tool/provider/network output,
credentials and full CI logs. Future offline compliance outcomes survive the
safe history/D1 backup as bounded rule metadata. An old failure whose detail was
already discarded is explicitly unavailable. Timing is shown only when retained;
there is no complete historical trace or automatic reproduction of a preview.

### Operate an activated phone or browser app

`list_open_apps`, `app_tools` and `app_call` operate an exact live device session,
independently of app publishing. They require explicit OAuth scopes `app_read`,
`app_write` for mutations, and additionally `app_destructive` for destructive
tools. Existing grants and default scopes do not enable app-data access; reconnect
with the required scopes after updating the client's requested scopes.
`connection_permissions` reports the current connection's scopes and effective
live read/change permissions without reading device data. An app's Connected
status only confirms its relay session, independently of the assistant's grant.
The consent page explains whether the client requested no live access, live
read-only access, or live read/change access. It never expands a request.
Live tool descriptors declare `_meta.securitySchemes` and missing permissions
return `_meta["mcp/www_authenticate"]` OAuth challenges, allowing ChatGPT to
request fresh explicit consent on the existing connection. `app_call` advertises
the minimum read scope because it multiplexes read and write tools. The relay
reports the actual selected tool's required scopes only before dispatch; only
that confirmed non-execution result can trigger write/destructive step-up.
Unknown mutation outcomes and server-enforced read-only policy never trigger it.
`connection_permissions` also accepts optional `request_live_access: "read"`
or `"read_write"` to request consent without accessing an app or executing a
mutation. With no argument it remains a diagnostic; existing grants stay intact.
For clients that rebuild reconnection scopes from static tool descriptors, use
`request_live_app_changes`. This explicit consent-only tool declares both
`app_read` and `app_write` in its OAuth policy and shares the permission check;
it executes no app read or write and never asks for destructive permission.
After adding it, refresh cached tool descriptors before reconnecting. The
ordinary app read tools retain their minimum `app_read` policy.
The change-consent tool is omitted when the connection/server is configured
read-only, and a policy change after registration still denies the request.
`MCP_READ_ONLY=1` strips mutation permissions while
allowing explicitly authorized app reads. Apps must expose their own bounded tools
and the user must activate access in the app; no desktop companion is required.

The feature is opt-in on both Workers (`RUNTIME_ENABLED=1`); the deployment default
is disabled until the functional and cost gates are met. Calls never queue for
offline devices or retry automatically. A timeout may mean a mutation already
ran. App content is relayed to the connected AI client/provider, without being
stored in FAS application databases or per-call audit logs. See the
[live app integration and operating guide](../../docs/app-runtime.md).

OAuth identity/code exchange and live runtime requests use the `API_SERVICE`
binding to `freeappstore-api`, preserving backend user authorization while
avoiding public Worker-to-Worker routing. Local harnesses without the binding use
the configured `API_BASE`. Redirects are handled manually and refused.

MCP SSE response replay storage is disabled: the Agents library otherwise
persists complete tool responses while they are in flight. An interrupted result
cannot be recovered through `Last-Event-ID`; inspect current app state before
deciding whether another operation is needed.

### Building apps: the Shell comes first

An AI building over this server learns the standard app frame from the tool output
(`src/sdk-reference.ts`, #91). `create_app` and `platform_guide` end with the same build
hand-off, and `sdk_reference` leads with it:

1. Wrap the whole app in `<Shell app={fas} appName="My App" nav={NAV} onNavigate={navigate}>` from
   `@freeappstore/sdk/ui`, with a `nav` entry per primary screen. The Shell renders the topbar and
   `<nav aria-label="Main">`, plus the error boundary, toasts, offline banner and skip link.
2. Start each screen with `PageHeader`, and build it from the SDK components.
3. `Shell` is the supported default. A custom frame, sidebar, or bottom nav is allowed under the composable starter contract. No subscription or upgrade screen (FreeAppStore is
   free). `requireAuth` only when the whole app needs sign-in. The avatar opens the profile page. Do not mount `SignInButton` or `ProfileMenu` in the header.

`src/sdk-reference.test.ts` keeps this true: the `components` section is checked against the
SDK's `packages/sdk/src/ui/index.ts` exports, and the tools are pinned to return the hand-off.

## Discovery

- MCP Registry: [`io.github.freeappstore-online/mcp`](https://registry.modelcontextprotocol.io)
- Auto-discovery: [`freeappstore.online/.well-known/mcp.json`](https://freeappstore.online/.well-known/mcp.json)
- Platform guide: [`freeappstore.online/llms.txt`](https://freeappstore.online/llms.txt)
- Docs: [`freeappstore.online/docs/mcp`](https://docs.freeappstore.online/mcp/)

## Architecture

Cloudflare Worker with a SQLite-backed Durable Object (`FasMcpAgent`), using the [`agents`](https://www.npmjs.com/package/agents) SDK. Deployed via GitHub Actions.

Every request passes a per-IP rate limit (`MCP_RATE_LIMIT`, 120 requests / 60 s, `src/ratelimit.ts`) before OAuth or routing; over the limit it returns `429` with `Retry-After`. It is enforced under `wrangler dev`, but was not observed tripping in production as of 2026-09-26. It also cannot cap Workers request usage, since the Worker still runs; that needs an edge WAF rule on `mcp.*` (#68).

Sign-in is OAuth 2.1 to MCP clients and a PKCE `response_mode=code` login against the FAS backend: see [docs/oauth-pkce-setup.md](docs/oauth-pkce-setup.md), which also covers scopes and how another store can copy the pattern.

## Development

```bash
pnpm install
pnpm dev       # local dev server
pnpm lint && pnpm typecheck && pnpm test
# deploy: push to main (.github/workflows/deploy-mcp.yml)
```

## License

MIT.
