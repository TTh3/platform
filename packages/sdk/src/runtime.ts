import type { Auth } from './auth.js';
import {
  RUNTIME_LIMITS,
  RUNTIME_SESSION_RE,
  type RuntimeToolDefinition,
  runtimeJsonBytes,
  validateRuntimeArgs,
  validateRuntimeTools,
} from './runtime-protocol.js';
import type { Unsubscribe } from './types.js';

export type { RuntimeSchema, RuntimeToolDefinition } from './runtime-protocol.js';
export { RUNTIME_LIMITS } from './runtime-protocol.js';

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
 * An explicitly activated, short-lived remote AI session. There are no polls,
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
    this.localDeadline = Date.now() + RUNTIME_LIMITS.leaseMs;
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
      RUNTIME_LIMITS.leaseMs,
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
        body: JSON.stringify({ label: this.options.label.trim(), tools: this.metadata }),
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
        message.expiresAt > Date.now() + RUNTIME_LIMITS.leaseMs + 1000 ||
        message.idleMs !== RUNTIME_LIMITS.idleMs ||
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

/** Constructing the SDK or this client performs no network work. */
export class Runtime {
  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
  ) {}

  /** Invoke only after the user explicitly turns on AI access in the app. */
  expose(options: RuntimeExposeOptions): RuntimeSession {
    return new RuntimeSession(this.appId, this.apiBase, this.auth, {
      label: options.label,
      tools: options.tools,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onStatus ? { onStatus: options.onStatus } : {}),
    });
  }
}
