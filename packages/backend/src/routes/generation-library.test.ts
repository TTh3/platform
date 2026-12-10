import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';
import type { Env } from '../types.js';

const legacyCatalog = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../../config/legacy-audio-library.json', () => ({ default: legacyCatalog }));
beforeEach(() => {
  legacyCatalog.length = 0;
});

const PREFIX = '/v1/generation/library';
const PROFILE = 'zh-kokoro-v1-yunxi-v1';
const hash = (n: number) => n.toString(16).padStart(64, '0');
type Clip = {
  id: string;
  clipId: string | null;
  origin: string;
  appId: string | null;
  key: string | null;
  text: string;
  textChars: number;
  state: string;
  url?: string;
  review: string;
  createdAt: number;
  voice: string | null;
};
type Page = {
  clips: Clip[];
  nextCursor: string | null;
  counts: { total: number; ready: number; pending: number; unavailable: number };
  apps: { id: string; name: string; count: number }[];
  sources: { id: string; count: number }[];
  voices: string[];
};
function legacy(id: string, overrides: Record<string, unknown> = {}) {
  const entry = {
    id: `legacy:books:${id}.m4a`,
    appId: 'books',
    key: id,
    text: `Legacy ${id}`,
    textChars: id.length + 7,
    url: `https://huggingface.co/datasets/example/audio/resolve/${'a'.repeat(40)}/${id}.m4a`,
    sha256: null as string | null,
    model: 'kokoro',
    modelVersion: 'v1.0',
    voice: 'legacy_voice',
    language: 'en',
    durationMs: 1200,
    review: 'unreviewed',
    provenance: {
      sourceRepository: 'freeappstore-online/books',
      sourceRevision: 'a'.repeat(40),
      kind: 'external-generated',
    },
    ...overrides,
  };
  legacyCatalog.push(entry);
  return entry;
}

function setup() {
  const { db, d1 } = sqliteD1();
  db.exec(`INSERT INTO users (id, github_id, github_login, created_at) VALUES ('owner', 1, 'owner', 0);
    INSERT INTO apps (id, owner_login, oneliner, created_at) VALUES
      ('books', 'owner', 'A very long Books description that must not become a dropdown label', 0),
      ('sayback', 'owner', 'Say words', 0), ('hidden', 'owner', 'Private app', 0);
    UPDATE apps SET store = 'apps_pro' WHERE id = 'hidden';`);
  const env = {
    DB: d1,
    GENERATED: { get: async () => ({ body: new Uint8Array([1, 2, 3]), size: 3 }) },
  } as unknown as Env;
  const request = (path = PREFIX) => app.request(path, undefined, env);
  const page = async (query = '') => {
    const response = await request(`${PREFIX}${query ? `?${query}` : ''}`);
    expect(response.status).toBe(200);
    return (await response.json()) as Page;
  };
  function artifact(
    n: number,
    opts: {
      appId?: string;
      voice?: string;
      text?: string;
      review?: string;
      status?: string;
      publish?: boolean;
      contentType?: string;
    } = {},
  ) {
    const id = hash(n);
    const appId = opts.appId ?? 'books';
    db.prepare(`INSERT INTO generation_sets
      (id, app_id, kind, model, model_version, params, formats, max_bytes, replicas, created_by, created_at, language)
      VALUES (?, ?, 'tts', 'kokoro', 'v1', ?, '["audio/mp4"]', 10000, 1, 'owner', 10, 'en')`).run(
      id,
      appId,
      JSON.stringify({ voice: opts.voice ?? 'af_heart', privateSetting: 'not public' }),
    );
    db.prepare(`INSERT INTO generation_jobs (id, set_id, app_id, key, input, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 20)`).run(
      id,
      id,
      appId,
      `chapter-${n}`,
      JSON.stringify({ text: opts.text ?? `Chapter ${n}`, secret: 'job secret' }),
      opts.status ?? 'accepted',
    );
    db.prepare(`INSERT INTO generation_submissions
      (id, job_id, set_id, app_id, user_id, device_kind, attestation, object_key, bytes, content_type,
       sha256, status, created_at, review, review_note)
      VALUES (?, ?, ?, ?, 'owner', 'native', 'none', 'quarantine/private', 3, 'audio/mp4', ?, 'accepted', 30, ?, 'private reviewer note')`).run(
      id,
      id,
      id,
      appId,
      hash(n + 1000),
      opts.review ?? null,
    );
    if (opts.publish !== false)
      db.prepare(`INSERT INTO generation_artifacts
      (job_id, set_id, app_id, key, submission_id, user_id, device_kind, attestation,
       object_key, bytes, content_type, duration_ms, sha256, model, model_version, accepted_at)
      VALUES (?, ?, ?, ?, ?, 'owner', 'native', 'none', 'published/audio', 3, ?, 1200, ?, 'kokoro', 'v1', 40)`).run(
        id,
        id,
        appId,
        `chapter-${n}`,
        id,
        opts.contentType ?? 'audio/mp4',
        hash(n + 1000),
      );
    return id;
  }
  function speech(
    n: number,
    opts: { blocked?: boolean; ready?: boolean; reviewed?: boolean } = {},
  ) {
    const id = hash(n);
    db.prepare(`INSERT INTO speech_clips
      (id, profile_id, text, queued_by_app, created_at, blocked_at, rendition_id)
      VALUES (?, ?, '你好', 'sayback', 50, ?, ?)`).run(
      id,
      PROFILE,
      opts.blocked ? 1 : null,
      opts.ready ? `rendition-${n}` : null,
    );
    db.prepare('INSERT INTO speech_requests VALUES (?, ?)').run('sayback', id);
    if (opts.ready)
      db.prepare(`INSERT INTO speech_renditions
      (id, clip_id, sha256, duration_ms, created_at, reviewed_at) VALUES (?, ?, ?, 900, 60, ?)`).run(
        `rendition-${n}`,
        id,
        hash(n + 2000),
        opts.reviewed ? 70 : null,
      );
    return id;
  }
  return { db, env, request, page, artifact, speech };
}

