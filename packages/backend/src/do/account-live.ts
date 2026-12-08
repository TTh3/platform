import { LIVE_ID_RE, LIVE_LIMITS, LIVE_TOPIC_RE } from '../lib/live.js';
import { consume, newRateLimitState, type RateLimitState } from '../lib/rate-limit.js';

interface Peer {
  v: 1;
  id: string;
  topic: string;
  label: string;
  expiresAt: number;
  rate: RateLimitState;
  bytes: number;
  wireBytes: number;
  frames: number;
  strikes: number;
}

interface DailyJoins {
  day: number;
  count: number;
  /** Absent on counters created before bounded quota cleanup was introduced. */
  cleanupScheduled?: true;
}

const UTC_DAY_MS = 86_400_000;

/** Hibernating relay. Only connection metadata is attached; no content storage. */
export class AccountLive {
  constructor(private readonly state: DurableObjectState) {}

  private peer(socket: WebSocket): Peer | undefined {
    try {
      const p = socket.deserializeAttachment() as Peer | null;
      if (
        p?.v === 1 &&
        typeof p.id === 'string' &&
        LIVE_ID_RE.test(p.id) &&
        typeof p.topic === 'string' &&
        LIVE_TOPIC_RE.test(p.topic) &&
        typeof p.label === 'string' &&
        p.label.length <= 64 &&
        Number.isFinite(p.expiresAt) &&
        p.rate &&
        Number.isFinite(p.rate.windowSecond) &&
        Number.isFinite(p.rate.count) &&
        Number.isFinite(p.bytes) &&
        Number.isFinite(p.wireBytes) &&
        Number.isFinite(p.frames) &&
        Number.isFinite(p.strikes)
      )
        return p;
    } catch {
      /* Invalid/missing attachment is never an authorized peer. */
    }
    return undefined;
  }

