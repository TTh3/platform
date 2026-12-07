/** Native companion (#616): pairing, grants, upload and app reads. Ported from PAS native.test.ts. */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { s256Challenge } from '../lib/deliver-session.js';
import {
  NATIVE_RETENTION_MS,
  nativeCatalog,
  nativeHash,
  nativePoints,
  pruneNativeData,
} from '../lib/native-companion.js';
import { isAllowedReturnTo } from '../lib/origins.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, type SqliteDb, sqliteD1 } from '../lib/sqlite-d1.testutil.js';

const KEY = 'a'.repeat(64);
const API = 'https://api.freeappstore.online';
let db: SqliteDb;
let env: { DB: D1Database; SESSION_SIGNING_KEY: string };

const request = (
  path: string,
  method = 'GET',
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
) =>
  app.request(
    `${API}/v1${path}`,
    {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
const rows = (sql: string) => db.prepare(sql).all();

async function pairing() {
  const verifier = 'b'.repeat(64);
  const start = await request('/native/auth/start', 'POST', {
    challenge: await nativeHash(verifier),
    label: 'iPhone (iOS 18.0)',
  });
  expect(start.status).toBe(200);
  const { id, authorizationUrl } = (await start.json()) as { id: string; authorizationUrl: string };
  expect(authorizationUrl).toBe(`${API}/v1/native/auth/authorize?id=${id}`);
  const auth = await request(`/native/auth/authorize?id=${id}`);
  expect(auth.status).toBe(200);
  const cookie = auth.headers.get('Set-Cookie')!.split(';')[0] as string;
  return { id, verifier, cookie, page: await auth.text() };
}

/** Stand in for the provider round trip: mint the one-time code the FAS flow would deliver. */
async function signIn(p: Awaited<ReturnType<typeof pairing>>, uid = 'gh:1') {
  const nonce = p.cookie.split('.')[1]!;
  const code = crypto.randomUUID();
  const session = await signSession(uid, KEY, { aud: 'console' });
  const challenge = await s256Challenge(await nativeHash(`pkce:${nonce}`));
  db.prepare(
    'INSERT INTO auth_codes (code_hash, session, app_id, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).run(await nativeHash(code), session, 'native', challenge, Math.floor(Date.now() / 1000) + 60);
  return code;
}

async function authorize(p: Awaited<ReturnType<typeof pairing>>, uid = 'gh:1') {
  const code = await signIn(p, uid);
  const callback = await request(
    `/native/auth/callback?code=${code}`,
    'GET',
    undefined,
    undefined,
    {
      Cookie: p.cookie,
    },
  );
  expect(callback.status).toBe(200);
  // Under no-referrer a real browser would POST the approve form with `Origin: null` (PAS #617).
  expect(callback.headers.get('Referrer-Policy')).toBe('same-origin');
  const nonce = (await callback.text()).match(/name="nonce" value="([a-f0-9]+)"/)![1]!;
  const result = await app.request(
    `${API}/v1/native/auth/approve`,
    {
      method: 'POST',
      headers: {
        Cookie: p.cookie,
        Origin: API,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `nonce=${nonce}`,
    },
    env,
  );
  expect(result.status).toBe(200);
}

async function device(uid = 'gh:1', headers: Record<string, string> = {}) {
  const p = await pairing();
  await authorize(p, uid);
  const response = await request(
    '/native/auth/complete',
    'POST',
    { id: p.id, verifier: p.verifier },
    undefined,
    headers,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { token: string; deviceId: string };
}

async function grant(token: string, appId = 'run') {
  const me = (await (await request('/native/me', 'GET', undefined, token)).json()) as {
    apps: { id: string; version: string }[];
  };
  const response = await request(
    `/native/apps/${appId}/location`,
    'PUT',
    { version: me.apps.find((a) => a.id === appId)!.version, enabled: true },
    token,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { grant: { id: string; consent_at: number } }).grant;
}

const point = (id: string, at: number, grants: string[]) => ({
  id,
  at,
  lat: -33.86,
  lng: 151.2,
  accuracy: 5,
  grants,
});
const appToken = (uid: string, aud = 'run') => signSession(uid, KEY, { aud });
const pointIds = async (uid = 'gh:1') =>
  (
    (await (
      await request('/apps/run/native/locations', 'GET', undefined, await appToken(uid))
    ).json()) as {
      points: { id: string }[];
    }
  ).points.map((p) => p.id);

describe.skipIf(!hasSqlite)('FAS native companion', () => {
  beforeEach(() => {
    const s = sqliteD1();
    db = s.db;
    env = { DB: s.d1, SESSION_SIGNING_KEY: KEY };
    db.exec(`PRAGMA foreign_keys=ON;
      INSERT INTO users (id, github_id, github_login, created_at) VALUES ('gh:1', 1, 'alice', 0), ('gh:2', 2, 'bob', 0);
      INSERT INTO apps (id, owner_login, owner_id, created_at) VALUES ('run', 'alice', 'gh:1', 0), ('other', 'bob', 'gh:2', 0);`);
  });

  it('offers Continue with Apple first, and only once Apple is configured (#947)', async () => {
    expect((await pairing()).page).not.toContain('Continue with Apple');
    env = {
      ...env,
      APPLE_CLIENT_ID: 'c',
      APPLE_TEAM_ID: 't',
      APPLE_KEY_ID: 'k',
      APPLE_PRIVATE_KEY: 'p',
    } as typeof env;
    const { page } = await pairing();
    const link = page.match(/href="([^"]+apple\/start[^"]+)"/)![1]!.replaceAll('&#38;', '&');
    const url = new URL(link);
    expect(url.searchParams.get('app_id')).toBe('native');
    expect(url.searchParams.get('response_mode')).toBe('code');
    expect(url.searchParams.get('return_to')).toBe(`${API}/v1/native/auth/callback`);
    expect(page.indexOf('Continue with Apple')).toBeLessThan(page.indexOf('Continue with GitHub'));
  });

  it('signs in through the FAS code flow with the native first-party return only', async () => {
    const p = await pairing();
    const link = new URL(
      p.page.match(/href="([^"]+github\/start[^"]+)"/)![1]!.replaceAll('&#38;', '&'),
    );
    expect(link.searchParams.get('app_id')).toBe('native');
    expect(link.searchParams.get('response_mode')).toBe('code');
    expect(link.searchParams.get('code_challenge_method')).toBe('S256');
    expect(isAllowedReturnTo(link.searchParams.get('return_to')!, 'native')).toBe(true);
    expect(isAllowedReturnTo(`${API}/v1/keys`, 'native')).toBe(false);
    expect(isAllowedReturnTo('https://run.freeappstore.online/', 'native')).toBe(false);
    // The PKCE verifier lives only behind the HttpOnly cookie, never in the page.
    expect(p.page).not.toContain(p.cookie.split('.')[1]!);
  });

  it('requires browser sign-in AND the initiating device proof; consumes approval once', async () => {
    const p = await pairing();
    expect(
      (await request('/native/auth/complete', 'POST', { id: p.id, verifier: p.verifier })).status,
    ).toBe(202);
    expect(
      (await request('/native/auth/complete', 'POST', { id: p.id, verifier: 'c'.repeat(64) }))
        .status,
    ).toBe(403);
    await authorize(p);
    const result = (await (
      await request('/native/auth/complete', 'POST', { id: p.id, verifier: p.verifier })
    ).json()) as { token: string };
    expect(result.token).toMatch(/^ndev_[a-f0-9]{64}$/);
    expect(rows('SELECT token_hash FROM native_devices')).not.toContainEqual({
      token_hash: result.token,
    });
    expect(
      (await request('/native/auth/complete', 'POST', { id: p.id, verifier: p.verifier })).status,
    ).toBe(403);
    const me = (await (await request('/native/me', 'GET', undefined, result.token)).json()) as {
      user: Record<string, unknown>;
      device: Record<string, unknown>;
      apps: { id: string; grant: unknown }[];
    };
    expect(me.user).toEqual({
      id: 'gh:1',
      name: 'alice',
      login: 'alice',
      provider: 'github',
      avatarUrl: null,
      email: null,
      roles: ['user', 'creator'],
      appCount: 1,
    });
    expect(me.device).toMatchObject({ label: 'iPhone (iOS 18.0)' });
    expect(me.device.createdAt).toBeGreaterThan(0);
    expect(me.device.expiresAt).toBeGreaterThan(me.device.createdAt as number);
    expect(me.apps.map((a) => [a.id, a.grant])).toEqual([['run', null]]);
  });

  it("shows only the device owner's own profile, read-only (#829)", async () => {
    db.exec(`INSERT INTO users (id, github_id, github_login, avatar_url, created_at, provider, provider_id, email, display_name)
      VALUES ('google:9', 0, 'user-ab12', 'https://lh3.example/a.png', 0, 'google', '9', 'g@example.com', 'Gail');
      INSERT INTO apps (id, owner_login, owner_id, created_at) VALUES ('gail-app', 'user-ab12', 'google:9', 0);`);
    env = { ...env, ADMIN_USER_IDS: 'google:9' } as typeof env;
    const { token } = await device('google:9');
    const before = rows('SELECT * FROM apps ORDER BY id');
    const me = (await (await request('/native/me', 'GET', undefined, token)).json()) as {
      user: Record<string, unknown>;
    };
    // No GitHub login for a Google account, and its email-style login never earns creator.
    expect(me.user).toEqual({
      id: 'google:9',
      name: 'Gail',
      login: null,
      provider: 'google',
      avatarUrl: 'https://lh3.example/a.png',
      email: 'g@example.com',
      roles: ['user', 'admin'],
      appCount: 0,
    });
    expect(rows('SELECT * FROM apps ORDER BY id')).toEqual(before);
    // A FAS session is not a device credential.
    const session = await signSession('google:9', KEY, { aud: 'console' });
    expect((await request('/native/me', 'GET', undefined, session)).status).toBe(401);
  });

  it('rejects missing browser binding, a code for another verifier, foreign or null origins and malformed starts', async () => {
    expect((await request('/native/auth/start', 'POST', null)).status).toBe(400);
    expect((await request('/native/auth/start', 'POST', { label: 'x'.repeat(5000) })).status).toBe(
      413,
    );
    expect(
      (await request('/native/auth/start', 'POST', { challenge: 'bad', label: 'Phone' })).status,
    ).toBe(400);
    const p = await pairing();
    expect((await request('/native/auth/callback?code=bad')).status).toBe(403);
    // A real code minted for another browser's verifier does not sign this pairing in.
    const other = await pairing();
    const stolen = await signIn(other);
    expect(
      (
        await request(`/native/auth/callback?code=${stolen}`, 'GET', undefined, undefined, {
          Cookie: p.cookie,
        })
      ).status,
    ).toBe(401);
    // Signed in for real, the right nonce from a foreign or null Origin still cannot approve.
    const callback = await request(
      `/native/auth/callback?code=${await signIn(p)}`,
      'GET',
      undefined,
      undefined,
      {
        Cookie: p.cookie,
      },
    );
    const nonce = (await callback.text()).match(/name="nonce" value="([a-f0-9]+)"/)![1]!;
    for (const Origin of ['https://run.freeappstore.online', 'null']) {
      const approve = await app.request(
        `${API}/v1/native/auth/approve`,
        {
          method: 'POST',
          headers: {
            Cookie: p.cookie,
            Origin,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: `nonce=${nonce}`,
        },
        env,
      );
      expect(approve.status).toBe(403);
    }
    expect(
      (await request('/native/auth/complete', 'POST', { id: p.id, verifier: p.verifier })).status,
    ).toBe(202);
    db.exec('UPDATE native_pairings SET expires_at=0');
    expect(
      (await request('/native/auth/complete', 'POST', { id: p.id, verifier: p.verifier })).status,
    ).toBe(403);
  });

  it('binds a pairing to the first browser that opens it; only that browser may reopen it (#634)', async () => {
    const p = await pairing();
    // Same browser reloads: same nonce, so the PKCE challenge and later sign-in still match.
    const reload = await request(`/native/auth/authorize?id=${p.id}`, 'GET', undefined, undefined, {
      Cookie: p.cookie,
    });
    expect(reload.status).toBe(200);
    expect(reload.headers.get('Set-Cookie')!.split(';')[0]).toBe(p.cookie);
    // Anyone else holding the link is refused, with or without a cookie of their own.
    const other = await request(`/native/auth/authorize?id=${p.id}`);
    expect(other.status).toBe(403);
    const forged = await request(`/native/auth/authorize?id=${p.id}`, 'GET', undefined, undefined, {
      Cookie: `${p.cookie.split('=')[0]}=${p.id}.${'c'.repeat(64)}`,
    });
    expect(forged.status).toBe(403);
    // The owner's browser still completes the flow.
    await authorize(p);
  });

  it('does not report a pairing that expired before the approval write as connected (#771)', async () => {
    const p = await pairing();
    const callback = await request(
      `/native/auth/callback?code=${await signIn(p)}`,
      'GET',
      undefined,
      undefined,
      { Cookie: p.cookie },
    );
    const nonce = (await callback.text()).match(/name="nonce" value="([a-f0-9]+)"/)![1]!;
    const d1 = env.DB;
    const expiring = {
      prepare(sql: string) {
        if (sql.startsWith('UPDATE native_pairings SET approved'))
          db.exec('UPDATE native_pairings SET expires_at = 0');
        return d1.prepare(sql);
      },
    } as D1Database;
    const approve = await app.request(
      `${API}/v1/native/auth/approve`,
      {
        method: 'POST',
        headers: {
          Cookie: p.cookie,
          Origin: API,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: `nonce=${nonce}`,
      },
      { ...env, DB: expiring },
    );
    expect(approve.status).toBe(409);
    expect(await approve.text()).not.toContain('Phone connected');
    expect(rows('SELECT approved FROM native_pairings')).toEqual([{ approved: 0 }]);
  });

  it('a deleted account cannot finish pairing', async () => {
    const p = await pairing();
    const code = await signIn(p, 'gh:9');
    expect(
      (
        await request(`/native/auth/callback?code=${code}`, 'GET', undefined, undefined, {
          Cookie: p.cookie,
        })
      ).status,
    ).toBe(401);
  });

  it('account deletion drops a pending pairing, so it never yields a device credential', async () => {
    const p = await pairing();
    await authorize(p);
    const del = await request('/auth/me', 'DELETE', undefined, await appToken('gh:1', 'console'));
    expect(del.status).toBe(200);
    expect(rows('SELECT * FROM native_pairings')).toHaveLength(0);
    expect(
      (await request('/native/auth/complete', 'POST', { id: p.id, verifier: p.verifier })).status,
    ).toBe(403);
    // A pairing consumed just before the deletion lands still issues nothing.
    const q = await pairing();
    await authorize(q, 'gh:2');
    db.exec("DELETE FROM users WHERE id = 'gh:2'");
    expect(
      (await request('/native/auth/complete', 'POST', { id: q.id, verifier: q.verifier })).status,
    ).toBe(401);
    expect(rows('SELECT * FROM native_devices')).toHaveLength(0);
  });

  it('caps a streamed body without a Content-Length instead of buffering all of it', async () => {
    let pulled = 0;
    const large = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++pulled > 1000) controller.close();
        else controller.enqueue(new Uint8Array(1024).fill(32));
      },
    });
    const response = await app.request(
      `${API}/v1/native/auth/complete`,
      { method: 'POST', body: large, duplex: 'half' } as RequestInit,
      env,
    );
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });

  it('stores only explicitly granted, post-consent points and makes retries idempotent', async () => {
    const d = await device();
    const g = await grant(d.token);
    const points = [
      point('valid', g.consent_at, [g.id]),
      point('old', g.consent_at - 1, [g.id]),
      point('unknown', g.consent_at, ['f'.repeat(64)]),
    ];
    for (let i = 0; i < 2; i++) {
      expect((await request('/native/locations', 'POST', { points }, d.token)).status).toBe(200);
    }
    expect(rows('SELECT point_id FROM native_locations')).toEqual([{ point_id: 'valid' }]);
  });

  it('reads only through a session delivered to that app: not console, other apps or the device token', async () => {
    const d = await device();
    const g = await grant(d.token);
    const bob = await device('gh:2');
    await request(
      '/native/locations',
      'POST',
      { points: [point('forged', Date.now(), [g.id])] },
      bob.token,
    );
    expect(rows('SELECT * FROM native_locations')).toHaveLength(0);
    await request(
      '/native/locations',
      'POST',
      { points: [point('mine', Date.now(), [g.id])] },
      d.token,
    );
    const read = (token: string) => request('/apps/run/native/locations', 'GET', undefined, token);
    expect((await read(await appToken('gh:1', 'console'))).status).toBe(403);
    expect((await read(await appToken('gh:1', 'other'))).status).toBe(403);
    expect((await read(d.token)).status).toBe(401);
    // A FAS session is never native permission.
    expect(
      (
        await request(
          '/native/apps/run/location',
          'PUT',
          { enabled: true, version: '1' },
          await appToken('gh:1'),
        )
      ).status,
    ).toBe(401);
    expect(await pointIds('gh:2')).toEqual([]);
    expect(await pointIds('gh:1')).toEqual(['mine']);
  });

  it('revokes history and rejects queued points after regrant or an owner change', async () => {
    const d = await device();
    const g = await grant(d.token);
    await request(
      '/native/locations',
      'POST',
      { points: [point('before', Date.now(), [g.id])] },
      d.token,
    );
    await request('/native/apps/run/location', 'DELETE', undefined, d.token);
    expect(rows('SELECT * FROM native_locations')).toHaveLength(0);
    const again = await grant(d.token);
    expect(again.id).not.toBe(g.id);
    await request(
      '/native/locations',
      'POST',
      { points: [point('queued', Date.now(), [g.id])] },
      d.token,
    );
    expect(rows('SELECT * FROM native_locations')).toHaveLength(0);
    db.exec("UPDATE apps SET owner_id='gh:2' WHERE id='run'");
    expect(rows('SELECT * FROM native_grants')).toHaveLength(0);
    await request(
      '/native/locations',
      'POST',
      { points: [point('moved', Date.now(), [again.id])] },
      d.token,
    );
    expect(rows('SELECT * FROM native_locations')).toHaveLength(0);
  });

  it('refuses apps outside the catalog, stale contracts, non-consent and malformed batches', async () => {
    const d = await device();
    expect(
      (
        await request(
          '/native/apps/other/location',
          'PUT',
          { version: '1', enabled: true },
          d.token,
        )
      ).status,
    ).toBe(404);
    expect(
      (await request('/native/apps/run/location', 'PUT', { version: '0', enabled: true }, d.token))
        .status,
    ).toBe(400);
    expect(
      (await request('/native/apps/run/location', 'PUT', { version: '1', enabled: false }, d.token))
        .status,
    ).toBe(400);
    for (const points of [
      [],
      [point('x', Date.now(), [])],
      [point('x', 0, ['a'.repeat(64)])],
      [{ ...point('x', Date.now(), ['a'.repeat(64)]), lat: 91 }],
    ]) {
      expect((await request('/native/locations', 'POST', { points }, d.token)).status).toBe(400);
    }
    expect(() =>
      nativePoints(
        [point('x', Date.now(), ['a'.repeat(64)]), point('x', Date.now(), ['a'.repeat(64)])],
        Date.now(),
      ),
    ).toThrow();
  });

  it('disconnect, account deletion and app deletion remove grants and points', async () => {
    const d = await device();
    const g = await grant(d.token);
    await request(
      '/native/locations',
      'POST',
      { points: [point('x', Date.now(), [g.id])] },
      d.token,
    );
    expect((await request('/native/device', 'DELETE', undefined, d.token)).status).toBe(200);
    expect(rows('SELECT * FROM native_locations')).toHaveLength(0);
    expect((await request('/native/me', 'GET', undefined, d.token)).status).toBe(401);

    const e = await device();
    await grant(e.token);
    const del = await request('/auth/me', 'DELETE', undefined, await appToken('gh:1', 'console'));
    expect(del.status).toBe(200);
    expect(rows('SELECT * FROM native_devices')).toHaveLength(0);
    expect(rows('SELECT * FROM native_grants')).toHaveLength(0);

    const bob = await device('gh:2');
    db.exec("UPDATE apps SET owner_id='gh:2' WHERE id='run'");
    await grant(bob.token);
    db.exec("DELETE FROM apps WHERE id='run'");
    expect(rows('SELECT * FROM native_grants')).toHaveLength(0);
  });

  it('the device credential deletes the whole account, whatever the sign-in provider (#946)', async () => {
    db.exec(
      "INSERT INTO users (id, github_id, github_login, provider, created_at) VALUES ('google:9', 0, 'gail', 'google', 0)",
    );
    db.exec(
      "INSERT INTO kv (app_id, user_id, key, value, value_size_bytes, updated_at) VALUES ('run', 'google:9', 'k', 'v', 1, 0)",
    );
    const gail = await device('google:9');
    const bob = await device('gh:2');
    // Only a device credential: no credential, a console session or someone else's device is no use.
    expect((await request('/native/me', 'DELETE')).status).toBe(401);
    expect(
      (await request('/native/me', 'DELETE', undefined, await appToken('google:9', 'console')))
        .status,
    ).toBe(401);
    expect(rows("SELECT id FROM users WHERE id = 'google:9'")).toHaveLength(1);

    const del = await request('/native/me', 'DELETE', undefined, gail.token);
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ ok: true });
    expect(rows("SELECT id FROM users WHERE id = 'google:9'")).toHaveLength(0);
    expect(rows("SELECT * FROM kv WHERE user_id = 'google:9'")).toHaveLength(0);
    expect(rows("SELECT * FROM native_devices WHERE user_id = 'google:9'")).toHaveLength(0);
    expect((await request('/native/me', 'GET', undefined, gail.token)).status).toBe(401);
    // Other accounts are untouched, and a second call is refused.
    expect(rows("SELECT id FROM users WHERE id = 'gh:2'")).toHaveLength(1);
    expect((await request('/native/me', 'GET', undefined, bob.token)).status).toBe(200);
    expect((await request('/native/me', 'DELETE', undefined, gail.token)).status).toBe(401);
  });

  it('caps pairings per IP per day', async () => {
    const start = () =>
      request(
        '/native/auth/start',
        'POST',
        { challenge: 'b'.repeat(64), label: 'Phone' },
        undefined,
        {
          'cf-connecting-ip': '203.0.113.9',
        },
      );
    for (let i = 0; i < 30; i++) expect((await start()).status).toBe(200);
    expect((await start()).status).toBe(429);
  });

  it('physically prunes expired points and device credentials', async () => {
    const d = await device();
    const g = await grant(d.token);
    await request(
      '/native/locations',
      'POST',
      { points: [point('x', Date.now(), [g.id])] },
      d.token,
    );
    await pruneNativeData(env.DB, Date.now() + NATIVE_RETENTION_MS + 1);
    expect(rows('SELECT * FROM native_locations')).toHaveLength(0);
    await pruneNativeData(env.DB, Date.now() + 100 * 24 * 60 * 60_000);
    expect(rows('SELECT * FROM native_devices')).toHaveLength(0);
  });

  describe('status read', () => {
    type Status = { available: boolean; enabled: boolean; lastPointAt: number | null };
    const statusOf = async (uid = 'gh:1') =>
      (await (
        await request('/apps/run/native/status', 'GET', undefined, await appToken(uid))
      ).json()) as Status;

    it('is gated like the locations read and reports apps outside the catalog as unavailable', async () => {
      const d = await device();
      expect(
        (
          await request(
            '/apps/run/native/status',
            'GET',
            undefined,
            await appToken('gh:1', 'other'),
          )
        ).status,
      ).toBe(403);
      expect((await request('/apps/run/native/status', 'GET', undefined, d.token)).status).toBe(
        401,
      );
      const other = await request(
        '/apps/other/native/status',
        'GET',
        undefined,
        await appToken('gh:2', 'other'),
      );
      expect(await other.json()).toEqual({ available: false, enabled: false, lastPointAt: null });
    });

    it('tracks grant, upload, revocation and device expiry, per user', async () => {
      expect(await statusOf()).toEqual({ available: true, enabled: false, lastPointAt: null });
      const d = await device();
      const g = await grant(d.token);
      expect(await statusOf()).toEqual({ available: true, enabled: true, lastPointAt: null });
      const at = Date.now();
      await request('/native/locations', 'POST', { points: [point('p1', at, [g.id])] }, d.token);
      expect(await statusOf()).toEqual({ available: true, enabled: true, lastPointAt: at });
      expect((await statusOf('gh:2')).enabled).toBe(false);
      await request('/native/apps/run/location', 'DELETE', undefined, d.token);
      expect((await statusOf()).enabled).toBe(false);
      await grant(d.token);
      db.exec('UPDATE native_devices SET expires_at=0');
      expect((await statusOf()).enabled).toBe(false);
    });
  });

  describe('devices, versions and QR pairing (#833, #845)', () => {
    const DESKTOP = { 'X-FAS-App-Version': '0.4.0 (57, abc1234)', 'X-FAS-Client': 'desktop' };
    const PHONE = { 'X-FAS-App-Version': '1.2.0 (88, def5678)', 'X-FAS-Client': 'android' };
    type Device = {
      id: string;
      label: string;
      client: string | null;
      version: string | null;
      createdAt: number;
      lastSeenAt: number | null;
      expiresAt: number;
      pairedBy: string | null;
    };
    const consoleToken = (uid = 'gh:1') => appToken(uid, 'console');
    const devices = async (uid = 'gh:1') =>
      (
        (await (
          await request('/native/devices', 'GET', undefined, await consoleToken(uid))
        ).json()) as {
          devices: Device[];
        }
      ).devices;
    const newCode = async (token: string) => {
      const response = await request('/native/pair-codes', 'POST', undefined, token);
      expect(response.status).toBe(200);
      return (await response.json()) as { code: string; url: string; expiresAt: number };
    };
    const redeem = (code: string, headers: Record<string, string> = PHONE, label = 'Pixel 9') =>
      request('/native/auth/code', 'POST', { code, label }, undefined, headers);

    it('keeps the version and kind a device last reported, writing only on change or every 15 minutes', async () => {
      const d = await device('gh:1', DESKTOP);
      const seen = () =>
        db.prepare('SELECT app_version, client, last_seen_at FROM native_devices').get() as {
          app_version: string;
          client: string;
          last_seen_at: number;
        };
      expect(seen()).toMatchObject({ app_version: '0.4.0 (57, abc1234)', client: 'desktop' });
      // Within 15 minutes and unchanged: no write
      db.exec(`UPDATE native_devices SET last_seen_at = ${Date.now() - 60_000}`);
      const before = seen().last_seen_at;
      await request('/native/me', 'GET', undefined, d.token, DESKTOP);
      expect(seen().last_seen_at).toBe(before);
      // A new version is written at once; a call without the headers keeps it
      await request('/native/me', 'GET', undefined, d.token, {
        ...DESKTOP,
        'X-FAS-App-Version': '0.5.0 (60, 1234abc)',
      });
      expect(seen().app_version).toBe('0.5.0 (60, 1234abc)');
      expect(seen().last_seen_at).toBeGreaterThan(before);
      db.exec('UPDATE native_devices SET last_seen_at = 5');
      await request('/generation/open', 'GET', undefined, d.token);
      expect(seen()).toMatchObject({ app_version: '0.5.0 (60, 1234abc)', client: 'desktop' });
      expect(seen().last_seen_at).toBeGreaterThan(5);
      // Malformed values are ignored
      await request('/native/me', 'GET', undefined, d.token, {
        'X-FAS-App-Version': '<script>',
        'X-FAS-Client': 'toaster',
      });
      expect(seen()).toMatchObject({ app_version: '0.5.0 (60, 1234abc)', client: 'desktop' });
    });

    it("lists and revokes only the signed-in user's own devices, with a console session only", async () => {
      const mine = await device('gh:1', DESKTOP);
      const theirs = await device('gh:2', PHONE);
      const list = await devices();
      expect(list).toEqual([
        {
          id: mine.deviceId,
          label: 'iPhone (iOS 18.0)',
          client: 'desktop',
          version: '0.4.0 (57, abc1234)',
          createdAt: expect.any(Number),
          lastSeenAt: expect.any(Number),
          expiresAt: expect.any(Number),
          pairedBy: null,
        },
      ]);
      expect((await request('/native/devices')).status).toBe(401);
      expect((await request('/native/devices', 'GET', undefined, mine.token)).status).toBe(401);
      expect(
        (await request('/native/devices', 'GET', undefined, await appToken('gh:1'))).status,
      ).toBe(403);
      // Another user's device is not found, and stays
      expect(
        (
          await request(
            `/native/devices/${theirs.deviceId}`,
            'DELETE',
            undefined,
            await consoleToken(),
          )
        ).status,
      ).toBe(404);
      expect((await request('/native/me', 'GET', undefined, theirs.token)).status).toBe(200);
      const revoke = await request(
        `/native/devices/${mine.deviceId}`,
        'DELETE',
        undefined,
        await consoleToken(),
      );
      expect(await revoke.json()).toEqual({ revoked: true });
      expect((await request('/native/me', 'GET', undefined, mine.token)).status).toBe(401);
      expect(await devices()).toEqual([]);
    });

    it('pairs a phone by a code from the console or a device: hashed, single use, short-lived', async () => {
      const shown = await newCode(await consoleToken());
      expect(shown.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
      expect(shown.url).toBe(`freeappstore://native/pair?code=${shown.code.replaceAll('-', '')}`);
      expect(shown.expiresAt - Date.now()).toBeLessThanOrEqual(5 * 60_000);
      // Only the hash is stored
      const stored = JSON.stringify(rows('SELECT * FROM native_pair_codes'));
      expect(stored).not.toContain(shown.code.replaceAll('-', ''));
      // Typed in lower case without dashes, it still works
      const paired = await redeem(shown.code.replaceAll('-', '').toLowerCase());
      expect(paired.status).toBe(200);
      const { token, deviceId } = (await paired.json()) as { token: string; deviceId: string };
      expect(token).toMatch(/^ndev_[a-f0-9]{64}$/);
      expect((await request('/native/me', 'GET', undefined, token)).status).toBe(200);
      expect((await redeem(shown.code)).status).toBe(403);
      expect(await devices()).toEqual([
        expect.objectContaining({
          id: deviceId,
          label: 'Pixel 9',
          client: 'android',
          version: '1.2.0 (88, def5678)',
          pairedBy: 'console',
        }),
      ]);
      expect(rows('SELECT created_by, device_id FROM native_pair_codes')).toEqual([
        { created_by: 'console', device_id: deviceId },
      ]);

      // From the desktop, with its device credential
      const desktop = await device('gh:1', DESKTOP);
      const fromDesktop = await newCode(desktop.token);
      const second = (await (await redeem(fromDesktop.code)).json()) as { deviceId: string };
      expect((await devices()).find((d) => d.id === second.deviceId)?.pairedBy).toBe(
        'iPhone (iOS 18.0)',
      );

      // Expired: refused
      const late = await newCode(await consoleToken());
      db.exec('UPDATE native_pair_codes SET expires_at = 1 WHERE used_at IS NULL');
      expect((await redeem(late.code)).status).toBe(403);
      // Malformed or unlabelled: 400
      expect((await redeem('ABCD')).status).toBe(400);
      expect((await redeem((await newCode(await consoleToken())).code, PHONE, '')).status).toBe(
        400,
      );
    });

    it('refuses to make codes without a console session or device, and caps them', async () => {
      expect((await request('/native/pair-codes', 'POST')).status).toBe(401);
      expect(
        (await request('/native/pair-codes', 'POST', undefined, await appToken('gh:1'))).status,
      ).toBe(403);
      const session = await consoleToken();
      for (let i = 0; i < 20; i++) await newCode(session);
      expect((await request('/native/pair-codes', 'POST', undefined, session)).status).toBe(429);
      // Per user: someone else still can
      await newCode(await consoleToken('gh:2'));
    });

    it('caps code tries per IP per day', async () => {
      const ip = { ...PHONE, 'cf-connecting-ip': '203.0.113.7' };
      for (let i = 0; i < 30; i++)
        expect((await redeem('0000-0000-0000-0000', ip)).status).toBe(403);
      expect((await redeem('0000-0000-0000-0000', ip)).status).toBe(429);
    });

    it('a code outlives neither its account nor 30 days past expiry', async () => {
      const shown = await newCode(await consoleToken());
      db.exec("DELETE FROM users WHERE id = 'gh:1'");
      expect((await redeem(shown.code)).status).toBe(401);
      db.exec(
        "INSERT INTO users (id, github_id, github_login, created_at) VALUES ('gh:1', 1, 'alice', 0)",
      );
      await newCode(await consoleToken());
      expect((await request('/auth/me', 'DELETE', undefined, await consoleToken())).status).toBe(
        200,
      );
      expect(rows('SELECT * FROM native_pair_codes')).toHaveLength(0);
      await newCode(await consoleToken('gh:2'));
      await pruneNativeData(env.DB, Date.now() + 5 * 60_000 + 29 * 24 * 60 * 60_000);
      expect(rows('SELECT * FROM native_pair_codes')).toHaveLength(1);
      await pruneNativeData(env.DB, Date.now() + 5 * 60_000 + 31 * 24 * 60 * 60_000);
      expect(rows('SELECT * FROM native_pair_codes')).toHaveLength(0);
    });
  });

  it('pins the Run contract version: a wording edit revokes every grant and must fail here', async () => {
    const versions = Object.fromEntries((await nativeCatalog()).map((a) => [a.id, a.version]));
    expect(versions).toEqual({ run: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(versions.run).toMatchInlineSnapshot(
      `"45fae68e723f523567b070f54ed8f14fa041983025133a32c0a32b1b17fc2d7e"`,
    );
  });
});
