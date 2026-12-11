import type { Auth } from './auth.js';
import {
  RUNTIME_LIMITS,
  RUNTIME_SESSION_RE,
  type RuntimeToolDefinition,
  runtimeIdleMs,
  runtimeJsonBytes,
  runtimeLeaseMs,
  validateRuntimeArgs,
  validateRuntimeTools,
} from './runtime-protocol.js';
import type { Unsubscribe } from './types.js';

export type { RuntimeSchema, RuntimeToolDefinition } from './runtime-protocol.js';
export { RUNTIME_AVAILABILITY_LIMITS, RUNTIME_LIMITS } from './runtime-protocol.js';

export type RuntimeStatus = 'connecting' | 'open' | 'closed' | 'error';

/** Handlers should use their normal UI state/persistence path and honor signal before mutating. */
export interface RuntimeToolContext {
  readonly signal: AbortSignal;
  readonly deadline: number;
}

export interface RuntimeTool extends RuntimeToolDefinition {
  handler: (
    args: Record<string, unknown>,
    context: RuntimeToolContext,
  ) => unknown | Promise<unknown>;
}

export interface RuntimeExposeOptions {
  /** Longer hibernating availability, only after explicit remembered while-open consent. */
  mode?: 'while-open';
  /** A recognizable device/tab name, such as "My phone". */
  label: string;
  tools: RuntimeTool[];
  signal?: AbortSignal;
  /** Inspect session.error for an actionable, content-free reason when stopped. */
  onStatus?: (status: RuntimeStatus) => void;
}

