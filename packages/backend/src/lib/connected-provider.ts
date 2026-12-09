/**
 * Connected key-vault providers (#942): a provider the user connects through
 * OAuth instead of pasting a key. The grant is per (user, provider, app) and its
 * tokens live sealed in app_oauth_grants; the proxy injects them server-side, so
 * they never reach the browser. Today the only one is ProAgentStore.
 */
import type { Env } from '../types.js';
import { openSecret, sealSecret } from './encryption.js';
import { b64urlBytes } from './session.js';

export interface ConnectedProvider {
  id: string;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  clientId: string;
  /** The one redirect URI registered with the provider. */
  redirectUri: string;
  scope: string;
  /** Enable only after this provider's receipt-header contract is deployed. */
  diagnosticHeaders?: boolean;
  /** The proxy forwards only these (method + path); everything else is 403. */
  allows(method: string, pathname: string): boolean;
}

const PAGS_TASKS = /^\/v1\/instances\/[^/]+\/tasks$/;
const PAGS_TASK = /^\/v1\/instances\/[^/]+\/tasks\/[^/]+$/;

export const CONNECTED_PROVIDERS: Record<string, ConnectedProvider> = {
  proagentstore: {
    id: 'proagentstore',
    name: 'ProAgentStore',
    authorizeUrl: 'https://mcp.proagentstore.online/authorize',
    tokenUrl: 'https://mcp.proagentstore.online/token',
    clientId: 'freeappstore-backend',
    redirectUri: 'https://api.freeappstore.online/v1/keys/proagentstore/callback',
    scope: 'web.extract',
    diagnosticHeaders: true, // PAGS #1773 API contract deployed and verified.
    allows: (method, pathname) =>
      (method === 'POST' && PAGS_TASKS.test(pathname)) ||
      (method === 'GET' && PAGS_TASK.test(pathname)),
  },
};

/** Header the provider requires to equal the app approved at consent. */
export const APP_HEADER = 'X-FAS-App';

export class ConnectError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

export interface Tokens {
  access: string;
  refresh: string;
  /** Access token expiry, ms. */
  expiresAt: number;
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64urlBytes(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: b64urlBytes(new Uint8Array(digest)) };
}

export function authorizeUrl(
  p: ConnectedProvider,
  o: { state: string; challenge: string; appId: string },
): string {
  const u = new URL(p.authorizeUrl);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', p.clientId);
  u.searchParams.set('redirect_uri', p.redirectUri);
  u.searchParams.set('scope', p.scope);
  u.searchParams.set('state', o.state);
  u.searchParams.set('code_challenge', o.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('app', o.appId);
  return u.toString();
}

function basicAuth(p: ConnectedProvider, secret: string): string {
  return `Basic ${btoa(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(secret)}`)}`;
}

function clientSecret(env: Env): string {
  const secret = env.FAS_OAUTH_CLIENT_SECRET?.trim();
  if (!secret) throw new ConnectError('not_configured', 503);
  return secret;
}

async function tokenRequest(
  env: Env,
  p: ConnectedProvider,
  params: Record<string, string>,
): Promise<Tokens> {
  const res = await fetch(p.tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(p, clientSecret(env)),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(params),
    redirect: 'manual',
  }).catch(() => null);
  if (!res) throw new ConnectError('temporarily_unavailable', 503);
  const body = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    error?: unknown;
  } | null;
  if (!res.ok || typeof body?.access_token !== 'string' || typeof body.refresh_token !== 'string') {
    const code = typeof body?.error === 'string' ? body.error : 'token_error';
    throw new ConnectError(code, res.status >= 500 ? 503 : 400);
  }
  const ttl = typeof body.expires_in === 'number' ? body.expires_in : 3600;
  return {
    access: body.access_token,
    refresh: body.refresh_token,
    expiresAt: Date.now() + ttl * 1000,
  };
}

export function exchangeCode(env: Env, p: ConnectedProvider, code: string, verifier: string) {
  return tokenRequest(env, p, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: p.redirectUri,
    code_verifier: verifier,
  });
}

/** RFC 7009. Revoking either token ends the whole grant. Best effort: true when the provider accepted it. */
export async function revokeToken(env: Env, p: ConnectedProvider, token: string): Promise<boolean> {
  if (!env.FAS_OAUTH_CLIENT_SECRET?.trim()) return false;
  const res = await fetch(p.tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(p, clientSecret(env)),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ token }),
    redirect: 'manual',
  }).catch(() => null);
  return !!res?.ok;
}

interface GrantRow {
  key_ciphertext: ArrayBuffer;
  dek_wrapped: ArrayBuffer;
  iv: ArrayBuffer;
  expires_at: number;
}

export async function saveGrant(
  db: D1Database,
  kek: string,
  who: { userId: string; provider: string; appId: string },
  t: Tokens,
): Promise<void> {
  const sealed = await sealSecret(JSON.stringify({ access: t.access, refresh: t.refresh }), kek);
  await db
    .prepare(
      `INSERT INTO app_oauth_grants (user_id, provider, app_id, key_ciphertext, dek_wrapped, iv, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, provider, app_id) DO UPDATE SET
         key_ciphertext = excluded.key_ciphertext,
         dek_wrapped = excluded.dek_wrapped,
         iv = excluded.iv,
         expires_at = excluded.expires_at`,
    )
    .bind(
      who.userId,
      who.provider,
      who.appId,
      sealed.keyCiphertext,
      sealed.dekWrapped,
      sealed.iv,
      t.expiresAt,
      Date.now(),
    )
    .run();
}

export async function loadGrant(
  db: D1Database,
  kek: string,
  who: { userId: string; provider: string; appId: string },
): Promise<Tokens | null> {
  const row = await db
    .prepare(
      'SELECT key_ciphertext, dek_wrapped, iv, expires_at FROM app_oauth_grants WHERE user_id = ? AND provider = ? AND app_id = ?',
    )
    .bind(who.userId, who.provider, who.appId)
    .first<GrantRow>();
  if (!row) return null;
  const json = await openSecret(
    {
      keyCiphertext: new Uint8Array(row.key_ciphertext),
      dekWrapped: new Uint8Array(row.dek_wrapped),
      iv: new Uint8Array(row.iv),
    },
    kek,
  );
  const t = JSON.parse(json) as { access: string; refresh: string };
  return { access: t.access, refresh: t.refresh, expiresAt: row.expires_at };
}

export async function deleteGrant(
  db: D1Database,
  who: { userId: string; provider: string; appId: string },
): Promise<boolean> {
  const r = await db
    .prepare('DELETE FROM app_oauth_grants WHERE user_id = ? AND provider = ? AND app_id = ?')
    .bind(who.userId, who.provider, who.appId)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/**
 * Trade the refresh token for a new pair and store it (the provider rotates it).
 * If the provider says `invalid_grant` but a concurrent request already rotated
 * the stored pair, use that one; otherwise the grant is gone: delete it.
 */
export async function refreshGrant(
  env: Env,
  kek: string,
  p: ConnectedProvider,
  who: { userId: string; provider: string; appId: string },
  current: Tokens,
): Promise<Tokens> {
  try {
    const next = await tokenRequest(env, p, {
      grant_type: 'refresh_token',
      refresh_token: current.refresh,
    });
    await saveGrant(env.DB, kek, who, next);
    return next;
  } catch (err) {
    if (err instanceof ConnectError && err.code === 'invalid_grant') {
      const latest = await loadGrant(env.DB, kek, who);
      if (latest && latest.refresh !== current.refresh) return latest;
      await deleteGrant(env.DB, who);
      throw new ConnectError('grant_revoked', 403);
    }
    throw err;
  }
}
