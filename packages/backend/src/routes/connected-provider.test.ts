import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';

// Connected key-vault provider: ProAgentStore through fas.proxy (#942).

const SIGNING_KEY = 'a'.repeat(64);
const KEK = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const SECRET = 'client-secret-xyz';
const HOST = 'mcp.proagentstore.online';
const RETURN_TO = 'https://chordbook.freeappstore.online/';

async function auth(userId: string, aud: string) {
  return `Bearer ${await signSession(userId, SIGNING_KEY, { aud })}`;
}

describe.skipIf(!hasSqlite)('connected provider: proagentstore (#942)', () => {
  const realFetch = globalThis.fetch;
  let upstream: Array<{ url: string; init: RequestInit }>;
  let handler: (url: string, init: RequestInit) => Response;

  beforeEach(() => {
    upstream = [];
    handler = () => new Response('{}');
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      upstream.push({ url: String(url), init: init ?? {} });
      return handler(String(url), init ?? {});
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function setup(extraEnv: Record<string, unknown> = {}) {
    const { db, d1 } = sqliteD1();
    const now = Date.now();
    const users = db.prepare(
      'INSERT INTO users (id, github_id, github_login, avatar_url, created_at) VALUES (?, ?, ?, NULL, ?)',
    );
    users.run('gh:1', 1, 'alice', now);
    users.run('gh:2', 2, 'bob', now);
    const apps = db.prepare('INSERT INTO apps (id, owner_login, created_at) VALUES (?, ?, ?)');
    apps.run('chordbook', 'alice', now);
    apps.run('other', 'alice', now);
    const rule = db.prepare(
      `INSERT INTO app_proxy_allowlist (app_id, pattern, inject_kind, inject_name, secret_name, methods, created_at)
       VALUES (?, ?, 'user_key', '', '', 'GET,POST', ?)`,
    );
    rule.run('chordbook', `https://${HOST}/`, now);
    rule.run('other', `https://${HOST}/`, now);
    const env = {
      DB: d1,
      SESSION_SIGNING_KEY: SIGNING_KEY,
      APP_SECRET_KEK: KEK,
      FAS_OAUTH_CLIENT_SECRET: SECRET,
      ...extraEnv,
    };
    const req = (path: string, init: RequestInit = {}) => app.request(path, init, env);
    return { db, d1, env, req };
  }

  /** Run connect + callback for `userId` on `appId`; the token endpoint answers with `tokens`. */
  async function connect(
    s: ReturnType<typeof setup>,
    userId: string,
    appId: string,
    tokens = { access_token: 'AT1', refresh_token: 'RT1', expires_in: 3600 },
  ) {
    const res = await s.req(
      `/v1/keys/proagentstore/connect?app=${appId}&return=${encodeURIComponent(RETURN_TO)}`,
      { headers: { Authorization: await auth(userId, appId) } },
    );
    const { url } = (await res.json()) as { url: string };
    const state = new URL(url).searchParams.get('state');
    handler = () => Response.json({ ...tokens, token_type: 'bearer', scope: 'web.extract' });
    const cb = await s.req(`/v1/keys/proagentstore/callback?code=CODE&state=${state}&iss=x`);
    return { url, cb };
  }

  const proxy = (s: ReturnType<typeof setup>, appId: string, path: string, init: RequestInit) =>
    s.req(`/v1/apps/${appId}/proxy/${HOST}${path}`, init);

  it('connect builds the PKCE authorize URL for the app', async () => {
    const s = setup();
    const { url, cb } = await connect(s, 'gh:1', 'chordbook');
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe('https://mcp.proagentstore.online/authorize');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'freeappstore-backend',
      redirect_uri: 'https://api.freeappstore.online/v1/keys/proagentstore/callback',
      scope: 'web.extract',
      code_challenge_method: 'S256',
      app: 'chordbook',
    });
    expect(u.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(u.searchParams.has('resource')).toBe(false);
    expect(cb.status).toBe(302);
    const back = new URL(cb.headers.get('location')!);
    expect(back.origin + back.pathname).toBe(RETURN_TO);
    expect(back.searchParams.get('fas_connect_result')).toBe('connected');
  });

  it('exchanges the code with client_secret_basic and the PKCE verifier', async () => {
    const s = setup();
    await connect(s, 'gh:1', 'chordbook');
    const call = upstream.find((u) => u.url.endsWith('/token'))!;
    const headers = new Headers(call.init.headers);
    expect(headers.get('authorization')).toBe(`Basic ${btoa(`freeappstore-backend:${SECRET}`)}`);
    const body = new URLSearchParams(String(call.init.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('CODE');
    expect(body.get('redirect_uri')).toBe(
      'https://api.freeappstore.online/v1/keys/proagentstore/callback',
    );
    expect(body.get('code_verifier')).toMatch(/^[\w-]{43}$/);
  });

  it('stores the tokens encrypted, never in plaintext', async () => {
    const s = setup();
    await connect(s, 'gh:1', 'chordbook');
    const row = s.db.prepare('SELECT * FROM app_oauth_grants').get() as Record<string, unknown>;
    expect(row.app_id).toBe('chordbook');
    expect(JSON.stringify(Object.values(row))).not.toContain('AT1');
    expect(Buffer.from(row.key_ciphertext as Uint8Array).toString('utf8')).not.toContain('AT1');
  });

  it('a state is single use, and an unknown one is refused', async () => {
    const s = setup();
    const res = await s.req(
      `/v1/keys/proagentstore/connect?app=chordbook&return=${encodeURIComponent(RETURN_TO)}`,
      { headers: { Authorization: await auth('gh:1', 'chordbook') } },
    );
    const state = new URL(((await res.json()) as { url: string }).url).searchParams.get('state');
    handler = () => Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
    expect((await s.req(`/v1/keys/proagentstore/callback?code=c&state=${state}`)).status).toBe(302);
    expect((await s.req(`/v1/keys/proagentstore/callback?code=c&state=${state}`)).status).toBe(400);
    expect((await s.req('/v1/keys/proagentstore/callback?code=c&state=nope')).status).toBe(400);
  });

  it('a cancelled consent comes back as denied, with no grant', async () => {
    const s = setup();
    const res = await s.req(
      `/v1/keys/proagentstore/connect?app=chordbook&return=${encodeURIComponent(RETURN_TO)}`,
      { headers: { Authorization: await auth('gh:1', 'chordbook') } },
    );
    const state = new URL(((await res.json()) as { url: string }).url).searchParams.get('state');
    const cb = await s.req(`/v1/keys/proagentstore/callback?error=access_denied&state=${state}`);
    expect(new URL(cb.headers.get('location')!).searchParams.get('fas_connect_result')).toBe(
      'denied',
    );
    expect(s.db.prepare('SELECT * FROM app_oauth_grants').all()).toHaveLength(0);
  });

  it('fails clearly, not with a crash, when the client secret is not configured', async () => {
    const s = setup({ FAS_OAUTH_CLIENT_SECRET: undefined });
    const res = await s.req(
      `/v1/keys/proagentstore/connect?app=chordbook&return=${encodeURIComponent(RETURN_TO)}`,
      { headers: { Authorization: await auth('gh:1', 'chordbook') } },
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('not_configured');
  });

  it('refuses a return URL outside the app, and a session for another app', async () => {
    const s = setup();
    const bad = await s.req(
      `/v1/keys/proagentstore/connect?app=chordbook&return=${encodeURIComponent('https://evil.example/')}`,
      { headers: { Authorization: await auth('gh:1', 'chordbook') } },
    );
    expect(bad.status).toBe(400);
    const wrongAud = await s.req(
      `/v1/keys/proagentstore/connect?app=chordbook&return=${encodeURIComponent(RETURN_TO)}`,
      { headers: { Authorization: await auth('gh:1', 'other') } },
    );
    expect(wrongAud.status).toBe(403);
  });

  it('keys.has reflects the grant for this app only', async () => {
    const s = setup();
    await connect(s, 'gh:1', 'chordbook');
    const status = async (aud: string) =>
      (
        (await (
          await s.req('/v1/keys/status', { headers: { Authorization: await auth('gh:1', aud) } })
        ).json()) as { keys: Array<{ provider: string }> }
      ).keys.map((k) => k.provider);
    expect(await status('chordbook')).toEqual(['proagentstore']);
    expect(await status('other')).toEqual([]);
  });

  describe('proxy', () => {
    const owner = (aud = 'chordbook') => auth('gh:1', aud);
    const post = (s: ReturnType<typeof setup>, headers: Record<string, string>) =>
      proxy(s, 'chordbook', '/v1/instances/self/tasks', {
        method: 'POST',
        headers,
        body: '{"type":"web.extract","input":{}}',
      });

    it('injects the bearer and X-FAS-App, overwriting a spoofed one, and the token stays server-side', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      handler = () => new Response('{"id":"t1","status":"queued"}', { status: 202 });
      const res = await post(s, {
        Authorization: await owner(),
        'X-FAS-App': 'victim-app',
        'x-fas-app': 'victim-app-2',
      });
      expect(res.status).toBe(202);
      const fwd = new Headers(upstream[0]!.init.headers);
      expect(upstream[0]!.url).toBe(`https://${HOST}/v1/instances/self/tasks`);
      expect(fwd.get('authorization')).toBe('Bearer AT1');
      expect(fwd.get('x-fas-app')).toBe('chordbook');
      // Nothing the browser receives carries the token.
      const text = await res.text();
      expect(text).not.toContain('AT1');
      expect(text).not.toContain('RT1');
      for (const [k, v] of res.headers) expect(`${k}: ${v}`).not.toMatch(/AT1|RT1/);
    });

    it('lets a different app (no grant) get 403', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      const res = await proxy(s, 'other', '/v1/instances/self/tasks', {
        method: 'POST',
        headers: { Authorization: await owner('other') },
        body: '{}',
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('not_connected');
      expect(upstream).toHaveLength(0);
    });

    it("requires the non-owner's own app grant rather than using the owner's connection", async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      const res = await post(s, { Authorization: await auth('gh:2', 'chordbook') });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('not_connected');
      expect(upstream).toHaveLength(0);
    });

    it('lets a non-owner use only the OAuth grant they explicitly approved for this app', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook', {
        access_token: 'OWNER_AT',
        refresh_token: 'OWNER_RT',
        expires_in: 3600,
      });
      await connect(s, 'gh:2', 'chordbook', {
        access_token: 'BOB_AT',
        refresh_token: 'BOB_RT',
        expires_in: 3600,
      });
      upstream.length = 0;
      handler = () => new Response('{"id":"t-bob","status":"queued"}', { status: 202 });
      const res = await post(s, { Authorization: await auth('gh:2', 'chordbook') });
      expect(res.status).toBe(202);
      expect(upstream).toHaveLength(1);
      const headers = new Headers(upstream[0]!.init.headers);
      expect(headers.get('authorization')).toBe('Bearer BOB_AT');
      expect(headers.get('x-fas-app')).toBe('chordbook');
      expect(await res.text()).not.toMatch(/OWNER_AT|BOB_AT|BOB_RT/);

      // Consent on Chordbook grants nothing to another app.
      upstream.length = 0;
      const other = await proxy(s, 'other', '/v1/instances/self/tasks', {
        method: 'POST',
        headers: { Authorization: await auth('gh:2', 'other') },
        body: '{}',
      });
      expect(other.status).toBe(403);
      expect(((await other.json()) as { error: string }).error).toBe('not_connected');
      expect(upstream).toHaveLength(0);

      // The same user cannot route an app-scoped session through another app.
      const wrongAudience = await post(s, { Authorization: await auth('gh:2', 'other') });
      expect(wrongAudience.status).toBe(403);
      expect(upstream).toHaveLength(0);
    });

    it('keeps provider path restrictions for non-owner consented users', async () => {
      const s = setup();
      await connect(s, 'gh:2', 'chordbook');
      upstream.length = 0;
      const res = await proxy(s, 'chordbook', '/v1/instances/self', {
        headers: { Authorization: await auth('gh:2', 'chordbook') },
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('path_not_allowed');
      expect(upstream).toHaveLength(0);
    });

    it.each([
      ['GET', '/v1/app-grants/self'],
      ['GET', '/v1/instances/self/tasks'],
      ['POST', '/v1/instances/self/tasks/t1'],
      ['DELETE', '/v1/instances/self/tasks/t1'],
      ['GET', '/v1/instances/self'],
      ['POST', '/v1/instances/a/b/tasks'],
      ['POST', '/v1/instances/self/tasks/'],
      ['GET', '/v1/instances/self/tasks/t1/extra'],
      ['GET', '/v1/instances/x/tasks/../../app-grants/self'],
      ['GET', '/authorize'],
    ])('forbids %s %s', async (method, path) => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      const res = await proxy(s, 'chordbook', path, {
        method,
        headers: { Authorization: await owner() },
      });
      expect(res.status).toBe(403);
      expect(upstream).toHaveLength(0);
    });

    it('allows GET a task', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      const res = await proxy(s, 'chordbook', '/v1/instances/i1/tasks/t1', {
        headers: { Authorization: await owner() },
      });
      expect(res.status).toBe(200);
      expect(upstream[0]!.url).toBe(`https://${HOST}/v1/instances/i1/tasks/t1`);
    });

    it('refreshes an expired access token before the call and stores the rotated pair', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook', {
        access_token: 'AT1',
        refresh_token: 'RT1',
        expires_in: 1,
      });
      upstream.length = 0;
      handler = (url) =>
        url.endsWith('/token')
          ? Response.json({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 })
          : new Response('{}', { status: 202 });
      expect((await post(s, { Authorization: await owner() })).status).toBe(202);
      const refresh = new URLSearchParams(String(upstream[0]!.init.body));
      expect(refresh.get('grant_type')).toBe('refresh_token');
      expect(refresh.get('refresh_token')).toBe('RT1');
      expect(new Headers(upstream[1]!.init.headers).get('authorization')).toBe('Bearer AT2');
      // The next call uses the stored AT2 without refreshing.
      upstream.length = 0;
      await post(s, { Authorization: await owner() });
      expect(upstream).toHaveLength(1);
      expect(new Headers(upstream[0]!.init.headers).get('authorization')).toBe('Bearer AT2');
    });

    it('refreshes once and retries on a 401', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      handler = (url, init) => {
        if (url.endsWith('/token'))
          return Response.json({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 });
        return new Headers(init.headers).get('authorization') === 'Bearer AT2'
          ? new Response('{"id":"t1"}', { status: 202 })
          : Response.json({ error: 'invalid_token' }, { status: 401 });
      };
      const res = await post(s, { Authorization: await owner() });
      expect(res.status).toBe(202);
      expect(upstream.map((u) => u.url.split(HOST)[1])).toEqual([
        '/v1/instances/self/tasks',
        '/token',
        '/v1/instances/self/tasks',
      ]);
    });

    it('drops the grant when the refresh is refused (revoked)', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      handler = (url) =>
        url.endsWith('/token')
          ? Response.json({ error: 'invalid_grant' }, { status: 400 })
          : Response.json({ error: 'invalid_token' }, { status: 401 });
      const res = await post(s, { Authorization: await owner() });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('grant_revoked');
      expect(s.db.prepare('SELECT * FROM app_oauth_grants').all()).toHaveLength(0);
    });

    it('disconnect revokes at the provider and deletes the grant', async () => {
      const s = setup();
      await connect(s, 'gh:1', 'chordbook');
      upstream.length = 0;
      const res = await s.req('/v1/keys/proagentstore/connect?app=chordbook', {
        method: 'DELETE',
        headers: { Authorization: await owner() },
      });
      expect(await res.json()).toEqual({ ok: true, removed: true, revoked: true });
      const body = new URLSearchParams(String(upstream[0]!.init.body));
      expect(upstream[0]!.url).toBe('https://mcp.proagentstore.online/token');
      expect(body.get('token')).toBe('RT1');
      expect(body.has('grant_type')).toBe(false);
      expect(s.db.prepare('SELECT * FROM app_oauth_grants').all()).toHaveLength(0);
    });
  });
});
