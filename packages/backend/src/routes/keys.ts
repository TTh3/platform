/**
 * User API Key Vault — encrypted per-user API keys for third-party services.
 *
 * Keys are managed on a platform-hosted page (GET /v1/keys), not inside
 * individual apps. Apps redirect users there via fas.keys.manage().
 *
 * API routes:
 *   GET    /v1/keys              → HTML key management page (or JSON list if Accept: application/json)
 *   GET    /v1/keys/providers    → list of supported providers
 *   GET    /v1/keys/status       → which providers the user has keys for
 *   PUT    /v1/keys/:provider    → store (or update) an encrypted key
 *   DELETE /v1/keys/:provider    → delete a stored key
 */

import { Hono } from 'hono';
import { isReservedAppId } from '../lib/apps.js';
import { requireAppUser, requireConsoleUser, requireUser } from '../lib/auth.js';
import {
  authorizeUrl,
  CONNECTED_PROVIDERS,
  deleteGrant,
  exchangeCode,
  loadGrant,
  pkcePair,
  revokeToken,
  saveGrant,
} from '../lib/connected-provider.js';
import { openSecret, sealSecret } from '../lib/encryption.js';
import { actingAdmin, isInternalCall, isServiceBindingCall } from '../lib/internal.js';
import { isAllowedReturnTo, sessionAudience } from '../lib/origins.js';
import { b64urlBytes, CONSOLE_AUD, isAppAudience } from '../lib/session.js';
import { keyApp, keyPermission, rawKeyProvider } from '../lib/user-key-grants.js';
import type { Env } from '../types.js';
import { registerUserKeyGrants } from './keys-grants.js';
import { renderKeysPage } from './keys-page.js';

type AppEnv = { Bindings: Env };

export const keysRoutes = new Hono<AppEnv>();
registerUserKeyGrants(keysRoutes);

const USER_ID_RE = /^[a-z][a-z0-9:_-]{1,127}$/i;
const AGENT_PROVIDER_TO_VAULT: Record<string, string> = {
  anthropic: 'anthropic',
  openai: 'openai',
  google: 'google-ai',
  openrouter: 'openrouter',
};
const VAULT_PROVIDER_TO_AGENT: Record<string, string> = {
  anthropic: 'anthropic',
  openai: 'openai',
  'google-ai': 'google',
  openrouter: 'openrouter',
};
const COMP_PROVIDERS = new Set(['anthropic', 'openai', 'google']);
const DEFAULT_COMP_MODELS: Record<string, string> = {
  anthropic: 'claude-sonnet-4-6',
  openai: 'gpt-4o',
  google: 'gemini-2.5-flash',
};
const COMP_SCHEMA = `CREATE TABLE IF NOT EXISTS complimentary_grants (
  user_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  expires_at TEXT,
  last_used_at INTEGER
)`;
let compSchemaReady = false;

async function ensureCompSchema(db: D1Database): Promise<void> {
  if (compSchemaReady) return;
  await db.prepare(COMP_SCHEMA).run();
  compSchemaReady = true;
}

function compKeyFor(env: Env, provider: string): string | null {
  const key =
    provider === 'anthropic'
      ? env.COMP_KEY_ANTHROPIC
      : provider === 'openai'
        ? env.COMP_KEY_OPENAI
        : provider === 'google'
          ? env.COMP_KEY_GOOGLE
          : null;
  return key?.trim() || null;
}

function rowToGrant(row: Record<string, unknown>) {
  return {
    userId: String(row.user_id),
    provider: String(row.provider),
    model: String(row.model),
    grantedBy: String(row.granted_by),
    note: row.note ? String(row.note) : null,
    createdAt: Number(row.created_at) || 0,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    lastUsedAt: row.last_used_at ? Number(row.last_used_at) : null,
  };
}

