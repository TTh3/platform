import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Auth } from './auth.js';
import {
  Generation,
  type GenerationCatalogueEntry,
  GenerationError,
  type GenerationJob,
  type GenerationSubmission,
  generationRetryDelay,
  generationVoices,
} from './generation.js';

const base = 'https://api.example/v1/apps/books/generation';
const models = [{ model: 'kokoro', modelVersion: '1.0' }];
const job = (id: string, leaseExpiresAt = Date.now() + 900_000): GenerationJob => ({
  id,
  setId: 's1',
  key: `ch1:${id}`,
  input: { text: 'Hello.' },
  model: 'kokoro',
  modelVersion: '1.0',
  params: { voice: 'af' },
  formats: ['audio/ogg'],
  maxBytes: 1_000_000,
  leaseToken: `lease-${id}`,
  leaseExpiresAt,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const client = (token: string | null = 'tok') =>
  new Generation('books', 'https://api.example', {
    token,
    handleUnauthorized: vi.fn(),
  } as unknown as Auth);
function mockFetch(...responses: Response[]) {
  const fetch = vi.fn();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());

describe('generation SDK', () => {
  it('looks up shared speech publicly and requests it with the owner session', async () => {
    const clip = { text: '你好', profileId: 'zh-kokoro-v1-yunxi-v1' };
    const ready = { clipId: 'id', state: 'ready', url: '/v1/generation/speech/id/audio/take.m4a' };
    const fetch = mockFetch(json({ clips: [ready] }), json({ clips: [ready] }), json(ready));
    const speech = client().speech;
    const absolute = { ...ready, url: `https://api.example${ready.url}` };
    expect(await speech.lookup([clip])).toEqual([absolute]);
    expect(await speech.request([clip])).toEqual([absolute]);
    expect(await speech.get('id')).toEqual(absolute);
    expect(fetch.mock.calls[0]![0]).toBe('https://api.example/v1/generation/speech/lookup');
    expect(fetch.mock.calls[0]![1].headers.Authorization).toBeUndefined();
    expect(fetch.mock.calls[1]![0]).toBe(`${base}/speech/requests`);
    expect(fetch.mock.calls[1]![1].headers.Authorization).toBe('Bearer tok');
  });

  it('lists speech without auth, encodes filters and resolves only ready URLs', async () => {
    const ready = {
      clipId: 'a',
      state: 'ready',
      url: '/audio/a.m4a',
      text: '你好 & café',
      profileId: 'voice',
      createdAt: 1234,
    };
    const pending = {
      clipId: 'b',
      state: 'pending',
      text: 'Hello',
      profileId: 'voice',
      createdAt: 5678,
    };
    const result = {
      clips: [ready, pending],
      nextCursor: 'b',
      counts: { total: 10, ready: 5, pending: 3, unavailable: 2 },
    };
    const fetch = mockFetch(json(result), json({ ...result, clips: [], nextCursor: null }));
    expect(
      await client(null).speech.list({
        q: '你好 & café',
        state: 'all',
        profileId: 'voice',
        cursor: 'a',
        limit: 10,
      }),
    ).toEqual({
      ...result,
      clips: [{ ...ready, url: 'https://api.example/audio/a.m4a' }, pending],
    });
    const url = new URL(fetch.mock.calls[0]![0]);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: '你好 & café',
      state: 'all',
      profileId: 'voice',
      cursor: 'a',
      limit: '10',
    });
    expect(fetch.mock.calls[0]![1]).toBeUndefined();
    expect((await client().speech.list()).nextCursor).toBeNull();
    expect(fetch.mock.calls[1]![0]).toBe('https://api.example/v1/generation/speech');
  });

  it('surfaces public speech list errors and retry timing', async () => {
    mockFetch(new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } }));
    await expect(client(null).speech.list()).rejects.toMatchObject({
      name: 'GenerationError',
      status: 429,
      retryAfterMs: 2000,
      message: 'slow down',
    });
  });

  it('owner creates a set, adds jobs, withdraws and blocks with the session', async () => {
    const set = {
      id: 's1',
      kind: 'tts',
      ...models[0],
      params: {},
      formats: ['audio/ogg'],
      maxBytes: 1,
      replicas: 1,
    };
    const fetch = mockFetch(
      json({ set }, 201),
      json({ jobs: [{ id: 'j1', key: 'a', status: 'open' }] }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 204 }),
    );
    const gen = client();
    const { id: _id, ...opts } = set;
    expect(await gen.createSet(opts as never)).toEqual(set);
    expect(await gen.addJobs('s1', [{ key: 'a', input: { text: 'Hi' } }])).toEqual([
      { id: 'j1', key: 'a', status: 'open' },
    ]);
    await gen.withdraw('j1');
    await gen.blockContributor('u 2');
    expect(fetch.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
      ['POST', `${base}/sets`],
      ['POST', `${base}/sets/s1/jobs`],
      ['DELETE', `${base}/artifacts/j1`],
      ['POST', `${base}/contributors/u%202/block`],
    ]);
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({
      jobs: [{ key: 'a', input: { text: 'Hi' } }],
    });
    expect(fetch.mock.calls[0]![1].headers.Authorization).toBe('Bearer tok');
  });

  it('owner lists sets and pages jobs', async () => {
    const sets = [{ id: 's1', counts: { jobs: 2, open: 1 } }];
    const page = { jobs: [{ id: 'j1', key: 'a' }], nextCursor: 'a' };
    const fetch = mockFetch(json({ sets }), json(page), json({ jobs: [], nextCursor: null }));
    const gen = client();
    expect(await gen.listSets()).toEqual(sets);
    expect(await gen.listJobs('s 1', { status: 'accepted', cursor: 'ch1:a', limit: 2 })).toEqual(
      page,
    );
    await gen.listJobs('s1');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${base}/sets`,
      `${base}/sets/s%201/jobs?status=accepted&cursor=ch1%3Aa&limit=2`,
      `${base}/sets/s1/jobs`,
    ]);
    expect(fetch.mock.calls[0]![1].headers.Authorization).toBe('Bearer tok');
  });

  it('owner reads one job with its whole input', async () => {
    const one = { id: 'j 1', key: 'a', input: { text: 'Long.' } };
    const fetch = mockFetch(json({ job: one }));
    expect(await client().getJob('s1', 'j 1')).toEqual(one);
    expect(fetch.mock.calls[0]![0]).toBe(`${base}/sets/s1/jobs/j%201`);
  });

  it('openWork returns this app’s claimable sets', async () => {
    const set = { setId: 's1', kind: 'tts', ...models[0], params: {}, open: 3 };
    const fetch = mockFetch(
      json({ apps: [{ appId: 'books', oneliner: null, sets: [set] }] }),
      json({ apps: [] }),
      new Response('blocked from contributing to this app', { status: 403 }),
    );
    expect(await client().openWork()).toEqual([set]);
    expect(await client().openWork()).toEqual([]);
    await expect(client().openWork()).rejects.toThrow('blocked');
    expect(fetch.mock.calls[0]![0]).toBe('https://api.example/v1/generation/open?appId=books');
  });

  it('models lists the public catalogue; generationVoices picks voices by language (#886)', async () => {
    const entry = {
      model: 'kokoro',
      version: 'v1.1-zh',
      languages: { en: ['af_maple'], zh: ['zf_001', 'zm_009'] },
    } as unknown as GenerationCatalogueEntry;
    const fetch = mockFetch(json({ models: [entry] }));
    expect(await client(null).models()).toEqual([entry]);
    expect(fetch.mock.calls[0]![0]).toBe('https://api.example/v1/generation/models');
    expect(generationVoices(entry, 'zh-Hans')).toEqual(['zf_001', 'zm_009']);
    expect(generationVoices(entry, 'ru')).toEqual([]);
    expect(generationVoices(entry)).toEqual(['af_maple', 'zf_001', 'zm_009']);
  });

  it('surfaces a 409 for a key re-added with different input', async () => {
    mockFetch(new Response('key a exists with a different input', { status: 409 }));
    await expect(client().addJobs('s1', [{ key: 'a', input: { text: 'x' } }])).rejects.toThrow(
      'different input',
    );
  });

  it('claim returns the job, or null on 204', async () => {
    const fetch = mockFetch(json({ job: job('j1') }), new Response(null, { status: 204 }));
    const gen = client();
    expect((await gen.claim({ setId: 's1', models }))?.id).toBe('j1');
    expect(await gen.claim({ models })).toBeNull();
    expect(fetch.mock.calls[0]![0]).toBe(`${base}/claim`);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ setId: 's1', models });
  });

  it('claim, submit and extendLease send one X-Runner-Id per browser install', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
    });
    const fetch = mockFetch(
      json({ job: job('j1') }),
      json({ leaseExpiresAt: 1 }),
      json({ submissionId: 'sub1', status: 'pending' }, 202),
    );
    const gen = client();
    const j = (await gen.claim({ models }))!;
    await gen.extendLease(j);
    await gen.submit(j, new Blob(['ogg'], { type: 'audio/ogg' }));
    const ids = fetch.mock.calls.map(([, init]) => init.headers['X-Runner-Id']);
    expect(ids[0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(ids).toEqual([ids[0], ids[0], ids[0]]);
    expect(stored.get('fas:generation-runner')).toBe(ids[0]);
    // Storage that throws (private mode, blocked): one id for the page's lifetime.
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
    });
    const f2 = mockFetch(json({ job: job('j2') }), json({ job: job('j3') }));
    await gen.claim({ models });
    await client().claim({ models });
    const [a, b] = f2.mock.calls.map(([, init]) => init.headers['X-Runner-Id']);
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(b).toBe(a);
  });

  it('submit sends multipart file + meta with the lease token and attestation', async () => {
    const fetch = mockFetch(json({ submissionId: 'sub1', status: 'pending' }, 202));
    const file = new Blob(['ogg'], { type: 'audio/ogg' });
    const result = await client().submit(job('j1'), file, {
      meta: { t: [0, 1] },
      attestation: 'att',
    });
    expect(result).toEqual({ submissionId: 'sub1', status: 'pending' });
    const [url, init] = fetch.mock.calls[0]!;
    expect([init.method, url]).toEqual(['PUT', `${base}/jobs/j1/result`]);
    expect(init.headers).toMatchObject({ 'X-Lease-Token': 'lease-j1', 'X-Attestation': 'att' });
    expect(init.headers['Content-Type']).toBeUndefined();
    const body = init.body as FormData;
    expect(await (body.get('file') as Blob).text()).toBe('ogg');
    expect(JSON.parse(body.get('meta') as string)).toEqual({ t: [0, 1] });
  });

  it('recordAttempts posts attempt records (#827)', async () => {
    const fetch = mockFetch(json({ recorded: 1 }));
    const events = [{ jobId: 'j1', runner: 'browser', reason: 'submitted', wallMs: 1200 }] as const;
    expect(await client().recordAttempts([...events])).toBe(1);
    expect(fetch.mock.calls[0]![0]).toBe(`${base}/events`);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ events });
  });

  it('mySubmissions lists the caller’s submissions; signed out throws before fetching', async () => {
    const submissions = [
      {
        submissionId: 'sub1',
        jobId: 'j1',
        setId: 'set1',
        key: 'ch1',
        status: 'rejected',
        reason: 'audio is too short for the text',
        bytes: 3,
        contentType: 'audio/ogg',
        createdAt: 1,
        decidedAt: 2,
        durationMs: 1500,
        report: null,
        input: { text: 'Hello.' },
        artifact: null,
      },
      {
        submissionId: 'sub2',
        jobId: 'j2',
        setId: 'set1',
        key: 'ch2',
        status: 'accepted',
        reason: null,
        bytes: 3,
        contentType: 'audio/ogg',
        createdAt: 3,
        decidedAt: 4,
        durationMs: 2000,
        report: { good: true, note: null, at: 5 },
        input: { text: 'World.' },
        artifact: { url: 'https://api/a/j2?v=1', metaUrl: 'https://api/a/j2/meta?v=1' },
      },
    ] satisfies GenerationSubmission[];
    const fetch = mockFetch(json({ submissions }));
    expect(await client().mySubmissions()).toEqual(submissions);
    expect(fetch.mock.calls[0]![0]).toBe(`${base}/submissions`);
    await expect(client(null).claim({ models })).rejects.toThrow('Not signed in');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('report sends the caller’s Good / Not good; review sends the owner’s verdict on a version (#831)', async () => {
    const report = { good: false, note: 'cuts off', at: 1 };
    const review = { status: 'needs_changes', note: null, by: 'alice', at: 2 } as const;
    const fetch = mockFetch(json({ report }), json({ review }));
    expect(await client().report('sub 1', false, 'cuts off')).toEqual(report);
    expect(fetch.mock.calls[0]![0]).toBe(`${base}/submissions/sub%201/report`);
    expect(fetch.mock.calls[0]![1]).toEqual(expect.objectContaining({ method: 'PUT' }));
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ good: false, note: 'cuts off' });
    expect(await client().review('j1', 'sub1', 'needs_changes')).toEqual(review);
    expect(fetch.mock.calls[1]![0]).toBe(`${base}/artifacts/j1/review`);
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({
      submissionId: 'sub1',
      status: 'needs_changes',
    });
  });

  it('contribute loops claim → generate → submit until there is no work', async () => {
    const fetch = mockFetch(
      json({ job: job('j1') }),
      json({ submissionId: 's1', status: 'pending' }, 202),
      json({ job: job('j2') }),
      json({ submissionId: 's2', status: 'pending' }, 202),
      new Response(null, { status: 204 }),
    );
    const generate = vi.fn(async (j: GenerationJob) => ({
      file: new Blob([j.input.text]),
      meta: { id: j.id },
    }));
    const onProgress = vi.fn();
    expect(await client().contribute({ setId: 's1', models, generate, onProgress })).toEqual({
      submitted: 2,
      stopped: 'no-work',
    });
    expect(generate.mock.calls.map(([j]) => j.id)).toEqual(['j1', 'j2']);
    expect(onProgress.mock.calls.map(([e]) => [e.stage, e.job.id, e.submitted])).toEqual([
      ['generating', 'j1', 0],
      ['submitted', 'j1', 1],
      ['generating', 'j2', 1],
      ['submitted', 'j2', 2],
    ]);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('contribute abandons a job whose lease expired and stops on abort', async () => {
    let fetch = mockFetch(json({ job: job('j1', Date.now() - 1) }));
    const file = { file: new Blob(['x']) };
    expect(await client().contribute({ models, generate: async () => file })).toEqual({
      submitted: 0,
      stopped: 'lease-expired',
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    fetch = mockFetch(json({ job: job('j2') }));
    const generate = async () => {
      controller.abort();
      return file;
    };
    expect(await client().contribute({ models, generate, signal: controller.signal })).toEqual({
      submitted: 0,
      stopped: 'aborted',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('extendLease posts the lease token and updates the job; a 409 at the cap throws', async () => {
    const fetch = mockFetch(
      json({ leaseExpiresAt: 123 }),
      new Response('{"error":"the lease cannot be extended further"}', { status: 409 }),
    );
    const j = job('j1');
    expect(await client().extendLease(j)).toBe(123);
    expect(j.leaseExpiresAt).toBe(123);
    const [url, init] = fetch.mock.calls[0]!;
    expect([init.method, url]).toEqual(['POST', `${base}/jobs/j1/lease`]);
    expect(init.headers).toMatchObject({ 'X-Lease-Token': 'lease-j1' });
    await expect(client().extendLease(j)).rejects.toThrow('cannot be extended');
  });

  describe('contribute keeps a long job leased', () => {
    afterEach(() => vi.useRealTimers());
    const minutes = (n: number) => n * 60_000;

    it('extends within 5 minutes of expiry while generating, then submits', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const now = Date.now();
      const fetch = mockFetch(
        json({ job: job('j1', now + minutes(15)) }),
        json({ leaseExpiresAt: now + minutes(25) }),
        json({ leaseExpiresAt: now + minutes(35) }),
        json({ submissionId: 's1', status: 'pending' }, 202),
        new Response(null, { status: 204 }),
      );
      const generate = async () => {
        await vi.advanceTimersByTimeAsync(minutes(25)); // past the original 15-minute lease
        return { file: new Blob(['x']) };
      };
      // No onProgress: the count must not depend on it.
      expect(await client().contribute({ models, generate })).toEqual({
        submitted: 1,
        stopped: 'no-work',
      });
      expect(fetch.mock.calls.map(([url]) => url.slice(base.length))).toEqual([
        '/claim',
        '/jobs/j1/lease',
        '/jobs/j1/lease',
        '/jobs/j1/result',
        '/claim',
      ]);
    });

    it('keeps the retry backoff when frequent worker heartbeats request renewal after a transient failure', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const now = Date.now();
      const fetch = mockFetch(
        json({ job: job('j1', now + minutes(15)) }),
        json({ error: 'busy' }, 503),
        json({ leaseExpiresAt: now + minutes(25) }),
        json({ submissionId: 's1', status: 'pending' }, 202),
        new Response(null, { status: 204 }),
      );
      await client().contribute({
        models,
        generate: async (_job, lease) => {
          await vi.advanceTimersByTimeAsync(minutes(10));
          expect(fetch).toHaveBeenCalledTimes(2);
          for (let i = 0; i < 29; i++) {
            await vi.advanceTimersByTimeAsync(1000);
            await lease.renew();
          }
          expect(fetch).toHaveBeenCalledTimes(2);
          await vi.advanceTimersByTimeAsync(1000);
          await lease.renew();
          expect(fetch).toHaveBeenCalledTimes(3);
          return { file: new Blob(['audio']) };
        },
      });
      expect(fetch).toHaveBeenCalledTimes(5);
    });

    it('abandons the job only once extending fails', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const now = Date.now();
      const fetch = mockFetch(
        json({ job: job('j1', now + minutes(15)) }),
        new Response('{"error":"cap"}', { status: 409 }),
      );
      const generate = async () => {
        await vi.advanceTimersByTimeAsync(minutes(20));
        return { file: new Blob(['x']) };
      };
      expect(await client().contribute({ models, generate })).toEqual({
        submitted: 0,
        stopped: 'lease-expired',
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    });
  });

  it('generationRetryDelay retries network failures, 5xx, 408 and 429 with Retry-After only', () => {
    expect(generationRetryDelay(new TypeError('Failed to fetch'), 0)).toBe(2_000);
    expect(generationRetryDelay(new TypeError('Failed to fetch'), 3)).toBe(16_000);
    expect(generationRetryDelay(new TypeError('Failed to fetch'), 9)).toBe(60_000);
    expect(generationRetryDelay(new GenerationError('x', 503), 1)).toBe(4_000);
    expect(generationRetryDelay(new GenerationError('x', 502, 7_000), 0)).toBe(7_000);
    expect(generationRetryDelay(new GenerationError('x', 408), 0)).toBe(2_000);
    expect(generationRetryDelay(new GenerationError('x', 429, 5_000), 0)).toBe(5_000);
    expect(generationRetryDelay(new GenerationError('daily limit', 429), 0)).toBeNull();
    expect(generationRetryDelay(new GenerationError('x', 403), 0)).toBeNull();
    expect(generationRetryDelay(new Error('Not signed in.'), 0)).toBeNull();
  });

  it('failed requests carry their status and Retry-After', async () => {
    mockFetch(new Response('busy', { status: 429, headers: { 'Retry-After': '12' } }));
    const err = await client()
      .claim({ models })
      .catch((e) => e);
    expect(err).toBeInstanceOf(GenerationError);
    expect([err.message, err.status, err.retryAfterMs]).toEqual(['busy', 429, 12_000]);
  });

  describe('contribute rides out network failures (#819 parity)', () => {
    afterEach(() => vi.useRealTimers());

    it('retries a claim that failed transiently, but not a final failure', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const fetch = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(new Response('down', { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetch);
      const running = client().contribute({ models, generate: vi.fn() });
      await vi.advanceTimersByTimeAsync(6_000); // 2 s, then 4 s
      expect(await running).toEqual({ submitted: 0, stopped: 'no-work' });
      expect(fetch).toHaveBeenCalledTimes(3);

      mockFetch(new Response('limit', { status: 429 }));
      await expect(client().contribute({ models, generate: vi.fn() })).rejects.toThrow('limit');
    });

    it('sends the same file again until it goes through, never generating twice', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(json({ job: job('j1') }))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(new Response('', { status: 502 }))
        .mockResolvedValueOnce(json({ submissionId: 's1', status: 'pending' }, 202))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetch);
      const file = new Blob(['audio']);
      const generate = vi.fn(async () => ({ file }));
      const running = client().contribute({ models, generate });
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await running).toEqual({ submitted: 1, stopped: 'no-work' });
      expect(generate).toHaveBeenCalledTimes(1);
      const uploads = fetch.mock.calls.filter(([url]) => url.endsWith('/jobs/j1/result'));
      expect(uploads).toHaveLength(3);
      for (const [, init] of uploads)
        expect(await ((init.body as FormData).get('file') as Blob).text()).toBe('audio');
    });

    it('gives up on the upload 30 s before the lease ends, extending it meanwhile', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const now = Date.now();
      const uploadsAt: number[] = [];
      const fetch = vi.fn(async (url: string) => {
        if (url.endsWith('/claim')) return json({ job: job('j1', now + 6 * 60_000) });
        uploadsAt.push(Date.now());
        if (url.endsWith('/lease')) return new Response('cap', { status: 409 });
        throw new TypeError('Failed to fetch');
      });
      vi.stubGlobal('fetch', fetch);
      const running = client()
        .contribute({ models, generate: async () => ({ file: new Blob(['x']) }) })
        .catch((e) => e);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(await running).toBeInstanceOf(TypeError);
      const paths = fetch.mock.calls.map(([url]) => url.slice(base.length));
      expect(paths[0]).toBe('/claim');
      expect(paths.filter((p) => p === '/jobs/j1/lease')).toHaveLength(1); // 409: no more tries
      // Backoff 2, 4, … 60 s: the last try is the last whose wait ended before the deadline
      expect(Math.max(...uploadsAt)).toBeLessThan(now + 6 * 60_000 - 30_000);
      expect(Math.max(...uploadsAt)).toBeGreaterThan(now + 3 * 60_000);
    });
  });

  it('extends the lease when the generator renews it, without any timer firing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); // timers never run: as if throttled in a hidden tab
    const now = Date.now();
    const fetch = mockFetch(
      json({ job: job('j1', now + 15 * 60_000) }),
      json({ leaseExpiresAt: now + 26 * 60_000 }),
      json({ submissionId: 's1', status: 'pending' }, 202),
      new Response(null, { status: 204 }),
    );
    const generate = async (_job: GenerationJob, lease: { renew(): Promise<void> }) => {
      vi.setSystemTime(now + 5 * 60_000);
      await lease.renew(); // not due yet
      vi.setSystemTime(now + 11 * 60_000);
      await lease.renew();
      vi.setSystemTime(now + 16 * 60_000); // past the first expiry
      return { file: new Blob(['x']) };
    };
    expect(await client().contribute({ models, generate })).toEqual({
      submitted: 1,
      stopped: 'no-work',
    });
    expect(fetch.mock.calls.map(([url]) => url.slice(base.length))).toEqual([
      '/claim',
      '/jobs/j1/lease',
      '/jobs/j1/result',
      '/claim',
    ]);
    vi.useRealTimers();
  });

  it('manifest is public and returns absolute URLs', async () => {
    const fetch = mockFetch(
      json({
        artifacts: [
          {
            key: 'a',
            jobId: 'j1',
            url: '/v1/apps/books/generation/artifacts/j1',
            metaUrl: '/v1/apps/books/generation/artifacts/j1/meta',
          },
          { key: 'b', jobId: 'j2', url: '/v1/apps/books/generation/artifacts/j2' },
        ],
      }),
    );
    const [a, b] = await client(null).manifest('s1');
    expect(fetch.mock.calls[0]![0]).toBe(`${base}/sets/s1/manifest`);
    expect(fetch.mock.calls[0]![1]).toBeUndefined();
    expect(a!.url).toBe(`${base}/artifacts/j1`);
    expect(a!.metaUrl).toBe(`${base}/artifacts/j1/meta`);
    expect(b!.metaUrl).toBeUndefined();
  });
});
