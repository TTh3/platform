import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';
import type { Env } from '../types.js';

interface AppRow {
  id: string;
  owner_login: string;
  owner_id: string;
  created_at: number;
  category: string | null;
  type: string | null;
  oneliner: string | null;
  repo: string | null;
  demo: string | null;
}

interface UserRow {
  id: string;
  github_login: string;
  avatar_url: string | null;
  display_name: string | null;
  email: string | null;
}

const SIGNING_KEY = 'a'.repeat(64);

function fakeDB(rows: { apps?: AppRow[]; users?: UserRow[] } = {}): D1Database {
  const apps = rows.apps ?? [];
  const users = rows.users ?? [];
  return {
    prepare: (sql: string) => {
      const trimmed = sql.replace(/\s+/g, ' ').trim();
      let bound: unknown[] = [];
      const stmt: Partial<D1PreparedStatement> = {
        bind: (...args: unknown[]) => {
          bound = args;
          return stmt as D1PreparedStatement;
        },
        first: async <T>() => {
          if (trimmed.startsWith('SELECT id, github_login, avatar_url')) {
            const id = bound[0];
            const u = users.find((x) => x.id === id);
            return (u ?? null) as T | null;
          }
          return null as T | null;
        },
        all: async <T>() => {
          if (trimmed.startsWith('SELECT id, owner_login, created_at')) {
            const owner = bound[0];
            const matching = apps.filter((a) => a.owner_id === owner);
            return {
              results: matching as unknown as T[],
              success: true,
              meta: {},
            } as unknown as D1Result<T>;
          }
          if (trimmed.startsWith('SELECT id, owner_login FROM apps')) {
            return {
              results: apps as unknown as T[],
              success: true,
              meta: {},
            } as unknown as D1Result<T>;
          }
          return {
            results: [] as unknown as T[],
            success: true,
            meta: {},
          } as unknown as D1Result<T>;
        },
      };
      return stmt as D1PreparedStatement;
    },
  } as unknown as D1Database;
}

function baseEnv(db: D1Database): Env {
  return {
    DB: db,
    ROOM: {} as DurableObjectNamespace,
    ACCOUNT_LIVE: {} as DurableObjectNamespace,
    GITHUB_CLIENT_ID: 'cid',
    GITHUB_CLIENT_SECRET: 'csec',
    SESSION_SIGNING_KEY: SIGNING_KEY,
  };
}

async function makeAuthHeader(uid = 'gh:1'): Promise<string> {
  const token = await signSession(uid, SIGNING_KEY, { aud: 'console' });
  return `Bearer ${token}`;
}