async function listCompGrants(env: Env) {
  await ensureCompSchema(env.DB);
  const rows = await env.DB.prepare(
    `SELECT user_id, provider, model, granted_by, note, created_at, expires_at, last_used_at
     FROM complimentary_grants
     ORDER BY created_at DESC`,
  ).all<Record<string, unknown>>();
  const usage = await grantUsageByUser(env);
  return rows.results.map((row) => {
    const grant = rowToGrant(row);
    return {
      ...grant,
      usage: usage.get(grant.userId) ?? { sessions: 0, inputTokens: 0, outputTokens: 0 },
    };
  });
}

/**
 * Approximate tokens each grant has funded (#16): totals of the user's VibeCode
 * sessions whose latest turn ran on the grant. Summed from agent_sessions
 * rather than counted separately, so a re-synced session is never double
 * counted. A failure just leaves the totals out.
 */
async function grantUsageByUser(env: Env) {
  const usage = new Map<string, { sessions: number; inputTokens: number; outputTokens: number }>();
  const rows = await env.DB.prepare(
    `SELECT user_id, COUNT(*) AS sessions, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
     FROM agent_sessions
     WHERE ai_source = 'grant'
     GROUP BY user_id`,
  )
    .all<{
      user_id: string;
      sessions: number;
      input_tokens: number | null;
      output_tokens: number | null;
    }>()
    .catch(() => ({ results: [] }));
  for (const r of rows.results) {
    usage.set(r.user_id, {
      sessions: r.sessions,
      inputTokens: r.input_tokens ?? 0,
      outputTokens: r.output_tokens ?? 0,
    });
  }
  return usage;
}

async function getActiveCompGrant(env: Env, userId: string) {
  await ensureCompSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT user_id, provider, model, granted_by, note, created_at, expires_at, last_used_at
     FROM complimentary_grants
     WHERE user_id = ?`,
  )
    .bind(userId)
    .first<Record<string, unknown>>();
  if (!row) return null;
  const grant = rowToGrant(row);
  if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now()) {
    await env.DB.prepare('DELETE FROM complimentary_grants WHERE user_id = ?')
      .bind(userId)
      .run()
      .catch(() => {});
    return null;
  }
  return grant;
}

// ── Providers list (public, no auth) ──────────────────────────────────

keysRoutes.get('/keys/providers', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT id, name, docs_url, key_prefix FROM key_providers ORDER BY name',
  ).all<{ id: string; name: string; docs_url: string | null; key_prefix: string | null }>();
  return c.json({ providers: rows.results });
});

// ── Internal admin key provisioning ───────────────────────────────────

keysRoutes.get('/internal/keys/providers', async (c) => {
  if (!isInternalCall(c)) return c.json({ error: 'forbidden' }, 403);
  const rows = await c.env.DB.prepare(
    'SELECT id, name, docs_url, key_prefix FROM key_providers ORDER BY name',
  ).all<{ id: string; name: string; docs_url: string | null; key_prefix: string | null }>();
  return c.json({ providers: rows.results });
});

keysRoutes.get('/internal/keys/users', async (c) => {
  if (!isInternalCall(c)) return c.json({ error: 'forbidden' }, 403);
  return c.json({ users: await listGrantUsers(c.env) });
});

/**
 * Users with their vault keys and grant, for the admin worker's AI Keys page. Keys carry
 * `provisionedBy` (null = the user's own) but never a key value (#16).
 */
async function listGrantUsers(env: Env) {
  const grants = await listCompGrants(env);
  const grantsByUser = new Map(grants.map((grant) => [grant.userId, grant]));
  const [usersRes, keysRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, github_login, display_name, avatar_url, created_at
       FROM users
       ORDER BY created_at DESC
       LIMIT 1000`,
    ).all<{
      id: string;
      github_login: string;
      display_name: string | null;
      avatar_url: string | null;
      created_at: number | null;
    }>(),
    env.DB.prepare(
      `SELECT user_id, provider, label, created_at, last_used_at, provisioned_by
       FROM user_api_keys
       ORDER BY provider`,
    )
      .all<{
        user_id: string;
        provider: string;
        label: string | null;
        created_at: number;
        last_used_at: number | null;
        provisioned_by: string | null;
      }>()
      .catch(() => ({ results: [] })),
  ]);

  const keysByUser = new Map<
    string,
    Array<{
      provider: string;
      label: string | null;
      createdAt: number;
      lastUsedAt: number | null;
      provisionedBy: string | null;
    }>
  >();
  for (const key of keysRes.results) {
    const keys = keysByUser.get(key.user_id) ?? [];
    keys.push({
      provider: key.provider,
      label: key.label,
      createdAt: key.created_at,
      lastUsedAt: key.last_used_at,
      provisionedBy: key.provisioned_by ?? null,
    });
    keysByUser.set(key.user_id, keys);
  }

  return usersRes.results.map((user) => ({
    id: user.id,
    githubLogin: user.github_login,
    displayName: user.display_name,
    avatarUrl: user.avatar_url,
    createdAt: user.created_at,
    keys: keysByUser.get(user.id) ?? [],
    grant: grantsByUser.get(user.id) ?? null,
  }));
}

