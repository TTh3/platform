import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';

const signing = 'a'.repeat(64);
const key = (uid: string, provider = 'anthropic') =>
  provider === 'anthropic' ? `sk-ant-${uid}-private` : `sk-${uid}-private`;
afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const { db, d1 } = sqliteD1();
  db.exec('PRAGMA foreign_keys = ON');
  for (const [id, login] of [
    ['gh:1', 'alice'],
    ['google:bob', 'bob'],
    ['em:carol', 'carol'],
  ])
    db.prepare('INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?)').run(
      id,
      0,
      login,
      Date.now(),
    );
  for (const [id, owner, store] of [
    ['chordbook', 'alice', 'apps'],
    ['other-app', 'carol', 'apps'],
    ['pro-app', 'alice', 'apps_pro'],
  ]) {
    db.prepare('INSERT INTO apps(id,owner_login,store,created_at) VALUES(?,?,?,?)').run(
      id,
      owner,
      store,
      Date.now(),
    );
    for (const host of ['api.anthropic.com', 'api.openai.com'])
      db.prepare(
        `INSERT INTO app_proxy_allowlist(app_id,pattern,inject_kind,inject_name,secret_name,methods,created_at) VALUES(?,?,'user_key','','','POST',?)`,
      ).run(id, `https://${host}/`, Date.now());
  }
  const env = {
    DB: d1,
    SESSION_SIGNING_KEY: signing,
    APP_SECRET_KEK: btoa(String.fromCharCode(...new Uint8Array(32).fill(3))),
  };
  const request = async (
    path: string,
    uid = 'google:bob',
    aud = 'console',
    method = 'GET',
    body?: unknown,
  ) =>
    app.request(
      `/v1${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${await signSession(uid, signing, { aud })}`,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );
  const store = async (uid = 'google:bob', provider = 'anthropic') => {
    expect(
      (await request(`/keys/${provider}`, uid, 'console', 'PUT', { value: key(uid, provider) }))
        .status,
    ).toBe(200);
  };
  const grant = (
    provider = 'anthropic',
    appId = 'chordbook',
    uid = 'google:bob',
    aud = 'console',
  ) =>
    request(`/keys/${provider}/grants/${appId}`, uid, aud, 'POST', { confirm: 'allow_user_key' });
  const proxy = (uid = 'google:bob', appId = 'chordbook', provider = 'anthropic', aud = appId) =>
    request(
      `/apps/${appId}/proxy/${provider === 'anthropic' ? 'api.anthropic.com/v1/messages' : 'api.openai.com/v1/responses'}`,
      uid,
      aud,
      'POST',
      {},
    );
  return { db, request, store, grant, proxy };
}

