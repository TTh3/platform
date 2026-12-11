import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import type { Env } from '../types.js';

const rows = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../../config/public-translations.json', () => ({ default: rows }));
const env = {} as Env;
const base = '/v1/translations';
function entry(id = 'tatoeba:1:2', extra: Record<string, unknown> = {}) {
  const row = {
    id,
    source: 'tatoeba',
    sourceText: 'Hello!',
    targetText: '你好！',
    sourceLang: 'eng',
    targetLang: 'cmn',
    sourceId: 1,
    targetId: 2,
    sourceUrl: 'https://tatoeba.org/en/sentences/show/1',
    targetUrl: 'https://tatoeba.org/en/sentences/show/2',
    sourceAttribution: {
      author: 'alice',
      license: 'CC BY 2.0 FR',
      url: 'https://tatoeba.org/en/sentences/show/1',
    },
    targetAttribution: {
      author: 'bob',
      license: 'CC0 1.0',
      url: 'https://tatoeba.org/en/sentences/show/2',
    },
    sourceAudio: [
      {
        id: 10,
        source: 'tatoeba',
        url: 'https://api.tatoeba.org/v1/audios/10/file',
        speaker: 'speaker-a',
        license: 'CC BY 4.0',
        attributionUrl: 'https://tatoeba.org/en/audio/of/speaker-a',
      },
    ],
    targetAudio: [
      {
        id: 'commons-2',
        source: 'commons',
        url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/hello.wav',
        speaker: 'speaker-b',
        license: 'CC0',
        attributionUrl: 'https://commons.wikimedia.org/wiki/File:hello.wav',
      },
    ],
    sourceScript: 'Latn',
    targetScript: 'Hans',
    review: 'unreviewed',
    importedAt: 1234,
    ...extra,
  };
  rows.push(row);
  return row;
}
async function read(query = '') {
  const response = await app.request(`${base}${query ? `?${query}` : ''}`, undefined, env);
  expect(response.status).toBe(200);
  return { response, body: (await response.json()) as Record<string, any> };
}
const lookup = (body: unknown) =>
  app.request(
    `${base}/lookup`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );
beforeEach(() => {
  rows.length = 0;
  delete env.SPEECH_RATE;
});