keysRoutes.get('/internal/keys/grants', async (c) => {
  if (!isInternalCall(c)) return c.json({ error: 'forbidden' }, 403);
  const funded = [...COMP_PROVIDERS].filter((provider) => !!compKeyFor(c.env, provider));
  const grants = await listCompGrants(c.env);
  return c.json({ grants, funded });
});

// Grant upsert/revoke for the internal routes. The admin worker
// (admin.freeappstore.online, AI Keys) is the one grant/key admin surface; it
// reaches these over the service binding (#528).
type GrantResult = { status: 200 | 400 | 404; body: Record<string, unknown> };
type GrantInput = {
  userId?: string;
  provider?: string;
  model?: string;
  note?: string;
  expiresAt?: string | null;
};

async function applyGrant(env: Env, raw: GrantInput, grantedBy: string): Promise<GrantResult> {
  const userId = String(raw.userId ?? '').trim();
  const provider = String(raw.provider ?? '')
    .trim()
    .toLowerCase();
  const model = String(raw.model ?? DEFAULT_COMP_MODELS[provider] ?? '').trim();
  const note = raw.note ? String(raw.note).trim().slice(0, 200) : null;
  const expiresAt = raw.expiresAt ? String(raw.expiresAt).trim() : null;

  if (!USER_ID_RE.test(userId))
    return { status: 400, body: { ok: false, error: 'valid userId is required' } };
  if (!COMP_PROVIDERS.has(provider))
    return { status: 400, body: { ok: false, error: `unknown grant provider: ${provider}` } };
  if (!model || model.length > 128)
    return { status: 400, body: { ok: false, error: 'valid model is required' } };
  if (expiresAt && Number.isNaN(Date.parse(expiresAt)))
    return { status: 400, body: { ok: false, error: 'expiresAt must be an ISO date' } };

  const funded = !!compKeyFor(env, provider);
  const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string }>();
  if (!user) return { status: 404, body: { ok: false, error: 'user not found' } };

  await ensureCompSchema(env.DB);
  await env.DB.prepare(
    `INSERT INTO complimentary_grants (user_id, provider, model, granted_by, note, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       provider = excluded.provider,
       model = excluded.model,
       granted_by = excluded.granted_by,
       note = excluded.note,
       expires_at = excluded.expires_at`,
  )
    .bind(userId, provider, model, grantedBy, note, Date.now(), expiresAt)
    .run();
  return { status: 200, body: { ok: true, userId, provider, model, expiresAt, funded } };
}

async function revokeGrant(env: Env, rawUserId: string): Promise<GrantResult> {
  const userId = String(rawUserId ?? '').trim();
  if (!USER_ID_RE.test(userId))
    return { status: 400, body: { ok: false, error: 'valid userId is required' } };
  await ensureCompSchema(env.DB);
  const result = await env.DB.prepare('DELETE FROM complimentary_grants WHERE user_id = ?')
    .bind(userId)
    .run();
  return { status: 200, body: { ok: true, removed: (result.meta?.changes ?? 0) > 0 } };
}