  private close(socket: WebSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      /* Already disconnected. */
    }
  }

  // Run before every forwarding/presence decision, including after hibernation.
  // A 15-minute lease expires without keeping a sleeping DO awake with alarms.
  private peers(): Array<{ socket: WebSocket; peer: Peer }> {
    const peers: Array<{ socket: WebSocket; peer: Peer }> = [];
    for (const socket of this.state.getWebSockets()) {
      const peer = this.peer(socket);
      if (!peer || peer.expiresAt <= Date.now()) {
        this.close(socket, 4001, 'session_expired');
        continue;
      }
      if (socket.readyState === WebSocket.OPEN) peers.push({ socket, peer });
    }
    return peers;
  }

  private send(socket: WebSocket, message: unknown): void {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      this.close(socket, 1011, 'send_failed');
    }
  }

  private presence(topic: string): void {
    const peers = this.peers().filter(({ peer }) => peer.topic === topic);
    const message = {
      kind: 'peers',
      peers: peers.map(({ peer }) => ({ id: peer.id, label: peer.label })),
    };
    for (const { socket } of peers) this.send(socket, message);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return new Response('expected websocket', { status: 400 });
    const url = new URL(request.url);
    const topic = url.searchParams.get('topic') ?? '';
    const label = url.searchParams.get('label') ?? '';
    const expiresAt = Number(url.searchParams.get('expiresAt'));
    if (
      !LIVE_TOPIC_RE.test(topic) ||
      label.length > 64 ||
      expiresAt <= Date.now() ||
      !Number.isFinite(expiresAt) ||
      expiresAt > Date.now() + LIVE_LIMITS.leaseMs
    )
      return new Response('invalid connection', { status: 400 });
    return this.state.blockConcurrencyWhile(() => this.connect(topic, label, expiresAt));
  }

  private async connect(topic: string, label: string, expiresAt: number): Promise<Response> {
    const peers = this.peers();
    const sameTopic = peers.filter(({ peer }) => peer.topic === topic);
    if (
      peers.length >= LIVE_LIMITS.socketsPerAccount ||
      sameTopic.length >= LIVE_LIMITS.socketsPerTopic ||
      (!sameTopic.length &&
        new Set(peers.map(({ peer }) => peer.topic)).size >= LIVE_LIMITS.topicsPerAccount)
    )
      return new Response('live connection limit', { status: 429 });
    // One tiny metadata row per app/account. Joins cannot reset the wire budget
    // indefinitely, and no per-message write or growing history is necessary.
    const day = Math.floor(Date.now() / UTC_DAY_MS);
    const quota = await this.state.storage.get<DailyJoins>('dailyJoins');
    const used = quota?.day === day ? quota.count : 0;
    if (!Number.isInteger(used) || used < 0 || used >= LIVE_LIMITS.joinsPerDay) {
      // Browser WebSockets hide a failed upgrade's HTTP body. A bounded error
      // frame makes quota exhaustion actionable without retries or preflights.
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      this.send(pair[1], { kind: 'error', error: 'join_limit' });
      this.close(pair[1], 4008, 'join_limit');
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    // Schedule before writing the new day's counter: a failed alarm write
    // must not leave a fresh quota without cleanup. Upgrade legacy counters
    // on their next accepted activation without resetting that day's usage.
    if (quota?.day !== day || !quota.cleanupScheduled)
      await this.state.storage.setAlarm((day + 1) * UTC_DAY_MS);
    await this.state.storage.put('dailyJoins', { day, count: used + 1, cleanupScheduled: true });
    const pair = new WebSocketPair();
    const client = pair[0],
      server = pair[1];
    this.state.acceptWebSocket(server);
    const peer: Peer = {
      v: 1,
      id: crypto.randomUUID(),
      topic,
      label,
      expiresAt,
      rate: newRateLimitState(Date.now()),
      bytes: 0,
      wireBytes: 0,
      frames: 0,
      strikes: 0,
    };
    server.serializeAttachment(peer);
    this.send(server, {
      kind: 'welcome',
      peerId: peer.id,
      peers: [
        ...sameTopic.map(({ peer: p }) => ({ id: p.id, label: p.label })),
        { id: peer.id, label },
      ],
      maxFrameBytes: LIVE_LIMITS.maxFrameBytes,
      expiresAt,
    });
    this.presence(topic);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): void {
    const peers = this.peers();
    const sender = peers.find((p) => p.socket === socket)?.peer;
    if (!sender) return;
    // Persist only the bounded rate bucket in the hibernation attachment.
    const now = Date.now(),
      second = Math.floor(now / 1000);
    // A code-unit count already proves an oversized text frame; avoid making
    // another potentially huge UTF8 allocation. Charge a conservative upper
    // bound for rejected text (three UTF8 bytes per UTF16 code unit).
    const bytes =
      typeof data === 'string'
        ? data.length > LIVE_LIMITS.maxFrameBytes
          ? data.length * 3
          : new TextEncoder().encode(data).length
        : data.byteLength;
    sender.frames++;
    if (sender.frames > LIVE_LIMITS.framesPerLease) {
      socket.serializeAttachment(sender);
      this.send(socket, { kind: 'error', error: 'message_budget_exceeded' });
      this.close(socket, 4008, 'message_budget_exceeded');
      this.presence(sender.topic);
      return;
    }
    sender.wireBytes += bytes;
    if (sender.wireBytes > LIVE_LIMITS.wireBytesPerLease) {
      socket.serializeAttachment(sender);
      this.send(socket, { kind: 'error', error: 'wire_budget_exceeded' });
      this.close(socket, 4008, 'wire_budget_exceeded');
      this.presence(sender.topic);
      return;
    }
    const usage = peers.reduce(
      (total, { peer }) =>
        peer.rate.windowSecond === second
          ? { messages: total.messages + peer.rate.count, bytes: total.bytes + peer.bytes }
          : total,
      { messages: 0, bytes: 0 },
    );
    if (sender.rate.windowSecond !== second) sender.bytes = 0;
    const allowed =
      consume(sender.rate, now, LIVE_LIMITS.messagesPerSecond) &&
      usage.messages < LIVE_LIMITS.accountMessagesPerSecond &&
      usage.bytes + bytes <= LIVE_LIMITS.accountBytesPerSecond;
    sender.bytes += Math.min(bytes, LIVE_LIMITS.maxFrameBytes);
    if (!allowed) {
      sender.strikes++;
      socket.serializeAttachment(sender);
      const exceeded = sender.strikes >= LIVE_LIMITS.rateLimitStrikes;
      this.send(socket, {
        kind: 'error',
        error: exceeded ? 'rate_limit_exceeded' : 'rate_limited',
      });
      if (exceeded) {
        this.close(socket, 4008, 'rate_limit_exceeded');
        this.presence(sender.topic);
      }
      return;
    }
    socket.serializeAttachment(sender);
    if (bytes > LIVE_LIMITS.maxFrameBytes) {
      this.send(socket, { kind: 'error', error: 'message_too_large' });
      return;
    }
    let m: { kind?: unknown; id?: unknown; to?: unknown; data?: unknown } | null;
    try {
      m = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data));
    } catch {
      m = null;
    }
    if (
      !m ||
      typeof m !== 'object' ||
      m.kind !== 'msg' ||
      typeof m.id !== 'string' ||
      !LIVE_ID_RE.test(m.id) ||
      !Object.hasOwn(m, 'data') ||
      (m.to !== undefined && (typeof m.to !== 'string' || !LIVE_ID_RE.test(m.to)))
    ) {
      this.send(socket, { kind: 'error', error: 'invalid_message' });
      return;
    }
    const forwarded = JSON.stringify({ kind: 'msg', id: m.id, from: sender.id, data: m.data });
    // Fanout adds a server identity, so an otherwise valid incoming frame can
    // still be too large for the recipient's wire contract.
    if (new TextEncoder().encode(forwarded).length > LIVE_LIMITS.maxFrameBytes) {
      this.send(socket, { kind: 'error', id: m.id, error: 'message_too_large' });
      return;
    }
    const recipients = peers.filter(
      ({ socket: recipient, peer }) =>
        recipient !== socket &&
        peer.topic === sender.topic &&
        (m.to === undefined || peer.id === m.to),
    );
    if (!recipients.length) {
      this.send(socket, { kind: 'error', id: m.id, error: 'recipient_unavailable' });
      return;
    }
    for (const { socket: recipient, peer } of recipients) {
      if (peer.expiresAt <= Date.now()) {
        this.close(recipient, 4001, 'session_expired');
        continue;
      }
      try {
        recipient.send(forwarded);
      } catch {
        this.close(recipient, 1011, 'send_failed');
      }
    }
  }

  webSocketClose(socket: WebSocket, code: number): void {
    const topic = this.peer(socket)?.topic;
    this.close(socket, code === 1000 ? 1000 : 1001, 'closed');
    if (topic) this.presence(topic);
  }

  webSocketError(socket: WebSocket): void {
    const topic = this.peer(socket)?.topic;
    this.close(socket, 1011, 'socket_error');
    if (topic) this.presence(topic);
  }

  async alarm(): Promise<void> {
    // Serialize cleanup with connection claims. A delayed alarm for yesterday
    // must never erase a counter already claimed by today's first connection.
    await this.state.blockConcurrencyWhile(async () => {
      const quota = await this.state.storage.get<DailyJoins>('dailyJoins');
      const day = Math.floor(Date.now() / UTC_DAY_MS);
      if (quota && quota.day >= day) {
        const next = (quota.day + 1) * UTC_DAY_MS;
        if ((await this.state.storage.getAlarm()) !== next) await this.state.storage.setAlarm(next);
        return;
      }
      // The Worker's pre-2026-02-24 compatibility date requires deleting the
      // alarm explicitly. deleteAll also removes SQLite's internal metadata;
      // deleting just dailyJoins would retain an otherwise empty database.
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      // Socket attachments and valid in-flight leases are intentionally kept.
    });
  }
}
