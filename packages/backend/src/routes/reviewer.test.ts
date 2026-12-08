import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { nativeHash } from '../lib/native-companion.js';
import { pruneUsage } from '../lib/proxy-rate-limit.js';
import { REVIEW_MODE_COOKIE, reviewerPasswordHash } from '../lib/reviewer.js';
import { signPayload, verifyPayload, verifySession } from '../lib/session.js';
import { hasSqlite, type SqliteDb, sqliteD1 } from '../lib/sqlite-d1.testutil.js';
import type { Env } from '../types.js';

const API = 'https://api.freeappstore.online';
const KEY = 'a'.repeat(64);
const PASSWORD = 'test-only-password-not-a-production-secret-123456';
let config: string;
let db: SqliteDb;
let env: Env;
const req = (path: string, init?: RequestInit) => app.request(new URL(path, API), init, env);

async function start(
  query = new URLSearchParams({
    app_id: 'run',
    return_to: 'https://run.freeappstore.online/',
    client_state: 'client-state-123456789',
  }),
) {
  const response = await req(`/v1/auth/reviewer/start?${query}`);
  expect(response.status).toBe(200);
  const html = await response.text();
  return {
    response,
    html,
    cookie: response.headers.get('set-cookie')!.split(';')[0]!,
    state: html.match(/name="state" value="([^"]+)"/)![1]!,
  };
}
const login = (flow: Awaited<ReturnType<typeof start>>, fields = {}, headers = {}) =>
  req('/v1/auth/reviewer/login', {
    method: 'POST',
    headers: {
      Origin: API,
      Cookie: flow.cookie,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    body: new URLSearchParams({
      state: flow.state,
      username: 'apple-review',
      password: PASSWORD,
      ...fields,
    }),
  });
const tokenFrom = (response: Response) =>
  new URLSearchParams(new URL(response.headers.get('location')!).hash.slice(1)).get('fas_session')!;

describe.skipIf(!hasSqlite)('store reviewer access', () => {
  beforeAll(async () => {
    const salt = '1'.repeat(64);
    const hash = await reviewerPasswordHash(PASSWORD, salt);
    config = JSON.stringify({
      'apple-review': { salt, hash, enabled: true },
      'google-review': { salt, hash, enabled: true },
    });
  });
  beforeEach(() => {
    const sqlite = sqliteD1();
    db = sqlite.db;
    env = {
      DB: sqlite.d1,
      SESSION_SIGNING_KEY: KEY,
      GITHUB_CLIENT_ID: 'test',
      REVIEWER_ACCOUNTS: config,
    } as Env;
  });

  it('is absent until configured, and refuses malformed configuration and external return URLs', async () => {
    for (const value of [undefined, '{', '{}', '{"apple-review":{"enabled":true}}']) {
      if (value === undefined) delete env.REVIEWER_ACCOUNTS;
      else env.REVIEWER_ACCOUNTS = value;
      expect((await req('/v1/auth/reviewer/start')).status).toBe(404);
      expect((await req('/v1/auth/reviewer/login', { method: 'POST' })).status).toBe(404);
    }
    env.REVIEWER_ACCOUNTS = config;
    expect(
      (await req('/v1/auth/reviewer/start?app_id=run&return_to=https://evil.example')).status,
    ).toBe(400);
  });

  it('turns reviewer sign-in on in a browser that never signed in, so a fresh Safari reaches Run', async () => {
    const enter = await req('/v1/auth/reviewer/enter');
    expect(enter.status).toBe(200);
    const cookie = enter.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${REVIEW_MODE_COOKIE}=1;`));
    expect(cookie).toContain('HttpOnly');
    expect(await enter.text()).not.toContain(PASSWORD);
    const sdk = await req(
      '/v1/auth/github/start?app_id=run&return_to=https://run.freeappstore.online/',
      { headers: { Cookie: `${REVIEW_MODE_COOKIE}=1` } },
    );
    expect(sdk.status).toBe(302);
    expect(new URL(sdk.headers.get('location')!).pathname).toBe('/v1/auth/reviewer/start');
    delete env.REVIEWER_ACCOUNTS;
    expect((await req('/v1/auth/reviewer/enter')).status).toBe(404);
  });

  it('creates only the dedicated identity, preserves SDK state/audience, and clears the one-use flow cookie', async () => {
    const flow = await start();
    expect(flow.response.headers.get('cache-control')).toBe('no-store');
    expect(flow.response.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(flow.html).not.toContain(PASSWORD);
    const response = await login(flow);
    expect(response.status).toBe(302);
    const cookies = response.headers.getSetCookie();
    expect(
      cookies.some((c) => c.startsWith(`${REVIEW_MODE_COOKIE}=1;`) && c.includes('HttpOnly')),
    ).toBe(true);
    expect(cookies.some((c) => c.includes('Max-Age=0'))).toBe(true);
    const token = tokenFrom(response);
    expect(await verifySession(token, KEY)).toMatchObject({
      uid: 'review:apple',
      aud: 'run',
      roles: ['user'],
      appRoles: {},
    });
    expect(response.headers.get('location')).toContain('fas_state=client-state-123456789');
    expect(db.prepare('SELECT id, provider, email FROM users').all()).toEqual([
      { id: 'review:apple', provider: 'reviewer', email: null },
    ]);
    expect(
      (await req('/v1/auth/me', { headers: { Authorization: `Bearer ${token}` } })).status,
    ).toBe(200);
    expect((await login(flow)).status).toBe(400);
    expect((await login(await start(), { username: 'google-review' })).status).toBe(302);
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 2 });
  });

  it.each([
    ['run', 'https://run.freeappstore.online/record?note=form-action%20*'],
    ['console', 'https://freeappstore.online/app/settings'],
    ['native', `${API}/v1/native/auth/callback`],
  ])('allows only the validated %s callback in the form policy', async (appId, returnTo) => {
    const flow = await start(new URLSearchParams({ app_id: appId, return_to: returnTo }));
    const response = await login(flow);
    expect(response.status).toBe(302);
    const callbackOrigin = new URL(response.headers.get('location')!).origin;
    const policy = flow.response.headers.get('content-security-policy')!;
    const directives = policy.split(';').map((directive) => directive.trim().split(/\s+/));
    const formActions = directives.filter(([name]) => name === 'form-action');
    expect(formActions).toEqual([
      ['form-action', "'self'", ...(callbackOrigin === API ? [] : [callbackOrigin])],
    ]);
    expect(directives).toContainEqual(['default-src', "'none'"]);
    expect(directives).toContainEqual(['frame-ancestors', "'none'"]);
    expect(directives).toContainEqual(['base-uri', "'none'"]);
    expect(response.headers.get('content-security-policy')).toBe(policy);
  });

  it.each([
    ['run', 'https://sayback.freeappstore.online/'],
    ['run', 'https://run.freeappstore.online.evil.example/'],
    ['run', 'https://user@run.freeappstore.online/'],
    ['console', 'https://run.freeappstore.online/'],
  ])('does not add a disallowed %s return URL to the form policy', async (appId, returnTo) => {
    const response = await req(
      `/v1/auth/reviewer/start?${new URLSearchParams({ app_id: appId, return_to: returnTo })}`,
    );
    expect(response.status).toBe(400);
    expect(response.headers.get('content-security-policy')).toContain("form-action 'self';");
    expect(response.headers.get('content-security-policy')).not.toContain(new URL(returnTo).origin);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('keeps a failed or invalid-state login on the self-only policy', async () => {
    const flow = await start();
    const wrongPassword = await login(flow, { password: 'wrong' });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.headers.get('content-security-policy')).toContain("form-action 'self';");
    const state = await verifyPayload<Record<string, unknown>>(flow.state, KEY);
    const wrongReturn = await login(flow, {
      state: await signPayload({ ...state, returnTo: 'https://evil.example/' }, KEY),
    });
    expect(wrongReturn.status).toBe(400);
    expect(wrongReturn.headers.get('content-security-policy')).toContain("form-action 'self';");
    expect(wrongReturn.headers.get('content-security-policy')).not.toContain('evil.example');
    expect(db.prepare('SELECT * FROM users').all()).toEqual([]);
  });

  it('rejects incorrect passwords, unknown identities, CSRF, stolen/expired state and oversized bodies', async () => {
    const flow = await start();
    expect((await login(flow, { password: `${PASSWORD}x` })).status).toBe(401);
    expect((await login(flow, { username: 'serge-ivo' })).status).toBe(401);
    expect((await login(flow, {}, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await login(flow, {}, { Cookie: '' })).status).toBe(400);
    expect((await login(flow, { password: 'x'.repeat(5000) })).status).toBe(413);
    const state = await verifyPayload<Record<string, unknown>>(flow.state, KEY);
    expect(
      (await login(flow, { state: await signPayload({ ...state, exp: 1 }, KEY) })).status,
    ).toBe(400);
    expect(
      (await login(flow, { state: await signPayload({ ...state, typ: 'other' }, KEY) })).status,
    ).toBe(400);
    expect(db.prepare('SELECT * FROM users').all()).toEqual([]);
    expect((await login(flow)).status).toBe(302);
  });

  it('rate-limits across requests and cleanup without locking out reviewers on another network', async () => {
    const flow = await start();
    for (let i = 0; i < 20; i++)
      expect((await login(flow, { password: 'wrong' })).status).toBe(401);
    await pruneUsage(env.DB, Date.now());
    const blocked = await login(flow);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('900');
    expect((await login(flow, {}, { 'cf-connecting-ip': '192.0.2.2' })).status).toBe(302);
  });

  it('uses the review-mode cookie only as a chooser, preserving Run and console SDK state', async () => {
    const query =
      'app_id=run&return_to=https%3A%2F%2Frun.freeappstore.online%2F&client_state=abcdefghijklmnop';
    const headers = { Cookie: `${REVIEW_MODE_COOKIE}=1` };
    const choice = await req(`/v1/auth/github/start?${query}`, { headers });
    expect(choice.headers.get('location')).toBe(`${API}/v1/auth/reviewer/start?${query}`);
    const normal = await req(`/v1/auth/github/start?${query}&reviewer_mode=off`, { headers });
    expect(normal.headers.get('location')).toMatch(
      /^https:\/\/github.com\/login\/oauth\/authorize/,
    );
    expect(
      normal.headers
        .getSetCookie()
        .some((c) => c.startsWith(`${REVIEW_MODE_COOKIE}=`) && c.includes('Max-Age=0')),
    ).toBe(true);
    expect(db.prepare('SELECT * FROM users').all()).toEqual([]);
  });

  it('pairs through real native PKCE/approval, then disables both native and web access', async () => {
    const verifier = 'b'.repeat(64);
    const pairing = await req('/v1/native/auth/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Review phone', challenge: await nativeHash(verifier) }),
    });
    const { id, authorizationUrl } = (await pairing.json()) as {
      id: string;
      authorizationUrl: string;
    };
    const authorize = await req(authorizationUrl);
    const pairingCookie = authorize.headers.get('set-cookie')!.split(';')[0]!;
    const html = await authorize.text();
    const reviewUrl = new URL(
      html.match(/href="([^"]+reviewer\/start[^"]+)"/)![1]!.replaceAll('&#38;', '&'),
    );
    const response = await login(await start(reviewUrl.searchParams));
    expect(response.status).toBe(302);
    const callback = await req(response.headers.get('location')!, {
      headers: { Cookie: pairingCookie },
    });
    expect(callback.status).toBe(200);
    const nonce = (await callback.text()).match(/name="nonce" value="([^"]+)"/)![1]!;
    expect(
      (
        await req('/v1/native/auth/approve', {
          method: 'POST',
          headers: {
            Origin: API,
            Cookie: pairingCookie,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ nonce }),
        })
      ).status,
    ).toBe(200);
    const complete = await req('/v1/native/auth/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, verifier }),
    });
    expect(complete.status).toBe(200);
    const { token } = (await complete.json()) as { token: string };
    expect(
      (await req('/v1/native/me', { headers: { Authorization: `Bearer ${token}` } })).status,
    ).toBe(200);
    const webToken = tokenFrom(await login(await start()));
    env.REVIEWER_ACCOUNTS = '{}';
    expect(
      (await req('/v1/native/me', { headers: { Authorization: `Bearer ${token}` } })).status,
    ).toBe(401);
    expect(
      (await req('/v1/auth/me', { headers: { Authorization: `Bearer ${webToken}` } })).status,
    ).toBe(401);
    env.REVIEWER_ACCOUNTS = config;
    db.prepare('DELETE FROM users WHERE id = ?').run('review:apple');
    expect(
      (await req('/v1/auth/me', { headers: { Authorization: `Bearer ${webToken}` } })).status,
    ).toBe(401);
  });
});
