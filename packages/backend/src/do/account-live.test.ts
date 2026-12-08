import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIVE_LIMITS } from '../lib/live.js';
import { AccountLive } from './account-live.js';

class Socket {
  readyState = 1;
  messages: Record<string, unknown>[] = [];
  attachment: unknown;
  closeCode?: number;
  send(text: string) {
    this.messages.push(JSON.parse(text));
  }
  close(code: number) {
    this.readyState = 3;
    this.closeCode = code;
  }
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
}

function setup() {
  const sockets: Socket[] = [];
  const records = new Map<string, unknown>();
  let scheduledAlarm: number | null = null;
  let pending: Promise<unknown> = Promise.resolve();
  const storage = {
    put: vi.fn(async (key: string, value: unknown) => {
      records.set(key, value);
    }),
    get: vi.fn(async (key: string) => records.get(key)),
    setAlarm: vi.fn(async (at: number) => {
      scheduledAlarm = at;
    }),
    getAlarm: vi.fn(async () => scheduledAlarm),
    deleteAlarm: vi.fn(async () => {
      scheduledAlarm = null;
    }),
    deleteAll: vi.fn(async () => {
      records.clear();
    }),
  };
  const state = {
    getWebSockets: () => sockets,
    acceptWebSocket: (socket: Socket) => sockets.push(socket),
    storage,
    blockConcurrencyWhile: (f: () => Promise<unknown>) => {
      const run = pending.then(f);
      pending = run.catch(() => {});
      return run;
    },
  };
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = {};
      1 = new Socket();
    },
  );
  vi.stubGlobal(
    'Response',
    class {
      status: number;
      constructor(_body: BodyInit | null, init: ResponseInit) {
        this.status = init.status ?? 200;
      }
    },
  );
  let relay = new AccountLive(state as never);
  const connect = async (topic = 'library', leaseMs = LIVE_LIMITS.leaseMs) => {
    const url = new URL('https://live/connect');
    url.searchParams.set('topic', topic);
    url.searchParams.set('label', 'My device');
    url.searchParams.set('expiresAt', String(Date.now() + leaseMs));
    const response = await relay.fetch(new Request(url, { headers: { Upgrade: 'websocket' } }));
    return { response, socket: sockets.at(-1)! };
  };
  return {
    connect,
    sockets,
    storage,
    records,
    alarmAt: () => scheduledAlarm,
    alarm: () => {
      scheduledAlarm = null;
      return relay.alarm();
    },
    rehydrate: () => {
      relay = new AccountLive(state as never);
    },
    send: (socket: Socket, message: unknown) =>
      relay.webSocketMessage(socket as never, JSON.stringify(message)),
    raw: (socket: Socket, message: string | ArrayBuffer) =>
      relay.webSocketMessage(socket as never, message),
    close: (socket: Socket) => relay.webSocketClose(socket as never, 1000),
    error: (socket: Socket) => relay.webSocketError(socket as never),
  };
}

