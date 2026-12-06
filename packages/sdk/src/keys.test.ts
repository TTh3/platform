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
