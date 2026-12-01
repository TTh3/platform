import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reports } from './reports.js';

const auth = (token: string | null) => ({ token, handleUnauthorized: vi.fn() });

afterEach(() => {
  delete (globalThis as Record<string, unknown>).fetch;
});

describe('Reports.submit', () => {
  it('posts the report with the bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"ok":true,"duplicate":false}'));
    globalThis.fetch = fetchMock;
    const r = await new Reports('my app', 'https://api.example', auth('tok')).submit({
      contentId: 'a/4',
      reason: 'wrong',
      note: 'garbled',
    });
    expect(r).toEqual({ ok: true, duplicate: false });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.example/v1/apps/my%20app/reports');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toEqual({ contentId: 'a/4', reason: 'wrong', note: 'garbled' });
  });

  it('needs a session', async () => {
    await expect(
      new Reports('a', 'https://api.example', auth(null)).submit({
        contentId: 'x',
        reason: 'other',
      }),
    ).rejects.toThrow('Not signed in.');
  });

  it('surfaces the server error', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response('{"error":"too many reports; try again later"}', { status: 429 }),
      );
    await expect(
      new Reports('a', 'https://api.example', auth('tok')).submit({
        contentId: 'x',
        reason: 'other',
      }),
    ).rejects.toThrow('too many reports');
  });
});