export class RuntimeError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'RuntimeError';
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SERVER_ERRORS = new Set([
  'session_limit_stop_another_session',
  'daily_activation_limit',
  'global_daily_activation_limit',
  'runtime_budget_unavailable',
  'runtime_budget_expired_reactivate',
  'session_expired_or_disabled',
  'session_revoked',
  'response_budget_exceeded',
]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

async function readTicketResponse(response: Response): Promise<string> {
  const length = response.headers.get('content-length');
  if (length && /^\d+$/.test(length) && Number(length) > RUNTIME_LIMITS.maxFrameBytes) {
    await response.body?.cancel();
    throw new RuntimeError('invalid_ticket');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > RUNTIME_LIMITS.maxFrameBytes) {
        await reader.cancel();
        throw new RuntimeError('invalid_ticket');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/**
 * An explicitly permitted, finite remote AI session. There are no polls,
 * heartbeats, background joins, automatic reconnects or mutation retries.
 * Call stop() when the app's visible "Allow AI access" control is switched off.
 */
export class RuntimeSession {
  private currentStatus: RuntimeStatus = 'connecting';
  private currentError: RuntimeError | null = null;
  private currentSessionId: string | null = null;
  private currentExpiresAt: number;
  private socket: WebSocket | null = null;
  private closed = false;
  private authOff: Unsubscribe = () => {};
  private readonly request = new AbortController();
  private connectTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private leaseTimer?: ReturnType<typeof setTimeout>;
  private readonly calls = new Map<
    string,
    { controller: AbortController; timer: ReturnType<typeof setTimeout> }
  >();
  // Bounded by the session call quota; retained until stop to reject duplicates.
  private readonly seen = new Set<string>();
  private readonly principal: string;
  private readonly token: string;
  private readonly tools: Map<string, RuntimeTool>;
  private readonly metadata: RuntimeToolDefinition[];
  private readonly onAbort = () => this.finish('closed', 'cancelled');
  private readonly onPageHide = () => this.finish('closed', 'page_hidden');
  private readonly localDeadline: number;

  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
    private readonly options: RuntimeExposeOptions,
  ) {
    if (!auth.user?.id || !auth.token) throw new RuntimeError('signed_out');
    if (typeof options.label !== 'string' || !options.label.trim() || options.label.length > 64)
      throw new RuntimeError('invalid_label');
    if (
      !Array.isArray(options.tools) ||
      options.tools.some((t) => typeof t?.handler !== 'function')
    )
      throw new RuntimeError('invalid_tools');
    let metadata: unknown;
    try {
      // Capture schemas now: later app changes must not change granted capabilities.
      metadata = JSON.parse(
        JSON.stringify(
          options.tools.map(({ name, description, inputSchema, readOnly, destructive }) => ({
            name,
            description,
            inputSchema,
            readOnly,
            destructive,
          })),
        ),
      );
    } catch {
      throw new RuntimeError('invalid_tools');
    }
    if (!validateRuntimeTools(metadata)) throw new RuntimeError('invalid_tools');
    this.metadata = metadata;
    this.tools = new Map(
      metadata.map((definition, index) => [
        definition.name,
        { ...definition, handler: options.tools[index]!.handler },
      ]),
    );
    this.principal = auth.user.id;
    this.token = auth.token;
    this.localDeadline = Date.now() + runtimeLeaseMs(options.mode);
    this.currentExpiresAt = this.localDeadline;
    this.authOff = auth.onChange(() => {
      if (!this.samePrincipal()) this.finish('closed', 'account_changed');
    });
    if (this.closed) {
      this.authOff();
      return;
    }
    options.signal?.addEventListener('abort', this.onAbort, { once: true });
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.onPageHide);
    this.leaseTimer = setTimeout(
      () => this.finish('closed', 'session_expired'),
      runtimeLeaseMs(options.mode),
    );
    this.connectTimer = setTimeout(
      () => this.finish('error', 'connect_timeout'),
      RUNTIME_LIMITS.callTimeoutMs,
    );
    this.emit();
    if (options.signal?.aborted) this.finish('closed', 'cancelled');
    else if (!this.closed) void this.connect();
  }

  get status(): RuntimeStatus {
    return this.currentStatus;
  }
  get error(): RuntimeError | null {
    return this.currentError;
  }
  get sessionId(): string | null {
    return this.currentSessionId;
  }
  get expiresAt(): number {
    return this.currentExpiresAt;
  }
  stop(): void {
    this.finish('closed');
  }

  private emit(): void {
    // UI callbacks must not bypass cleanup or break the relay's delivery path.
    try {
      this.options.onStatus?.(this.currentStatus);
    } catch {
      /* The app owns its callback errors. Never log content here. */
    }
  }

  private samePrincipal(): boolean {
    return this.auth.user?.id === this.principal && this.auth.token === this.token;
  }

  private finish(status: 'closed' | 'error', error?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.currentStatus = status;
    this.currentError = error ? new RuntimeError(error) : null;
    this.request.abort();
    this.authOff();
    this.options.signal?.removeEventListener('abort', this.onAbort);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.onPageHide);
    clearTimeout(this.connectTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.leaseTimer);
    for (const { controller, timer } of this.calls.values()) {
      controller.abort();
      clearTimeout(timer);
    }
    this.calls.clear();
    this.seen.clear();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(1000, 'AI access stopped');
      } catch {
        /* Socket may already be disconnected. */
      }
    }
    this.emit();
  }

  private checkActive(): boolean {
    if (this.closed) return false;
    if (!this.samePrincipal()) this.finish('closed', 'account_changed');
    else if (Date.now() >= this.currentExpiresAt) this.finish('closed', 'session_expired');
    return !this.closed;
  }

  private touch(): void {
    clearTimeout(this.idleTimer);
    if (this.options.mode === 'while-open') return;
    this.idleTimer = setTimeout(() => this.finish('closed', 'idle_expired'), RUNTIME_LIMITS.idleMs);
  }

  private async connect(): Promise<void> {
    let phase: 'activation' | 'socket' = 'activation';
    try {
      const base = new URL(this.apiBase);
      if (
        base.protocol !== 'https:' &&
        !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
      ) {
        this.finish('error', 'insecure_endpoint');
        return;
      }
      const path = `/v1/apps/${encodeURIComponent(this.appId)}/runtime`;
      const response = await fetch(new URL(`${path}/ticket`, base), {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: this.options.label.trim(),
          tools: this.metadata,
          ...(this.options.mode ? { mode: this.options.mode } : {}),
        }),
        signal: this.request.signal,
        credentials: 'omit',
        redirect: 'error',
      });
      if (!this.checkActive()) return;
      if (!response.ok) {
        this.finish(
          'error',
          response.status === 401
            ? 'signed_out'
            : response.status === 429
              ? 'quota_exhausted'
              : response.status === 503
                ? 'feature_unavailable'
                : 'activation_refused',
        );
        return;
      }
      const text = await readTicketResponse(response);
      if (!this.checkActive()) return;
      if (new TextEncoder().encode(text).length > RUNTIME_LIMITS.maxFrameBytes)
        throw new RuntimeError('invalid_ticket');
      const data: unknown = JSON.parse(text);
      if (
        !isRecord(data) ||
        typeof data.ticket !== 'string' ||
        !data.ticket ||
        data.ticket.length > RUNTIME_LIMITS.maxFrameBytes
      )
        throw new RuntimeError('invalid_ticket');
      const url = new URL(path, base);
      url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('ticket', data.ticket);
      phase = 'socket';
      const socket = new WebSocket(url);
      this.socket = socket;
      socket.onmessage = (event) => void this.receive(event.data);
      socket.onerror = () => this.finish('error', 'socket_connection_failed');
      socket.onclose = (event) =>
        this.finish(
          'closed',
          SERVER_ERRORS.has(event?.reason) ? event.reason : 'disconnected_reactivate',
        );
    } catch (error) {
      if (!this.closed)
        this.finish(
          'error',
          error instanceof RuntimeError
            ? error.code
            : phase === 'socket'
              ? 'socket_creation_failed'
              : 'connection_failed',
        );
    }
  }

  private send(value: unknown): void {
    if (!this.checkActive() || this.socket?.readyState !== 1) return;
    try {
      if (runtimeJsonBytes(value) > RUNTIME_LIMITS.maxFrameBytes) {
        this.finish('error', 'frame_too_large');
        return;
      }
      if (this.socket.bufferedAmount > RUNTIME_LIMITS.maxFrameBytes * 2) {
        this.finish('error', 'backpressure');
        return;
      }
      this.socket.send(JSON.stringify(value));
    } catch {
      this.finish('error', 'connection_failed');
    }
  }

  private async receive(raw: unknown): Promise<void> {
    if (!this.checkActive()) return;
    if (
      typeof raw !== 'string' ||
      new TextEncoder().encode(raw).length > RUNTIME_LIMITS.maxFrameBytes
    ) {
      this.finish('error', 'invalid_frame');
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.finish('error', 'invalid_frame');
      return;
    }
    if (!isRecord(message)) {
      this.finish('error', 'invalid_frame');
      return;
    }
    if (
      message.kind === 'error' &&
      this.status === 'connecting' &&
      typeof message.error === 'string' &&
      SERVER_ERRORS.has(message.error)
    ) {
      this.finish('error', message.error);
      return;
    }
    if (message.kind === 'welcome' && this.status === 'connecting') {
      if (
        typeof message.sessionId !== 'string' ||
        !RUNTIME_SESSION_RE.test(message.sessionId) ||
        typeof message.expiresAt !== 'number' ||
        !Number.isFinite(message.expiresAt) ||
        message.expiresAt <= Date.now() ||
        message.expiresAt > Date.now() + runtimeLeaseMs(this.options.mode) + 1000 ||
        message.idleMs !== runtimeIdleMs(this.options.mode) ||
        (this.options.mode === 'while-open' && message.mode !== 'while-open') ||
        message.maxFrameBytes !== RUNTIME_LIMITS.maxFrameBytes
      ) {
        this.finish('error', 'invalid_welcome');
        return;
      }
      this.currentSessionId = message.sessionId;
      this.currentExpiresAt = Math.min(this.localDeadline, message.expiresAt);
      clearTimeout(this.connectTimer);
      clearTimeout(this.leaseTimer);
      this.leaseTimer = setTimeout(
        () => this.finish('closed', 'session_expired'),
        this.currentExpiresAt - Date.now(),
      );
      this.currentStatus = 'open';
      this.touch();
      this.emit();
      return;
    }
    if (
      message.kind !== 'call' ||
      this.status !== 'open' ||
      typeof message.id !== 'string' ||
      !ID_RE.test(message.id)
    ) {
      this.finish('error', 'invalid_frame');
      return;
    }
    const id = message.id;
    if (this.seen.has(id)) return; // Never replay a mutation, even after the first reply.
    // Quotas also bound browser memory independently of a trusted relay's enforcement.
    if (
      this.seen.size >= RUNTIME_LIMITS.callsPerSession ||
      this.calls.size >= RUNTIME_LIMITS.concurrentCalls
    ) {
      this.send({ kind: 'result', id, ok: false, error: 'call_limit' });
      return;
    }
    this.seen.add(id);
    const tool = typeof message.tool === 'string' ? this.tools.get(message.tool) : undefined;
    if (
      !tool ||
      !validateRuntimeArgs(tool.inputSchema, message.args) ||
      runtimeJsonBytes(message.args) > RUNTIME_LIMITS.maxArgsBytes
    ) {
      this.send({ kind: 'result', id, ok: false, error: tool ? 'invalid_args' : 'unknown_tool' });
      return;
    }
    if (
      typeof message.deadline !== 'number' ||
      !Number.isFinite(message.deadline) ||
      message.deadline <= Date.now() ||
      message.deadline > Date.now() + RUNTIME_LIMITS.callTimeoutMs + 1000 ||
      message.deadline > this.currentExpiresAt
    ) {
      this.send({ kind: 'result', id, ok: false, error: 'deadline_expired' });
      return;
    }
    const deadline = message.deadline;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      // Keep its concurrency slot until the app handler actually settles.
      // An uncooperative handler may keep running after its deadline.
      this.send({ kind: 'result', id, ok: false, error: 'unknown_outcome' });
    }, deadline - Date.now());
    this.calls.set(id, { controller, timer });
    this.touch();
    try {
      // No await occurs between the final principal/deadline check and dispatch.
      if (!this.checkActive() || controller.signal.aborted || Date.now() >= deadline) return;
      const result = await tool.handler(message.args as Record<string, unknown>, {
        signal: controller.signal,
        deadline,
      });
      if (!this.checkActive() || controller.signal.aborted || Date.now() >= deadline) return;
      let safeResult: unknown;
      try {
        // Reject cycles/bigints and detach user objects before serializing the wire frame.
        safeResult = JSON.parse(JSON.stringify(result ?? null));
        if (runtimeJsonBytes(safeResult) > RUNTIME_LIMITS.maxResultBytes) throw new Error();
      } catch {
        this.send({
          kind: 'result',
          id,
          ok: false,
          error: tool.readOnly ? 'result_too_large_or_invalid' : 'unknown_outcome',
        });
        return;
      }
      this.send({ kind: 'result', id, ok: true, result: safeResult });
    } catch {
      if (this.checkActive() && !controller.signal.aborted && Date.now() < deadline)
        this.send({
          kind: 'result',
          id,
          ok: false,
          error: tool.readOnly ? 'tool_failed' : 'unknown_outcome',
        });
    } finally {
      clearTimeout(timer);
      this.calls.delete(id);
    }
  }
}