describe.skipIf(!hasSqlite)('public generation library', () => {
  it('indexes existing public artifacts and shared states without alias duplication or private data', async () => {
    const s = setup();
    const longText = `${'A'.repeat(501)} hidden suffix`;
    const first = s.artifact(1, { text: longText, review: 'needs_changes' });
    s.artifact(2, { appId: 'sayback', voice: 'bf_emma', review: 'reviewed' });
    const alias = s.artifact(3);
    s.artifact(4, { appId: 'hidden' });
    s.db.exec("INSERT INTO apps (id, owner_login, created_at) VALUES ('deleted', 'owner', 0)");
    s.artifact(5, { appId: 'deleted' });
    s.db.exec("DELETE FROM apps WHERE id = 'deleted'");
    s.artifact(6, { status: 'open' });
    s.artifact(7, { publish: false, text: 'quarantine-only-text' });
    s.artifact(8, { contentType: 'image/png' });
    const pending = s.speech(101);
    s.speech(102, { blocked: true });
    const ready = s.speech(103, { ready: true, reviewed: true });
    s.db.prepare('INSERT INTO speech_generation_jobs VALUES (?, ?)').run(alias, pending);
    const result = await s.page();
    expect(result.counts).toEqual({ total: 5, ready: 3, pending: 1, unavailable: 1 });
    expect(result.clips.map((clip) => clip.id)).toEqual([
      `app:${first}`,
      `app:${hash(2)}`,
      `shared:${pending}`,
      `shared:${hash(102)}`,
      `shared:${ready}`,
    ]);
    expect(result.clips[0]).toMatchObject({
      origin: 'app',
      kind: 'app',
      appId: 'books',
      clipId: null,
      text: 'A'.repeat(500),
      textChars: longText.length,
      key: 'chapter-1',
      createdAt: 40,
      model: 'kokoro',
      modelVersion: 'v1',
      voice: 'af_heart',
      language: 'en',
      review: 'needs_changes',
      durationMs: 1200,
      contentType: 'audio/mp4',
      url: `/v1/apps/books/generation/artifacts/${first}?v=${hash(1001).slice(0, 16)}`,
    });
    expect(result.clips[1]!.review).toBe('reviewed');
    expect(result.clips[2]).toMatchObject({
      origin: 'shared',
      appId: null,
      profileId: PROFILE,
      key: null,
      textChars: 2,
      voice: 'zm_yunxi',
      language: 'zh',
      durationMs: null,
    });
    expect(result.clips[2]).not.toHaveProperty('url');
    expect(result.clips[4]).toMatchObject({
      state: 'ready',
      review: 'reviewed',
      url: `/v1/generation/speech/${ready}/audio/rendition-103.m4a`,
    });
    expect(result.apps).toEqual([
      { id: 'books', name: 'books', count: 1 },
      { id: 'sayback', name: 'sayback', count: 1 },
    ]);
    expect(result.sources).toEqual([
      { id: 'app', count: 2 },
      { id: 'shared', count: 3 },
    ]);
    expect(result.voices).toEqual(['af_heart', 'bf_emma', 'zm_yunxi']);
    const serialized = JSON.stringify(result);
    for (const secret of [
      'private reviewer note',
      'quarantine/private',
      'job secret',
      'not public',
      'quarantine-only-text',
    ])
      expect(serialized).not.toContain(secret);
    for (const clip of result.clips.filter((clip) => clip.url))
      expect((await s.request(clip.url!)).status).toBe(200);
    expect((await s.request()).headers.get('Cache-Control')).toBe('public, max-age=30');
  });

  it('keeps counts and dropdowns global under combined filters and stable cross-origin pagination', async () => {
    const s = setup();
    s.artifact(1, { text: 'HELLO 100%_ café' });
    s.artifact(2, { appId: 'sayback', voice: 'bf_emma' });
    s.speech(101);
    s.speech(102, { blocked: true });
    const all = await s.page();
    for (const [query, ids] of [
      ['q=100%25_', [`app:${hash(1)}`]],
      ['q=cafe%CC%81', [`app:${hash(1)}`]],
      ['q=hello&source=app&appId=books&state=ready&voice=af_heart', [`app:${hash(1)}`]],
      ['source=shared', [`shared:${hash(101)}`, `shared:${hash(102)}`]],
      ['voice=zm_yunxi&state=pending', [`shared:${hash(101)}`]],
      ['appId=sayback', [`app:${hash(2)}`]],
      ['state=unavailable', [`shared:${hash(102)}`]],
      ['voice=unknown', []],
      ['appId=hidden', []],
      ['q=absent', []],
    ] as const) {
      const filtered = await s.page(query);
      expect(filtered.clips.map((c) => c.id)).toEqual(ids);
      for (const field of ['counts', 'apps', 'sources', 'voices'] as const)
        expect(filtered[field]).toEqual(all[field]);
    }
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await s.page(`limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      ids.push(...page.clips.map((clip) => clip.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toEqual(all.clips.map((clip) => clip.id));
    expect((await s.page(`cursor=shared:${hash(999)}`)).clips).toEqual([]);
  });

  it('searches beyond the bounded preview and reflects withdrawals, replacement versions and current reviews', async () => {
    const s = setup();
    const id = s.artifact(1, { text: `${'字'.repeat(501)} end-of-text`, review: 'reviewed' });
    const shared = s.speech(101, { ready: true });
    expect((await s.page('q=end-of-text')).clips[0]!.text).toHaveLength(500);
    const oldUrl = (await s.page()).clips[0]!.url!;
    s.db.prepare('DELETE FROM generation_artifacts WHERE job_id = ?').run(id);
    s.db.prepare("UPDATE generation_jobs SET status = 'open' WHERE id = ?").run(id);
    s.db.exec('UPDATE speech_renditions SET withdrawn_at = 1');
    const withdrawn = await s.page();
    expect(withdrawn.counts).toEqual({ total: 1, ready: 0, pending: 1, unavailable: 0 });
    expect(withdrawn.clips[0]!.id).toBe(`shared:${shared}`);
    expect(withdrawn.clips[0]).not.toHaveProperty('url');
    expect((await s.request(oldUrl)).status).toBe(404);
    // New publication is independent of the old submission's review.
    s.db.prepare("UPDATE generation_jobs SET status = 'accepted' WHERE id = ?").run(id);
    s.db
      .prepare(`INSERT INTO generation_artifacts
      (job_id, set_id, app_id, key, submission_id, device_kind, attestation, object_key,
       bytes, content_type, sha256, model, model_version, accepted_at)
      VALUES (?, ?, 'books', 'chapter-1', 'new-version', 'native', 'none', 'published/new',
        3, 'audio/mp4', ?, 'kokoro', 'v1', 80)`)
      .run(id, id, 'f'.repeat(64));
    const replaced = (await s.page()).clips[0]!;
    expect(replaced.review).toBe('unreviewed');
    expect(replaced.url).toContain('?v=ffffffffffffffff');
    expect((await s.request(oldUrl)).status).toBe(404);
  });

  it('returns a bounded preview page and correct metadata over a production-sized catalog', async () => {
    const s = setup();
    const set = s.artifact(1);
    s.db.exec(`WITH RECURSIVE numbers(n) AS (
        SELECT 2 UNION ALL SELECT n + 1 FROM numbers WHERE n < 19182
      ) INSERT INTO generation_jobs (id, set_id, app_id, key, input, status, created_at)
      SELECT printf('%064x', n), '${set}', 'books', 'bulk-' || n,
        json_object('text', replace(hex(zeroblob(1024)), '0', 'A')), 'accepted', 20 FROM numbers;
      INSERT INTO generation_artifacts
        (job_id, set_id, app_id, key, submission_id, device_kind, attestation, object_key,
         bytes, content_type, sha256, model, model_version, accepted_at)
      SELECT id, set_id, app_id, key, id, 'native', 'none', 'published/' || id,
        3, 'audio/mp4', id, 'kokoro', 'v1', 40 FROM generation_jobs WHERE key LIKE 'bulk-%';`);
    for (let n = 20000; n < 20250; n++) s.speech(n);
    const result = await s.page();
    expect(result.counts).toEqual({ total: 19432, ready: 19182, pending: 250, unavailable: 0 });
    expect(result.apps).toEqual([{ id: 'books', name: 'books', count: 19182 }]);
    expect(result.clips).toHaveLength(50);
    expect(result.clips.every((clip) => clip.origin === 'app' && clip.text.length <= 500)).toBe(
      true,
    );
    expect(result.clips[1]!.textChars).toBe(2048);
    expect(result.nextCursor).toBe(result.clips[49]!.id);
    expect(JSON.stringify(result).length).toBeLessThan(100_000);
  });

  it('merges active legacy audio, provenance, global facets and byte deduplication', async () => {
    const s = setup();
    s.artifact(1);
    s.speech(101);
    const first = legacy('af_heart/book/0', {
      text: 'Legacy 100%_ café',
      textChars: 18,
      qualityWarning: 'Experimental pronunciation',
      metaUrl: 'https://books.freeappstore.online/meta.json',
    });
    legacy('af_heart/book/0.title', { sha256: hash(900) });
    legacy('published-copy', { sha256: hash(1001) });
    legacy('removed-app', { appId: 'removed' });
    legacy('hidden-app', { appId: 'hidden' });
    legacy('copy', { id: 'legacy:sayback:copy.m4a', appId: 'sayback', sha256: hash(900) });
    legacy('sayback', {
      id: 'legacy:sayback:audio/word.mp3',
      appId: 'sayback',
      voice: 'zm_yunxi',
      url: 'https://sayback.freeappstore.online/audio/word.mp3',
      sha256: hash(901),
    });
    const all = await s.page();
    expect(all.counts).toEqual({ total: 5, ready: 4, pending: 1, unavailable: 0 });
    expect(all.clips.map((clip) => clip.origin)).toEqual([
      'app',
      'legacy',
      'legacy',
      'legacy',
      'shared',
    ]);
    expect(all.clips[1]).toMatchObject({
      id: first.id,
      origin: 'legacy',
      kind: 'app',
      clipId: null,
      appId: 'books',
      key: first.key,
      text: first.text,
      textChars: first.textChars,
      createdAt: 0,
      state: 'ready',
      url: first.url,
      contentType: 'audio/mp4',
      provenance: first.provenance,
      review: 'unreviewed',
      qualityWarning: 'Experimental pronunciation',
      metaUrl: 'https://books.freeappstore.online/meta.json',
    });
    expect(all.clips[1]).not.toHaveProperty('sha256');
    expect(all.clips[3]).toMatchObject({ contentType: 'audio/mpeg', sha256: hash(901) });
    expect(all.apps).toEqual([
      { id: 'books', name: 'books', count: 3 },
      { id: 'sayback', name: 'sayback', count: 1 },
    ]);
    expect(all.sources).toEqual([
      { id: 'app', count: 1 },
      { id: 'legacy', count: 3 },
      { id: 'shared', count: 1 },
    ]);
    expect(all.voices).toEqual(['af_heart', 'legacy_voice', 'zm_yunxi']);
    for (const [query, expected] of [
      [
        'source=legacy',
        all.clips.filter((clip) => clip.origin === 'legacy').map((clip) => clip.id),
      ],
      ['appId=books', all.clips.filter((clip) => clip.appId === 'books').map((clip) => clip.id)],
      [
        'voice=zm_yunxi',
        all.clips.filter((clip) => clip.voice === 'zm_yunxi').map((clip) => clip.id),
      ],
      ['source=legacy&q=100%25_', [first.id]],
      ['source=legacy&q=cafe%CC%81', [first.id]],
      ['source=legacy&state=pending', []],
      ['source=legacy&state=unavailable', []],
      ['source=legacy&appId=books&voice=legacy_voice&state=ready&q=100%25_', [first.id]],
    ] as const) {
      const filtered = await s.page(query);
      expect(filtered.clips.map((clip) => clip.id)).toEqual(expected);
      for (const field of ['counts', 'apps', 'sources', 'voices'] as const)
        expect(filtered[field]).toEqual(all[field]);
    }
    s.db.exec("DELETE FROM apps WHERE id = 'books'");
    const removed = await s.page();
    expect(removed.clips.every((clip) => clip.appId !== 'books')).toBe(true);
    expect(removed.apps).toEqual([{ id: 'sayback', name: 'sayback', count: 2 }]);
  });

  it('paginates app, path-based legacy and shared IDs without gaps or duplicate rows', async () => {
    const s = setup();
    s.artifact(1);
    s.artifact(2);
    s.speech(101);
    for (const path of ['voice/z/0', 'voice/a/0.title', 'voice/a/0']) legacy(path);
    const all = await s.page();
    for (const size of [1, 2, 3, 4]) {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await s.page(
          `limit=${size}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        ids.push(...page.clips.map((clip) => clip.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(ids).toEqual(all.clips.map((clip) => clip.id));
    }
    const only = await s.page('source=legacy&limit=2');
    expect(only.nextCursor).toMatch(/^legacy:books:voice\/a\//);
    const last = await s.page(
      `source=legacy&limit=2&cursor=${encodeURIComponent(only.nextCursor!)}`,
    );
    expect(last.clips).toHaveLength(1);
    expect(last.nextCursor).toBeNull();
    for (const cursor of [
      'legacy:books:x?bad',
      'legacy:books:x%00',
      `legacy:books:${'a'.repeat(401)}`,
    ])
      expect((await s.request(`${PREFIX}?cursor=${encodeURIComponent(cursor)}`)).status).toBe(400);
    const emoji = legacy('emoji', { text: '😀'.repeat(501), textChars: 501 });
    const emojiPage = await s.page(`q=${encodeURIComponent('😀')}`);
    const found = emojiPage.clips.find((clip) => clip.id === emoji.id)!;
    expect(Array.from(found.text)).toHaveLength(500);
    expect(found.textChars).toBe(501);
  });

  it('does not restore withdrawn bytes through legacy URLs or hide audio because of private matches', async () => {
    const s = setup();
    const published = s.artifact(1);
    s.artifact(2, { appId: 'hidden' });
    s.artifact(3, { publish: false });
    const clip = s.speech(101, { ready: true });
    legacy('published', { sha256: hash(1001) });
    const privateCopy = legacy('private-hash', { sha256: hash(1002) });
    const unaccepted = legacy('quarantined-hash', { sha256: hash(1003) });
    legacy('withdrawn-shared', { sha256: hash(2101) });
    s.db.prepare('DELETE FROM generation_artifacts WHERE job_id = ?').run(published);
    s.db.prepare("UPDATE generation_jobs SET status = 'open' WHERE id = ?").run(published);
    s.db
      .prepare(
        "UPDATE generation_submissions SET status = 'rejected', reason = 'withdrawn by the app owner' WHERE id = ?",
      )
      .run(published);
    s.db.prepare('UPDATE speech_renditions SET withdrawn_at = 1 WHERE clip_id = ?').run(clip);
    const result = await s.page('source=legacy');
    expect(result.clips.map((entry) => entry.id)).toEqual([privateCopy.id, unaccepted.id]);
    expect(result.counts).toEqual({ total: 3, ready: 2, pending: 1, unavailable: 0 });
  });

  it('bounds digest bindings and result sizes without sending catalog text or URLs to D1', async () => {
    const s = setup();
    for (let n = 3000; n < 4005; n++) legacy(`voice/book/${n}`, { sha256: hash(n) });
    const sizes: number[] = [];
    const prepare = s.env.DB.prepare.bind(s.env.DB);
    vi.spyOn(s.env.DB, 'prepare').mockImplementation((sql) => {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      vi.spyOn(statement, 'bind').mockImplementation((...values: unknown[]) => {
        for (const value of values)
          if (typeof value === 'string') expect(value).not.toContain('https://huggingface.co');
        if (sql.includes('WITH hashes')) {
          const hashes = JSON.parse(values[0] as string) as string[];
          sizes.push(hashes.length);
          expect(hashes.every((value) => /^[a-f0-9]{64}$/.test(value))).toBe(true);
          expect((values[0] as string).length).toBeLessThan(68_000);
        }
        return bind(...values);
      });
      return statement;
    });
    const result = await s.page('source=legacy&limit=10');
    expect(sizes).toEqual([1000, 5]);
    expect(result.clips).toHaveLength(10);
    expect(result.counts.ready).toBe(1005);
    expect(result.nextCursor).toBe(result.clips[9]!.id);
  });

  it('validates pagination, caps pages and uses the public read limiter', async () => {
    const s = setup();
    expect(await s.page()).toEqual({
      clips: [],
      nextCursor: null,
      counts: { total: 0, ready: 0, pending: 0, unavailable: 0 },
      apps: [],
      sources: [],
      voices: [],
    });
    for (const query of [
      'source=private',
      'state=missing',
      'cursor=app:bad',
      'limit=0',
      'limit=-1',
      'limit=1.5',
      'limit=abc',
    ])
      expect((await s.request(`${PREFIX}?${query}`)).status).toBe(400);
    for (let n = 1; n <= 101; n++) s.speech(n);
    const capped = await s.page('limit=999');
    expect(capped.clips).toHaveLength(100);
    expect(capped.nextCursor).toBe(capped.clips[99]!.id);
    s.env.SPEECH_RATE = { limit: async () => ({ success: false }) };
    const limited = await s.request();
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
  });
});
