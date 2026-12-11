import { type Context, Hono } from 'hono';
import {
  type CurrentUser,
  FAS_APP_ROWS,
  HttpError,
  requireAppUser,
  requireConsoleAppOwner,
} from '../lib/auth.js';
import {
  APP_HEADER,
  CONNECTED_PROVIDERS,
  ConnectError,
  type ConnectedProvider,
  loadGrant,
  refreshGrant,
  type Tokens,
} from '../lib/connected-provider.js';
import { openSecret, type SealedSecret, sealSecret } from '../lib/encryption.js';
import {
  AllowlistError,
  type AllowlistRule,
  HOST_TO_PROVIDER,
  injectSecret,
  pickRule,
  userKeyHeader,
  validateRule,
} from '../lib/proxy-allowlist.js';
import { getOAuth2Token } from '../lib/proxy-oauth2.js';
import { checkAndBump, d1UsageStore } from '../lib/proxy-rate-limit.js';
import {
  proxyDiagnosticHeaders,
  proxyFailure,
  proxyPrincipal,
  proxyProvider,
  proxyReceiptMiddleware,
  proxyRefresh,
  proxyStage,
  proxyUpstream,
} from '../lib/proxy-receipts.js';
import { privateUrlReason } from '../lib/public-host.js';
import { CONSOLE_AUD } from '../lib/session.js';
import { keyPermission } from '../lib/user-key-grants.js';
import type { Env } from '../types.js';
import { resolveUserKey } from './keys.js';

export const secretsRoutes = new Hono<{ Bindings: Env }>();

/**
 * Free-tier caps. The spec (docs/history/APP-SECRET-PROXY.md) lists Pro tiers too,
 * but for now every app is treated as free — Pro caps land later.
 */
const MAX_SECRETS_PER_APP = 5;
const MAX_ALLOWLIST_PER_APP = 5;
const DAILY_PROXY_REQUESTS = 10_000;
const DAILY_USER_KEY_REQUESTS = 1_000;
/** One caller's share of every app's proxy quota, so one account cannot burn an app's day (#466). */
const DAILY_PROXY_REQUESTS_PER_USER = 5_000;
const MAX_REQUEST_BODY_BYTES = 100 * 1024;
const MAX_RESPONSE_BODY_BYTES = 100 * 1024;
/** Sent to Anthropic when the app sends none (#897). */
const ANTHROPIC_VERSION = '2023-06-01';
/** Refresh a connected-provider access token this long before it expires (#942). */
const TOKEN_EXPIRY_SKEW_MS = 30_000;
const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/; // uppercase + underscore convention

type Ctx = Context<{ Bindings: Env }>;

/**
 * Wrap a handler so HttpError surfaces as a typed Response and the rest of
 * the routes don't need their own try/catch. Mirrors the pattern in apps.ts.
 */
function wrap(handler: (c: Ctx) => Promise<Response>) {
  return async (c: Ctx) => {
    try {
      return await handler(c);
    } catch (err) {
      if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 401);
      if (err instanceof AllowlistError) return c.json({ error: err.message }, 400);
      throw err;
    }
  };
}

function requireKek(c: Ctx): string {
  const kek = c.env.APP_SECRET_KEK;
  if (!kek) throw new HttpError(503, 'app-secret proxy not configured');
  return kek;
}

// -----------------------------------------------------------------------------
// Secrets CRUD
// -----------------------------------------------------------------------------

interface SecretListRow {
  name: string;
  created_at: number;
  last_used_at: number | null;
}

secretsRoutes.get(
  '/apps/:appId/secrets',
  wrap(async (c) => {
    await requireConsoleAppOwner(c, c.req.param('appId')!);
    const result = await c.env.DB.prepare(
      `SELECT name, created_at, last_used_at FROM app_secrets
       WHERE app_id = ? ORDER BY name`,
    )
      .bind(c.req.param('appId')!)
      .all<SecretListRow>();
    return c.json({
      secrets: (result.results ?? []).map((r) => ({
        name: r.name,
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
      })),
    });
  }),
);

