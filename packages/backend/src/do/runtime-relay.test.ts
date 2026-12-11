import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RUNTIME_AVAILABILITY_LIMITS,
  RUNTIME_LIMITS,
  type RuntimeToolDefinition,
} from '../../../sdk/src/runtime-protocol.js';
import { RuntimeRelay } from './runtime-relay.js';

class Socket {
  readyState = 1;
  messages: Record<string, unknown>[] = [];
  attachment: any;
  reason?: string;
  send(text: string) {
    this.messages.push(JSON.parse(text));
  }
  close(_code: number, reason: string) {
    this.readyState = 3;
    this.reason = reason;
  }
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
}
const tools: RuntimeToolDefinition[] = [
  {
    name: 'read',
    description: 'Read pantry',
    inputSchema: { type: 'object', additionalProperties: false },
    readOnly: true,
    destructive: false,
  },
  {
    name: 'add',
    description: 'Add milk',
    inputSchema: {
      type: 'object',
      properties: { quantity: { type: 'integer', minimum: 1 } },
      required: ['quantity'],
      additionalProperties: false,
    },
    readOnly: false,
    destructive: false,
  },
  {
    name: 'clear',
    description: 'Clear pantry',
    inputSchema: { type: 'object' },
    readOnly: false,
    destructive: true,
  },
];
function setup() {
  const sockets: Socket[] = [],
    records = new Map<string, any>();
  let alarmAt: number | null = null;
  const storage = {
    get: vi.fn(async (key: string) => records.get(key)),
    put: vi.fn(async (key: string, value: unknown) => {
      records.set(key, structuredClone(value));
    }),
    setAlarm: vi.fn(async (at: number) => {
      alarmAt = at;
    }),
    getAlarm: vi.fn(async () => alarmAt),
    deleteAlarm: vi.fn(async () => {
      alarmAt = null;
    }),
    delete: vi.fn(async (key: string) => records.delete(key)),
    deleteAll: vi.fn(async () => {
      records.clear();
    }),
  };
  let queue: Promise<unknown> = Promise.resolve();
  const state = {
    storage,
    getWebSockets: () => sockets,
    acceptWebSocket: (socket: Socket) => {
      sockets.push(socket);
    },
    blockConcurrencyWhile: (f: () => Promise<unknown>) => {
      const next = queue.then(f);
      queue = next.catch(() => {});
      return next;
    },
  };
  const reservations: unknown[] = [];
  const env: { RUNTIME_ENABLED: string; RUNTIME_ADMISSIONS?: any } = {
    RUNTIME_ENABLED: '1',
    RUNTIME_ADMISSIONS: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (request: Request) => {
          const reservation = await request.json();
          reservations.push(reservation);
          return Response.json({ admitted: true, leaseUntil: Date.now() + RUNTIME_LIMITS.leaseMs });
        },
      }),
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
  const NativeResponse = Response;
  vi.stubGlobal(
    'Response',
    class extends NativeResponse {
      private actualStatus: number;
      constructor(body?: BodyInit | null, init: ResponseInit = {}) {
        super(body, init.status === 101 ? { status: 200 } : init);
        this.actualStatus = init.status ?? 200;
      }
      override get status() {
        return this.actualStatus;
      }
    },
  );
  let relay = new RuntimeRelay(state as never, env);
  const request = (operation: string, body?: unknown, validAfter = 0) =>
    relay.fetch(
      new Request(`https://runtime.internal/${operation}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'X-Runtime-Valid-After': String(validAfter) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const connect = async (appId = 'pantry', extra: Record<string, unknown> = {}) => {
    const response = await relay.fetch(
      new Request('https://runtime.internal/connect', {
        headers: {
          Upgrade: 'websocket',
          'X-Runtime-Metadata': JSON.stringify({
            appId,
            sessionId: crypto.randomUUID(),
            label: 'Phone',
            tools,
            issuedAt: Math.floor(Date.now() / 1000) - 1,
            activatedAt: Date.now(),
            expiresAt: Date.now() + RUNTIME_LIMITS.leaseMs,
            ticketExpiresAt: Date.now() + RUNTIME_LIMITS.ticketSeconds * 1000,
            ...extra,
          }),
        },
      }),
    );
    return { response, socket: sockets.at(-1)! };
  };
  const call = (
    socket: Socket,
    tool = 'read',
    args: unknown = {},
    permissions = ['app_read', 'app_write', 'app_destructive'],
  ) =>
    request('call', {
      app_id: socket.attachment.appId,
      session_id: socket.attachment.id,
      tool,
      args,
      permissions,
    });
  return {
    env,
    reservations,
    sockets,
    records,
    storage,
    connect,
    request,
    call,
    rehydrate() {
      relay = new RuntimeRelay(state as never, env);
    },
    send(socket: Socket, message: unknown) {
      relay.webSocketMessage(socket as never, JSON.stringify(message));
    },
    raw(socket: Socket, data: string) {
      relay.webSocketMessage(socket as never, data);
    },
    close(socket: Socket) {
      return relay.webSocketClose(socket as never);
    },
    alarm: () => relay.alarm(),
    pending: () => (relay as any).pending.size,
  };
}
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const calls = (socket: Socket) => socket.messages.filter((m) => m.kind === 'call');
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('hibernating hosted runtime relay', () => {
  it('keeps explicitly opted-in while-open sessions discoverable without idle messages or timers and removes stale devices after a call timeout', async () => {
    vi.useFakeTimers();
    const r = setup();
    r.env.RUNTIME_ADMISSIONS.get = () => ({
      fetch: async (request: Request) => {
        expect(await request.json()).toMatchObject({ mode: 'while-open' });
        return Response.json({
          admitted: true,
          leaseUntil: Date.now() + RUNTIME_AVAILABILITY_LIMITS.leaseMs,
        });
      },
    });
    const a = (
      await r.connect('pantry', {
        mode: 'while-open',
        expiresAt: Date.now() + RUNTIME_AVAILABILITY_LIMITS.leaseMs,
      })
    ).socket;
    expect(a.messages[0]).toMatchObject({ mode: 'while-open', idleMs: 0 });
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.idleMs + 1000);
    r.rehydrate();
    const list = (await (await r.request('apps')).json()) as any;
    expect(list.sessions).toHaveLength(1);
    expect(list.sessions[0].mode).toBe('while-open');
    expect(vi.getTimerCount()).toBe(0);
    const call = r.call(a);
    await tick();
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.callTimeoutMs);
    expect((await call).status).toBe(504);
    expect(((await (await r.request('apps')).json()) as any).sessions).toHaveLength(0);
    expect(r.pending()).toBe(0);
  });
  it('distinguishes an expired while-open lease from an operator disable so compatible clients may renew only the former', async () => {
    vi.useFakeTimers();
    const r = setup();
    const expired = (
      await r.connect('pantry', { mode: 'while-open', expiresAt: Date.now() + 1000 })
    ).socket;
    await vi.advanceTimersByTimeAsync(1001);
    await r.request('apps');
    expect(expired.reason).toBe('session_expired');
    const disabled = (await r.connect('pantry', { mode: 'while-open' })).socket;
    r.env.RUNTIME_ENABLED = '0';
    await r.request('apps');
    expect(disabled.reason).toBe('session_expired_or_disabled');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('discovers exact sessions after hibernation without content persistence or idle timers', async () => {
    vi.useFakeTimers();
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    expect(a.attachment.id).not.toBe(b.attachment.id);
    expect(a.messages[0]).toMatchObject({
      kind: 'welcome',
      sessionId: a.attachment.id,
      idleMs: RUNTIME_LIMITS.idleMs,
    });
    expect(vi.getTimerCount()).toBe(0);
    r.rehydrate();
    const listed = (await (await r.request('apps')).json()) as any;
    expect(listed.sessions).toHaveLength(2);
    expect(listed.sessions[0]).toMatchObject({
      app_id: 'pantry',
      session_id: a.attachment.id,
      tools: ['read', 'add', 'clear'],
    });
    expect(
      (await (
        await r.request('tools', { app_id: 'pantry', session_id: b.attachment.id })
      ).json()) as any,
    ).toEqual({ tools });
    expect(r.storage.put).toHaveBeenCalledTimes(2);
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
    expect(r.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('validates tool schemas and actual permissions before executing; never retargets another app/tab', async () => {
    const r = setup(),
      a = (await r.connect()).socket;
    await r.connect('other');
    const writeDenied = await r.call(a, 'add', { quantity: 1 }, ['app_read']);
    expect(writeDenied.status).toBe(403);
    expect(await writeDenied.json()).toEqual({
      error: 'missing_app_runtime_permission',
      outcome: 'not_executed',
      required_scopes: ['app_read', 'app_write'],
    });
    const destructiveDenied = await r.call(a, 'clear', {}, ['app_read', 'app_write']);
    expect(destructiveDenied.status).toBe(403);
    expect(await destructiveDenied.json()).toEqual({
      error: 'missing_app_runtime_permission',
      outcome: 'not_executed',
      required_scopes: ['app_read', 'app_write', 'app_destructive'],
    });
    expect((await r.call(a, 'read', {}, ['app_write'])).status).toBe(403);
    expect((await r.call(a, 'add', { quantity: 0 })).status).toBe(400);
    expect((await r.call(a, 'missing')).status).toBe(404);
    expect(
      (
        await r.request('call', {
          app_id: 'other',
          session_id: a.attachment.id,
          tool: 'read',
          args: {},
          permissions: ['app_read'],
        })
      ).status,
    ).toBe(404);
    expect(calls(a)).toHaveLength(0);
  });
  it('returns only the selected socket result, ignores forged/late replies and clears the sole call timer', async () => {
    vi.useFakeTimers();
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect()).socket;
    const response = r.call(a);
    await tick();
    const id = calls(a)[0]!.id;
    expect(r.pending()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    r.send(b, { kind: 'result', id, ok: true, result: 'forged' });
    expect(r.pending()).toBe(1);
    r.send(a, { kind: 'result', id, ok: true, result: { private: 'private_result_sentinel' } });
    expect(await (await response).json()).toEqual({
      result: { private: 'private_result_sentinel' },
    });
    expect(r.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    r.send(a, { kind: 'result', id, ok: true, result: 'late' });
    expect(JSON.stringify([...r.records])).not.toContain('private_result_sentinel');
    expect(JSON.stringify(a.attachment)).not.toContain('private_result_sentinel');
    expect(r.storage.put).toHaveBeenCalledTimes(2);
  });
  it('bounds in-flight awake duration, marks timeout/disconnect uncertain and never queues/replays mutations', async () => {
    vi.useFakeTimers();
    const r = setup(),
      a = (await r.connect()).socket;
    const timeout = r.call(a, 'add', { quantity: 1 });
    await tick();
    expect(calls(a)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.callTimeoutMs);
    expect((await timeout).status).toBe(504);
    expect(await (await Promise.resolve(await r.request('apps'))).json()).toHaveProperty(
      'sessions',
    );
    expect(r.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const disconnected = r.call(a, 'add', { quantity: 1 });
    await tick();
    r.close(a);
    expect(await (await disconnected).json()).toMatchObject({ outcome: 'unknown' });
    expect(r.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect((await r.call(a)).status).toBe(404);
    expect(calls(a)).toHaveLength(2);
    r.rehydrate();
    const b = (await r.connect()).socket;
    expect(calls(b)).toHaveLength(0);
  });
  it('caps in-flight calls and preserves per-session budgets across hibernation', async () => {
    const r = setup(),
      a = (await r.connect()).socket;
    const first = r.call(a),
      second = r.call(a);
    await tick();
    expect((await r.call(a)).status).toBe(429);
    for (const frame of calls(a))
      r.send(a, { kind: 'result', id: frame.id, ok: true, result: null });
    await Promise.all([first, second]);
    a.attachment.calls = RUNTIME_LIMITS.callsPerSession;
    r.rehydrate();
    expect((await r.call(a)).status).toBe(429);
    a.attachment.calls = 0;
    a.attachment.bytes = RUNTIME_LIMITS.bytesPerSession;
    expect((await r.call(a)).status).toBe(429);
    expect(r.storage.put).toHaveBeenCalledTimes(1);
  });
  it('ends authorization on idle/lease expiry, account revocation, disable and malformed data', async () => {
    vi.useFakeTimers();
    const r = setup(),
      a = (await r.connect()).socket;
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.idleMs);
    expect(await (await r.request('apps')).json()).toEqual({ sessions: [] });
    expect(a.reason).toContain('expired');
    const b = (await r.connect()).socket;
    expect(
      (
        await r.request(
          'tools',
          { app_id: 'pantry', session_id: b.attachment.id },
          Math.floor(Date.now() / 1000),
        )
      ).status,
    ).toBe(404);
    expect(b.reason).toBe('session_revoked');
    const c = (await r.connect()).socket;
    r.raw(c, 'malformed');
    expect(c.reason).toBe('invalid_response');
    const d = (await r.connect()).socket;
    r.env.RUNTIME_ENABLED = '0';
    expect((await r.request('apps')).status).toBe(503);
    expect(d.reason).toContain('disabled');
  });
  it('bounds payload bytes/frames, metadata, session count and daily reactivation without per-message storage writes', async () => {
    const r = setup(),
      a = (await r.connect()).socket;
    await r.connect();
    expect((await r.connect()).socket.messages[0]).toMatchObject({
      error: 'session_limit_stop_another_session',
    });
    r.raw(a, 'x'.repeat(RUNTIME_LIMITS.maxFrameBytes + 1));
    expect(a.reason).toBe('response_budget_exceeded');
    for (const socket of r.sockets) r.close(socket);
    for (let i = 2; i < RUNTIME_LIMITS.joinsPerDay; i++) {
      const next = await r.connect();
      r.close(next.socket);
      r.rehydrate();
    }
    expect((await r.connect()).socket.messages[0]).toMatchObject({
      error: 'daily_activation_limit',
    });
    expect(r.records.get('dailyJoins').count).toBe(RUNTIME_LIMITS.joinsPerDay);
    expect(r.storage.put).toHaveBeenCalledTimes(RUNTIME_LIMITS.joinsPerDay);
  });
  it('rejects an activation ticket after stop and hibernation, including across UTC midnight', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(86_400_000 * 11 - 10_000);
    const r = setup();
    const sessionId = crypto.randomUUID();
    const a = (await r.connect('pantry', { sessionId })).socket;
    await r.close(a);
    r.rehydrate();
    expect((await r.connect('pantry', { sessionId })).socket.messages[0]).toMatchObject({
      error: 'activation_ticket_already_used',
    });
    vi.setSystemTime(86_400_000 * 11 + 1000);
    r.rehydrate();
    expect((await r.connect('pantry', { sessionId })).socket.messages[0]).toMatchObject({
      error: 'activation_ticket_already_used',
    });
    expect(r.records.get('dailyJoins').count).toBe(1);
  });
  it('keeps strict account minute quotas across socket close, reconnect and hibernation using lifecycle checkpoints', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(86_400_000 * 10);
    const r = setup(),
      a = (await r.connect()).socket,
      b = (await r.connect('other')).socket;
    for (let n = 0; n < RUNTIME_LIMITS.callsPerMinute; n++) {
      const response = r.call(a);
      await tick();
      r.send(a, { kind: 'result', id: calls(a).at(-1)!.id, ok: true, result: null });
      await response;
    }
    expect((await r.call(b)).status).toBe(429);
    expect(r.storage.put).toHaveBeenCalledTimes(2); // No call/message writes.
    await r.close(a);
    await r.close(b);
    r.rehydrate();
    const c = (await r.connect()).socket;
    expect((await r.call(c)).status).toBe(429);
    r.rehydrate();
    for (let n = 0; n < RUNTIME_LIMITS.requestsPerMinute; n++)
      await r.request('tools', { app_id: 'pantry', session_id: 'missing' });
    expect((await r.request('apps')).status).toBe(429); // Missing targets consume quota too.
    await r.close(c);
    r.rehydrate();
    const d = (await r.connect()).socket;
    expect((await r.call(d)).status).toBe(429);
    expect(r.storage.put.mock.calls.every(([key]) => key === 'dailyJoins')).toBe(true);
    expect(r.storage.put.mock.calls.length).toBeLessThanOrEqual(7); // Joins + bounded teardown only.
  });
  it('fails closed without the global admission service and never reserves invalid/account-limited sessions', async () => {
    const r = setup();
    delete r.env.RUNTIME_ADMISSIONS;
    expect((await r.connect()).socket.messages[0]).toMatchObject({
      error: 'runtime_budget_unavailable',
    });
    expect(r.storage.put).not.toHaveBeenCalled();
    const valid = setup();
    await valid.connect();
    await valid.connect();
    expect(valid.reservations).toHaveLength(2);
    await valid.connect();
    expect(valid.reservations).toHaveLength(2);
    expect((await valid.connect('pantry', { tools: [] })).response.status).toBe(400);
    expect(valid.reservations).toHaveLength(2);
  });
  it('honors global exhaustion and uses the shorter global lease in metadata and welcome', async () => {
    const r = setup();
    r.env.RUNTIME_ADMISSIONS.get = () => ({
      fetch: async () => Response.json({ error: 'global_daily_activation_limit' }, { status: 429 }),
    });
    expect((await r.connect()).socket.messages[0]).toMatchObject({
      error: 'global_daily_activation_limit',
    });
    expect(r.storage.put).not.toHaveBeenCalled();
    r.env.RUNTIME_ADMISSIONS.get = () => ({
      fetch: async () => Response.json({ admitted: true, leaseUntil: Date.now() + 1000 }),
    });
    const a = (await r.connect()).socket;
    expect(a.attachment.expiresAt).toBeLessThanOrEqual(Date.now() + 1000);
    expect(a.messages[0]?.expiresAt).toBe(a.attachment.expiresAt);
  });
  it('lists live routing metadata for Console without spending session or call budgets', async () => {
    const r = setup();
    const socket = (await r.connect()).socket;
    const before = structuredClone(socket.attachment);
    const writes = r.storage.put.mock.calls.length;
    const result = (await (await r.request('control')).json()) as any;
    expect(result).toMatchObject({
      paused: false,
      pausedApps: [],
      sessions: [{ app_id: 'pantry', session_id: socket.attachment.id, label: 'Phone' }],
    });
    expect(result.sessions[0].tools).toEqual(['read', 'add', 'clear']);
    expect(result.sessions[0]).not.toHaveProperty('args');
    expect(socket.attachment).toEqual(before);
    expect(r.storage.put).toHaveBeenCalledTimes(writes);
  });
  it('retains optional normalized browser details through hibernation and renames only an exact live session', async () => {
    const r = setup();
    const client = { browser: 'Chrome', os: 'macOS', deviceType: 'computer' };
    const a = (await r.connect('pantry', { client })).socket;
    const b = (
      await r.connect('pantry', {
        client: { browser: 'Firefox', os: 'Windows', deviceType: 'computer' },
      })
    ).socket;
    const legacy = (await r.connect('other')).socket;
    const before = structuredClone(a.attachment);
    const rename = (app_id: string, session_id: string, name: unknown) =>
      r.request('control', { action: 'rename_session', app_id, session_id, name });
    expect((await rename('other', a.attachment.id, 'Kitchen laptop')).status).toBe(404);
    for (const name of ['', '   ', 'x'.repeat(65), 'bad\nname', 'bad\u0080name', 123])
      expect((await rename('pantry', a.attachment.id, name)).status).toBe(400);
    expect(
      (
        await r.request('control', {
          action: 'rename_session',
          app_id: 'pantry',
          session_id: a.attachment.id,
          name: 'Laptop',
          uid: 'other',
        })
      ).status,
    ).toBe(400);
    const result = (await (
      await rename('pantry', a.attachment.id, ' Kitchen laptop ')
    ).json()) as any;
    expect(
      result.sessions.find((session: any) => session.session_id === a.attachment.id),
    ).toMatchObject({ name: 'Kitchen laptop', client });
    expect(b.attachment.name).toBeUndefined();
    expect(a.attachment).toEqual({ ...before, name: 'Kitchen laptop' });
    r.rehydrate();
    const list = (await (await r.request('apps')).json()) as any;
    expect(
      list.sessions.find((session: any) => session.session_id === a.attachment.id),
    ).toMatchObject({ name: 'Kitchen laptop', client });
    expect(
      list.sessions.find((session: any) => session.session_id === legacy.attachment.id),
    ).not.toHaveProperty('client');
    expect(a.readyState).toBe(1);
    expect(
      (await r.connect('invalid', { client: { ...client, rawUA: 'never-store' } })).response.status,
    ).toBe(400);
  });
  it('disconnects only the exact session, cancelling pending work with an unknown outcome', async () => {
    const r = setup();
    const a = (await r.connect()).socket;
    const b = (await r.connect()).socket;
    const pending = r.call(a, 'add', { quantity: 1 });
    await vi.waitFor(() => expect(r.pending()).toBe(1));
    expect(
      (
        await r.request('control', {
          action: 'disconnect',
          app_id: 'other',
          session_id: a.attachment.id,
        })
      ).status,
    ).toBe(404);
    expect(a.readyState).toBe(1);
    const result = (await (
      await r.request('control', {
        action: 'disconnect',
        app_id: 'pantry',
        session_id: a.attachment.id,
      })
    ).json()) as any;
    expect(a.reason).toBe('session_revoked');
    expect(b.readyState).toBe(1);
    expect(result.sessions.map((peer: any) => peer.session_id)).toEqual([b.attachment.id]);
    expect(await (await pending).json()).toMatchObject({ outcome: 'unknown' });
    expect(r.pending()).toBe(0);
  });
  it('persists an app pause across hibernation, reconnects and quota cleanup, then requires a fresh activation after allow', async () => {
    vi.useFakeTimers();
    const r = setup();
    const a = (await r.connect()).socket;
    const other = (await r.connect('other')).socket;
    const held = Date.now();
    await vi.advanceTimersByTimeAsync(2);
    await r.request('control', { action: 'pause_app', app_id: 'pantry' });
    expect(a.reason).toBe('session_revoked');
    expect(other.readyState).toBe(1);
    r.rehydrate();
    const spent = r.reservations.length;
    expect((await r.connect('pantry')).socket.reason).toBe('session_revoked');
    expect(r.reservations).toHaveLength(spent);
    await vi.advanceTimersByTimeAsync(2);
    await r.request('control', { action: 'allow_app', app_id: 'pantry' });
    expect((await r.connect('pantry', { activatedAt: held })).socket.reason).toBe(
      'session_revoked',
    );
    expect((await r.connect('pantry', { activatedAt: undefined })).socket.reason).toBe(
      'session_revoked',
    );
    await vi.advanceTimersByTimeAsync(2);
    expect((await r.connect('pantry')).response.status).toBe(101);
    await r.request('control', { action: 'pause_app', app_id: 'pantry' });
    await vi.advanceTimersByTimeAsync(86_400_000);
    await r.alarm();
    r.rehydrate();
    expect(
      ((await r.request('control').then((response) => response.json())) as any).pausedApps,
    ).toEqual(['pantry']);
    expect((await r.connect('pantry')).socket.reason).toBe('session_revoked');
  });
  it('pauses every app and rejects held pre-resume tickets without reviving sessions', async () => {
    vi.useFakeTimers();
    const r = setup();
    const a = (await r.connect()).socket;
    const b = (await r.connect('other')).socket;
    await r.request('control', { action: 'pause_all' });
    expect(a.reason).toBe('session_revoked');
    expect(b.reason).toBe('session_revoked');
    const held = Date.now();
    r.rehydrate();
    expect((await r.connect('new')).socket.reason).toBe('session_revoked');
    await vi.advanceTimersByTimeAsync(2);
    const resumed = (await (await r.request('control', { action: 'allow_all' })).json()) as any;
    expect(resumed).toMatchObject({ paused: false, sessions: [] });
    expect((await r.connect('new', { activatedAt: held })).socket.reason).toBe('session_revoked');
    await vi.advanceTimersByTimeAsync(2);
    const fresh = await r.connect('new');
    expect(fresh.response.status).toBe(101);
    expect(fresh.socket.readyState).toBe(1);
  });
  it('bounds persisted app controls while keeping held-ticket cutoffs until they expire', async () => {
    vi.useFakeTimers();
    const r = setup();
    await r.connect('next');
    r.records.set('accessControl', {
      paused: false,
      cutoff: 0,
      apps: Object.fromEntries(
        Array.from({ length: 128 }, (_, index) => [
          `app-${index}`,
          { paused: true, cutoff: Date.now() },
        ]),
      ),
    });
    expect((await r.request('control', { action: 'pause_app', app_id: 'next' })).status).toBe(429);
    await r.request('control', { action: 'allow_app', app_id: 'app-0' });
    expect((await r.request('control', { action: 'pause_app', app_id: 'next' })).status).toBe(429);
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.ticketSeconds * 1000 + 1);
    expect((await r.request('control', { action: 'pause_app', app_id: 'next' })).status).toBe(200);
    expect(Object.keys(r.records.get('accessControl').apps)).toHaveLength(128);
  });
  it('rejects arbitrary selectors and invalid control actions without modifying policy or sockets', async () => {
    const r = setup();
    const socket = (await r.connect()).socket;
    for (const body of [
      { action: 'pause_all', uid: 'another-account' },
      {
        action: 'disconnect',
        app_id: 'pantry',
        session_id: socket.attachment.id,
        permissions: ['admin'],
      },
      { action: 'pause_app', app_id: '../pantry' },
      { action: 'unknown' },
    ])
      expect((await r.request('control', body)).status).toBe(400);
    expect((await r.request('control', { action: 'pause_app', app_id: 'not-open' })).status).toBe(
      404,
    );
    expect(socket.readyState).toBe(1);
    expect(r.records.has('accessControl')).toBe(false);
  });
  it('cleans the single metadata quota at midnight without recurring idle alarms', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(86_400_000 * 10);
    const r = setup();
    await r.connect();
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
    vi.setSystemTime(86_400_000 * 11 + RUNTIME_LIMITS.ticketSeconds * 1000);
    await r.alarm();
    expect(r.records.size).toBe(0);
    expect(r.storage.delete).toHaveBeenCalledWith('dailyJoins');
    expect(r.storage.deleteAll).not.toHaveBeenCalled();
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
  });
});
