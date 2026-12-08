/**
 * Apple token revocation on account deletion (#952), with Apple mocked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../types.js';
import { deleteAccount } from './account-deletion.js';
import { revokeAppleTokens, saveAppleRefreshToken } from './apple-revoke.js';

const KEK = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

interface Stored {
  key_ciphertext: Uint8Array;
  dek_wrapped: Uint8Array;
  iv: Uint8Array;
}

/** In-memory apple_refresh_tokens; every other statement is a recorded no-op. */
function fakeDB() {
  const rows = new Map<string, Stored>();
  const batched: string[] = [];
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      _sql: sql.replace(/\s+/g, ' ').trim(),
      bind: (...a: unknown[]) => {
        args = a;
        return stmt;
      },
      run: async () => {
        if (sql.includes('INSERT INTO apple_refresh_tokens')) {
          rows.set(args[0] as string, {
            key_ciphertext: args[1] as Uint8Array,
            dek_wrapped: args[2] as Uint8Array,
            iv: args[3] as Uint8Array,
          });
        }
        return { meta: { changes: 1 } };
      },
      first: async () =>
        sql.includes('FROM apple_refresh_tokens') ? (rows.get(args[0] as string) ?? null) : null,
      all: async () => ({ results: [] }),
    };
    return stmt;
  };
  const db = {
    prepare,
    batch: async (stmts: Array<{ _sql: string }>) => {
      for (const s of stmts) batched.push(s._sql);
      return stmts.map(() => ({ meta: { changes: 1 } }));
    },
  } as unknown as D1Database;
  return { db, rows, batched };
}

async function appleKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const der = new Uint8Array(
    (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
  );
  return { pair, privateKey: btoa(String.fromCharCode(...der)) };
}

function env(db: D1Database, extra: Partial<Env> = {}): Env {
  return { DB: db, SESSION_SIGNING_KEY: 'a'.repeat(64), ...extra } as unknown as Env;
}

const b64urlToBytes = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Apple token revocation', () => {
  it('stores the refresh token sealed, never in plaintext', async () => {
    const { db, rows } = fakeDB();
    await saveAppleRefreshToken(env(db, { APP_SECRET_KEK: KEK }), 'apple:s1', 'r-secret');
    const row = rows.get('apple:s1');
    expect(row).toBeTruthy();
    expect(new TextDecoder().decode(row?.key_ciphertext)).not.toContain('r-secret');
  });

  it('stores nothing without a refresh token or the KEK', async () => {
    const { db, rows } = fakeDB();
    await saveAppleRefreshToken(env(db, { APP_SECRET_KEK: KEK }), 'apple:s1', null);
    await saveAppleRefreshToken(env(db), 'apple:s1', 'r');
    expect(rows.size).toBe(0);
  });

  it('revokes with a valid ES256 client secret, before the row is deleted', async () => {
    const { db, batched } = fakeDB();
    const { pair, privateKey } = await appleKey();
    const e = env(db, {
      APP_SECRET_KEK: KEK,
      APPLE_CLIENT_ID: 'online.freeappstore.signin',
      APPLE_TEAM_ID: 'TEAM',
      APPLE_KEY_ID: 'KEY',
      APPLE_PRIVATE_KEY: privateKey,
    } as Partial<Env>);
    await saveAppleRefreshToken(e, 'apple:s1', 'r-secret');

    const calls: Array<{ url: string; body: URLSearchParams }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        // The token row must still exist while Apple is called.
        expect(batched).toEqual([]);
        calls.push({ url, body: init.body as URLSearchParams });
        return new Response('', { status: 200 });
      }),
    );
    await deleteAccount(e, 'apple:s1');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://appleid.apple.com/auth/revoke');
    const form = calls[0]?.body as URLSearchParams;
    expect(form.get('token')).toBe('r-secret');
    expect(form.get('token_type_hint')).toBe('refresh_token');
    expect(form.get('client_id')).toBe('online.freeappstore.signin');

    const [h, c, s] = (form.get('client_secret') ?? '').split('.') as [string, string, string];
    expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(h)))).toEqual({
      alg: 'ES256',
      kid: 'KEY',
    });
    const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(c)));
    expect(claims).toMatchObject({
      iss: 'TEAM',
      aud: 'https://appleid.apple.com',
      sub: 'online.freeappstore.signin',
    });
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.publicKey,
        b64urlToBytes(s),
        new TextEncoder().encode(`${h}.${c}`),
      ),
    ).toBe(true);
    expect(batched).toContain('DELETE FROM apple_refresh_tokens WHERE user_id = ?');
  });

  it('logs a failed revoke and still deletes the account', async () => {
    const { db, batched } = fakeDB();
    const { privateKey } = await appleKey();
    const e = env(db, {
      APP_SECRET_KEK: KEK,
      APPLE_CLIENT_ID: 'c',
      APPLE_TEAM_ID: 't',
      APPLE_KEY_ID: 'k',
      APPLE_PRIVATE_KEY: privateKey,
    } as Partial<Env>);
    await saveAppleRefreshToken(e, 'apple:s1', 'r');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('no', { status: 400 })),
    );
    await deleteAccount(e, 'apple:s1');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('HTTP 400'));
    expect(batched).toContain('DELETE FROM users WHERE id = ?');

    batched.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    await deleteAccount(e, 'apple:s1');
    expect(batched).toContain('DELETE FROM users WHERE id = ?');
  });

  it('is a no-op when Apple is not configured or the user has no Apple token', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { db } = fakeDB();
    const { privateKey } = await appleKey();
    const configured = env(db, {
      APP_SECRET_KEK: KEK,
      APPLE_CLIENT_ID: 'c',
      APPLE_TEAM_ID: 't',
      APPLE_KEY_ID: 'k',
      APPLE_PRIVATE_KEY: privateKey,
    } as Partial<Env>);
    await saveAppleRefreshToken(configured, 'apple:s1', 'r');

    await revokeAppleTokens(env(db, { APP_SECRET_KEK: KEK }), 'apple:s1'); // unconfigured
    await revokeAppleTokens(configured, 'github:42'); // not an Apple user
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
