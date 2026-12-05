import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { generationClaimable } from '../routes/generation.js';
import { generationDiscovery } from './generation-discovery.js';
import { signSession } from './session.js';
import { hasSqlite, sqliteD1 } from './sqlite-d1.testutil.js';

describe.skipIf(!hasSqlite)('generation app visibility', () => {
  function setup() {
    const { db, d1 } = sqliteD1();
    db.exec(`INSERT INTO users (id,github_id,github_login,created_at) VALUES ('u',1,'alice',0);
      INSERT INTO apps (id,owner_login,created_at) VALUES ('books','alice',0),('poetry','alice',0),('dialogue','alice',0),('empty','alice',0),('no-generation','alice',0);`);
    for (const id of ['books', 'poetry', 'dialogue', 'empty'])
      db.prepare(`INSERT INTO generation_sets (id,app_id,kind,model,model_version,params,formats,max_bytes,replicas,created_by,created_at)
        VALUES (?,?,'tts','kokoro','v1.0','{"voice":"af_heart"}','["audio/mp4"]',1000,1,'u',0)`).run(
        id,
        id,
      );
    for (const [id, owner, status] of [
      ['b', 'books', 'open'],
      ['p', 'poetry', 'accepted'],
      ['d', 'dialogue', 'open'],
    ])
      db.prepare(
        'INSERT INTO generation_jobs (id,set_id,app_id,key,input,status,created_at) VALUES (?,?,?,?,?,?,0)',
      ).run(id, owner, owner, id, '{"text":"Hello."}', status);
    db.exec(
      "INSERT INTO generation_blocks (app_id,user_id,blocked_by,created_at) VALUES ('dialogue','u','u',0)",
    );
    return { db, d1 };
  }

  it('keeps completed, blocked and not-yet-queued generation apps visible with truthful counts', async () => {
    const { d1 } = setup();
    const result = await generationDiscovery(
      d1,
      'u',
      Date.now(),
      generationClaimable('?1', '?2'),
      null,
    );
    expect(result.apps.map((a) => a.appId)).toEqual(['books', 'dialogue', 'empty', 'poetry']);
    expect(result.apps.find((a) => a.appId === 'books')?.counts).toEqual({
      total: 1,
      accepted: 0,
      unfinished: 1,
      eligible: 1,
    });
    expect(result.apps.find((a) => a.appId === 'poetry')?.counts).toEqual({
      total: 1,
      accepted: 1,
      unfinished: 0,
      eligible: 0,
    });
    expect(result.apps.find((a) => a.appId === 'dialogue')).toMatchObject({
      blocked: true,
      counts: { unfinished: 1, eligible: 0 },
      sets: [{ open: 0 }],
    });
    expect(result.apps.find((a) => a.appId === 'empty')?.counts.total).toBe(0);
  });

  it('keeps old discovery eligible-only and app-audience sessions scoped with include=all', async () => {
    const { d1 } = setup();
    const key = 'a'.repeat(64);
    const request = async (query: string, aud = 'console') =>
      app.request(
        `/v1/generation/open${query}`,
        {
          headers: { Authorization: `Bearer ${await signSession('u', key, { aud })}` },
        },
        { DB: d1, SESSION_SIGNING_KEY: key },
      );
    const old = await request('');
    expect(old.status).toBe(200);
    expect(((await old.json()) as { apps: { appId: string }[] }).apps.map((a) => a.appId)).toEqual([
      'books',
    ]);
    const all = await request('?include=all');
    expect(all.status).toBe(200);
    expect(((await all.json()) as { apps: unknown[] }).apps).toHaveLength(4);
    expect((await request('?include=all', 'books')).status).toBe(403);
    const own = await request('?include=all&appId=books', 'books');
    expect(own.status).toBe(200);
    expect(((await own.json()) as { apps: { appId: string }[] }).apps.map((a) => a.appId)).toEqual([
      'books',
    ]);
  });

  it('counts a shared clip published by another app or the operator as complete', async () => {
    const { db, d1 } = setup();
    db.exec(`INSERT INTO speech_clips (id,profile_id,text,queued_by_app,created_at,rendition_id)
      VALUES ('clip','zh-kokoro-v1-yunxi-v1','你好','books',0,'rendition');
      INSERT INTO speech_generation_jobs (job_id,clip_id) VALUES ('b','clip');`);
    const result = await generationDiscovery(
      d1,
      'u',
      Date.now(),
      generationClaimable('?1', '?2'),
      'books',
    );
    expect(result.apps[0]?.counts).toEqual({ total: 1, accepted: 1, unfinished: 0, eligible: 0 });
    expect(result.apps[0]?.sets[0]?.open).toBe(0);
  });
});