describe('GET /v1/apps/mine', () => {
  it('401s when no Authorization header is sent', async () => {
    const res = await app.request('/v1/apps/mine', {}, baseEnv(fakeDB()));
    expect(res.status).toBe(401);
  });

  it('returns empty list when the user has no apps', async () => {
    const env = baseEnv(
      fakeDB({
        users: [
          { id: 'gh:1', github_login: 'alice', avatar_url: null, display_name: null, email: null },
        ],
        apps: [],
      }),
    );
    const res = await app.request(
      '/v1/apps/mine',
      { headers: { Authorization: await makeAuthHeader() } },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { apps: unknown[] };
    expect(body.apps).toEqual([]);
  });

  it('returns only apps owned by the authenticated user', async () => {
    const env = baseEnv(
      fakeDB({
        users: [
          { id: 'gh:1', github_login: 'alice', avatar_url: null, display_name: null, email: null },
        ],
        apps: [
          {
            id: 'tip',
            owner_login: 'alice',
            owner_id: 'gh:1',
            created_at: 1700000000000,
            category: 'Finance',
            type: 'standalone',
            oneliner: 'Tip calculator',
            repo: null,
            demo: null,
          },
          {
            id: 'counter',
            owner_login: 'alice',
            owner_id: 'gh:1',
            created_at: 1700000010000,
            category: 'Utilities',
            type: 'standalone',
            oneliner: 'Counter',
            repo: null,
            demo: null,
          },
          {
            id: 'someone-else',
            owner_login: 'bob',
            owner_id: 'gh:2',
            created_at: 1700000005000,
            category: 'Strategy',
            type: 'standalone',
            oneliner: 'Other',
            repo: null,
            demo: null,
          },
        ],
      }),
    );
    const res = await app.request(
      '/v1/apps/mine',
      { headers: { Authorization: await makeAuthHeader() } },
      env,
    );
    const body = (await res.json()) as { apps: { id: string; ownerLogin: string }[] };
    expect(body.apps).toHaveLength(2);
    expect(body.apps.every((a) => a.ownerLogin === 'alice')).toBe(true);
    const ids = body.apps.map((a) => a.id).sort();
    expect(ids).toEqual(['counter', 'tip']);
  });

  it('synthesizes appUrl + repoUrl in camelCase output shape', async () => {
    const env = baseEnv(
      fakeDB({
        users: [
          { id: 'gh:1', github_login: 'alice', avatar_url: null, display_name: null, email: null },
        ],
        apps: [
          {
            id: 'chess',
            owner_login: 'alice',
            owner_id: 'gh:1',
            created_at: 1700000000000,
            category: 'Strategy',
            type: 'connected',
            oneliner: 'Two-player chess',
            repo: 'https://github.com/alice/chess',
            demo: 'https://demo.chess.example',
          },
        ],
      }),
    );
    const res = await app.request(
      '/v1/apps/mine',
      { headers: { Authorization: await makeAuthHeader() } },
      env,
    );
    const body = (await res.json()) as {
      apps: Array<Record<string, unknown>>;
    };
    const a = body.apps[0]!;
    expect(a.id).toBe('chess');
    expect(a.appUrl).toBe('https://chess.freeappstore.online');
    expect(a.repoUrl).toBe('https://github.com/alice/chess');
    // Snake_case fields must NOT leak through.
    expect(a.owner_login).toBeUndefined();
    expect(a.created_at).toBeUndefined();
    // Aliased fields ARE present.
    expect(a.ownerLogin).toBe('alice');
    expect(a.createdAt).toBe(1700000000000);
  });

  it('falls back to canonical org repoUrl when repo is null', async () => {
    const env = baseEnv(
      fakeDB({
        users: [
          { id: 'gh:1', github_login: 'alice', avatar_url: null, display_name: null, email: null },
        ],
        apps: [
          {
            id: 'tip',
            owner_login: 'alice',
            owner_id: 'gh:1',
            created_at: 1700000000000,
            category: 'Finance',
            type: 'standalone',
            oneliner: 'tip',
            repo: null,
            demo: null,
          },
        ],
      }),
    );
    const res = await app.request(
      '/v1/apps/mine',
      { headers: { Authorization: await makeAuthHeader() } },
      env,
    );
    const body = (await res.json()) as { apps: Array<{ repoUrl: string }> };
    expect(body.apps[0]!.repoUrl).toBe('https://github.com/freeappstore-online/tip');
  });
});

describe('GET /v1/apps/creators', () => {
  const row = (id: string, owner: string): AppRow => ({
    id,
    owner_login: owner,
    owner_id: `gh:${owner}`,
    created_at: 0,
    category: null,
    type: null,
    oneliner: null,
    repo: null,
    demo: null,
  });

  it('returns the public id→owner map with no auth', async () => {
    const env = baseEnv(
      fakeDB({ apps: [row('typeflow', 'abid8195'), row('snowman', 'dawsonhuang0')] }),
    );
    const res = await app.request('/v1/apps/creators', {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { creators: Record<string, string> };
    expect(body.creators).toEqual({ typeflow: 'abid8195', snowman: 'dawsonhuang0' });
  });
});

describe.skipIf(!hasSqlite)('GET /v1/apps/:id/deploy-status', () => {
  const setup = () => {
    const { db, d1 } = sqliteD1();
    const user = db.prepare(
      'INSERT INTO users (id, github_id, github_login, avatar_url, created_at) VALUES (?, ?, ?, NULL, 0)',
    );
    user.run('gh:1', 1, 'alice');
    user.run('gh:2', 2, 'bob');
    db.prepare('INSERT INTO apps (id, owner_login, created_at) VALUES (?, ?, 0)').run(
      'timer',
      'Alice',
    );
    const admin = {
      fetch: async () =>
        new Response(JSON.stringify({ status: 'completed', conclusion: 'success' }), {
          headers: { 'content-type': 'application/json' },
        }),
    } as unknown as Fetcher;
    return {
      DB: d1,
      SESSION_SIGNING_KEY: SIGNING_KEY,
      ADMIN: admin,
      ADMIN_PROVISION_TOKEN: 't',
    } as unknown as Env;
  };
  const get = async (uid: string, env: Env) =>
    app.request(
      '/v1/apps/timer/deploy-status',
      {
        headers: {
          Authorization: `Bearer ${await signSession(uid, SIGNING_KEY, { aud: 'console' })}`,
        },
      },
      env,
    );

  it('matches a mixed-case owner_login to the owner (#442)', async () => {
    const res = await get('gh:1', setup());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'completed', conclusion: 'success' });
  });

  it('403s a non-owner', async () => {
    expect((await get('gh:2', setup())).status).toBe(403);
  });
});
