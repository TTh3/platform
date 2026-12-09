import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Auth } from './auth.js';
import {
  Runtime,
  RuntimeError,
  type RuntimeExposeOptions,
  type RuntimeSession,
  type RuntimeTool,
} from './runtime.js';
import { RUNTIME_LIMITS } from './runtime-protocol.js';
import type { User } from './types.js';

class TestAuth {
  user: User | null = { id: 'user-one', login: 'one', avatarUrl: null, dateOfBirth: null };
  token: string | null = 'app-session';
  listeners = new Set<(user: User | null) => void>();
  onChange(fn: (user: User | null) => void) {
    this.listeners.add(fn);
    fn(this.user);
    return () => this.listeners.delete(fn);
  }
  change(id: string | null, token = id) {
    this.user = id ? { id, login: id, avatarUrl: null, dateOfBirth: null } : null;
    this.token = token;
    for (const listener of this.listeners) listener(this.user);
  }
}

class TestSocket {
  static all: TestSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Array<Record<string, unknown>> = [];
  constructor(readonly url: URL) {
    TestSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  message(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  welcome(expiresAt = Date.now() + RUNTIME_LIMITS.leaseMs) {
    this.readyState = 1;
    this.message({
      kind: 'welcome',
      sessionId: '00000000-0000-0000-0000-000000000001',
      expiresAt,
      idleMs: RUNTIME_LIMITS.idleMs,
      maxFrameBytes: RUNTIME_LIMITS.maxFrameBytes,
    });
  }
  call(id: string, args: unknown = {}, tool = 'read', deadline = Date.now() + 5000) {
    this.message({ kind: 'call', id, tool, args, deadline });
  }
}

const read = (handler: RuntimeTool['handler'] = () => ({ items: ['milk'] })): RuntimeTool => ({
  name: 'read',
  description: 'Read the pantry items.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  readOnly: true,
  destructive: false,
  handler,
});
const write = (handler: RuntimeTool['handler']): RuntimeTool => ({
  name: 'add',
  description: 'Add items using the app state update.',
  inputSchema: {
    type: 'object',
    properties: { item: { type: 'string', minLength: 1, maxLength: 64 } },
    required: ['item'],
    additionalProperties: false,
  },
  readOnly: false,
  destructive: false,
  handler,
});

let auth: TestAuth;
let client: Runtime;
let sessions: RuntimeSession[];
let request: ReturnType<typeof vi.fn>;
const socket = () => TestSocket.all.at(-1)!;
const flush = () => vi.advanceTimersByTimeAsync(0);
function expose(tools = [read()], other: Partial<RuntimeExposeOptions> = {}) {
  const session = client.expose({ label: 'My phone', tools, ...other });
  sessions.push(session);
  return session;
}
async function open(tools = [read()]) {
  const session = expose(tools);
  await flush();
  socket().welcome();
  return session;
}

beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.all = [];
  sessions = [];
  auth = new TestAuth();
  client = new Runtime('pantry', 'https://api.freeappstore.online', auth as unknown as Auth);
  request = vi.fn(async () => Response.json({ ticket: 'signed-device-ticket' }));
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('WebSocket', TestSocket);
});
afterEach(() => {
  for (const session of sessions) session.stop();
  expect(auth.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('hosted runtime activation', () => {
  it('does no work on construction and sends only explicit bounded tool metadata on activation', async () => {
    expect(request).not.toHaveBeenCalled();
    expect(TestSocket.all).toHaveLength(0);
    const statuses: string[] = [];
    const tool = read();
    const session = expose([tool], { onStatus: (status) => statuses.push(status) });
    await flush();
    const [url, init] = request.mock.calls[0]!;
    expect(String(url)).toBe('https://api.freeappstore.online/v1/apps/pantry/runtime/ticket');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: { Authorization: 'Bearer app-session', 'Content-Type': 'application/json' },
    });
    const { handler: _handler, ...metadata } = tool;
    expect(JSON.parse(init.body)).toEqual({ label: 'My phone', tools: [metadata] });
    expect(String(socket().url)).toBe(
      'wss://api.freeappstore.online/v1/apps/pantry/runtime?ticket=signed-device-ticket',
    );
    expect(String(socket().url)).not.toContain(auth.token);
    socket().welcome();
    expect(session.status).toBe('open');
    expect(session.sessionId).toBe('00000000-0000-0000-0000-000000000001');
    expect(statuses).toEqual(['connecting', 'open']);
    expect(vi.getTimerCount()).toBe(2); // Local expiry timers only; no heartbeat or polling.
  });

  it('rejects signed-out users, unsupported schemas and ambiguous tool permissions before network work', () => {
    const tool = read();
    expect(() => expose([{ ...tool, readOnly: true, destructive: true }])).toThrow('invalid_tools');
    expect(() =>
      expose([{ ...tool, inputSchema: { type: 'object', patternProperties: {} } as never }]),
    ).toThrow('invalid_tools');
    expect(() => expose([tool, tool])).toThrow('invalid_tools');
    auth.change(null);
    expect(() => expose()).toThrow(RuntimeError);
    expect(request).not.toHaveBeenCalled();
  });

  it('captures metadata and callbacks so a later app edit cannot change authorized tools', async () => {
    const handler = vi.fn(() => 4);
    const tool = read(handler);
    expose([tool]);
    tool.inputSchema.additionalProperties = true;
    tool.handler = vi.fn(() => 999);
    await flush();
    socket().welcome();
    socket().call('one');
    await flush();
    expect(handler).toHaveBeenCalledOnce();
    expect(socket().sent).toContainEqual({ kind: 'result', id: 'one', ok: true, result: 4 });
    socket().call('two', { notGranted: true });
    await flush();
    expect(handler).toHaveBeenCalledOnce();
  });

  it('can stop while ticket fetch is pending and never opens a late connection', async () => {
    let resolve!: (value: Response) => void;
    request.mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
    const session = expose();
    const requestSignal = request.mock.calls[0]![1].signal as AbortSignal;
    session.stop();
    expect(requestSignal.aborted).toBe(true);
    resolve(Response.json({ ticket: 'late' }));
    await flush();
    expect(TestSocket.all).toHaveLength(0);
    expect(session.status).toBe('closed');
  });

  it('bounds the activation response while streaming and cancels an oversized body', async () => {
    const cancelled = vi.fn();
    request.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(RUNTIME_LIMITS.maxFrameBytes));
            controller.enqueue(new Uint8Array(1));
          },
          cancel: cancelled,
        }),
      ),
    );
    const session = expose();
    await flush();
    expect(session.status).toBe('error');
    expect(cancelled).toHaveBeenCalledOnce();
    expect(TestSocket.all).toHaveLength(0);
  });

  it('distinguishes a WebSocket constructor refusal from a socket transport error', async () => {
    vi.stubGlobal(
      'WebSocket',
      class {
        constructor() {
          throw new DOMException('private transport details', 'SecurityError');
        }
      },
    );
    const creationFailed = expose();
    await flush();
    expect(creationFailed.error?.code).toBe('socket_creation_failed');
    vi.stubGlobal('WebSocket', TestSocket);
    const transportFailed = expose();
    await flush();
    socket().onerror?.();
    expect(transportFailed.error?.code).toBe('socket_connection_failed');
    expect(transportFailed.error?.message).not.toContain('private');
  });

  it('reports known server activation quota failures without accepting arbitrary error text', async () => {
    const rejected = expose();
    await flush();
    socket().message({ kind: 'error', error: 'daily_activation_limit' });
    expect(rejected.error?.code).toBe('daily_activation_limit');
    const unsafe = expose();
    await flush();
    socket().message({ kind: 'error', error: 'private arbitrary content' });
    expect(unsafe.error?.code).toBe('invalid_frame');
  });

  it.each([
    'global_daily_activation_limit',
    'runtime_budget_unavailable',
    'runtime_budget_expired_reactivate',
  ])('surfaces the fixed platform admission reason %s and releases the session', async (code) => {
    const session = expose();
    await flush();
    socket().message({ kind: 'error', error: code });
    expect(session.status).toBe('error');
    expect(session.error?.code).toBe(code);
    expect(socket().readyState).toBe(3);
    expect(auth.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds a stalled activation, does not reconnect and reports quota errors', async () => {
    request.mockImplementation(() => new Promise(() => {}));
    const stalled = expose();
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.callTimeoutMs);
    expect(stalled.error?.code).toBe('connect_timeout');
    expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
    request.mockResolvedValue(Response.json({ error: 'quota' }, { status: 429 }));
    const refused = expose();
    await flush();
    expect(refused.error?.code).toBe('quota_exhausted');
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.leaseMs);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('stops on user/account/token changes before a late ticket can connect', async () => {
    let resolve!: (value: Response) => void;
    request.mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
    const session = expose();
    auth.change('user-one', 'replacement-token');
    resolve(Response.json({ ticket: 'late' }));
    await flush();
    expect(session.error?.code).toBe('account_changed');
    expect(TestSocket.all).toHaveLength(0);
  });

  it('honors cancellation, idle expiry and shorter server authorization leases', async () => {
    const abort = new AbortController();
    abort.abort();
    const cancelled = expose([read()], { signal: abort.signal });
    expect(cancelled.error?.code).toBe('cancelled');
    expect(request).not.toHaveBeenCalled();
    const short = expose();
    await flush();
    socket().welcome(Date.now() + 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(short.error?.code).toBe('session_expired');
    const idle = await open();
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.idleMs);
    expect(idle.error?.code).toBe('idle_expired');
    expect(socket().readyState).toBe(3);
  });

  it('requires valid welcome before dispatch and closes on malformed or oversized frames', async () => {
    const handler = vi.fn();
    const session = expose([read(handler)]);
    await flush();
    socket().call('too-early');
    expect(session.error?.code).toBe('invalid_frame');
    expect(handler).not.toHaveBeenCalled();
    const second = await open();
    socket().onmessage?.({ data: 'x'.repeat(RUNTIME_LIMITS.maxFrameBytes + 1) });
    expect(second.error?.code).toBe('invalid_frame');
  });
});