secretsRoutes.put(
  '/apps/:appId/secrets/:name',
  wrap(async (c) => {
    const appId = c.req.param('appId')!;
    const name = c.req.param('name')!;
    if (!SECRET_NAME_RE.test(name)) {
      throw new HttpError(400, 'name must be uppercase + underscores (e.g. OPENWEATHER_KEY)');
    }
    await requireConsoleAppOwner(c, appId);
    const kek = requireKek(c);

    const body = await c.req.json<{ value?: unknown }>().catch(() => ({}) as { value?: unknown });
    const value = body.value;
    if (typeof value !== 'string' || value.length === 0) {
      throw new HttpError(400, 'value must be a non-empty string');
    }
    if (value.length > 4096) {
      throw new HttpError(400, 'value too long (max 4096 chars)');
    }

    // Cap secrets per app — but allow updating an existing name without
    // bumping the count. SQLite has no upsert-with-count, so check first.
    const exists = await c.env.DB.prepare('SELECT 1 FROM app_secrets WHERE app_id = ? AND name = ?')
      .bind(appId, name)
      .first();
    if (!exists) {
      const countRow = await c.env.DB.prepare(
        'SELECT COUNT(*) AS n FROM app_secrets WHERE app_id = ?',
      )
        .bind(appId)
        .first<{ n: number }>();
      if ((countRow?.n ?? 0) >= MAX_SECRETS_PER_APP) {
        throw new HttpError(
          409,
          `app has reached the free-tier limit of ${MAX_SECRETS_PER_APP} secrets`,
        );
      }
    }

    const sealed = await sealSecret(value, kek);
    await c.env.DB.prepare(
      `INSERT INTO app_secrets (app_id, name, key_ciphertext, dek_wrapped, iv, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(app_id, name) DO UPDATE SET
         key_ciphertext = excluded.key_ciphertext,
         dek_wrapped    = excluded.dek_wrapped,
         iv             = excluded.iv`,
    )
      .bind(appId, name, sealed.keyCiphertext, sealed.dekWrapped, sealed.iv, Date.now())
      .run();

    return c.body(null, 204);
  }),
);

secretsRoutes.delete(
  '/apps/:appId/secrets/:name',
  wrap(async (c) => {
    const appId = c.req.param('appId')!;
    const name = c.req.param('name')!;
    await requireConsoleAppOwner(c, appId);
    const result = await c.env.DB.prepare('DELETE FROM app_secrets WHERE app_id = ? AND name = ?')
      .bind(appId, name)
      .run();
    if (result.meta.changes === 0) throw new HttpError(404, 'secret not found');
    return c.body(null, 204);
  }),
);

// -----------------------------------------------------------------------------
// Allowlist CRUD
// -----------------------------------------------------------------------------

interface AllowlistRow {
  pattern: string;
  inject_kind: string;
  inject_name: string;
  secret_name: string;
  secret_name_2: string | null;
  token_url: string | null;
  methods: string;
  created_at: number;
}

function rowToRule(r: AllowlistRow): AllowlistRule {
  return {
    pattern: r.pattern,
    injectKind: r.inject_kind as AllowlistRule['injectKind'],
    injectName: r.inject_name,
    secretName: r.secret_name,
    secretName2: r.secret_name_2 ?? '',
    tokenUrl: r.token_url ?? '',
    methods: r.methods.split(',').filter(Boolean),
  };
}

secretsRoutes.get(
  '/apps/:appId/allowlist',
  wrap(async (c) => {
    await requireConsoleAppOwner(c, c.req.param('appId')!);
    const result = await c.env.DB.prepare(
      `SELECT pattern, inject_kind, inject_name, secret_name, secret_name_2, token_url, methods, created_at
       FROM app_proxy_allowlist WHERE app_id = ? ORDER BY pattern`,
    )
      .bind(c.req.param('appId')!)
      .all<AllowlistRow>();
    return c.json({
      rules: (result.results ?? []).map((r) => ({
        pattern: r.pattern,
        injectKind: r.inject_kind,
        injectName: r.inject_name,
        secretName: r.secret_name,
        ...(r.secret_name_2 ? { secretName2: r.secret_name_2 } : {}),
        ...(r.token_url ? { tokenUrl: r.token_url } : {}),
        methods: r.methods.split(',').filter(Boolean),
        createdAt: r.created_at,
      })),
    });
  }),
);

interface PutAllowlistBody {
  pattern?: unknown;
  injectKind?: unknown;
  injectName?: unknown;
  secretName?: unknown;
  secretName2?: unknown;
  tokenUrl?: unknown;
  methods?: unknown;
}

