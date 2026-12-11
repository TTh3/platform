import {
  RUNTIME_LIMITS,
  RUNTIME_SESSION_RE,
  type RuntimeMode,
  type RuntimePermission,
  type RuntimeToolDefinition,
  runtimeIdleMs,
  runtimeJsonBytes,
  runtimeLeaseMs,
  validateRuntimeArgs,
  validateRuntimeTools,
} from '../../../sdk/src/runtime-protocol.js';

import { type RuntimeClient, validateRuntimeClient } from '../lib/runtime-client.js';

interface AccountUsage {
  minute: number;
  calls: number;
  requests: number;
}
interface Peer {
  account?: AccountUsage;
  mode?: RuntimeMode;
  v: 1;
  appId: string;
  id: string;
  label: string;
  name?: string;
  client?: RuntimeClient;
  tools: RuntimeToolDefinition[];
  expiresAt: number;
  issuedAt: number;
  activeAt: number;
  calls: number;
  bytes: number;
  frames: number;
  requests: number;
  window: number;
  windowCalls: number;
  windowRequests: number;
}
interface DailyJoins {
  day: number;
  count: number;
  consumed: Array<{ id: string; expiresAt: number }>;
  account?: AccountUsage;
}
interface RuntimeControl {
  paused: boolean;
  cutoff: number;
  apps: Record<string, { paused: boolean; cutoff: number }>;
}
const CONTROL_KEY = 'accessControl';
const MAX_CONTROL_APPS = 128;
const APP_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
interface Pending {
  socket: WebSocket;
  done: (response: Response) => void;
  timer: ReturnType<typeof setTimeout>;
}
const DAY = 86_400_000;
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failure = (
  error: string,
  status = 400,
  outcome: 'not_executed' | 'unknown' = 'not_executed',
) => json({ error, outcome }, status);

/** Per-account runtime relay: only bounded routing metadata survives hibernation. */
export class RuntimeRelay {
  // Only in-flight HTTP calls retain a promise/timer. Every entry is removed
  // within ten seconds; there are no timers during idle/think-time.
  private pending = new Map<string, Pending>();
  private account: AccountUsage = {
    minute: Math.floor(Date.now() / 60_000),
    calls: 0,
    requests: 0,
  };
  private mergeAccount(value?: AccountUsage): void {
    if (
      !value ||
      !Number.isFinite(value.minute) ||
      !Number.isFinite(value.calls) ||
      !Number.isFinite(value.requests)
    )
      return;
    if (value.minute > this.account.minute) this.account = { ...value };
    else if (value.minute === this.account.minute) {
      this.account.calls = Math.max(this.account.calls, value.calls);
      this.account.requests = Math.max(this.account.requests, value.requests);
    }
  }
  private usage(): AccountUsage {
    const minute = Math.floor(Date.now() / 60_000);
    if (this.account.minute !== minute) this.account = { minute, calls: 0, requests: 0 };
    return this.account;
  }
  constructor(
    private state: DurableObjectState,
    private env: { RUNTIME_ENABLED?: string; RUNTIME_ADMISSIONS?: DurableObjectNamespace },
  ) {}

