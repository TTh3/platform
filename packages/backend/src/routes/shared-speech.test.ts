import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { M4A } from '../lib/generation-audio.testutil.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';
import type { Env } from '../types.js';
import { pruneSpeechRenditions } from './shared-speech.js';

const KEY = 'a'.repeat(64);
const PROFILE = 'zh-kokoro-v1-yunxi-v1';
const PREFIX = '/v1/generation/speech';
const requests = (id: string) => `/v1/apps/${id}/generation/speech/requests`;
const batch = (...texts: string[]) => ({
  clips: texts.map((text) => ({ text, profileId: PROFILE })),
});
const payload = async <T>(r: Response) => (await r.json()) as T;
type Clip = { clipId: string; state: string; review?: string; url: string };
type Job = { clipId: string; text: string; leaseToken: string };

async function setup() {
  const { db, d1 } = sqliteD1();
  db.exec(`
    INSERT INTO users (id, github_id, github_login, created_at) VALUES
      ('speaker', 1, 'speaker', 0), ('alice', 2, 'alice', 0), ('bob', 3, 'bob', 0);
    INSERT INTO apps (id, owner_login, created_at) VALUES ('sayback', 'alice', 0), ('dialogue', 'bob', 0);
  `);
  const objects = new Map<string, Uint8Array>();
  const env = {
    DB: d1,
    SESSION_SIGNING_KEY: KEY,
    ADMIN_USER_IDS: 'speaker',
    GENERATED: {
      async put(key: string, bytes: Uint8Array) {
        objects.set(key, bytes);
      },
      async get(key: string) {
        const bytes = objects.get(key);
        return bytes ? { body: bytes, size: bytes.length } : null;
      },
      async delete(keys: string[]) {
        for (const key of keys) objects.delete(key);
      },
    },
  } as unknown as Env;
  const alice = await signSession('alice', KEY, { aud: 'sayback' });
  const bob = await signSession('bob', KEY, { aud: 'dialogue' });
  const operator = await signSession('speaker', KEY, { aud: 'console' });
  const request = (path: string, init?: RequestInit) => app.request(path, init, env);
  const json = (path: string, body: unknown, token?: string, method = 'POST') =>
    request(path, {
      method,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
      },
    });
  const claim = () => json(`${PREFIX}/claim`, { profileId: PROFILE }, operator);
  return { db, env, objects, request, json, claim, alice, bob, operator };
}