describe('public translation library', () => {
  it('browses anonymous imported translations with exact source and recording credits', async () => {
    entry();
    const { response, body } = await read('sourceLang=eng&targetLang=cmn');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(body.counts).toEqual({ total: 1, audioPairs: 1, sourceAudio: 1, targetAudio: 1 });
    expect(body.items[0]).toMatchObject({
      sourceText: 'Hello!',
      targetText: '你好！',
      review: 'unreviewed',
      sourceAttribution: { author: 'alice', license: 'CC BY 2.0 FR' },
      targetAudio: [{ source: 'commons', speaker: 'speaker-b', license: 'CC0' }],
    });
    expect(body.languages).toEqual([
      { code: 'cmn', name: 'Mandarin Chinese' },
      { code: 'eng', name: 'English' },
    ]);
    expect(body.importedAt).toBe(1234);
  });

  it('reverses an explicit translation pair together with its scripts, credits and audio', async () => {
    entry();
    const { body } = await read('sourceLang=cmn&targetLang=eng');
    expect(body.items[0]).toMatchObject({
      id: 'tatoeba:1:2',
      sourceText: '你好！',
      targetText: 'Hello!',
      sourceId: 2,
      targetId: 1,
      sourceLang: 'cmn',
      targetLang: 'eng',
      sourceScript: 'Hans',
      targetScript: 'Latn',
      sourceAttribution: { author: 'bob' },
      targetAttribution: { author: 'alice' },
      sourceAudio: [{ speaker: 'speaker-b' }],
      targetAudio: [{ speaker: 'speaker-a' }],
    });
    expect((await read('sourceLang=jpn&targetLang=eng')).body.items).toEqual([]);
  });

  it('fails closed on text licensing and drops unusable audio without discarding reusable text', async () => {
    entry('tatoeba:1:2', {
      sourceAudio: [
        {
          id: 1,
          url: 'https://api.tatoeba.org/v1/audios/1/file',
          speaker: 'a',
          license: 'CC BY-NC 4.0',
          attributionUrl: 'https://tatoeba.org/en/audio/of/a',
        },
      ],
      targetAudio: [],
    });
    entry('tatoeba:3:4', {
      sourceAttribution: {
        author: 'a',
        license: 'PROBLEM',
        url: 'https://tatoeba.org/en/sentences/show/3',
      },
    });
    entry('tatoeba:5:6', { sourceUrl: 'https://unrelated.example/5' });
    entry('tatoeba:7:8', { review: 'reviewed' });
    const { body } = await read();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].sourceAudio).toEqual([]);
    expect(body.counts).toEqual({ total: 1, audioPairs: 0, sourceAudio: 0, targetAudio: 0 });
    expect((await read('hasAudio=yes')).body.items).toEqual([]);
  });

  it('searches literally, filters language/source/audio, and pages with stable cursors', async () => {
    entry('tatoeba:1:2', { sourceText: '100%_ café' });
    entry('tatoeba:3:4', { sourceText: 'Other', targetAudio: [] });
    entry('tatoeba:5:6', { sourceText: 'Third', sourceAudio: [], targetAudio: [] });
    const first = (await read('limit=1')).body;
    expect(first.items.map((x: { id: string }) => x.id)).toEqual(['tatoeba:1:2']);
    expect(first.nextCursor).toBe('tatoeba:1:2');
    const next = (await read(`limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).body;
    expect(next.items[0].id).toBe('tatoeba:3:4');
    expect((await read('q=100%25_')).body.items).toHaveLength(1);
    expect((await read('q=cafe%CC%81')).body.items).toHaveLength(1);
    expect((await read('q=%E4%BD%A0%E5%A5%BD')).body.items).toHaveLength(3);
    expect((await read('hasAudio=yes')).body.matchingTotal).toBe(2);
    expect((await read('source=fleurs')).body.items).toEqual([]);
    expect((await read('source=fleurs')).body.counts.total).toBe(3);
  });

  it('looks up exact public text in order, preserves case/punctuation, and returns explicit misses', async () => {
    entry();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not call upstream'));
    try {
      const response = await lookup({
        sourceLang: 'eng',
        targetLang: 'cmn',
        texts: [' Hello! ', 'hello!', 'Hello', 'unknown'],
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const body = (await response.json()) as {
        results: { text: string; state: string; matches: unknown[] }[];
      };
      expect(body.results.map((x) => x.state)).toEqual(['found', 'missing', 'missing', 'missing']);
      expect(body.results[0]!.text).toBe(' Hello! ');
      expect(body.results[0]!.matches).toHaveLength(1);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it('bounds ambiguous lookup output and resolves individual items with reverse orientation', async () => {
    for (let n = 1; n <= 25; n++) entry(`tatoeba:${n}:${n + 100}`);
    const response = await lookup({ sourceLang: 'eng', targetLang: 'cmn', texts: ['Hello!'] });
    const data = (await response.json()) as {
      results: { matches: unknown[]; total: number; more: boolean }[];
    };
    expect(data.results[0]!.matches).toHaveLength(20);
    expect(data.results[0]).toMatchObject({ total: 25, more: true });
    const detail = await app.request(
      `${base}/tatoeba%3A1%3A101?sourceLang=cmn&targetLang=eng`,
      undefined,
      env,
    );
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      item: { sourceText: '你好！', targetText: 'Hello!' },
    });
  });

  it('filters exact lookup before limiting alternatives and reports filtered totals', async () => {
    for (let n = 100; n < 125; n++)
      entry(`tatoeba:${n}:${n + 100}`, { sourceAudio: [], targetAudio: [] });
    entry('tatoeba:999:1000');
    const body = { sourceLang: 'eng', targetLang: 'cmn', texts: ['Hello!'], hasAudio: 'yes' };
    const response = await lookup(body);
    expect(await response.json()).toMatchObject({
      results: [{ state: 'found', total: 1, more: false, matches: [{ id: 'tatoeba:999:1000' }] }],
    });
    expect(await (await lookup({ ...body, source: 'fleurs' })).json()).toMatchObject({
      results: [{ state: 'missing', total: 0, more: false, matches: [] }],
    });
    for (const filters of [
      { source: 'unknown' },
      { hasAudio: 'no' },
      { source: [] },
      { hasAudio: true },
    ])
      expect((await lookup({ ...body, ...filters })).status).toBe(400);
  });

  it('keeps Simplified and Traditional Chinese variants distinct for app lookups', async () => {
    entry('tatoeba:10:11', { sourceText: 'Learn', targetText: '学习', targetScript: 'Hans' });
    entry('tatoeba:10:12', { sourceText: 'Learn', targetText: '學習', targetScript: 'Hant' });
    const response = await lookup({
      sourceLang: 'eng',
      targetLang: 'cmn',
      targetScript: 'Hant',
      texts: ['Learn'],
    });
    expect(await response.json()).toMatchObject({
      results: [
        { state: 'found', total: 1, matches: [{ targetText: '學習', targetScript: 'Hant' }] },
      ],
    });
    expect((await read('sourceLang=cmn&targetLang=eng&sourceScript=Hans')).body.items).toHaveLength(
      1,
    );
    expect((await app.request(`${base}?targetScript=traditional`, undefined, env)).status).toBe(
      400,
    );
  });

  it('validates languages, pagination, lookup bodies and applies read budgets', async () => {
    for (const query of [
      'sourceLang=en',
      'targetLang=zh-Hant',
      'sourceLang=eng&targetLang=eng',
      'hasAudio=no',
      'source=unknown',
      'limit=0',
      'limit=-1',
      'limit=NaN',
      'limit=1.5',
      'cursor=bad/slash',
    ]) {
      expect((await app.request(`${base}?${query}`, undefined, env)).status).toBe(400);
    }
    for (const body of [
      {},
      { sourceLang: 'eng', targetLang: 'cmn', texts: [] },
      { sourceLang: 'eng', targetLang: 'cmn', texts: [''] },
      { sourceLang: 'eng', targetLang: 'cmn', texts: [3] },
    ])
      expect((await lookup(body)).status).toBe(400);
    const badJson = await app.request(`${base}/lookup`, { method: 'POST', body: '{' }, env);
    expect(badJson.status).toBe(400);
    const large = await app.request(
      `${base}/lookup`,
      { method: 'POST', body: 'x'.repeat(128001) },
      env,
    );
    expect(large.status).toBe(413);
    env.SPEECH_RATE = { limit: async () => ({ success: false }) };
    expect((await app.request(base, undefined, env)).status).toBe(429);
    expect((await lookup({})).headers.get('Retry-After')).toBe('60');
  });
});