secretsRoutes.put(
  '/apps/:appId/allowlist',
  wrap(async (c) => {
    const appId = c.req.param('appId')!;
    await requireConsoleAppOwner(c, appId);
    const body = await c.req.json<PutAllowlistBody>().catch(() => ({}) as PutAllowlistBody);
    const rule = validateRule({
      pattern: String(body.pattern ?? ''),
      injectKind: String(body.injectKind ?? ''),
      injectName: String(body.injectName ?? ''),
      secretName: String(body.secretName ?? ''),
      secretName2: body.secretName2 ? String(body.secretName2) : '',
      tokenUrl: body.tokenUrl ? String(body.tokenUrl) : '',
      methods: Array.isArray(body.methods) ? (body.methods as string[]) : [],
    });

    // Secret(s) must exist before we let an allowlist rule reference them —
    // otherwise the proxy will silently 404 every call. A user_key rule has none.
    const secretExists =
      rule.injectKind === 'user_key' ||
      (await c.env.DB.prepare('SELECT 1 FROM app_secrets WHERE app_id = ? AND name = ?')
        .bind(appId, rule.secretName)
        .first());
    if (!secretExists) {
      throw new HttpError(400, `secret '${rule.secretName}' not found for this app`);
    }
    if (rule.secretName2) {
      const secret2Exists = await c.env.DB.prepare(
        'SELECT 1 FROM app_secrets WHERE app_id = ? AND name = ?',
      )
        .bind(appId, rule.secretName2)
        .first();
      if (!secret2Exists) {
        throw new HttpError(400, `secret '${rule.secretName2}' not found for this app`);
      }
    }

    // Free cap on rule count (only when adding a new pattern).
    const exists = await c.env.DB.prepare(
      'SELECT 1 FROM app_proxy_allowlist WHERE app_id = ? AND pattern = ?',
    )
      .bind(appId, rule.pattern)
      .first();
    if (!exists) {
      const countRow = await c.env.DB.prepare(
        'SELECT COUNT(*) AS n FROM app_proxy_allowlist WHERE app_id = ?',
      )
        .bind(appId)
        .first<{ n: number }>();
      if ((countRow?.n ?? 0) >= MAX_ALLOWLIST_PER_APP) {
        throw new HttpError(
          409,
          `app has reached the free-tier limit of ${MAX_ALLOWLIST_PER_APP} allowlist rules`,
        );
      }
    }

    await c.env.DB.prepare(
      `INSERT INTO app_proxy_allowlist
         (app_id, pattern, inject_kind, inject_name, secret_name, secret_name_2, token_url, methods, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(app_id, pattern) DO UPDATE SET
         inject_kind   = excluded.inject_kind,
         inject_name   = excluded.inject_name,
         secret_name   = excluded.secret_name,
         secret_name_2 = excluded.secret_name_2,
         token_url     = excluded.token_url,
         methods       = excluded.methods`,
    )
      .bind(
        appId,
        rule.pattern,
        rule.injectKind,
        rule.injectName,
        rule.secretName,
        rule.secretName2 || null,
        rule.tokenUrl || null,
        rule.methods.join(','),
        Date.now(),
      )
      .run();

    return c.body(null, 204);
  }),
);

secretsRoutes.delete(
  '/apps/:appId/allowlist',
  wrap(async (c) => {
    const appId = c.req.param('appId')!;
    await requireConsoleAppOwner(c, appId);
    const body = await c.req
      .json<{ pattern?: unknown }>()
      .catch(() => ({}) as { pattern?: unknown });
    const pattern = String(body.pattern ?? '');
    if (!pattern) throw new HttpError(400, 'pattern is required');
    const result = await c.env.DB.prepare(
      'DELETE FROM app_proxy_allowlist WHERE app_id = ? AND pattern = ?',
    )
      .bind(appId, pattern)
      .run();
    if (result.meta.changes === 0) throw new HttpError(404, 'rule not found');
    return c.body(null, 204);
  }),
);

// -----------------------------------------------------------------------------
// The proxy itself
// -----------------------------------------------------------------------------

const PROXY_FORWARD_SKIP_HEADERS = new Set([
  // Strip auth + cookies — they were addressed to *us*, not the upstream,
  // and forwarding them would leak the user's platform session to a
  // third-party API the developer chose. We inject upstream auth via
  // the rule's inject_kind/inject_name.
  'authorization',
  'cookie',
  // Hop-by-hop headers per RFC 7230. The runtime sets these for us.
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  // Cloudflare-injected request headers — leaking client IP / geo to
  // arbitrary upstream APIs is also undesirable.
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'true-client-ip',
  'forwarded',
  'x-fas-request-id',
  'x-fas-attempt-id',
  'x-fas-receipt-state',
]);

