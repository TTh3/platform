import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';
import { REPORT_LIMITS } from './reports.js';

const KEY = 'a'.repeat(64);

describe.skipIf(!hasSqlite)('content reports (#894)', () => {
  function setup() {
    const { db, d1 } = sqliteD1();
    db.exec(`INSERT INTO users (id, github_id, github_login, email, created_at) VALUES
        ('u1', 1, 'alice', 'alice@example.com', 0), ('u2', 2, 'bob', 'bob@example.com', 0), ('u3', 3, 'carol', NULL, 0);
      INSERT INTO apps (id, owner_login, created_at) VALUES ('poetry', 'alice', 0), ('other', 'alice', 0);
      INSERT INTO generation_sets (id, app_id, kind, model, model_version, params, formats, max_bytes, replicas, created_by, created_at)
        VALUES ('s1', 'poetry', 'tts', 'kokoro', 'v1', '{}', '["audio/wav"]', 1000, 1, 'u1', 0);
      INSERT INTO generation_jobs (id, set_id, app_id, key, input, status, created_at)
        VALUES ('j1', 's1', 'poetry', 'enchiridion/4', 'x', 'accepted', 0), ('j2', 's1', 'poetry', 'enchiridion/5', 'x', 'open', 0);`);
    const call = async (
      path: string,
      o: {
        user?: string | null;
        aud?: string;
        method?: string;
        json?: unknown;
        admins?: string;
      } = {},
    ) => {
      const { user = 'u2', aud = 'poetry', method = 'GET' } = o;
      const headers: Record<string, string> = {};
      if (user) headers.Authorization = `Bearer ${await signSession(user, KEY, { aud })}`;
      if (o.json !== undefined) headers['content-type'] = 'application/json';
      const res = await app.request(
        `/v1${path}`,
        { method, headers, ...(o.json === undefined ? {} : { body: JSON.stringify(o.json) }) },
        { DB: d1, SESSION_SIGNING_KEY: KEY, ADMIN_GITHUB_LOGINS: o.admins } as unknown as Record<
          string,
          unknown
        >,
      );
      return { res, body: (await res.json().catch(() => null)) as Record<string, any> | null };
    };
    return { db, call };
  }
  const report = (contentId: string, reason = 'wrong') => ({ json: { contentId, reason } });

  it('refuses a signed-out report and one from another app session', async () => {
    const { call } = setup();
    expect(
      (await call('/apps/poetry/reports', { method: 'POST', user: null, ...report('a') })).res
        .status,
    ).toBe(401);
    expect(
      (await call('/apps/poetry/reports', { method: 'POST', aud: 'other', ...report('a') })).res
        .status,
    ).toBe(403);
  });

  it('validates the body and the app', async () => {
    const { call } = setup();
    const post = (path: string, json: unknown) => call(path, { method: 'POST', json });
    expect((await post('/apps/poetry/reports', { reason: 'wrong' })).res.status).toBe(400);
    expect(
      (await post('/apps/poetry/reports', { contentId: 'a', reason: 'spam' })).res.status,
    ).toBe(400);
    expect(
      (
        await post('/apps/poetry/reports', {
          contentId: 'a',
          reason: 'wrong',
          note: 'x'.repeat(501),
        })
      ).res.status,
    ).toBe(400);
    expect(
      (
        await call('/apps/nope/reports', {
          method: 'POST',
          aud: 'console',
          json: { contentId: 'a', reason: 'wrong' },
        })
      ).res.status,
    ).toBe(404);
  });

  it('dedupes a repeat of an open report, and allows a new one after it is closed', async () => {
    const { db, call } = setup();
    const post = () => call('/apps/poetry/reports', { method: 'POST', ...report('a') });
    expect((await post()).body).toEqual({ ok: true, duplicate: false });
    expect((await post()).body).toEqual({ ok: true, duplicate: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM content_reports').get()).toEqual({ n: 1 });
    await call('/apps/poetry/reports/decision', {
      method: 'PUT',
      user: 'u1',
      aud: 'console',
      json: { contentId: 'a', status: 'dismissed' },
    });
    expect((await post()).body).toEqual({ ok: true, duplicate: false });
  });

  it('rate-limits per user and app', async () => {
    const { call } = setup();
    for (let i = 0; i < REPORT_LIMITS.perUserAppHour; i++)
      expect(
        (await call('/apps/poetry/reports', { method: 'POST', ...report(`i${i}`) })).res.status,
      ).toBe(200);
    const over = await call('/apps/poetry/reports', { method: 'POST', ...report('more') });
    expect(over.res.status).toBe(429);
    expect(over.res.headers.get('Retry-After')).toBe('3600');
    expect(
      (await call('/apps/poetry/reports', { method: 'POST', user: 'u3', ...report('more') })).res
        .status,
    ).toBe(200);
    expect(
      (await call('/apps/other/reports', { method: 'POST', aud: 'other', ...report('more') })).res
        .status,
    ).toBe(200);
  });

  it('shows the owner open reports grouped by item, with logins and no email', async () => {
    const { db, call } = setup();
    db.exec(`INSERT INTO generation_artifacts (job_id, set_id, app_id, key, submission_id, user_id, device_kind, attestation, object_key, bytes, content_type, sha256, model, model_version, accepted_at)
      VALUES ('j1', 's1', 'poetry', 'enchiridion/4', 'sub', 'u2', 'web', 'none', 'o', 1, 'audio/wav', 'abc', 'kokoro', 'v1', 0)`);
    await call('/apps/poetry/reports', {
      method: 'POST',
      json: { contentId: 'enchiridion/4', contentType: 'audio', reason: 'wrong', note: 'garbled' },
    });
    await call('/apps/poetry/reports', {
      method: 'POST',
      user: 'u3',
      ...report('enchiridion/4', 'poor_quality'),
    });
    await call('/apps/poetry/reports', { method: 'POST', ...report('enchiridion/5', 'offensive') });
    const { res, body } = await call('/apps/poetry/reports', { user: 'u1', aud: 'console' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(body)).not.toContain('@example.com');
    const [first, second] = body!.reports;
    expect(first).toMatchObject({
      contentId: 'enchiridion/4',
      contentType: 'audio',
      count: 2,
      reasons: { wrong: 1, poor_quality: 1 },
      generation: { jobId: 'j1' },
    });
    expect(first.items.map((i: any) => i.reporter).sort()).toEqual(['bob', 'carol']);
    expect(first.items.find((i: any) => i.reporter === 'bob').note).toBe('garbled');
    expect(second).toMatchObject({ contentId: 'enchiridion/5', count: 1, generation: null });
  });

  it('lets only the owner, on a console session, read and decide', async () => {
    const { call } = setup();
    await call('/apps/poetry/reports', { method: 'POST', ...report('a') });
    expect((await call('/apps/poetry/reports', { user: 'u2', aud: 'console' })).res.status).toBe(
      403,
    );
    expect((await call('/apps/poetry/reports', { user: 'u1', aud: 'poetry' })).res.status).toBe(
      403,
    );
    const bad = await call('/apps/poetry/reports/decision', {
      method: 'PUT',
      user: 'u1',
      aud: 'console',
      json: { contentId: 'a', status: 'open' },
    });
    expect(bad.res.status).toBe(400);
    const ok = await call('/apps/poetry/reports/decision', {
      method: 'PUT',
      user: 'u1',
      aud: 'console',
      json: { contentId: 'a', status: 'resolved' },
    });
    expect(ok.body).toEqual({ closed: 1 });
    expect((await call('/apps/poetry/reports', { user: 'u1', aud: 'console' })).body).toEqual({
      reports: [],
    });
  });

  it('lists open reports across apps to admins only (#948)', async () => {
    const { call } = setup();
    await call('/apps/poetry/reports', { method: 'POST', ...report('a') });
    await call('/apps/other/reports', {
      method: 'POST',
      aud: 'other',
      ...report('b', 'offensive'),
    });
    expect((await call('/admin/reports', { user: 'u2', aud: 'console' })).res.status).toBe(403);
    const { res, body } = await call('/admin/reports', {
      user: 'u1',
      aud: 'console',
      admins: 'alice',
    });
    expect(res.status).toBe(200);
    expect(
      body!.reports
        .map((r: Record<string, string>) => [r.app_id, r.content_id, r.reason, r.reporter])
        .sort(),
    ).toEqual([
      ['other', 'b', 'offensive', 'bob'],
      ['poetry', 'a', 'wrong', 'bob'],
    ]);
    const bad = await call('/admin/reports?status=x', {
      user: 'u1',
      aud: 'console',
      admins: 'alice',
    });
    expect(bad.res.status).toBe(400);
  });
});
