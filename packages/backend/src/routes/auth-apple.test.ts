/**
 * Sign in with Apple (#947): capability reporting, and the callback working
 * with the native pairing flow (form_post, SameSite=None flow cookie).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { s256Challenge } from '../lib/deliver-session.js';
import type { Env } from '../types.js';

const API = 'https://api.freeappstore.online';
const VERIFIER = 'v'.repeat(43);
const NATIVE_RETURN = `${API}/v1/native/auth/callback`;

const writes: { sql: string; args: unknown[] }[] = [];

function fakeDB(): D1Database {
  const prepare = (sql: string): D1PreparedStatement => {
    let args: unknown[] = [];
    const stmt: Partial<D1PreparedStatement> = {
      bind: (...a: unknown[]) => {
        args = a;
        return stmt as D1PreparedStatement;
      },
      run: async <T = Record<string, unknown>>() => {
        writes.push({ sql, args });
        return { meta: { changes: 1 } } as unknown as D1Result<T>;
      },
      first: async <T = Record<string, unknown>>() => null as T,
      all: async <T = Record<string, unknown>>() => ({ results: [] }) as unknown as D1Result<T>,
    };
    return stmt as D1PreparedStatement;
  };
  return {
    prepare,
    batch: async (stmts: D1PreparedStatement[]) => stmts.map(() => ({ results: [] })),
  } as unknown as D1Database;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: fakeDB(),
    ROOM: {} as DurableObjectNamespace,
    SESSION_SIGNING_KEY: 'a'.repeat(64),
    ...overrides,
  } as unknown as Env;
}

async function appleEnv(): Promise<Env> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])) as CryptoKeyPair;
  const der = new Uint8Array(
    (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
  );
  return makeEnv({
    APPLE_CLIENT_ID: 'online.freeappstore.signin',
    APPLE_TEAM_ID: 'TEAM',
    APPLE_KEY_ID: 'KEY',
    APPLE_PRIVATE_KEY: btoa(String.fromCharCode(...der)),
    APP_SECRET_KEK: btoa('k'.repeat(32)),
  } as Partial<Env>);
}

const jwt = (claims: Record<string, unknown>) =>
  `e30.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.sig`;

afterEach(() => {
  vi.unstubAllGlobals();
  writes.length = 0;
});

describe('GET /v1/auth/providers', () => {
  it('reports Apple only when all four APPLE_* values exist', async () => {
    const off = await app.request(`${API}/v1/auth/providers`, {}, makeEnv());
    expect(await off.json()).toEqual({ apple: false });
    const partial = await app.request(
      `${API}/v1/auth/providers`,
      {},
      makeEnv({ APPLE_CLIENT_ID: 'x', APPLE_TEAM_ID: 'y' } as Partial<Env>),
    );
    expect(await partial.json()).toEqual({ apple: false });
    const on = await app.request(`${API}/v1/auth/providers`, {}, await appleEnv());
    expect(await on.json()).toEqual({ apple: true });
  });
});

describe('Apple through the native pairing flow', () => {
  it('answers 503 on start while unconfigured', async () => {
    const res = await app.request(
      `${API}/v1/auth/apple/start?${new URLSearchParams({ app_id: 'native', return_to: NATIVE_RETURN })}`,
      { redirect: 'manual' },
      makeEnv(),
    );
    expect(res.status).toBe(503);
  });

  it('completes a form_post callback and hands the native page a code', async () => {
    const env = await appleEnv();
    const start = await app.request(
      `${API}/v1/auth/apple/start?${new URLSearchParams({
        app_id: 'native',
        return_to: NATIVE_RETURN,
        response_mode: 'code',
        code_challenge: await s256Challenge(VERIFIER),
        code_challenge_method: 'S256',
      })}`,
      { redirect: 'manual' },
      env,
    );
    expect(start.status).toBe(302);
    const authUrl = new URL(start.headers.get('location') ?? '');
    expect(authUrl.origin).toBe('https://appleid.apple.com');
    // Apple requires form_post whenever the name or email scope is requested.
    expect(authUrl.searchParams.get('response_mode')).toBe('form_post');
    const setCookie = start.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('SameSite=None');
    expect(setCookie).toContain('Secure');
    const cookie = setCookie.split(';')[0] as string;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          access_token: 'a',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'apple-refresh',
          id_token: jwt({ sub: 'apple-sub-1', email: 'x@privaterelay.appleid.com' }),
        }),
      ),
    );
    // Apple's cross-site POST: the browser attaches the None cookie.
    const cb = await app.request(
      `${API}/v1/auth/apple/callback`,
      {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://appleid.apple.com',
          cookie,
        },
        body: new URLSearchParams({
          code: 'apple-code',
          state: authUrl.searchParams.get('state') ?? '',
          user: JSON.stringify({ name: { firstName: 'Ada', lastName: 'L' } }),
        }).toString(),
      },
      env,
    );
    expect(cb.status).toBe(302);
    const back = new URL(cb.headers.get('location') ?? '');
    expect(`${back.origin}${back.pathname}`).toBe(NATIVE_RETURN);
    expect(back.searchParams.get('code')).toBeTruthy();
    // The flow cookie is cleared with the attributes it was set with.
    expect(cb.headers.get('set-cookie')).toContain('SameSite=None');
    expect(cb.headers.get('set-cookie')).toContain('Max-Age=0');
    // The account is keyed `apple:<sub>`, the id DELETE /v1/auth/me removes.
    const insert = writes.find((w) => w.sql.includes("'apple'"));
    expect(insert?.args[0]).toBe('apple:apple-sub-1');
    // The refresh token is kept sealed, so deletion can revoke it (#952).
    const sealed = writes.find((w) => w.sql.includes('INSERT INTO apple_refresh_tokens'));
    expect(sealed?.args[0]).toBe('apple:apple-sub-1');
  });

  it('refuses a callback that arrives without the flow cookie', async () => {
    const env = await appleEnv();
    const start = await app.request(
      `${API}/v1/auth/apple/start?${new URLSearchParams({ app_id: 'native', return_to: NATIVE_RETURN, response_mode: 'code', code_challenge: await s256Challenge(VERIFIER), code_challenge_method: 'S256' })}`,
      { redirect: 'manual' },
      env,
    );
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const cb = await app.request(
      `${API}/v1/auth/apple/callback`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: 'c', state }).toString(),
      },
      env,
    );
    expect(cb.status).toBe(400);
  });
});