export interface RuntimeAvailabilityOptions extends Omit<RuntimeExposeOptions, 'mode'> {
  /** Account that explicitly enabled this browser's remembered remote access setting. */
  accountId: string;
}

const AVAILABILITY_RETRY_MS = [2000, 10_000, 30_000] as const;
const AVAILABILITY_TRANSIENT_ERRORS = new Set([
  'connection_failed',
  'socket_connection_failed',
  'socket_creation_failed',
  'connect_timeout',
  'disconnected_reactivate',
  'send_failed',
]);

/** Account-bound availability while the page exists. No polling, keepalives or command replay.
 * A finite server lease is renewed by a new admission, not by extending an old grant.
 * A new successful connection spends the normal admission budget, including network recovery. */
export class RuntimeAvailability {
  private session: RuntimeSession | null = null;
  private currentStatus: RuntimeStatus = 'connecting';
  private currentError: RuntimeError | null = null;
  private stopped = false;
  private hidden = false;
  private frozen = false;
  private blocked = false;
  private blockedReason: string | null = null;
  private failures = 0;
  private openedAt: number | null = null;
  private reconnectAfter = 0;
  private token: string;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private authOff: Unsubscribe = () => {};
  private readonly options: RuntimeAvailabilityOptions;
  private readonly pageHide = () => {
    this.hidden = true;
    this.pause('page_hidden');
  };
  private readonly pageShow = () => {
    this.hidden = false;
    this.connect();
  };
  private readonly freeze = () => {
    this.frozen = true;
    this.pause('page_frozen');
  };
  private readonly resume = () => {
    this.frozen = false;
    this.connect();
  };
  private readonly online = () => this.connect();
  private readonly offline = () => this.pause('offline');
  private readonly visible = () => {
    if (document.visibilityState === 'visible') this.connect();
  };
  private readonly abort = () => this.stop();

  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
    options: RuntimeAvailabilityOptions,
  ) {
    if (!auth.user?.id || !auth.token) throw new RuntimeError('signed_out');
    if (auth.user.id !== options.accountId) throw new RuntimeError('account_changed');
    this.token = auth.token;
    // Preserve the consented capabilities across automatic replacement sessions.
    this.options = {
      ...options,
      tools: options.tools.map((tool) => ({
        ...tool,
        inputSchema: JSON.parse(JSON.stringify(tool.inputSchema)),
      })),
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.pageHide);
      window.addEventListener('pageshow', this.pageShow);
      window.addEventListener('online', this.online);
      window.addEventListener('offline', this.offline);
      document.addEventListener('visibilitychange', this.visible);
      document.addEventListener('freeze', this.freeze);
      document.addEventListener('resume', this.resume);
    }
    options.signal?.addEventListener('abort', this.abort, { once: true });
    this.authOff = auth.onChange(() => {
      if (auth.user?.id !== this.options.accountId || !auth.token) {
        this.end('account_changed');
      } else if (auth.token !== this.token) {
        // End old handlers before using a refreshed credential for the same account.
        this.token = auth.token;
        if (this.blocked) {
          // New credentials can recover an expired token, never a quota, revocation or feature refusal.
          if (this.blockedReason !== 'signed_out') return;
          this.blocked = false;
          this.blockedReason = null;
          this.failures = 0;
        }
        this.pause('credential_changed');
        this.connect();
      }
    });
    if (this.stopped) this.authOff();
    if (options.signal?.aborted) this.stop();
    else this.connect();
  }

  get status(): RuntimeStatus {
    return this.currentStatus;
  }
  get error(): RuntimeError | null {
    return this.currentError;
  }
  get sessionId(): string | null {
    return this.session?.sessionId ?? null;
  }
  get expiresAt(): number {
    return this.session?.expiresAt ?? 0;
  }

  stop(): void {
    this.end();
  }

  private emit(status: RuntimeStatus, code?: string): void {
    this.currentStatus = status;
    this.currentError = code ? new RuntimeError(code) : null;
    try {
      this.options.onStatus?.(status);
    } catch {
      /* App callback errors do not change authorization. */
    }
  }

  private detach(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const session = this.session;
    this.session = null;
    session?.stop();
  }

  private pause(code: string): void {
    if (this.stopped) return;
    if (this.session && (code === 'offline' || code === 'page_frozen')) {
      if (this.openedAt !== null && Date.now() - this.openedAt >= 60_000) this.failures = 0;
      if (this.failures >= AVAILABILITY_RETRY_MS.length) {
        this.blocked = true;
        this.blockedReason = 'availability_retry_exhausted';
      } else {
        this.reconnectAfter = Date.now() + AVAILABILITY_RETRY_MS[this.failures++]!;
      }
    }
    this.detach();
    this.emit(this.blocked ? 'error' : 'closed', this.blockedReason ?? code);
  }

  private end(code?: string): void {
    if (this.stopped) return;
    this.stopped = true;
    this.detach();
    this.authOff();
    this.options.signal?.removeEventListener('abort', this.abort);
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.pageHide);
      window.removeEventListener('pageshow', this.pageShow);
      window.removeEventListener('online', this.online);
      window.removeEventListener('offline', this.offline);
      document.removeEventListener('visibilitychange', this.visible);
      document.removeEventListener('freeze', this.freeze);
      document.removeEventListener('resume', this.resume);
    }
    this.emit('closed', code);
  }

  private connect(): void {
    if (this.stopped || this.hidden || this.frozen || this.blocked || this.retryTimer) return;
    if (this.session) {
      if (this.session.status !== 'open' || this.session.expiresAt > Date.now()) return;
      this.detach();
    }
    if (this.auth.user?.id !== this.options.accountId || !this.auth.token) {
      this.end('account_changed');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.emit('closed', 'offline');
      return;
    }
    if (this.reconnectAfter > Date.now()) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.connect();
      }, this.reconnectAfter - Date.now());
      this.emit('connecting', this.currentError?.code);
      return;
    }
    this.reconnectAfter = 0;
    this.openedAt = null;
    this.emit('connecting');
    if (this.stopped || this.auth.user?.id !== this.options.accountId || !this.auth.token) return;
    try {
      const session = new RuntimeSession(this.appId, this.apiBase, this.auth, {
        ...this.options,
        mode: 'while-open',
        // Constructor status is synchronous; inspect only once the session exists.
        onStatus: () => queueMicrotask(() => this.observe(session)),
      });
      this.session = session;
    } catch (error) {
      this.blocked = true;
      this.blockedReason = error instanceof RuntimeError ? error.code : 'invalid_options';
      this.emit('error', this.blockedReason);
    }
  }

  private observe(session: RuntimeSession): void {
    if (this.stopped || this.session !== session) return;
    if (session.status === 'connecting') return;
    if (session.status === 'open') {
      this.openedAt ??= Date.now();
      this.emit('open');
      return;
    }
    if (this.openedAt !== null && Date.now() - this.openedAt >= 60_000) this.failures = 0;
    const code = session.error?.code ?? 'disconnected_reactivate';
    this.session = null;
    const retryable = code === 'session_expired' || AVAILABILITY_TRANSIENT_ERRORS.has(code);
    if (retryable && this.failures < AVAILABILITY_RETRY_MS.length) {
      if (
        this.hidden ||
        this.frozen ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        this.emit('closed', code);
        return;
      }
      // Stable leases renew once at expiry. Brief welcome/disconnect flaps share the retry budget.
      const delay = code === 'session_expired' ? 1000 : AVAILABILITY_RETRY_MS[this.failures]!;
      this.failures++;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.connect();
      }, delay);
      this.emit('connecting', code);
      return;
    }
    // Mark refusal before notifying app code; synchronous auth refresh must not bypass a quota.
    this.blocked = true;
    this.blockedReason = retryable ? 'availability_retry_exhausted' : code;
    this.emit(retryable ? 'error' : session.status, this.blockedReason);
  }
}

/** Constructing the SDK or this client performs no network work. */
export class Runtime {
  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
  ) {}

  /** Invoke only while an account-bound remembered setting explicitly permits remote access. */
  keepAvailable(options: RuntimeAvailabilityOptions): RuntimeAvailability {
    return new RuntimeAvailability(this.appId, this.apiBase, this.auth, options);
  }

  /** Invoke only after the user explicitly turns on AI access in the app. */
  expose(options: RuntimeExposeOptions): RuntimeSession {
    return new RuntimeSession(this.appId, this.apiBase, this.auth, {
      label: options.label,
      tools: options.tools,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onStatus ? { onStatus: options.onStatus } : {}),
    });
  }
}