describe('hosted runtime tool execution', () => {
  it('uses the visible app state update path for writes and returns current local state for reads', async () => {
    const visible = { items: ['rice'] };
    await open([
      read(() => visible),
      write(({ item }) => {
        visible.items.push(item as string);
        return { added: item };
      }),
    ]);
    socket().call('add-one', { item: 'milk' }, 'add');
    await flush();
    expect(visible.items).toEqual(['rice', 'milk']);
    socket().call('read-one');
    await flush();
    expect(socket().sent.at(-1)).toEqual({
      kind: 'result',
      id: 'read-one',
      ok: true,
      result: visible,
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it('validates unknown tools, arguments and deadlines without invoking an app handler', async () => {
    const handler = vi.fn();
    await open([write(handler)]);
    socket().call('unknown', {}, 'bad');
    socket().call('invalid', { item: 2 }, 'add');
    socket().call('expired', { item: 'milk' }, 'add', Date.now() - 1);
    socket().call(
      'too-long',
      { item: 'milk' },
      'add',
      Date.now() + RUNTIME_LIMITS.callTimeoutMs + 2000,
    );
    await flush();
    expect(handler).not.toHaveBeenCalled();
    expect(socket().sent.map((result) => result.error)).toEqual([
      'unknown_tool',
      'invalid_args',
      'deadline_expired',
      'deadline_expired',
    ]);
  });

  it('never replays duplicate calls while running or after replying', async () => {
    let resolve!: (value: unknown) => void;
    const handler = vi.fn(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    await open([read(handler)]);
    socket().call('duplicate');
    socket().call('duplicate');
    expect(handler).toHaveBeenCalledOnce();
    resolve('done');
    await flush();
    socket().call('duplicate');
    await flush();
    expect(handler).toHaveBeenCalledOnce();
    expect(socket().sent).toHaveLength(1);
  });

  it('aborts and reports an uncertain outcome at deadline and ignores the late result', async () => {
    let resolve!: (value: unknown) => void;
    let signal!: AbortSignal;
    const session = await open([
      write((_args, context) => {
        signal = context.signal;
        return new Promise((r) => {
          resolve = r;
        });
      }),
    ]);
    socket().call('slow', { item: 'milk' }, 'add', Date.now() + 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(signal.aborted).toBe(true);
    expect(socket().sent).toEqual([
      { kind: 'result', id: 'slow', ok: false, error: 'unknown_outcome' },
    ]);
    resolve({ added: 'milk' });
    await flush();
    expect(socket().sent).toHaveLength(1);
    session.stop();
  });

  it('aborts in-flight handlers and releases all local timers/listeners immediately on stop', async () => {
    let signal!: AbortSignal;
    const session = await open([
      read((_args, context) => {
        signal = context.signal;
        return new Promise(() => {});
      }),
    ]);
    socket().call('pending');
    expect(vi.getTimerCount()).toBe(3);
    session.stop();
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(socket().sent).toHaveLength(0);
  });

  it('checks the principal at dispatch even if an auth notification has not arrived', async () => {
    const handler = vi.fn();
    const session = await open([read(handler)]);
    auth.token = null;
    socket().call('stale');
    await flush();
    expect(session.error?.code).toBe('account_changed');
    expect(handler).not.toHaveBeenCalled();
  });

  it('redacts thrown errors, distinguishes uncertain mutations and bounds tool results', async () => {
    await open([
      read(() => {
        throw new Error('private API key');
      }),
      write(() => {
        throw new Error('private pantry');
      }),
      { ...read(() => 'x'.repeat(RUNTIME_LIMITS.maxResultBytes)), name: 'big' },
    ]);
    socket().call('read-fail');
    socket().call('write-fail', { item: 'milk' }, 'add');
    await flush();
    socket().call('big-result', {}, 'big');
    await flush();
    expect(socket().sent.map((r) => r.error)).toEqual([
      'tool_failed',
      'unknown_outcome',
      'result_too_large_or_invalid',
    ]);
    expect(JSON.stringify(socket().sent)).not.toContain('private');
  });

  it('bounds concurrent work and never reconnects automatically after disconnect', async () => {
    await open([read(() => new Promise(() => {}))]);
    socket().call('first');
    socket().call('second');
    socket().call('third');
    expect(socket().sent.at(-1)).toEqual({
      kind: 'result',
      id: 'third',
      ok: false,
      error: 'call_limit',
    });
    socket().close();
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.leaseMs);
    expect(request).toHaveBeenCalledOnce();
    expect(TestSocket.all).toHaveLength(1);
  });

  it('retains concurrency slots for timed-out handlers that have not actually stopped', async () => {
    const handler = vi.fn(() => new Promise(() => {}));
    await open([read(handler)]);
    socket().call('first', {}, 'read', Date.now() + 1000);
    socket().call('second', {}, 'read', Date.now() + 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(handler).toHaveBeenCalledTimes(2);
    socket().call('third');
    await flush();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(socket().sent.at(-1)).toEqual({
      kind: 'result',
      id: 'third',
      ok: false,
      error: 'call_limit',
    });
  });
});
