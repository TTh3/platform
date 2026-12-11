import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Auth } from './auth.js';
import { Runtime, type RuntimeAvailability, type RuntimeTool } from './runtime.js';
import { RUNTIME_AVAILABILITY_LIMITS, RUNTIME_LIMITS } from './runtime-protocol.js';

class AuthStub {
  user: { id: string } | null = { id: 'one' };
  token: string | null = 'token-one';
  listeners = new Set<() => void>();
  onChange(fn: () => void) {
    this.listeners.add(fn);
    fn();
    return () => this.listeners.delete(fn);
  }
  change(id: string | null, token = id) {
    this.user = id ? { id } : null;
    this.token = token;
    for (const fn of [...this.listeners]) fn();
  }
}
class Socket {
  static all: Socket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { reason: string }) => void) | null = null;
  constructor(readonly url: URL) {
    Socket.all.push(this);
  }
  send(_text: string) {}
  close() {
    this.readyState = 3;
    this.onclose?.({ reason: '' });
  }
  message(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  welcome(mode: 'while-open' | 'manual' = 'while-open') {
    this.readyState = 1;
    this.message({
      kind: 'welcome',
      sessionId: crypto.randomUUID(),
      expiresAt:
        Date.now() +
        (mode === 'while-open' ? RUNTIME_AVAILABILITY_LIMITS.leaseMs : RUNTIME_LIMITS.leaseMs),
      idleMs: mode === 'while-open' ? 0 : RUNTIME_LIMITS.idleMs,
      ...(mode === 'while-open' ? { mode } : {}),
      maxFrameBytes: RUNTIME_LIMITS.maxFrameBytes,
    });
  }
}
const tool = (handler: RuntimeTool['handler'] = () => 1): RuntimeTool => ({
  name: 'read',
  description: 'Read this live app',
  readOnly: true,
  destructive: false,
  inputSchema: { type: 'object', additionalProperties: false },
  handler,
});
let auth: AuthStub;
let client: Runtime;
let requests: ReturnType<typeof vi.fn>;
let windowTarget: EventTarget;
let documentTarget: EventTarget & { visibilityState: string };
let online: { onLine: boolean };
let instances: RuntimeAvailability[];
const latest = () => Socket.all.at(-1)!;
const flush = () => vi.advanceTimersByTimeAsync(0);
function keep(onStatus?: (status: string) => void, tools = [tool()]) {
  const availability = client.keepAvailable({
    accountId: 'one',
    label: 'Browser',
    tools,
    onStatus,
  });
  instances.push(availability);
  return availability;
}
beforeEach(() => {
  vi.useFakeTimers();
  Socket.all = [];
  instances = [];
  auth = new AuthStub();
  client = new Runtime('calories', 'https://api.freeappstore.online', auth as unknown as Auth);
  requests = vi.fn(async () => Response.json({ ticket: 'ticket' }));
  windowTarget = new EventTarget();
  documentTarget = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  online = { onLine: true };
  vi.stubGlobal('window', windowTarget);
  vi.stubGlobal('document', documentTarget);
  vi.stubGlobal('navigator', online);
  vi.stubGlobal('fetch', requests);
  vi.stubGlobal('WebSocket', Socket);
});
afterEach(() => {
  for (const availability of instances) availability.stop();
  expect(auth.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('remembered while-open availability', () => {
  it('advertises once, stays idle without heartbeats, and renews only at the finite lease boundary', async () => {
    const availability = keep();
    await flush();
    expect(JSON.parse(requests.mock.calls[0]![1].body)).toMatchObject({ mode: 'while-open' });
    latest().welcome();
    await flush();
    expect(availability.status).toBe('open');
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(RUNTIME_LIMITS.leaseMs * 2);
    expect(availability.status).toBe('open');
    expect(requests).toHaveBeenCalledTimes(1);
    for (let n = 0; n < 10; n++) {
      windowTarget.dispatchEvent(new Event('online'));
      documentTarget.dispatchEvent(new Event('visibilitychange'));
    }
    expect(requests).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(
      RUNTIME_AVAILABILITY_LIMITS.leaseMs - RUNTIME_LIMITS.leaseMs * 2 + 1000,
    );
    expect(requests).toHaveBeenCalledTimes(2);
    expect(Socket.all[0]!.readyState).toBe(3);
  });

  it('requires a matching protocol mode and never silently accepts the old short-session welcome', async () => {
    const availability = keep();
    await flush();
    latest().welcome('manual');
    await flush();
    expect(availability.error?.code).toBe('invalid_welcome');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it('backs off only three times and lifecycle signals do not bypass the retry budget', async () => {
    const availability = keep();
    await flush();
    for (const delay of [2000, 10_000, 30_000]) {
      latest().onerror?.();
      await flush();
      windowTarget.dispatchEvent(new Event('online'));
      documentTarget.dispatchEvent(new Event('visibilitychange'));
      const count = requests.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(requests).toHaveBeenCalledTimes(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(requests).toHaveBeenCalledTimes(count + 1);
    }
    latest().onerror?.();
    await flush();
    windowTarget.dispatchEvent(new Event('online'));
    windowTarget.dispatchEvent(new Event('pageshow'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests).toHaveBeenCalledTimes(4);
    expect(availability.status).toBe('error');
  });

  it.each(['error', 'close'])(
    'keeps a Console revocation stopped after a %s signal and lifecycle changes',
    async (kind) => {
      const availability = keep();
      await flush();
      if (kind === 'error') latest().message({ kind: 'error', error: 'session_revoked' });
      else {
        latest().welcome();
        await flush();
        latest().onclose?.({ reason: 'session_revoked' });
      }
      await flush();
      for (const event of ['online', 'pageshow']) windowTarget.dispatchEvent(new Event(event));
      documentTarget.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(RUNTIME_AVAILABILITY_LIMITS.leaseMs + 1000);
      expect(availability.error?.code).toBe('session_revoked');
      expect(requests).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('does not retry budget exhaustion or disabled service in the background', async () => {
    const availability = keep();
    await flush();
    latest().message({ kind: 'error', error: 'global_daily_activation_limit' });
    await flush();
    windowTarget.dispatchEvent(new Event('online'));
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(availability.error?.code).toBe('global_daily_activation_limit');
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it('does not reset the retry budget for a socket that welcomes and immediately drops', async () => {
    const availability = keep();
    await flush();
    for (const delay of [2000, 10_000, 30_000]) {
      latest().welcome();
      await flush();
      latest().onclose?.({ reason: '' });
      await flush();
      await vi.advanceTimersByTimeAsync(delay);
    }
    latest().welcome();
    await flush();
    latest().onclose?.({ reason: '' });
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests).toHaveBeenCalledTimes(4);
    expect(availability.status).toBe('error');
    expect(availability.error?.code).toBe('availability_retry_exhausted');
  });

  it('recovers an expired credential with a new token, but token refresh does not conceal a quota refusal', async () => {
    requests.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const availability = keep();
    await flush();
    expect(availability.error?.code).toBe('signed_out');
    auth.change('one', 'fresh');
    await flush();
    expect(requests).toHaveBeenCalledTimes(2);
    latest().message({ kind: 'error', error: 'global_daily_activation_limit' });
    await flush();
    auth.change('one', 'newer');
    await flush();
    expect(availability.error?.code).toBe('global_daily_activation_limit');
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it('withdraws on pagehide/freeze/offline and re-advertises on restore without duplicate sockets', async () => {
    const availability = keep();
    await flush();
    latest().welcome();
    await flush();
    windowTarget.dispatchEvent(new Event('pagehide'));
    expect(availability.status).toBe('closed');
    expect(latest().readyState).toBe(3);
    windowTarget.dispatchEvent(new Event('pageshow'));
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(requests).toHaveBeenCalledTimes(2);
    latest().welcome();
    await flush();
    documentTarget.dispatchEvent(new Event('freeze'));
    expect(latest().readyState).toBe(3);
    documentTarget.dispatchEvent(new Event('resume'));
    await vi.advanceTimersByTimeAsync(2000);
    latest().welcome();
    await flush();
    online.onLine = false;
    windowTarget.dispatchEvent(new Event('offline'));
    expect(availability.error?.code).toBe('offline');
    online.onLine = true;
    windowTarget.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requests).toHaveBeenCalledTimes(4);
    availability.stop();
    windowTarget.dispatchEvent(new Event('pageshow'));
    windowTarget.dispatchEvent(new Event('online'));
    expect(requests).toHaveBeenCalledTimes(4);
  });

  it('shares retry limits with rapid offline/online recovery instead of spending admissions on each signal', async () => {
    const availability = keep();
    await flush();
    for (const delay of [2000, 10_000, 30_000]) {
      latest().welcome();
      await flush();
      online.onLine = false;
      windowTarget.dispatchEvent(new Event('offline'));
      online.onLine = true;
      windowTarget.dispatchEvent(new Event('online'));
      documentTarget.dispatchEvent(new Event('visibilitychange'));
      const count = requests.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(requests).toHaveBeenCalledTimes(count);
      await vi.advanceTimersByTimeAsync(1);
    }
    latest().welcome();
    await flush();
    online.onLine = false;
    windowTarget.dispatchEvent(new Event('offline'));
    online.onLine = true;
    windowTarget.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests).toHaveBeenCalledTimes(4);
    expect(availability.error?.code).toBe('availability_retry_exhausted');
  });

  it('stops old handlers on credential rotation, and never follows another signed-in account', async () => {
    let signal: AbortSignal | undefined;
    const handler = vi.fn((_args, context) => {
      signal = context.signal;
      return new Promise(() => {});
    });
    const availability = keep(undefined, [tool(handler)]);
    await flush();
    latest().welcome();
    await flush();
    const old = latest();
    old.message({ kind: 'call', id: 'once', tool: 'read', args: {}, deadline: Date.now() + 5000 });
    expect(handler).toHaveBeenCalledTimes(1);
    auth.change('one', 'fresh-token');
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(old.readyState).toBe(3);
    expect(requests.mock.calls.at(-1)![1].headers.Authorization).toBe('Bearer fresh-token');
    latest().welcome();
    await flush();
    old.message({ kind: 'call', id: 'once', tool: 'read', args: {}, deadline: Date.now() + 5000 });
    expect(handler).toHaveBeenCalledTimes(1);
    auth.change('two', 'other-token');
    await flush();
    expect(availability.error?.code).toBe('account_changed');
    windowTarget.dispatchEvent(new Event('online'));
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it('does not perform network work if a synchronous status callback revokes access', async () => {
    keep((status) => {
      if (status === 'connecting') auth.change(null);
    });
    await flush();
    expect(requests).not.toHaveBeenCalled();
    expect(Socket.all).toHaveLength(0);
  });
});