keysRoutes.post('/internal/keys/grants', async (c) => {
  if (!isInternalCall(c)) return c.json({ error: 'forbidden' }, 403);
  const body = await c.req.json<GrantInput & { grantedBy?: string }>().catch(() => null);
  const grantedBy =
    actingAdmin(c) ?? (body?.grantedBy ? String(body.grantedBy).trim().slice(0, 120) : 'admin');
  const r = await applyGrant(c.env, body ?? {}, grantedBy);
  return c.json(r.body, r.status);
});

keysRoutes.post('/internal/keys/grants/delete', async (c) => {
  if (!isInternalCall(c)) return c.json({ error: 'forbidden' }, 403);
  const body = await c.req.json<{ userId?: string }>().catch(() => null);
  const r = await revokeGrant(c.env, String(body?.userId ?? ''));
  return c.json(r.body, r.status);
});

keysRoutes.post('/internal/keys/userkey', async (c) => {
  if (!isInternalCall(c)) return c.json({ error: 'forbidden' }, 403);
  if (!c.env.APP_SECRET_KEK) {
    return c.json({ ok: false, error: 'Key vault not configured (APP_SECRET_KEK missing).' }, 503);
  }

  const body = await c.req
    .json<{ userId?: string; provider?: string; key?: string; label?: string }>()
    .catch(() => null);
  const userId = String(body?.userId ?? '').trim();
  const provider = String(body?.provider ?? '')
    .trim()
    .toLowerCase();
  const key = String(body?.key ?? '').trim();
  const label = body?.label ? String(body.label).trim().slice(0, 80) : null;

  if (!USER_ID_RE.test(userId))
    return c.json({ ok: false, error: 'valid userId is required' }, 400);
  if (!key || key.length > 500)
    return c.json({ ok: false, error: 'Invalid key value (max 500 chars).' }, 400);

  const user = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string }>();
  if (!user) return c.json({ ok: false, error: 'user not found' }, 404);

  const prov = await c.env.DB.prepare('SELECT id, key_prefix FROM key_providers WHERE id = ?')
    .bind(provider)
    .first<{ id: string; key_prefix: string | null }>();
  if (!prov) return c.json({ ok: false, error: `Unknown provider: ${provider}` }, 400);
  if (prov.key_prefix && !key.startsWith(prov.key_prefix)) {
    return c.json(
      {
        ok: false,
        error: `Key should start with "${prov.key_prefix}". Check you copied the full key.`,
      },
      400,
    );
  }

  const sealed = await sealSecret(key, c.env.APP_SECRET_KEK);
  await c.env.DB.prepare(
    `INSERT INTO user_api_keys (user_id, provider, label, key_ciphertext, dek_wrapped, iv, created_at, provisioned_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, provider) DO UPDATE SET
       label = excluded.label,
       key_ciphertext = excluded.key_ciphertext,
       dek_wrapped = excluded.dek_wrapped,
       iv = excluded.iv,
       created_at = excluded.created_at,
       provisioned_by = excluded.provisioned_by`,
  )
    .bind(
      userId,
      provider,
      label,
      sealed.keyCiphertext,
      sealed.dekWrapped,
      sealed.iv,
      Date.now(),
      actingAdmin(c) ?? 'admin-worker',
    )
    .run();

  return c.json({ ok: true, userId, provider });
});

keysRoutes.post('/internal/keys/userkey/delete', async (c) => {
  if (!isInternalCall(c)) return c.json({ error: 'forbidden' }, 403);
  const body = await c.req.json<{ userId?: string; provider?: string }>().catch(() => null);
  const userId = String(body?.userId ?? '').trim();
  const provider = String(body?.provider ?? '')
    .trim()
    .toLowerCase();
  if (!USER_ID_RE.test(userId) || !provider) {
    return c.json({ ok: false, error: 'userId and provider are required' }, 400);
  }

  const result = await c.env.DB.prepare(
    'DELETE FROM user_api_keys WHERE user_id = ? AND provider = ?',
  )
    .bind(userId, provider)
    .run();
  return c.json({ ok: true, removed: (result.meta?.changes ?? 0) > 0 });
});

