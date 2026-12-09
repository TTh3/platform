import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { signSession } from '../lib/session.js';

const SIGNING_KEY = 'a'.repeat(64);

function fakeDB(
  capture: { batched?: string[]; events?: string[] } = {},
  readings: Array<{ id: string; object_key: string }> = [],
) {
  return {
    prepare: (sql: string) => {
      const trimmed = sql.replace(/\s+/g, ' ').trim();
      const stmt = {
        _sql: trimmed,
        bind: (..._a: unknown[]) => stmt,
        first: async () =>
          trimmed.includes('FROM users')
            ? {
                id: 'u1',
                github_login: 'alice',
                avatar_url: null,
                display_name: null,
                email: null,
                date_of_birth: null,
                sessions_valid_after: 0,
              }
            : null,
        run: async () => {
          capture.events?.push(trimmed);
          return { meta: { changes: 1 } };
        },
        all: async () => ({ results: trimmed.includes('FROM human_readings') ? readings : [] }),
      };
      return stmt;
    },
    batch: async (stmts: Array<{ _sql: string }>) => {
      capture.events?.push('delete account batch');
      capture.batched = stmts.map((s) => s._sql);
      return stmts.map(() => ({ meta: { changes: 1 } }));
    },
  } as unknown as D1Database;
}

function env(db: D1Database) {
  return { DB: db, SESSION_SIGNING_KEY: SIGNING_KEY };
}

describe('DELETE /v1/auth/me', () => {
  it('revokes and removes attributed human audio before deleting the account', async () => {
    const capture: { batched?: string[]; events: string[] } = { events: [] };
    const token = await signSession('u1', SIGNING_KEY, { aud: 'console' });
    const res = await app.request(
      '/v1/auth/me',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      {
        ...env(fakeDB(capture, [{ id: 'reading1', object_key: 'h/poetry/reading1' }])),
        GENERATED: {
          delete: async (key: string) => capture.events.push(`remove audio ${key}`),
        } as unknown as R2Bucket,
      },
    );
    expect(res.status).toBe(200);
    const revoked = capture.events.findIndex((sql) => sql.startsWith('UPDATE human_readings'));
    const removed = capture.events.indexOf('remove audio h/poetry/reading1');
    expect(revoked).toBeGreaterThanOrEqual(0);
    expect(removed).toBeGreaterThan(revoked);
    expect(capture.events.indexOf('delete account batch')).toBeGreaterThan(removed);
  });

  it('retains the account for cleanup retry if its human audio cannot be removed', async () => {
    const capture: { batched?: string[] } = {};
    const token = await signSession('u1', SIGNING_KEY, { aud: 'console' });
    const res = await app.request(
      '/v1/auth/me',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      {
        ...env(fakeDB(capture, [{ id: 'reading1', object_key: 'h/poetry/reading1' }])),
        GENERATED: {
          delete: async () => {
            throw new Error('audio storage offline');
          },
        } as unknown as R2Bucket,
      },
    );
    expect(res.status).toBe(500);
    expect(capture.batched).toBeUndefined();
  });

  it('401s without auth', async () => {
    const res = await app.request('/v1/auth/me', { method: 'DELETE' }, env(fakeDB()));
    expect(res.status).toBe(401);
  });

  it('403s an app-scoped session: deletion is a console action (#495)', async () => {
    const capture: { batched?: string[] } = {};
    const token = await signSession('u1', SIGNING_KEY, { aud: 'chess' });
    const res = await app.request(
      '/v1/auth/me',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      env(fakeDB(capture)),
    );
    expect(res.status).toBe(403);
    expect(capture.batched).toBeUndefined();
  });

  it('deletes the user + personal data across the expected tables', async () => {
    const capture: { batched?: string[] } = {};
    const token = await signSession('u1', SIGNING_KEY, { aud: 'console' });
    const res = await app.request(
      '/v1/auth/me',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      env(fakeDB(capture)),
    );
    expect(res.status).toBe(200);
    const joined = (capture.batched ?? []).join(' | ');
    // Every user-scoped table must be swept, and the users row deleted last.
    for (const t of [
      'DELETE FROM user_key_grants',
      'DELETE FROM user_api_keys',
      'DELETE FROM app_oauth_grants',
      'DELETE FROM kv',
      'DELETE FROM friendships',
      'DELETE FROM app_roles',
      'DELETE FROM documents',
      'DELETE FROM app_logs',
      'DELETE FROM push_subscriptions',
      'DELETE FROM push_schedules',
      'DELETE FROM app_votes',
      'DELETE FROM content_reports',
      'DELETE FROM idea_builders',
      'DELETE FROM agent_sessions',
      'DELETE FROM complimentary_grants',
      'DELETE FROM users',
    ]) {
      expect(joined).toContain(t);
    }
    expect(capture.batched?.[capture.batched.length - 1]).toContain('DELETE FROM users');
  });
});

describe('deletion is not undone by the synthetic-user fallback', () => {
  // A DB with no users row (as after DELETE /v1/auth/me).
  const emptyDB = {
    prepare: () => {
      const stmt = {
        bind: (..._a: unknown[]) => stmt,
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 0 } }),
      };
      return stmt;
    },
  } as unknown as D1Database;

  it('rejects a FAS-native token whose account row is gone (no resurrection)', async () => {
    const token = await signSession('gh:1', SIGNING_KEY, { aud: 'console' });
    const res = await app.request(
      '/v1/apps/mine',
      { headers: { Authorization: `Bearer ${token}` } },
      env(emptyDB),
    );
    expect(res.status).toBe(401);
  });

  it('still synthesizes a cross-store (cred:*) user with no FAS row on an app route', async () => {
    const token = await signSession('cred:pas-user', SIGNING_KEY, { aud: 'chess' });
    const res = await app.request(
      '/v1/apps/chess/kv',
      { headers: { Authorization: `Bearer ${token}` } },
      env(emptyDB),
    );
    // Authenticated; the empty DB then has no such app.
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
  });
});
