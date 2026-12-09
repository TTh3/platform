import { afterEach, describe, expect, it, vi } from 'vitest';
import { Keys } from './keys.js';

function fakeAuth(token: string | null) {
  return { token, handleUnauthorized: vi.fn() };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).fetch;
});

describe('Keys.status', () => {
  it('returns the configured providers', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(
        async () => new Response(JSON.stringify({ keys: [{ provider: 'openai' }] })),
      );
    globalThis.fetch = fetchMock;
    const keys = new Keys('a', 'https://api.example', fakeAuth('tok'));
    expect(await keys.has('openai')).toBe(true);
    expect(await keys.has('anthropic')).toBe(false);
    expect(fetchMock.mock.calls[0]![1].headers.Authorization).toBe('Bearer tok');
  });

  it('distinguishes configured-but-ungranted keys from usable keys and OAuth connections', async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        keys: [
          { provider: 'anthropic', granted: false },
          { provider: 'openai', granted: true },
          { provider: 'proagentstore', granted: true },
        ],
      }),
    );
    const keys = new Keys('chordbook', 'https://api.example', fakeAuth('tok'));
    expect(await keys.has('anthropic')).toBe(false);
    expect(await keys.has('openai')).toBe(true);
    expect(await keys.has('proagentstore')).toBe(true);
  });

  it.each(['headers', 'body'])(
    'discards status when the account changes during %s loading',
    async (phase) => {
      const auth = fakeAuth('A');
      globalThis.fetch = vi.fn(async () => {
        const data = { keys: [{ provider: 'anthropic', granted: true }] };
        const response = Response.json(data);
        if (phase === 'headers') auth.token = 'B';
        else
          Object.defineProperty(response, 'json', {
            value: async () => {
              auth.token = 'B';
              return data;
            },
          });
        return response;
      });
      expect(await new Keys('chordbook', 'https://api.example', auth).status()).toEqual([]);
    },
  );

  it('returns [] when signed out, without a request', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    expect(await new Keys('a', 'https://api.example', fakeAuth(null)).status()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops an expired session on 401 and returns []', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
    const auth = fakeAuth('tok');
    expect(await new Keys('a', 'https://api.example', auth).status()).toEqual([]);
    expect(auth.handleUnauthorized).toHaveBeenCalledWith('tok');
  });
});

describe('Keys.connect / disconnect', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).window;
  });

  it('asks the backend for the authorize URL, then navigates there', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ url: 'https://pags.example/authorize?x=1' })),
      );
    globalThis.fetch = fetchMock;
    const loc = { href: 'https://chordbook.freeappstore.online/song' };
    (globalThis as Record<string, unknown>).window = { location: loc };
    await new Keys('chordbook', 'https://api.example', fakeAuth('tok')).connect('proagentstore');
    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(url.pathname).toBe('/v1/keys/proagentstore/connect');
    expect(url.searchParams.get('app')).toBe('chordbook');
    expect(url.searchParams.get('return')).toBe('https://chordbook.freeappstore.online/song');
    expect(loc.href).toBe('https://pags.example/authorize?x=1');
  });

  it('throws the backend error and does not navigate', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: 'not_configured' }), { status: 503 }),
      );
    const loc = { href: 'https://chordbook.freeappstore.online/' };
    (globalThis as Record<string, unknown>).window = { location: loc };
    await expect(
      new Keys('chordbook', 'https://api.example', fakeAuth('tok')).connect('proagentstore'),
    ).rejects.toThrow('not_configured');
    expect(loc.href).toBe('https://chordbook.freeappstore.online/');
  });

  it('disconnect sends DELETE for this app', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    globalThis.fetch = fetchMock;
    await new Keys('chordbook', 'https://api.example', fakeAuth('tok')).disconnect('proagentstore');
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://api.example/v1/keys/proagentstore/connect?app=chordbook',
    );
    expect(fetchMock.mock.calls[0]![1].method).toBe('DELETE');
  });
});

describe('Keys.manageUrl', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).window;
  });
  it('returns the platform URL without navigating or spending a key; manage keeps its redirect', () => {
    const href = 'https://chordbook.freeappstore.online/song/selected?source=saved';
    const location = { href };
    (globalThis as Record<string, unknown>).window = { location };
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const keys = new Keys('chordbook', 'https://api.example', fakeAuth('tok'));
    const url = new URL(keys.manageUrl('anthropic'));
    expect(url.origin + url.pathname).toBe('https://api.example/v1/keys');
    expect(url.searchParams.get('app')).toBe('chordbook');
    expect(url.searchParams.get('provider')).toBe('anthropic');
    expect(url.searchParams.get('return')).toBe(href);
    expect(location.href).toBe(href);
    expect(fetchMock).not.toHaveBeenCalled();
    keys.manage('anthropic');
    expect(location.href).toBe(url.toString());
  });
});
