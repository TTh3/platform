// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from './auth.js';
import { Logger } from './logger.js';
import { loggerAuth } from './logger-auth.setup.js';
import {
  LOG_PARTITION_BYTES,
  LOG_PARTITION_LIMIT,
  LOG_TOTAL_BYTES,
  logStorageKey,
} from './logger-store.js';

describe('Logger principal isolation (#960)', () => {
  const logs: Logger[] = [];
  let fetchMock: ReturnType<typeof vi.fn>;
  const sent = () =>
    fetchMock.mock.calls.map(([, init]) => ({
      token: (init.headers as Record<string, string>).Authorization,
      messages: JSON.parse(init.body as string).entries.map(
        (entry: { message: string }) => entry.message,
      ),
    }));
  const create = (auth: ReturnType<typeof loggerAuth>['auth']) => {
    const log = new Logger('isolation', 'https://api.test', auth);
    logs.push(log);
    return log;
  };
  beforeEach(() => {
    localStorage.clear();
    fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    for (const log of logs.splice(0)) log.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps unsent A entries out of B views and uploads, then resumes only as A', async () => {
    const { auth, session } = loggerAuth();
    const log = create(auth);
    log.info('A-only');
    session.change(null);
    session.change('B');
    expect(log.entries()).toEqual([]);
    expect(log.dump()).not.toContain('A-only');
    log.info('B-only');
    await log.flush();
    session.change('A');
    await log.flush();
    expect(sent()).toEqual([
      { token: 'Bearer token-B', messages: ['B-only'] },
      { token: 'Bearer token-A', messages: ['A-only'] },
    ]);
  });

  it('never attributes guest events to the next signed-in account', async () => {
    const { auth, session } = loggerAuth(null);
    const log = create(auth);
    log.warn('guest-only');
    session.change('A');
    await log.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.dump()).not.toContain('guest-only');
    session.change(null);
    expect(log.entries().map((entry) => entry.message)).toEqual(['guest-only']);
  });

  it.each([204, 429, 401, 404, 500, 408])(
    'isolates late A response %i from B upload state',
    async (status) => {
      const { auth, session } = loggerAuth();
      const log = create(auth);
      let release!: (response: Response) => void;
      fetchMock.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      );
      log.info('A-only');
      const pending = log.flush();
      session.change('B');
      log.info('B-only');
      await log.flush();
      release(new Response(null, { status }));
      await pending;
      await log.flush();
      expect(session.user?.id).toBe('B');
      expect(sent()).toEqual([
        { token: 'Bearer token-A', messages: ['A-only'] },
        { token: 'Bearer token-B', messages: ['B-only'] },
      ]);
      expect(log.entries().map((entry) => entry.message)).toEqual(['B-only']);
    },
  );

  it('clear invalidates an old upload without skipping new entries', async () => {
    const { auth } = loggerAuth();
    const log = create(auth);
    let release!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    log.info('before-clear');
    const pending = log.flush();
    log.clear();
    log.info('after-clear');
    release(new Response(null, { status: 204 }));
    await pending;
    await log.flush();
    expect(sent().map((call) => call.messages)).toEqual([['before-clear'], ['after-clear']]);
  });

  it('coalesces same-account flushes across token refresh while an upload is in flight', async () => {
    const { auth, session } = loggerAuth();
    const log = create(auth);
    let release!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    log.info('A-single-upload');
    const first = log.flush();
    session.change('B');
    session.change('A', 'refreshed-A');
    const resumed = log.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release(new Response(null, { status: 204 }));
    await Promise.all([first, resumed]);
    await log.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('restores only the current account and its upload watermark after reload', async () => {
    const { auth, session } = loggerAuth();
    const first = create(auth);
    first.info('A-sent');
    await first.flush();
    first.info('A-pending');
    session.change('B');
    first.info('B-pending');
    first.destroy();
    const second = create(auth);
    expect(second.entries().map((entry) => entry.message)).toEqual(['B-pending']);
    await second.flush();
    session.change('A', 'A-refreshed');
    await second.flush();
    expect(sent()).toEqual([
      { token: 'Bearer token-A', messages: ['A-sent'] },
      { token: 'Bearer token-B', messages: ['B-pending'] },
      { token: 'Bearer A-refreshed', messages: ['A-pending'] },
    ]);
  });

  it.each([
    [{ ts: 1, level: 'info', category: 'app', message: 'unknown-owner' }],
    { entries: [{ ts: 1, level: 'info', category: 'app', message: 'unknown-owner' }], uploaded: 0 },
  ])('discards unknown-owner legacy storage without exposing or uploading it', async (legacy) => {
    localStorage.setItem('fas_logs:isolation', JSON.stringify(legacy));
    const { auth } = loggerAuth();
    const log = create(auth);
    expect(log.entries()).toEqual([]);
    await log.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem('fas_logs:isolation')).toBeNull();
  });

  it('destroy removes listeners and prevents late uploads and global error capture', async () => {
    const { auth, session } = loggerAuth();
    const log = create(auth);
    log.info('before-destroy');
    log.destroy();
    expect(session.listenerCount).toBe(0);
    session.change('B');
    window.dispatchEvent(new ErrorEvent('error', { message: 'after-destroy' }));
    await log.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.dump()).not.toContain('after-destroy');
  });

  it('a late 401 after destruction cannot sign out the surviving auth session', async () => {
    const { auth, session } = loggerAuth();
    const log = create(auth);
    let release!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    log.info('before-destroy');
    const pending = log.flush();
    log.destroy();
    release(new Response(null, { status: 401 }));
    await pending;
    expect(session.user?.id).toBe('A');
  });

  it('handles real cross-tab auth events without overwriting another account queue', async () => {
    localStorage.setItem('fas:session', JSON.stringify({ token: 'token-A', user: { id: 'A' } }));
    const auth = new Auth('isolation', 'https://api.test');
    const log = create(auth);
    log.info('A-tab');
    localStorage.setItem('fas:session', JSON.stringify({ token: 'token-B', user: { id: 'B' } }));
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'fas:session', storageArea: localStorage }),
    );
    expect(log.entries()).toEqual([]);
    log.info('B-tab');
    const other = create(loggerAuth('A').auth);
    other.info('A-other-tab');
    expect(localStorage.getItem(logStorageKey('isolation', 'user:B'))).toContain('B-tab');
    expect(log.dump()).not.toContain('A-other-tab');
    await log.flush();
    const uploads = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/logs'));
    expect(uploads).toHaveLength(1);
    expect(
      JSON.parse(uploads[0]![1].body).entries.map((entry: { message: string }) => entry.message),
    ).toEqual(['B-tab']);
  });

  it('keeps 429 backoff with A across reload without pausing B', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const { auth, session } = loggerAuth();
    let log = create(auth);
    log.info('A-capped');
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await log.flush();
    log.destroy();
    log = create(auth);
    await log.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    session.change('B');
    log.info('B-available');
    await log.flush();
    session.change('A', 'fresh-A');
    await log.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date('2026-12-10T00:00:01Z'));
    await log.flush();
    expect(sent().at(-1)).toEqual({ token: 'Bearer fresh-A', messages: ['A-capped'] });
  });

  it('keeps network retries bound to the original principal', async () => {
    const { auth, session } = loggerAuth();
    const log = create(auth);
    log.info('A-retry');
    fetchMock.mockRejectedValueOnce(new Error('network failed'));
    await log.flush();
    session.change('B');
    await log.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    session.change('A', 'refreshed-A');
    await log.flush();
    expect(sent().at(-1)).toEqual({ token: 'Bearer refreshed-A', messages: ['A-retry'] });
  });

  it('bounds all account partitions and evicts inactive payloads without changing attribution', async () => {
    const { auth, session } = loggerAuth();
    const log = create(auth);
    for (let principal = 0; principal < 9; principal++) {
      session.change(`P${principal}`);
      for (let i = 0; i < 20; i++) log.info(`P${principal}-${i}`, { sample: 'x'.repeat(8000) });
    }
    const stored = Array.from(
      { length: localStorage.length },
      (_, index) => localStorage.key(index)!,
    )
      .filter((key) => key.startsWith('fas_logs:v2:isolation:'))
      .map((key) => ({ key, raw: localStorage.getItem(key)! }));
    expect(stored.length).toBeLessThanOrEqual(LOG_PARTITION_LIMIT);
    expect(
      stored.reduce((bytes, entry) => bytes + new TextEncoder().encode(entry.raw).length, 0),
    ).toBeLessThanOrEqual(LOG_TOTAL_BYTES);
    for (const entry of stored)
      expect(new TextEncoder().encode(entry.raw).length).toBeLessThanOrEqual(LOG_PARTITION_BYTES);
    expect(localStorage.getItem(logStorageKey('isolation', 'user:P0'))).toBeNull();
    session.change('P0');
    expect(log.entries()).toEqual([]);
    await log.flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('bounds oversized or unserializable data and snapshots caller-owned objects', async () => {
    const { auth } = loggerAuth();
    const log = create(auth);
    const data = { value: 'safe' };
    log.info('copied', data);
    data.value = 'x'.repeat(100_000);
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(() => log.info('circular', circular)).not.toThrow();
    expect(() => log.info('oversized', { value: 'x'.repeat(100_000) })).not.toThrow();
    await log.flush();
    expect(sent()[0]!.messages).toEqual(['copied']);
    expect(log.entries()[0]!.data).toEqual({ value: 'safe' });
    expect(localStorage.getItem(logStorageKey('isolation', 'user:A'))).not.toContain('token-A');
  });
});
