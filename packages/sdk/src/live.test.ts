import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Auth } from './auth.js';
import { Live, LiveError, type LiveSnapshot, type LiveSyncOptions } from './live.js';
import { LiveChannel } from './live-channel.js';
import type { User } from './types.js';

class TestAuth {
  user: User | null = { id: 'one', login: 'one', avatarUrl: null, dateOfBirth: null };
  token: string | null = 'one';
  listeners = new Set<(user: User | null) => void>();
  onChange(fn: (user: User | null) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  handleUnauthorized = vi.fn();
  change(id: string | null) {
    this.user = id ? { id, login: id, avatarUrl: null, dateOfBirth: null } : null;
    this.token = id;
    for (const listener of this.listeners) listener(this.user);
  }
}
type Wire = { kind: string; id?: string; to?: string; data?: Record<string, unknown> };
let sockets: RelaySocket[] = [],
  channels: LiveChannel[] = [],
  frames: string[] = [];
let intercept: ((frame: Wire, from: RelaySocket, to: RelaySocket) => Wire | null) | undefined;
class RelaySocket {
  readyState = 0;
  bufferedAmount = 0;
  readonly id = randomUUID();
  readonly key: string;
  readonly url: string;
  readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  constructor(value: URL) {
    this.url = String(value);
    this.key = value.searchParams.get('ticket')!;
    sockets.push(this);
    queueMicrotask(() => {
      if (this.readyState === 3) return;
      this.readyState = 1;
      this.fire('message', {
        kind: 'welcome',
        peerId: this.id,
        peers: this.peers(),
        maxFrameBytes: 16384,
      });
      this.presence();
    });
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  fire(type: string, data: unknown) {
    const event = type === 'message' ? { data: JSON.stringify(data) } : data;
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  peers() {
    return sockets
      .filter((socket) => socket.readyState === 1 && socket.key === this.key)
      .map((socket) => ({ id: socket.id, label: 'Device' }));
  }
  presence() {
    for (const socket of sockets)
      if (socket.readyState === 1 && socket.key === this.key)
        socket.fire('message', { kind: 'peers', peers: this.peers() });
  }
  send(text: string) {
    frames.push(text);
    const frame = JSON.parse(text) as Wire;
    for (const socket of sockets) {
      if (
        socket === this ||
        socket.readyState !== 1 ||
        socket.key !== this.key ||
        (frame.to && socket.id !== frame.to)
      )
        continue;
      const delivered = intercept ? intercept(frame, this, socket) : frame;
      if (delivered)
        queueMicrotask(() =>
          socket.fire('message', {
            kind: 'msg',
            id: delivered.id,
            from: this.id,
            data: delivered.data,
          }),
        );
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.fire('close', {});
    this.presence();
  }
}
beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  channels = [];
  frames = [];
  intercept = undefined;
  vi.stubGlobal('WebSocket', RelaySocket);
  vi.stubGlobal('crypto', {
    randomUUID,
    subtle: {
      digest: async (_algorithm: string, bytes: ArrayBuffer) =>
        new Uint8Array(createHash('sha256').update(new Uint8Array(bytes)).digest()).buffer,
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL, init: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({
        ticket: `${String((init.headers as Record<string, string>).Authorization)}|${url.pathname}`,
      }),
    })),
  );
});
afterEach(() => {
  for (const channel of channels) channel.close();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function join(auth = new TestAuth(), topic = 'library', app = 'demo', idleTimeoutMs?: number) {
  const channel = new LiveChannel(app, 'https://api.example', auth as unknown as Auth, topic, {
    ...(idleTimeoutMs ? { idleTimeoutMs } : {}),
  });
  channels.push(channel);
  return channel;
}
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}
async function finish(promise: Promise<void>, max = 20_000): Promise<unknown> {
  let ended = false,
    result: unknown;
  promise.then(
    () => {
      ended = true;
    },
    (error) => {
      ended = true;
      result = error;
    },
  );
  for (let elapsed = 0; elapsed < max && !ended; elapsed += 100)
    await vi.advanceTimersByTimeAsync(100);
  expect(ended).toBe(true);
  return result;
}
async function pair() {
  const a = join(),
    b = join();
  await flush();
  return { a, b };
}

describe('explicit account live sessions', () => {
  it('does no network work before join and keeps bearer tokens out of socket URLs', async () => {
    const auth = new TestAuth(),
      live = new Live('demo', 'https://api.example', auth as unknown as Auth);
    expect(fetch).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
    const channel = await live.join('library', { label: 'Laptop' });
    channels.push(channel);
    await flush();
    expect(channel.state).toBe('open');
    expect(channel.peers[0]?.id).toBe(channel.peerId);
    expect(fetch).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ method: 'POST', body: '{"label":"Laptop"}' }),
    );
    // Real service returns opaque short-lived tickets; the fake encodes scope.
    expect(new URL(sockets[0]!.url).searchParams.has('token')).toBe(false);
    expect(() => channel.send('hello', 'missing')).toThrowError(LiveError);
    sockets[0]!.bufferedAmount = 70000;
    expect(() => channel.send('hello')).toThrow(expect.objectContaining({ code: 'backpressure' }));
  });
  it('exposes distinct same-account peers and refuses closed, oversized and invalid sends', async () => {
    const { a, b } = await pair();
    expect(a.peerId).not.toBe(b.peerId);
    expect(a.peers).toHaveLength(2);
    const seen = vi.fn();
    b.onMessage(seen);
    a.send({ hello: 'world' }, b.peerId!);
    await flush();
    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({ from: a.peerId, data: { hello: 'world' } }),
    );
    expect(() => a.send('é'.repeat(9000))).toThrow(
      expect.objectContaining({ code: 'message_too_large' }),
    );
    expect(() => a.send(undefined)).toThrow(expect.objectContaining({ code: 'invalid_payload' }));
    a.close();
    expect(() => a.send('later')).toThrow(expect.objectContaining({ code: 'not_connected' }));
  });
  it('keeps app/account/topic scopes separate and rejects unknown or signed-out joins', async () => {
    const a = join(),
      otherAuth = new TestAuth();
    otherAuth.change('two');
    const other = join(otherAuth),
      app = join(new TestAuth(), 'library', 'elsewhere'),
      topic = join(new TestAuth(), 'draft');
    await flush();
    expect(a.peers).toHaveLength(1);
    expect(other.peers).toHaveLength(1);
    expect(app.peers).toHaveLength(1);
    expect(topic.peers).toHaveLength(1);
    otherAuth.change(null);
    await expect(
      new Live('demo', 'https://api.example', otherAuth as unknown as Auth).join('topic'),
    ).rejects.toMatchObject({ code: 'signed_out' });
    await expect(
      new Live('demo', 'https://api.example', new TestAuth() as unknown as Auth).join('../bad'),
    ).rejects.toThrow(expect.objectContaining({ code: 'invalid_topic' }));
  });
  it('closes immediately on account change, ignores late callbacks and preserves same-user refresh', async () => {
    const auth = new TestAuth(),
      channel = join(auth);
    await flush();
    auth.change('one');
    expect(channel.state).toBe('open');
    const error = vi.fn();
    channel.onError(error);
    auth.change('two');
    expect(channel.state).toBe('closed');
    expect(auth.listeners.size).toBe(0);
    sockets[0]!.fire('message', {
      kind: 'welcome',
      peerId: 'stale',
      peers: [],
      maxFrameBytes: 16384,
    });
    expect(channel.peerId).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: 'account_changed' }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets).toHaveLength(1);
  });
  it('closes idle sessions and imposes a hard activation ceiling despite activity/reconnects', async () => {
    const idle = join();
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(idle.state).toBe('closed');
    const active = join(new TestAuth(), 'active', 'demo', 900_000);
    await flush();
    for (let step = 0; step < 8; step++) {
      await vi.advanceTimersByTimeAsync(100_000);
      active.send({ step });
    }
    await vi.advanceTimersByTimeAsync(100_000);
    expect(active.state).toBe('closed');
  });
  it('bounds total reconnects without resetting the activation budget', async () => {
    const channel = join();
    await flush();
    for (let attempt = 0; attempt < 4; attempt++) {
      sockets.at(-1)!.close();
      await vi.advanceTimersByTimeAsync(9000);
    }
    expect(sockets).toHaveLength(4);
    expect(channel.state).toBe('closed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(4);
  });
  it('does not reconnect after server quota errors and checks deadlines before throttled timers fire', async () => {
    for (const error of [
      'join_limit',
      'wire_budget_exceeded',
      'message_budget_exceeded',
      'rate_limit_exceeded',
    ]) {
      const channel = join();
      await flush();
      sockets.at(-1)!.fire('message', { kind: 'error', error });
      expect(channel.state).toBe('closed');
    }
    const channel = join();
    await flush();
    const count = sockets.length;
    vi.setSystemTime(Date.now() + 900_001);
    expect(() => channel.send('expired')).toThrow(
      expect.objectContaining({ code: 'not_connected' }),
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sockets).toHaveLength(count);
  });
  it('ignores a late ticket reply after switching accounts and validates device labels', async () => {
    let release!: (value: unknown) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }) as Promise<Response>,
    );
    const auth = new TestAuth(),
      channel = join(auth);
    auth.change('two');
    release({ ok: true, json: async () => ({ ticket: 'old-account-ticket' }) });
    await flush();
    expect(channel.state).toBe('closed');
    expect(sockets).toHaveLength(0);
    await expect(
      new Live('demo', 'https://api.example', auth as unknown as Auth).join('topic', {
        label: 'x'.repeat(65),
      }),
    ).rejects.toThrow(expect.objectContaining({ code: 'invalid_label' }));
  });
  it('cancels lazy activation before any ticket request and links abort to active teardown', async () => {
    const auth = new TestAuth(),
      live = new Live('demo', 'https://api.example', auth as unknown as Auth);
    const before = new AbortController(),
      activation = live.join('topic', { signal: before.signal });
    before.abort();
    await expect(activation).rejects.toMatchObject({ code: 'cancelled' });
    expect(fetch).not.toHaveBeenCalled();
    const changed = live.join('topic');
    auth.change('two');
    await expect(changed).rejects.toMatchObject({ code: 'account_changed' });
    expect(fetch).not.toHaveBeenCalled();
    const during = new AbortController(),
      channel = await live.join('topic', { signal: during.signal });
    channels.push(channel);
    await flush();
    during.abort();
    expect(channel.state).toBe('closed');
    expect(auth.listeners.size).toBe(0);
    await expect(channel.transfer('none', 'later')).rejects.toMatchObject({
      code: 'not_connected',
    });
  });
  it('retries a stale unauthorized ticket reply using a refreshed token for the same account', async () => {
    let release!: (value: unknown) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }) as Promise<Response>,
    );
    const auth = new TestAuth(),
      channel = join(auth);
    auth.token = 'refreshed';
    release({ ok: false, status: 401 });
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(channel.state).toBe('open');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer refreshed',
    });
    expect(auth.handleUnauthorized).toHaveBeenCalledWith('one');
  });
});