describe.skipIf(!hasSqlite)('explicit raw-key app permissions (#504)', () => {
  it('requires consent, then injects only that end-user key, and blocks future requests after revoke', async () => {
    const s = await setup();
    await s.store();
    await s.store('gh:1');
    const sent: Headers[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        sent.push(new Headers(init.headers));
        return Response.json({ ok: true });
      }),
    );
    expect((await s.proxy()).status).toBe(403);
    expect(sent).toHaveLength(0);
    expect((await s.grant()).status).toBe(200);
    expect((await s.grant()).status).toBe(200);
    expect(s.db.prepare('SELECT count(*) AS n FROM user_key_grants').get()).toEqual({ n: 1 });
    expect((await s.proxy()).status).toBe(200);
    expect(sent[0]!.get('x-api-key')).toBe(key('google:bob'));
    expect(sent[0]!.get('x-api-key')).not.toBe(key('gh:1'));
    expect(sent[0]!.get('authorization')).toBeNull();
    const revoked = await s.request(
      '/keys/anthropic/grants/chordbook',
      'google:bob',
      'console',
      'DELETE',
    );
    expect(await revoked.json()).toMatchObject({ removed: true, granted: false });
    expect((await s.proxy()).status).toBe(403);
    expect(sent).toHaveLength(1);
  });

  it('scopes permission to user, provider, app and app audience', async () => {
    const s = await setup();
    await s.store();
    await s.store('em:carol');
    await s.store('google:bob', 'openai');
    await s.grant();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: true })),
    );
    expect((await s.proxy('em:carol')).status).toBe(403);
    expect((await s.proxy('google:bob', 'other-app')).status).toBe(403);
    expect((await s.proxy('google:bob', 'chordbook', 'openai')).status).toBe(403);
    expect((await s.proxy('google:bob', 'chordbook', 'anthropic', 'other-app')).status).toBe(403);
    await s.request('/keys/anthropic/grants/chordbook', 'em:carol', 'console', 'DELETE');
    expect((await s.proxy()).status).toBe(200);
    const status = await s.request('/keys/status?app=other-app', 'google:bob', 'chordbook');
    expect(await status.json()).toEqual({
      keys: [
        { provider: 'anthropic', granted: true },
        { provider: 'openai', granted: false },
      ],
    });
  });

  it('rejects app-audience writes, missing confirmation, connected providers, invalid and non-FAS apps', async () => {
    const s = await setup();
    await s.store();
    expect((await s.grant('anthropic', 'chordbook', 'google:bob', 'chordbook')).status).toBe(403);
    expect(
      (await s.request('/keys/anthropic/grants/chordbook', 'google:bob', 'chordbook', 'DELETE'))
        .status,
    ).toBe(403);
    expect(
      (await s.request('/keys/anthropic/grants/chordbook', 'google:bob', 'console', 'POST', {}))
        .status,
    ).toBe(400);
    expect((await s.grant('proagentstore')).status).toBe(400);
    expect((await s.grant('unknown')).status).toBe(400);
    expect((await s.grant('anthropic', 'missing-app')).status).toBe(404);
    expect((await s.grant('anthropic', 'pro-app')).status).toBe(404);
    expect((await s.grant('anthropic', 'BAD')).status).toBe(400);
    expect((await s.grant('openai')).status).toBe(409);
    expect(s.db.prepare('SELECT count(*) AS n FROM user_key_grants').get()).toEqual({ n: 0 });
  });

  it('never grants on key save, status or management-page GET, and preserves owner/console access', async () => {
    const s = await setup();
    await s.store();
    await s.store('gh:1');
    const nonowner = await s.request('/keys/status', 'google:bob', 'chordbook');
    expect(await nonowner.json()).toEqual({ keys: [{ provider: 'anthropic', granted: false }] });
    const owner = await s.request('/keys/status', 'gh:1', 'chordbook');
    expect(await owner.json()).toEqual({ keys: [{ provider: 'anthropic', granted: true }] });
    const page = await app.request('/v1/keys?app=chordbook&provider=anthropic', {}, {});
    expect(page.status).toBe(200);
    expect(s.db.prepare('SELECT count(*) AS n FROM user_key_grants').get()).toEqual({ n: 0 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: true })),
    );
    expect((await s.proxy('gh:1')).status).toBe(200);
    expect((await s.proxy('google:bob', 'chordbook', 'anthropic', 'console')).status).toBe(200);
  });

  it('reports owner access honestly when an explicit grant is removed', async () => {
    const s = await setup();
    await s.store('gh:1');
    await s.grant('anthropic', 'chordbook', 'gh:1');
    const result = await s.request('/keys/anthropic/grants/chordbook', 'gh:1', 'console', 'DELETE');
    expect(await result.json()).toMatchObject({
      removed: true,
      granted: true,
      grantSource: 'owner',
    });
    const status = await s.request('/keys/status?app=chordbook', 'gh:1');
    expect(await status.json()).toMatchObject({
      app: { id: 'chordbook' },
      keys: [{ granted: true, grantSource: 'owner' }],
    });
  });

  it('deleting a key revokes permission; replacing its value retains consent, while re-adding requires new consent', async () => {
    const s = await setup();
    await s.store();
    await s.grant();
    await s.store();
    expect(s.db.prepare('SELECT count(*) AS n FROM user_key_grants').get()).toEqual({ n: 1 });
    await s.request('/keys/anthropic', 'google:bob', 'console', 'DELETE');
    expect(s.db.prepare('SELECT count(*) AS n FROM user_key_grants').get()).toEqual({ n: 0 });
    await s.store();
    expect(await (await s.request('/keys/status', 'google:bob', 'chordbook')).json()).toEqual({
      keys: [{ provider: 'anthropic', granted: false }],
    });
  });

  it('app deletion removes permissions and stale app-scoped status cannot recreate them', async () => {
    const s = await setup();
    await s.store();
    await s.grant();
    s.db.prepare("DELETE FROM apps WHERE id='chordbook'").run();
    expect(s.db.prepare('SELECT count(*) AS n FROM user_key_grants').get()).toEqual({ n: 0 });
    expect((await s.request('/keys/status', 'google:bob', 'chordbook')).status).toBe(404);
  });

  it('account deletion removes that user permissions while retaining another user grants', async () => {
    const s = await setup();
    await s.store();
    await s.grant();
    await s.store('em:carol');
    await s.grant('anthropic', 'chordbook', 'em:carol');
    expect((await s.request('/auth/me', 'google:bob', 'console', 'DELETE')).status).toBe(200);
    expect(s.db.prepare('SELECT user_id FROM user_key_grants').all()).toEqual([
      { user_id: 'em:carol' },
    ]);
    expect((await s.request('/keys/status', 'google:bob', 'chordbook')).status).toBe(401);
  });
  it('keeps first-party key management global while app tokens cannot claim console access', async () => {
    const s = await setup();
    await s.store();
    const global = await s.request('/keys/status?app=console');
    expect(global.status).toBe(200);
    expect(await global.json()).toMatchObject({
      keys: [{ provider: 'anthropic', granted: true, grantSource: 'console' }],
    });
    const scoped = await s.request('/keys/status?app=console', 'google:bob', 'chordbook');
    expect(await scoped.json()).toEqual({ keys: [{ provider: 'anthropic', granted: false }] });
    expect(s.db.prepare('SELECT count(*) AS n FROM user_key_grants').get()).toEqual({ n: 0 });
  });
});