const id = (socket: Socket) => (socket.attachment as { id: string }).id;
const delivered = (socket: Socket) => socket.messages.filter((message) => message.kind === 'msg');
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AccountLive hibernating relay', () => {
  it('retains distinct connection presence and targets after hibernation without storing payloads', async () => {
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    expect(id(a)).not.toBe(id(b));
    expect(b.messages[0]).toMatchObject({ kind: 'welcome', peerId: id(b), maxFrameBytes: 16384 });
    expect(b.messages.at(-1)?.peers).toHaveLength(2);
    r.rehydrate();
    r.send(a, {
      kind: 'msg',
      id: 'request-1',
      to: id(b),
      from: 'forged',
      data: { secret: 'local-only' },
    });
    expect(delivered(b)).toEqual([
      { kind: 'msg', id: 'request-1', from: id(a), data: { secret: 'local-only' } },
    ]);
    expect(delivered(a)).toEqual([]);
    expect(JSON.stringify(a.attachment)).not.toContain('local-only');
    expect(r.storage.put).toHaveBeenCalledTimes(2);
    expect(r.storage.put.mock.calls.every(([key]) => key === 'dailyJoins')).toBe(true);
    expect(JSON.stringify(r.storage.put.mock.calls)).not.toContain('local-only');
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
  });

  it('isolates topic fanout, rejects cross-topic and unavailable targets', async () => {
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    const other = (await r.connect('drafts')).socket;
    expect(other.messages[0]?.peers).toHaveLength(1);
    r.send(a, { kind: 'msg', id: 'one', data: 'hello' });
    expect(delivered(b)).toHaveLength(1);
    expect(delivered(other)).toHaveLength(0);
    for (const target of [id(other), 'missing', id(a)]) {
      r.send(a, { kind: 'msg', id: 'two', to: target, data: 'private' });
      expect(a.messages.at(-1)).toMatchObject({
        kind: 'error',
        id: 'two',
        error: 'recipient_unavailable',
      });
    }
    expect(delivered(other)).toHaveLength(0);
  });

  it('counts UTF8 and binary bytes and rejects malformed frames without forwarding', async () => {
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    r.raw(a, '漢'.repeat(6000));
    expect(a.messages.at(-1)).toMatchObject({ error: 'message_too_large' });
    r.raw(a, new ArrayBuffer(17000));
    expect(a.messages.at(-1)).toMatchObject({ error: 'message_too_large' });
    for (const frame of [
      'broken',
      'null',
      '[]',
      '{"kind":"msg","id":"x"}',
      '{"kind":"msg","id":"x/y","data":0}',
    ]) {
      r.raw(a, frame);
      expect(a.messages.at(-1)).toMatchObject({ error: 'invalid_message' });
    }
    expect(delivered(b)).toHaveLength(0);
  });

  it('rejects oversized text before encoding and bounds the larger server envelope', async () => {
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    r.raw(a, 'x'.repeat(LIVE_LIMITS.maxFrameBytes + 1));
    expect(a.messages.at(-1)).toMatchObject({ error: 'message_too_large' });
    expect(encode).not.toHaveBeenCalled();
    encode.mockRestore();
    const overhead = new TextEncoder().encode(
      JSON.stringify({ kind: 'msg', id: 'near', data: '' }),
    ).length;
    r.send(a, { kind: 'msg', id: 'near', data: 'x'.repeat(LIVE_LIMITS.maxFrameBytes - overhead) });
    expect(a.messages.at(-1)).toMatchObject({ id: 'near', error: 'message_too_large' });
    expect(delivered(b)).toHaveLength(0);
    // Non-ASCII content close to the byte limit remains valid when the full
    // forwarded envelope fits, and no recipient gets an oversized frame.
    r.send(a, { kind: 'msg', id: 'unicode', data: '漢'.repeat(5400) });
    expect(delivered(b)).toHaveLength(1);
    expect(new TextEncoder().encode(JSON.stringify(delivered(b)[0])).length).toBeLessThanOrEqual(
      LIVE_LIMITS.maxFrameBytes,
    );
  });

  it('keeps the rate cap across rehydration and restores it at the next second', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    for (let n = 0; n < 20; n++) r.send(a, { kind: 'msg', id: `m${n}`, data: 0 });
    r.rehydrate();
    r.send(a, { kind: 'msg', id: 'over', data: 0 });
    expect(a.messages.at(-1)).toMatchObject({ error: 'rate_limited' });
    expect(delivered(b)).toHaveLength(20);
    vi.spyOn(Date, 'now').mockReturnValue(1_001_000);
    r.send(a, { kind: 'msg', id: 'next', data: 0 });
    expect(delivered(b)).toHaveLength(21);
  });

  it('caps aggregate account messages as well as each socket', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const r = setup(),
      sockets: Socket[] = [];
    for (let n = 0; n < 5; n++) sockets.push((await r.connect()).socket);
    for (const a of sockets.slice(0, 4))
      for (let n = 0; n < 20; n++) r.send(a, { kind: 'msg', id: `m${n}`, data: 0 });
    r.send(sockets[4]!, { kind: 'msg', id: 'over', data: 0 });
    expect(sockets[4]!.messages.at(-1)).toMatchObject({ error: 'rate_limited' });
  });

  it('caps aggregate bytes without writing a per-message storage record', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    for (const socket of [a, b])
      for (let n = 0; n < 20; n++)
        r.send(socket, { kind: 'msg', id: `m${n}`, data: 'x'.repeat(16000) });
    expect(b.messages.some((m) => m.error === 'rate_limited')).toBe(true);
    expect(delivered(a).length).toBeLessThan(20);
    expect(r.storage.put).toHaveBeenCalledTimes(2);
  });

  it('bounds sockets per topic and account, and the number of active topics', async () => {
    const r = setup();
    for (let n = 0; n < 8; n++) expect((await r.connect()).response.status).toBe(101);
    expect((await r.connect()).response.status).toBe(429);
    for (let n = 0; n < 8; n++) expect((await r.connect('other')).response.status).toBe(101);
    expect((await r.connect('third')).response.status).toBe(429);
    for (const socket of r.sockets) r.close(socket);
    for (let n = 0; n < 8; n++) expect((await r.connect(`topic${n}`)).response.status).toBe(101);
    expect((await r.connect('ninth')).response.status).toBe(429);
  });

  it('never sends to expired recipients and frees their presence/capacity on new activity', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const r = setup(),
      expired = (await r.connect('library', 100)).socket;
    const fresh = (await r.connect()).socket;
    clock.mockReturnValue(1_000_101);
    r.rehydrate();
    r.send(fresh, { kind: 'msg', id: 'private', to: id(expired), data: 'secret' });
    expect(delivered(expired)).toHaveLength(0);
    expect(expired.closeCode).toBe(4001);
    expect(fresh.messages.at(-1)).toMatchObject({ error: 'recipient_unavailable' });
    r.send(expired, { kind: 'msg', id: 'late', data: 'late' });
    expect(delivered(fresh)).toHaveLength(0);
    const next = (await r.connect()).socket;
    expect(next.messages[0]?.peers).toHaveLength(2);
  });

  it('removes closed/error sockets from presence, and never broadcasts to malformed attachments', async () => {
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    r.error(a);
    expect(a.closeCode).toBe(1011);
    expect(b.messages.at(-1)?.peers).toEqual([{ id: id(b), label: 'My device' }]);
    b.attachment = null;
    r.rehydrate();
    const next = (await r.connect()).socket;
    expect(b.closeCode).toBe(4001);
    expect(next.messages[0]?.peers).toHaveLength(1);
  });

  it('rejects invalid or excessive authorization leases', async () => {
    const r = setup();
    expect((await r.connect('has space')).response.status).toBe(400);
    expect((await r.connect('library', -1)).response.status).toBe(400);
    expect((await r.connect('library', LIVE_LIMITS.leaseMs + 1000)).response.status).toBe(400);
  });

  it('closes a lease at its total wire budget without forwarding the oversized final frame', async () => {
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    (a.attachment as { wireBytes: number }).wireBytes = LIVE_LIMITS.wireBytesPerLease - 1;
    r.rehydrate();
    r.send(a, { kind: 'msg', id: 'over-budget', data: 'never forwarded' });
    expect(a.messages.at(-1)).toEqual({ kind: 'error', error: 'wire_budget_exceeded' });
    expect(a.closeCode).toBe(4008);
    expect(delivered(b)).toHaveLength(0);
    expect(r.storage.put).toHaveBeenCalledTimes(2);
  });

  it('closes tiny-frame abuse at the total frame budget across rehydration', async () => {
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    (a.attachment as { frames: number }).frames = LIVE_LIMITS.framesPerLease;
    r.rehydrate();
    r.raw(a, '0');
    expect(a.messages.at(-1)).toEqual({ kind: 'error', error: 'message_budget_exceeded' });
    expect(a.closeCode).toBe(4008);
    expect(delivered(b)).toHaveLength(0);
  });

  it('closes repeated rate-limit abuse after three strikes, including after hibernation', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const r = setup(),
      a = (await r.connect()).socket;
    await r.connect();
    for (let n = 0; n < LIVE_LIMITS.messagesPerSecond; n++)
      r.send(a, { kind: 'msg', id: `m${n}`, data: 0 });
    for (let n = 0; n < 2; n++) {
      r.raw(a, '0');
      expect(a.messages.at(-1)).toMatchObject({ error: 'rate_limited' });
      expect(a.readyState).toBe(1);
    }
    r.rehydrate();
    r.raw(a, '0');
    expect(a.messages.at(-1)).toMatchObject({ error: 'rate_limit_exceeded' });
    expect(a.closeCode).toBe(4008);
  });

  it('bounds daily joins across reconnect/hibernation and resets the single quota key each UTC day', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(86_400_000 * 10);
    const r = setup();
    for (let n = 0; n < LIVE_LIMITS.joinsPerDay; n++) {
      const { response, socket } = await r.connect();
      expect(response.status).toBe(101);
      expect(socket.messages[0]?.kind).toBe('welcome');
      r.close(socket);
      r.rehydrate();
    }
    const over = (await r.connect()).socket;
    expect(over.messages[0]).toEqual({ kind: 'error', error: 'join_limit' });
    expect(over.closeCode).toBe(4008);
    expect(r.storage.put).toHaveBeenCalledTimes(64);
    expect(r.storage.put.mock.calls.every(([key]) => key === 'dailyJoins')).toBe(true);
    clock.mockReturnValue(86_400_000 * 11);
    const next = (await r.connect()).socket;
    expect(next.messages[0]?.kind).toBe('welcome');
    expect(r.storage.put.mock.calls.at(-1)).toEqual([
      'dailyJoins',
      { day: 11, count: 1, cleanupScheduled: true },
    ]);
    expect(r.storage.setAlarm.mock.calls).toEqual([[86_400_000 * 11], [86_400_000 * 12]]);
  });

  it('expires old quota with a single cleanup alarm, releases all storage and does not reschedule an empty relay', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(86_400_000 * 10 + 1000);
    const r = setup();
    await r.connect();
    await r.connect();
    expect(r.storage.setAlarm.mock.calls).toEqual([[86_400_000 * 11]]);
    clock.mockReturnValue(86_400_000 * 11);
    r.rehydrate();
    await r.alarm();
    expect(r.records.size).toBe(0);
    expect(r.storage.deleteAlarm).toHaveBeenCalledOnce();
    expect(r.storage.deleteAll).toHaveBeenCalledOnce();
    expect(r.storage.deleteAlarm.mock.invocationCallOrder[0]).toBeLessThan(
      r.storage.deleteAll.mock.invocationCallOrder[0]!,
    );
    expect(r.alarmAt()).toBeNull();
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
    await r.alarm(); // At-least-once delivery is harmless and remains empty.
    expect(r.alarmAt()).toBeNull();
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
  });

  it('does not disturb valid socket attachments when a quota expires at midnight', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(86_400_000 * 11 - 1000);
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    const before = structuredClone(a.attachment);
    clock.mockReturnValue(86_400_000 * 11);
    await r.alarm();
    expect(a.attachment).toEqual(before);
    expect(a.readyState).toBe(1);
    r.send(a, { kind: 'msg', id: 'midnight', to: id(b), data: 'still local' });
    expect(delivered(b)).toHaveLength(1);
    expect(r.records.size).toBe(0);
    expect(r.alarmAt()).toBeNull();
  });

  it('repairs a legacy same-day counter without resetting usage or scheduling an alarm per join', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(86_400_000 * 10 + 1000);
    const r = setup();
    r.records.set('dailyJoins', { day: 10, count: 20 });
    await r.connect();
    await r.connect();
    expect(r.records.get('dailyJoins')).toEqual({ day: 10, count: 22, cleanupScheduled: true });
    expect(r.storage.setAlarm.mock.calls).toEqual([[86_400_000 * 11]]);
    expect(r.storage.deleteAll).not.toHaveBeenCalled();
  });

  it('preserves a fresh new-day counter when an old alarm arrives late', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(86_400_000 * 10);
    const r = setup();
    await r.connect();
    clock.mockReturnValue(86_400_000 * 11);
    await r.connect();
    await r.connect();
    await r.alarm();
    expect(r.records.get('dailyJoins')).toEqual({ day: 11, count: 2, cleanupScheduled: true });
    expect(r.storage.deleteAll).not.toHaveBeenCalled();
    expect(r.alarmAt()).toBe(86_400_000 * 12);
    // A retry arriving before the scheduled cleanup does not reset the quota.
    await r.alarm();
    expect(r.records.get('dailyJoins')).toMatchObject({ day: 11, count: 2 });
    expect(r.alarmAt()).toBe(86_400_000 * 12);
  });

  it('serializes midnight cleanup behind a new connection claim without resetting its quota', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(86_400_000 * 10);
    const r = setup();
    await r.connect();
    clock.mockReturnValue(86_400_000 * 11);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    r.storage.get.mockImplementationOnce(async (key: string) => {
      await gate;
      return r.records.get(key);
    });
    const connecting = r.connect();
    await Promise.resolve();
    const cleanup = r.alarm();
    release();
    await Promise.all([connecting, cleanup]);
    expect(r.records.get('dailyJoins')).toEqual({ day: 11, count: 1, cleanupScheduled: true });
    expect(r.storage.deleteAll).not.toHaveBeenCalled();
    expect(r.alarmAt()).toBe(86_400_000 * 12);
  });

  it('serializes a new connection behind cleanup and recreates only its own current-day quota', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(86_400_000 * 10);
    const r = setup();
    await r.connect();
    clock.mockReturnValue(86_400_000 * 11);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    r.storage.get.mockImplementationOnce(async (key: string) => {
      await gate;
      return r.records.get(key);
    });
    const cleanup = r.alarm();
    await Promise.resolve();
    const connecting = r.connect();
    release();
    await Promise.all([cleanup, connecting]);
    expect(r.storage.deleteAll).toHaveBeenCalledOnce();
    expect(r.records.get('dailyJoins')).toEqual({ day: 11, count: 1, cleanupScheduled: true });
    expect(r.alarmAt()).toBe(86_400_000 * 12);
  });
});