// ── Key status (which providers user has keys for) ────────────────────

keysRoutes.get('/keys/status', async (c) => {
  const user = await requireUser(c);
  const rows = await c.env.DB.prepare(
    'SELECT provider, label, created_at, last_used_at FROM user_api_keys WHERE user_id = ?',
  )
    .bind(user.id)
    .all<{
      provider: string;
      label: string | null;
      created_at: number;
      last_used_at: number | null;
    }>();
  // A connected provider shows as set up when this app holds a grant (#942).
  let grantApp = isAppAudience(user.aud)
    ? user.aud
    : user.aud === CONSOLE_AUD
      ? (c.req.query('app') ?? '')
      : '';
  // Reserved first-party ids name global key management, not a third-party consent target.
  if (
    user.aud === CONSOLE_AUD &&
    isReservedAppId(grantApp) &&
    sessionAudience(grantApp) === CONSOLE_AUD
  )
    grantApp = '';
  const grants = grantApp
    ? await c.env.DB.prepare(
        'SELECT provider, created_at FROM app_oauth_grants WHERE user_id = ? AND app_id = ?',
      )
        .bind(user.id, grantApp)
        .all<{ provider: string; created_at: number }>()
    : { results: [] };
  const context = grantApp ? await keyApp(c.env.DB, grantApp) : null;
  const raw = await Promise.all(
    rows.results.map(async (r) => ({
      ...r,
      ...(context
        ? await keyPermission(c.env.DB, user.id, r.provider, context)
        : {
            granted: user.aud === CONSOLE_AUD,
            grantSource: user.aud === CONSOLE_AUD ? 'console' : 'none',
          }),
    })),
  );
  // App credentials learn only their own provider/access state, never labels or timestamps.
  if (isAppAudience(user.aud))
    return c.json({
      keys: [
        ...raw.map((r) => ({ provider: r.provider, granted: r.granted })),
        ...grants.results.map((r) => ({ provider: r.provider, granted: true })),
      ],
    });
  return c.json({
    ...(context ? { app: { id: context.id } } : {}),
    keys: [
      ...raw.map((r) => ({
        provider: r.provider,
        label: r.label,
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
        granted: r.granted,
        grantSource: r.grantSource,
        consentEligible: rawKeyProvider(r.provider),
      })),
      ...grants.results.map((r) => ({
        provider: r.provider,
        label: null,
        createdAt: r.created_at,
        lastUsedAt: null,
        granted: true,
        grantSource: 'oauth',
      })),
    ],
  });
});

// ── Usage (daily proxy calls via user keys) ──────────────────────────

keysRoutes.get('/keys/usage', async (c) => {
  const user = await requireConsoleUser(c);
  const today = new Date().toISOString().slice(0, 10);
  const row = await c.env.DB.prepare(
    'SELECT count FROM app_proxy_usage WHERE app_id = ? AND day = ?',
  )
    .bind(`userkey:${user.id}`, today)
    .first<{ count: number }>();
  return c.json({ used: row?.count ?? 0, limit: 1000, day: today });
});

// ── Connected providers (OAuth, per user + app; #942) ─────────────────

const CONNECT_STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Start a connect. The app calls this with its session (a bare navigation
 * cannot carry one), so it answers `{ url }` and the SDK sends the browser there.
 */
