import type { Auth } from './auth.js';
import { LiveSync } from './live-sync.js';
import { LiveTransfers } from './live-transfer.js';
import {
  emitLive,
  LIVE_IDLE_MS,
  LIVE_MAX_FRAME_BYTES,
  LIVE_SESSION_MS,
  LiveError,
  type LiveJoinOptions,
  type LiveMessage,
  type LivePeer,
  type LiveReceiver,
  type LiveState,
  type LiveSyncOptions,
  type LiveTransferOptions,
  liveId,
} from './live-types.js';
import type { Unsubscribe } from './types.js';

export type {
  LiveJoinOptions,
  LiveMessage,
  LivePeer,
  LiveReceiver,
  LiveSnapshot,
  LiveState,
  LiveSyncOptions,
  LiveTransferInfo,
  LiveTransferOptions,
} from './live-types.js';
/** One explicitly activated, account-private session. Call close() when its UI closes. */
export class LiveChannel {
  private socket: WebSocket | null = null;
  private currentState: LiveState = 'connecting';
  private currentPeers: LivePeer[] = [];
  private currentPeerId: string | null = null;
  private closed = false;
  private generation = 0;
  private attempts = 0;
  private readonly principal: string;
  private readonly deadline = Date.now() + LIVE_SESSION_MS;
  private readonly messages = new Set<(message: LiveMessage) => void>();
  private readonly peerListeners = new Set<(peers: LivePeer[]) => void>();
  private readonly states = new Set<(state: LiveState) => void>();
  private readonly errors = new Set<(error: LiveError) => void>();
  private readonly closers = new Set<() => void>();
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private sessionTimer?: ReturnType<typeof setTimeout>;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private request?: AbortController;
  private authOff: Unsubscribe;
  private maxFrameBytes = LIVE_MAX_FRAME_BYTES;
  private readonly transfers: LiveTransfers;
  private readonly abortJoin = () => this.stop('cancelled');

  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
    private readonly topic: string,
    private readonly options: LiveJoinOptions,
  ) {
    this.principal = auth.user!.id;
    this.authOff = auth.onChange((user) => {
      if (user?.id !== this.principal) this.stop('account_changed');
    });
    this.transfers = new LiveTransfers(this);
    options.signal?.addEventListener('abort', this.abortJoin, { once: true });
    this.sessionTimer = setTimeout(() => this.stop('session_expired'), LIVE_SESSION_MS);
    this.touch();
    if (options.signal?.aborted) this.stop('cancelled');
    else void this.connect();
  }
  get state(): LiveState {
    return this.currentState;
  }
  get peers(): LivePeer[] {
    return this.currentPeers.map((peer) => ({ ...peer }));
  }
  get peerId(): string | null {
    return this.currentPeerId;
  }
  onMessage<T = unknown>(listener: (message: LiveMessage<T>) => void): Unsubscribe {
    this.messages.add(listener as (message: LiveMessage) => void);
    return () => this.messages.delete(listener as (message: LiveMessage) => void);
  }
  onPeers(listener: (peers: LivePeer[]) => void): Unsubscribe {
    this.peerListeners.add(listener);
    listener(this.peers);
    return () => this.peerListeners.delete(listener);
  }
  onConnectionState(listener: (state: LiveState) => void): Unsubscribe {
    this.states.add(listener);
    listener(this.state);
    return () => this.states.delete(listener);
  }
  onError(listener: (error: LiveError) => void): Unsubscribe {
    this.errors.add(listener);
    return () => this.errors.delete(listener);
  }
  onClose(listener: () => void): Unsubscribe {
    if (this.closed) {
      listener();
      return () => {};
    }
    this.closers.add(listener);
    return () => this.closers.delete(listener);
  }
  send(data: unknown, to?: string): string {
    if (Date.now() >= this.deadline) this.stop('session_expired');
    if (this.closed || this.state !== 'open' || !this.socket || this.socket.readyState !== 1)
      throw new LiveError('not_connected');
    if (
      to !== undefined &&
      !this.currentPeers.some((peer) => peer.id === to && peer.id !== this.peerId)
    )
      throw new LiveError('recipient_unavailable');
    if (this.socket.bufferedAmount > this.maxFrameBytes * 4) throw new LiveError('backpressure');
    if (data === undefined || typeof data === 'function' || typeof data === 'symbol')
      throw new LiveError('invalid_payload');
    const id = liveId();
    let frame: string;
    try {
      frame = JSON.stringify({ kind: 'msg', id, ...(to ? { to } : {}), data });
    } catch {
      throw new LiveError('invalid_payload');
    }
    if (new TextEncoder().encode(frame).length > this.maxFrameBytes)
      throw new LiveError('message_too_large');
    this.socket.send(frame);
    this.touch();
    return id;
  }
  transfer(peerId: string, value: unknown, options?: LiveTransferOptions): Promise<void> {
    return this.transfers.send(peerId, value, options);
  }
  receive(handler: LiveReceiver): Unsubscribe {
    if (this.closed) throw new LiveError('not_connected');
    return this.transfers.receive(handler);
  }
  sync<T>(options: LiveSyncOptions<T>): LiveSync<T> {
    if (this.closed) throw new LiveError('not_connected');
    return new LiveSync(this, options);
  }
  close(): void {
    this.stop();
  }
  private setState(state: LiveState): void {
    if (this.currentState !== state) {
      this.currentState = state;
      emitLive(this.states, state);
    }
  }
  private error(code: string): void {
    emitLive(this.errors, new LiveError(code));
  }
  private touch(): void {
    clearTimeout(this.idleTimer);
    if (!this.closed)
      this.idleTimer = setTimeout(
        () => this.stop('idle_timeout'),
        this.options.idleTimeoutMs ?? LIVE_IDLE_MS,
      );
  }
  private stop(code?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.sessionTimer);
    clearTimeout(this.connectTimer);
    this.request?.abort();
    this.options.signal?.removeEventListener('abort', this.abortJoin);
    this.authOff?.();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.currentPeerId = null;
    this.currentPeers = [];
    emitLive(this.peerListeners, []);
    if (code) this.error(code);
    this.setState('closed');
    this.transfers.close();
    emitLive(this.closers, undefined);
    this.closers.clear();
    this.messages.clear();
    this.peerListeners.clear();
    this.states.clear();
    this.errors.clear();
  }
  private retry(): void {
    if (this.closed || this.reconnectTimer || Date.now() >= this.deadline) return;
    if (this.attempts >= 3) {
      this.stop('reconnect_exhausted');
      return;
    }
    const delay = 1000 * 2 ** this.attempts++ + Math.floor(Math.random() * 250);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, delay);
  }
  private async connect(): Promise<void> {
    if (Date.now() >= this.deadline) {
      this.stop('session_expired');
      return;
    }
    const token = this.auth.token,
      generation = ++this.generation;
    if (!token || this.auth.user?.id !== this.principal) {
      this.stop('account_changed');
      return;
    }
    const control = new AbortController();
    this.request = control;
    const fetchTimer = setTimeout(() => control.abort(), 10_000);
    this.connectTimer = fetchTimer;
    this.setState('connecting');
    try {
      const path = `/v1/apps/${encodeURIComponent(this.appId)}/live/${encodeURIComponent(this.topic)}`;
      const response = await fetch(new URL(`${path}/ticket`, this.apiBase), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: this.options.label }),
        signal: control.signal,
      });
      if (this.closed || this.generation !== generation) return;
      if (!response.ok) {
        if (response.status === 401) {
          this.auth.handleUnauthorized(token);
          if (
            this.auth.token &&
            this.auth.token !== token &&
            this.auth.user?.id === this.principal
          ) {
            this.setState('closed');
            this.retry();
            return;
          }
        }
        if ([400, 401, 403, 404, 429].includes(response.status)) {
          this.stop(response.status === 429 ? 'capacity' : 'access_denied');
          return;
        }
        throw new LiveError('connection_failed');
      }
      const ticket = (await response.json()) as { ticket?: unknown };
      if (typeof ticket.ticket !== 'string') throw new LiveError('invalid_ticket');
      if (this.closed || this.generation !== generation) return;
      clearTimeout(fetchTimer);
      const url = new URL(path, this.apiBase);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('ticket', ticket.ticket);
      const socket = new WebSocket(url);
      this.socket = socket;
      const current = () =>
        !this.closed && this.generation === generation && this.socket === socket;
      this.connectTimer = setTimeout(() => {
        if (current()) {
          this.error('connection_timeout');
          socket.close();
        }
      }, 10_000);
      socket.addEventListener('message', (event) => {
        if (!current()) return;
        let frame: Record<string, unknown>;
        try {
          frame = JSON.parse(String(event.data));
        } catch {
          this.error('invalid_frame');
          return;
        }
        if (!frame || typeof frame !== 'object') return;
        if (frame.kind === 'welcome' && typeof frame.peerId === 'string') {
          clearTimeout(this.connectTimer);
          this.currentPeerId = frame.peerId;
          this.maxFrameBytes =
            typeof frame.maxFrameBytes === 'number'
              ? Math.min(LIVE_MAX_FRAME_BYTES, Math.max(1024, frame.maxFrameBytes))
              : LIVE_MAX_FRAME_BYTES;
          this.setPeers(frame.peers);
          this.setState('open');
        } else if (frame.kind === 'peers') this.setPeers(frame.peers);
        else if (frame.kind === 'error' && typeof frame.error === 'string') {
          if (
            [
              'join_limit',
              'wire_budget_exceeded',
              'message_budget_exceeded',
              'rate_limit_exceeded',
              'expired',
            ].includes(frame.error)
          )
            this.stop(frame.error);
          else this.error(frame.error);
        } else if (
          frame.kind === 'msg' &&
          typeof frame.from === 'string' &&
          typeof frame.id === 'string'
        ) {
          this.touch();
          emitLive(this.messages, { from: frame.from, id: frame.id, data: frame.data });
        }
      });
      socket.addEventListener('close', (event) => {
        if (!current()) return;
        if (event.code === 4001 || event.code === 4008) {
          this.stop(event.code === 4001 ? 'session_expired' : 'quota_exceeded');
          return;
        }
        clearTimeout(this.connectTimer);
        this.socket = null;
        this.currentPeerId = null;
        this.setPeers([]);
        this.setState('closed');
        this.retry();
      });
      socket.addEventListener('error', () => {
        if (current()) {
          this.error('connection_failed');
          this.setState('error');
          socket.close();
        }
      });
    } catch {
      if (!this.closed && this.generation === generation) {
        this.error('connection_failed');
        this.setState('error');
        this.retry();
      }
    } finally {
      clearTimeout(fetchTimer);
    }
  }
  private setPeers(value: unknown): void {
    if (!Array.isArray(value)) return;
    this.currentPeers = value
      .filter(
        (peer): peer is LivePeer =>
          !!peer && typeof peer.id === 'string' && typeof peer.label === 'string',
      )
      .slice(0, 16);
    emitLive(this.peerListeners, this.peers);
  }
}
