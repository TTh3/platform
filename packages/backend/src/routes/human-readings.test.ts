import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { wav } from '../lib/generation-audio.testutil.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';
import { cleanupHumanReadings, HUMAN_READING_LIMITS } from './human-readings.js';
const KEY = 'a'.repeat(64);
describe.skipIf(!hasSqlite)('publisher-curated human readings', () => {
  function setup() {
    const { db, d1 } = sqliteD1();
    db.exec(`INSERT INTO users(id,github_id,github_login,created_at) VALUES ('owner',1,'alice',0),('reader',2,'bob',0),('other',3,'carol',0);
      INSERT INTO apps(id,owner_login,created_at) VALUES ('poetry','alice',0),('elsewhere','alice',0);`);
    const objects = new Map<string, Uint8Array>();
    const bucket = {
      put: async (k: string, v: Uint8Array) => {
        objects.set(k, v);
      },
      head: async (k: string) => (objects.has(k) ? {} : null),
      get: async (k: string) => {
        const v = objects.get(k);
        return v ? { body: v, arrayBuffer: async () => v.buffer } : null;
      },
      delete: async (k: string) => {
        objects.delete(k);
      },
    };
    const env = { DB: d1, GENERATED: bucket, SESSION_SIGNING_KEY: KEY };
    async function call(
      path: string,
      o: {
        user?: string | null;
        aud?: string | undefined;
        method?: string;
        json?: unknown;
        body?: BodyInit;
        headers?: Record<string, string>;
      } = {},
    ) {
      const user = o.user === undefined ? 'reader' : o.user;
      return app.request(
        `/v1/apps/poetry/readings${path}`,
        {
          method: o.method ?? 'GET',
          headers: {
            ...(user
              ? {
                  Authorization: `Bearer ${await signSession(user, KEY, { aud: o.aud ?? 'poetry' })}`,
                }
              : {}),
            ...(o.json ? { 'Content-Type': 'application/json' } : {}),
            ...o.headers,
          },
          ...(o.json ? { body: JSON.stringify(o.json) } : o.body ? { body: o.body } : {}),
        },
        env,
      );
    }
    const catalog = (hash = 'a'.repeat(64)) =>
      call('/catalog', {
        method: 'PUT',
        user: 'owner',
        json: { items: [{ key: 'ru-poem', title: 'Poem', language: 'ru', textHash: hash }] },
      });
    const submit = async (
      o: {
        consent?: string;
        audio?: Uint8Array;
        user?: string | null;
        aud?: string | undefined;
        key?: string;
      } = {},
    ) => {
      const form = new FormData();
      form.set('reader', 'B. Reader');
      form.set('textHash', 'a'.repeat(64));
      form.set('consent', o.consent ?? 'CC-BY-4.0');
      form.set('audio', new Blob([o.audio ?? wav(2)]), 'reading.wav');
      return call(`/${o.key ?? 'ru-poem'}/submissions`, {
        method: 'POST',
        body: form,
        user: o.user === undefined ? 'reader' : o.user,
        aud: o.aud,
      });
    };
    const decision = (id: string, status = 'approved', user = 'owner') =>
      call(`/${id}/review`, {
        method: 'PUT',
        user,
        json: { status, note: 'Listened to the complete reading.' },
      });
    return { db, env, objects, call, catalog, submit, decision };
  }
  it('keeps pending private, publishes only with owner approval, serves ranges, and withdraws', async () => {
    const s = setup();
    expect((await s.catalog()).status).toBe(200);
    const res = await s.submit();
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as any;
    expect((await s.call('/manifest', { user: null })).status).toBe(200);
    expect(await (await s.call('/manifest', { user: null })).json()).toEqual({ recordings: [] });
    expect((await s.call(`/${id}/audio`, { user: null })).status).toBe(401);
    expect((await s.call(`/${id}/audio`, { user: 'other' })).status).toBe(403);
    expect((await s.call(`/${id}/audio`)).status).toBe(200);
    expect((await s.decision(id, 'approved', 'reader')).status).toBe(403);
    expect((await s.decision(id)).status).toBe(200);
    const manifest = (await (await s.call('/manifest', { user: null })).json()) as any;
    expect(manifest.recordings[0]).toMatchObject({
      id,
      reader: 'B. Reader',
      license: 'CC-BY-4.0',
      status: 'approved',
    });
    expect(manifest.recordings[0]).not.toHaveProperty('user_id');
    expect(manifest.recordings[0]).not.toHaveProperty('note');
    const partial = await s.call(`/${id}/audio`, { user: null, headers: { Range: 'bytes=4-11' } });
    expect(partial.status).toBe(206);
    expect((await partial.arrayBuffer()).byteLength).toBe(8);
    expect(
      (await s.call(`/${id}/audio`, { user: null, headers: { Range: 'bytes=900000-' } })).status,
    ).toBe(416);
    expect((await s.call(`/${id}`, { method: 'DELETE', user: 'other' })).status).toBe(403);
    expect((await s.call(`/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await s.call(`/${id}/audio`, { user: null })).status).toBe(404);
    expect(s.objects.size).toBe(0);
  });
  it('rejects stale editions, malformed catalogs and oversized streamed bodies before storage', async () => {
    const s = setup();
    await s.catalog();
    const bad = await s.call('/catalog', { method: 'PUT', user: 'owner', json: { items: [null] } });
    expect(bad.status).toBe(400);
    await s.catalog('b'.repeat(64));
    expect((await s.submit()).status).toBe(409);
    const tooLarge = await s.call('/ru-poem/submissions', {
      method: 'POST',
      body: new Uint8Array(HUMAN_READING_LIMITS.bytes + 16_385),
    });
    expect(tooLarge.status).toBe(413);
    expect(s.objects.size).toBe(0);
  });
  it('limits invalid upload attempts and clears invalidated approved bytes', async () => {
    const s = setup();
    await s.catalog();
    const { id } = (await (await s.submit()).json()) as any;
    await s.decision(id);
    await s.catalog('b'.repeat(64));
    await cleanupHumanReadings(s.env as any, { expired: true });
    expect(s.objects.size).toBe(0);
    for (let i = 0; i < 19; i++) expect((await s.submit()).status).toBe(409);
    expect((await s.submit()).status).toBe(429);
  });
  it('validates audience, catalog, consent, bytes and duration', async () => {
    const s = setup();
    await s.catalog();
    expect((await s.submit({ user: null })).status).toBe(401);
    expect((await s.submit({ aud: 'elsewhere' })).status).toBe(403);
    expect((await s.submit({ key: 'unknown' })).status).toBe(404);
    expect((await s.submit({ consent: 'no' })).status).toBe(400);
    expect((await s.submit({ audio: new Uint8Array(100) })).status).toBe(400);
    expect((await s.submit({ audio: wav(0.1) })).status).toBe(400);
    expect((await s.submit({ audio: new Uint8Array(HUMAN_READING_LIMITS.bytes + 1) })).status).toBe(
      413,
    );
    expect(s.objects.size).toBe(0);
  });
  it('supersedes approved audio atomically, rejects privately and invalidates changed editions', async () => {
    const s = setup();
    await s.catalog();
    const one = (await (await s.submit()).json()) as any;
    await s.decision(one.id);
    const two = (await (await s.submit()).json()) as any;
    await s.decision(two.id);
    expect((await s.call(`/${one.id}/audio`, { user: null })).status).toBe(404);
    expect(s.objects.size).toBe(1);
    const three = (await (await s.submit()).json()) as any;
    await s.decision(three.id, 'rejected');
    expect((await s.call(`/${three.id}/audio`)).status).toBe(404);
    expect(
      ((await (await s.call('/mine')).json()) as any).recordings.find((r: any) => r.id === three.id)
        .status,
    ).toBe('rejected');
    await s.catalog('b'.repeat(64));
    expect((await s.call(`/${two.id}/audio`, { user: null })).status).toBe(404);
    expect(await (await s.call('/manifest', { user: null })).json()).toEqual({ recordings: [] });
  });
  it('bounds pending work and expires private audio, deletes user data', async () => {
    const s = setup();
    await s.catalog();
    for (let i = 0; i < 3; i++) expect((await s.submit()).status).toBe(201);
    expect((await s.submit()).status).toBe(429);
    expect(s.objects.size).toBe(3);
    s.db.exec('UPDATE human_readings SET created_at=0');
    await cleanupHumanReadings(s.env as any, { expired: true });
    expect(s.objects.size).toBe(0);
    expect((s.db.prepare('SELECT COUNT(*) n FROM human_readings').get() as any).n).toBe(0);
    const { id } = (await (await s.submit()).json()) as any;
    await s.decision(id);
    await cleanupHumanReadings(s.env as any, { userId: 'reader' });
    expect(s.objects.size).toBe(0);
    expect((await s.call(`/${id}/audio`, { user: null })).status).toBe(404);
  });
});