  private peer(socket: WebSocket): Peer | null {
    try {
      const peer = socket.deserializeAttachment() as Peer | null;
      return peer?.v === 1 &&
        RUNTIME_SESSION_RE.test(peer.id) &&
        (peer.mode === undefined || peer.mode === 'while-open') &&
        typeof peer.appId === 'string' &&
        (peer.client === undefined || validateRuntimeClient(peer.client)) &&
        Array.isArray(peer.tools) &&
        Number.isFinite(peer.expiresAt) &&
        Number.isFinite(peer.activeAt) &&
        Number.isFinite(peer.calls) &&
        Number.isFinite(peer.requests) &&
        Number.isFinite(peer.bytes)
        ? peer
        : null;
    } catch {
      return null;
    }
  }
  private finish(id: string, response: Response): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    pending.done(response);
  }
  private close(socket: WebSocket, reason: string): void {
    for (const [id, pending] of this.pending)
      if (pending.socket === socket)
        this.finish(id, failure('app_disconnected_check_state_before_retry', 409, 'unknown'));
    try {
      socket.close(4001, reason);
    } catch {
      /* Socket already closed. */
    }
  }
  private peers(): Array<{ socket: WebSocket; peer: Peer }> {
    const peers: Array<{ socket: WebSocket; peer: Peer }> = [];
    for (const socket of this.state.getWebSockets()) {
      const peer = this.peer(socket);
      this.mergeAccount(peer?.account);
      if (
        !peer ||
        this.env.RUNTIME_ENABLED !== '1' ||
        peer.expiresAt <= Date.now() ||
        (runtimeIdleMs(peer.mode) > 0 && peer.activeAt + runtimeIdleMs(peer.mode) <= Date.now())
      ) {
        this.close(
          socket,
          peer?.mode === 'while-open' &&
            this.env.RUNTIME_ENABLED === '1' &&
            peer.expiresAt <= Date.now()
            ? 'session_expired'
            : 'session_expired_or_disabled',
        );
        continue;
      }
      if (socket.readyState === WebSocket.OPEN) peers.push({ socket, peer });
    }
    return peers;
  }
  private save(socket: WebSocket, peer: Peer): void {
    peer.account = { ...this.usage() };
    socket.serializeAttachment(peer);
  }
  async fetch(request: Request): Promise<Response> {
    if (this.env.RUNTIME_ENABLED !== '1') {
      this.peers();
      return failure('runtime_disabled', 503);
    }
    const url = new URL(request.url);
    if (url.pathname === '/control')
      return this.state.blockConcurrencyWhile(() => this.control(request));
    if (url.pathname === '/connect')
      return this.state.blockConcurrencyWhile(() => this.connect(request));
    let body: Record<string, unknown> = {};
    if (request.method === 'POST') {
      const text = await request.text();
      if (new TextEncoder().encode(text).length > RUNTIME_LIMITS.maxFrameBytes)
        return failure('request_too_large', 413);
      try {
        body = JSON.parse(text);
      } catch {
        return failure('invalid_request');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return failure('invalid_request');
    }
    const validAfter = Number(request.headers.get('X-Runtime-Valid-After') ?? 0);
    for (const socket of this.state.getWebSockets()) {
      const peer = this.peer(socket);
      if (peer && peer.issuedAt <= validAfter) this.close(socket, 'session_revoked');
    }
    const peers = this.peers();
    // An account without an opted-in app cannot spend relay processing on calls.
    if (!peers.length)
      return url.pathname === '/apps'
        ? json({ sessions: [] })
        : failure('app_unavailable_open_and_enable_ai_access', 404);
    const usage = this.usage();
    const minute = usage.minute;
    for (const { peer } of peers)
      if (peer.window !== minute) {
        peer.window = minute;
        peer.windowCalls = 0;
        peer.windowRequests = 0;
      }
    if (usage.requests >= RUNTIME_LIMITS.requestsPerMinute)
      return failure('runtime_request_rate_limit_wait_one_minute', 429);
    const charge = peers[0]!;
    if (charge.peer.requests >= RUNTIME_LIMITS.framesPerSession)
      return failure('session_request_budget_reactivate', 429);
    usage.requests++;
    charge.peer.windowRequests++;
    charge.peer.requests++;
    for (const p of peers) this.save(p.socket, p.peer);
    const target =
      url.pathname === '/apps'
        ? peers[0]
        : peers.find(({ peer }) => peer.id === body.session_id && peer.appId === body.app_id);
    if (!target) return failure('session_unavailable_use_list_open_apps', 404);
    const { socket, peer } = target;
    // Discovery cannot keep an idle phone authorized forever.
    if (url.pathname === '/apps')
      return json({
        sessions: peers.map(({ peer: p }) => ({
          app_id: p.appId,
          session_id: p.id,
          label: p.label,
          ...(p.name ? { name: p.name } : {}),
          ...(p.client ? { client: p.client } : {}),
          expiresAt: p.expiresAt,
          ...(p.mode ? { mode: p.mode } : {}),
          tools: p.tools.map((t) => t.name),
        })),
      });
    if (url.pathname === '/tools') return json({ tools: peer.tools });
    if (url.pathname !== '/call' || request.method !== 'POST')
      return failure('unknown_runtime_operation', 404);
    const tool = peer.tools.find((t) => t.name === body.tool);
    if (!tool) return failure('unknown_tool_use_app_tools', 404);
    const permissions = Array.isArray(body.permissions) ? body.permissions : [];
    const required: RuntimePermission[] = ['app_read'];
    if (!tool.readOnly) required.push('app_write');
    if (tool.destructive) required.push('app_destructive');
    if (required.some((p) => !permissions.includes(p)))
      return json(
        {
          error: 'missing_app_runtime_permission',
          outcome: 'not_executed',
          required_scopes: required,
        },
        403,
      );
    if (!validateRuntimeArgs(tool.inputSchema, body.args)) return failure('invalid_tool_arguments');
    if (peer.calls >= RUNTIME_LIMITS.callsPerSession)
      return failure('session_call_budget_reactivate', 429);
    if (usage.calls >= RUNTIME_LIMITS.callsPerMinute)
      return failure('runtime_call_rate_limit_wait_one_minute', 429);
    if (this.pending.size >= RUNTIME_LIMITS.concurrentCalls)
      return failure('runtime_busy_wait_for_pending_call', 429);
    const id = crypto.randomUUID();
    const deadline = Math.min(Date.now() + RUNTIME_LIMITS.callTimeoutMs, peer.expiresAt);
    const frame = { kind: 'call', id, tool: tool.name, args: body.args, deadline };
    const bytes = runtimeJsonBytes(frame);
    if (bytes > RUNTIME_LIMITS.maxFrameBytes || peer.bytes + bytes > RUNTIME_LIMITS.bytesPerSession)
      return failure('session_byte_budget_reactivate', 429);
    usage.calls++;
    peer.calls++;
    peer.windowCalls++;
    peer.bytes += bytes;
    peer.activeAt = Date.now();
    for (const p of peers) this.save(p.socket, p.peer);
    return new Promise<Response>((resolve) => {
      const timer = setTimeout(
        () => {
          this.finish(id, failure('app_response_timeout_check_state_before_retry', 504, 'unknown'));
          if (peer.mode === 'while-open') this.close(socket, 'app_response_timeout');
        },
        Math.max(1, deadline - Date.now()),
      );
      this.pending.set(id, { socket, done: resolve, timer });
      try {
        socket.send(JSON.stringify(frame));
      } catch {
        this.finish(id, failure('app_send_failed_check_state_before_retry', 409, 'unknown'));
        this.close(socket, 'send_failed');
      }
    });
  }
  private async accessControl(): Promise<RuntimeControl> {
    const stored = await this.state.storage.get<RuntimeControl>(CONTROL_KEY);
    return stored ?? { paused: false, cutoff: 0, apps: {} };
  }

  private controlSnapshot(policy: RuntimeControl): Response {
    return json({
      paused: policy.paused,
      pausedApps: Object.keys(policy.apps).filter((appId) => policy.apps[appId]!.paused),
      sessions: this.peers().map(({ peer }) => ({
        app_id: peer.appId,
        session_id: peer.id,
        label: peer.label,
        ...(peer.name ? { name: peer.name } : {}),
        ...(peer.client ? { client: peer.client } : {}),
        expiresAt: peer.expiresAt,
        ...(peer.mode ? { mode: peer.mode } : {}),
        tools: peer.tools.map((tool) => tool.name),
      })),
    });
  }

  /** First-party Console controls. Only policy and routing metadata are stored. */
  private async control(request: Request): Promise<Response> {
    const policy = await this.accessControl();
    const validAfter = Number(request.headers.get('X-Runtime-Valid-After') ?? 0);
    for (const socket of this.state.getWebSockets()) {
      const peer = this.peer(socket);
      if (peer && peer.issuedAt <= validAfter) this.close(socket, 'session_revoked');
    }
    if (request.method === 'GET') return this.controlSnapshot(policy);
    if (request.method !== 'POST') return failure('unknown_runtime_operation', 404);
    let body: Record<string, unknown>;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > 1024) return failure('request_too_large', 413);
      body = JSON.parse(raw);
    } catch {
      return failure('invalid_request');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return failure('invalid_request');
    const { action, app_id: appId, session_id: sessionId, name } = body;
    const targeted = action === 'disconnect' || action === 'rename_session';
    const appAction = action === 'pause_app' || action === 'allow_app';
    if (
      (!targeted && !appAction && action !== 'pause_all' && action !== 'allow_all') ||
      Object.keys(body).some(
        (key) =>
          ![
            'action',
            ...(targeted || appAction ? ['app_id'] : []),
            ...(targeted ? ['session_id'] : []),
            ...(action === 'rename_session' ? ['name'] : []),
          ].includes(key),
      ) ||
      ((targeted || appAction) && (typeof appId !== 'string' || !APP_ID_RE.test(appId))) ||
      (targeted && (typeof sessionId !== 'string' || !RUNTIME_SESSION_RE.test(sessionId))) ||
      (action === 'rename_session' &&
        (typeof name !== 'string' ||
          !name.trim() ||
          name.length > 64 ||
          [...name].some(
            (character) =>
              character.charCodeAt(0) < 32 ||
              (character.charCodeAt(0) >= 127 && character.charCodeAt(0) <= 159),
          )))
    )
      return failure('invalid_control');
    const peers = this.peers();
    if (targeted) {
      const selected = peers.find(({ peer }) => peer.appId === appId && peer.id === sessionId);
      if (!selected) return failure('session_unavailable_refresh_online_apps', 404);
      if (action === 'rename_session') {
        selected.peer.name = (name as string).trim();
        this.save(selected.socket, selected.peer);
      } else {
        // The known sticky reason also works with SDKs predating Console controls.
        this.close(selected.socket, 'session_revoked');
      }
      return this.controlSnapshot(policy);
    }
    const now = Date.now();
    // Cutoffs only need to outlive held short-lived tickets. Persistent pauses
    // survive indefinitely; the metadata map is bounded even for malicious input.
    for (const id of Object.keys(policy.apps))
      if (
        !policy.apps[id]!.paused &&
        policy.apps[id]!.cutoff < now - RUNTIME_LIMITS.ticketSeconds * 1000
      )
        delete policy.apps[id];
    if (appAction) {
      const id = appId as string;
      if (!Object.hasOwn(policy.apps, id) && !peers.some(({ peer }) => peer.appId === id))
        return failure('app_unavailable_refresh_online_apps', 404);
      if (!Object.hasOwn(policy.apps, id) && Object.keys(policy.apps).length >= MAX_CONTROL_APPS)
        return failure('paused_app_limit_allow_one_and_wait', 429);
      policy.apps[id] = { paused: action === 'pause_app', cutoff: now };
    } else {
      policy.paused = action === 'pause_all';
      policy.cutoff = now;
    }
    // Persist before acknowledging revocation. A fresh DO and an app reload
    // obey the same policy; paused sockets never consume admission slots.
    await this.state.storage.put(CONTROL_KEY, policy);
    if (action === 'pause_all' || action === 'pause_app')
      for (const { socket, peer } of peers)
        if (action === 'pause_all' || peer.appId === appId) this.close(socket, 'session_revoked');
    return this.controlSnapshot(policy);
  }

  private async connect(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return failure('expected_websocket');
    let metadata: Record<string, unknown>;
    try {
      metadata = JSON.parse(request.headers.get('X-Runtime-Metadata') ?? '');
    } catch {
      return failure('invalid_connection');
    }
    const {
      appId,
      sessionId,
      label,
      client,
      tools,
      expiresAt,
      issuedAt,
      activatedAt,
      ticketExpiresAt,
      mode,
    } = metadata;
    if (
      (mode !== undefined && mode !== 'while-open') ||
      typeof ticketExpiresAt !== 'number' ||
      !Number.isFinite(ticketExpiresAt) ||
      ticketExpiresAt <= Date.now() ||
      ticketExpiresAt > Date.now() + RUNTIME_LIMITS.ticketSeconds * 1000 ||
      typeof issuedAt !== 'number' ||
      !Number.isFinite(issuedAt) ||
      typeof appId !== 'string' ||
      !APP_ID_RE.test(appId) ||
      (activatedAt !== undefined &&
        (typeof activatedAt !== 'number' ||
          !Number.isFinite(activatedAt) ||
          activatedAt > Date.now())) ||
      typeof sessionId !== 'string' ||
      !RUNTIME_SESSION_RE.test(sessionId) ||
      typeof label !== 'string' ||
      label.length > 64 ||
      (client !== undefined && !validateRuntimeClient(client)) ||
      !validateRuntimeTools(tools) ||
      typeof expiresAt !== 'number' ||
      expiresAt <= Date.now() ||
      expiresAt > Date.now() + runtimeLeaseMs(mode === 'while-open' ? mode : undefined)
    )
      return failure('invalid_connection');
    const policy = await this.accessControl();
    const appPolicy = policy.apps[appId];
    const cutoff = Math.max(policy.cutoff, appPolicy?.cutoff ?? 0);
    if (
      policy.paused ||
      appPolicy?.paused ||
      (cutoff > 0 && (typeof activatedAt !== 'number' || activatedAt <= cutoff))
    )
      return this.rejectedSocket('session_revoked');
    const peers = this.peers();
    if (peers.some(({ peer }) => peer.id === sessionId))
      return failure('activation_already_connected', 409);
    if (
      peers.length >= RUNTIME_LIMITS.maxSessions ||
      peers.filter(({ peer }) => peer.appId === appId).length >= RUNTIME_LIMITS.maxSessionsPerApp
    )
      return this.rejectedSocket('session_limit_stop_another_session');
    const day = Math.floor(Date.now() / DAY);
    const quota = await this.state.storage.get<DailyJoins>('dailyJoins');
    this.mergeAccount(quota?.account);
    const consumed = (quota?.consumed ?? []).filter((entry) => entry.expiresAt > Date.now());
    if (consumed.some((entry) => entry.id === sessionId))
      return this.rejectedSocket('activation_ticket_already_used');
    const used = quota?.day === day ? quota.count : 0;
    if (!Number.isInteger(used) || used < 0 || used >= RUNTIME_LIMITS.joinsPerDay)
      return this.rejectedSocket('daily_activation_limit');
    // Reserve the feature-wide budget only after validating account/session
    // admission. No refund: failed downstream setup consumes a conservative slot.
    if (!this.env.RUNTIME_ADMISSIONS) return this.rejectedSocket('runtime_budget_unavailable');
    let leaseUntil: number;
    const admissionController = new AbortController();
    const admissionTimeout = setTimeout(() => admissionController.abort(), 3000);
    try {
      const budget = this.env.RUNTIME_ADMISSIONS.get(
        this.env.RUNTIME_ADMISSIONS.idFromName('global'),
      );
      const reserved = await budget.fetch(
        new Request('https://runtime-admissions.internal/reserve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            ticketExpiresAt,
            ...(mode === 'while-open' ? { mode } : {}),
          }),
          signal: admissionController.signal,
        }),
      );
      const result = (await reserved.json()) as {
        admitted?: unknown;
        error?: unknown;
        leaseUntil?: unknown;
      };
      if (!reserved.ok || result.admitted !== true)
        return this.rejectedSocket(
          result.error === 'global_daily_activation_limit'
            ? result.error
            : result.error === 'runtime_budget_expired_reactivate'
              ? result.error
              : 'runtime_budget_unavailable',
        );
      if (
        typeof result.leaseUntil !== 'number' ||
        !Number.isFinite(result.leaseUntil) ||
        result.leaseUntil <= Date.now() ||
        result.leaseUntil > Date.now() + runtimeLeaseMs(mode === 'while-open' ? mode : undefined)
      )
        return this.rejectedSocket('runtime_budget_unavailable');
      leaseUntil = Math.min(expiresAt, result.leaseUntil);
    } catch {
      return this.rejectedSocket('runtime_budget_unavailable');
    } finally {
      clearTimeout(admissionTimeout);
    }
    if (quota?.day !== day)
      await this.state.storage.setAlarm((day + 1) * DAY + RUNTIME_LIMITS.ticketSeconds * 1000);
    await this.state.storage.put('dailyJoins', {
      day,
      count: used + 1,
      consumed: [...consumed, { id: sessionId, expiresAt: ticketExpiresAt }],
      account: { ...this.usage() },
    });
    const pair = new WebSocketPair();
    const peer: Peer = {
      v: 1,
      ...(mode === 'while-open' ? { mode } : {}),
      appId,
      id: sessionId,
      label,
      ...(client ? { client: client as RuntimeClient } : {}),
      tools,
      expiresAt: leaseUntil,
      issuedAt,
      activeAt: Date.now(),
      calls: 0,
      bytes: 0,
      frames: 0,
      requests: 0,
      window: Math.floor(Date.now() / 60_000),
      windowCalls: 0,
      windowRequests: 0,
    };
    this.state.acceptWebSocket(pair[1]);
    this.save(pair[1], peer);
    pair[1].send(
      JSON.stringify({
        kind: 'welcome',
        sessionId,
        expiresAt: leaseUntil,
        idleMs: runtimeIdleMs(peer.mode),
        ...(peer.mode ? { mode: peer.mode } : {}),
        maxFrameBytes: RUNTIME_LIMITS.maxFrameBytes,
      }),
    );
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  private rejectedSocket(error: string): Response {
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    pair[1].send(JSON.stringify({ kind: 'error', error }));
    this.close(pair[1], error);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): void {
    const peer = this.peers().find((p) => p.socket === socket)?.peer;
    if (!peer) return;
    const bytes =
      typeof data === 'string'
        ? data.length > RUNTIME_LIMITS.maxFrameBytes
          ? data.length * 3
          : new TextEncoder().encode(data).length
        : data.byteLength;
    peer.frames++;
    peer.bytes += bytes;
    if (
      bytes > RUNTIME_LIMITS.maxFrameBytes ||
      peer.bytes > RUNTIME_LIMITS.bytesPerSession ||
      peer.frames > RUNTIME_LIMITS.framesPerSession
    ) {
      this.close(socket, 'response_budget_exceeded');
      return;
    }
    this.save(socket, peer);
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data));
    } catch {
      this.close(socket, 'invalid_response');
      return;
    }
    if (
      message?.kind !== 'result' ||
      typeof message.id !== 'string' ||
      typeof message.ok !== 'boolean'
    ) {
      this.close(socket, 'invalid_response');
      return;
    }
    const pending = this.pending.get(message.id);
    // Late replies and forged responses from another tab never satisfy a call.
    if (!pending || pending.socket !== socket) return;
    if (message.ok) {
      if (
        !Object.hasOwn(message, 'result') ||
        runtimeJsonBytes(message.result) > RUNTIME_LIMITS.maxResultBytes
      )
        this.finish(
          message.id,
          failure('invalid_or_large_result_check_state_before_retry', 502, 'unknown'),
        );
      else this.finish(message.id, json({ result: message.result }));
    } else {
      // No app-controlled Error strings reach infrastructure logs or persisted audits.
      this.finish(message.id, failure('app_tool_failed_check_state_before_retry', 422, 'unknown'));
    }
  }
  private async checkpointAccount(): Promise<void> {
    // One checkpoint per actual connection teardown, never per tool/message.
    // This preserves account rate counters when the last socket closes and the
    // object hibernates. Admission is capped at 32/day, bounding these writes.
    await this.state.blockConcurrencyWhile(async () => {
      const quota = await this.state.storage.get<DailyJoins>('dailyJoins');
      this.mergeAccount(quota?.account);
      const account = { ...this.usage() };
      if (
        quota?.account?.minute === account.minute &&
        quota.account.calls === account.calls &&
        quota.account.requests === account.requests
      )
        return;
      const day = Math.floor(Date.now() / DAY);
      if (!quota || quota.day !== day)
        await this.state.storage.setAlarm((day + 1) * DAY + RUNTIME_LIMITS.ticketSeconds * 1000);
      await this.state.storage.put('dailyJoins', {
        day,
        count: quota?.day === day ? quota.count : 0,
        consumed: (quota?.consumed ?? []).filter((entry) => entry.expiresAt > Date.now()),
        account,
      });
    });
  }
  async webSocketClose(socket: WebSocket): Promise<void> {
    this.mergeAccount(this.peer(socket)?.account);
    this.close(socket, 'app_closed');
    await this.checkpointAccount();
  }
  async webSocketError(socket: WebSocket): Promise<void> {
    this.mergeAccount(this.peer(socket)?.account);
    this.close(socket, 'socket_error');
    await this.checkpointAccount();
  }
  async alarm(): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      const quota = await this.state.storage.get<DailyJoins>('dailyJoins');
      const day = Math.floor(Date.now() / DAY);
      if (quota && quota.day >= day) {
        const next = (quota.day + 1) * DAY + RUNTIME_LIMITS.ticketSeconds * 1000;
        if ((await this.state.storage.getAlarm()) !== next) await this.state.storage.setAlarm(next);
        return;
      }
      await this.state.storage.deleteAlarm();
      // Access policy must survive the daily quota cleanup.
      await this.state.storage.delete('dailyJoins');
    });
  }
}
