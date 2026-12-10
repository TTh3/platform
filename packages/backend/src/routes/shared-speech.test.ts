import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { M4A } from '../lib/generation-audio.testutil.js';
import { GENERATION_MODELS } from '../lib/generation-models.js';
import { nativeHash } from '../lib/native-companion.js';
import { signSession } from '../lib/session.js';
import { publishSpeechGeneration, syncSpeechGeneration } from '../lib/shared-speech-generation.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';
import type { Env } from '../types.js';
import { pruneSpeechRenditions } from './shared-speech.js';

const KEY = 'a'.repeat(64);
const DEVICE = `ndev_${'b'.repeat(64)}`;
const OTHER_DEVICE = `ndev_${'c'.repeat(64)}`;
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
  for (const [id, user, token] of [
    ['phone', 'alice', DEVICE],
    ['desktop', 'bob', OTHER_DEVICE],
  ]) {
    db.prepare(
      'INSERT INTO native_devices (id, user_id, label, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, 0, ?)',
    ).run(id, user, id, await nativeHash(token!), Date.now() + 86_400_000);
  }
  const objects = new Map<string, Uint8Array>();
  const env = {
    DB: d1,
    SESSION_SIGNING_KEY: KEY,
    ADMIN_USER_IDS: 'speaker',
    GENERATED: {
      async put(key: string, bytes: Uint8Array | ArrayBuffer | string) {
        objects.set(
          key,
          typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes),
        );
      },
      async get(key: string) {
        const bytes = objects.get(key);
        return bytes
          ? { body: bytes, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer }
          : null;
      },
      async delete(keys: string | string[]) {
        for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
      },
    },
  } as unknown as Env;
  const alice = await signSession('alice', KEY, { aud: 'sayback' });
  const bob = await signSession('bob', KEY, { aud: 'dialogue' });
  const operator = await signSession('speaker', KEY, { aud: 'console' });
  const background: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => background.push(p),
    passThroughOnException() {},
    props: {},
  };
  const request = (path: string, init?: RequestInit) =>
    app.request(path, init, env, ctx as unknown as ExecutionContext);
  const settled = () => Promise.all(background.splice(0));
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
  const nativeClaim = (
    appId: string,
    token = DEVICE,
    models = [{ model: 'kokoro', modelVersion: 'v1.0' }],
  ) => json(`/v1/apps/${appId}/generation/claim`, { models }, token);
  const nativeSubmit = (appId: string, job: { id: string; leaseToken: string }, token = DEVICE) => {
    const body = new FormData();
    body.set('file', new Blob([M4A], { type: 'audio/mp4' }), 'clip.m4a');
    return request(`/v1/apps/${appId}/generation/jobs/${job.id}/result`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'X-Lease-Token': job.leaseToken },
      body,
    });
  };
  return {
    db,
    env,
    objects,
    request,
    json,
    claim,
    alice,
    bob,
    operator,
    settled,
    nativeClaim,
    nativeSubmit,
  };
}