keysRoutes.get('/keys/:provider/connect', async (c) => {
  const provider = CONNECTED_PROVIDERS[c.req.param('provider')];
  if (!provider) return c.json({ error: 'unknown_provider' }, 404);
  const appId = c.req.query('app') ?? '';
  const user = await requireAppUser(c, appId);
  const returnTo = c.req.query('return') ?? '';
  if (!isAllowedReturnTo(returnTo, appId)) return c.json({ error: 'invalid_return' }, 400);
  if (!c.env.FAS_OAUTH_CLIENT_SECRET?.trim() || !c.env.APP_SECRET_KEK) {
    return c.json(
      { error: 'not_configured', message: `${provider.name} connections are not configured yet.` },
      503,
    );
  }
  const { verifier, challenge } = await pkcePair();
  const state = b64urlBytes(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await c.env.DB.prepare('DELETE FROM oauth_connect_states WHERE expires_at < ?').bind(now).run();
  await c.env.DB.prepare(
    'INSERT INTO oauth_connect_states (state, user_id, provider, app_id, verifier, return_to, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(state, user.id, provider.id, appId, verifier, returnTo, now + CONNECT_STATE_TTL_MS)
    .run();
  return c.json({ url: authorizeUrl(provider, { state, challenge, appId }) });
});

/** The provider sends the browser back here with a code; the state row says whose it is. */
keysRoutes.get('/keys/:provider/callback', async (c) => {
  const provider = CONNECTED_PROVIDERS[c.req.param('provider')];
  if (!provider) return c.json({ error: 'unknown_provider' }, 404);
  const state = c.req.query('state') ?? '';
  const row = state
    ? await c.env.DB.prepare(
        'SELECT user_id, app_id, verifier, return_to, expires_at FROM oauth_connect_states WHERE state = ? AND provider = ?',
      )
        .bind(state, provider.id)
        .first<{
          user_id: string;
          app_id: string;
          verifier: string;
          return_to: string;
          expires_at: number;
        }>()
    : null;
  if (!row) return c.json({ error: 'invalid_state' }, 400);
  // Single use, whatever happens next.
  await c.env.DB.prepare('DELETE FROM oauth_connect_states WHERE state = ?').bind(state).run();
  if (row.expires_at < Date.now()) return c.json({ error: 'invalid_state' }, 400);

  const back = (result: string) => {
    const url = new URL(row.return_to);
    url.searchParams.set('fas_connect', provider.id);
    url.searchParams.set('fas_connect_result', result);
    return c.redirect(url.toString(), 302);
  };
  const code = c.req.query('code');
  if (c.req.query('error') || !code) return back('denied');
  const kek = c.env.APP_SECRET_KEK;
  if (!kek) return back('error');
  try {
    const tokens = await exchangeCode(c.env, provider, code, row.verifier);
    await saveGrant(
      c.env.DB,
      kek,
      { userId: row.user_id, provider: provider.id, appId: row.app_id },
      tokens,
    );
  } catch {
    return back('error');
  }
  return back('connected');
});

/** Disconnect: revoke at the provider, then delete the grant here whatever it said. */
keysRoutes.delete('/keys/:provider/connect', async (c) => {
  const provider = CONNECTED_PROVIDERS[c.req.param('provider')];
  if (!provider) return c.json({ error: 'unknown_provider' }, 404);
  const appId = c.req.query('app') ?? '';
  const user = await requireAppUser(c, appId);
  const who = { userId: user.id, provider: provider.id, appId };
  let revoked = false;
  if (c.env.APP_SECRET_KEK) {
    const tokens = await loadGrant(c.env.DB, c.env.APP_SECRET_KEK, who).catch(() => null);
    if (tokens) revoked = await revokeToken(c.env, provider, tokens.refresh);
  }
  const removed = await deleteGrant(c.env.DB, who);
  return c.json({ ok: true, removed, revoked });
});

// ── Store / update a key ──────────────────────────────────────────────

keysRoutes.put('/keys/:provider', async (c) => {
  const user = await requireConsoleUser(c);
  if (!c.env.APP_SECRET_KEK) {
    return c.json({ ok: false, error: 'Key vault not configured (APP_SECRET_KEK missing).' }, 503);
  }

  const provider = c.req.param('provider');
  const body = await c.req.json<{ value: string; label?: string } | null>().catch(() => null);
  if (!body?.value || typeof body.value !== 'string' || body.value.length > 500) {
    return c.json({ ok: false, error: 'Invalid key value (max 500 chars).' }, 400);
  }
  // A string of at most 80 chars, as the internal route stores (#771).
  if (body.label != null && (typeof body.label !== 'string' || body.label.length > 80)) {
    return c.json({ ok: false, error: 'Invalid label (max 80 chars).' }, 400);
  }

  // Validate provider exists
  const prov = await c.env.DB.prepare('SELECT id, key_prefix FROM key_providers WHERE id = ?')
    .bind(provider)
    .first<{ id: string; key_prefix: string | null }>();
  if (!prov) {
    return c.json({ ok: false, error: `Unknown provider: ${provider}` }, 400);
  }

  // Optional prefix validation
  if (prov.key_prefix && !body.value.startsWith(prov.key_prefix)) {
    return c.json(
      {
        ok: false,
        error: `Key should start with "${prov.key_prefix}". Check you copied the full key.`,
      },
      400,
    );
  }

  const sealed = await sealSecret(body.value, c.env.APP_SECRET_KEK);
  await c.env.DB.prepare(
    `INSERT INTO user_api_keys (user_id, provider, label, key_ciphertext, dek_wrapped, iv, created_at, provisioned_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, provider) DO UPDATE SET
       label = excluded.label,
       key_ciphertext = excluded.key_ciphertext,
       dek_wrapped = excluded.dek_wrapped,
       iv = excluded.iv,
       created_at = excluded.created_at,
       provisioned_by = excluded.provisioned_by`,
  )
    .bind(
      user.id,
      provider,
      body.label ?? null,
      sealed.keyCiphertext,
      sealed.dekWrapped,
      sealed.iv,
      Date.now(),
      null, // the user's own key, even if it replaces one an admin provisioned
    )
    .run();

  return c.json({ ok: true });
});

// ── Delete a key ──────────────────────────────────────────────────────

keysRoutes.delete('/keys/:provider', async (c) => {
  const user = await requireConsoleUser(c);

  const provider = c.req.param('provider');
  const result = await c.env.DB.prepare(
    'DELETE FROM user_api_keys WHERE user_id = ? AND provider = ?',
  )
    .bind(user.id, provider)
    .run();

  return c.json({ ok: true, removed: (result.meta?.changes ?? 0) > 0 });
});

// ── Internal key resolve (for agent service binding) ──────────────────
// Called by the agent worker via service binding. Not public-facing.
// The agent sends the user's session token + provider, we decrypt and return.

keysRoutes.get('/keys/resolve/:provider', async (c) => {
  if (!isServiceBindingCall(c.req.url)) {
    return c.json({ error: 'this endpoint is internal-only' }, 403);
  }

  const user = await requireConsoleUser(c);
  if (!c.env.APP_SECRET_KEK) {
    return c.json({ key: null, error: 'vault not configured' }, 503);
  }
  const provider = c.req.param('provider');
  const key = await resolveUserKey(c.env.DB, user.id, provider, c.env.APP_SECRET_KEK);
  if (!key) return c.json({ key: null });
  return c.json({ key });
});

keysRoutes.get('/keys/resolve-agent/:provider', async (c) => {
  if (!isServiceBindingCall(c.req.url)) {
    return c.json({ error: 'this endpoint is internal-only' }, 403);
  }

  const user = await requireConsoleUser(c);
  if (!c.env.APP_SECRET_KEK) {
    return c.json({ key: null, source: 'none', error: 'vault not configured' }, 503);
  }

  const requestedProvider = c.req.param('provider');
  const vaultProvider = AGENT_PROVIDER_TO_VAULT[requestedProvider] ?? requestedProvider;
  const agentProvider = VAULT_PROVIDER_TO_AGENT[vaultProvider] ?? requestedProvider;
  const key = await resolveUserKey(c.env.DB, user.id, vaultProvider, c.env.APP_SECRET_KEK);
  if (key) {
    const source = await stampVaultKeyUse(c.env.DB, user.id, vaultProvider);
    return c.json({ key, provider: agentProvider, source });
  }

  const grant = await getActiveCompGrant(c.env, user.id);
  if (!grant) return c.json({ key: null, source: 'none' });
  // Each call funds one VibeCode turn (#16). Best-effort: never blocks the key.
  await c.env.DB.prepare('UPDATE complimentary_grants SET last_used_at = ? WHERE user_id = ?')
    .bind(Date.now(), user.id)
    .run()
    .catch(() => {});
  const grantKey = compKeyFor(c.env, grant.provider);
  if (!grantKey)
    return c.json({
      key: null,
      source: 'grant_unfunded',
      provider: grant.provider,
      model: grant.model,
    });

  return c.json({
    key: grantKey,
    provider: grant.provider,
    model: grant.model,
    source: 'grant',
    grantExpiresAt: grant.expiresAt,
  });
});

/**
 * Record that a vault key funded a VibeCode turn and say whose it is (#16):
 * 'vault_admin' when an admin provisioned it, else 'vault_user'. Best-effort:
 * a failure (e.g. before the provisioned_by migration) reads as the user's own.
 */
async function stampVaultKeyUse(
  db: D1Database,
  userId: string,
  provider: string,
): Promise<'vault_user' | 'vault_admin'> {
  try {
    await db
      .prepare('UPDATE user_api_keys SET last_used_at = ? WHERE user_id = ? AND provider = ?')
      .bind(Date.now(), userId, provider)
      .run();
    const row = await db
      .prepare('SELECT provisioned_by FROM user_api_keys WHERE user_id = ? AND provider = ?')
      .bind(userId, provider)
      .first<{ provisioned_by: string | null }>();
    return row?.provisioned_by ? 'vault_admin' : 'vault_user';
  } catch {
    return 'vault_user';
  }
}

// ── Resolve a user's key (internal, used by proxy) ────────────────────

export async function resolveUserKey(
  db: D1Database,
  userId: string,
  provider: string,
  kek: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      'SELECT key_ciphertext, dek_wrapped, iv FROM user_api_keys WHERE user_id = ? AND provider = ?',
    )
    .bind(userId, provider)
    .first<{ key_ciphertext: ArrayBuffer; dek_wrapped: ArrayBuffer; iv: ArrayBuffer }>();

  if (!row) return null;

  const plaintext = await openSecret(
    {
      keyCiphertext: new Uint8Array(row.key_ciphertext),
      dekWrapped: new Uint8Array(row.dek_wrapped),
      iv: new Uint8Array(row.iv),
    },
    kek,
  );

  // Probabilistic last_used_at update (1 in 10)
  if (Math.random() < 0.1) {
    await db
      .prepare('UPDATE user_api_keys SET last_used_at = ? WHERE user_id = ? AND provider = ?')
      .bind(Date.now(), userId, provider)
      .run()
      .catch(() => {});
  }

  return plaintext;
}

// ── Key management page (server-rendered HTML) ────────────────────────

keysRoutes.get('/keys', async (c) => {
  // The key management page.
  // The back link is attacker-supplied. It is shown only when it is a place
  // this app could have signed in at (the same rule as sign-in `return_to`),
  // so the API origin cannot be used to hand out an arbitrary link (#519).
  const returnUrlRaw = c.req.query('return') ?? '';
  const appId = c.req.query('app') ?? '';
  const returnUrl = isAllowedReturnTo(returnUrlRaw, appId) ? returnUrlRaw : '';
  const provider = c.req.query('provider') ?? '';
  // This page holds the session for the key vault: only its own script runs (#495).
  const nonce = crypto.randomUUID().replace(/-/g, '');
  c.header(
    'Content-Security-Policy',
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  return c.html(renderKeysPage({ returnUrl, provider, appId, nonce }));
});