describe('acknowledged live handoff', () => {
  it('transfers chunked Unicode JSON and acknowledges only after the receiver applies it', async () => {
    const { a, b } = await pair();
    let applied: unknown, release!: () => void;
    b.receive(async (value) => {
      applied = value;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const value = { content: '🎸'.repeat(6000) };
    let done = false;
    const pending = a.transfer(b.peerId!, value).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(applied).toEqual(value);
    expect(done).toBe(false);
    release();
    expect(await finish(pending)).toBeUndefined();
    expect(done).toBe(true);
    expect(frames.every((frame) => new TextEncoder().encode(frame).length <= 16384)).toBe(true);
  });
  it('requires an active receiver and reports failed apply or oversized transfers', async () => {
    const { a, b } = await pair();
    expect(await finish(a.transfer(b.peerId!, 'hello'))).toMatchObject({ code: 'not_receiving' });
    b.receive(() => {
      throw new LiveError('cannot_save');
    });
    expect(await finish(a.transfer(b.peerId!, 'hello'))).toMatchObject({ code: 'cannot_save' });
    await expect(a.transfer(b.peerId!, 'x'.repeat(4 * 1024 * 1024))).rejects.toMatchObject({
      code: 'transfer_too_large',
    });
  });
  it('retries a lost chunk acknowledgement without duplicate apply', async () => {
    const { a, b } = await pair();
    const applied = vi.fn();
    b.receive(applied);
    let dropped = false;
    intercept = (frame) => {
      if (!dropped && frame.data?.type === 'ack' && frame.data.stage === 'chunk:0') {
        dropped = true;
        return null;
      }
      return frame;
    };
    expect(await finish(a.transfer(b.peerId!, { content: 'retry' }))).toBeUndefined();
    expect(dropped).toBe(true);
    expect(applied).toHaveBeenCalledTimes(1);
  });
  it('recovers a lost final acknowledgement without applying the transfer twice', async () => {
    const { a, b } = await pair();
    const applied = vi.fn();
    b.receive(applied);
    let dropped = false;
    intercept = (frame) => {
      if (!dropped && frame.data?.type === 'ack' && frame.data.stage === 'done') {
        dropped = true;
        return null;
      }
      return frame;
    };
    expect(await finish(a.transfer(b.peerId!, { content: 'once' }))).toBeUndefined();
    expect(dropped).toBe(true);
    expect(applied).toHaveBeenCalledTimes(1);
  });
  it('detects corrupted chunks and never invokes the receiver', async () => {
    const { a, b } = await pair();
    const applied = vi.fn();
    b.receive(applied);
    intercept = (frame) =>
      frame.data?.type === 'chunk'
        ? { ...frame, data: { ...frame.data, content: btoa('corruption') } }
        : frame;
    expect(await finish(a.transfer(b.peerId!, 'abcdefgh'))).toMatchObject({
      code: 'checksum_mismatch',
    });
    expect(applied).not.toHaveBeenCalled();
  });
  it('cancels pending work on signout and propagates cancellation to an async receiver', async () => {
    const auth = new TestAuth(),
      a = join(auth),
      b = join();
    await flush();
    let signal: AbortSignal | undefined;
    b.receive(async (_value, info) => {
      signal = info.signal;
      await new Promise(() => {});
    });
    const pending = a.transfer(b.peerId!, 'pending');
    const result = finish(pending);
    await vi.advanceTimersByTimeAsync(500);
    auth.change(null);
    await flush();
    expect(await result).toMatchObject({ code: 'cancelled' });
    // Peer presence invalidates an asynchronous apply immediately on disconnect.
    expect(signal?.aborted).toBe(true);
  });
  it('times out a missing reply finitely and supports explicit abort', async () => {
    const { a, b } = await pair();
    b.receive(() => {});
    intercept = () => null;
    expect(await finish(a.transfer(b.peerId!, 'lost'))).toMatchObject({ code: 'ack_timeout' });
    const control = new AbortController(),
      pending = a.transfer(b.peerId!, 'cancel', { signal: control.signal });
    const done = finish(pending);
    control.abort();
    expect(await done).toMatchObject({ code: 'cancelled' });
  });
});

function store(
  channel: LiveChannel,
  initial: LiveSnapshot<{ text: string }>,
  overrides: Partial<LiveSyncOptions<{ text: string }>> = {},
) {
  let snapshot = initial,
    changed: (() => void) | undefined;
  const apply = vi.fn(
    (incoming: LiveSnapshot<{ text: string }>, context: { expectedRevision: string }) => {
      if (snapshot.revision !== context.expectedRevision) return false;
      snapshot = incoming;
      changed?.();
      return true;
    },
  );
  const session = channel.sync({
    schema: 'notes',
    version: 1,
    read: () => snapshot,
    validate: (value): value is { text: string } =>
      !!value && typeof (value as { text?: unknown }).text === 'string',
    compare: (incoming, current) =>
      incoming === current ? 'equal' : Number(incoming) > Number(current) ? 'newer' : 'older',
    apply,
    subscribe: (listener) => {
      changed = listener;
      return () => {
        changed = undefined;
      };
    },
    ...overrides,
  });
  return {
    session,
    apply,
    snapshot: () => snapshot,
    edit: (next: LiveSnapshot<{ text: string }>) => {
      snapshot = next;
      changed?.();
    },
  };
}
describe('registered local-state exchange', () => {
  it('applies newer state, suppresses subscription echoes and refuses stale or conflicting equal revisions', async () => {
    const { a, b } = await pair();
    const source = store(a, { revision: '2', data: { text: 'new' } }),
      target = store(b, { revision: '1', data: { text: 'old' } });
    expect(await finish(source.session.push(b.peerId!))).toBeUndefined();
    expect(target.snapshot()).toEqual(source.snapshot());
    expect(target.apply).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    const after = frames.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(frames.length).toBe(after);
    source.edit({ revision: '1', data: { text: 'stale' } });
    expect(await finish(source.session.push(b.peerId!))).toMatchObject({ code: 'stale_snapshot' });
    source.edit({ revision: '2', data: { text: 'different' } });
    expect(await finish(source.session.push(b.peerId!))).toMatchObject({ code: 'conflict' });
    expect(target.snapshot().data.text).toBe('new');
  });
  it('rejects a newer local edit made while an asynchronous merge is pending', async () => {
    const { a, b } = await pair();
    let release!: (snapshot: LiveSnapshot<{ text: string }>) => void;
    const source = store(a, { revision: '2', data: { text: 'incoming' } });
    const target = store(
      b,
      { revision: '2', data: { text: 'local' } },
      {
        merge: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      },
    );
    const pending = source.session.push(b.peerId!),
      done = finish(pending);
    await vi.advanceTimersByTimeAsync(250);
    target.edit({ revision: '4', data: { text: 'new local edit' } });
    release({ revision: '3', data: { text: 'merged' } });
    expect(await done).toMatchObject({ code: 'local_changed' });
    expect(target.snapshot().data.text).toBe('new local edit');
  });
  it('propagates a real local edit during asynchronous apply while suppressing the remote-write echo', async () => {
    const { a, b } = await pair();
    let release!: () => void;
    const source = store(a, { revision: '2', data: { text: 'incoming' } });
    let target!: ReturnType<typeof store>;
    target = store(
      b,
      { revision: '1', data: { text: 'old' } },
      {
        apply: async (snapshot) => {
          target.edit(snapshot);
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      },
    );
    const pending = source.session.push(b.peerId!),
      done = finish(pending);
    await vi.advanceTimersByTimeAsync(250);
    expect(target.snapshot().revision).toBe('2');
    target.edit({ revision: '3', data: { text: 'new local edit' } });
    release();
    expect(await done).toMatchObject({ code: 'apply_not_confirmed' });
    await vi.advanceTimersByTimeAsync(1500);
    expect(source.snapshot()).toEqual({ revision: '3', data: { text: 'new local edit' } });
    expect(target.snapshot()).toEqual(source.snapshot());
  });
  it('never invokes merge or apply after an old-account read finishes following signout', async () => {
    const a = join(),
      auth = new TestAuth(),
      b = join(auth);
    await flush();
    let release!: (snapshot: LiveSnapshot<{ text: string }>) => void;
    const merge = vi.fn(),
      apply = vi.fn(),
      validate = vi.fn(
        (value: unknown): value is { text: string } =>
          !!value && typeof (value as { text?: unknown }).text === 'string',
      );
    b.sync({
      schema: 'notes',
      version: 1,
      read: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      validate,
      compare: () => 'conflict',
      merge,
      apply,
    });
    const pending = a.transfer(b.peerId!, {
      format: 'fas.live.store/1',
      schema: 'notes',
      version: 1,
      snapshot: { revision: '2', data: { text: 'old-account-incoming' } },
    });
    const done = finish(pending);
    await vi.advanceTimersByTimeAsync(250);
    auth.change('two');
    const validations = validate.mock.calls.length;
    release({ revision: '3', data: { text: 'new-account-local' } });
    await flush();
    expect(await done).toBeInstanceOf(LiveError);
    expect(merge).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(validate).toHaveBeenCalledTimes(validations);
  });
  it('requires exclusive receiver ownership and cleans subscriptions up on channel close', async () => {
    const { a } = await pair(),
      target = store(a, { revision: '1', data: { text: 'local' } });
    expect(() => a.receive(() => {})).toThrow(
      expect.objectContaining({ code: 'receiver_registered' }),
    );
    a.close();
    target.edit({ revision: '2', data: { text: 'later' } });
    await expect(target.session.push()).rejects.toMatchObject({ code: 'sync_closed' });
    const before = frames.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(frames).toHaveLength(before);
  });
  it('rejects schema mismatch, invalid data and refused atomic apply without reporting success', async () => {
    const { a, b } = await pair();
    const target = store(b, { revision: '1', data: { text: 'local' } }, { apply: () => false });
    expect(
      await finish(
        a.transfer(b.peerId!, {
          format: 'fas.live.store/1',
          schema: 'wrong',
          version: 1,
          snapshot: { revision: '2', data: { text: 'incoming' } },
        }),
      ),
    ).toMatchObject({ code: 'incompatible_schema' });
    expect(
      await finish(
        a.transfer(b.peerId!, {
          format: 'fas.live.store/1',
          schema: 'notes',
          version: 1,
          snapshot: { revision: '2', data: { text: 123 } },
        }),
      ),
    ).toMatchObject({ code: 'invalid_snapshot' });
    expect(
      await finish(
        a.transfer(b.peerId!, {
          format: 'fas.live.store/1',
          schema: 'notes',
          version: 1,
          snapshot: { revision: '2', data: { text: 'incoming' } },
        }),
      ),
    ).toMatchObject({ code: 'local_changed' });
    expect(target.snapshot().data.text).toBe('local');
  });
});