describe.skipIf(!hasSqlite)('shared speech', () => {
  afterEach(() => vi.restoreAllMocks());

  it('browses publicly with literal search, filters, stable cursors and global counts', async () => {
    const s = await setup();
    const ids = [1, 2, 3, 4, 5].map((n) => n.toString(16).padStart(64, '0'));
    for (const [i, id] of ids.entries()) {
      s.db
        .prepare(`INSERT INTO speech_clips
        (id, profile_id, text, queued_by_app, created_at, attempts, lease_until)
        VALUES (?, ?, ?, 'sayback', ?, ?, ?)`)
        .run(
          id,
          i === 4 ? 'other-profile' : PROFILE,
          i === 0 ? 'Hello 100%_ café' : `Hello ${i}`,
          1000 + i,
          i === 2 || i === 3 ? 3 : 0,
          i === 3 ? Date.now() + 60_000 : null,
        );
      if (i !== 4) s.db.prepare('INSERT INTO speech_requests VALUES (?, ?)').run('sayback', id);
    }
    s.db
      .prepare(`INSERT INTO speech_renditions
      (id, clip_id, sha256, duration_ms, created_at, created_by)
      VALUES ('take', ?, 'hash', 1200, 0, 'speaker')`)
      .run(ids[0]);
    s.db.prepare("UPDATE speech_clips SET rendition_id = 'take' WHERE id = ?").run(ids[0]);
    const counts = { total: 5, ready: 1, pending: 2, unavailable: 2 };
    const firstResponse = await s.request(`${PREFIX}?limit=2`);
    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers.get('Cache-Control')).toBe('public, max-age=30');
    const first = await payload<{ clips: Clip[]; nextCursor: string; counts: unknown }>(
      firstResponse,
    );
    expect(first.counts).toEqual(counts);
    expect(first.clips.map((c) => c.clipId)).toEqual(ids.slice(0, 2));
    expect(first.clips[0]).toMatchObject({
      text: 'Hello 100%_ café',
      profileId: PROFILE,
      createdAt: 1000,
      state: 'ready',
      url: `${PREFIX}/${ids[0]}/audio/take.m4a`,
    });
    expect(first.nextCursor).toBe(ids[1]);
    const last = await payload<{ clips: Clip[]; nextCursor: string | null }>(
      await s.request(`${PREFIX}?cursor=${first.nextCursor}&limit=100`),
    );
    expect(last.clips.map((c) => c.clipId)).toEqual(ids.slice(2));
    expect(last.nextCursor).toBeNull();
    for (const [query, expected] of [
      ['q=100%25_', [ids[0]]],
      ['q=cafe%CC%81', [ids[0]]],
      ['state=ready', [ids[0]]],
      ['state=pending', [ids[1], ids[3]]],
      ['state=unavailable', [ids[2], ids[4]]],
      ['profileId=other-profile', [ids[4]]],
      [`q=HELLO&state=pending&profileId=${PROFILE}`, [ids[1], ids[3]]],
      ['q=absent', []],
    ] as const) {
      const result = await payload<{ clips: Clip[]; counts: unknown }>(
        await s.request(`${PREFIX}?${query}`),
      );
      expect(result.clips.map((c) => c.clipId)).toEqual(expected);
      expect(result.counts).toEqual(counts);
    }
    // Even an old pointer must never expose withdrawn audio.
    s.db.exec('UPDATE speech_renditions SET withdrawn_at = 1');
    const withdrawn = await payload<{ clips: Clip[]; counts: unknown }>(await s.request(PREFIX));
    expect(withdrawn.clips[0]).toEqual({
      clipId: ids[0],
      state: 'pending',
      text: 'Hello 100%_ café',
      profileId: PROFILE,
      createdAt: 1000,
    });
    expect(withdrawn.counts).toEqual({ total: 5, ready: 0, pending: 3, unavailable: 2 });
    expect(await payload(await s.request(`${PREFIX}/${ids[0]}`))).toEqual({
      clipId: ids[0],
      state: 'pending',
    });
  });

  it('returns empty counts, validates pagination and caps page size at 100', async () => {
    const s = await setup();
    expect(await payload(await s.request(PREFIX))).toEqual({
      clips: [],
      nextCursor: null,
      counts: { total: 0, ready: 0, pending: 0, unavailable: 0 },
    });
    for (const query of [
      'state=missing',
      'cursor=bad',
      'limit=0',
      'limit=-1',
      'limit=1.5',
      'limit=no',
    ])
      expect((await s.request(`${PREFIX}?${query}`)).status).toBe(400);
    for (let n = 1; n <= 101; n++)
      s.db
        .prepare(`INSERT INTO speech_clips (id, profile_id, text, queued_by_app, created_at)
        VALUES (?, ?, '字', 'sayback', 0)`)
        .run(n.toString(16).padStart(64, '0'), PROFILE);
    const page = await payload<{ clips: Clip[]; nextCursor: string }>(
      await s.request(`${PREFIX}?limit=999`),
    );
    expect(page.clips).toHaveLength(100);
    expect(page.nextCursor).toBe(page.clips[99]!.clipId);
    s.env.SPEECH_RATE = { limit: async () => ({ success: false }) } as Env['SPEECH_RATE'];
    expect((await s.request(PREFIX)).status).toBe(429);
  });

  it('does not offer existing native aliases after their pinned model is disabled', async () => {
    const s = await setup();
    await s.json(requests('sayback'), batch('你好'), s.alice);
    const model = GENERATION_MODELS.find(
      (entry) => entry.model === 'kokoro' && entry.version === 'v1.0',
    )!;
    const state = model.state;
    try {
      model.state = 'disabled';
      expect((await s.nativeClaim('sayback')).status).toBe(204);
      expect((await s.claim()).status).toBe(400);
      expect(
        await payload(
          await s.request('/v1/generation/open', {
            headers: { Authorization: `Bearer ${DEVICE}` },
          }),
        ),
      ).toEqual({ apps: [] });
    } finally {
      model.state = state;
    }
  });

  it('atomically grants a clip to only one native app alias', async () => {
    const s = await setup();
    await s.json(requests('sayback'), batch('你好'), s.alice);
    await s.json(requests('dialogue'), batch('你好'), s.bob);
    const claims = await Promise.all([
      s.nativeClaim('sayback'),
      s.nativeClaim('dialogue', OTHER_DEVICE),
    ]);
    expect(claims.map((r) => r.status).sort()).toEqual([200, 204]);
    expect(s.db.prepare('SELECT attempts FROM speech_clips').get()).toEqual({ attempts: 1 });
    expect((await s.claim()).status).toBe(204);
  });

  it('recovers a failed catalog copy from the accepted native source without generating again', async () => {
    const s = await setup();
    const text = '你'.repeat(180);
    await s.json(requests('sayback'), batch(text), s.alice);
    const bucket = s.env.GENERATED!;
    const put = bucket.put.bind(bucket);
    let fail = true;
    bucket.put = (async (key: string, body: Uint8Array) => {
      if (key.startsWith('speech/') && fail) throw new Error('catalog storage interrupted');
      return put(key, body);
    }) as R2Bucket['put'];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { job } = await payload<{ job: { id: string; leaseToken: string } }>(
      await s.nativeClaim('sayback'),
    );
    expect((await s.nativeSubmit('sayback', job)).status).toBe(202);
    await s.settled();
    expect(s.db.prepare('SELECT status FROM generation_submissions').get()).toEqual({
      status: 'accepted',
    });
    expect(s.db.prepare('SELECT rendition_id FROM speech_clips').get()).toEqual({
      rendition_id: null,
    });
    expect((await s.nativeClaim('sayback', OTHER_DEVICE)).status).toBe(204);
    expect((await s.claim()).status).toBe(204);
    const staged = s.db.prepare('SELECT id,clip_id FROM speech_renditions').get() as {
      id: string;
      clip_id: string;
    };
    // A prior reaper can have selected/deleted this staging record. Recovery
    // must write a new object key, including after account deletion prunes uploads.
    s.db.exec('UPDATE speech_renditions SET created_at=0, deleted_at=1');
    s.db.exec('DELETE FROM generation_submissions; UPDATE generation_artifacts SET user_id=NULL');
    fail = false;
    await pruneSpeechRenditions(s.env);
    expect(
      (await payload<{ clips: Clip[] }>(await s.json(`${PREFIX}/lookup`, batch(text)))).clips[0]
        ?.state,
    ).toBe('ready');
    expect(s.db.prepare('SELECT attempts FROM speech_clips').get()).toEqual({ attempts: 1 });
    expect(s.db.prepare('SELECT count(*) AS n FROM speech_renditions').get()).toEqual({ n: 2 });
    const current = s.db.prepare('SELECT rendition_id FROM speech_clips').get() as {
      rendition_id: string;
    };
    expect(current.rendition_id).not.toBe(staged.id);
    await bucket.delete(`speech/${staged.clip_id}/${staged.id}`); // A late reaper finishes.
    expect(
      (await s.request(`${PREFIX}/${staged.clip_id}/audio/${current.rendition_id}.m4a`)).status,
    ).toBe(200);
  });

  it('existing native clients generate once for opted-in apps and publish the shared catalog', async () => {
    const s = await setup();
    const text = '你'.repeat(180);
    await s.json(requests('sayback'), batch(text), s.alice);
    await s.json(requests('dialogue'), batch(text), s.bob);
    const headers = { Authorization: `Bearer ${DEVICE}` };
    const open = await payload<{ apps: { appId: string; sets: { open: number }[] }[] }>(
      await s.request('/v1/generation/open', { headers }),
    );
    expect(open.apps.map((a) => a.appId)).toEqual(['dialogue', 'sayback']);
    expect(open.apps.map((a) => a.sets[0]?.open)).toEqual([1, 1]);
    expect(
      (await s.nativeClaim('sayback', DEVICE, [{ model: 'missing', modelVersion: 'v0' }])).status,
    ).toBe(204);
    const { job: interrupted } = await payload<{ job: { id: string; leaseToken: string } }>(
      await s.nativeClaim('sayback'),
    );
    expect((await s.nativeClaim('dialogue', OTHER_DEVICE)).status).toBe(204);
    expect((await s.claim()).status).toBe(204); // Operator and native aliases share the same slot.
    s.db
      .prepare('UPDATE generation_leases SET expires_at = 1 WHERE job_id = ?')
      .run(interrupted.id);
    const { job } = await payload<{ job: { id: string; leaseToken: string } }>(
      await s.nativeClaim('dialogue', OTHER_DEVICE),
    );
    expect((await s.nativeSubmit('sayback', interrupted)).status).toBe(403);
    const response = await s.nativeSubmit('dialogue', job, OTHER_DEVICE);
    expect(response.status).toBe(202);
    await s.settled();
    expect(s.db.prepare('SELECT status,reason FROM generation_submissions').all()).toEqual([
      { status: 'accepted', reason: null },
    ]);
    const [clip] = (await payload<{ clips: Clip[] }>(await s.json(`${PREFIX}/lookup`, batch(text))))
      .clips;
    expect(clip).toMatchObject({ state: 'ready', review: 'unreviewed' });
    expect(new Uint8Array(await (await s.request(clip!.url)).arrayBuffer())).toEqual(M4A);
    expect(s.db.prepare('SELECT count(*) AS n FROM speech_renditions').get()).toEqual({ n: 1 });
    expect((await s.claim()).status).toBe(204);
    expect((await s.nativeClaim('sayback')).status).toBe(204);
    expect(await payload(await s.request('/v1/generation/open', { headers }))).toEqual({
      apps: [],
    });
    expect(s.db.prepare('SELECT attempts FROM speech_clips').get()).toEqual({ attempts: 2 });
    const submissions = await s.request('/v1/apps/dialogue/generation/submissions', {
      headers: { Authorization: `Bearer ${OTHER_DEVICE}` },
    });
    expect(await submissions.json()).toMatchObject({ submissions: [{ status: 'accepted' }] });
  });

  it('reconciles historical requests in bulk, remains idempotent, and honors requester removal and blocks', async () => {
    const s = await setup();
    const insertClip = s.db.prepare(
      'INSERT INTO speech_clips (id,profile_id,text,queued_by_app,created_at) VALUES (?, ?, ?, ?, 0)',
    );
    const insertRequest = s.db.prepare(
      'INSERT INTO speech_requests (app_id,clip_id) VALUES (?, ?)',
    );
    for (let i = 0; i < 250; i++) {
      const id = await nativeHash(`historical-${i}`);
      insertClip.run(id, PROFILE, `你好${i}`, 'sayback');
      insertRequest.run('sayback', id);
    }
    await syncSpeechGeneration(s.env.DB);
    await syncSpeechGeneration(s.env.DB);
    expect(s.db.prepare('SELECT count(*) AS n FROM speech_generation_jobs').get()).toEqual({
      n: 250,
    });
    expect(s.db.prepare('SELECT count(*) AS n FROM generation_sets').get()).toEqual({ n: 1 });
    s.db.exec("INSERT INTO generation_blocks VALUES ('sayback','alice','speaker',0)");
    expect((await s.nativeClaim('sayback')).status).toBe(403);
    expect((await s.nativeClaim('dialogue', OTHER_DEVICE)).status).toBe(204);
    s.db.exec("DELETE FROM speech_requests WHERE app_id='sayback'");
    expect((await s.nativeClaim('sayback', OTHER_DEVICE)).status).toBe(204);
    expect((await s.claim()).status).toBe(204);
  });

  it('shares the slot and attempt cap with the existing operator', async () => {
    const s = await setup();
    await s.json(requests('sayback'), batch('你好'), s.alice);
    expect((await s.claim()).status).toBe(200);
    expect((await s.nativeClaim('sayback')).status).toBe(204);
    s.db.exec('UPDATE speech_clips SET lease_until=1');
    expect((await s.nativeClaim('sayback')).status).toBe(200);
    s.db.exec('UPDATE generation_leases SET expires_at=1');
    expect((await s.nativeClaim('sayback', OTHER_DEVICE)).status).toBe(200);
    s.db.exec('UPDATE generation_leases SET expires_at=1');
    expect((await s.claim()).status).toBe(204);
    expect((await s.nativeClaim('sayback')).status).toBe(204);
    expect(s.db.prepare('SELECT attempts FROM speech_clips').get()).toEqual({ attempts: 3 });
    const { id } = s.db.prepare('SELECT id FROM speech_clips').get() as { id: string };
    expect((await s.json(`${PREFIX}/${id}/reopen`, {}, s.operator)).status).toBe(204);
    expect((await s.nativeClaim('sayback')).status).toBe(200);
  });

  it('withdraws native catalog audio and regenerates through old clients without reviving old artifacts', async () => {
    const s = await setup();
    const text = '你'.repeat(180);
    await s.json(requests('sayback'), batch(text), s.alice);
    const { job } = await payload<{ job: { id: string; leaseToken: string } }>(
      await s.nativeClaim('sayback'),
    );
    expect((await s.nativeSubmit('sayback', job)).status).toBe(202);
    await s.settled();
    expect(s.db.prepare('SELECT status,reason FROM generation_submissions').all()).toEqual([
      { status: 'accepted', reason: null },
    ]);
    const {
      clips: [clip],
    } = await payload<{ clips: (Clip & { renditionId: string })[] }>(
      await s.json(`${PREFIX}/lookup`, batch(text)),
    );
    expect(clip!.state).toBe('ready');
    expect(
      (
        await s.json(
          `${PREFIX}/${clip!.clipId}/review`,
          { renditionId: clip!.renditionId, action: 'regenerate' },
          s.operator,
          'PUT',
        )
      ).status,
    ).toBe(204);
    expect((await s.request(clip!.url)).status).toBe(404);
    await publishSpeechGeneration(s.env);
    expect(s.db.prepare('SELECT rendition_id FROM speech_clips').get()).toEqual({
      rendition_id: null,
    });
    expect(s.db.prepare('SELECT count(*) AS n FROM generation_artifacts').get()).toEqual({ n: 0 });
    const { job: retry } = await payload<{ job: { id: string; leaseToken: string } }>(
      await s.nativeClaim('sayback'),
    );
    expect(retry.id).toBe(job.id);
    expect(retry.leaseToken).not.toBe(job.leaseToken);
    expect((await s.nativeSubmit('sayback', retry)).status).toBe(202);
    await s.settled();
    expect(s.db.prepare('SELECT count(*) AS n FROM speech_renditions').get()).toEqual({ n: 2 });
  });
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