const PROXY_RESPONSE_SKIP_HEADERS = new Set([
  'x-fas-request-id',
  'x-fas-attempt-id',
  'x-fas-receipt-state',
  // Set-Cookie from upstream is meaningless to the browser (different origin)
  // and risks leaking upstream session state. Drop it.
  'set-cookie',
  'connection',
  'keep-alive',
  'transfer-encoding',
  // The Workers runtime auto-decompresses gzip/br responses before
  // arrayBuffer() returns. If we passed the original content-encoding header
  // through, the browser would try to decode already-decoded bytes and get
  // garbage. content-length goes too — auto-decompression also changes it.
  'content-encoding',
  'content-length',
]);

secretsRoutes.use('/apps/:appId/proxy/*', proxyReceiptMiddleware);
secretsRoutes.all('/apps/:appId/proxy/:host/*', async (c) => {
  try {
    // Auth: a session delivered to THIS app (or a first-party one) — #495.
    // The app's owner pays the quota, not the caller.
    const appId = c.req.param('appId')!;
    const user = await requireAppUser(c, appId);
    proxyPrincipal(c, user.id);
    proxyStage(c, 'configuration');
    const kek = requireKek(c);
    const host = c.req.param('host')!;
    proxyStage(c, 'path');

    // Reconstruct upstream URL: /v1/apps/:appId/proxy/<host>/<rest...>
    // A path that ends at the host (`…/proxy/<host>?q=1`) is the host root (#746).
    const prefix = `/v1/apps/${appId}/proxy/${host}/`;
    const path = c.req.path === prefix.slice(0, -1) ? prefix : c.req.path;
    if (!path.startsWith(prefix)) {
      return c.json({ error: 'malformed proxy path' }, 400);
    }
    const restPath = path.slice(prefix.length);
    const incomingUrl = new URL(c.req.url);
    const upstreamUrl = `https://${host}/${restPath}${incomingUrl.search}`;

    // Guard against host-injection: a `:host` like `api.x.com@evil.com` (userinfo
    // trick) would pass a prefix-based allowlist rule (`https://api.x.com`) yet
    // resolve to evil.com, exfiltrating the injected secret. Require the parsed
    // host to equal the supplied segment before we look up any rule/key.
    let parsedUpstream: URL;
    try {
      parsedUpstream = new URL(upstreamUrl);
    } catch {
      return c.json({ error: 'invalid upstream host' }, 400);
    }
    if (parsedUpstream.host.toLowerCase() !== host.toLowerCase()) {
      return c.json({ error: 'invalid proxy host' }, 400);
    }
    // Public HTTPS on the default port only: no IP literals, no private or
    // internal names, no ports (#466).
    if (privateUrlReason(upstreamUrl)) {
      return c.json({ error: 'invalid proxy host' }, 400);
    }

    // Look up rules for the app, then pick the best match.
    proxyStage(c, 'allowlist');
    const ruleRows = await c.env.DB.prepare(
      `SELECT pattern, inject_kind, inject_name, secret_name, secret_name_2, token_url, methods, created_at
       FROM app_proxy_allowlist WHERE app_id = ?`,
    )
      .bind(appId)
      .all<AllowlistRow>();
    const rules = (ruleRows.results ?? []).map(rowToRule);
    // Match the normalized URL, the one fetch will request: `%2e%2e` segments in
    // the raw path would pass a path-scoped rule and then resolve outside it (#595).
    const rule = pickRule(rules, parsedUpstream.href, c.req.method);

    // The app must declare every host it calls (#466): no rule, no request.
    if (!rule) {
      proxyFailure(c, 'allowlist_missing');
      return c.json(
        {
          error: `no allowlist match for ${c.req.method} ${upstreamUrl}. The app owner must allow this host with \`fas proxy allow https://${host}/ --secret <NAME> --inject <how>\`, or \`fas proxy allow https://${host}/ --user-key\` for a user key-vault provider (see docs/proxy-and-keys.md).`,
        },
        403,
      );
    }

    let plaintext: string;
    let injectedUrl: string;
    let injectedHeaders: Headers;
    let connected: {
      provider: ConnectedProvider;
      who: { userId: string; provider: string; appId: string };
      tokens: Tokens;
    } | null = null;

    if (rule.injectKind === 'user_key') {
      proxyStage(c, 'grant');
      // AI providers (OpenAI, Anthropic, etc.) where users store their own
      // keys on the platform.
      const provider = HOST_TO_PROVIDER[host.toLowerCase()];
      if (!provider) {
        return c.json({ error: `no key-vault provider for ${host}` }, 403);
      }
      proxyProvider(c, provider);

      // Connected providers already carry explicit consent bound to this user
      // and app (#942); load that grant below. Pasted keys require first-party,
      // owner or explicit per-user/provider/app permission (#504).
      const connectedProvider = CONNECTED_PROVIDERS[provider];
      // With no key at all, the fix is to add one, not to allow the app (#981).
      if (
        !connectedProvider &&
        !(await c.env.DB.prepare('SELECT 1 FROM user_api_keys WHERE user_id = ? AND provider = ?')
          .bind(user.id, provider)
          .first())
      ) {
        return noKey(c, provider, appId);
      }
      if (!connectedProvider && user.aud !== CONSOLE_AUD) {
        const owner = await c.env.DB.prepare(
          `SELECT owner_id FROM apps WHERE id = ? AND ${FAS_APP_ROWS}`,
        )
          .bind(appId)
          .first<{ owner_id: string | null }>();
        if (
          !owner ||
          !(
            await keyPermission(c.env.DB, user.id, provider, {
              id: appId,
              owner_id: owner.owner_id,
            })
          ).granted
        ) {
          proxyFailure(c, 'no_grant');
          return c.json(
            {
              error: 'no_grant',
              provider,
              message: `This app is not allowed to use your ${provider} key.`,
            },
            403,
          );
        }
      }

      // A connected provider forwards only the paths its contract allows (#942).
      proxyStage(c, 'path');
      if (connectedProvider && !connectedProvider.allows(c.req.method, parsedUpstream.pathname)) {
        proxyFailure(c, 'path_not_allowed');
        return c.json(
          {
            error: 'path_not_allowed',
            provider,
            message: `${connectedProvider.name} does not allow ${c.req.method} ${parsedUpstream.pathname} through the proxy.`,
          },
          403,
        );
      }
      proxyStage(c, 'grant');

      // Rate-limit user-key proxy calls (1k/day per user, across all apps)
      const userId = (user as CurrentUser).id;
      proxyStage(c, 'quota');
      const userUsage = await checkAndBump(d1UsageStore(c.env.DB), {
        appId: `userkey:${userId}`,
        dailyLimit: DAILY_USER_KEY_REQUESTS,
        nowMs: Date.now(),
      });
      if (!userUsage.allowed) {
        proxyFailure(c, 'user_key_quota');
        return c.json(
          { error: `daily key usage limit reached (${DAILY_USER_KEY_REQUESTS} requests/day)` },
          429,
        );
      }

      let userKey: string | null;
      proxyStage(c, 'grant');
      if (connectedProvider) {
        // The OAuth grant for this user and app: refresh an expired access token first.
        const who = { userId, provider, appId };
        let tokens = await loadGrant(c.env.DB, kek, who);
        if (tokens && tokens.expiresAt - TOKEN_EXPIRY_SKEW_MS < Date.now()) {
          proxyRefresh(c);
          try {
            tokens = await refreshGrant(c.env, kek, connectedProvider, who, tokens);
          } catch (err) {
            return connectFailure(c, err, provider);
          }
        }
        if (tokens) connected = { provider: connectedProvider, who, tokens };
        userKey = tokens?.access ?? null;
      } else {
        userKey = await resolveUserKey(c.env.DB, userId, provider, kek);
      }
      if (!userKey) {
        if (connectedProvider) {
          proxyFailure(c, 'not_connected');
          return c.json(
            {
              error: 'not_connected',
              provider,
              message: `Connect your ${connectedProvider.name} account to use it in this app.`,
            },
            403,
          );
        }
        return noKey(c, provider, appId);
      }
      plaintext = userKey;

      const forwardHeaders = new Headers();
      for (const [k, v] of c.req.raw.headers.entries()) {
        if (!PROXY_FORWARD_SKIP_HEADERS.has(k.toLowerCase())) {
          forwardHeaders.set(k, v);
        }
      }
      forwardHeaders.set(...userKeyHeader(provider, plaintext));
      // The provider ties the grant to one app: set it here, over anything the app sent.
      if (connected) {
        forwardHeaders.set(APP_HEADER, appId);
        if (connected.provider.diagnosticHeaders)
          for (const [key, value] of Object.entries(proxyDiagnosticHeaders(c)))
            forwardHeaders.set(key, value);
      }
      // A server-to-server call with the key injected here. A forwarded Origin
      // makes Anthropic treat it as a direct browser call and answer 401 (#911).
      forwardHeaders.delete('origin');
      forwardHeaders.delete('referer');
      // Anthropic rejects a request without a version, and CORS keeps the browser from sending one (#897).
      if (provider === 'anthropic' && !forwardHeaders.has('anthropic-version')) {
        forwardHeaders.set('anthropic-version', ANTHROPIC_VERSION);
      }
      injectedUrl = upstreamUrl;
      injectedHeaders = forwardHeaders;
    } else {
      proxyProvider(c, 'app_secret');
      proxyStage(c, 'quota');
      const perUser = await checkAndBump(d1UsageStore(c.env.DB), {
        appId: `proxyuser:${user.id}`,
        dailyLimit: DAILY_PROXY_REQUESTS_PER_USER,
        nowMs: Date.now(),
      });
      if (!perUser.allowed) {
        proxyFailure(c, 'user_proxy_quota');
        return c.json(
          { error: `daily proxy limit reached (${DAILY_PROXY_REQUESTS_PER_USER} requests/day)` },
          429,
        );
      }

      // Daily cap (only for app-level secrets, not user keys).
      const usage = await checkAndBump(d1UsageStore(c.env.DB), {
        appId,
        dailyLimit: DAILY_PROXY_REQUESTS,
        nowMs: Date.now(),
      });
      if (!usage.allowed) {
        proxyFailure(c, 'app_proxy_quota');
        return c.json(
          { error: `app daily quota exceeded (${DAILY_PROXY_REQUESTS} requests/day)` },
          429,
        );
      }

      // Look up + decrypt the app secret.
      proxyStage(c, 'secret');
      const secretRow = await c.env.DB.prepare(
        `SELECT key_ciphertext, dek_wrapped, iv FROM app_secrets
         WHERE app_id = ? AND name = ?`,
      )
        .bind(appId, rule.secretName)
        .first<{ key_ciphertext: unknown; dek_wrapped: unknown; iv: unknown }>();
      if (!secretRow) {
        return c.json({ error: `secret '${rule.secretName}' not found` }, 500);
      }
      const sealed: SealedSecret = {
        keyCiphertext: toUint8(secretRow.key_ciphertext),
        dekWrapped: toUint8(secretRow.dek_wrapped),
        iv: toUint8(secretRow.iv),
      };
      plaintext = await openSecret(sealed, kek);

      // Build forward request: filter inbound headers, then inject secret.
      const forwardHeaders = new Headers();
      for (const [k, v] of c.req.raw.headers.entries()) {
        if (!PROXY_FORWARD_SKIP_HEADERS.has(k.toLowerCase())) {
          forwardHeaders.set(k, v);
        }
      }

      if (rule.injectKind === 'oauth2_cc') {
        proxyRefresh(c);
        // OAuth2 client_credentials: plaintext is client_id, decrypt secret2 for client_secret
        const secret2Row = await c.env.DB.prepare(
          `SELECT key_ciphertext, dek_wrapped, iv FROM app_secrets
           WHERE app_id = ? AND name = ?`,
        )
          .bind(appId, rule.secretName2)
          .first<{ key_ciphertext: unknown; dek_wrapped: unknown; iv: unknown }>();
        if (!secret2Row) {
          return c.json({ error: `secret '${rule.secretName2}' not found` }, 500);
        }
        const clientSecret = await openSecret(
          {
            keyCiphertext: toUint8(secret2Row.key_ciphertext),
            dekWrapped: toUint8(secret2Row.dek_wrapped),
            iv: toUint8(secret2Row.iv),
          },
          kek,
        );

        // Get cached or fresh OAuth2 bearer token
        const cacheKey = `${appId}:${rule.secretName}`;
        const bearerToken = await getOAuth2Token({
          cacheKey,
          tokenUrl: rule.tokenUrl,
          clientId: plaintext,
          clientSecret,
        });
        forwardHeaders.set('Authorization', `Bearer ${bearerToken}`);
        injectedUrl = upstreamUrl;
        injectedHeaders = forwardHeaders;
      } else {
        const injected = injectSecret(rule, upstreamUrl, forwardHeaders, plaintext);
        injectedUrl = injected.url;
        injectedHeaders = injected.headers;
      }
    }

    // Body: cap at 100 KB. Pull into memory once so we can both measure
    // and forward without re-streaming a hostile body.
    let forwardBody: BodyInit | null = null;
    proxyStage(c, 'request_size');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const buf = await c.req.arrayBuffer();
      if (buf.byteLength > MAX_REQUEST_BODY_BYTES) {
        proxyFailure(c, 'request_too_large');
        return c.json(
          { error: `request body too large (max ${MAX_REQUEST_BODY_BYTES} bytes)` },
          413,
        );
      }
      forwardBody = buf;
    }

    // Never follow a redirect (#562): its target is not checked against the
    // allowlist or privateUrlReason, and fetch would re-send injected headers
    // to it. The 3xx goes back to the app as is.
    const send = () =>
      fetch(injectedUrl, {
        method: c.req.method,
        headers: injectedHeaders,
        body: forwardBody,
        redirect: 'manual',
      });
    proxyStage(c, 'upstream');
    let upstreamRes = await send();
    proxyUpstream(c, upstreamRes.status);
    // An expired connected-provider token reads as 401: refresh once and retry (#942).
    if (connected && upstreamRes.status === 401) {
      proxyRefresh(c);
      await upstreamRes.body?.cancel();
      try {
        const fresh = await refreshGrant(
          c.env,
          kek,
          connected.provider,
          connected.who,
          connected.tokens,
        );
        injectedHeaders.set(...userKeyHeader(connected.who.provider, fresh.access));
      } catch (err) {
        return connectFailure(c, err, connected.who.provider);
      }
      proxyStage(c, 'upstream');
      upstreamRes = await send();
      proxyUpstream(c, upstreamRes.status);
    }

    // Cap response size by reading bytes ourselves; a streaming passthrough
    // would let a hostile upstream chew our CPU minutes.
    const respBuf = await upstreamRes.arrayBuffer();
    if (respBuf.byteLength > MAX_RESPONSE_BODY_BYTES) {
      proxyStage(c, 'response_size');
      proxyFailure(c, 'response_too_large');
      return c.json({ error: 'upstream response too large' }, 502);
    }

    // Update last_used_at probabilistically (1 in 10) to save D1 writes.
    if (rule.injectKind !== 'user_key' && Math.random() < 0.1) {
      const update = c.env.DB.prepare(
        'UPDATE app_secrets SET last_used_at = ? WHERE app_id = ? AND name = ?',
      )
        .bind(Date.now(), appId, rule.secretName)
        .run();
      try {
        c.executionCtx.waitUntil(update);
      } catch {
        update.catch(() => {});
      }
    }

    const respHeaders = new Headers();
    for (const [k, v] of upstreamRes.headers.entries()) {
      if (!PROXY_RESPONSE_SKIP_HEADERS.has(k.toLowerCase())) {
        // append, not set: preserves multi-value headers like Vary and Link.
        // entries() yields one entry per occurrence, so set() would only keep
        // the last.
        respHeaders.append(k, v);
      }
    }
    return new Response(respBuf, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: respHeaders,
    });
  } catch (err) {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 401);
    if (err instanceof AllowlistError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

/** The caller has no pasted key for this provider: point them at adding one. */
function noKey(c: Ctx, provider: string, appId: string): Response {
  proxyFailure(c, 'no_key');
  return c.json(
    {
      error: `no_key`,
      provider,
      message: `You need to configure your ${provider} API key. Visit the platform key management page.`,
      manage_url: `/v1/keys?provider=${provider}&app=${appId}`,
    },
    403,
  );
}

/** A connected-provider token failure, as a JSON error the app can act on. Never carries a token. */
function connectFailure(c: Ctx, err: unknown, provider: string): Response {
  if (!(err instanceof ConnectError)) throw err;
  const code = [
    'grant_revoked',
    'not_configured',
    'temporarily_unavailable',
    'invalid_client',
  ].includes(err.code)
    ? err.code
    : 'refresh_failed';
  proxyFailure(c, code);
  const status = err.status === 403 || err.status === 503 ? err.status : 502;
  return c.json({ error: err.code, provider }, status);
}

function toUint8(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  return new Uint8Array(0);
}