describe.skipIf(!hasSqlite)('shared speech', () => {
  it('records a retry and a terminal failure for only the apps requesting the clip', async () => {
    const { env, request, json, claim, alice, operator } = await setup();
    await json(requests('sayback'), batch('你好'), alice);
    const { job } = await payload<{ job: Job }>(await claim());
    const send = (stage: string) =>
      request(`${PREFIX}/${job.clipId}/report`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operator}`,
          'X-Lease-Token': job.leaseToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ stage, message: 'Audio burst at 0.61 s' }),
      });
    expect((await send('retrying')).status).toBe(204);
    expect((await send('failed')).status).toBe(204);
    expect((await send('failed')).status).toBe(403);
    expect((await claim()).status).toBe(200); // The failed lease no longer holds up the queue.
    const activities = async (id: string, user: string) => {
      const token = await signSession(user, KEY, { aud: 'console' });
      return payload<{ events: unknown[] }>(
        await request(`/v1/apps/${id}/generation/activity?problems=1`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
    };
    expect((await activities('sayback', 'alice')).events).toMatchObject([
      { message: 'failed', contributor: null },
      { message: 'retrying', contributor: null },
    ]);
    expect((await activities('dialogue', 'bob')).events).toEqual([]);
    const admins = await app.request(
      '/v1/generation/activity?problems=1',
      {
        headers: { Authorization: `Bearer ${operator}` },
      },
      env,
    );
    expect(await admins.json()).toMatchObject({
      events: [{ message: 'failed', contributor: 'speaker' }, { message: 'retrying' }],
    });
  });

  it('resolves canonical text across apps and queues each clip once', async () => {
    const { db, json, request, alice, bob } = await setup();
    const lookup = await json(`${PREFIX}/lookup`, batch('你好', '你好？'));
    const { clips: initial } = await payload<{ clips: [Clip, Clip] }>(lookup);
    expect(initial[0].state).toBe('missing');
    expect(initial[0].clipId).not.toBe(initial[1].clipId);
    expect(db.prepare('SELECT count(*) AS count FROM speech_clips').get()).toMatchObject({
      count: 0,
    });
    expect((await json(requests('sayback'), batch('你好'), bob)).status).toBe(403);
    expect((await json(requests('sayback'), batch('你好'))).status).toBe(401);
    const fromSayback = await json(
      requests('sayback'),
      batch(' 你好 ', '你好', 'cafe\u0301'),
      alice,
    );
    expect(fromSayback.status).toBe(200);
    const { clips } = await payload<{ clips: Clip[] }>(fromSayback);
    expect(clips[0]).toEqual({ clipId: initial[0].clipId, state: 'pending' });
    expect(clips[1]).toEqual(clips[0]);
    const fromDialogue = await json(requests('dialogue'), batch('你好', 'café'), bob);
    expect(await fromDialogue.json()).toEqual({ clips: [clips[0], clips[2]] });
    expect(db.prepare('SELECT count(*) AS count FROM speech_clips').get()).toMatchObject({
      count: 2,
    });
    expect(db.prepare('SELECT count(*) AS count FROM speech_requests').get()).toMatchObject({
      count: 4,
    });
    expect((await request(`${PREFIX}/${initial[1].clipId}`)).status).toBe(404);
    expect((await json(`${PREFIX}/lookup`, batch('诗\n歌'))).status).toBe(400);
  });

  it('enforces new-job budgets for a whole batch while allowing reuse at the cap', async () => {
    const { db, alice, bob, json } = await setup();
    const insert = db.prepare(
      'INSERT INTO speech_clips (id, profile_id, text, queued_by_app, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < 249; i++) insert.run(String(i), PROFILE, '字', 'sayback', Date.now());
    expect((await json(requests('sayback'), batch('甲', '乙'), alice)).status).toBe(429);
    expect(db.prepare('SELECT count(*) AS count FROM speech_clips').get()).toMatchObject({
      count: 249,
    });
    expect((await json(requests('sayback'), batch('你好'), alice)).status).toBe(200);
    expect((await json(requests('sayback'), batch('你好'), alice)).status).toBe(200);
    expect((await json(requests('sayback'), batch('乙'), alice)).status).toBe(429);
    expect((await json(requests('dialogue'), batch('你好'), bob)).status).toBe(200);
  });

  it('publishes one reviewed rendition for both apps and withdraws it across the catalog', async () => {
    const { db, env, objects, request, json, claim, alice, bob, operator } = await setup();
    const text = '你'.repeat(180); // The fixture is 70 seconds of AAC-in-MP4.
    await json(requests('sayback'), batch(text), alice);
    await json(requests('dialogue'), batch(text), bob);
    expect((await json(`${PREFIX}/claim`, { profileId: PROFILE }, alice)).status).toBe(403);
    const { job } = await payload<{ job: Job }>(await claim());
    expect(job.text).toBe(text);
    expect((await claim()).status).toBe(204);
    const submit = (bytes: Uint8Array<ArrayBuffer>, token = job.leaseToken) =>
      request(`${PREFIX}/${job.clipId}/result`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${operator}`,
          'Content-Type': 'audio/mp4',
          'X-Lease-Token': token,
        },
        body: bytes,
      });
    expect((await submit(M4A, 'b'.repeat(64))).status).toBe(403);
    expect((await submit(new Uint8Array([1, 2]))).status).toBe(422);
    const result = await submit(M4A);
    expect(result.status).toBe(201);
    const { renditionId } = await payload<{ renditionId: string }>(result);
    expect((await submit(M4A)).status).toBe(403);
    expect(objects.size).toBe(1);
    const lookup = async () =>
      (await payload<{ clips: Clip[] }>(await json(`${PREFIX}/lookup`, batch(text)))).clips[0]!;
    const ready = await lookup();
    expect(ready).toMatchObject({
      clipId: job.clipId,
      state: 'ready',
      review: 'unreviewed',
      durationMs: 70_000,
    });
    const reused = await json(requests('dialogue'), batch(text), bob);
    expect(await reused.json()).toEqual({ clips: [ready] });
    expect((await request(ready.url)).status).toBe(200);
    db.exec("DELETE FROM apps WHERE id = 'sayback'");
    expect((await request(ready.url)).status).toBe(200);
    const review = (action: string) =>
      json(`${PREFIX}/${job.clipId}/review`, { renditionId, action }, operator, 'PUT');
    expect((await review('review')).status).toBe(204);
    expect((await lookup()).review).toBe('reviewed');
    expect((await review('regenerate')).status).toBe(204);
    expect((await review('review')).status).toBe(409);
    expect((await request(ready.url)).status).toBe(404);
    expect((await lookup()).state).toBe('pending');
    await pruneSpeechRenditions(env, Date.now() + 86_400_001);
    expect(objects.size).toBe(0);
    const next = await claim();
    expect((await payload<{ job: Job }>(next)).job.clipId).toBe(job.clipId);
  });

  it('retries expired leases and skips queued clips without an active requester', async () => {
    const { db, json, claim, alice } = await setup();
    await json(requests('sayback'), batch('你好'), alice);
    for (let i = 0; i < 3; i++) {
      expect((await claim()).status).toBe(200);
      db.exec('UPDATE speech_clips SET lease_until = 1');
    }
    const pending = await json(`${PREFIX}/lookup`, batch('你好'));
    const [clip] = (await payload<{ clips: Clip[] }>(pending)).clips;
    expect(clip?.state).toBe('unavailable');
    expect((await claim()).status).toBe(204);
    await json(requests('sayback'), batch('再见'), alice);
    db.exec("DELETE FROM apps WHERE id = 'sayback'");
    expect((await claim()).status).toBe(204);
  });
});
